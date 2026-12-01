import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import puppeteer from 'puppeteer-core';

const html=await fs.readFile('dist/VoiceLab-Chatterbox-browser-test.html');
const server=createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url='http://127.0.0.1:'+server.address().port;
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 await page.goto(url);
 await page.waitForFunction(()=>document.querySelector('#cache-state').textContent.includes('No accessible'));
 await page.waitForFunction(()=>voiceLibraryReady);
 assert.equal(await page.$$('#samples button').then(list=>list.length),6);
 await page.evaluate(()=>{
  // Exercise the real UI and lifecycle while replacing only the inference worker.
  window.Worker=class extends EventTarget {
   terminate(){this.terminated=true;}
   postMessage(job){
    setTimeout(()=>{
     if(this.terminated)return;
     const dispatch=message=>{if(!this.terminated)this.onmessage({data:message});};
     if(job.type==='load'){dispatch({type:'ready'});return;}
     dispatch({type:'accepted',jobId:job.jobId});
     if(window.simulate==='hold')return;
     if(window.simulate==='loss'){
      window.simulate='';
      dispatch({type:'error',stage:'generate',jobId:job.jobId,message:'Device has been lost'});
      return;
     }
     dispatch({type:'error',stage:'generate',jobId:job.jobId-1,message:'stale'});
     dispatch({type:'gen-event',event:'chunk',index:99,total:99,jobId:job.jobId-1});
     dispatch({type:'audio',jobId:job.jobId,audio:Float32Array.from({length:24000},(_,i)=>.2*Math.sin(i/17)).buffer});
    },20);
   }
  };
  prepareModelFiles=async()=>{};
  document.querySelector('#auto-recover').checked=true;
  const backend=document.querySelector('#device');backend.value='webgpu';
  const text=document.querySelector('#text');
  text.value='The bear [pitch+2] ate my food! [pause=500ms][speed=80%] Where is it?';
  text.dispatchEvent(new Event('input'));
 });
 await page.$eval('#preview-script',el=>el.closest('details').open=true);
 await page.$eval('#preview-script',el=>el.click());
 assert.match(await page.$eval('#script-plan',el=>el.textContent),/Pause 500 ms/);
 await page.$eval('#load',el=>el.click());
 await page.waitForFunction(()=>phase==='ready');
 const warmSerial=await page.evaluate(()=>serial);
 for(let i=1;i<=10;i++){
  await page.$eval('#generate',el=>el.click());
  await page.waitForFunction(n=>phase==='ready'&&historyRows.size===n,{timeout:30_000},i);
 }
 assert.equal(await page.evaluate(()=>serial),warmSerial);
 assert.equal(await page.$eval('#generate',el=>el.disabled),false);
 assert.doesNotMatch(await page.$eval('#chunk-status',el=>el.textContent),/99/);
 await page.$eval('#regen-segment',el=>el.closest('details').open=true);
 await page.$eval('#regen-segment',el=>el.click());
 await page.waitForFunction(()=>phase==='ready'&&historyRows.size===11);
 await page.evaluate(()=>window.simulate='hold');
 await page.$eval('#generate',el=>el.click());
 await page.waitForFunction(()=>phase==='generating');
 await page.$eval('#cancel-generation',el=>el.click());
 await page.waitForFunction(()=>phase==='idle'&&historyRows.size===11);
 await page.evaluate(()=>window.simulate='loss');
 await page.$eval('#load',el=>el.click());
 await page.waitForFunction(()=>phase==='ready');
 await page.$eval('#generate',el=>el.click());
 await page.waitForFunction(()=>phase==='ready'&&document.querySelector('#recovery-status').textContent.includes('reloaded')).catch(async error=>{
  console.error(await page.evaluate(()=>({phase,recovery:$('recovery-status').textContent,status:$('status').textContent,log:$('diag-log').textContent.slice(-2500)})));
  throw error;
 });
 assert.equal(await page.evaluate(()=>historyRows.size),11);
 await page.evaluate(()=>historyQueue);
 await page.reload();
 await page.waitForFunction(()=>historyRows.size===11);
 assert.deepEqual(errors,[]);
 console.log('Simulated browser worker: ten warm jobs, stale events ignored, partial regeneration, cancellation, GPU recovery, history survives reload.');

 const native=await browser.newPage();
 const messages=[];
 await native.exposeFunction('observeBridge',message=>messages.push(message));
 await native.evaluateOnNewDocument(()=>{
  const refs=new Set();
  window.VoiceLabNative={
   onmessage:null,
   postMessage(value){
    const m=JSON.parse(value),{id}=m;
    window.observeBridge({method:m.method,key:m.key,hasAudio:!!m.audio,cancelDownload:m.cancelDownload,download:m.download,reattach:m.reattach});
    const respond=(type,data)=>this.onmessage({data:JSON.stringify({id,type,data})});
    setTimeout(()=>{
     switch(m.method){
      case 'inventory':
       respond('result',{present:13,required:13,total:1550000000,installed:1550000000,partial:0,free:2000000000,downloading:location.search==='?reattach'});
       break;
      case 'load':
       respond('initializing',{});
       for(const name of ['embed_tokens','speech_encoder','language_model','conditional_decoder'])respond('session-ready',{name,ms:40});
       respond('result',{backend:'android-cpu'});break;
      case 'prepare':
       if(refs.has(m.key)){respond('result',{reused:true});break;}
       if(!m.audio){respond('result',{missing:true});break;}
       refs.add(m.key);respond('result',{reused:false});break;
      case 'speak':{
       const wave=new Uint8Array(Float32Array.from({length:500},(_,i)=>Math.sin(i/17)*.2).buffer);
       respond('session-start',{name:'language_model'});
       respond('session-done',{name:'language_model',ms:20});
       respond('result',{audio:btoa(String.fromCharCode(...wave))});break;
      }
      case 'unload':refs.clear();respond('result',null);break;
      case 'export-begin':respond('result',{session:id});break;
      case 'export-chunk':case 'export-end':respond('result',null);break;
     }
    },0);
   },
  };
 });
 await native.goto(url);
 await native.waitForFunction(()=>document.querySelector('#cache-state').textContent.includes('pinned CPU'));
 assert.equal(await native.$eval('#device',el=>el.value),'android-cpu');
 await native.$eval('#load',el=>el.click());
 await native.waitForFunction(()=>phase==='ready');
 await native.$eval('#generate',el=>el.click());
 await native.waitForFunction(()=>phase==='ready'&&historyRows.size===12);
 await native.$eval('#generate',el=>el.click());
 await native.waitForFunction(()=>phase==='ready'&&historyRows.size===13);
 assert.equal(messages.filter(m=>m.method==='prepare'&&m.hasAudio).length,1);
 assert.equal(messages.filter(m=>m.method==='load').length,1);
 await native.$eval('#export-script',el=>el.click());
 await native.waitForFunction(()=>!androidSaving);
 assert.equal(messages.filter(m=>m.method==='export-begin').length,1);
 assert.equal(messages.filter(m=>m.method==='export-chunk').length,1);
 assert.equal(messages.filter(m=>m.method==='export-end').length,1);
 await native.$eval('#stop',el=>el.click());
 await native.waitForFunction(()=>phase==='idle');
 assert.equal(await native.evaluate(()=>historyRows.size),13);
 assert.equal(messages.findLast(m=>m.method==='unload').cancelDownload,true,'Stop should explicitly cancel the model download');
 await native.goto(url+'?reattach');
 await native.waitForFunction(()=>phase==='ready',{timeout:4000});
 const reattachedLoad=messages.findLast(m=>m.method==='load');
 assert.equal(messages.filter(m=>m.method==='load').length,2,'A recreated page should rejoin the running download automatically');
 assert.equal(reattachedLoad.reattach,true);
 assert.equal(reattachedLoad.download,false,'Reattachment must not start another download');
 await native.evaluate(()=>cleanup('Worker restarted.'));
 await native.waitForFunction(()=>phase==='idle');
 assert.equal(messages.findLast(m=>m.method==='unload').cancelDownload,false,'Worker cleanup must leave the background download running');
 console.log('Simulated Android bridge: reattaches to active model download, explicit Stop cancels, worker cleanup leaves download running.');
} finally {
 await browser.close();
 await new Promise(resolve=>server.close(resolve));
}
