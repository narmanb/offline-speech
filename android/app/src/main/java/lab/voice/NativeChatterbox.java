package lab.voice;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CancellationException;

/** Original Chatterbox q4 ONNX, CPU only. Runs on one dedicated executor. */
final class NativeChatterbox implements AutoCloseable {
    interface Event { void send(String event, String name, long ms); }
    static final int RATE=24000, MAX_TOKENS=256, LAYERS=30, HEADS=16, HEAD_DIM=64, WIDTH=1024;
    private static final int EOS=6562, SILENCE=4299, VOCAB=8194;
    private final OrtEnvironment env=OrtEnvironment.getEnvironment();
    private final Map<String,OrtSession> sessions=new LinkedHashMap<>();
    private final Map<String,OrtSession.Result> conditioning=new LinkedHashMap<>(4,.75f,true);
    private final ChatterboxTokenizer tokenizer;

    NativeChatterbox(Path directory, int threads, Event event, Cancellation job) throws Exception {
        tokenizer=new ChatterboxTokenizer(directory.resolve("tokenizer.json"));
        boolean loaded=false;
        try (OrtSession.SessionOptions options=new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(threads);
            options.setInterOpNumThreads(1);
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            for(String name:new String[]{"embed_tokens","speech_encoder","language_model","conditional_decoder"}) {
                job.check();
                long start=System.nanoTime();
                String file=name.equals("language_model")?"language_model_q4":name;
                sessions.put(name,env.createSession(directory.resolve("onnx").resolve(file+".onnx").toString(),options));
                event.send("session-ready",name,elapsed(start));
            }
            job.check();
            loaded=true;
        } finally {
            if(!loaded) close();
        }
    }

    boolean hasConditioning(String key) { return conditioning.containsKey(key); }

    boolean prepare(String key, float[] reference, Cancellation job, Event event) throws OrtException {
        job.check();
        if(conditioning.get(key)!=null) return true;
        if(reference==null || reference.length<RATE*5 || reference.length>RATE*30)
            throw new IllegalArgumentException("Expected 5–30 seconds of mono 24 kHz reference audio");
        for(float value:reference) if(!Float.isFinite(value)) throw new IllegalArgumentException("Reference contains invalid samples");
        try(OnnxTensor audio=floats(reference,1,reference.length)) {
            conditioning.put(key, run("speech_encoder",Map.of("audio_values",audio),job,event));
        }
        if(conditioning.size()>3) conditioning.remove(conditioning.keySet().iterator().next()).close();
        return false;
    }

    float[] speak(String key, String text, float exaggeration, Cancellation job, Event event) throws OrtException {
        OrtSession.Result voice=conditioning.get(key);
        if(voice==null) throw new IllegalStateException("Reference conditioning has expired");
        if(text.isBlank() || text.length()>240 || !Float.isFinite(exaggeration) || exaggeration<0 || exaggeration>1)
            throw new IllegalArgumentException("Invalid segment or exaggeration");
        long[] input=tokenizer.encode(text);
        boolean[] seen=new boolean[VOCAB];
        for(long id:input) seen[(int)id]=true;
        long[] positions=new long[input.length];
        long position=0;
        for(int i=0;i<input.length;i++) positions[i]=input[i]>=6561?0:position++;
        FloatBuffer featureData=tensor(voice,"audio_features").getFloatBuffer();
        int pastLength=0;
        int generatedCount=0;
        long[] generated=new long[MAX_TOKENS];

        OrtSession.Result past=null;
        try (OnnxTensor empty=floats(new float[0],1,HEADS,0,HEAD_DIM);
             OnnxTensor strength=floats(new float[]{exaggeration},1)) {
            for(int step=0; step<MAX_TOKENS; step++) {
                job.check();
                try (OnnxTensor ids=longs(input,1,input.length);
                     OnnxTensor pos=longs(positions,1,positions.length);
                     OrtSession.Result embedded=run("embed_tokens",Map.of("input_ids",ids,"position_ids",pos,"exaggeration",strength),job,event)) {
                    OnnxTensor embedding=tensor(embedded,"inputs_embeds");
                    if(step==0) {
                        FloatBuffer textData=embedding.getFloatBuffer();
                        float[] joined=new float[featureData.remaining()+textData.remaining()];
                        int prefix=featureData.remaining();
                        featureData.get(joined,0,prefix);
                        textData.get(joined,prefix,textData.remaining());
                        try(OnnxTensor combined=floats(joined,1,joined.length/WIDTH,WIDTH)) {
                            past=language(combined,empty,null,0,job,event);
                        }
                        pastLength=joined.length/WIDTH;
                    } else {
                        OrtSession.Result next=language(embedding,empty,past,pastLength,job,event);
                        past.close();
                        past=next;
                        pastLength++;
                    }
                    FloatBuffer logits=tensor(past,"logits").getFloatBuffer();
                    int token=greedy(logits,seen);
                    if(token==2 || token==EOS) break;
                    generated[generatedCount++]=token;
                    seen[token]=true;
                    input=new long[]{token};
                    positions=new long[]{token==6561?0:generatedCount};
                }
            }
        } finally {
            if(past!=null) past.close();
        }

        // Match the Chatterbox ONNX pipeline: omit the terminal token, append
        // silence, and condition the decoder on the reference's speech tokens.
        if(generatedCount==MAX_TOKENS) generatedCount--;
        LongBuffer prompt=tensor(voice,"audio_tokens").getLongBuffer();
        int prefix=prompt.remaining();
        long[] codes=new long[prefix+generatedCount+3];
        prompt.get(codes,0,prefix);
        System.arraycopy(generated,0,codes,prefix,generatedCount);
        Arrays.fill(codes,prefix+generatedCount,codes.length,SILENCE);
        try (OnnxTensor tokens=longs(codes,1,codes.length);
             OrtSession.Result output=run("conditional_decoder",Map.of(
                "speech_tokens",tokens,"speaker_embeddings",tensor(voice,"speaker_embeddings"),
                "speaker_features",tensor(voice,"speaker_features")),job,event)) {
            FloatBuffer waveform=tensor(output,"waveform").getFloatBuffer();
            float[] samples=new float[waveform.remaining()];
            waveform.get(samples);
            return samples;
        }
    }

