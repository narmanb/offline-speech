package lab.voice;

import org.json.JSONObject;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.NoSuchFileException;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;

final class NativeModelStore {
    static final String REVISION="3cab09af388d3f02bba43443fce88c1f4525ac43";
    private static final String BASE="https://huggingface.co/onnx-community/chatterbox-ONNX/resolve/"+REVISION+"/";
    interface Progress { void update(String file,long bytes,long total); }
    record Entry(long size,String sha256) {}
    final Path root;
    final Map<String,Entry> files=new LinkedHashMap<>();

    NativeModelStore(Path root,InputStream manifest) throws Exception {
        this.root=root.resolve(REVISION);
        try (manifest) {
            JSONObject map=new JSONObject(new String(manifest.readAllBytes(),StandardCharsets.UTF_8));
            for(var keys=map.keys();keys.hasNext();) {
                String key=keys.next();
                if(key.contains("_q4f16")) continue;
                JSONObject entry=map.getJSONObject(key);
                files.put(key,new Entry(entry.getLong("size"),entry.getString("sha256")));
            }
        }
        Files.createDirectories(this.root.resolve("onnx"));
        // SAF streams cannot be resumed after process death. Only discard the
        // unpublished staging files reserved for this exact pinned inventory.
        for(String file:files.keySet()) Files.deleteIfExists(importPath(file));
    }

    JSONObject inventory() throws Exception {
        long total=0,installed=0,partial=0;
        int present=0;
        for(Map.Entry<String,Entry> entry:files.entrySet()) {
            long required=entry.getValue().size;
            total+=required;
            if(size(path(entry.getKey()))==required) { present++; installed+=required; }
            else partial+=Math.min(required,size(part(entry.getKey())));
        }
        return new JSONObject().put("present",present).put("required",files.size()).put("total",total)
            .put("installed",installed).put("partial",partial).put("free",root.toFile().getUsableSpace());
    }

    synchronized void install(boolean download,NativeChatterbox.Cancellation cancellation,Progress progress) throws Exception {
        for(String key:files.keySet()) {
            cancellation.check();
            Entry expected=files.get(key);
            Path target=path(key);
            if(verify(target,expected,cancellation)) {
                progress.update(key,expected.size,expected.size);
                continue;
            }
            if(Files.exists(target)) throw new IOException("Stored file failed verification. Import a verified replacement or remove it first. "+key);
            if(!download) throw new IOException("Install or import the missing model file "+key);
            Path pending=part(key);
            if(size(pending)>=expected.size && !verify(pending,expected,cancellation)) Files.delete(pending);
            long offset=size(pending);
            if(offset!=expected.size) {
                checkSpace(expected.size-offset);
                HttpURLConnection connection=(HttpURLConnection)new URL(BASE+key+"?download=true").openConnection();
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(15000);
                connection.setRequestProperty("Accept-Encoding","identity");
                if(offset>0) connection.setRequestProperty("Range","bytes="+offset+"-");
                try {
                    int status=connection.getResponseCode();
                    String range=connection.getHeaderField("Content-Range");
                    if(status==200 && offset>0) { offset=0; checkSpace(expected.size); }
                    else if(status!=200 && (status!=206 || range==null || !range.startsWith("bytes "+offset+"-")))
                        throw new IOException("Model download HTTP "+status+" for "+key);
                    try(InputStream stream=connection.getInputStream()) {
                        write(stream,pending,key,expected.size,offset,cancellation,progress);
                    }
                } finally { connection.disconnect(); }
            }
            if(!verify(pending,expected,cancellation)) {
                if(size(pending)>=expected.size) Files.deleteIfExists(pending);
                throw new IOException("Downloaded model file failed size or SHA-256 verification: "+key);
            }
            promote(pending,target);
        }
    }

