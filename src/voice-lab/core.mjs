export const EMOTIONS=['neutral','angry','scared','nervous','happy','sad','whispering','shouting','excited','sarcastic','monotone'];
const SCRIPT_MAX=16000, SEGMENT_MAX=160, MAX_SEGMENTS=120;
function splitText(text,limit=SEGMENT_MAX,eachSentence=false){
 const sentences=text.match(/[^.!?\n]+[.!?]*|[.!?]+|\n+/g)||[text];const out=[];let current='';
 for(let phrase of sentences){phrase=phrase.trim();if(!phrase)continue;while(phrase.length>limit){let cut=phrase.lastIndexOf(' ',limit);if(cut<1){cut=limit;if(/[\uDC00-\uDFFF]/.test(phrase[cut]))cut--;}if(current){out.push(current);current='';}out.push(phrase.slice(0,cut).trim());phrase=phrase.slice(cut).trim();}if(!phrase)continue;if(current&&(eachSentence||current.length+1+phrase.length>limit)){out.push(current);current='';}current+=(current?' ':'')+phrase;}if(current)out.push(current);return out;
}
export function compileScript(text,{strength=50,split=false,dict=[]}={}){
 if(!text.trim()||text.length>SCRIPT_MAX)throw Error('Enter 1–'+SCRIPT_MAX+' characters.');
 const overrides=[];text=text.replace(/\[pronounce\s*=\s*"([^"\[\]]+)"\]([^\[\]]+)\[\/pronounce\]/gi,(_,say,source)=>{overrides.push({say,source});return '\uE000'+(overrides.length-1)+'\uE001';});
 const base={style:'active',strength,explicitIntensity:false,pitch:0,speed:100,volume:100},state={...base},plan=[];
 const correction=(t)=>{const lookup=new Map(dict.filter(r=>r.word&&r.say).map(r=>[r.word.toLowerCase(),r.say]));if(lookup.size){const alternatives=[...lookup.keys()].sort((a,b)=>b.length-a.length).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));const regex=new RegExp('(?<![\\p{L}\\p{N}_])(?:'+alternatives.join('|')+')(?![\\p{L}\\p{N}_])','giu');t=t.split(/(\uE000\d+\uE001)/g).map(part=>/^\uE000\d+\uE001$/.test(part)?part:part.replace(regex,m=>lookup.get(m.toLowerCase())??m)).join('');}return t.replace(/\uE000(\d+)\uE001/g,(_,i)=>overrides[Number(i)]?.say??_);};
 let pending='';
 function flush(){
  const original=pending.trim();pending='';
  if(!original)return;
  const sourceFor=t=>t.replace(/\uE000(\d+)\uE001/g,(marker,i)=>overrides[Number(i)]?.source??marker);
  for(const chunk of (!split&&original.length<=240?[original]:splitText(original,SEGMENT_MAX,split))){
   const text=correction(chunk);
   for(const speech of text.length<=240?[text]:splitText(text)){
    plan.push({kind:'speech',text:speech,sourceText:sourceFor(chunk),...state});
   }
  }
 }
 for(const token of text.split(/(\[[^\[\]]*\])/g)){if(!token)continue;if(token[0]!=='['){if(/[\[\]]/.test(token))throw Error('Unclosed or nested script command.');pending+=token;continue;}
  const raw=token.slice(1,-1).trim(),cmd=raw.toLowerCase();flush();
  if(cmd==='reset'){Object.assign(state,base);continue;}
  const em=cmd.match(/^([a-z]+)(?:=(\d+(?:\.\d+)?)%)?$/);if(em&&EMOTIONS.includes(em[1])){state.style=em[1];state.explicitIntensity=em[2]!==undefined;state.strength=em[2]===undefined?strength:Number(em[2]);if(state.strength<0||state.strength>100)throw Error('Emotion exaggeration must be 0–100%.');continue;}
  const pp=cmd.match(/^pitch([+-]\d+(?:\.\d+)?)$/);if(pp){state.pitch=Number(pp[1]);if(Math.abs(state.pitch)>12)throw Error('Pitch must be between -12 and +12 semitones.');continue;}
  const v=cmd.match(/^(speed|volume)=(\d+(?:\.\d+)?)%$/);if(v){const value=Number(v[2]);if(v[1]==='speed'&&(value<50||value>200)||v[1]==='volume'&&(value<0||value>100))throw Error('Speed 50–200%; volume 0–100%.');state[v[1]]=value;continue;}
  const pause=cmd.match(/^pause=(\d+(?:\.\d+)?)(ms|s)$/);if(pause){const ms=Number(pause[1])*(pause[2]==='s'?1000:1);if(ms>10000)throw Error('Each pause is limited to 10 seconds.');plan.push({kind:'pause',ms});continue;}
  throw Error('Unknown command ['+raw+'].');
 }flush();if(!plan.some(p=>p.kind==='speech'))throw Error('Script contains no speech.');if(plan.length>MAX_SEGMENTS)throw Error('Too many segments (maximum '+MAX_SEGMENTS+').');return plan;
}

