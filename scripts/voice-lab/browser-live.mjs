import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createServer} from 'node:http';
import puppeteer from 'puppeteer-core';

const dir=process.env.VOICE_LAB_MODEL_DIR;
if(!dir||!process.env.CHROME_PATH)throw Error('Set VOICE_LAB_MODEL_DIR and CHROME_PATH');
const manifest=JSON.parse(await fs.readFile('assets/voice-lab/chatterbox-manifest.json'));
const files=Object.keys(manifest).filter(f=>!f.includes('q4f16')).map(f=>path.resolve(dir,f));
const executablePath=process.env.CHROME_PATH;
const flags=['--no-sandbox','--disable-dev-shm-usage'];
if(process.env.VOICE_LAB_BROWSER_PROXY)flags.push('--proxy-server='+process.env.VOICE_LAB_BROWSER_PROXY);
const browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:900_000,args:flags});
const output=process.env.VOICE_LAB_WAV_DIR||'dist/browser-live';
await fs.mkdir(output,{recursive:true});
const rows=[];
const html=await fs.readFile('dist/VoiceLab-Chatterbox-browser-test.html');
const server=createServer((_,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
 const page=await browser.newPage();
 page.on('pageerror',error=>console.error('PAGE',error.message));
 page.on('requestfailed',request=>console.error('REQUEST',request.url().slice(0,170),request.failure()?.errorText));
 await page.goto('http://127.0.0.1:'+server.address().port+'/');
 await (await page.$('#model-files')).uploadFile(...files);
 await page.waitForFunction(()=>!document.querySelector('#manual-load').disabled,{timeout:300_000});
 console.log('All pinned files verified from disk.');
 const start=performance.now();
 await page.click('#manual-load');
 await page.waitForFunction(()=>phase==='ready'||phase==='idle',{timeout:600_000});
 assert.equal(await page.evaluate(()=>phase),'ready',await page.$eval('#diag-log',el=>el.textContent));
 const loadMs=performance.now()-start;
 const chromium=await browser.version();
 console.log({loadMs,chromium});
 await page.setOfflineMode(true);
 const texts=['The bear is here.','Where is the pool?','I learned how to swim today.','The bears were alone.'];
 const count=Number(process.env.VOICE_LAB_GENERATIONS||10);
 for(let i=0;i<count;i++){
  const text=texts[i%texts.length];
  await page.$eval('#text',(el,value)=>{el.value=value;el.dispatchEvent(new Event('input'));},text);
  const start=performance.now();
  await page.click('#generate');
  await page.waitForFunction(()=>phase!=='generating',{timeout:600_000});
  assert.match(await page.$eval('#result-status',el=>el.textContent),/^Generated /,await page.$eval('#diag-log',el=>el.textContent));
  const wav=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await (await fetch(document.querySelector('#save').href)).arrayBuffer()))));
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(24),24000);
  assert.ok(wav.subarray(44).some(sample=>sample!==0));
  const file='browser-'+String(i+1).padStart(2,'0')+'.wav';
  await fs.writeFile(path.join(output,file),wav);
  const row={file,text,ms:Math.round(performance.now()-start),seconds:(wav.length-44)/48000};
  rows.push(row);
  console.log(row);
  await fs.writeFile(path.join(output,'metrics.json'),JSON.stringify({loadMs,chromium,backend:'Chromium WASM / CPU',revision:'3cab09af388d3f02bba43443fce88c1f4525ac43',generations:rows},null,2)+'\n');
 }
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