    synchronized void importFile(String name,InputStream stream,NativeChatterbox.Cancellation cancellation,Progress progress) throws Exception {
        try(stream) {
            String key=files.keySet().stream().filter(f->f.equals(name)||f.endsWith("/"+name)).findFirst()
                .orElseThrow(()->new IOException("Unrecognized model filename: "+name));
            Entry expected=files.get(key);
            if(verify(path(key),expected,cancellation)) return;
            checkSpace(expected.size);
            Path pending=importPath(key);
            try {
                write(stream,pending,key,expected.size,0,cancellation,progress);
                if(!verify(pending,expected,cancellation)) throw new IOException("Imported file failed size or SHA-256 verification: "+name);
                promote(pending,path(key));
                Files.deleteIfExists(part(key));
            } finally { Files.deleteIfExists(pending); }
        }
    }

    synchronized void exportFile(String key,OutputStream output,NativeChatterbox.Cancellation cancellation) throws Exception {
        Entry expected=files.get(key);
        if(expected==null || !verify(path(key),expected,cancellation))
            throw new IOException("Select an installed, verified model file");
        byte[] buffer=new byte[64*1024];
        try(InputStream source=Files.newInputStream(path(key))) {
            for(int n;(n=source.read(buffer))!=-1;) {
                cancellation.check();
                output.write(buffer,0,n);
            }
        }
    }

    synchronized void delete(NativeChatterbox.Cancellation cancellation) throws IOException {
        for(String key:files.keySet()) {
            cancellation.check();
            Files.deleteIfExists(path(key));
            Files.deleteIfExists(part(key));
            Files.deleteIfExists(importPath(key));
        }
    }

    private Path path(String key){ return root.resolve(key); }
    private Path part(String key){ return root.resolve(key+".part"); }
    private Path importPath(String key){ return root.resolve(key+".import"); }

    private static long size(Path path) throws IOException {
        try {
            BasicFileAttributes info=Files.readAttributes(path,BasicFileAttributes.class);
            return info.isRegularFile()?info.size():0;
        } catch(NoSuchFileException missing) { return 0; }
    }

    private void checkSpace(long additional) throws IOException {
        if(root.toFile().getUsableSpace()<additional+64L*1024*1024)
            throw new IOException("Insufficient device storage. Free space or import fewer files at once.");
    }

    private static void promote(Path pending,Path target) throws IOException {
        Files.move(pending,target,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
    }

    private static boolean verify(Path path,Entry expected,NativeChatterbox.Cancellation cancellation) throws Exception {
        if(size(path)!=expected.size) return false;
        MessageDigest hash=MessageDigest.getInstance("SHA-256");
        byte[] buffer=new byte[64*1024];
        try(InputStream input=Files.newInputStream(path)) {
            for(int n;(n=input.read(buffer))!=-1;) {
                cancellation.check();
                hash.update(buffer,0,n);
            }
        }
        byte[] digest=hash.digest();
        StringBuilder hex=new StringBuilder(64);
        for(byte value:digest) {
            hex.append(Character.forDigit((value&255)>>>4,16));
            hex.append(Character.forDigit(value&15,16));
        }
        return expected.sha256.contentEquals(hex);
    }

    private static void write(InputStream source,Path pending,String key,long total,long offset,
                              NativeChatterbox.Cancellation cancellation,Progress progress) throws IOException {
        byte[] buffer=new byte[64*1024];
        long loaded=offset;
        long lastUpdate=0;
        try(BufferedOutputStream output=new BufferedOutputStream(Files.newOutputStream(pending,
                StandardOpenOption.CREATE,StandardOpenOption.WRITE,
                offset>0?StandardOpenOption.APPEND:StandardOpenOption.TRUNCATE_EXISTING))) {
            InputStream input=new BufferedInputStream(source);
            for(int n;(n=input.read(buffer))!=-1;) {
                cancellation.check();
                if(loaded+n>total) throw new IOException("Input exceeds pinned size for "+key);
                output.write(buffer,0,n);
                loaded+=n;
                long now=System.nanoTime();
                if(now-lastUpdate>=250_000_000L || loaded==total) {
                    progress.update(key,loaded,total);
                    lastUpdate=now;
                }
            }
        }
    }
}
