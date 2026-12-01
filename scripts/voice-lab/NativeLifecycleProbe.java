package lab.voice;

import ai.onnxruntime.OrtException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicBoolean;

final class NativeLifecycleProbe {
    public static void main(String[] args) throws Exception {
        Path model=Path.of(args[0]),output=Path.of(args[3]);
        Files.createDirectories(output);
        float[] a=NativeProbe.readCanonicalWav(Path.of(args[1]));
        float[] b=NativeProbe.readCanonicalWav(Path.of(args[2]));
        var job=new NativeChatterbox.Cancellation();
        var ignore=(NativeChatterbox.Event)(event,name,ms)->{};
        String text="The bear is here.";
        try (NativeChatterbox engine=new NativeChatterbox(model,2,ignore,job)) {
            if(engine.prepare("voice-a",a,job,ignore)) throw new AssertionError("Unexpected cold cache hit");
            float[] before=engine.speak("voice-a",text,.5f,job,ignore);
            NativeProbe.writeWav(output.resolve("voice-a.wav"),before);
            if(engine.prepare("voice-b",b,job,ignore)) throw new AssertionError("Unexpected second voice cache hit");
            float[] alternate=engine.speak("voice-b",text,.5f,job,ignore);
            NativeProbe.writeWav(output.resolve("voice-b.wav"),alternate);
            if(!engine.prepare("voice-a",null,job,ignore)) throw new AssertionError("A/B/A did not reuse conditioning");
            float[] after=engine.speak("voice-a",text,.5f,job,ignore);
            // The decoder includes stochastic waveform operations. The repeated
            // reference should preserve its token count and hence audio duration.
            if(before.length!=after.length||Arrays.equals(before,alternate))
                throw new AssertionError("Unexpected voice cache result");
            NativeProbe.writeWav(output.resolve("voice-a-cached.wav"),after);
            float[] longer=engine.speak("voice-a","The bear ate my food! I learned how to swim today, but I cannot find the pool. Where is it?",.5f,job,ignore);
            NativeProbe.writeWav(output.resolve("longer.wav"),longer);
            AtomicBoolean began=new AtomicBoolean();
            var interrupt=(NativeChatterbox.Event)(event,name,ms)->{
                if(event.equals("session-start")&&name.equals("language_model")&&began.compareAndSet(false,true)){
                    Thread cancel=new Thread(()->{
                        try { Thread.sleep(20); } catch(InterruptedException ex) { Thread.currentThread().interrupt(); }
                        job.cancel();
                    });
                    cancel.start();
                }
            };
            try {
                engine.speak("voice-a",text,.5f,job,interrupt);
                throw new AssertionError("Expected in-flight cancellation");
            } catch(CancellationException | OrtException expected) {
                if(!began.get()) throw new AssertionError("Did not reach language model",expected);
            }
        }
        if(!Files.isRegularFile(output.resolve("voice-a.wav"))) throw new AssertionError("Previous WAV lost");
        var reload=new NativeChatterbox.Cancellation();
        try(NativeChatterbox engine=new NativeChatterbox(model,2,ignore,reload)){
            engine.prepare("voice-a",a,reload,ignore);
            NativeProbe.writeWav(output.resolve("after-reload.wav"),engine.speak("voice-a",text,.5f,reload,ignore));
        }
        System.out.println("Real native CPU reference A/B/A, longer passage, active cancellation, unload/reload from disk passed.");
    }
}
