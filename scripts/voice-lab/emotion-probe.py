"""Offline EmotiVoice conditioning trial using a single built-in synthetic voice."""
import argparse
import hashlib
import json
import platform
from pathlib import Path
import re
import subprocess
import sys
import time
import wave

try:
    import resource
except ImportError:
    resource = None


def peak_kib():
    if resource is None:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak // 1024 if sys.platform == "darwin" else peak


UPSTREAM = "59f0f36de4db12825f4705dd4e0780d79dd6bb01"
ASSETS = {
    "g_00140000": (213240309, "2dcb15a9ed634be57bcd9054cf29f02a9f27557919427c4d6d36e561ebd9d94f"),
    "checkpoint_163431": (1159371361, "d51e39fb36c6ba784d8e3436e5b5057cf1867be24e0bdea42f5e7bf1a863e1b1"),
    "simbert/config.json": (520, "3f36da21f8125337672529c55384f0aedd07bedc8170a900564a9d0bf37946b5"),
    "simbert/vocab.txt": (64947, "5c3df66617c12834db122e678e6fe8ca267045f8007a34979310ce5eca2dc449"),
}
TEXT = "The bear is waiting for me by the pool."
STYLES = {
    "neutral": "中性，普通",
    "angry": "生气，愤怒",
    "scared": "恐惧，害怕",
    "happy": "开心，快乐",
    "sad": "悲伤，伤心",
    "excited": "兴奋，激动",
    "nervous-exploratory": "紧张，不安",
    "whisper-exploratory": "小声说话，耳语",
    "shout-exploratory": "大喊，大声说话",
}


def verify_assets(folder):
    for name, (size, digest) in ASSETS.items():
        path = folder / name
        with path.open("rb") as source:
            if path.stat().st_size != size or hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError(f"Invalid pinned asset: {name}")


def lines(path):
    return path.read_text(encoding="utf-8").splitlines()


def get_phonemes(text, lexicon_path):
    lexicon = {}
    for line in lines(lexicon_path):
        word, *pronunciation = line.split()
        lexicon.setdefault(word.lower(), pronunciation)
    phones = ["<sos/eos>"]
    for word in re.findall(r"[A-Za-z]+", text):
        if word.lower() not in lexicon:
            raise ValueError(f"English word {word!r} is missing from the performer lexicon. Add a pronunciation substitution.")
        phones.extend(f"[{phone}]" for phone in lexicon[word.lower()])
        phones.append("engsp1")
    return phones[:-1] + ["<sos/eos>"]


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--upstream", required=True, type=Path)
    cli.add_argument("--assets", required=True, type=Path)
    cli.add_argument("--output", required=True, type=Path)
    cli.add_argument("--speaker", default="8051")
    cli.add_argument("--threads", default=2, type=int)
    cli.add_argument("--plan", type=Path, help="Compiled desktop segment plan")
    args = cli.parse_args()
    upstream = args.upstream.resolve()
    if subprocess.check_output(["git", "-C", upstream, "rev-parse", "HEAD"], text=True).strip() != UPSTREAM:
        raise ValueError("Check out the pinned upstream commit")
    verify_assets(args.assets)
    sys.path.insert(0, str(upstream))
    import numpy as np
    import torch
    from transformers import BertConfig, BertModel, BertTokenizer
    from yacs.config import CfgNode
    from models.prompt_tts_modified.jets import JETSGenerator

    torch.set_num_threads(args.threads)
    torch.manual_seed(2026)
    labels = upstream / "data/youdao/text"
    tokens = lines(labels / "tokenlist")
    speakers = lines(labels / "speaker2")
    speaker = torch.tensor([speakers.index(args.speaker)])
    lexicon = upstream / "lexicon/librispeech-lexicon.txt"
    config = CfgNode.load_cfg((upstream / "config/joint/config.yaml").read_text())
    config.n_vocab = len(tokens)
    config.n_speaker = len(speakers)
    start = time.perf_counter()
    bert = BertModel(BertConfig.from_json_file(args.assets / "simbert/config.json"))
    tokenizer = BertTokenizer(vocab_file=str(args.assets / "simbert/vocab.txt"))
    ckpt = torch.load(args.assets / "checkpoint_163431", weights_only=True, map_location="cpu")
    weights = {name[len("module.bert."):]: value for name, value in ckpt["model"].items()
               if name.startswith("module.bert.") and not name.endswith(("position_ids", "token_type_ids"))}
    bert.load_state_dict(weights, strict=True)
    del ckpt, weights
    bert.eval()
    generator = JETSGenerator(config)
    ckpt = torch.load(args.assets / "g_00140000", weights_only=True, map_location="cpu")
    generator.load_state_dict(ckpt["generator"])
    del ckpt
    generator.eval()
    load = time.perf_counter() - start
    results = []
    args.output.mkdir(parents=True, exist_ok=True)

    items = [(name, prompt, TEXT) for name, prompt in STYLES.items()]
    if args.plan:
        plan = json.loads(args.plan.read_text())
        # Use one fixed neutral performer utterance to estimate the stage-two source identity.
        items = [("neutral", STYLES["neutral"], TEXT)]
        for index, segment in enumerate(plan):
            if segment["kind"] == "speech":
                style = segment["style"]
                if style == "active":
                    style = "neutral"
                if segment["explicitIntensity"] or style not in {"neutral", "angry", "scared", "happy", "sad", "excited"}:
                    raise ValueError(f"Unsupported offline performer style or intensity: {style}")
                items.append((f"{index:03d}", STYLES[style], segment["text"]))
    style_cache, text_cache = {}, {}
    with torch.inference_mode():
        for name, prompt, text in items:
            torch.manual_seed(2026)
            start = time.perf_counter()
            if text not in text_cache:
                seq = torch.tensor([[tokens.index(phone) for phone in get_phonemes(text, lexicon)]])
                text_cache[text] = (seq, bert(**tokenizer(text, return_tensors="pt")).pooler_output)
            seq, content = text_cache[text]
            if prompt not in style_cache:
                style_cache[prompt] = bert(**tokenizer(prompt, return_tensors="pt")).pooler_output
            style = style_cache[prompt]
            waveform = generator(inputs_ling=seq, inputs_style_embedding=style,
                                 input_lengths=torch.tensor([seq.shape[1]]),
                                 inputs_content_embedding=content, inputs_speaker=speaker,
                                 alpha=1.0)["wav_predictions"].squeeze().numpy()
            elapsed = time.perf_counter() - start
            if not waveform.size or not np.isfinite(waveform).all() or np.max(np.abs(waveform)) < .001:
                raise RuntimeError(f"Invalid waveform for {name}")
            path = args.output / f"{name}.wav"
            with wave.open(str(path), "wb") as out:
                out.setparams((1, 2, config.sr, 0, "NONE", "not compressed"))
                out.writeframes((np.clip(waveform, -1, 1) * 32767).astype("<i2").tobytes())
            seconds = waveform.size / config.sr
            row = dict(style=name, prompt=prompt, file=path.name, elapsed=elapsed, duration=seconds,
                       realTimeFactor=elapsed / seconds, styleEmbeddingSha256=hashlib.sha256(style.numpy().tobytes()).hexdigest())
            results.append(row)
            print(json.dumps(row, ensure_ascii=False), flush=True)
    metrics = dict(engine="EmotiVoice", upstream=UPSTREAM, torch=torch.__version__, seed=2026,
                   hardware=platform.machine(), processPeakKiB=peak_kib(),
                   threads=args.threads, text=TEXT, speaker=args.speaker, speakerMode="built-in synthetic voice",
                   loadSeconds=load, samples=results)
    (args.output / "metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
