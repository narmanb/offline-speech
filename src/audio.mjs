// Shared speech preparation, progress, and WAV helpers, also inlined by the build.
export const MAX_TEXT_CHARS = 20_000;
// The same unmodified phrase is used for every voice, for fair comparison.
export const VOICE_PREVIEW_TEXT = "the bear ate my cum";
// Build-time substitution: never synthesize from the Test voice button.
export const VOICE_PREVIEW_AUDIO = {};

// Voice Lab script v0.4: strict controls, volume fades and experimental expression.
const SCRIPT_VOICES = new Set(("af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis").split(" "));
const SCRIPT_DEFAULTS = Object.freeze({ speed: 1, volume: 1, voice: null, pitch: 0 });
const EXPRESSION_PRESETS = Object.freeze({
  // [pitch semitones, speed offset, gain offset, brightness]
  angry: [1, .10, .14, .12], excited: [3, .24, .10, .08],
  happy: [2, .12, .04, .06], sad: [-2, -.18, -.22, -.16],
  nervous: [2, .18, -.10, .12], bored: [-2, -.15, -.10, -.08],
  sinister: [-3, -.15, -.08, -.12], scared: [3, .18, -.08, .14],
});
function resolveExpression(state, emotions, stress) {
  const active = Object.entries(emotions).filter(([,n]) => n > 0).sort(([a],[b]) => a.localeCompare(b));
  const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
  let pitch = state.pitch + .75 * stress/5, speed = state.speed - .12 * stress/5;
  let gain = 1 + .16 * stress/5, brightness = .05 * stress/5;
  for (const [name, strength] of active) {
    const [p,s,g,b] = EXPRESSION_PRESETS[name];
    pitch += p*strength; speed += s*strength; gain += g*strength; brightness += b*strength;
  }
  const limited = pitch < -12 || pitch > 12 || speed < .5 || speed > 2 || gain < 0 || gain > 1.4 || Math.abs(brightness) > .35;
  return {...state, pitch:clamp(pitch,-12,12), speed:clamp(speed,.5,2),
    volume:state.volume*clamp(gain,0,1.4), brightness:clamp(brightness,-.35,.35),
    emotions:Object.fromEntries(active), stress, expression:active.length>0 || stress>0, limited};
}

