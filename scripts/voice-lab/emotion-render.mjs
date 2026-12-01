// Experimental local desktop edition of the shared script renderer.
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {compileScript, joinSpeech, linearResample, processSpeech, wav} from '../../src/voice-lab/core.mjs';

const {values: options}=parseArgs({options:{
 script:{type:'string'}, reference:{type:'string'}, output:{type:'string'}, dictionary:{type:'string'},
 performer:{type:'string'}, assets:{type:'string'}, converter:{type:'string'}, python:{type:'string',default:'python'},
}});
for(const key of ['script','reference','output','performer','assets','converter'])
 if(!options[key])throw Error('Missing --'+key);

const dict=options.dictionary?JSON.parse(await readFile(options.dictionary,'utf8')).entries.filter(row=>row.scope==='global'):[];
const plan=compileScript(await readFile(options.script,'utf8'),{dict});
const supported=new Set(['active','neutral','angry','scared','happy','sad','excited']);
for(const part of plan){
 if(part.kind!=='speech')continue;
 if(!supported.has(part.style))throw Error('Unavailable performer emotion '+part.style);
 if(part.explicitIntensity)throw Error('Emotion percentages are unavailable in this engine. Use a named tag such as [angry].');
}

function invoke(script, args){
 const result=spawnSync(options.python,[fileURLToPath(new URL(script,import.meta.url)),...args],{
  stdio:'inherit',env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'},
 });
 if(result.status!==0)throw result.error||Error(script+' exited with status '+result.status);
}

const work=await mkdtemp(path.join(tmpdir(),'voice-lab-emotion-'));
try{
 const job=path.join(work,'plan.json'),perf=path.join(work,'performer'),converted=path.join(work,'converted');
 await writeFile(job,JSON.stringify(plan));
 invoke('./emotion-probe.py',['--upstream',options.performer,'--assets',options.assets,'--output',perf,'--plan',job]);
 invoke('./convert-probe.py',['--upstream',options.converter,'--assets',path.join(options.assets,'openvoice'),
  '--performer',perf,'--reference',options.reference,'--output',converted]);
 const parts=[];
 for(const [index,segment] of plan.entries()){
  if(segment.kind==='pause'){parts.push(new Float32Array(Math.round(segment.ms*24)));continue;}
  const input=await readFile(path.join(converted,String(index).padStart(3,'0')+'.wav'));
  if(input.toString('ascii',0,4)!=='RIFF'||input.toString('ascii',36,40)!=='data'||
     input.readUInt16LE(22)!==1||input.readUInt16LE(34)!==16)throw Error('Unexpected conversion WAV format');
  const frames=new Float32Array((input.length-44)/2);
  for(let i=0;i<frames.length;i++)frames[i]=input.readInt16LE(44+i*2)/32768;
  parts.push(processSpeech(linearResample(frames,24000/input.readUInt32LE(24)*frames.length),segment));
 }
 const pcm=joinSpeech(plan,parts);
 await writeFile(options.output,Buffer.from(await wav(pcm).arrayBuffer()));
 console.log('Saved '+(pcm.length/24000).toFixed(2)+' seconds of synthetic speech.');
}finally{
 await rm(work,{force:true,recursive:true});
}
