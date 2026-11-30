import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoChunks, encodeWav } from "../src/audio.mjs";

const withoutSpace = (text) => text.replace(/\s/gu, "");
test("chunking preserves long words, punctuation, Unicode, and every non-space character", () => {
  for (const text of [
    "x".repeat(950),
    "https://example.test/" + "path".repeat(150),
    "𐐀".repeat(450),
    "Hello! This is another sentence. ".repeat(40),
    "ééé 日本語 العربية 123",
    "a ".repeat(149) + "😀𐐀".repeat(100),
    "hello " + ".".repeat(620) + " world",
  ]) {
    const chunks = splitIntoChunks(text);
    assert.ok(chunks.length);
    assert.equal(withoutSpace(chunks.join("")), withoutSpace(text));
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 300);
      assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(chunk), "split surrogate pair");
    }
  }
  assert.deepEqual(splitIntoChunks(" \n\t"), []);
  assert.deepEqual(splitIntoChunks("...!? 😀"), []);
  assert.deepEqual(splitIntoChunks("ééé"), ["ééé"]);
});

test("WAV contains correct PCM metadata, clipped samples, and exact inter-chunk silence", async () => {
  const wav = encodeWav([new Float32Array([-2, -1, 0, 1, 2]), new Float32Array([0.5])], 24000);
  const view = new DataView(await wav.arrayBuffer());
  assert.equal(wav.type, "audio/wav");
  assert.equal(wav.size, 44 + (6 + 3600) * 2);
  assert.equal(view.getUint32(4, true), wav.size - 8);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(28, true), 48000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), wav.size - 44);
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => view.getInt16(44 + i * 2, true)), [-32768, -32768, 0, 32767, 32767]);
  for (let i = 5; i < 3605; i++) assert.equal(view.getInt16(44 + i * 2, true), 0);
  assert.equal(view.getInt16(wav.size - 2, true), 16383);
  assert.equal(encodeWav([new Float32Array([0])], 24000).size, 46, "no trailing gap");
});

test("invalid audio is rejected instead of producing a corrupt WAV", () => {
  assert.throws(() => encodeWav([new Float32Array([NaN])], 24000), /invalid audio/);
  assert.throws(() => encodeWav([], 0), /sample rate/);
  assert.throws(() => encodeWav([], 24000, -1), /gap/);
  assert.throws(() => encodeWav([{ length: 2 ** 31 }], 24000), /too large/);
});

test("speech planning preserves sentence breaks and counts a split long word only when complete", async () => {
  const { planSpeech } = await import("../src/audio.mjs");
  const plan = planSpeech(`Hello world. ${"X".repeat(450)}!`);
  assert.equal(plan.sentences.length, 2);
  assert.equal(plan.totalWords, 3);
  assert.deepEqual(plan.chunks.map(chunk => chunk.words), [2, 0, 1]);
  assert.equal(plan.chunks.map(chunk => chunk.text).join("").replace(/\s/g, ""), `Helloworld.${"X".repeat(450)}!`);
});

test("speech progress observes actual phonemization and never counts in-flight inference words", async () => {
  const { planSpeech, generateSpeechPieces } = await import("../src/audio.mjs");
  const events = [], tokenizer = value => value;
  let release;
  const tts = { tokenizer, async generate(text, { onPhonemes }) {
    onPhonemes(`phonemes:${text}`);
    await new Promise(resolve => { release = resolve; });
    return { audio: new Float32Array([0.2]), sampling_rate: 24000 };
  } };
  const pending = generateSpeechPieces(tts, planSpeech("Hello world."), "af_heart", event => events.push(event));
  assert.deepEqual(events.map(event => event.stage), ["split", "phonemes", "generating"]);
  assert.equal(events.at(-1).completedWords, 0);
  assert.equal(events.at(-1).phonemes, "phonemes:Hello world.");
  release(); await pending;
  assert.equal(events.find(event => event.stage === "completed").completedWords, 2);
  assert.equal(events.at(-1).stage, "encoding");
  assert.equal(tts.tokenizer, tokenizer);
});