export function parseSpeechScript(text, voiceIds = SCRIPT_VOICES) {
  if (!/[\[\]]/.test(text)) return null;
  if (text.length > MAX_TEXT_CHARS) throw Error("Script exceeds the 20,000 character limit.");
  const tokens = [], commands = [];
  let clean = "", cursor = 0, commandCount = 0;
  const fail = (at, message) => { throw Error("Script character " + (at + 1) + ": " + message); };
  for (const match of text.matchAll(/\[([^\[\]]*)\]/g)) {
    const plain = text.slice(cursor, match.index);
    if (/[\[\]]/.test(plain)) fail(cursor, "unmatched bracket");
    if (plain) tokens.push({ text: plain });
    clean += plain;
    const position = clean.length;
    const tag = match[0], list = match[1].split(",").map(s => s.trim().toLowerCase());
    if (++commandCount > 100) fail(match.index, "at most 100 command groups per script");
    if (list.some(s => !s)) fail(match.index, "empty command");
    const ops = list.map(cmd => {
      if (cmd === "reset") return { kind: "reset" };
      if (cmd === "neutral") return { kind: "neutral" };
      if (cmd === "emphasis") return { kind: "stress", operator: "=", value: 3 };
      let m = /^([a-z]+)(?:=(\d+(?:\.\d+)?)%)?$/.exec(cmd);
      if (m && Object.hasOwn(EXPRESSION_PRESETS,m[1])) {
        const value = m[2] === undefined ? 1 : Number(m[2])/100;
        if (value < 0 || value > 1) fail(match.index,"emotion intensity must be 0–100%");
        return {kind:"emotion",name:m[1],value};
      }
      m = /^stress(=|\+|-)(\d+(?:\.\d+)?)$/.exec(cmd);
      if (m) return {kind:"stress",operator:m[1],value:Number(m[2])};
      m = /^emphasis=(\d+(?:\.\d+)?)%$/.exec(cmd);
      if (m) return {kind:"stress",operator:"=",value:Number(m[1])/20};
      m = /^(speed|volume)(=|\+|-)(\d+(?:\.\d+)?)%$/.exec(cmd);
      if (m) return { kind: m[1], operator: m[2], value: Number(m[3]) / 100 };
      m = /^pitch(?:(=)([+-]?\d+(?:\.\d+)?)|([+-])(\d+(?:\.\d+)?))$/.exec(cmd);
      if (m) return { kind: "pitch", operator: m[1] ?? m[3], value: Number(m[2] ?? m[4]) };
      m = /^fade=(\d+(?:\.\d+)?)%\/(\d+(?:\.\d+)?)(ms|s)$/.exec(cmd);
      if (m) {
        const target=Number(m[1])/100, durationMs=Number(m[2])*(m[3]==="s"?1000:1);
        if (!Number.isFinite(target)||target<0||target>1||!Number.isFinite(durationMs)||durationMs<1||durationMs>10000)
          fail(match.index,"fade requires volume 0–100% and duration 1ms–10s");
        return {kind:"fade",target,durationMs};
      }
      m = /^pause=(\d+(?:\.\d+)?)(ms|s)$/.exec(cmd);
      if (m) return { kind: "pause", value: Number(m[1]) * (m[2] === "s" ? 1000 : 1) };
      m = /^voice=([a-z_]+)$/.exec(cmd);
      if (m) {
        if (!voiceIds.has(m[1])) fail(match.index, "unknown voice ID " + m[1] + " for the selected engine");
        return { kind: "voice", value: m[1] };
      }
      fail(match.index, "unsupported or invalid command " + cmd + " (not applied)");
    });
    tokens.push({ ops, tag, at: match.index, position });
    cursor = match.index + tag.length;
  }
  const tail = text.slice(cursor);
  if (/[\[\]]/.test(tail)) fail(cursor, "unmatched bracket");
  if (tail) tokens.push({ text: tail });
  clean += tail;
  if (!/[\p{L}\p{N}]/u.test(clean)) fail(0, "type some words to speak");
  const spans = [];
  let state = {...SCRIPT_DEFAULTS}, pending = "", pauseMs = 0, totalPause = 0, pendingState = false;
  let emotions = {}, stress = 0, textOffset = 0, boundaryIndex = 0, volumeRamp = null;
  // Sentence boundaries come from the complete unmarked text, not from each
  // separately rendered span. Trailing spaces belong to the following scope.
  const boundaries = [...new Intl.Segmenter("en",{granularity:"sentence"}).segment(clean)]
    .map(({segment,index})=>index+segment.trimEnd().length);
  const expressive = () => stress > 0 || Object.values(emotions).some(n=>n>0);
  const flush = () => {
    if (!/[\p{L}\p{N}]/u.test(pending)) {
      if (pending.trim()) throw Error("Script: isolated punctuation at a command boundary; put it beside a spoken word.");
      pending = ""; return;
    }
    const settings=resolveExpression(state,emotions,stress);
    const ramp=volumeRamp ? {...volumeRamp,from:resolveExpression({...state,volume:volumeRamp.from},emotions,stress).volume,to:settings.volume,id:spans.length} : null;
    spans.push({text: pending, ...settings, pauseBeforeMs: pauseMs,...(ramp?{volumeRamp:ramp}:{})});
    pending = ""; pauseMs = 0; pendingState = false; volumeRamp=null;
  };
  for (const token of tokens) {
    if (token.text !== undefined) {
      const end = textOffset + token.text.length;
      let start = textOffset;
      while (boundaryIndex < boundaries.length && boundaries[boundaryIndex] <= end) {
        const at = boundaries[boundaryIndex++];
        if (at < start) continue;
        pending += token.text.slice(start-textOffset,at-textOffset);
        start = at;
        if (expressive()) {
          flush();
          emotions = {}; stress = 0;
        }
      }
      pending += token.text.slice(start-textOffset);
      textOffset = end;
      continue;
    }
    const left = clean.slice(0, token.position), right = clean.slice(token.position);
    if (/[\p{L}\p{N}\p{M}'’_-]$/u.test(left) && /^[\p{L}\p{N}\p{M}'’_-]/u.test(right)) {
      fail(token.at, "mid-word commands are not supported yet; pronunciation would be damaged");
    }
    flush();
    for (const op of token.ops) {
      if (volumeRamp && ["fade","volume","reset"].includes(op.kind)) fail(token.at,"a pending fade needs speech before another volume change or reset");
      if (op.kind === "fade") {
        volumeRamp={from:state.volume,durationMs:op.durationMs};
        state.volume=op.target; pendingState=true;
      } else if (op.kind === "pause") {
        if (!(op.value >= 0 && op.value <= 10000)) fail(token.at, "pause must be 0–10 seconds");
        totalPause += op.value;
        if (totalPause > 120000) fail(token.at, "total inserted silence must not exceed 120 seconds");
        pauseMs += op.value;
      } else if (op.kind === "reset") { state = {...SCRIPT_DEFAULTS}; emotions = {}; stress = 0; pendingState = true; }
      else if (op.kind === "neutral") { emotions = {}; stress = 0; pendingState = true; }
      else if (op.kind === "emotion") { emotions = {...emotions,[op.name]:op.value}; pendingState = true; }
      else if (op.kind === "stress") {
        const value = op.operator === "=" ? op.value : stress + (op.operator === "+" ? op.value : -op.value);
        if (!Number.isFinite(value) || value < 0 || value > 5) fail(token.at,"stress must stay within 0–5 (emphasis 0–100%)");
        stress=value; pendingState=true;
      }
      else if (op.kind === "voice") { state.voice = op.value; pendingState = true; }
      else if (op.kind === "pitch") {
        const value = op.operator === "=" ? op.value : state.pitch + (op.operator === "+" ? op.value : -op.value);
        if (!Number.isFinite(value) || Math.abs(value) > 12 + 1e-9) fail(token.at, "pitch must stay within -12 to +12 semitones");
        state.pitch = Math.max(-12, Math.min(12, value)); pendingState = true;
      } else {
        const value = op.operator === "=" ? op.value : state[op.kind] + (op.operator === "+" ? op.value : -op.value);
        const min = op.kind === "speed" ? 0.5 : 0, max = op.kind === "speed" ? 2 : 1;
        if (value < min - 1e-9 || value > max + 1e-9) fail(token.at, op.kind + " must stay within " + (min * 100) + "–" + (max * 100) + "%");
        state[op.kind] = Math.max(min, Math.min(max, value));
        pendingState = true;
      }
    }
    commands.push({tag: token.tag, at: token.at, ...resolveExpression(state,emotions,stress), pauseMs});
  }
  flush();
  if (pendingState) fail(text.length - 1, "a final setting change has no speech to affect");
  return { spans, commands, trailingPauseMs: pauseMs };
}
export function describeSpeechScript(script) {
  if (!script) return "Plain text • no scripting commands.";
  const lines = script.spans.map((span, i) => (i + 1) + ". " + (span.pauseBeforeMs ? "Insert " + span.pauseBeforeMs + " ms silence, then " : "") +
    (span.voice ?? "selected voice") + " · speed " + Math.round(span.speed * 100) + "% · volume " + Math.round(span.volume * 100) + "% · pitch " + (span.pitch > 0 ? "+" : "") + span.pitch.toFixed(2).replace(/\.?0+$/, "") + " st" + (span.volumeRamp ? " · fade "+Math.round(span.volumeRamp.from*100)+"% → "+Math.round(span.volumeRamp.to*100)+"% over "+span.volumeRamp.durationMs+" ms" : "") + (span.expression ? " · expression (approximation): " + [...Object.entries(span.emotions).map(([name,n])=>name+" "+Math.round(n*100)+"%"),...(span.stress ? ["emphasis "+Math.round(span.stress*20)+"%"] : [])].join(", ") + " · tone " + Math.round(span.brightness*100) + "%" + (span.limited ? " · limits applied" : "") : "") + " — " + span.text.trim().slice(0, 100));
  if (script.trailingPauseMs) lines.push("End: insert " + script.trailingPauseMs + " ms silence.");
  return script.commands.length + " command group(s) validated. Base settings persist; emotions and emphasis end at the sentence boundary. Last setting wins for the same parameter. Preview only, not proof of rendering.\n" + lines.join("\n");
}


export function speechInputError(text, voiceIds = SCRIPT_VOICES) {
  if (text.length > MAX_TEXT_CHARS) return "Please use at most 20,000 characters at a time.";
  if (!/[\p{L}\p{N}]/u.test(text)) return "Type something to speak.";
  try { parseSpeechScript(text, voiceIds); } catch (error) { return error.message; }
  return "";
}

