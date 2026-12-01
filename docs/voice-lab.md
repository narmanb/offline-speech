# Voice Lab Android 0.6.2 and standalone HTML development release

The Android APK and standalone HTML use the same script editor, profile and dictionary formats, recording history, and waveform renderer. The Android app runs the four Original Chatterbox ONNX graphs using the ARM64 ONNX Runtime CPU provider. The standalone HTML keeps the browser WASM and mixed WebGPU/WASM choices. Every app uses the Original model with a quantized language-model graph and full-precision encoder, embeddings and decoder.

## Android installation and Galaxy S25 Plus test

Android 0.6.2 runs the model download in a foreground service. Switch apps or enter windowed mode during a download, then return and check that the installed or staged bytes have increased. To show download notifications, enable them under Android Settings → Apps → Voice Lab (Debug) → Notifications. **Stop** cancels the transfer and keeps staged bytes for the next attempt. If Android stops the entire app, reopen Voice Lab and choose **Download / load model** to resume.

The GitHub debug builds use temporary signing keys. Android requires the same signer for an in-place update of **Voice Lab (Debug)**. Export anything you need from 0.6.1 before replacing it. A repeatable in-place release requires a persistent signing key.

Android 0.6.1 fixes an ICU whitespace-regex error that stopped Chatterbox before its first language-model pass. The new dev APK appears as **Voice Lab (Debug)** and installs alongside the original 0.6.0 app. Leave 0.6.0 installed to keep its model files, profiles and recordings. To reuse the model, use **Export model files** in 0.6.0 and **Import verified model files** in 0.6.1. The model can also be downloaded from the new app.

1. Install the ARM64 debug APK on Android 13 or later with an updated Android System WebView. Debug signing is for development installations. Keep any previous Voice Lab file and export browser scripts, profiles, dictionaries and WAVs before moving editions.
2. In Voice Lab, choose **Native Android CPU**. Start with two threads. Select **Download / load model**, or use **Import verified model files** and select the 13 pinned CPU files. The model needs about 1.55 GB, plus room for a staged file during an explicit replacement. Installation status and the four session timings appear separately.
3. Enable airplane mode after the model has loaded. Generate ten short lines with **Reload inference engine before each subsequent generation** disabled. Record the first and later elapsed times, language-model pass counts and voice cache hits.
4. Import two authorized 5–30-second clips, trim and preview them, and switch A → B → A. Save styles in one profile and try the same script with alternate references. Try the script below, select a segment, regenerate it, and play the previous WAV from history.
5. Cancel a long request and reload the saved model with airplane mode still on. Verify that history survived and that prior WAVs still export. Repeat once after closing and opening the app. Use Android's document picker to export a model file, profile, script, dictionary and WAV. Import them into the other edition where supported.
6. For phone measurements, repeat the same line at 1, 2, 4, 6 and 8 threads after each explicit unload. Save the diagnostic log and note the device temperature and Android/WebView versions. Record peak app memory with `adb shell dumpsys meminfo lab.voice.debug` if available. Run the standalone browser WebGPU option independently and note which backend was selected.

```text
The bear [pitch+2] ate my food! I learned how to swim today [pitch-6] but I can't find the pool, [speed=80%][pause=500ms] where is it?
```

Model packages are origin-private in Chrome and app-private on Android. Use **Export model files** and the receiving edition's verified importer to move files. Browser file export uses the streaming save picker when available. The APK does not bundle or fetch speech remotely. Android model downloads go to the pinned Hugging Face revision and can resume from staged bytes.

## Standalone HTML

Open the HTML on a compatible desktop or mobile Chromium browser. A locally served origin can offer more reliable browser storage than `file://`. Load browser runtime and model while connected, then generate with networking disabled. Reopening the page offline depends on whether the browser has retained the pinned Transformers.js module and WASM runtime in its HTTP cache. Keep the file at the same origin to retain its browser voice and recording databases. Voice Lab does not move browser caches or databases across origins automatically.

The browser WebGPU option keeps the language model and decoder on WebGPU and prepares voice conditioning and input embeddings on WASM. This avoids the WebGPU encoder allocation path associated with the reported `destroy` failure. Hardware confirmation on the S25 Plus is pending. WASM is the compatibility backend. Pressing Stop unloads the engine and preserves completed recordings and installed models.

