// The shell injects this channel solely into the bundled, main-frame origin.
const nativeBridge = globalThis.VoiceLabNative ? (() => {
 const requests = new Map();
 let sequence = 0;
 const channel = globalThis.VoiceLabNative;
 channel.onmessage = ({data}) => {
  const reply = JSON.parse(data);
  const pending = requests.get(reply.id);
  if (!pending) return;
  if (reply.type === 'result' || reply.type === 'error') {
   requests.delete(reply.id);
   if (reply.type === 'result') pending.resolve(reply.data);
   else {
    const error = new Error(reply.data.message);
    error.stack = reply.data.stack || error.stack;
    error.engineLost = reply.data.engineLost;
    pending.reject(error);
   }
  } else pending.progress?.(reply.type, reply.data);
 };
 return {
  request(method, data = {}, progress) {
   return new Promise((resolve, reject) => {
    const id = ++sequence;
    requests.set(id, {resolve, reject, progress});
    try { channel.postMessage(JSON.stringify({id, method, ...data})); }
    catch (error) { requests.delete(id); reject(error); }
   });
  },
 };
})() : null;

async function relayNative(worker, message, isCurrent) {
 const {id, method, data} = message;
 const reply = (type, payload, transfer = []) => {
  if (isCurrent()) worker.postMessage({type:'native-reply', id, reply:type, payload}, transfer);
 };
 try {
  if (data.audio instanceof ArrayBuffer) data.audio = toBase64(data.audio);
  const result = await nativeBridge.request(method,data,(type,details)=>reply(type,details));
  if (method === 'speak') {
   const audio = Uint8Array.from(atob(result.audio), char => char.charCodeAt(0)).buffer;
   reply('result',{audio},[audio]);
  } else reply('result',result);
 } catch(error) {
  reply('error',{message:error.message,stack:error.stack,engineLost:error.engineLost});
 }
}

let androidSaving=false;
async function saveLocalFile(blob,name) {
 if(nativeBridge){
  if(androidSaving)throw Error('An export is already in progress.');
  if(blob.size>128*1024*1024)throw Error('Export is limited to 128 MiB on Android.');
  androidSaving=true;
  const safe=name.replace(/[^a-zA-Z0-9_.-]/g,'-').slice(0,159);
  let session;
  try{
   const selected=await nativeBridge.request('export-begin',{name:safe,mime:blob.type.split(';')[0],size:blob.size});
   if(!selected)return false;
   session=selected.session;
   const chunkSize=256*1024;
   for(let offset=0;offset<blob.size;offset+=chunkSize){
    const slice=await blob.slice(offset,offset+chunkSize).arrayBuffer();
    await nativeBridge.request('export-chunk',{session,data:toBase64(slice)});
   }
   await nativeBridge.request('export-end',{session});
   return true;
  }catch(error){
   if(session)await nativeBridge.request('export-abort',{session}).catch(()=>{});
   throw error;
  }finally{androidSaving=false;}
 }
 const url=URL.createObjectURL(blob);
 const link=document.createElement('a');link.href=url;link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
 return true;
}

function reportSaveFailure(error) {
 const message='Save failed: '+error.message;
 $('result-status').textContent=message;
 logDiag(message);
}

function setupNativeUi() {
 if (!nativeBridge) return;
 const select=$('device');
 select.replaceChildren(new Option('Native Android CPU · ONNX Runtime','android-cpu'));
 $('native-tools').hidden=false;
 $('browser-files').hidden=true;
 $('browser-cache-note').hidden=true;
 $('test-gpu').hidden=true;
 $('retry').textContent='Reconnect / retry load';
 $('load-intro').textContent='Original Chatterbox runs on the Android CPU. Install approximately 1.55 GB of verified model files once. The download can continue when you switch apps. Speech and voice references stay on this device.';
 $('native-import').onclick=async()=>{
  if (phase!=='idle'||cacheBusy) return;
  cacheBusy=true;
  phaseSet(phase);
  try {
   await nativeBridge.request('import',{},(type,info)=>{
    if(type==='download')$('manager-status').textContent='Importing '+info.file+' · '+displayBytes(info.loaded)+' / '+displayBytes(info.total);
   });
   $('manager-status').textContent='Model file selection complete.';
  } catch(e) {
   $('manager-status').textContent='Import failed: '+e.message;
  } finally {
   cacheBusy=false;
   phaseSet(phase);
   refreshModelCache();
  }
 };
 document.addEventListener('click',event=>{
  const link=event.target.closest?.('a[download]');
  if(!link?.href.startsWith('blob:')) return;
  event.preventDefault();
  (async()=>{
   try {
    const blob=await (await fetch(link.href)).blob();
    await saveLocalFile(blob,link.download);
   } catch(e) {reportSaveFailure(e);}
  })();
 },true);
}
