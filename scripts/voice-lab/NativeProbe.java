package lab.voice;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

final class NativeProbe {
    public static void main(String[] args) throws Exception {
        Path model=Path.of(args[0]), reference=Path.of(args[1]), output=Path.of(args[2]);
        int threads=Integer.parseInt(args[3]), count=Integer.parseInt(args[4]);
        Files.createDirectories(output);
        var job=new NativeChatterbox.Cancellation();
        List<JSONObject> records=new ArrayList<>();
        int[] tokens={0};
        var event=(NativeChatterbox.Event)(type,name,ms)->{
            if(type.equals("session-ready")) System.out.printf("session %s %d ms%n",name,ms);
            if(type.equals("session-done") && name.equals("language_model")) tokens[0]++;
        };
        float[] voice=readCanonicalWav(reference);
        long start=System.nanoTime();
        try (NativeChatterbox engine=new NativeChatterbox(model,threads,event,job)) {
            long load=NativeChatterbox.elapsed(start);
            String[] texts={"The bear is here.","Where is the pool?","I learned how to swim today.","The bears were alone."};
            for(int i=0;i<count;i++){
                tokens[0]=0;
                long begin=System.nanoTime();
                boolean reused=engine.prepare("synthetic-reference",voice,job,event);
                float[] waveform=engine.speak("synthetic-reference",texts[i%texts.length],.5f,job,event);
                long wall=NativeChatterbox.elapsed(begin);
                Path file=output.resolve(String.format("native-%02d.wav",i+1));
                writeWav(file,waveform);
                double seconds=waveform.length/24000.0;
                JSONObject row=new JSONObject().put("file",file.getFileName()).put("text",texts[i%texts.length])
                    .put("threads",threads).put("cacheHit",reused).put("ms",wall).put("seconds",seconds)
                    .put("rtf",wall/1000.0/seconds).put("languagePasses",tokens[0]);
                records.add(row);
                System.out.println(row);
            }
            String peak=Files.readAllLines(Path.of("/proc/self/status")).stream()
                .filter(line->line.startsWith("VmHWM:")).findFirst().orElse("");
            Files.writeString(output.resolve("metrics.json"),new JSONObject().put("backend","ONNX Runtime 1.23.2 native CPU")
                .put("architecture",System.getProperty("os.arch")).put("loadMs",load).put("processPeak",peak)
                .put("revision","3cab09af388d3f02bba43443fce88c1f4525ac43")
                .put("generations",new JSONArray(records)).toString(2));
        }
    }

    static float[] readCanonicalWav(Path path) throws IOException {
        ByteBuffer bytes=ByteBuffer.wrap(Files.readAllBytes(path)).order(ByteOrder.LITTLE_ENDIAN);
        if(bytes.remaining()<44 || bytes.getInt(0)!=0x46464952 || bytes.getShort(22)!=1 ||
                bytes.getInt(24)!=24000 || bytes.getShort(34)!=16 || bytes.getInt(36)!=0x61746164)
            throw new IOException("Expected canonical mono 24 kHz PCM16 WAV");
        float[] audio=new float[(bytes.limit()-44)/2];
        bytes.position(44);
        for(int i=0;i<audio.length;i++) audio[i]=bytes.getShort()/32768f;
        return audio;
    }

    static void writeWav(Path path,float[] wave) throws IOException {
        if (wave.length==0) throw new IOException("Empty waveform");
        ByteBuffer out=ByteBuffer.allocate(44+2*wave.length).order(ByteOrder.LITTLE_ENDIAN);
        out.putInt(0x46464952).putInt(36+2*wave.length).putInt(0x45564157).putInt(0x20746d66).putInt(16)
            .putShort((short)1).putShort((short)1).putInt(24000).putInt(48000).putShort((short)2)
            .putShort((short)16).putInt(0x61746164).putInt(2*wave.length);
        float peak=0;
        for(float value:wave){
            if(!Float.isFinite(value)) throw new IOException("Invalid PCM");
            peak=Math.max(Math.abs(value),peak);
            out.putShort((short)(32767*Math.min(1f,Math.max(-1f,value))));
        }
        if (peak<.001f) throw new IOException("Silent waveform");
        Files.write(path,out.array());
    }
}
