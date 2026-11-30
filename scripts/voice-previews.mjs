// Shared by both builds. All preview WAVs must be present and valid before
// a release/test build advertises instantaneous voice previews.
import fs from "node:fs";
import path from "node:path";
import { VOICES } from "../src/assets.mjs";
import { VOICE_PREVIEW_TEXT } from "../src/audio.mjs";
export function embedVoicePreviews(source, root) {
  const file=path.join(root,"dist","voice-previews.json");
  if(!fs.existsSync(file))return source;
  const payload=JSON.parse(fs.readFileSync(file,"utf8"));
  if(payload.text!==VOICE_PREVIEW_TEXT)throw Error("Preview text mismatch");
  if(Object.keys(payload.voices).length!==VOICES.length)throw Error("Preview count mismatch");
  for(const {id} of VOICES){
    const encoded=payload.voices[id];
    if(typeof encoded!=="string"||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw Error("Missing preview: "+id);
    const bytes=Buffer.from(encoded,"base64");
    if(bytes.length<16000||bytes.toString("ascii",0,4)!=="RIFF"||bytes.toString("ascii",8,12)!=="WAVE"||
       bytes.readUInt16LE(22)!==1||bytes.readUInt32LE(24)!==24000||bytes.readUInt16LE(34)!==16||bytes.readUInt32LE(40)!==bytes.length-44)
      throw Error("Invalid preview WAV: "+id);
    let peak=0;for(let i=44;i+1<bytes.length;i+=2)peak=Math.max(peak,Math.abs(bytes.readInt16LE(i)));
    if(peak<100)throw Error("Silent preview: "+id);
  }
  const marker="export const VOICE_PREVIEW_AUDIO = {};";
  if(source.split(marker).length!==2)throw Error("Preview marker missing");
  return source.replace(marker,()=> "export const VOICE_PREVIEW_AUDIO = "+JSON.stringify(payload.voices)+";");
}