Chatterbox voice tags select saved references. In this mode `[angry=85%]` selects an angry recording from the active profile and supplies 0.85 to Chatterbox's exaggeration input. Pitch, speed and volume apply to waveform audio. Commands persist until changed or `[reset]`. A pause has the authored duration. Pronunciation replacements apply to speech while the raw script remains available for editing and export. Voice profiles and dictionaries have their original JSON formats and existing IndexedDB stores keep their names and versions. Export each profile separately and export recordings individually.

## Experimental offline desktop emotion renderer

This path uses model conditioning before generation. EmotiVoice takes the requested style prompt and a constant built-in performer ID. OpenVoice V2 then converts each result using a single neutral target clip. The command-line tool uses the same script compiler and waveform renderer as the app. It supports English `[neutral]`, `[angry]`, `[scared]`, `[happy]`, `[sad]` and `[excited]` tags, with no calibrated intensity setting. The separate audition set includes exploratory nervous, shout and whisper prompts. The app's browser and APK do not expose this desktop pipeline.

Install Python 3.12, Node.js 24, and the pinned source and weights. Read each upstream license before redistributing its assets.

```sh
git clone https://github.com/netease-youdao/EmotiVoice.git models/EmotiVoice
git -C models/EmotiVoice checkout 59f0f36de4db12825f4705dd4e0780d79dd6bb01
git clone https://github.com/myshell-ai/OpenVoice.git models/OpenVoice
git -C models/OpenVoice checkout 74a1d147b17a8c3092dd5430504bd83ef6c7eb23
python3 -m venv .venv
.venv/bin/python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.7.1
.venv/bin/python -m pip install -r scripts/voice-lab/requirements-emotion.txt
node scripts/voice-lab/model-assets.mjs emotional models/emotional
```

On Windows, use `.venv\Scripts\python.exe`. Linux CPU was used for the local proof. Run the following with a UTF-8 script file and an authorized target WAV.

```sh
node scripts/voice-lab/emotion-render.mjs \
  --script mixed-emotion.txt \
  --reference assets/voice-lab/reference-audio/turbo/turbo-neutral.wav \
  --output mixed-emotion.wav \
  --performer models/EmotiVoice --converter models/OpenVoice \
  --assets models/emotional --python .venv/bin/python
```

The audition can be repeated with `emotion-probe.py --upstream models/EmotiVoice --assets models/emotional --output performer-wav` and then `convert-probe.py --upstream models/OpenVoice --assets models/emotional/openvoice --performer performer-wav --reference assets/voice-lab/reference-audio/turbo/turbo-neutral.wav --output converted-wav`, through the same Python environment. The scripts verify SHA-256 and pinned source commits before loading. Probe outputs include synthetic WAVs, seed, style inputs, reference digest and process timing. The converter's embedding cosine is a diagnostic from the converter itself. Blinded listening for emotion, identity and pronunciation remains open.

## Engine comparison

