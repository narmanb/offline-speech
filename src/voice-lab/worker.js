let model,processor,Tensor,busy=false,workerPhase='idle',latestParts=null,latestPlanId=null,operation='idle',jobId;
const conditioning=new ConditioningCache();
let native=false;
const calls=new Map();
let callSequence=0;
function callNative(method,data,progress){
 return new Promise((resolve,reject)=>{
  const id=++callSequence;
  calls.set(id,{resolve,reject,progress});
  send('native-request',{id,method,data});
 });
}
function handleNativeReply(message){
 const pending=calls.get(message.id);
 if(!pending)return;
 if(message.reply==='result'||message.reply==='error'){
  calls.delete(message.id);
  if(message.reply==='result')pending.resolve(message.payload);
  else{
   const error=new Error(message.payload.message);
   error.stack=message.payload.stack||error.stack;
   error.engineLost=message.payload.engineLost;
   pending.reject(error);
  }
 }else pending.progress?.(message.reply,message.payload);
}
const send=(type,extra={})=>self.postMessage({type,...extra});
const event=(event,extra={})=>send('gen-event',{event,jobId,...extra});
setInterval(()=>{const mem=performance.memory;send('heartbeat',{phase:workerPhase,heap:mem?.usedJSHeapSize??null});},3000);
function instrumentSessions(m){
 const sessions=m.sessions;const hooked=[];if(!sessions)return hooked;
 for(const name of ['embed_tokens','speech_encoder','language_model','conditional_decoder']){
  const session=sessions[name];if(!session||typeof session.run!=='function')continue;
  const original=session.run;try{session.run=async function(...args){const t=performance.now();event('session-start',{name});try{const out=await original.apply(this,args);event('session-done',{name,ms:performance.now()-t});return out;}catch(e){send('worker-diagnostic',{text:name+' inference failed: '+(e?.message||String(e))});throw e;}};if(session.run!==original)hooked.push(name);}catch(e){send('worker-diagnostic',{text:'Could not attach session diagnostics: '+name});}
 }return hooked;
}
const MODEL='onnx-community/chatterbox-ONNX', REV='3cab09af388d3f02bba43443fce88c1f4525ac43';
const RUNTIME='https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0';
self.onmessage=async({data})=>{
 if(data.type==='native-reply'){handleNativeReply(data);return;}
 if(busy){send('error',{stage:data.type,jobId:data.jobId,message:'Worker rejected request: still busy'});return;}busy=true;jobId=data.jobId;workerPhase=data.type;operation=data.type;send('heartbeat',{phase:workerPhase,heap:null});if(data.type==='generate')send('accepted',{jobId:data.jobId});
 try{
 if(data.type==='load'&&data.device==='android-cpu'){
   native=true;
   const status=await callNative('load',{download:data.download,reattach:data.reattach,threads:data.threads},(type,detail)=>send('native-'+type,detail));
   send('worker-diagnostic',{text:'ONNX Runtime 1.23.2 · native Android CPU · '+data.threads+' threads'+(status.processPssKiB>0?' · app PSS '+status.processPssKiB+' KiB at load':'')});
   send('ready');
 }else if(data.type==='load'){
   self.postMessage({type:'status',text:'Loading the browser runtime…'});
   const lib=await import(RUNTIME);const {ChatterboxModel,AutoProcessor,env}=lib;Tensor=lib.Tensor;send('worker-diagnostic',{text:'Runtime 4.3.0 imported; secureContext='+self.isSecureContext+'; crossOriginIsolated='+self.crossOriginIsolated});
   if(!ChatterboxModel||!AutoProcessor||!Tensor)throw Error('Browser runtime has no Chatterbox implementation.');
   // Transformers.js requires at least one model source to be enabled, even with a custom cache.
   // Map its local source to a virtual path that is backed only by our prepared files.
   env.allowLocalModels=true;env.allowRemoteModels=false;
   const localRoot='https://voice-lab.invalid/models/';
   env.localModelPath=localRoot;
   if(env.backends?.onnx?.wasm){env.backends.onnx.wasm.numThreads=1;env.backends.onnx.wasm.proxy=false;}
   const localPrefix=localRoot+MODEL+'/';
   const remotePrefix='https://huggingface.co/'+MODEL+'/resolve/'+REV+'/';
   const files=new Map(data.files||[]),cacheNames=new Map(data.entries||[]);
   function localKey(input){
    const u=typeof input==='string'?input:input instanceof URL?input.href:input?.url;
    if(typeof u!=='string')return null;
    const prefix=u.startsWith(localPrefix)?localPrefix:u.startsWith(remotePrefix)?remotePrefix:null;
    if(!prefix)return null;
    return decodeURIComponent(u.slice(prefix.length).split('?')[0].split('#')[0]);
   }
   async function readLocal(input){
    const key=localKey(input);if(!key)return undefined;
    if(data.manual){const file=files.get(key);return file?new Response(file,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(file.size)}}):undefined;}
    const cacheName=cacheNames.get(key);if(!cacheName)return undefined;
    return (await caches.open(cacheName)).match(remotePrefix+key);
   }
   env.useBrowserCache=false;env.useCustomCache=true;
   env.customCache={match:readLocal,async put(){}};
   // If the library falls back to fetching its virtual local path, resolve it in memory.
   // Missing optional files return a local 404. No model file is requested over the network.
   const realFetch=self.fetch.bind(self);
   self.fetch=async(input,options)=>{
    const url=typeof input==='string'?input:input instanceof URL?input.href:input?.url;
    if(typeof url==='string'&&(url.startsWith(localRoot)||url.startsWith('https://huggingface.co/'+MODEL+'/'))){
     return await readLocal(input)||new Response(null,{status:404,statusText:'Model file not present in prepared local files'});
    }
    return realFetch(input,options);
   };
   if(data.device==='webgpu'){send('worker-diagnostic',{text:'Requesting WebGPU adapter'});const adapter=await self.navigator.gpu?.requestAdapter();if(!adapter)throw Error('WebGPU is unavailable. Try CPU / WASM.');const info=adapter.info;send('worker-diagnostic',{text:'WebGPU adapter available; vendor='+(info?.vendor||'not exposed')+'; architecture='+(info?.architecture||'not exposed')+'; shader-f16='+adapter.features.has('shader-f16')+'; maxBufferSize='+adapter.limits.maxBufferSize});}
   const dtype={embed_tokens:'fp32',speech_encoder:'fp32',language_model:data.device==='webgpu'?'q4f16':'q4',conditional_decoder:'fp32'};
   const options={revision:REV,local_files_only:true,progress_callback:p=>self.postMessage({type:'progress',file:p.file||p.name||'',status:p.status,progress:p.progress,loaded:p.loaded,total:p.total})};
   self.postMessage({type:'stage',stage:'processor'});
   processor=await AutoProcessor.from_pretrained(MODEL,options);send('worker-diagnostic',{text:'Text processor ready'});
   self.postMessage({type:'stage',stage:'sessions'});
   model=await ChatterboxModel.from_pretrained(MODEL,{...options,device:chatterboxDevice(data.device),dtype});
   if(data.device==='webgpu')send('worker-diagnostic',{text:'WebGPU language model and decoder; CPU / WASM reference encoder and embeddings.'});
   env.allowRemoteModels=false;
   const hooked=instrumentSessions(model);send('session-hooks',{hooked});
   self.postMessage({type:'ready'});
 }else if(data.type==='generate'){
   if(!model&&!native)throw Error('Model is not loaded');
   const refs=new Map(data.refs||[]),plan=data.plan;
   if(!Array.isArray(plan)||!plan.length)throw Error('Missing generation plan');
   const regenerating=Number.isInteger(data.regenIndex);
   if(regenerating&&(!latestParts||latestPlanId!==data.planId||latestParts.length!==plan.length))throw Error('Original segment cache is unavailable; generate the full passage again.');
   const parts=regenerating?latestParts.slice():new Array(plan.length);
   for(let i=0;i<plan.length;i++){
    if(regenerating&&i!==data.regenIndex)continue;
    const p=plan[i];event('chunk',{index:i+1,total:plan.length});
    if(p.kind==='pause'){parts[i]=new Float32Array(Math.round(p.ms*24));event('chunk-done',{index:i+1,total:plan.length});continue;}
    const t=performance.now();
    let part;
    if(native){
     operation='segment '+(i+1)+' native voice encoding';
     let {reused,missing}=await callNative('prepare',{key:p.refKey});
     if(missing){
      event('voice-start');
      const audio=refs.get(p.refKey);
      if(!audio?.byteLength)throw Error('Missing reference for segment '+(i+1));
      ({reused}=await callNative('prepare',{key:p.refKey,audio}));
     }
     event('voice-done',{reused,ms:performance.now()-t});
     operation='segment '+(i+1)+' native speech inference';
     event('generate-start');
     const result=await callNative('speak',{key:p.refKey,text:p.text,exaggeration:p.strength/100},(type,detail)=>event(type,detail));
     part=new Float32Array(result.audio);
    }else{
     const {value:speaker,reused}=await conditioning.get(p.refKey,async()=>{
      operation='segment '+(i+1)+' voice encoding';event('voice-start');
      const audio=new Float32Array(refs.get(p.refKey));
      if(!audio.length)throw Error('Missing reference for segment '+(i+1));
      return model.encode_speech(new Tensor('float32',audio,[1,audio.length]));
     });
     event('voice-done',{reused,ms:performance.now()-t});
     operation='segment '+(i+1)+' text processing';const inputs=await processor._call(p.text);
     operation='segment '+(i+1)+' speech inference';event('generate-start');let result;
     try{
      result=await model.generate({...inputs,...speaker,exaggeration:p.strength/100,max_new_tokens:256});
      part=Float32Array.from(result.data);
     }finally{
      if(typeof result?.dispose==='function'){try{result.dispose();}catch(e){send('worker-diagnostic',{text:'Output disposal warning: '+e.message});}}
     }
    }
    if(!part.length||!part.every(Number.isFinite)||!part.some(v=>Math.abs(v)>.001))throw Error('Invalid or silent speech in segment '+(i+1));
    operation='segment '+(i+1)+' audio effects';parts[i]=processSpeech(part,p);
    event('chunk-done',{index:i+1,total:plan.length});
   }
   operation='joining waveform';event('waveform');
   const audio=joinSpeech(plan,parts);latestParts=parts;latestPlanId=data.planId;
   self.postMessage({type:'audio',jobId:data.jobId,audio:audio.buffer},[audio.buffer]);
 }
 }catch(e){self.postMessage({type:'error',message:e?.message||String(e),stack:e?.stack||'',engineLost:!!e?.engineLost,operation,stage:data.type,jobId:data.jobId});}finally{busy=false;workerPhase='idle';}
};