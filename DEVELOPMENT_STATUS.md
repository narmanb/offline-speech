# Voice Lab development status

Development branch `voice-lab-native-emotion` starts at `b57cf86` from `voice-lab`. Commit `9c4da75` reproduces the attached v0.5.9 HTML byte for byte. Its SHA-256 is `b9b65b15c268eb7ef50dbb60a4f42d862b249a73d1e8b50d162ee540ad96f9e1`. The original attachment remains available. Commit `56fbc39` extracts shared script and waveform code, adds a bounded reference cache and scopes worker events to the active job.

## Delivered

- Standalone v0.6.0 HTML and debug-signed ARM64 APK from the same UI, editor and waveform bundle.
- Original Chatterbox CPU adapter in Java with four native ONNX Runtime 1.23.2 sessions, greedy decoding with repetition penalty, bounded voice conditioning, cancellation and per-session timing. App-private verified model files and recordings persist independently of native sessions.
- Android streaming downloads/import/export with per-file SHA-256, restartable partial downloads, an app-local WebView origin and fixed message methods. Web and Android retain existing voice library/history schema versions. Scripts can be saved/imported as text, profiles and dictionaries as versioned JSON, and compatible WAVs can move between editions.
- The web WebGPU option uses WASM for speaker encoding and text embedding. GPU language/decode runs and the original Galaxy `destroy` symptom require hardware validation. Stale events, cancellation, reloading and recording retention have simulated coverage.
- Real experimental desktop emotion path using EmotiVoice and OpenVoice V2 with one built-in neutral target reference. Nine direct performer and nine converted takes share the same text, neutral target, and fixed seed. A 5.72-second mixed-script WAV was generated through the shared script compiler. The experimental desktop command accepts independently specified emotion names. Percent intensity, identity preservation and recognizability still need validation. The app editions expose Chatterbox reference-based style controls.
- GitHub Actions specification for mandatory browser regressions, APK and HTML builds and artifact checksums. An optional workflow-dispatch input runs the pinned live browser test.

## Evidence

The cloud machine had an AMD EPYC 9V45 x86-64 CPU, a two-CPU quota, an 8 GiB cgroup memory limit and no exposed GPU or KVM device. The native test used the same Java classes and ONNX model files as the APK with the Linux x86-64 ORT JNI artifact. Device timings are unknown.

| Check | Measured result |
| --- | --- |
| Existing repository unit suite | 49 passed |
| New shared parser, audio assembly and worker contract tests | 4 passed |
| Chromium browser integration | Simulated GPU loss, assignment of events to active jobs, warm generation, segment regeneration, IndexedDB retention, Android message bridge and streaming save calls |
| Native Java CPU with original weights | 10/10 non-silent WAVs after one 28.84 s load, 4.40–6.40 s per request, 1.0–1.88 s of audio per WAV, process peak 1.77 GiB |
| Native Java lifecycle | Real A → B → A reference switch, 6.52 s longer WAV, active ORT cancellation and reload from verified files. Pinned tokenizer parity fixtures and model staging verified separately. |
| Real Chromium WASM CPU | Ten non-silent WAVs in one session after network access was disabled. Initialization 83.24 s after manual verification. Generation 72.83–168.72 s and 1.34–1.78 s of audio per WAV. |
| Desktop emotion audition | 9/9 real performer WAVs, 9/9 converted WAVs with the same target, plus the 5.72 s script |
| Android artifact | ARM64 Gradle debug build. Verified signature, APK 16 KiB alignment and matching ARM64 ELF load segments. Installation and generation on a handset remain untested. |

Two threads are the starting default. Separate cold/warm pairs on this two-CPU quota, while browser inference and builds were active, took 10.15/8.42 s at one thread, 6.40/5.91 s at two threads in the initial ten-WAV run, 20.12/16.61 s at four threads, 30.48/35.07 s at six and 29.68/38.70 s at eight. This sweep was for smoke and oversubscription checks. The Galaxy may favor a different thread count. Browser and native produced playable PCM from the same input text and revision. Decoder graphs include random waveform operations, and browser and native runtimes use different ORT builds. The output lengths differed in some cases.

For the emotion test, the fixed English string was “The bear is waiting for me by the pool.” EmotiVoice used speaker ID 8051 and JETS model conditioning from style prompts. The target WAV is the included synthetic Turbo reference. The converter's raw source/target embedding cosine was 0.507 and converted-to-target values were 0.736–0.841. Those scores use the converter's own embedding space. Independent identity and emotion assessment is pending. WAVs and their metrics are supplied for listening. Peak resident memory for the separate performer and converter processes reached 1.85 GiB and 1.14 GiB respectively.

## Remaining validation

- Install the exact debug APK on the Galaxy S25 Plus and execute the device sequence in [the release guide](docs/voice-lab.md). Record the total load, native session, token and WAV metrics, and repeat at different thread counts. The loader can run while the UI is responsive. Android may stop the activity or process in the background.
- Reproduce the WebGPU reference switch and script regression with a physical GPU and the stock Chrome browser. Run ten warm requests, then reset inference and repeat using browser storage. The standalone WASM test passed ten requests after disabling the network. Browser cold reopen offline depends on HTTP runtime cache.
- The shipping ARM64 runtime includes ORT and its Java JNI library. Its archive contains no Qualcomm HTP backend library. The model has dynamic speech, token and KV dimensions, with 60 growing past inputs and 60 cache outputs per step. First acquire matching Snapdragon driver and deployable QNN provider packages on the target, then profile each graph for partition placement, per-step transfer cost and CPU fallback. The app currently selects the CPU provider. Android GPU and NPU have no measured result. [ORT QNN execution provider](https://onnxruntime.ai/docs/execution-providers/QNN-ExecutionProvider.html)
- Apply the same listening protocol to the desktop WAV pairs before committing to an emotion engine port. Separate voice conversion and expressiveness assessment. Reproduce the official IndexTTS 2.5 vector path or validate an export with equivalent emotion controls when a suitably provisioned runner is available. No claim of whisper, shout, nervous, sarcastic or monotone quality is made.
- Whole-library transfer across origins is manual. Profile/dictionary/script exports and individual WAVs cover ordinary transfer. The APK keeps the WebView origin stable and explicitly imports model files into its own model directory. The browser build retains the upstream runtime dependency on first load and on cache misses.

## Continue locally

Build with `npm ci`, `node scripts/build-chatterbox-browser.mjs` and `android/gradlew -p android assembleDebug` after installing JDK 17 and SDK 35. See `docs/voice-lab.md` for pinned model setup, tests, the synthetic emotion audition and desktop command. Native graph glue is under `android/app/src/main/java/lab/voice/`. Shared core/worker source is under `src/voice-lab/`. Real and simulated probes live in `scripts/voice-lab/`. Models and generated user audio are kept out of source control.
