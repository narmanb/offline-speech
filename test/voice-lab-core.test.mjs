import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compileScript, joinSpeech, ConditioningCache, chatterboxDevice, generationMessageMatches} from '../src/voice-lab/core.mjs';

test('mixed commands persist, reset, preserve words, and distinguish substitutions', () => {
  const script = "The bear [pitch+2] ate my food! I learned how to swim today [pitch-6] but I can't find the pool, [speed=80%][pause=500ms] where is it? [reset] [angry=85%] [pronounce=\"bairz\"]bears[/pronounce] and Alone.";
  const plan = compileScript(script, {dict:[{word:'bears',say:'beers'},{word:'alone',say:'a lawn'}]});
  assert.deepEqual(plan.map(p=>p.kind==='pause'?p.ms:[p.pitch,p.speed,p.style,p.strength]), [
    [0,100,'active',50], [2,100,'active',50], [-6,100,'active',50], 500, [-6,80,'active',50], [0,100,'angry',85],
  ]);
  assert.equal(plan.at(-1).text,'bairz and a lawn.');
  assert.equal(plan.at(-1).sourceText,'bears and Alone.');
  assert.throws(()=>compileScript('word [unknown]'),/Unknown command/);
});

test('script split preserves Unicode and assembles exact authored silence', () => {
  const plan=compileScript('first [pause=500ms] second [pitch+2] third');
  const audio=joinSpeech(plan,[Float32Array.of(.1),new Float32Array(12000),Float32Array.of(.2),Float32Array.of(.3)]);
  assert.equal(audio.length,13203);
  assert.equal(audio[12001],Math.fround(.2));
  assert.equal(audio[13202],Math.fround(.3));
  const word='😀'.repeat(140);
  assert.equal(compileScript(word).map(p=>p.text).join(''),word);
  assert.ok(compileScript('a'+'😀'.repeat(140)).every(p=>!p.text.endsWith('\uD83D')));
});

test('A/B/A conditioning reuse is bounded and rejected encode leaves old entries intact', async () => {
  const cache=new ConditioningCache(2);
  let encodes=0;
  const request=key=>cache.get(key, async()=>{encodes++; return {key};});
  assert.equal((await request('A')).reused,false);
  await request('B');
  assert.equal((await request('A')).reused,true);
  await assert.rejects(cache.get('broken', async()=>{throw Error('device lost');}),/device lost/);
  assert.equal((await request('B')).reused,true);
  await request('C');
  assert.equal((await request('A')).reused,false);
  assert.equal(encodes,4);
});

test('reference kernels use CPU storage on WebGPU and old events cannot update a new job', () => {
  assert.deepEqual(chatterboxDevice('webgpu'),{
    embed_tokens:'wasm', speech_encoder:'wasm', language_model:'webgpu', conditional_decoder:'webgpu',
  });
  for (const type of ['accepted','gen-event','audio','error']) {
    const m={type,stage:'generate',jobId:4};
    assert.equal(generationMessageMatches(m,5),false);
    assert.equal(generationMessageMatches(m,4),true);
    assert.equal(generationMessageMatches(m,undefined),false);
  }
  assert.equal(generationMessageMatches({type:'error',stage:'load'},undefined),true);
});