test("failed and cancelled generation leaves the tokenizer untouched and stops subsequent sentences", async () => {
  const { planSpeech, generateSpeechPieces } = await import("../src/audio.mjs");
  const tokenizer = text => text, events = [];
  const tts = { tokenizer, async generate() { throw new Error("inference failed"); } };
  await assert.rejects(generateSpeechPieces(tts, planSpeech("Hello."), "af_heart", e => events.push(e)), /inference failed/);
  assert.equal(tts.tokenizer, tokenizer);
  assert.equal(events.at(-1).stage, "error");
  let calls = 0;
  tts.generate = async (text, { onPhonemes }) => { onPhonemes("test phonemes"); calls++; return { audio: new Float32Array([0.1]), sampling_rate: 24000 }; };
  assert.equal(await generateSpeechPieces(tts, planSpeech("Hello. Another sentence."), "af_heart", () => {}, () => calls > 0), null);
  assert.equal(calls, 1);
});


test("generation fails clearly when a library upgrade drops the phoneme callback", async () => {
  const { planSpeech, generateSpeechPieces } = await import("../src/audio.mjs");
  const tts = { async generate() { return { audio: new Float32Array([0.1]), sampling_rate: 24000 }; } };
  await assert.rejects(generateSpeechPieces(tts, planSpeech("Hello."), "af_heart", () => {}), /did not report phoneme progress/);
});


test("the ten-entry audio cache keys text and voice, keeps recently replayed clips, and releases evicted WAVs", async () => {
  const { createSpeechCache } = await import("../src/audio.mjs");
  const cache = createSpeechCache(), urls = [];
  const usage = () => { const { count, bytes } = cache.stats(); return { count, bytes }; };
  try {
    for (let i = 0; i < 10; i++) urls.push(cache.put(`phrase${i}`, "voiceA", new Blob([String(i)])));
    assert.deepEqual(usage(), { count: 10, bytes: 10 });
    assert.equal(cache.get("phrase0", "voiceA"), urls[0]);
    cache.put("phrase0", "voiceB", new Blob(["other"]));
    assert.equal(cache.has("phrase0", "voiceA"), true);
    assert.equal(cache.has("phrase0", "voiceB"), true);
    assert.equal(cache.has("phrase0 ", "voiceA"), false);
    assert.equal(cache.has("phrase1", "voiceA"), false);
    assert.deepEqual(usage(), { count: 10, bytes: 14 });
    assert.equal(await (await fetch(urls[0])).text(), "0");
    await assert.rejects(fetch(urls[1]));
    cache.clear();
    assert.deepEqual(usage(), { count: 0, bytes: 0 });
    await assert.rejects(fetch(urls[0]));
  } finally { cache.clear(); }
});


test("audio history obeys the byte budget, releases evicted URLs, and handles an oversized current file", async () => {
  const { createSpeechCache } = await import("../src/audio.mjs");
  const cache = createSpeechCache(10, 6);
  try {
    const a = cache.put("a", "voice", new Blob(["aa"]));
    const b = cache.put("b", "voice", new Blob(["bb"]));
    const c = cache.put("c", "voice", new Blob(["cc"]));
    cache.get("a", "voice");
    const d = cache.put("d", "voice", new Blob(["ddd"]));
    assert.equal(cache.stats().bytes, 5);
    assert.equal(cache.has("a", "voice"), true);
    assert.equal(cache.has("b", "voice"), false);
    assert.equal(cache.has("c", "voice"), false);
    await assert.rejects(fetch(b)); await assert.rejects(fetch(c));
    cache.put("d", "voice", new Blob(["d"]));
    assert.equal(cache.stats().bytes, 3);
    await assert.rejects(fetch(d));
    const large = cache.put("large", "voice", new Blob(["1234567"]));
    assert.equal(cache.stats().bytes, 3, "oversized current output does not enter replay history");
    assert.equal(cache.stats().currentUncachedBytes, 7);
    assert.equal(cache.get("large", "voice"), large, "current output can still replay");
    assert.equal(await (await fetch(large)).text(), "1234567");
    assert.equal(cache.get("a", "voice"), a);
    assert.equal(cache.stats().currentUncachedBytes, 0);
    assert.equal(cache.has("large", "voice"), false);
    await assert.rejects(fetch(large));
    cache.clear();
    assert.equal(cache.stats().bytes, 0);
    await assert.rejects(fetch(a));
  } finally { cache.clear(); }
});

