// Build-time generation only. Use the same bundled model, voices and WAV encoder.
import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";
import puppeteer from "puppeteer-core";
import {VOICES} from "../src/assets.mjs";
import {VOICE_PREVIEW_TEXT} from "../src/audio.mjs";
const chrome=process.env.CHROME_PATH;
if(!chrome)throw Error("CHROME_PATH is required");
const browser=await puppeteer.launch({executablePath:chrome,headless:true,protocolTimeout:300000,args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"]});
try{
  const page=await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request",req=>/^(file|data|blob):/.test(req.url())?req.continue():req.abort());
  await page.goto(pathToFileURL(path.resolve("dist/offline-speech.html")).href,{waitUntil:"load",timeout:180000});
  await page.waitForFunction(()=>!document.getElementById("speak").disabled||document.getElementById("status").textContent.startsWith("Error"),{timeout:180000});
  if(await page.$eval("#speak",el=>el.disabled))throw Error(await page.$eval("#status",el=>el.textContent));
  const voices={};
  for(const {id} of VOICES){
    await page.evaluate((text,voice)=>{document.getElementById("text").value=text;document.getElementById("voice").value=voice;},VOICE_PREVIEW_TEXT,id);
    await page.click("#speak");
    await page.waitForFunction(()=>/^(Done|Error|Cancelled)/.test(document.getElementById("status").textContent),{timeout:180000});
    const state=await page.$eval("#status",el=>el.textContent);
    if(!state.startsWith("Done"))throw Error(id+": "+state);
    voices[id]=await page.evaluate(async()=>{
      document.getElementById("audio").pause();
      const blob=await (await fetch(document.getElementById("download").href)).blob();
      return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(",")[1]);r.onerror=reject;r.readAsDataURL(blob);});
    });
    console.log("Saved voice preview",id);
  }
  fs.writeFileSync("dist/voice-previews.json.tmp",JSON.stringify({text:VOICE_PREVIEW_TEXT,voices}));
  fs.renameSync("dist/voice-previews.json.tmp","dist/voice-previews.json");
}finally{await browser.close();}
