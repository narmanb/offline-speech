import assert from "node:assert/strict";
import fs from "node:fs/promises";
import puppeteer from "puppeteer-core";
import {pathToFileURL} from "node:url";
import path from "node:path";
const chrome=process.env.CHROME_PATH;
if(!chrome)throw Error("CHROME_PATH required");
const browser=await puppeteer.launch({executablePath:chrome,headless:true,protocolTimeout:300000,args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"]});
try{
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
}finally{await browser.close();}