test("cancelled and superseded playback never produces a false block message", async () => {
  const { createSpeechPlayer } = await import("../src/audio.mjs");
  const reports = [], pending = [];
  const audio = { currentTime: 8, pause() {}, play() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } };
  const player = createSpeechPlayer(audio, message => reports.push(message));
  const first = player.play({ automatic: true });
  const replay = player.play({ restart: true });
  assert.equal(audio.currentTime, 0);
  pending[0].reject(new DOMException("Interrupted by replay", "AbortError"));
  pending[1].resolve(); await Promise.all([first, replay]);
  assert.deepEqual(reports, ["Done — playing the prepared speech."]);
  reports.length = 0;
  const stale = player.play({ automatic: true });
  player.stop();
  pending[2].reject(new DOMException("Old block result", "NotAllowedError"));
  await stale;
  assert.deepEqual(reports, []);
  const aborted = player.play({ automatic: true });
  pending[3].reject(new DOMException("Stopped", "AbortError")); await aborted;
  assert.deepEqual(reports, []);
});

test("playback reports genuine policy blocks separately from unsupported audio", async () => {
  const { createSpeechPlayer } = await import("../src/audio.mjs");
  const reports = [];
  let error = new DOMException("Policy denied", "NotAllowedError");
  const player = createSpeechPlayer({ pause() {}, play() { return Promise.reject(error); } }, message => reports.push(message));
  await player.play({ automatic: true });
  assert.match(reports.pop(), /Automatic playback was blocked/);
  await player.play({ restart: true });
  assert.match(reports.pop(), /playback is blocked/);
  error = new DOMException("Unsupported audio format", "NotSupportedError");
  await player.play({ automatic: true });
  const message = reports.pop();
  assert.match(message, /playback failed: Unsupported audio format/);
  assert.ok(!message.includes("blocked"));
});


test("script compiler validates persistent controls, command stacks, reset and pauses", async () => {
  const { parseSpeechScript, planSpeech, speechInputError } = await import("../src/audio.mjs");
  assert.equal(parseSpeechScript("Ordinary text."), null);
  const text = "[pause=200ms] Hello. [speed=75%,volume=60%] Quiet. [speed+25%,voice=am_fenrir][pause=.5s] More.";
  assert.match(speechInputError(text), /invalid command/);
  const script = parseSpeechScript(text.replace("=.5s", "=0.5s") + " [reset] Normal. [pause=1s]");
  assert.equal(script.spans.length, 4);
  assert.deepEqual(script.spans.map(s => [s.speed,s.volume,s.voice,s.pauseBeforeMs]), [[1,1,null,200],[0.75,0.6,null,0],[1,0.6,"am_fenrir",500],[1,1,null,0]]);
  assert.equal(script.trailingPauseMs,1000);
  assert.equal(planSpeech("[speed=75%] One two. [reset] Three.").totalWords,3);
  for (const bad of ["bana[volume=50%]na", "[pitch+13] Hello", "[whisper] Hi", "[voice=notreal] Hi", "[speed=20%] Hi", "[volume+50%] Hi", "[pause=15s] Hi", "hello [reset]", "[pause=1s]", "hello [oops", "hello ]"]) {
    assert.ok(speechInputError(bad), bad);
    assert.throws(() => parseSpeechScript(bad), /Script/);
  }
});

