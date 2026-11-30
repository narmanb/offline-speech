import fs from "node:fs/promises";
import path from "node:path";
const folder=process.argv[2]||"dist/reference-audio";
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
await fs.writeFile("dist/VoiceLab-Chatterbox-browser-test.html",template.replace("__SAMPLES_JSON__",()=>JSON.stringify(samples)));
