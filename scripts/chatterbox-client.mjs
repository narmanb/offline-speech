// A local process transport for the desktop prototype. No HTTP or remote endpoint.
// The same engine contract can later be backed by a native Android runtime.
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {createChatterboxEngine} from "../src/audio.mjs";

export async function startChatterbox({variant="nano",python=process.env.PYTHON||"python",models,reference,device="cpu",settings={},timeout=300000}={}) {
  if(!["nano","turbo","original"].includes(variant))throw Error("Unknown model");
  const args=[fileURLToPath(new URL("./chatterbox-probe.py",import.meta.url)),"serve","--model",variant,"--device",device];
  if(models)args.push("--models",models);
  if(reference)args.push("--reference",reference);
  const child=spawn(python,args,{stdio:["pipe","pipe","inherit"],windowsHide:true,env:{...process.env,HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1",PYTHONUNBUFFERED:"1"}});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  let pending, closed=false, seq=0;
  const fail=error=>{
    if(closed)return;
    closed=true;
    if(pending){clearTimeout(pending.timer);pending.reject(error);pending=null;}
    child.kill();
    lines.close();
  };
  child.on("error",fail);
  child.stdin.on("error",fail);
  child.on("exit",(code,signal)=>fail(Error("Chatterbox worker exited: "+(signal||code))));
  const wait=(id,send)=>{
    if(closed||pending)return Promise.reject(Error("Chatterbox worker is closed or busy"));
    return new Promise((resolve,reject)=>{
      pending={id,resolve,reject,timer:setTimeout(()=>fail(Error("Chatterbox worker timeout")),timeout)};
      if(send)child.stdin.write(JSON.stringify(send)+"\n",err=>{if(err)fail(err);});
    });
  };
  lines.on("line",line=>{
    if(closed)return;
    let reply;
    try {
      if(line.length>24*1024*1024)throw Error("Worker response too large");
      reply=JSON.parse(line);
      if(!pending || (pending.id==="ready"?reply.event!=="ready":reply.id!==pending.id))throw Error("Unexpected Chatterbox protocol response");
    } catch(error){fail(error);return;}
    const p=pending;pending=null;clearTimeout(p.timer);p.resolve(reply);
  });
  try{
    const ready=await wait("ready");
    const request=body=>{const id=++seq;return wait(id,{...body,id});};
    const engine=createChatterboxEngine(ready.capabilities,request,settings);
    if(engine.id!=="chatterbox-"+variant)throw Error("Worker model mismatch");
    return {engine,metadata:ready.metadata,request,
      async close(){if(closed)return;try{await request({action:"quit"});}finally{closed=true;child.stdin.end();child.kill();lines.close();}}};
  }catch(error){fail(error);throw error;}
}