test("script rendering uses exact inserted PCM silence, voice, speed and gain", async () => {
  const { planSpeech, generateSpeechPieces, encodeWav } = await import("../src/audio.mjs");
  const calls = [], events = [];
  const model = { async generate(text, opts) {
    calls.push([text,opts.voice,opts.speed]);
    opts.onPhonemes("test");
    return {audio:new Float32Array([0.5,-0.5]),sampling_rate:24000};
  }};
  const result = await generateSpeechPieces(model,planSpeech("[pause=10ms] Hello. [volume=50%,speed=150%,voice=bm_lewis][pause=20ms] Goodbye. [pause=30ms]"),"af_heart", e=>events.push(e));
  assert.deepEqual(calls,[["Hello.","af_heart",1],["Goodbye.","bm_lewis",1.5]]);
  assert.deepEqual(result.pieces.map(p=>p.length),[240,2,480,2,720]);
  assert.deepEqual([...result.pieces[3]],[0.25,-0.25]);
  assert.ok([0,2,4].every(i=>result.pieces[i].every(n=>n===0)));
  assert.equal(result.gapSeconds,0);
  assert.equal(encodeWav(result.pieces,result.sampleRate,result.gapSeconds).size,44+1444*2);
  assert.equal(events.filter(e=>e.stage==="script-applied").length,1);
});

test("pitch syntax supports absolute and cumulative semitone changes, reset and bounds", async () => {
  const { parseSpeechScript } = await import("../src/audio.mjs");
  const p = parseSpeechScript("[pitch+3] Hello. [pitch-1.5,volume=50%] Again. [pitch=-4] Lower. [reset] Default.");
  assert.deepEqual(p.spans.map(s=>s.pitch), [3,1.5,-4,0]);
  assert.throws(()=>parseSpeechScript("[pitch=12][pitch+1] Hello."), /pitch must stay/);
  assert.throws(()=>parseSpeechScript("bana[pitch-1]na"), /mid-word/);
});
test("pitch DSP shifts a known tone while preserving exact sample count", async () => {
  const { shiftSpeechPitch } = await import("../src/audio.mjs");
  const rate=24000, input=Float32Array.from({length:rate},(_,i)=>0.5*Math.sin(2*Math.PI*220*i/rate));
  assert.equal(shiftSpeechPitch(input,rate,0),input);
  for(const semitones of [-12,-5,3,7,12]) {
    const output=shiftSpeechPitch(input,rate,semitones), target=220*2**(semitones/12);
    assert.equal(output.length,input.length);
    assert.ok(output.every(Number.isFinite));
    let best=0, max=-1;
    for(let hz=Math.floor(target-15);hz<=Math.ceil(target+15);hz++){
      let re=0,im=0;
      for(let i=4800;i<19200;i++){ const a=2*Math.PI*hz*i/rate; re+=output[i]*Math.cos(a); im+=output[i]*Math.sin(a); }
      const power=re*re+im*im;if(power>max){max=power;best=hz;}
    }
    assert.ok(Math.abs(best-target)<=3, "Measured "+best+" vs expected "+target);
  }
  assert.ok(shiftSpeechPitch(new Float32Array(2400),rate,6).every(x=>x===0));
  assert.throws(()=>shiftSpeechPitch(input,rate,13), /Pitch/);
});
test("script pitch processing changes actual PCM, not the native Kokoro speed", async () => {
  const { planSpeech, generateSpeechPieces } = await import("../src/audio.mjs");
  const input=Float32Array.from({length:2400},(_,i)=>0.5*Math.sin(i*0.06));
  const model={async generate(text,options){ assert.equal(options.speed,1); options.onPhonemes("test"); return {audio:input,sampling_rate:24000}; }};
  const output=await generateSpeechPieces(model,planSpeech("[pitch+4] Hello."),"af_heart",()=>{});
  assert.equal(output.pieces[0].length,input.length);
  assert.notDeepEqual(output.pieces[0],input);
});

