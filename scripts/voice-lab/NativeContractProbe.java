package lab.voice;

import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;

final class NativeContractProbe {
    public static void main(String[] args) throws Exception {
        var tokenizer=new ChatterboxTokenizer(Path.of(args[0]));
        assert Arrays.equals(tokenizer.encode("The bear is here."),
            new long[]{6563,255,296,62,2,67,59,2,54,2,92,18,9,0,6561,6561});
        assert Arrays.equals(tokenizer.encode("where\tis it?"),
            new long[]{6563,255,72,138,2,54,2,60,13,0,6561,6561});
        assert Arrays.equals(tokenizer.encode("a\t\n\u00a0\u2003\u2028\u2029\uFEFFb"),
            new long[]{6563,255,14,2,15,0,6561,6561}) : "Browser whitespace should collapse to one space";
        assert Arrays.equals(tokenizer.encode("a\u0085b"),
            new long[]{6563,255,14,1,15,0,6561,6561}) : "U+0085 should remain a token like in the browser";

        Path work=Path.of(args[1]);
        byte[] data="verified model unit fixture".getBytes(StandardCharsets.UTF_8);
        String sha=HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        var manifest=new JSONObject().put("onnx/test.onnx",
            new JSONObject().put("size",data.length).put("sha256",sha));
        var store=new NativeModelStore(work,
            new ByteArrayInputStream(manifest.toString().getBytes(StandardCharsets.UTF_8)));
        var cancellation=new NativeChatterbox.Cancellation();
        var progress=(NativeModelStore.Progress)(file,loaded,total)->{};
        assert store.inventory().getInt("present")==0;
        try {
            store.importFile("test.onnx",new ByteArrayInputStream(new byte[data.length]),cancellation,progress);
            throw new AssertionError("Corrupt model was accepted");
        } catch(IOException expected) { }
        assert store.inventory().getInt("present")==0;
        store.importFile("test.onnx",new ByteArrayInputStream(data),cancellation,progress);
        assert store.inventory().getInt("present")==1;
        store.install(false,cancellation,progress);
        assert Arrays.equals(Files.readAllBytes(store.root.resolve("onnx/test.onnx")),data);
        cancellation.cancel();
        try {
            store.delete(cancellation);
            throw new AssertionError("Cancelled deletion ran");
        } catch(java.util.concurrent.CancellationException expected) { }
        assert store.inventory().getInt("present")==1;
        store.delete(new NativeChatterbox.Cancellation());
        assert store.inventory().getInt("present")==0;
        System.out.println("Native tokenizer parity fixtures, checksum staging, reuse and cancellation passed.");
    }
}
