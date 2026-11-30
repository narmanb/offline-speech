// Real engine adapter smoke test, invoked after model installation in CI.
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import {startChatterbox} from "./chatterbox-client.mjs";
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
}finally{await client.close();}
