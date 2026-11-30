// Build-time pinned metadata; large model weights are never read to build the HTML.
import fs from "node:fs/promises";
import {createHash} from "node:crypto";
const repo="onnx-community/chatterbox-ONNX",revision="3cab09af388d3f02bba43443fce88c1f4525ac43";
const root="https://huggingface.co/"+repo+"/resolve/"+revision+"/";
const files=["config.json","tokenizer.json","tokenizer_config.json","preprocessor_config.json","generation_config.json",...["embed_tokens","speech_encoder","conditional_decoder","language_model_q4","language_model_q4f16"].flatMap(n=>["onnx/"+n+".onnx","onnx/"+n+".onnx_data"])];
const response=await fetch("https://huggingface.co/api/models/"+repo+"/tree/"+revision+"?recursive=true&expand=true");
if(!response.ok)throw Error("Could not obtain pinned model file metadata: "+response.status);
const entries=await response.json();
const manifest={};
for(const name of files){
 const entry=entries.find(x=>x.path===name&&x.type==="file");
 if(!entry||!Number.isSafeInteger(entry.size)||entry.size<=0)throw Error("Missing pinned file "+name);
 let sha256=entry.lfs?.oid;
 if(!/^[a-f0-9]{64}$/.test(sha256||"")){
  if(entry.size>8*1024*1024)throw Error("Missing LFS SHA-256 for large file "+name);
  const r=await fetch(root+name);if(!r.ok)throw Error("Failed to retrieve "+name);
  const bytes=Buffer.from(await r.arrayBuffer());
  if(bytes.length!==entry.size)throw Error("Size mismatch "+name);
  sha256=createHash("sha256").update(bytes).digest("hex");
 }
 manifest[name]={size:entry.size,sha256};
}
await fs.mkdir("dist",{recursive:true});
await fs.writeFile("dist/chatterbox-manifest.json",JSON.stringify(manifest));
console.log("Pinned manifest:",files.length,"files");
