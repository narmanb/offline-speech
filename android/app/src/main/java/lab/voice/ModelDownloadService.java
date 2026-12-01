package lab.voice;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class ModelDownloadService extends Service {
    private static final int NOTIFICATION=401;
    private static final String CHANNEL="model-downloads";
    private static final String START="lab.voice.START_MODEL_DOWNLOAD";
    private static final String STOP="lab.voice.STOP_MODEL_DOWNLOAD";
    private static volatile ModelInstallJob current;
    private static NativeModelStore store;

    private final ExecutorService files=Executors.newSingleThreadExecutor();
    private ModelInstallJob owned;
    private int latestStartId;

    static synchronized NativeModelStore modelStore(Context context) throws Exception {
        if(store==null) {
            store=new NativeModelStore(context.getNoBackupFilesDir().toPath().resolve("models"),
                context.getAssets().open("chatterbox-manifest.json"));
        }
        return store;
    }

    static synchronized ModelInstallJob download(Context context) {
        if(current!=null && current.active()) {
            if(!current.canJoin()) throw new IllegalStateException("The download is stopping. Try again shortly to resume.");
            return current;
        }
        ModelInstallJob previous=current;
        ModelInstallJob next=new ModelInstallJob();
        current=next;
        try {
            Intent intent=new Intent(context,ModelDownloadService.class).setAction(START);
            if(context.startForegroundService(intent)==null)
                throw new IllegalStateException("Android did not start the download service. Retry with Voice Lab open.");
        } catch(RuntimeException error) {
            current=previous;
            next.fail(error);
        }
        return next;
    }

    static ModelInstallJob runningDownload() {
        ModelInstallJob job=current;
        return job!=null && job.canJoin() ? job : null;
    }

    static boolean busy() {
        ModelInstallJob job=current;
        return job!=null && job.active();
    }

    static void cancelCurrent() {
        ModelInstallJob job=current;
        if(job!=null) job.cancel();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent,int flags,int startId) {
        latestStartId=startId;
        ModelInstallJob requested=current;
        try {
            // A queued foreground-service start can outlive the process that launched it.
            // Always acknowledge the platform start before ending an orphaned request.
            startForeground(NOTIFICATION,notification(),ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } catch(RuntimeException error) {
            if(requested!=null) {
                requested.cancel();
                requested.fail(error);
            }
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if(intent!=null && STOP.equals(intent.getAction())) {
            if(requested!=null) requested.cancel();
            if(owned==null || !owned.active() || owned!=requested) {
                if(requested!=null) requested.fail(new java.util.concurrent.CancellationException("Model download stopped"));
                stopSelf(startId);
            }
            return START_NOT_STICKY;
        }
        if(requested==null || !requested.active()) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if(owned==requested) return START_NOT_STICKY;
        owned=requested;
        files.execute(()->{
            try {
                modelStore(this).install(true,requested.transferToken(),requested::update);
                requested.finish();
            } catch(Exception | OutOfMemoryError error) {
                requested.fail(error);
            } finally {
                getMainExecutor().execute(()->{
                    if(owned==requested && current==requested) stopSelf(latestStartId);
                });
            }
        });
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager manager=getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Model downloads",NotificationManager.IMPORTANCE_LOW));
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop=PendingIntent.getForegroundService(this,1,new Intent(this,ModelDownloadService.class)
            .setAction(STOP),PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Voice Lab model download")
            .setContentText("Downloading and verifying model files")
            .setContentIntent(open)
            .setProgress(0,0,true)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null,"Stop",stop).build())
            .build();
    }

    @Override public void onTimeout(int startId,int type) {
        if(owned!=null) {
            owned.cancel();
            owned.fail(new IOException("Android paused the download after its background time limit. Reopen Voice Lab and resume."));
        }
        stopSelf();
    }

    @Override public void onDestroy() {
        if(owned!=null && owned.active()) {
            owned.cancel();
            owned.fail(new IOException("The model download service stopped. Resume to use the saved bytes."));
        }
        files.shutdown();
        super.onDestroy();
    }
}
