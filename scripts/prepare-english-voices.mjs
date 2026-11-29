// Expand the upstream six-voice configuration to all 28 English Kokoro v1.0 voices.
// Obtain SHA-256 values from the pinned Hugging Face Git LFS metadata; never trust unverified file bytes.
import fs from "node:fs/promises";
import { MODEL_REVISION, MODEL_INTEGRITY } from "../src/model-integrity.mjs";
import { MODEL_ID } from "../src/assets.mjs";
const groups = {
  af: "alloy aoede bella heart jessica kore nicole nova river sarah sky",
  am: "adam echo eric fenrir liam michael onyx puck santa",
  bf: "alice emma isabella lily",
  bm: "daniel fable george lewis",
};
const voices = Object.entries(groups).flatMap(([prefix, names]) => names.split(" ").map(name => ({
  id: prefix + "_" + name,
  label: name[0].toUpperCase() + name.slice(1) + " (" + (prefix[0] === "a" ? "US" : "UK") + ", " + (prefix[1] === "f" ? "female" : "male") + ")"
})));
if (voices.length !== 28 || new Set(voices.map(v => v.id)).size !== 28) throw Error("Unexpected voice count");
const url = "https://huggingface.co/api/models/" + MODEL_ID + "/tree/" + MODEL_REVISION + "/voices";
const res = await fetch(url, {signal: AbortSignal.timeout(60000)});
if (!res.ok) throw Error("Hugging Face pinned voice metadata HTTP " + res.status);
const entries = await res.json();
const integrity = {...MODEL_INTEGRITY};
for (const {id} of voices) {
  const file = "voices/" + id + ".bin";
  const entry = entries.find(e => e.path === file);
  const sha256 = entry?.lfs?.oid ?? entry?.lfs?.sha256;
  const size = entry?.lfs?.size;
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? "") || size !== 522240) throw Error("Missing or unexpected LFS metadata: " + file);
  if (integrity[file] && (integrity[file].size !== size || integrity[file].sha256 !== sha256)) throw Error("Existing integrity pin changed: " + file);
  integrity[file] = {size, sha256};
}
const assetsUrl = new URL("../src/assets.mjs", import.meta.url);
const original = await fs.readFile(assetsUrl, "utf8");
const pattern = /export const VOICES = \[[\s\S]*?\];/;
if (!pattern.test(original)) throw Error("Voice manifest format changed");
await fs.writeFile(assetsUrl, original.replace(pattern, "export const VOICES = " + JSON.stringify(voices, null, 2) + ";"));
await fs.writeFile(new URL("../src/model-integrity.mjs", import.meta.url),
  "// Verified against Git LFS metadata at the immutable Hugging Face revision.\nexport const MODEL_REVISION = " + JSON.stringify(MODEL_REVISION) + ";\nexport const MODEL_INTEGRITY = " + JSON.stringify(integrity, null, 2) + ";\n");
for (const file of ["../scripts/licenses.mjs", "../scripts/source.mjs"]) {
  const p = new URL(file, import.meta.url);
  await fs.writeFile(p, (await fs.readFile(p, "utf8")).replaceAll("six voices", "28 English voices"));
}
console.log("Prepared " + voices.length + " English voices with pinned integrity metadata.");
