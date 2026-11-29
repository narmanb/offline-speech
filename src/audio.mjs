// Shared speech preparation, progress, and WAV helpers, also inlined by the build.
export const MAX_TEXT_CHARS = 20_000;

// Voice Lab script v0.2: strict controls at word boundaries.
const SCRIPT_VOICES = new Set(("af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis").split(" "));
const SCRIPT_DEFAULTS = Object.freeze({ speed: 1, volume: 1, voice: null, pitch: 0 });
export function parseSpeechScript(text) {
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
      let m = /^(speed|volume)(=|\+|-)(\d+(?:\.\d+)?)%$/.exec(cmd);
      if (m) return { kind: m[1], operator: m[2], value: Number(m[3]) / 100 };
      m = /^pitch(?:(=)([+-]?\d+(?:\.\d+)?)|([+-])(\d+(?:\.\d+)?))$/.exec(cmd);
      if (m) return { kind: "pitch", operator: m[1] ?? m[3], value: Number(m[2] ?? m[4]) };
      m = /^pause=(\d+(?:\.\d+)?)(ms|s)$/.exec(cmd);
      if (m) return { kind: "pause", value: Number(m[1]) * (m[2] === "s" ? 1000 : 1) };
      m = /^voice=([a-z_]+)$/.exec(cmd);
      if (m) {
        if (!SCRIPT_VOICES.has(m[1])) fail(match.index, "unknown English voice ID " + m[1]);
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
  const flush = () => {
    if (!/[\p{L}\p{N}]/u.test(pending)) {
      if (pending.trim()) throw Error("Script: isolated punctuation at a command boundary; put it beside a spoken word.");
      pending = ""; return;
    }
    spans.push({text: pending, ...state, pauseBeforeMs: pauseMs});
    pending = ""; pauseMs = 0; pendingState = false;
  };
  for (const token of tokens) {
    if (token.text !== undefined) { pending += token.text; continue; }
    const left = clean.slice(0, token.position), right = clean.slice(token.position);
    if (/[\p{L}\p{N}\p{M}'’_-]$/u.test(left) && /^[\p{L}\p{N}\p{M}'’_-]/u.test(right)) {
      fail(token.at, "mid-word commands are not supported yet; pronunciation would be damaged");
    }
    flush();
    for (const op of token.ops) {
      if (op.kind === "pause") {
        if (!(op.value >= 0 && op.value <= 10000)) fail(token.at, "pause must be 0–10 seconds");
        totalPause += op.value;
        if (totalPause > 120000) fail(token.at, "total inserted silence must not exceed 120 seconds");
        pauseMs += op.value;
      } else if (op.kind === "reset") { state = {...SCRIPT_DEFAULTS}; pendingState = true; }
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
    commands.push({tag: token.tag, at: token.at, ...state, pauseMs});
  }
  flush();
  if (pendingState) fail(text.length - 1, "a final setting change has no speech to affect");
  return { spans, commands, trailingPauseMs: pauseMs };
}
export function describeSpeechScript(script) {
  if (!script) return "Plain text • no scripting commands.";
  const lines = script.spans.map((span, i) => (i + 1) + ". " + (span.pauseBeforeMs ? "Insert " + span.pauseBeforeMs + " ms silence, then " : "") +
    (span.voice ?? "selected voice") + " · speed " + Math.round(span.speed * 100) + "% · volume " + Math.round(span.volume * 100) + "% · pitch " + (span.pitch > 0 ? "+" : "") + span.pitch.toFixed(2).replace(/\.?0+$/, "") + " st — " + span.text.trim().slice(0, 100));
  if (script.trailingPauseMs) lines.push("End: insert " + script.trailingPauseMs + " ms silence.");
  return script.commands.length + " command group(s) validated. Settings persist; last setting wins. Preview only, not proof of rendering.\n" + lines.join("\n");
}


export function speechInputError(text) {
  if (text.length > MAX_TEXT_CHARS) return "Please use at most 20,000 characters at a time.";
  if (!/[\p{L}\p{N}]/u.test(text)) return "Type something to speak.";
  try { parseSpeechScript(text); } catch (error) { return error.message; }
  return "";
}

export function setupSpeechForm() {
  const text = document.getElementById("text");
  text.maxLength = MAX_TEXT_CHARS;
  const label = document.querySelector('label[for="text"]');
  if (label) label.textContent = `Text to speak (up to ${MAX_TEXT_CHARS.toLocaleString("en-US")} characters)`;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Voice Lab · speech scripting v0.2";
  const help = document.createElement("p");
  help.textContent = "Try: Hello. [speed=75%,volume=60%] Slow and quiet. [pause=500ms][voice=am_fenrir] Another voice. [reset] Back to normal. Speed 50–200%; volume 0–100%; relative +/− percentage points; pause 0–10s; voice IDs such as af_heart. Pitch: [pitch+3], [pitch-2], [pitch=0] in semitones, range ±12; pitch processing preserves duration but is experimental. Emotions and mid-word edits are not supported yet.";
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
  text.closest(".field").after(details);
  const validate = () => {
    try { const script = parseSpeechScript(text.value); preview.textContent = describeSpeechScript(script); if (script) details.open = true; }
    catch (error) { preview.textContent = error.message; details.open = true; }
  };
  text.addEventListener("input", validate);
  validate();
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
export function planSpeech(text) {
  const script = parseSpeechScript(text);
  if (script) {
    const sentences = [], chunks = [];
    for (const span of script.spans) {
      const part = planPlainSpeech(span.text);
      const base = sentences.length;
      sentences.push(...part.sentences);
      for (const [i, chunk] of part.chunks.entries()) chunks.push({...chunk, sentence: chunk.sentence + base, speed: span.speed, volume: span.volume, voice: span.voice, pitch: span.pitch, silenceBeforeMs: i === 0 ? span.pauseBeforeMs : 150});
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

export async function generateSpeechPieces(tts, plan, voice, report, isCancelled = () => false) {
  const { sentences, chunks, totalWords } = plan;
  if (!chunks.length) throw new Error("Type something to speak");
  const pieces = [], sentenceWords = sentences.map(() => 0);
  let sampleRate, completedWords = 0, phonemized = 0;
  const emit = (stage, extra = {}) => report({ stage, totalWords, completedWords, phonemized, totalChunks: chunks.length, totalSentences: sentences.length, ...extra });
  emit("split", { sentences });
  try {
    for (let index = 0; index < chunks.length; index++) {
      if (isCancelled()) { emit("cancelled"); return null; }
      const chunk = chunks[index];
      const position = { current: index + 1, sentence: chunk.sentence };
      emit("phonemes", position);
      let notified = false;
      const output = await tts.generate(chunk.text, { voice: chunk.voice ?? voice, ...(plan.script ? {speed: chunk.speed} : {}), onPhonemes(phonemes) {
        if (notified || typeof phonemes !== "string") throw new Error("Invalid Kokoro phoneme-progress callback");
        notified = true;
        phonemized++;
        emit("generating", { ...position, phonemes });
      } });
      if (!notified) throw new Error("Kokoro did not report phoneme progress; rebuild with a supported phoneme-progress adapter");
      if (!output.audio?.length) throw new Error("The model returned empty audio");
      if (sampleRate !== undefined && sampleRate !== output.sampling_rate) throw new Error("The model changed sample rate between chunks");
      sampleRate = output.sampling_rate;
      if (plan.script && chunk.silenceBeforeMs) pieces.push(new Float32Array(Math.round(sampleRate * chunk.silenceBeforeMs / 1000)));
      const shifted = chunk.pitch ? shiftSpeechPitch(output.audio, sampleRate, chunk.pitch) : output.audio;
      const rendered = plan.script && chunk.volume !== 1 ? Float32Array.from(shifted, sample => sample * chunk.volume) : shifted;
      pieces.push(rendered);
      completedWords += chunk.words;
      sentenceWords[chunk.sentence] += chunk.words;
      emit("completed", { ...position, sentenceWords: sentenceWords[chunk.sentence] });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (isCancelled()) { emit("cancelled"); return null; }
    if (plan.script?.trailingPauseMs) pieces.push(new Float32Array(Math.round(sampleRate * plan.script.trailingPauseMs / 1000)));
    if (plan.script) emit("script-applied", { scriptPlan: describeSpeechScript(plan.script), scriptSummary: "Rendered successfully: " + plan.script.commands.length + " validated command group(s); speed and voice passed to Kokoro, duration-preserving pitch shift (when requested), volume gain and requested silence applied to PCM. Settings that were overridden before speech use the last value. Kokoro may add its own natural pauses." });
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
    $("phoneme-text").textContent = "Waiting for phonemes…";
  }
  if (Number.isFinite(totalWords)) {
    $("speech-progress").max = Math.max(1, totalWords);
    $("speech-progress").value = completedWords;
    $("generation-state").textContent = `Speech generation · ${completedWords} / ${totalWords} words complete`;
    $("phoneme-state").textContent = `Phoneme generation · ${phonemized} / ${totalChunks} chunk${totalChunks === 1 ? "" : "s"} prepared`;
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