test("expression presets combine deterministically and reset at sentence boundaries", async () => {
  const { parseSpeechScript,planSpeech } = await import("../src/audio.mjs");
  const p=parseSpeechScript("[pitch+1][angry=50%,excited=50%] Hello there. Next sentence.");
  assert.equal(p.spans.length,2);
  assert.equal(p.spans[0].pitch,3);
  assert.ok(Math.abs(p.spans[0].speed-1.17)<1e-9);
  assert.ok(Math.abs(p.spans[0].volume-1.12)<1e-9);
  assert.equal(p.spans[0].expression,true);
  assert.equal(p.spans[1].expression,false);
  assert.equal(p.spans[1].pitch,1);
  const reverse=parseSpeechScript("[pitch+1][excited=50%,angry=50%] Hello there. Next sentence.");
  assert.deepEqual(reverse.spans,p.spans);
  const scope=parseSpeechScript("[sad] Hello [volume=50%] there. Next.");
  assert.deepEqual(scope.spans.map(s=>s.expression),[true,true,false]);
  assert.equal(scope.spans[2].volume,.5);
  const emph=parseSpeechScript("[stress+2] Very [stress+1] important. Normal.");
  assert.deepEqual(emph.spans.map(s=>s.stress),[2,3,0]);
  const clear=parseSpeechScript("[angry] Hello [neutral] there.");
  assert.deepEqual(clear.spans.map(s=>s.expression),[true,false]);
  assert.equal(planSpeech("[angry] Hello. Next sentence.").chunks.length,2);
  for (const bad of ["[angry=110%] Hi","[stress+6] Hi","[emphasis=110%] Hi","bana[happy]na"]) assert.throws(()=>parseSpeechScript(bad),/Script/);
});
test("expression audio is bounded, finite, and honors mute without changing duration", async () => {
  const { applyExpressionAudio }=await import("../src/audio.mjs");
  const x=Float32Array.from({length:2400},(_,i)=>.95*Math.sin(i*.3));
  const result=applyExpressionAudio(x,24000,.25,1.4);
  assert.equal(result.audio.length,x.length);
  assert.ok(result.peakScale<1);
  assert.ok(result.audio.every(n=>Number.isFinite(n)&&Math.abs(n)<=.980001));
  assert.ok(applyExpressionAudio(x,24000,.2,0).audio.every(n=>n===0));
});


test("engine registry distinguishes optional catalog entries from actual loaded engines", async () => {
  const { createEngineRegistry, createSpeechEngine } = await import("../src/audio.mjs");
  const registry=createEngineRegistry();
  assert.equal(registry.list().length,4);
  assert.ok(registry.list().every(p=>!p.loaded));
  assert.throws(()=>registry.get("chatterbox-nano"),/not loaded/);
  const engine=createSpeechEngine({id:"mock-native",label:"Mock native",voices:["sample"],
    capabilities:{speed:false,phonemes:false},async synthesize(){return {audio:new Float32Array([.1]),sampleRate:16000};}});
  registry.register(engine);
  assert.equal(registry.get("mock-native"),engine);
  assert.equal(registry.list().find(p=>p.id==="mock-native").loaded,true);
  assert.throws(()=>registry.register(engine),/already registered/);
  assert.equal(registry.unregister("mock-native"),true);
  assert.throws(()=>registry.get("mock-native"),/not loaded/);
});
test("shared renderer accepts a non-Kokoro adapter, does not invent phonemes, and preflights all commands", async () => {
  const {createSpeechEngine,planSpeech,generateSpeechPieces}=await import("../src/audio.mjs");
  const calls=[],events=[];
  const engine=createSpeechEngine({id:"mock-native",label:"Mock native",voices:["sample","other"],
    capabilities:{speed:false,phonemes:false},async synthesize(req){calls.push(req);return {audio:new Float32Array([.5,-.5]),sampleRate:16000};}});
  const roster=new Set(engine.voices);
  const result=await generateSpeechPieces(engine,planSpeech("[volume=50%] Hello. [voice=other][pause=100ms] Bye.",roster),"sample",e=>events.push(e));
  assert.deepEqual(calls.map(c=>[c.text,c.voice]),[["Hello.","sample"],["Bye.","other"]]);
  assert.equal(result.sampleRate,16000);
  assert.deepEqual([...result.pieces[0]],[.25,-.25]);
  assert.equal(result.pieces[1].length,1600);
  assert.ok(events.every(e=>e.phonemesAvailable===false&&e.engineId==="mock-native"));
  assert.ok(!events.some(e=>e.stage==="phonemes"));
  assert.equal(events.find(e=>e.stage==="split").phonemized,0);
  const before=calls.length;
  await assert.rejects(generateSpeechPieces(engine,planSpeech("Hello. [speed=150%] Bye.",roster),"sample",()=>{}),/does not support speed/);
  assert.equal(calls.length,before);
  assert.throws(()=>planSpeech("[voice=af_heart] Hi.",roster),/unknown voice/);
});