    private OrtSession.Result language(OnnxTensor embeds, OnnxTensor empty, OrtSession.Result past,
                                       int pastLength, Cancellation job, Event event) throws OrtException {
        int total=pastLength+(int)embeds.getInfo().getShape()[1];
        long[] mask=new long[total];
        Arrays.fill(mask,1L);
        try(OnnxTensor attention=longs(mask,1,total)) {
            Map<String,OnnxTensor> inputs=new LinkedHashMap<>();
            inputs.put("inputs_embeds",embeds);
            inputs.put("attention_mask",attention);
            for(int i=0;i<LAYERS;i++) {
                for(String kind:new String[]{"key","value"}) {
                    String name=i+"."+kind;
                    inputs.put("past_key_values."+name,past==null?empty:tensor(past,"present."+name));
                }
            }
            return run("language_model",inputs,job,event);
        }
    }

    private static int greedy(FloatBuffer logits, boolean[] seen) {
        int offset=logits.limit()-VOCAB;
        int token=0;
        float best=Float.NEGATIVE_INFINITY;
        for(int i=0;i<VOCAB;i++) {
            float score=logits.get(offset+i);
            if(seen[i]) score=score<0?score*1.2f:score/1.2f;
            if(score>best) { best=score; token=i; }
        }
        if(!Float.isFinite(best)) throw new IllegalStateException("Language model returned invalid logits");
        return token;
    }

    private OrtSession.Result run(String name, Map<String,OnnxTensor> inputs, Cancellation job, Event event) throws OrtException {
        long start=System.nanoTime();
        event.send("session-start",name,0);
        try (OrtSession.RunOptions options=new OrtSession.RunOptions()) {
            job.attach(options);
            try {
                OrtSession.Result output=sessions.get(name).run(inputs,options);
                event.send("session-done",name,elapsed(start));
                return output;
            } finally { job.detach(); }
        }
    }

    private OnnxTensor floats(float[] data,long... shape) throws OrtException {
        return OnnxTensor.createTensor(env,FloatBuffer.wrap(data),shape);
    }

    private OnnxTensor longs(long[] data,long... shape) throws OrtException {
        return OnnxTensor.createTensor(env,LongBuffer.wrap(data),shape);
    }

    private static OnnxTensor tensor(OrtSession.Result result,String key) {
        return (OnnxTensor) result.get(key).orElseThrow(()->new IllegalStateException("Missing model output "+key));
    }

    static long elapsed(long start) { return (System.nanoTime()-start)/1_000_000L; }

    @Override public void close() {
        for(OrtSession.Result result:conditioning.values()) result.close();
        conditioning.clear();
        for(OrtSession session:sessions.values()) {
            try { session.close(); } catch(OrtException ignored) { }
        }
        sessions.clear();
    }

    static final class Cancellation {
        private volatile boolean cancelled;
        private OrtSession.RunOptions active;
        void check() { if(cancelled) throw new CancellationException("Cancelled"); }
        synchronized void attach(OrtSession.RunOptions options) { check(); active=options; }
        synchronized void detach() { active=null; }
        synchronized void cancel() {
            cancelled=true;
            if(active!=null) {
                try { active.setTerminate(true); } catch(OrtException ignored) { }
            }
        }
    }
}