export function setupSpeechForm() {
  const text = document.getElementById("text");
  text.maxLength = MAX_TEXT_CHARS;
  const label = document.querySelector('label[for="text"]');
  if (label) label.textContent = `Text to speak (up to ${MAX_TEXT_CHARS.toLocaleString("en-US")} characters)`;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Scripting reference and diagnostics · v0.4.1";
  const help = document.createElement("p");
  help.textContent = "Try: Hello. [speed=75%,volume=60%] Slow and quiet. [pause=500ms][voice=am_fenrir] Another voice. [reset] Back to normal. Speed 50–200%; volume 0–100%; relative +/− percentage points; pause 0–10s; voice IDs such as af_heart. Pitch: [pitch+3], [pitch-2], [pitch=0] in semitones, range ±12; pitch processing preserves duration but is experimental. Experimental expression: [angry,excited=50%], [happy], [sad], [nervous], [bored], [sinister], [scared], [stress+2], [emphasis=60%], [neutral]. Emotions and emphasis expire at the end of a sentence; [neutral] clears them sooner. These are parameter-based approximations, not model-native acting or lexical stress. Volume transition: [fade=20%/500ms] changes from the previous volume to 20% over 500 ms of the next spoken span. If the span ends early the next span starts at the target. Pitch/speed ramps and mid-word edits are not supported yet.";
  const preview = document.createElement("pre");
  preview.id = "script-diagnostics";
  preview.style.whiteSpace = "pre-wrap";
  preview.style.overflowWrap = "anywhere";
  preview.setAttribute("aria-live", "polite");
  const example = document.createElement("button");
  example.type = "button"; example.textContent = "Load script example";
  example.addEventListener("click", () => {
    text.value = "Hello. [speed=75%,volume=60%] Slow and quiet. [pause=500ms][voice=am_fenrir] Another voice. [reset] Back to normal.";
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  details.append(summary, help, example, preview);
  text.closest(".field").after(createCommandEditor(text), details);
  const validate = () => {
    try { const script = parseSpeechScript(text.value); preview.textContent = describeSpeechScript(script); if (script) details.open = true; }
    catch (error) { preview.textContent = error.message; details.open = true; }
  };
  text.addEventListener("input", validate);
  validate();
}

// A small, keyboard accessible command builder. Insert at the caret or just
// before a selected passage; never replace selected text or the user's draft.
export function createCommandEditor(text) {
  const root=document.createElement("fieldset"); root.id="command-editor";
  const legend=document.createElement("legend"); legend.textContent="Visual command editor";
  const labeled=(name,control)=>{const label=document.createElement("label"); label.append(document.createTextNode(name+" "),control); return label;};
  const choice=document.createElement("select"); choice.id="command-type";
  const specs={
    pitch:{label:"Pitch (semitones)",min:-12,max:12,step:.5,value:0,suffix:" st",make:n=>"[pitch="+n+"]"},
    speed:{label:"Speed (%)",min:50,max:200,step:5,value:100,suffix:"%",make:n=>"[speed="+n+"%]"},
    volume:{label:"Volume (%)",min:0,max:100,step:5,value:100,suffix:"%",make:n=>"[volume="+n+"%]"},
    pause:{label:"Pause (milliseconds)",min:0,max:10000,step:50,value:500,suffix:" ms",make:n=>"[pause="+n+"ms]"},
    fade:{label:"Volume transition (fade)",min:0,max:100,step:5,value:25,suffix:"%",make:(n,d)=>"[fade="+n+"%/"+d+"ms]"},
    emphasis:{label:"Emphasis (%)",min:0,max:100,step:5,value:60,suffix:"%",make:n=>"[emphasis="+n+"%]"},
    ...Object.fromEntries(Object.keys(EXPRESSION_PRESETS).map(name=>[name,{label:name[0].toUpperCase()+name.slice(1)+" intensity (%)",min:0,max:100,step:5,value:100,suffix:"%",make:n=>"["+name+"="+n+"%]"}])),
    neutral:{label:"Clear expression",make:()=>"[neutral]"},
    reset:{label:"Reset all settings",make:()=>"[reset]"},
    voice:{label:"Selected voice",make:()=>"[voice="+document.getElementById("voice").value+"]"}
  };
  for(const [key,spec] of Object.entries(specs)) choice.add(new Option(spec.label,key));
  const value=document.createElement("input");value.type="range";value.id="command-value";value.setAttribute("aria-label","Command value");
  const amount=document.createElement("output");amount.htmlFor="command-value";
  const valueRow=labeled("Value",value);valueRow.append(amount);
  const duration=document.createElement("input");duration.type="range";duration.id="command-duration";duration.min="50";duration.max="10000";duration.step="50";duration.value="500";duration.setAttribute("aria-label","Fade duration in milliseconds");
  const durationOut=document.createElement("output");durationOut.htmlFor="command-duration";
  const durationRow=labeled("Fade duration",duration);durationRow.append(durationOut);
  const result=document.createElement("code");result.id="command-preview";result.setAttribute("aria-live","polite");
  const insert=document.createElement("button");insert.type="button";insert.id="insert-command";insert.textContent="Insert command";
  const hint=document.createElement("p");hint.textContent="Place the cursor before the words to affect. Inserting a command preserves your text; mid-word placement is not supported.";
  const refresh=()=>{
    const spec=specs[choice.value];
    valueRow.hidden=spec.min===undefined;durationRow.hidden=choice.value!=="fade";
    amount.textContent=value.value+(spec.suffix||"");durationOut.textContent=duration.value+" ms";
    result.textContent=spec.make(Number(value.value),Number(duration.value));
    insert.disabled=choice.value==="voice"&&!document.getElementById("voice").value;
  };
  const select=()=>{
    const spec=specs[choice.value];
    if(spec.min!==undefined){value.min=String(spec.min);value.max=String(spec.max);value.step=String(spec.step);value.value=String(spec.value);}
    refresh();
  };
  choice.addEventListener("change",select);
  value.addEventListener("input",refresh);duration.addEventListener("input",refresh);
  document.getElementById("voice").addEventListener("change",refresh);
  insert.addEventListener("click",()=>{
    const tag=result.textContent,start=text.selectionStart,end=text.selectionEnd;
    if(text.value.length+tag.length>MAX_TEXT_CHARS)return;
    text.setRangeText(tag,start,start,"end");
    text.setSelectionRange(start+tag.length,end+tag.length);
    text.dispatchEvent(new Event("input",{bubbles:true}));text.focus();
  });
  root.append(legend,labeled("Command",choice),document.createElement("br"),valueRow,document.createElement("br"),durationRow,document.createElement("br"),result,document.createTextNode(" "),insert,hint);
  choice.value="fade"; select();
  return root;
}

// The preview is a separate audio player with build-time WAV data. It never
// touches the model, editor, generated WAV, or inference cache.
export function setupVoicePreview(samples = VOICE_PREVIEW_AUDIO) {
  const button=document.getElementById("test-voice");
  const voice=document.getElementById("voice");
  const status=document.getElementById("voice-preview-status");
  const mainAudio=document.getElementById("audio");
  const audio=new Audio();
  let attempt=0;
  const refresh=()=>setControlEnabled("test-voice",typeof samples[voice.value]==="string");
  const stop=()=>{attempt++;audio.pause();audio.removeAttribute("src");audio.load();status.textContent="";};
  voice.addEventListener("change",()=>{stop();refresh();});
  button.addEventListener("click",()=>{
    const data=samples[voice.value];
    if(!data)return;
    stop();mainAudio.pause();
    const current=++attempt;
    audio.src="data:audio/wav;base64,"+data;
    status.textContent="Playing saved voice sample.";
    audio.play().catch(error=>{if(current===attempt)status.textContent="Voice sample could not play: "+error.message;});
  });
  audio.addEventListener("ended",()=>{status.textContent="Voice sample finished.";});
  mainAudio.addEventListener("play",stop);
  document.getElementById("speak").addEventListener("click",stop);
  document.getElementById("cancel").addEventListener("click",stop);
  document.getElementById("clear-audio-cache").addEventListener("click",stop);
  refresh();
  if(!Object.keys(samples).length)status.textContent="Saved samples are not included in this development build.";
  return {stop,refresh};
}

// Disabled controls stay in place. The disabled look is PRN UI's `.btn--disabled` class.
export function setControlEnabled(id, enabled) {
  const el = document.getElementById(id);
  const disabled = !enabled;
  if ("disabled" in el) el.disabled = disabled;
  if (el.classList.contains("btn")) el.classList.toggle("btn--disabled", disabled);
  if (el.tagName === "A") el.setAttribute("aria-disabled", disabled ? "true" : "false");
}

export function splitIntoChunks(text, maxLength = 300) {
  if (!Number.isInteger(maxLength) || maxLength < 2) throw new Error("Invalid chunk length");
  if (!/[\p{L}\p{N}]/u.test(text)) return [];
  const chunks = [];
  let current = "";
  const push = (piece) => {
    if (current && current.length + 1 + piece.length > maxLength) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current} ${piece}` : piece;
  };
  for (const sentence of text.trim().split(/(?<=[.!?…;:])\s+/)) {
    if (sentence.length <= maxLength) {
      push(sentence);
      continue;
    }
    for (const word of sentence.split(/\s+/)) {
      // Iterate code points so a boundary never splits a surrogate pair.
      let piece = "";
      for (const character of word) {
        if (piece.length + character.length > maxLength) {
          push(piece);
          piece = "";
        }
        piece += character;
      }
      if (piece) push(piece);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// Encode each piece directly, avoiding a second, combined Float32 audio buffer.
export function encodeWav(pieces, sampleRate, gapSeconds = 0.15) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 0x7fffffff) {
    throw new Error("Invalid sample rate");
  }
  if (!Number.isFinite(gapSeconds) || gapSeconds < 0) throw new Error("Invalid audio gap");
  const gap = Math.round(gapSeconds * sampleRate);
  const sampleCount = pieces.reduce((n, piece) => n + piece.length, 0) + gap * Math.max(0, pieces.length - 1);
  const dataBytes = sampleCount * 2;
  if (!Number.isSafeInteger(dataBytes) || dataBytes > 0xffffffff - 36) throw new Error("Audio is too large for WAV");
  const header = new DataView(new ArrayBuffer(44));
  const ascii = (offset, value) => {
    for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i));
  };
  ascii(0, "RIFF");
  header.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  ascii(36, "data");
  header.setUint32(40, dataBytes, true);
  const parts = [header.buffer];
  const silence = new Uint8Array(pieces.length > 1 ? gap * 2 : 0);
  for (let p = 0; p < pieces.length; p++) {
    const samples = pieces[p];
    const pcm = new DataView(new ArrayBuffer(samples.length * 2));
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) throw new Error("The model returned invalid audio samples");
      const value = Math.max(-1, Math.min(1, samples[i]));
      pcm.setInt16(i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
    }
    if (p) parts.push(silence);
    parts.push(pcm.buffer);
  }
  return new Blob(parts, { type: "audio/wav" });
}

// Kokoro returns one waveform per inference call, not per-word callbacks.
// Count words only after the corresponding sentence/chunk has really completed.
export function planSpeech(text, voiceIds = SCRIPT_VOICES) {
  const script = parseSpeechScript(text, voiceIds);
  if (script) {
    const sentences = [], chunks = [];
    for (const span of script.spans) {
      const part = planPlainSpeech(span.text);
      const base = sentences.length;
      sentences.push(...part.sentences);
      for (const [i, chunk] of part.chunks.entries()) chunks.push({...chunk, sentence: chunk.sentence + base, speed: span.speed, volume: span.volume, voice: span.voice, pitch: span.pitch, expression: span.expression, brightness: span.brightness, ...(span.volumeRamp ? {volumeRamp:span.volumeRamp, rampLast:i===part.chunks.length-1} : {}), silenceBeforeMs: i === 0 ? span.pauseBeforeMs : 150});
    }
    return { sentences, chunks, totalWords: chunks.reduce((n,c) => n + c.words, 0), script };
  }
  return planPlainSpeech(text);
}
function planPlainSpeech(text) {
  const words = new Intl.Segmenter("en", { granularity: "word" });
  const compactLength = value => value.replace(/\s/gu, "").length;
  const sentences = [], chunks = [];
  for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text.trim())) {
    const parts = splitIntoChunks(segment.trim());
    if (!parts.length) continue;
    const sentence = sentences.length;
    const source = segment.trim();
    const wordEnds = [];
    let position = 0;
    for (const part of words.segment(source)) {
      position += compactLength(part.segment);
      if (part.isWordLike) wordEnds.push(position);
    }
    sentences.push({ text: source, words: wordEnds.length });
    let offset = 0, completed = 0;
    for (const part of parts) {
      offset += compactLength(part);
      let count = completed;
      while (count < wordEnds.length && wordEnds[count] <= offset) count++;
      chunks.push({ text: part, words: count - completed, sentence });
      completed = count;
    }
  }
  return { sentences, chunks, totalWords: chunks.reduce((sum, chunk) => sum + chunk.words, 0) };
}

export function shiftSpeechPitch(samples, sampleRate, semitones) {
  if (!Number.isFinite(semitones) || Math.abs(semitones) > 12) throw Error("Pitch must be within ±12 semitones.");
  if (semitones === 0) return samples;
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || samples.length < 64) throw Error("Audio is too short or has an unsupported sample rate for pitch shifting.");
  // Band-limited resampling changes pitch and duration; WSOLA restores duration.
  // The windowed-sinc table avoids expensive trigonometry per audio sample.
  const ratio = 2 ** (semitones / 12), length = Math.max(2, Math.round(samples.length / ratio));
  const pitched = new Float32Array(length), phases = 128, radius = 12, taps = radius * 2;
  const table = new Float64Array(phases * taps), cutoff = Math.min(1, 1 / ratio) * 0.95;
  for (let phase = 0; phase < phases; phase++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = k - radius + 1 - phase / phases;
      const z = Math.PI * cutoff * x;
      const w = Math.abs(x) < radius ? 0.5 + 0.5 * Math.cos(Math.PI * x / radius) : 0;
      const v = cutoff * (Math.abs(z) < 1e-10 ? 1 : Math.sin(z) / z) * w;
      table[phase*taps+k] = v; sum += v;
    }
    for (let k = 0; k < taps; k++) table[phase*taps+k] /= sum;
  }
  for (let i = 0; i < length; i++) {
    const pos = i * ratio, base = Math.floor(pos);
    const phase = Math.min(phases-1, Math.floor((pos-base)*phases));
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const j = Math.max(0, Math.min(samples.length-1, base+k-radius+1));
      sum += samples[j] * table[phase*taps+k];
    }
    pitched[i] = sum;
  }
  // Waveform-similarity overlap-add. Keep both endpoints anchored and search
  // around the ideal analysis position for a phase-aligned overlap.
  const output = new Float32Array(samples.length);
  const frame = Math.max(8, Math.min(Math.round(sampleRate * 0.04), Math.floor(length/2), Math.floor(output.length/2)));
  const hop = Math.max(4, Math.floor(frame/2)), search = Math.round(sampleRate*0.015);
  const end = output.length-frame, sourceEnd = length-frame;
  output.set(pitched.subarray(0, frame));
  let previous = 0;
  while (previous < end) {
    const dest = Math.min(end, previous+hop), overlap = previous+frame-dest;
    const ideal = Math.round(dest*sourceEnd/end);
    let best = ideal, bestScore = -Infinity;
    if (dest !== end) {
      const lo = Math.max(0,ideal-search), hi = Math.min(sourceEnd,ideal+search);
      const score = (p, stride) => {
        let dot=0, aa=0, bb=0;
        for(let k=0;k<overlap;k+=stride) {
          const a=output[dest+k], b=pitched[p+k];
          dot+=a*b; aa+=a*a; bb+=b*b;
        }
        return aa*bb < 1e-14 ? -Math.abs(p-ideal)*0.00001 :
          dot/Math.sqrt(aa*bb) - 0.02*Math.abs(p-ideal)/Math.max(1,search);
      };
      for(let p=lo;p<=hi;p+=4) {
        const s=score(p,4);
        if(s>bestScore){bestScore=s;best=p;}
      }
      const coarse=best; bestScore=-Infinity;
      for(let p=Math.max(lo,coarse-4);p<=Math.min(hi,coarse+4);p++){
        const s=score(p,1);
        if(s>bestScore){bestScore=s;best=p;}
      }
    } else best=sourceEnd;
    for(let k=0;k<frame;k++){
      const b=pitched[best+k];
      if(k<overlap){
        const w=0.5-0.5*Math.cos(Math.PI*k/Math.max(1,overlap-1));
        output[dest+k]=output[dest+k]*(1-w)+b*w;
      } else output[dest+k]=b;
    }
    previous=dest;
  }
  return output;
}

// Sample-count-based linear gain envelope, with a constant endpoint after the fade.
export function volumeRampGain(ramp,sampleRate,offset,index) {
  const steps=Math.max(1,Math.round(ramp.durationMs*sampleRate/1000));
  const t=Math.min(1,(offset+index)/steps);
  return ramp.from+(ramp.to-ramp.from)*t;
}
export function applyVolumeRamp(samples,sampleRate,ramp,offset=0) {
  return Float32Array.from(samples,(sample,i)=>sample*volumeRampGain(ramp,sampleRate,offset,i));
}
// Modest spectral tilt and peak protection for expression presets only.
export function applyExpressionAudio(samples, sampleRate, brightness, gain, ramp = null, offset = 0) {
  if (!Number.isFinite(brightness) || Math.abs(brightness) > .35 || !Number.isFinite(gain) || gain < 0 || gain > 1.4) throw Error("Invalid expression audio parameters");
  const output = new Float32Array(samples.length);
  const alpha = 1 - Math.exp(-2*Math.PI*1000/sampleRate);
  let low = 0, peak = 0;
  for (let i=0;i<samples.length;i++) {
    low += alpha*(samples[i]-low);
    const value = (samples[i] + brightness*(samples[i]-low))*(ramp?volumeRampGain(ramp,sampleRate,offset,i):gain);
    if (!Number.isFinite(value)) throw Error("Invalid expression audio sample");
    output[i] = value;
    peak = Math.max(peak,Math.abs(value));
  }
  const peakScale = peak > .98 ? .98/peak : 1;
  if (peakScale < 1) for(let i=0;i<output.length;i++) output[i] *= peakScale;
  return {audio:output,peakScale};
}

// Platform-neutral inference contract. A native bridge or a browser backend
// can supply the same async synthesize(request, callbacks) function.
export function createSpeechEngine({id, label, voices, capabilities, synthesize}) {
  if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id) ||
      typeof label !== "string" || !label.trim() || !Array.isArray(voices) ||
      !voices.length || voices.some(v=>typeof v !== "string" || !/^[a-z_]+$/.test(v)) ||
      new Set(voices).size !== voices.length || typeof synthesize !== "function" ||
      typeof capabilities?.speed !== "boolean" || typeof capabilities?.phonemes !== "boolean")
    throw Error("Invalid speech engine descriptor");
  const roster = Object.freeze([...voices]);
  const features = Object.freeze({speed:capabilities.speed,phonemes:capabilities.phonemes});
  return Object.freeze({id,label,voices:roster,capabilities:features,
    async synthesize(request,callbacks) {
      if (!roster.includes(request.voice)) throw Error(label+": unknown voice "+request.voice);
      if (request.speed !== undefined && (!Number.isFinite(request.speed)||request.speed<.5||request.speed>2))
        throw Error("Invalid speech speed");
      if (!features.speed && request.speed !== undefined && request.speed !== 1)
        throw Error(label+": this engine does not support speed control");
      return synthesize(request,callbacks);
    }});
}
export function createKokoroEngine(tts, voices = [...SCRIPT_VOICES]) {
  if (!tts || typeof tts.generate !== "function") throw Error("Kokoro model not loaded");
  return createSpeechEngine({id:"kokoro",label:"Kokoro",voices,
    capabilities:{speed:true,phonemes:true},
    async synthesize({text,voice,speed},{onPhonemes}) {
      const output = await tts.generate(text,{voice,...(speed === undefined ? {} : {speed}),onPhonemes});
      return {audio:output.audio,sampleRate:output.sampling_rate};
    }});
}
// A platform supplies a local request transport (desktop subprocess or future
// Android native bridge). No network service is implied by this interface.
export function decodeSpeechWav(bytes, expectedRate) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 46) throw Error("Invalid speech WAV");
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const str = (offset,n) => String.fromCharCode(...bytes.subarray(offset,offset+n));
  if (str(0,4)!=="RIFF" || str(8,4)!=="WAVE" || d.getUint32(4,true)!==bytes.length-8 ||
      str(12,4)!=="fmt " || d.getUint32(16,true)!==16 || d.getUint16(20,true)!==1 ||
      d.getUint16(22,true)!==1 || d.getUint16(34,true)!==16 || str(36,4)!=="data")
    throw Error("Expected mono PCM16 WAV");
  const sampleRate=d.getUint32(24,true), length=d.getUint32(40,true);
  if (sampleRate!==expectedRate || d.getUint32(28,true)!==sampleRate*2 ||
      d.getUint16(32,true)!==2 || length!==bytes.length-44 || length%2)
    throw Error("Invalid speech WAV metadata");
  const audio=new Float32Array(length/2);
  for(let i=0;i<audio.length;i++) audio[i]=d.getInt16(44+i*2,true)/32768;
  return {audio,sampleRate};
}
export function createChatterboxEngine(features, request, settings = {}) {
  const labels={"chatterbox-nano":"Chatterbox Nano","chatterbox-turbo":"Chatterbox Turbo","chatterbox-original":"Chatterbox"};
  if (!Object.hasOwn(labels,features?.engine) || features.transport!=="local-stdio-v1" ||
      !Array.isArray(features.voices) || features.sample_rate!==24000 ||
      !Number.isInteger(features.max_text_chars) || features.max_text_chars<1 ||
      !Array.isArray(features.native_tags) || typeof features.exaggeration!=="boolean" ||
      typeof request!=="function") throw Error("Unsupported Chatterbox worker contract");
  const tags=new Set(features.native_tags);
  const config={...settings};
  for(const [key,value] of Object.entries(config)) {
    const supported=key==="temperature" || key==="exaggeration"&&features.exaggeration || key==="cfg_weight"&&features.cfg_weight;
    const min=key==="temperature"?.1:0, max=key==="temperature"?1.5:1;
    if(!supported || typeof value!=="number" || !Number.isFinite(value)||value<min||value>max)
      throw Error("Unsupported Chatterbox setting: "+key);
  }
  const engine=createSpeechEngine({id:features.engine,label:labels[features.engine],voices:features.voices,
    capabilities:{speed:false,phonemes:false},
    async synthesize({text}) {
      if(typeof text!=="string"||!text.trim()||text.length>features.max_text_chars) throw Error("Chatterbox utterance exceeds supported length or is empty");
      const plain=text.replace(/\[([^\[\]]+)\]/g,(_,tag)=>{
        if(!tags.has(tag)) throw Error("Unsupported native Chatterbox command: "+tag);
        return "";
      });
      if(/[\[\]]/.test(plain)||!plain.trim()) throw Error("Invalid Chatterbox utterance");
      const reply=await request({action:"synthesize",text,settings:config});
      if(!reply?.ok)throw Error(reply?.error||"Chatterbox synthesis failed");
      if(typeof reply.wav_base64!=="string"||reply.wav_base64.length>24*1024*1024)throw Error("Invalid Chatterbox audio response");
      const bytes=Uint8Array.from(atob(reply.wav_base64),c=>c.charCodeAt(0));
      return decodeSpeechWav(bytes,features.sample_rate);
    }});
  return Object.freeze({...engine,performanceMode:true,maxTextChars:features.max_text_chars,nativeTags:Object.freeze([...tags]),exaggeration:features.exaggeration});
}
// Performance mode intentionally uses one inference for the whole utterance,
// not the word/sentence splitter used for precision DSP. Reject incompatible
// tags instead of silently falling back to simulated emotions.
export async function renderChatterboxPerformance(engine,text,voice) {
  if(!engine?.performanceMode)throw Error("A Chatterbox performance engine is required");
  const result=await engine.synthesize({text,voice},{});
  return {pieces:[result.audio],sampleRate:result.sampleRate,gapSeconds:0};
}

// Catalog entries are metadata, not downloadable or installed model packs.
// Keep model storage and platform-specific inference out of the script parser.
export const SPEECH_ENGINE_CATALOG = Object.freeze([
  Object.freeze({id:"kokoro",label:"Kokoro",included:true}),
  Object.freeze({id:"chatterbox-nano",label:"Chatterbox Nano",included:false}),
  Object.freeze({id:"chatterbox-turbo",label:"Chatterbox Turbo",included:false}),
  Object.freeze({id:"chatterbox-original",label:"Chatterbox",included:false}),
]);
export function createEngineRegistry() {
  const engines = new Map();
  return Object.freeze({
    register(engine) {
      if (!engine || typeof engine.synthesize !== "function" || !engine.capabilities || !Array.isArray(engine.voices)) throw Error("Invalid speech engine");
      if (engines.has(engine.id)) throw Error("Speech engine already registered: "+engine.id);
      engines.set(engine.id,engine);
    },
    get(id) {
      const engine = engines.get(id);
      if (!engine) throw Error("Speech engine not loaded: "+id);
      return engine;
    },
    unregister(id) {return engines.delete(id);},
    list() {
      const items = SPEECH_ENGINE_CATALOG.map(pack=>({...pack,loaded:engines.has(pack.id)}));
      for (const engine of engines.values()) if (!items.some(p=>p.id===engine.id))
        items.push({id:engine.id,label:engine.label,included:false,loaded:true});
      return items;
    }
  });
}
export async function generateSpeechPieces(engine, plan, voice, report, isCancelled = () => false) {
  // Retain compatibility with the old Kokoro-shaped test/library entry point.
  if (typeof engine?.synthesize !== "function") engine = createKokoroEngine(engine);

  const { sentences, chunks, totalWords } = plan;
  if (!chunks.length) throw new Error("Type something to speak");
  // Validate every span before generating anything; unsupported features must not silently disappear.
  for (const chunk of chunks) {
    if (!engine.voices.includes(chunk.voice ?? voice)) throw Error(engine.label+": unknown voice "+(chunk.voice ?? voice));
    if (!engine.capabilities.speed && chunk.speed !== undefined && chunk.speed !== 1) throw Error(engine.label+": this engine does not support speed control");
  }
  const pieces = [], sentenceWords = sentences.map(() => 0);
  let sampleRate, completedWords = 0, phonemized = 0, expressionChunks = 0, limitedChunks = 0, fadeCount=0, shortFades=0;
  const fadeOffsets=new Map();
  const emit = (stage, extra = {}) => report({ stage, totalWords, completedWords, phonemized, phonemesAvailable:engine.capabilities.phonemes, engineId:engine.id, totalChunks: chunks.length, totalSentences: sentences.length, ...extra });
  emit("split", { sentences });
  try {
    for (let index = 0; index < chunks.length; index++) {
      if (isCancelled()) { emit("cancelled"); return null; }
      const chunk = chunks[index];
      const position = { current: index + 1, sentence: chunk.sentence };
      emit(engine.capabilities.phonemes ? "phonemes" : "generating", position);
      let notified = false;
      const output = await engine.synthesize({text:chunk.text,voice:chunk.voice ?? voice,...(plan.script ? {speed:chunk.speed} : {})},{
        onPhonemes(phonemes) {
          if (!engine.capabilities.phonemes || notified || typeof phonemes !== "string") throw Error("Invalid "+engine.label+" phoneme-progress callback");
          notified = true;
          phonemized++;
          emit("generating",{...position,phonemes});
        }
      });
      if (engine.capabilities.phonemes && !notified) throw Error(engine.label+" did not report phoneme progress; rebuild with a supported phoneme-progress adapter");
      if (!(output?.audio instanceof Float32Array) || !output.audio.length) throw Error("The model returned empty or invalid audio");
      if (!Number.isInteger(output.sampleRate) || output.sampleRate<8000 || output.sampleRate>192000) throw Error("The model returned an invalid sample rate");
      if (sampleRate !== undefined && sampleRate !== output.sampleRate) throw Error("The model changed sample rate between chunks");
      sampleRate = output.sampleRate;
      if (plan.script && chunk.silenceBeforeMs) pieces.push(new Float32Array(Math.round(sampleRate * chunk.silenceBeforeMs / 1000)));
      const shifted = chunk.pitch ? shiftSpeechPitch(output.audio, sampleRate, chunk.pitch) : output.audio;
      const ramp=chunk.volumeRamp;
      const rampOffset=ramp?(fadeOffsets.get(ramp.id)??0):0;
      if (chunk.expression) {
        const shaped = applyExpressionAudio(shifted,sampleRate,chunk.brightness,chunk.volume,ramp,rampOffset);
        expressionChunks++;
        if (shaped.peakScale < 1) limitedChunks++;
        pieces.push(shaped.audio);
      } else {
        const rendered = ramp ? applyVolumeRamp(shifted,sampleRate,ramp,rampOffset) : plan.script && chunk.volume !== 1 ? Float32Array.from(shifted, sample => sample * chunk.volume) : shifted;
        pieces.push(rendered);
      }
      if(ramp){
        const count=rampOffset+shifted.length;
        if(chunk.rampLast){
          fadeCount++;if(count-1<Math.round(ramp.durationMs*sampleRate/1000)) shortFades++;
          fadeOffsets.delete(ramp.id);
        }else fadeOffsets.set(ramp.id,count);
      }
      completedWords += chunk.words;
      sentenceWords[chunk.sentence] += chunk.words;
      emit("completed", { ...position, sentenceWords: sentenceWords[chunk.sentence] });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (isCancelled()) { emit("cancelled"); return null; }
    if (plan.script?.trailingPauseMs) pieces.push(new Float32Array(Math.round(sampleRate * plan.script.trailingPauseMs / 1000)));
    if (plan.script) emit("script-applied", { scriptPlan: describeSpeechScript(plan.script), scriptSummary: "Rendered successfully: " + plan.script.commands.length + " validated command group(s); voice and supported speed settings passed to "+engine.label+", duration-preserving pitch shift (when requested), volume gain and requested silence applied to PCM. Settings that were overridden before speech use the last value. The speech engine may add its own natural pauses." + (expressionChunks ? " Experimental expression applied to "+expressionChunks+" chunk(s); this changes audio parameters, not model-native emotion. Peak protection reduced gain in "+limitedChunks+" chunk(s)." : "") + (fadeCount ? " Volume fades applied: "+fadeCount+". Short spans ending before the target: "+shortFades+"; following spans use the target volume." : "") });
    emit("encoding");
    return { pieces, sampleRate, ...(plan.script ? { gapSeconds: 0 } : {}) };
  } catch (error) { emit("error"); throw error; }
}

// Shared by the hosted page and the standalone HTML; every value is text, not HTML.
export function renderSpeechProgress(event) {
  const $ = id => document.getElementById(id);
  const { stage, totalWords, completedWords, sentence, totalSentences, phonemized, totalChunks } = event;
  if (stage === "script-applied") {
    const preview = $("script-diagnostics");
    if (preview) { preview.textContent = event.scriptPlan + "\n\n" + event.scriptSummary; preview.closest("details").open = true; }
    return "Script controls applied; preparing WAV.";
  }
  if (stage === "split") {
    $("sentence-progress").replaceChildren(...event.sentences.map(item => {
      const li = document.createElement("li");
      const text = document.createElement("span"), state = document.createElement("small");
      text.textContent = item.text; state.textContent = `0 / ${item.words} words · waiting`;
      li.append(text, state); li.dataset.words = item.words;
      return li;
    }));
    $("split-state").textContent = `Sentence breaks · ${totalSentences} sentence${totalSentences === 1 ? "" : "s"}, ${totalChunks} model chunk${totalChunks === 1 ? "" : "s"}`;
    $("phoneme-text").textContent = event.phonemesAvailable === false ? "This engine does not expose phonemes." : "Waiting for phonemes…";
  }
  if (Number.isFinite(totalWords)) {
    $("speech-progress").max = Math.max(1, totalWords);
    $("speech-progress").value = completedWords;
    $("generation-state").textContent = `Speech generation · ${completedWords} / ${totalWords} words complete`;
    $("phoneme-state").textContent = event.phonemesAvailable === false ? "Phoneme progress unavailable for this engine" : `Phoneme generation · ${phonemized} / ${totalChunks} chunk${totalChunks === 1 ? "" : "s"} prepared`;
  }
  const labels = { split: "Sentence breaks ready", phonemes: `Generating phonemes · sentence ${sentence + 1} of ${totalSentences}`, generating: `Generating speech · sentence ${sentence + 1} of ${totalSentences}`, completed: `Generated sentence chunk ${event.current} of ${totalChunks}`, encoding: "Preparing WAV file…", cancelled: "Preparation stopped", error: "Preparation failed", done: "WAV ready · speech generation complete" };
  const label = labels[stage] ?? "";
  $("speech-stage").textContent = label;
  if (event.phonemes !== undefined) $("phoneme-text").textContent = event.phonemes;
  const row = $("sentence-progress").children[sentence];
  if (row) {
    row.setAttribute("aria-current", stage === "completed" ? "false" : "step");
    row.lastChild.textContent = stage === "completed" ? `${event.sentenceWords} / ${row.dataset.words} words complete` : stage === "phonemes" ? "Generating phonemes…" : "Generating speech…";
  }
  return label;
}

export function resetSpeechProgress() {
  const $ = id => document.getElementById(id);
  $("speech-stage").textContent = "Waiting to speak.";
  for (const id of ["split-state", "phoneme-state", "generation-state", "phoneme-text"]) $(id).textContent = "";
  $("sentence-progress").replaceChildren();
  $("speech-progress").max = 1;
  $("speech-progress").value = 0;
}

export function setupTheme() {
  const select = document.getElementById("theme");
  try {
    const saved = localStorage.getItem("offline-speech:theme");
    if (["system", "light", "dark"].includes(saved)) select.value = saved;
  } catch { /* Theme selection still works when browser storage is unavailable. */ }
  const apply = () => {
    document.documentElement.dataset.theme = select.value;
    const theme = document.querySelector('meta[name="theme-color"]');
    if (theme) theme.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
    try { localStorage.setItem("offline-speech:theme", select.value); } catch { /* Optional preference only. */ }
  };
  select.addEventListener("change", apply);
  apply();
}

// Keep recent WAVs in tab memory, never in persistent browser storage.
export function createSpeechCache(limit = 10, maxBytes = 64 * 1024 ** 2) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("Invalid speech-cache limits");
  const entries = new Map();
  let currentUncached;
  const cachedBytes = () => [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
  const releaseUncached = () => {
    if (currentUncached) URL.revokeObjectURL(currentUncached.url);
    currentUncached = undefined;
  };
  const keyFor = (text, voice) => JSON.stringify([text, voice]);
  return {
    has(text, voice) { const key = keyFor(text, voice); return entries.has(key) || currentUncached?.key === key; },
    get(text, voice) {
      const key = keyFor(text, voice), entry = entries.get(key);
      if (currentUncached?.key === key) return currentUncached.url;
      if (entry) { releaseUncached(); entries.delete(key); entries.set(key, entry); }
      return entry?.url;
    },
    put(text, voice, wav) {
      const key = keyFor(text, voice), url = URL.createObjectURL(wav);
      releaseUncached();
      if (entries.has(key)) URL.revokeObjectURL(entries.get(key).url);
      entries.delete(key);
      // An oversized result must still be playable/saveable, but does not enter history.
      if (wav.size > maxBytes) { currentUncached = { key, url, bytes: wav.size }; return url; }
      entries.set(key, { url, bytes: wav.size });
      while (entries.size > limit || cachedBytes() > maxBytes) {
        const oldest = entries.keys().next().value;
        URL.revokeObjectURL(entries.get(oldest).url);
        entries.delete(oldest);
      }
      return url;
    },
    clear() { releaseUncached(); for (const entry of entries.values()) URL.revokeObjectURL(entry.url); entries.clear(); },
    stats() { return { count: entries.size, bytes: cachedBytes(), entryLimit: limit, byteLimit: maxBytes, currentUncachedBytes: currentUncached?.bytes ?? 0 }; },
  };
}

export function renderSpeechCache(cache) {
  const { count, bytes, entryLimit, byteLimit, currentUncachedBytes } = cache.stats();
  const extra = currentUncachedBytes ? ` Current WAV: ${(currentUncachedBytes / 1024 ** 2).toFixed(2)} MiB, outside the history budget; kept only until another clip is selected or created, or the cache is cleared.` : "";
  document.getElementById("audio-cache-info").textContent = `Recent audio: ${count} / ${entryLimit} text-and-voice combinations · ${(bytes / 1024 ** 2).toFixed(2)} / ${(byteLimit / 1024 ** 2).toFixed(0)} MiB of cached WAVs in this tab’s RAM.${extra} No disk storage; closing this tab clears it. Audio decoding can use additional RAM.`;
  setControlEnabled("clear-audio-cache", count || currentUncachedBytes);
}


// A newer play/stop supersedes earlier promises, even when the URL is unchanged.
export function createSpeechPlayer(audio, report) {
  let attempt = 0;
  return {
    stop() { attempt++; audio.pause(); },
    async play({ restart = false, automatic = false } = {}) {
      const current = ++attempt;
      if (restart) { audio.pause(); audio.currentTime = 0; }
      try {
        await audio.play();
        if (current === attempt && !automatic) report("Done — playing the prepared speech.");
      } catch (error) {
        if (current !== attempt || error?.name === "AbortError") return;
        if (error?.name === "NotAllowedError") {
          report(automatic ? "Done — audio ready. Press Speak again to hear it, or Save WAV. Automatic playback was blocked."
            : "Error: audio playback is blocked. Choose Save WAV to hear the saved file.");
        } else report(`Error: audio playback failed: ${error?.message ?? error}. Choose Save WAV to hear the saved file.`);
      }
    },
  };
}
