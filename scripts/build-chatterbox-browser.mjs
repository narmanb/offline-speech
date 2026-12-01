import fs from "node:fs/promises";
import path from "node:path";
const folder=process.argv[2]||"assets/voice-lab/reference-audio";
const labels={"nano-neutral":"Nano · normal","nano-native-chuckle":"Nano · chuckle","turbo-neutral":"Turbo · normal","turbo-native-chuckle":"Turbo · chuckle","original-neutral":"Original · 50% exaggeration","original-dramatic":"Original · 85% exaggeration"};
const samples={};
for(const [key,label] of Object.entries(labels)){
  const variant=key.split("-")[0],bytes=await fs.readFile(path.join(folder,variant,key+".wav"));
  if(bytes.subarray(0,4).toString()!=="RIFF"||bytes.readUInt32LE(24)!==24000||bytes.readUInt16LE(22)!==1)throw Error("Invalid reference clip "+key);
  samples[key]={label,b64:bytes.toString("base64")};
}
const template=await fs.readFile("src/chatterbox-browser.html","utf8");
if(template.split("__SAMPLES_JSON__").length!==2)throw Error("Missing sample marker");
await fs.mkdir("dist",{recursive:true});
const manifest=JSON.parse(await fs.readFile("assets/voice-lab/chatterbox-manifest.json","utf8"));
const hasher=await fs.readFile("node_modules/hash-wasm/dist/sha256.umd.min.js","utf8");
const license=await fs.readFile("node_modules/hash-wasm/LICENSE","utf8");
if(!hasher.includes("createSHA256")||/<\/script/i.test(hasher))throw Error("Unexpected checksum verifier");
const core=(await fs.readFile("src/voice-lab/core.mjs","utf8")).replace(/^export /gm,"");
const bridge=await fs.readFile("src/voice-lab/android-bridge.js","utf8");
const worker=core+(await fs.readFile("src/voice-lab/worker.js","utf8"));
if(/<\/script/i.test(worker+bridge))throw Error("Unexpected closing script tag in Voice Lab source");
await fs.writeFile("dist/VoiceLab-Chatterbox-browser-test.html",template
 .replace("__SAMPLES_JSON__",()=>JSON.stringify(samples))
 .replace("__MODEL_MANIFEST__",()=>JSON.stringify(manifest))
 .replace("__HASH_WASM__",()=> "/* hash-wasm 4.12.0 license:\n"+license.replaceAll("*/","* /")+"\n*/\n"+hasher)
 .replace("__VOICE_CORE__",()=>core+"\n"+bridge)
 .replace("__VOICE_WORKER__",()=>JSON.stringify(worker)));
