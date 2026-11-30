import assert from "node:assert/strict";
import fs from "node:fs/promises";
import puppeteer from "puppeteer-core";
import {pathToFileURL} from "node:url";
import path from "node:path";
import {createServer} from "node:http";
const chrome=process.env.CHROME_PATH;
if(!chrome)throw Error("CHROME_PATH required");
const browser=await puppeteer.launch({executablePath:chrome,headless:true,protocolTimeout:300000,args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"]});
const html=await fs.readFile("dist/VoiceLab-Chatterbox-browser-test.html");
const local=createServer((req,res)=>{res.writeHead(200,{"Content-Type":"text/html"});res.end(html);});
await new Promise(resolve=>local.listen(0,"127.0.0.1",resolve));
try{
 const manager=await browser.newPage();
 await manager.goto("http://127.0.0.1:"+local.address().port);
 await manager.waitForFunction(()=>document.querySelector("#cache-state").textContent.includes("No accessible"));
 await manager.evaluate(async()=>{
  const cache=await caches.open("transformers-cache");
  const root="https://huggingface.co/onnx-community/chatterbox-ONNX/resolve/3cab09af388d3f02bba43443fce88c1f4525ac43/";
  for(const file of ["config.json","onnx/language_model_q4.onnx_data"])
   await cache.put(root+file,new Response("test",{headers:{"content-length":"4"}}));
  await cache.put("https://huggingface.co/other/model/resolve/main/config.json",new Response("unrelated"));
 });
 await manager.reload();
 await manager.waitForFunction(()=>document.querySelector("#cache-state").textContent.includes("Partial"));
 assert.match(await manager.$eval("#cache-size",el=>el.textContent),/8 bytes/);
 assert.equal(await manager.$eval("#memory-state",el=>el.textContent),"Not loaded");
 manager.once("dialog",d=>d.accept());
 await manager.click("#delete-model");
 await manager.waitForFunction(()=>document.querySelector("#manager-status").textContent.includes("Removed 2"));
 assert.equal(await manager.evaluate(async()=> (await (await caches.open("transformers-cache")).keys()).length),1);
 assert.match(await manager.$eval("#cache-size",el=>el.textContent),/0 bytes/);
 assert.equal(await manager.$eval("#manual-load",el=>el.disabled),true);
 assert.equal(await manager.$$("#file-list li").then(x=>x.length),13);
 await manager.evaluate(async()=>{
  const data=new DataTransfer();
  data.items.add(new File(["invalid"],"config.json"));
  data.items.add(new File(["invalid"],"random-model.onnx"));
  const input=document.querySelector("#model-files");input.files=data.files;input.dispatchEvent(new Event("change"));
 });
 await manager.waitForFunction(()=>document.querySelector("#manual-state").textContent.includes("incorrect file size"));
 assert.match(await manager.$eval("#manual-state",el=>el.textContent),/not part of the approved model/);
 assert.equal(await manager.$eval("#manual-load",el=>el.disabled),true);
 // Verify a genuine small config file against its embedded SHA-256.
 const config=await (await fetch("https://huggingface.co/onnx-community/chatterbox-ONNX/resolve/3cab09af388d3f02bba43443fce88c1f4525ac43/config.json")).arrayBuffer();
 await manager.evaluate(bytes=>{
  const data=new DataTransfer();data.items.add(new File([new Uint8Array(bytes)],"config.json"));
  const input=document.querySelector("#model-files");input.files=data.files;input.dispatchEvent(new Event("change"));
 },Array.from(new Uint8Array(config)));
 await manager.waitForFunction(()=>document.querySelector("#manual-state").textContent.includes("Verified 1/13"));
 await manager.click("#manual-save");
 await manager.waitForFunction(()=>document.querySelector("#manual-state").textContent.includes("Saved 1 verified files"));
 assert.equal(await manager.evaluate(async()=>!!await(await caches.open("transformers-cache")).match("https://huggingface.co/onnx-community/chatterbox-ONNX/resolve/3cab09af388d3f02bba43443fce88c1f4525ac43/config.json")),true);
 await manager.click("#manual-clear");
 assert.equal(await manager.$eval("#manual-load",el=>el.disabled),true);
 console.log("Manual import: wrong files rejected, valid config verified by SHA-256 and saved.");
 await manager.setViewport({width:360,height:800,isMobile:true,hasTouch:true});
 const layout=await manager.evaluate(()=>{
  document.querySelector("#download-details").hidden=false;
  lastActivity=performance.now();rateTime=performance.now()-1500;
  const next=document.querySelector("textarea").closest("section");
  const update=(file,loaded)=>handleProgress({file,loaded,total:591300000,progress:loaded/5913000,status:"progress"});
  update("onnx/speech_encoder.onnx_data",50000000);
  const first=next.getBoundingClientRect().top+scrollY;
  update("onnx/language_model_q4.onnx_data",60000000);
  const second=next.getBoundingClientRect().top+scrollY;
  lastActivity=performance.now()-65000;updateDownloadMonitor();
  const third=next.getBoundingClientRect().top+scrollY;
  return {first,second,third,rate:transferReadBytes};
 });
 assert.equal(layout.first,layout.second,"Filename changes must not move speech panel");
 assert.equal(layout.second,layout.third,"Stall warning must not move speech panel");
 assert.equal(layout.rate,110000000);
 console.log("Mobile progress panel stays fixed across concurrent file changes and stall warning.");
 await manager.close();
 console.log("Model manager: old default-cache entries recognized after reload, size calculated, targeted deletion preserved unrelated model.");
 const page=await browser.newPage();
 await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 page.on("console",m=>{if(m.type()==="error"||m.type()==="warning")console.log(m.type(),m.text().slice(0,500));});
 page.on("pageerror",e=>console.log("Page error:",e.message));
 page.on("workercreated",w=>console.log("Worker created:",w.url()));
 page.on("workerdestroyed",w=>console.log("Worker destroyed:",w.url()));
 page.on("requestfailed",r=>console.log("Failed resource:",r.url().slice(0,220),r.failure()?.errorText));
 await page.goto(pathToFileURL(path.resolve("dist/VoiceLab-Chatterbox-browser-test.html")).href,{waitUntil:"load",timeout:60000});
 const buttons=await page.$$("#samples button");assert.equal(buttons.length,6);
 for(const b of buttons){await b.click();await page.waitForFunction(()=>document.querySelector("#sample-audio").readyState>=2&&!document.querySelector("#sample-audio").paused,{timeout:10000});}
 assert.ok(await page.$eval("#generate",el=>el.disabled));
 await page.click("#load");
 const start=Date.now();
 let status="";
 while(Date.now()-start<1200000){
  const state=await page.evaluate(()=>({status:document.querySelector("#status").textContent,ready:!document.querySelector("#generate").disabled,idle:!document.querySelector("#load").disabled}));
  if(status!==state.status){status=state.status;console.log(status);}
  if(state.ready)break;
  if(state.idle)throw Error(state.status);
  await new Promise(r=>setTimeout(r,3000));
 }
 assert.equal(await page.$eval("#generate",el=>el.disabled),false,"Model did not become ready");
 // Block all network calls during generation. Model setup is the only online stage.
 await page.setOfflineMode(true);
 await page.$eval("#text",el=>{el.value="This is an offline speech test.";el.dispatchEvent(new Event("input"));});
 await page.$eval("#exaggeration",el=>{el.value="85";el.dispatchEvent(new Event("input"));});
 await page.click("#generate");
 await page.waitForFunction(()=>!document.querySelector("#save").hidden||document.querySelector("#result-status").textContent.startsWith("Generation failed")||document.querySelector("#result-status").textContent.startsWith("Reference"),{timeout:600000});
 assert.equal(await page.$eval("#save",el=>el.hidden),false,await page.$eval("#result-status",el=>el.textContent));
 const bytes=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await(await fetch(document.querySelector("#save").href)).arrayBuffer()))));
 assert.equal(bytes.toString("ascii",0,4),"RIFF");
 assert.ok(bytes.length>48044);
 assert.equal(bytes.readUInt32LE(24),24000);
 let peak=0;for(let i=44;i+1<bytes.length;i+=2)peak=Math.max(peak,Math.abs(bytes.readInt16LE(i)));assert.ok(peak>100);
 await fs.writeFile("dist/chatterbox-browser-live.wav",bytes);
 console.log("Real browser inference passed with network offline:",await page.$eval("#result-status",el=>el.textContent));
}finally{await browser.close();await new Promise(resolve=>local.close(resolve));}
