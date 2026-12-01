package lab.voice;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String ORIGIN="https://appassets.androidplatform.net";
    private static final String PAGE=ORIGIN+"/index.html";
    private static final int OPEN=1, IMPORT=2, SAVE=3, MAX_EXPORT=128*1024*1024, MAX_MESSAGE=4*1024*1024, EXPORT_CHUNK=256*1024;
    private final ExecutorService engineThread=Executors.newSingleThreadExecutor();
    private final ExecutorService exportThread=Executors.newSingleThreadExecutor();
    private NativeChatterbox.Cancellation token=new NativeChatterbox.Cancellation();
    private NativeChatterbox engine;
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private Reply pendingImport,pendingSave;
    private long exportSize;
    private String exportModelKey;
    private ExportTransfer transfer;
    private volatile boolean destroyed;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if(!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            android.widget.TextView error=new android.widget.TextView(this);
            error.setText("Update Android System WebView to use Voice Lab.");
            setContentView(error);
            return;
        }
        web=new WebView(this);
        setContentView(web);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {
                return !PAGE.equals(request.getUrl().toString());
            }
            @Override public boolean onRenderProcessGone(WebView view,RenderProcessGoneDetail detail) {
                token.cancel();
                token=new NativeChatterbox.Cancellation();
                engineThread.execute(MainActivity.this::closeEngine);
                var restart=new android.widget.Button(MainActivity.this);
                restart.setText("Voice Lab stopped. Tap to reopen.");
                restart.setOnClickListener(v->recreate());
                setContentView(restart);
                view.destroy();
                web=null;
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                if(PAGE.equals(request.getUrl().toString()) && "GET".equals(request.getMethod())) {
                    try {
                        var html=new WebResourceResponse("text/html","UTF-8",getAssets().open("index.html"));
                        html.setResponseHeaders(java.util.Map.of("Content-Security-Policy",
                            "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; "+
                            "worker-src blob:; media-src blob: data:; connect-src blob:; img-src blob: data:"));
                        return html;
                    } catch(Exception ignored) { }
                }
                return new WebResourceResponse("text/plain","UTF-8",403,"Denied",java.util.Map.of(),
                    new ByteArrayInputStream(new byte[0]));
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params) {
                if(fileCallback!=null) fileCallback.onReceiveValue(null);
                fileCallback=callback;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE);
                if(params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
                try { startActivityForResult(pick,OPEN); }
                catch(RuntimeException error) { fileCallback=null; callback.onReceiveValue(null); }
                return true;
            }
        });
        WebViewCompat.addWebMessageListener(web,"VoiceLabNative",Set.of(ORIGIN),(view,message,origin,main,proxy)->{
            if(!main || !ORIGIN.equals(origin.toString()) || !PAGE.equals(view.getUrl())) return;
            try {
                String raw=message.getData();
                if(raw==null || raw.length()>MAX_MESSAGE) return;
                JSONObject request=new JSONObject(raw);
                Reply reply=new Reply(request.getLong("id"),proxy);
                try { dispatch(request,reply); }
                catch(Exception error) { reply.fail(error); }
            } catch(Exception ignored) { }
        });
        web.loadUrl(PAGE);
    }

    private void dispatch(JSONObject request,Reply reply) throws Exception {
        String method=request.getString("method");
        switch(method) {
            case "unload" -> {
                if(request.optBoolean("cancelDownload")) ModelDownloadService.cancelCurrent();
                token.cancel();
                token=new NativeChatterbox.Cancellation();
                engineThread.execute(()->{closeEngine(); reply.done(null);});
            }
            case "import" -> {
                requireModelFilesIdle();
                if(pendingImport!=null) throw new IllegalStateException("A model selection is open");
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE)
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);
                startActivityForResult(pick,IMPORT);
                pendingImport=reply;
            }
            case "export-model" -> {
                requireModelFilesIdle();
                if(pendingSave!=null) throw new IllegalStateException("A save dialog is open");
                String key=request.getString("file");
                if(!key.matches("(onnx/)?[a-zA-Z0-9_.-]{1,100}") || key.contains(".."))
                    throw new IllegalArgumentException("Invalid model file");
                Intent save=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE,key.substring(key.lastIndexOf('/')+1));
                startActivityForResult(save,SAVE);
                exportModelKey=key;
                pendingSave=reply;
            }
            case "export-begin" -> {
                if(pendingSave!=null) throw new IllegalStateException("A save dialog is open");
                String name=request.getString("name");
                if(!name.matches("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}")) throw new IllegalArgumentException("Invalid export filename");
                String mime=switch(request.getString("mime")) {
                    case "audio/wav" -> "audio/wav";
                    case "application/json" -> "application/json";
                    case "text/plain" -> "text/plain";
                    default -> throw new IllegalArgumentException("Invalid export type");
                };
                long size=request.getLong("size");
                if(size<0 || size>MAX_EXPORT) throw new IllegalArgumentException("Export size exceeds 128 MiB");
                Intent save=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime).putExtra(Intent.EXTRA_TITLE,name);
                startActivityForResult(save,SAVE);
                exportSize=size;
                pendingSave=reply;
            }
            case "export-chunk","export-end","export-abort" -> {
                exportThread.execute(()->{
                    try { reply.done(continueExport(method,request)); }
                    catch(Exception error) { reply.fail(error); }
                });
            }
            case "inventory","load","delete","prepare","speak" -> {
                var job=token;
                ModelInstallJob download=null;
                if(method.equals("load")) {
                    if(request.optBoolean("reattach")) download=ModelDownloadService.runningDownload();
                    else if(request.optBoolean("download")) download=ModelDownloadService.download(this);
                }
                ModelInstallJob attached=download;
                engineThread.execute(()->{
                    try { job.check(); reply.done(execute(method,request,reply,job,attached)); }
                    catch(Exception error) { reply.fail(error); }
                    catch(OutOfMemoryError error) { closeEngine(); reply.fail(new Exception("Native engine exceeded available memory",error),true); }
                });
            }
            default -> throw new IllegalArgumentException("Unsupported engine command");
        }
    }

    private JSONObject execute(String method,JSONObject request,Reply reply,NativeChatterbox.Cancellation job,
                               ModelInstallJob download) throws Exception {
        switch(method) {
            case "inventory": return modelStore().inventory().put("downloading",ModelDownloadService.runningDownload()!=null);
            case "delete":
                requireModelFilesIdle();
                closeEngine();
                modelStore().delete(job);
                return modelStore().inventory();
            case "load":
                closeEngine();
                if(download!=null) download.await(job,reply::progress);
                else modelStore().install(false,job,reply::progress);
                job.check();
                reply.event("initializing","",0);
                int threads=request.optInt("threads",2);
                if(!Set.of(1,2,4,6,8).contains(threads)) throw new IllegalArgumentException("Unsupported CPU thread count");
                engine=new NativeChatterbox(modelStore().root,threads,reply::event,job);
                return new JSONObject().put("backend","android-cpu").put("threads",threads).put("sampleRate",24000)
                    .put("processPssKiB",android.os.Debug.getPss());
            case "prepare":
                NativeChatterbox loaded=requireEngine();
                String key=key(request);
                if(!request.has("audio")) return new JSONObject().put("missing",!loaded.hasConditioning(key)).put("reused",loaded.hasConditioning(key));
                boolean reused=loaded.prepare(key,decodeReference(request.getString("audio")),job,reply::event);
                return new JSONObject().put("reused",reused);
            case "speak":
                float[] wave=requireEngine().speak(key(request),request.getString("text"),
                    (float) request.getDouble("exaggeration"),job,reply::event);
                if(wave.length>24000*60) throw new IllegalStateException("Segment exceeded Android audio transport limit");
                ByteBuffer encoded=ByteBuffer.allocate(wave.length*4).order(ByteOrder.LITTLE_ENDIAN);
                encoded.asFloatBuffer().put(wave);
                return new JSONObject().put("audio",Base64.encodeToString(encoded.array(),Base64.NO_WRAP));
            default: throw new IllegalArgumentException("Unsupported operation");
        }
    }

    private static String key(JSONObject request) throws Exception {
        String key=request.getString("key");
        if(key.isEmpty() || key.length()>512) throw new IllegalArgumentException("Invalid reference key");
        return key;
    }

    private static float[] decodeReference(String data) {
        if(data.isEmpty()) return null;
        if(data.length()>3_840_000) throw new IllegalArgumentException("Reference has too many samples");
        byte[] bytes=Base64.decode(data,Base64.DEFAULT);
        if(bytes.length%4!=0) throw new IllegalArgumentException("Corrupt reference audio");
        float[] samples=new float[bytes.length/4];
        ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(samples);
        return samples;
    }

    private static void requireModelFilesIdle() {
        if(ModelDownloadService.busy())
            throw new IllegalStateException("Finish or stop the current download before changing model files.");
    }

    private NativeModelStore modelStore() throws Exception {
        return ModelDownloadService.modelStore(this);
    }

    private NativeChatterbox requireEngine() {
        if(engine==null) throw new IllegalStateException("Load the native model first");
        return engine;
    }

    private void closeEngine() {
        if(engine!=null) { engine.close(); engine=null; }
    }

    private JSONObject continueExport(String method,JSONObject request) throws Exception {
        if(transfer==null || transfer.id!=request.getLong("session"))
            throw new IllegalStateException("No matching export in progress");
        if(method.equals("export-chunk")) {
            String encoded=request.getString("data");
            if(encoded.length()>((EXPORT_CHUNK+2)/3)*4) throw new IllegalArgumentException("Export chunk exceeds limit");
            byte[] bytes=Base64.decode(encoded,Base64.DEFAULT);
            if(bytes.length>EXPORT_CHUNK || transfer.total+bytes.length>transfer.size)
                throw new IllegalArgumentException("Unexpected export size");
            transfer.out.write(bytes);
            transfer.total+=bytes.length;
            return null;
        }
        boolean complete=transfer.total==transfer.size;
        closeTransfer();
        if(method.equals("export-end")&&!complete) throw new IllegalStateException("Export did not receive all bytes");
        return null;
    }

    private void closeTransfer() throws java.io.IOException {
        if(transfer==null) return;
        OutputStream out=transfer.out;
        transfer=null;
        out.close();
    }

    private static final class ExportTransfer {
        final long id,size;
        final OutputStream out;
        long total;
        ExportTransfer(long id,long size,OutputStream out) { this.id=id; this.size=size; this.out=out; }
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        List<Uri> selected=new ArrayList<>();
        if(result==RESULT_OK && data!=null) {
            ClipData clip=data.getClipData();
            if(clip!=null) for(int i=0;i<clip.getItemCount();i++) selected.add(clip.getItemAt(i).getUri());
            else if(data.getData()!=null) selected.add(data.getData());
        }
        if(request==OPEN && fileCallback!=null) {
            fileCallback.onReceiveValue(selected.isEmpty()?null:selected.toArray(new Uri[0]));
            fileCallback=null;
        }
        if(request==IMPORT && pendingImport!=null) {
            Reply reply=pendingImport;
            pendingImport=null;
            var job=token;
            engineThread.execute(()->{
                try {
                    if(selected.isEmpty()) { reply.done(modelStore().inventory()); return; }
                    requireModelFilesIdle();
                    for(Uri uri:selected) {
                        job.check();
                        String name;
                        try(Cursor cursor=getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
                            if(cursor==null || !cursor.moveToFirst()) throw new IllegalArgumentException("Cannot read filename");
                            name=cursor.getString(0);
                        }
                        InputStream input=getContentResolver().openInputStream(uri);
                        if(input==null) throw new IllegalArgumentException("Cannot open selected file");
                        modelStore().importFile(name,input,job,reply::progress);
                    }
                    reply.done(modelStore().inventory());
                } catch(Exception error) { reply.fail(error); }
            });
        }
        if(request==SAVE && pendingSave!=null) {
            Reply reply=pendingSave;
            String modelKey=exportModelKey;
            long size=exportSize;
            pendingSave=null;
            exportSize=0;
            exportModelKey=null;
            if(selected.isEmpty()) { reply.done(null); return; }
            if(modelKey!=null) {
                var job=token;
                engineThread.execute(()->{
                    try {
                        requireModelFilesIdle();
                        try(OutputStream out=getContentResolver().openOutputStream(selected.get(0),"wt")) {
                            if(out==null) throw new IllegalArgumentException("Cannot open selected document");
                            modelStore().exportFile(modelKey,out,job);
                        }
                        reply.done(new JSONObject().put("saved",true));
                    } catch(Exception error) { reply.fail(error); }
                });
                return;
            }
            exportThread.execute(()->{
                try {
                    if(transfer!=null) throw new IllegalStateException("Another export is still in progress");
                    OutputStream out=getContentResolver().openOutputStream(selected.get(0),"wt");
                    if(out==null) throw new IllegalArgumentException("Cannot write selected document");
                    transfer=new ExportTransfer(reply.id,size,out);
                    reply.done(new JSONObject().put("session",reply.id));
                } catch(Exception error) { reply.fail(error); }
            });
        }
    }

    @Override protected void onDestroy() {
        destroyed=true;
        token.cancel();
        engineThread.execute(this::closeEngine);
        engineThread.shutdown();
        exportThread.execute(()->{try { closeTransfer(); } catch(Exception ignored) { }});
        exportThread.shutdown();
        if(web!=null) web.destroy();
        super.onDestroy();
    }

    private final class Reply {
        private final long id;
        private final JavaScriptReplyProxy proxy;
        Reply(long id,JavaScriptReplyProxy proxy) { this.id=id; this.proxy=proxy; }

        void done(JSONObject body) { send("result",body); }
        void fail(Exception error) { fail(error,false); }
        void fail(Exception error,boolean engineLost) {
            try { send("error",new JSONObject().put("message",String.valueOf(error.getMessage())).put("engineLost",engineLost)
                .put("stack",android.util.Log.getStackTraceString(error))); }
            catch(Exception ignored) { }
        }
        void event(String type,String name,long ms) {
            try { send(type,new JSONObject().put("name",name).put("ms",ms)); }
            catch(Exception ignored) { }
        }
        void progress(String file,long loaded,long total) {
            try { send("download",new JSONObject().put("file",file).put("loaded",loaded).put("total",total)); }
            catch(Exception ignored) { }
        }
        private void send(String type,JSONObject body) {
            try {
                String value=new JSONObject().put("id",id).put("type",type).put("data",body==null?JSONObject.NULL:body).toString();
                runOnUiThread(()->{if(!destroyed) proxy.postMessage(value);});
            } catch(Exception ignored) { }
        }
    }
}