test("volume fades use the previous volume, span multiple chunks, and persist the target", async()=>{
  const {parseSpeechScript,planSpeech,generateSpeechPieces,applyVolumeRamp}=await import("../src/audio.mjs");
  const p=parseSpeechScript("[volume=80%] First. [fade=20%/500ms] Second. [pitch+1] Third.");
  assert.deepEqual(p.spans.map(s=>s.volume),[.8,.2,.2]);
  assert.deepEqual(p.spans[1].volumeRamp,{from:.8,to:.2,durationMs:500,id:1});
  for(const bad of ["[fade=101%/1s] Hi","[fade=50%/11s] Hi","[fade=50%/0ms] Hi","[fade=50%/1s][volume=20%] Hi","Hi [fade=0%/1s]"])assert.throws(()=>parseSpeechScript(bad),/Script/);
  const ramp={from:1,to:0,durationMs:100};
  const out=applyVolumeRamp(new Float32Array(1601).fill(1),16000,ramp);
  assert.equal(out[0],1);assert.equal(out[800],.5);assert.equal(out[1600],0);
  const plan=planSpeech("[fade=0%/100ms] Hello there. Goodbye.");
  const engine={async generate(text,options){options.onPhonemes("test");return {audio:new Float32Array(1000).fill(.5),sampling_rate:16000};}};
  const events=[];
  const result=await generateSpeechPieces(engine,plan,"af_heart",e=>events.push(e));
  assert.equal(result.pieces[0][0],.5);
  assert.equal(result.pieces[2][0],.1875);
  assert.equal(result.pieces[2][600],0);
  assert.match(events.find(e=>e.stage==="script-applied").scriptSummary,/Volume fades applied: 1. Short spans ending before the target: 0/);
});


test("Chatterbox performance mode preserves a complete utterance and native tag in one inference",async()=>{
  const {createChatterboxEngine,renderChatterboxPerformance,encodeWav}=await import("../src/audio.mjs");
  const features={engine:"chatterbox-nano",transport:"local-stdio-v1",voices:["bundled"],native_tags:["chuckle"],max_text_chars:400,sample_rate:24000,exaggeration:false,cfg_weight:false};
  const wav=await encodeWav([new Float32Array([.5,-.5,0])],24000,0).arrayBuffer();
  const calls=[];
  const engine=createChatterboxEngine(features,async req=>{calls.push(req);return {ok:true,wav_base64:Buffer.from(wav).toString("base64")};});
  const text="Hello. [chuckle] Still the same speaker?";
  const result=await renderChatterboxPerformance(engine,text,"bundled");
  assert.equal(calls.length,1);
  assert.equal(calls[0].text,text);
  assert.equal(result.sampleRate,24000);
  assert.equal(result.pieces.length,1);
  assert.equal(result.pieces[0][1],-.5);
  for(const bad of ["[angry=85%] Hello","[pitch+3] Hello","Hello [chuckle","[chuckle]","x".repeat(401)])
    await assert.rejects(renderChatterboxPerformance(engine,bad,"bundled"));
  assert.equal(calls.length,1);
  assert.throws(()=>createChatterboxEngine(features,async()=>{},{exaggeration:.85}),/Unsupported/);
});
test("Chatterbox accepts original model exaggeration and rejects corrupt PCM",async()=>{
  const {createChatterboxEngine,renderChatterboxPerformance}=await import("../src/audio.mjs");
  const features={engine:"chatterbox-original",transport:"local-stdio-v1",voices:["bundled"],native_tags:[],max_text_chars:400,sample_rate:24000,exaggeration:true,cfg_weight:true};
  const engine=createChatterboxEngine(features,async req=>{
    assert.deepEqual(req.settings,{exaggeration:.85});
    return {ok:true,wav_base64:"AA=="};
  },{exaggeration:.85});
  await assert.rejects(renderChatterboxPerformance(engine,"Hello","bundled"),/Invalid speech WAV/);
});