// Waveform postprocessing; pitch and speed are independent approximate WSOLA operations.
export function linearResample(a,n){n=Math.max(1,Math.round(n));if(n===a.length)return a;const out=new Float32Array(n),ratio=(a.length-1)/Math.max(1,n-1);for(let i=0;i<n;i++){const x=i*ratio,j=Math.floor(x);out[i]=a[j]+((a[Math.min(j+1,a.length-1)]||0)-a[j])*(x-j);}return out;}
function stretchAudio(a,factor){if(Math.abs(factor-1)<.005)return a;const n=Math.max(1,Math.round(a.length*factor));if(a.length<960||n<960)return linearResample(a,n);const frame=960,overlap=480,hop=480,search=144;const out=new Float32Array(n);out.set(a.subarray(0,Math.min(frame,n)));for(let pos=hop;pos<n;pos+=hop){const target=Math.min(Math.max(0,Math.round(pos/factor)),Math.max(0,a.length-frame));let best=target,score=-Infinity;for(let cand=Math.max(0,target-search);cand<=Math.min(a.length-frame,target+search);cand+=8){let xy=0,xx=1e-9,yy=1e-9;for(let j=0;j<overlap&&pos+j<n;j+=8){const x=out[pos+j],y=a[cand+j];xy+=x*y;xx+=x*x;yy+=y*y;}const r=xy/Math.sqrt(xx*yy);if(r>score){score=r;best=cand;}}for(let j=0;j<frame&&pos+j<n;j++){const x=a[Math.min(best+j,a.length-1)];if(j<overlap){const w=j/overlap;out[pos+j]=out[pos+j]*(1-w)+x*w;}else out[pos+j]=x;}}return out;}
export function processSpeech(a,p){if((p.pitch||0)===0&&(p.speed||100)===100&&(p.volume??100)===100)return a;const ratio=Math.pow(2,(p.pitch||0)/12),speed=(p.speed||100)/100;let out=a;if(Math.abs(ratio-1)>.005)out=linearResample(out,out.length/ratio);out=stretchAudio(out,ratio/speed);const gain=(p.volume??100)/100;const fade=Math.min(120,Math.floor(out.length/2));for(let i=0;i<out.length;i++){const edge=fade?Math.min(1,i/fade,(out.length-1-i)/fade):1;out[i]=Math.max(-1,Math.min(1,out[i]*gain*edge));}return out;}

export function joinSpeech(plan, parts) {
 const gaps=plan.map((segment,i)=>i>0&&segment.kind==='speech'&&plan[i-1].kind==='speech'?1200:0);
 const length=parts.reduce((sum,part,i)=>sum+part.length+gaps[i],0);
 if(length>24000*1800)throw Error('Generated audio exceeds 30 minutes.');
 const audio=new Float32Array(length);
 let offset=0;
 for(let i=0;i<parts.length;i++){
  offset+=gaps[i];
  audio.set(parts[i],offset);
  offset+=parts[i].length;
 }
 if(!audio.length||!audio.every(Number.isFinite))throw Error('The model returned invalid audio.');
 return audio;
}

export class ConditioningCache {
 constructor(limit=3){
  this.limit=limit;
  this.entries=new Map();
 }
 async get(key,encode){
  if(this.entries.has(key)){
   const value=this.entries.get(key);
   this.entries.delete(key);
   this.entries.set(key,value);
   return {value,reused:true};
  }
  const value=await encode();
  this.entries.set(key,value);
  if(this.entries.size>this.limit)this.entries.delete(this.entries.keys().next().value);
  return {value,reused:false};
 }
}

export function chatterboxDevice(device) {
 if(device!=='webgpu')return device;
 // Conditioning and embeddings are concatenated on the CPU. Keep those
 // graphs off the WebGPU backend to avoid its transient encoder allocations.
 return {embed_tokens:'wasm',speech_encoder:'wasm',language_model:'webgpu',conditional_decoder:'webgpu'};
}

export function generationMessageMatches(message,jobId) {
 const scoped=['accepted','gen-event','audio'].includes(message.type)||(message.type==='error'&&message.stage==='generate');
 return !scoped||(jobId!=null&&jobId===message.jobId);
}

export function wav(audio){const b=new ArrayBuffer(44+audio.length*2),d=new DataView(b);const ascii=(n,s)=>[...s].forEach((c,i)=>d.setUint8(n+i,c.charCodeAt(0)));ascii(0,'RIFF');d.setUint32(4,b.byteLength-8,true);ascii(8,'WAVE');ascii(12,'fmt ');d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,24000,true);d.setUint32(28,48000,true);d.setUint16(32,2,true);d.setUint16(34,16,true);ascii(36,'data');d.setUint32(40,audio.length*2,true);for(let i=0;i<audio.length;i++){const n=Math.max(-1,Math.min(1,audio[i]));d.setInt16(44+i*2,n<0?n*32768:n*32767,true);}return new Blob([b],{type:'audio/wav'});}
