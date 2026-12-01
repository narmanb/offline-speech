package lab.voice;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** A model transfer has its own lifetime. A UI client can stop waiting independently. */
final class ModelInstallJob {
    private record Progress(long loaded,long total) {}
    private final Map<String,Progress> progress=new LinkedHashMap<>();
    private final CompletableFuture<Void> completion=new CompletableFuture<>();
    private final NativeChatterbox.Cancellation transfer=new NativeChatterbox.Cancellation();
    private volatile boolean cancelling;

    NativeChatterbox.Cancellation transferToken() { return transfer; }
    boolean active() { return !completion.isDone(); }
    boolean canJoin() { return active() && !cancelling; }
    void cancel() { cancelling=true; transfer.cancel(); }
    void finish() { completion.complete(null); }
    void fail(Throwable error) { completion.completeExceptionally(error); }

    synchronized void update(String file,long loaded,long total) {
        progress.put(file,new Progress(loaded,total));
    }

    private synchronized Map<String,Progress> snapshot() { return new LinkedHashMap<>(progress); }

    void await(NativeChatterbox.Cancellation client,NativeModelStore.Progress listener) throws Exception {
        Map<String,Progress> previous=Map.of();
        boolean complete=false;
        while(!complete) {
            client.check();
            try {
                completion.get(250,TimeUnit.MILLISECONDS);
                complete=true;
            } catch(TimeoutException ignored) {
                // Continue delivering transfer progress until the client detaches or the transfer ends.
            } catch(ExecutionException failure) {
                Throwable cause=failure.getCause();
                if(cause instanceof Exception error) throw error;
                if(cause instanceof Error error) throw error;
                throw new IllegalStateException(cause);
            }
            client.check();
            Map<String,Progress> current=snapshot();
            for(var entry:current.entrySet()) {
                Progress value=entry.getValue();
                if(!value.equals(previous.get(entry.getKey()))) listener.update(entry.getKey(),value.loaded,value.total);
            }
            previous=current;
        }
    }
}
