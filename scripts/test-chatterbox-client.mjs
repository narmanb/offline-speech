// Real engine adapter smoke test, invoked after model installation in CI.
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import {startChatterbox} from "./chatterbox-client.mjs";
import {startLocalSpeechUI} from "./chatterbox-local-ui.mjs";
import {renderChatterboxPerformance,encodeWav} from "../src/audio.mjs";
const variant=process.env.VARIANT||"nano";
const client=await startChatterbox({variant});
try{
  const {engine}=client;
  await assert.rejects(renderChatterboxPerformance(engine,"[angry] Hello.","bundled"),/Unsupported/);
  const text=variant==="original"?"One voice. This is a continuous sentence.":"One voice. [chuckle] This is a continuous sentence.";
  const start=performance.now();
  const result=await renderChatterboxPerformance(engine,text,"bundled");
  assert.equal(result.pieces.length,1);
  assert.equal(result.sampleRate,24000);
  assert.ok(result.pieces[0].length>24000);
  assert.ok(result.pieces[0].some(v=>Math.abs(v)>.01));
  const wav=encodeWav(result.pieces,result.sampleRate,result.gapSeconds);
  await fs.mkdir("dist/chatterbox-probe",{recursive:true});
  await fs.writeFile("dist/chatterbox-probe/"+variant+"-adapter.wav",Buffer.from(await wav.arrayBuffer()));
  console.log("Real JS adapter passed:",engine.id,"seconds",((performance.now()-start)/1000).toFixed(2));
  const ui=await startLocalSpeechUI(client);
  try{
    const html=await (await fetch(ui.url)).text();
    assert.match(html,/Voice Lab — Chatterbox/);
    const token=html.match(/name="local-token" content="([a-f0-9]{64})"/)[1];
    const headers={"X-Local-Token":token,"Content-Type":"application/json",Origin:ui.url};
    assert.equal((await fetch(ui.url+"/capabilities")).status,403);
    const caps=await (await fetch(ui.url+"/capabilities",{headers})).json();
    assert.equal(caps.features.engine,engine.id);
    const post=(text,settings={},overrides={})=>fetch(ui.url+"/synthesize",{method:"POST",headers:{...headers,...overrides},body:JSON.stringify({text,settings})});
    assert.equal((await post("Hello",{}, {Origin:"https://example.org"})).status,403);
    assert.equal((await post("[nervous] Hello.")).status,400);
    const res=await post("This is my local voice.",variant==="original"?{exaggeration:.85,cfg_weight:.5}:{});
    assert.equal(res.status,200);
    assert.equal(res.headers.get("Content-Type"),"audio/wav");
    const bytes=Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0,4).toString(),"RIFF");
    assert.ok(bytes.length>24000);
    await fs.writeFile("dist/chatterbox-probe/"+variant+"-local-ui.wav",bytes);
    console.log("Local UI HTTP-to-worker integration passed:",engine.id);
  }finally{await ui.close();}
}finally{await client.close();}
