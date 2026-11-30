// Run after building. CHROME_PATH selects Chrome; CHROME_NO_SANDBOX=1 is for containers
// that cannot launch Chrome's sandbox. All application network requests are blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import { VOICES } from "../src/assets.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = path.join(ROOT, "dist", "offline-speech.html");
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ...(process.platform === "win32" ? [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
    .filter(Boolean).map((dir) => path.join(dir, "Google", "Chrome", "Application", "chrome.exe")) : []),
];

async function waitForEnd(page) {
  await page.waitForFunction(() => /^(Done|Error|Cancelled)/.test(document.getElementById("status").textContent),
    { timeout: 180_000, polling: 50 });
  return page.$eval("#status", (el) => el.textContent);
}
async function setInput(page, text, voice = "af_heart") {
  await page.evaluate((text, voice) => {
    document.getElementById("text").value = text;
    document.getElementById("voice").value = voice;
  }, text, voice);
}
async function inspectWav(page) {
  return page.evaluate(async () => {
    const link = document.getElementById("download");
    const bytes = new Uint8Array(await (await fetch(link.href)).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const ascii = (offset) => String.fromCharCode(...bytes.slice(offset, offset + 4));
    let sum = 0, peak = 0;
    for (let offset = 44; offset < bytes.length; offset += 2) {
      const value = view.getInt16(offset, true) / 32768;
      sum += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    document.getElementById("audio").pause();
    return {
      filename: link.download, sameAsPlayer: link.href === document.getElementById("audio").src,
      riff: ascii(0), wave: ascii(8), format: view.getUint16(20, true), channels: view.getUint16(22, true),
      sampleRate: view.getUint32(24, true), bits: view.getUint16(34, true),
      dataBytes: view.getUint32(40, true), totalBytes: bytes.length,
      rms: Math.sqrt(sum / ((bytes.length - 44) / 2)), peak,
      hash: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (v) => v.toString(16).padStart(2, "0")).join(""),
    };
  });
}

function assertWav(wav) {
  assert.equal(wav.filename, "offline-speech.wav");
  assert.equal(wav.sameAsPlayer, true);
  assert.equal(wav.riff, "RIFF");
  assert.equal(wav.wave, "WAVE");
  assert.equal(wav.format, 1);
  assert.equal(wav.channels, 1);
  assert.equal(wav.sampleRate, 24000);
  assert.equal(wav.bits, 16);
  assert.equal(wav.dataBytes, wav.totalBytes - 44);
  assert.ok(wav.dataBytes > 24000 * 2, "expected more than a second of audio");
  assert.ok(wav.rms > 0.001 && wav.peak > 0.01, "expected non-silent audio");
}

test("the standalone application works offline", { timeout: 600_000 }, async (t) => {
  assert.ok(fs.existsSync(PAGE), "dist/offline-speech.html is missing: run npm run build first");
  const chrome = CHROME_CANDIDATES.find((candidate) => candidate && fs.existsSync(candidate));
  assert.ok(chrome, "Chrome not found: set CHROME_PATH");
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "offline-speech-e2e-"));
  t.after(() => fs.rmSync(downloads, { recursive: true, force: true }));
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, protocolTimeout: 300_000,
    args: process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : [] });
  try {
    const page = await browser.newPage();
    const blocked = [], pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (/^(file|data|blob):/.test(request.url())) return request.continue();
      blocked.push(request.url());
      request.abort();
    });
    await page.evaluateOnNewDocument(() => {
      const originalFetch = window.fetch.bind(window);
      window.assetDataRequests = 0;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith("data:application/octet-stream;base64,")) {
          window.assetDataRequests++;
          throw new Error("Embedded assets must decode without data-URL fetches");
        }
        return originalFetch(input, init);
      };
    });
    await page.goto(pathToFileURL(PAGE).href, { waitUntil: "load", timeout: 120_000 });
    await page.waitForFunction(() => !document.getElementById("speak").disabled || /^Error/.test(document.getElementById("status").textContent),
      { timeout: 180_000, polling: 250 });
    assert.match(await page.$eval("#status", (el) => el.textContent), /^Ready/);

    await t.test("startup consumes the encoded assets without data-URL fetches", async () => {
      assert.equal(await page.evaluate(() => window.assetDataRequests), 0);
      assert.equal(await page.$$eval("script[data-asset]", (elements) => elements.length), 0);
    });

    await t.test("the fetch adapter serves model files but never library names", async () => {
      const statuses = await page.evaluate(async () => Promise.all([
        "/models/onnx-community/Kokoro-82M-v1.0-ONNX/config.json",
        "https://huggingface.co/any/revision/voices/af_heart.bin",
        "https://example.test/@huggingface/transformers",
        "https://example.test/kokoro-js",
      ].map(async (url) => (await fetch(url)).status)));
      assert.deepEqual(statuses, [200, 200, 404, 404]);
    });

    // Record the actual production generation calls without altering inference.
    await page.evaluate(async () => {
      const { KokoroTTS } = await import("kokoro-js");
      const original = KokoroTTS.prototype.generate;
      window.testCalls = [];
      KokoroTTS.prototype.generate = function (text, options) {
        const call = { text, voice: options.voice, speed: options.speed ?? 1 };
        window.testCalls.push(call);
        return original.call(this, text, options).then((out) => { call.samples = out.audio.length; return out; });
      };
    });

    // Test every voice, keeping Heart last so the replay test below starts with
    // a known cached clip even when the voice catalog exceeds the 10-entry LRU.
    const voiceTestOrder = [...VOICES.filter(({ id }) => id !== "af_heart"), ...VOICES.filter(({ id }) => id === "af_heart")];
    assert.equal(voiceTestOrder.length, VOICES.length);
    assert.equal(voiceTestOrder.at(-1)?.id, "af_heart");
    for (const { id } of voiceTestOrder) {
      await t.test(`${id} produces a non-silent WAV offline`, async () => {
        await setInput(page, "Hello from our offline speech test.", id);
        await page.click("#speak");
        assert.match(await waitForEnd(page), /^Done — [\d.]+s of audio at 24000 Hz/);
        assertWav(await inspectWav(page));
        await page.evaluate(voice => { window.testVoiceWavs ??= {}; window.testVoiceWavs[voice] = document.getElementById("download").href; }, id);
      });
    }

    await t.test("unchanged text and voice replay the saved WAV without inference", async () => {
      const before = await page.evaluate(() => ({ count: window.testCalls.length, url: document.getElementById("download").href }));
      await setInput(page, "Hello from our offline speech test.", "af_heart");
      const originalUrl = await page.evaluate(() => window.testVoiceWavs.af_heart);
      await page.$eval("#audio", el => { el.currentTime = 0.5; });
      await page.click("#speak");
      await page.waitForFunction(() => document.getElementById("status").textContent === "Done — playing the prepared speech.");
      const after = await page.evaluate(() => ({ count: window.testCalls.length, url: document.getElementById("download").href, time: document.getElementById("audio").currentTime }));
      assert.equal(after.count, before.count);
      assert.equal(after.url, originalUrl);
      assert.ok(after.time < 0.5, "replay starts at the beginning");
      await page.$eval("#audio", el => el.pause());
    });

    await t.test("two short utterances are joined with the expected silence", async () => {
      // Padding crosses the real 300-character boundary without generating a long speech.
      const text = `Hello${" ".repeat(287)}world. Hello again.`;
      await page.evaluate(() => { window.testCalls = []; });
      await setInput(page, text);
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      const calls = await page.evaluate(() => window.testCalls);
      assert.equal(calls.length, 2);
      assert.equal(calls.map((call) => call.text).join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
      const wav = await inspectWav(page);
      assertWav(wav);
      assert.equal(wav.dataBytes / 2, calls[0].samples + 3600 + calls[1].samples);
      assert.equal(await page.evaluate(async (start) => {
        const data = new DataView(await (await fetch(document.getElementById("download").href)).arrayBuffer());
        return Array.from({ length: 3600 }, (_, i) => data.getInt16(44 + (start + i) * 2, true)).every((sample) => sample === 0);
      }, calls[0].samples), true);
    });

    await t.test("clicking Download WAV saves exactly the generated audio", async () => {
      const cdp = await browser.target().createCDPSession();
      await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
      const wav = await inspectWav(page);
      await page.click("#download");
      const file = path.join(downloads, "offline-speech.wav");
      const deadline = Date.now() + 15_000;
      while ((!fs.existsSync(file) || fs.existsSync(`${file}.crdownload`)) && Date.now() < deadline) await delay(50);
      assert.ok(fs.existsSync(file), "download did not complete");
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.length, wav.totalBytes);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), wav.hash);
      await cdp.detach();
    });

    await t.test("real Kokoro obeys script commands offline and rejects unsupported tags", async () => {
      await page.evaluate(() => { window.testCalls = []; });
      await setInput(page, "[whisper] Hello.");
      await page.click("#speak");
      assert.match(await page.$eval("#status", el => el.textContent), /unsupported or invalid command/);
      assert.equal(await page.evaluate(() => window.testCalls.length), 0);
      await setInput(page, "[pause=100ms] Hello there. [speed=75%,volume=50%,voice=am_fenrir][pause=250ms] This is another voice. [pause=50ms]");
      await page.$eval("#text", el => el.dispatchEvent(new Event("input", {bubbles:true})));
      assert.match(await page.$eval("#script-diagnostics", el => el.textContent), /validated/);
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      const calls = await page.evaluate(() => window.testCalls);
      assert.deepEqual(calls.map(c=>[c.text,c.voice,c.speed]), [["Hello there.","af_heart",1],["This is another voice.","am_fenrir",0.75]]);
      const wav = await inspectWav(page);
      assertWav(wav);
      assert.equal(wav.dataBytes / 2, calls[0].samples + calls[1].samples + 9600);
      assert.equal(await page.evaluate(async ([a,b]) => {
        const data = new DataView(await (await fetch(document.getElementById("download").href)).arrayBuffer());
        const zero = (start, n) => Array.from({length:n},(_,i)=>data.getInt16(44+(start+i)*2,true)).every(x=>x===0);
        return zero(0,2400) && zero(2400+a,6000) && zero(8400+a+b,1200);
      }, calls.map(c=>c.samples)), true);
      assert.match(await page.$eval("#script-diagnostics", el => el.textContent), /Rendered successfully/);
    });

    await t.test("pitch changes real Kokoro audio without changing duration or model speed", async () => {
      await page.evaluate(() => { window.testCalls = []; });
      await setInput(page, "This is a test of pitch.");
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      const normal = await inspectWav(page);
      await setInput(page, "[pitch+5] This is a test of pitch.");
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      const shifted = await inspectWav(page);
      assertWav(shifted);
      const calls = await page.evaluate(() => window.testCalls);
      assert.deepEqual(calls.map(c=>[c.text,c.speed]), [["This is a test of pitch.",1],["This is a test of pitch.",1]]);
      assert.equal(shifted.dataBytes / 2, calls[1].samples);
      assert.notEqual(shifted.hash,normal.hash);
      assert.match(await page.$eval("#script-diagnostics", el => el.textContent), /duration-preserving pitch shift/);
    });

    await t.test("real Kokoro renders mixed expression and restores base parameters next sentence", async () => {
      await page.evaluate(() => { window.testCalls = []; });
      await setInput(page, "[angry=50%,excited=50%] What are you doing? I am calm now.");
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      const calls = await page.evaluate(() => window.testCalls);
      assert.equal(calls.length,2);
      assert.deepEqual(calls.map(c=>c.text),["What are you doing?","I am calm now."]);
      assert.ok(Math.abs(calls[0].speed-1.17)<1e-9);
      assert.equal(calls[1].speed,1);
      assertWav(await inspectWav(page));
      assert.match(await page.$eval("#script-diagnostics", el => el.textContent), /Experimental expression applied to 1 chunk/);
    });

    await t.test("test voice plays a prerecorded sample with no inference and preserves the editor and WAV", async () => {
      await page.evaluate(() => {
        window.testCalls=[];
        const original=HTMLMediaElement.prototype.play;
        window.previewPlays=[];
        HTMLMediaElement.prototype.play=function(){if(this.src.startsWith("data:audio/wav;base64,"))window.previewPlays.push(this.src);return original.call(this);};
      });
      const draft="[pitch+2] This is my unfinished script.";
      const prior=await page.$eval("#download",el=>el.href);
      await setInput(page,draft,"am_fenrir");
      await page.click("#test-voice");
      await page.waitForFunction(()=>window.previewPlays.length===1);
      assert.equal(await page.evaluate(()=>window.testCalls.length),0);
      assert.equal(await page.$eval("#text",el=>el.value),draft);
      assert.equal(await page.$eval("#download",el=>el.href),prior);
      await setInput(page,draft,"af_heart");
      await page.click("#test-voice");
      await page.waitForFunction(()=>window.previewPlays.length===2);
      assert.equal(await page.evaluate(()=>window.testCalls.length),0);
      assert.notEqual(...await page.evaluate(()=>window.previewPlays));
      await page.$eval("#speak",el=>{el.dispatchEvent(new Event("click"));});
      await page.waitForFunction(()=>/^(Done|Error)/.test(document.getElementById("status").textContent));
    });

    await t.test("command editor inserts a fade without replacing selected script text",async()=>{
      assert.ok(await page.$eval("#command-editor",el=>el.getBoundingClientRect().height>0 && !el.closest("details")));
      await setInput(page,"Hello there.","af_heart");
      await page.$eval("#text",el=>el.setSelectionRange(0,5));
      await page.select("#command-type","fade");
      await page.$eval("#command-value",el=>{el.value="40";el.dispatchEvent(new Event("input",{bubbles:true}));});
      await page.$eval("#command-duration",el=>{el.value="500";el.dispatchEvent(new Event("input",{bubbles:true}));});
      assert.equal(await page.$eval("#command-preview",el=>el.textContent),"[fade=40%/500ms]");
      await page.click("#insert-command");
      assert.equal(await page.$eval("#text",el=>el.value),"[fade=40%/500ms]Hello there.");
      assert.match(await page.$eval("#script-diagnostics",el=>el.textContent),/fade 100% → 40% over 500 ms/);
      await page.click("#speak");
      assert.match(await waitForEnd(page),/^Done/);
      assertWav(await inspectWav(page));
      assert.match(await page.$eval("#script-diagnostics",el=>el.textContent),/Volume fades applied: 1/);
    });

    // Use controlled inference responses for deterministic failure and race tests.
    // The page's event handlers, state management, chunking, and WAV encoder stay real.
    await page.evaluate(async () => {
      const { KokoroTTS } = await import("kokoro-js");
      window.testCalls = [];
      window.testMode = "normal";
      window.testDefer = false;
      KokoroTTS.prototype.generate = async (text, options) => {
        window.testCalls.push({ text, voice: options.voice });
        options.onPhonemes("test phonemes");
        if (window.testDefer) await new Promise((resolve) => { window.testRelease = resolve; });
        if (window.testMode === "error") throw new Error("test inference failure");
        return {
          audio: window.testMode === "empty" ? new Float32Array() : new Float32Array(2400).fill(window.testMode === "invalid" ? NaN : 0.25),
          sampling_rate: window.testMode === "rate-change" && window.testCalls.length > 1 ? 22050 : 24000,
        };
      };
    });

    await t.test("shortcuts cannot overlap jobs, truncate words, or change a job's voice", async () => {
      await page.evaluate(() => { window.testCalls = []; window.testDefer = true; });
      await setInput(page, "x".repeat(450));
      await page.click("#speak");
      const during = await page.evaluate(() => {
        document.getElementById("voice").value = "am_michael";
        for (let i = 0; i < 4; i++) document.getElementById("text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, cancelable: true }));
        return { calls: window.testCalls.length, disabled: document.getElementById("speak").disabled,
          voiceDisabled: document.getElementById("voice").disabled };
      });
      assert.deepEqual(during, { calls: 1, disabled: true, voiceDisabled: true });
      await page.evaluate(() => { window.testDefer = false; window.testRelease(); });
      assert.match(await waitForEnd(page), /^Done/);
      const calls = await page.evaluate(() => window.testCalls);
      assert.equal(calls.length, 2);
      assert.equal(calls.map((call) => call.text).join(""), "x".repeat(450));
      assert.deepEqual(calls.map((call) => call.voice), ["af_heart", "af_heart"]);
    });

    await t.test("cancellation waits for active inference and preserves the previous output", async () => {
      const previous = await page.$eval("#download", (el) => el.href);
      await page.evaluate(() => { window.testCalls = []; window.testDefer = true; });
      await setInput(page, "y".repeat(450));
      await page.click("#speak");
      await page.click("#cancel");
      assert.equal(await page.$eval("#speak", (el) => el.disabled), true);
      await page.evaluate(() => { window.testDefer = false; window.testRelease(); });
      assert.equal(await waitForEnd(page), "Cancelled.");
      assert.equal(await page.evaluate(() => window.testCalls.length), 1);
      assert.equal(await page.$eval("#download", (el) => el.href), previous);
      assert.equal(await page.$eval("#speak", (el) => el.disabled), false);
    });

    await t.test("inference and encoding errors restore controls and allow a successful retry", async () => {
      for (const mode of ["error", "empty", "invalid", "rate-change"]) {
        const previous = await page.$eval("#download", (el) => el.href);
        await page.evaluate((mode) => { window.testCalls = []; window.testMode = mode; }, mode);
        await setInput(page, mode === "rate-change" ? "z".repeat(450) : `Hello ${mode}`);
        await page.click("#speak");
        assert.match(await waitForEnd(page), /^Error/);
        assert.equal(await page.$eval("#speak", (el) => el.disabled), false);
        assert.equal(await page.$eval("#voice", (el) => el.disabled), false);
        assert.equal(await page.$eval("#cancel", (el) => el.disabled), true);
        assert.equal(await page.$eval("#download", (el) => el.href), previous);
      }
      const previous = await page.$eval("#download", (el) => el.href);
      await page.evaluate(() => { window.testMode = "normal"; });
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      assert.notEqual(await page.$eval("#download", (el) => el.href), previous);
      assert.equal(await page.evaluate(async (url) => { try { await fetch(url); return true; } catch { return false; } }, previous), true);
    });

    await t.test("Unicode is accepted, oversized and empty text are rejected, and controls have labels", async () => {
      await page.evaluate(() => { window.testCalls = []; });
      await setInput(page, "ééé");
      await page.click("#speak");
      assert.match(await waitForEnd(page), /^Done/);
      assert.equal(await page.evaluate(() => window.testCalls[0].text), "ééé");
      await page.evaluate(() => { window.testCalls = []; });
      for (const [text, status] of [["x".repeat(20001), /20,000/], [" \n...", /Type something/]]) {
        await setInput(page, text);
        await page.click("#speak");
        assert.match(await page.$eval("#status", (el) => el.textContent), status);
        assert.equal(await page.evaluate(() => window.testCalls.length), 0);
      }
      assert.ok(await page.$eval("#text", (el) => el.labels.length));
      assert.equal(await page.$eval("#status", (el) => el.getAttribute("role")), "status");
    });
    await t.test("clearing the audio cache releases WAVs without unloading the model", async () => {
      const url = await page.$eval("#download", el => el.href);
      await page.click("#clear-audio-cache");
      assert.match(await page.$eval("#audio-cache-info", el => el.textContent), /0 \/ 10/);
      assert.equal(await page.$eval("#download", el => el.getAttribute("aria-disabled")), "true");
      assert.equal(await page.$eval("#speak", el => el.disabled), false);
      assert.equal(await page.evaluate(async url => { try { await fetch(url); return true; } catch { return false; } }, url), false);
    });
    assert.deepEqual(blocked, [], "the page tried to reach the network");
    assert.deepEqual(pageErrors, [], "uncaught browser errors");
  } finally {
    await browser.close();
  }
});
