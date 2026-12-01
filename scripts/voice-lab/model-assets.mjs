import fs from 'node:fs/promises';
import path from 'node:path';
import {downloadFile} from '../download.mjs';

const [variant,folder]=process.argv.slice(2);
if(!['chatterbox','emotional'].includes(variant)||!folder)
 throw Error('Usage: node scripts/voice-lab/model-assets.mjs chatterbox|emotional <folder>');
const chatterboxRepo='onnx-community/chatterbox-ONNX/resolve/3cab09af388d3f02bba43443fce88c1f4525ac43';
const jetsRepo='FPVG/EmotiVoice-pretrained-models/resolve/25c5d915525d8f661ad10a13c2b8e958b45a3d8a';
const simbertRepo='WangZeJun/simbert-base-chinese/resolve/8096d1f9a7f7c2d9dbd7974511c4bc4a1755932b';
const openvoiceRepo='myshell-ai/OpenVoiceV2/resolve/f36e7edfe1684461a8343844af60babc2efbb727';
const manifest=JSON.parse(await fs.readFile('assets/voice-lab/chatterbox-manifest.json','utf8'));
const jobs=variant==='chatterbox'
 ? Object.entries(manifest).filter(([name])=>!name.includes('q4f16')).map(([name,entry])=>
  [name,chatterboxRepo+'/'+name,entry.size,entry.sha256])
 : [
  ['g_00140000',jetsRepo+'/g_00140000',213240309,'2dcb15a9ed634be57bcd9054cf29f02a9f27557919427c4d6d36e561ebd9d94f'],
  ['checkpoint_163431',jetsRepo+'/checkpoint_163431',1159371361,'d51e39fb36c6ba784d8e3436e5b5057cf1867be24e0bdea42f5e7bf1a863e1b1'],
  ['simbert/config.json',simbertRepo+'/config.json',520,'3f36da21f8125337672529c55384f0aedd07bedc8170a900564a9d0bf37946b5'],
  ['simbert/vocab.txt',simbertRepo+'/vocab.txt',64947,'5c3df66617c12834db122e678e6fe8ca267045f8007a34979310ce5eca2dc449'],
  ['openvoice/config.json',openvoiceRepo+'/converter/config.json',838,'9dfff60350b8c63f2c664efd92a61b2516efb22671466960f0e5dfebd881fa47'],
  ['openvoice/checkpoint.pth',openvoiceRepo+'/converter/checkpoint.pth',131320490,'9652c27e92b6b2a91632590ac9962ef7ae2b712e5c5b7f4c34ec55ee2b37ab9e'],
 ];
// Keep independent partial files resumable without downloading the same weight concurrently.
for (let i=0;i<jobs.length;i+=3) {
 await Promise.all(jobs.slice(i,i+3).map(([file,source,size,sha256])=>
  downloadFile('https://huggingface.co/'+source+'?download=true',path.join(folder,file),{size,sha256},{attempts:5,idleTimeoutMs:120_000})));
}