| Engine | Independent emotion, identity and pronunciation | Local size and measurements | Platform and terms |
| --- | --- | --- | --- |
| Original Chatterbox ONNX | Cloning from one reference. Named styles use separate references. Exaggeration is global to each segment. English text replacements are available. | 1.55 GB CPU files. Desktop Java CPU ran ten warm-session requests. Browser WASM produced actual WAVs. | Android ARM64 CPU app and browser WASM/mixed WebGPU. Resemble AI code and the pinned ONNX model card identify MIT. Transformers.js Apache-2.0. ORT MIT. |
| EmotiVoice + OpenVoice V2 | Separate performer style and target identity inputs. Real converted WAVs from one neutral target. Emotion and identity quality await a listening panel. No calibrated intensity. Shared dictionary and inline text substitutions feed the English lexicon. | About 1.50 GB. Separate processes peaked at 1.85 GiB and 1.14 GiB RSS in the audition. | Verified on Linux CPU. Browser and Android ports untested. EmotiVoice code Apache-2.0 with upstream notices. The checkpoint mirror refers to that code license. Review checkpoint and upstream user-agreement terms before redistribution. OpenVoice V2 code and published weights MIT. |
| IndexTTS 2.5 | Official release documents an eight-value emotion vector separate from a single voice reference, optional text-to-emotion, timing input and CMU English pronunciation syntax. | About 5.5 GB in the official snapshot plus auxiliary models. Third-party fp16 MNN files total about 3.8 GB. Separate ONNX prefill and step graphs exceed this environment's disk budget. No local quality or memory numbers. | Official runtime expects NVIDIA GPU. Community MNN CPU export is a port candidate. Its documented basic Python interface demonstrates cloning, with emotion-vector parity still to prove. No tested HTML port. Bilibili Model Use License. |
| IndexTTS2 | Official model documents single-reference identity with separate emotion audio, vector and text inputs. | GPT, speech-to-mel and Qwen weights exceed 5.8 GB before auxiliary assets. Unmeasured here. | Desktop candidate. No verified Android/browser build. Review weight-license text in official release and the code repository separately. |
| Chatterbox Voice Conversion | Transfers an input performance into a reference voice. Requires an expressive performer input. Emotion retention and speaker similarity await testing with this converter. | The official Chatterbox S3Gen checkpoint is about 1.06 GB. Model checked for availability. Inference here used OpenVoice V2 instead. | Resemble AI code and published weights MIT. Export and mobile execution unverified. |
| Chatterbox Multilingual V3 | Official V3 files exist. Multilingual cloning is documented. Independent named emotion and improvements in identity, pronunciation or hallucinations remain unverified locally. | V3 multilingual model plus S3Gen exceed 3.2 GB before auxiliary assets. | Desktop candidate, mobile/browser untested. Resemble AI repository model card identifies MIT. |

Sources for the pinned candidates and license follow.

- [Original Chatterbox ONNX model and license](https://huggingface.co/onnx-community/chatterbox-ONNX/tree/3cab09af388d3f02bba43443fce88c1f4525ac43) · [Chatterbox source and voice conversion](https://github.com/resemble-ai/chatterbox) · [Chatterbox official V3 files](https://huggingface.co/ResembleAI/chatterbox/tree/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18)
- [IndexTTS 2.5 official model and license](https://huggingface.co/IndexTeam/IndexTTS-2.5/tree/c39ce5ba981572cb187443877ff559dfb246ce63) · [IndexTTS2 model](https://huggingface.co/IndexTeam/IndexTTS-2) · [MNN export](https://huggingface.co/yunfengwang/IndexTTS-2.5-mnn/tree/23050b0a363accac3e4cba138f15fa6147723a4e)
- [EmotiVoice code and license](https://github.com/netease-youdao/EmotiVoice/tree/59f0f36de4db12825f4705dd4e0780d79dd6bb01) · [Published checkpoint metadata](https://modelscope.cn/models/syq163/outputs) · [Matching EmotiVoice checkpoint mirror](https://huggingface.co/FPVG/EmotiVoice-pretrained-models/tree/25c5d915525d8f661ad10a13c2b8e958b45a3d8a) · [SimBERT configuration and vocabulary](https://huggingface.co/WangZeJun/simbert-base-chinese/tree/8096d1f9a7f7c2d9dbd7974511c4bc4a1755932b) · [OpenVoice V2 weights and license](https://huggingface.co/myshell-ai/OpenVoiceV2/tree/f36e7edfe1684461a8343844af60babc2efbb727)

## Build and check

```sh
npm ci
node --test test/voice-lab-core.test.mjs
node scripts/build-chatterbox-browser.mjs
CHROME_PATH=/path/to/chromium node scripts/voice-lab/browser-regression.mjs
sdkmanager 'platforms;android-35' 'build-tools;35.0.0'
android/gradlew -p android assembleDebug
```

Use JDK 17 and Android SDK 35. The Gradle wrapper pins the distribution and SHA-256. The HTML is `dist/VoiceLab-Chatterbox-browser-test.html`. The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk`. The workflow builds both formats, runs browser regressions, verifies APK signing/alignment and publishes checksums. Its manual trigger can also download the pinned model and produce ten actual Chromium WAVs.

The local live browser command uses `VOICE_LAB_MODEL_DIR` pointing to already installed CPU files and `CHROME_PATH` pointing to Chromium. Run `node scripts/voice-lab/model-assets.mjs chatterbox models/chatterbox` to create that directory if needed, then `node scripts/voice-lab/browser-live.mjs`. The live check serves the standalone document on loopback, manually imports model files and disables the browser's network after load.
