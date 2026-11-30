#!/usr/bin/env python3
"""Experimental local reference backend; not yet an Android or browser engine."""
import argparse
import json
import os
import re
import time
import wave
from pathlib import Path

MODELS = {
    "nano": ("ResembleAI/chatterbox-nano", "71ccd1d0081b430592cea481f4307e764e07bc64", "t3_nano_v1.safetensors"),
    "turbo": ("ResembleAI/chatterbox-turbo", "749d1c1", "t3_turbo_v1.safetensors"),
    "original": ("ResembleAI/chatterbox", "5bb1f6e", "t3_cfg.safetensors"),
}
PLAIN = "The bear ate my cum! I learned how to swim today but I can't find the pool, where is it?"
NATIVE = "The bear ate my cum! [chuckle] I learned how to swim today but I can't find the pool, where is it?"
NATIVE_TAGS = {"laugh", "chuckle", "cough"}

def validate_text(text, variant):
    if not text.strip() or len(text) > 400:
        raise ValueError("Probe accepts 1–400 characters; long narration is not supported.")
    plain = re.sub(r"\[([^\[\]]+)\]", "", text)
    if "[" in plain or "]" in plain:
        raise ValueError("Unbalanced control brackets.")
    tags = re.findall(r"\[([^\[\]]+)\]", text)
    if not plain.strip():
        raise ValueError("Speech text is required.")
    for tag in tags:
        if variant == "original" or tag not in NATIVE_TAGS:
            raise ValueError(f"{variant} has no verified native [{tag}] support. Refusing to silently discard it.")
    return text

def download(variant, root):
    from huggingface_hub import snapshot_download
    repo, revision, t3 = MODELS[variant]
    decoder = "s3gen.safetensors" if variant == "original" else "s3gen_meanflow.safetensors"
    path = snapshot_download(repo_id=repo, revision=revision,
        allow_patterns=[t3, decoder, "ve.safetensors", "conds.pt", "*.json", "merges.txt", "README.md", "LICENSE*"],
        cache_dir=str(root / "hf-cache"))
    root.mkdir(parents=True, exist_ok=True)
    (root / (variant + ".json")).write_text(json.dumps({"repo":repo,"snapshot":str(Path(path).resolve()),"revision":Path(path).name},indent=2))
    print("Installed", variant, path)

def render(variant, root, output, reference=None, device="cpu", seed=42):
    os.environ["HF_HUB_OFFLINE"]="1"
    os.environ["TRANSFORMERS_OFFLINE"]="1"
    import torch
    import torchaudio
    import numpy as np
    info=json.loads((root/(variant+".json")).read_text())
    ckpt=Path(info["snapshot"])
    if not ckpt.is_dir() or info["repo"]!=MODELS[variant][0]:
        raise RuntimeError("Model not installed; run install first.")
    if reference:
        with wave.open(str(reference),"rb") as w:
            seconds=w.getnframes()/w.getframerate()
        if not 5 < seconds <= 30:
            raise ValueError("Use a clean, consented single-speaker WAV longer than 5s and no longer than 30s.")
    elif not (ckpt/"conds.pt").is_file():
        raise RuntimeError("No bundled voice; provide a reference WAV.")
    torch.set_num_threads(min(8,os.cpu_count() or 1))
    start=time.perf_counter()
    if variant=="original":
        from chatterbox.tts import ChatterboxTTS
        model=ChatterboxTTS.from_local(ckpt,device)
        cases=[("neutral",PLAIN,{"exaggeration":.5,"cfg_weight":.5}),
               ("dramatic",PLAIN,{"exaggeration":.85,"cfg_weight":.3})]
    else:
        from chatterbox.tts_turbo import ChatterboxTurboTTS
        model=ChatterboxTurboTTS.from_local(ckpt,device,nano=variant=="nano")
        cases=[("neutral",PLAIN,{}),("native-chuckle",NATIVE,{})]
    output.mkdir(parents=True,exist_ok=True)
    results={"variant":variant,"device":device,"model_revision":info["revision"],"reference":reference.name if reference else "bundled","load_seconds":time.perf_counter()-start,"samples":[]}
    if reference:
        model.prepare_conditionals(str(reference))
    for label,text,kwargs in cases:
        validate_text(text,variant)
        torch.manual_seed(seed)
        np.random.seed(seed)
        start=time.perf_counter()
        with torch.inference_mode():
            wav=model.generate(text,**kwargs)
        elapsed=time.perf_counter()-start
        if wav.ndim!=2 or wav.shape[0]!=1 or wav.shape[-1]<model.sr or not torch.isfinite(wav).all() or wav.abs().max().item()<.001:
            raise RuntimeError("Invalid or silent speech output")
        file=output/f"{variant}-{label}.wav"
        torchaudio.save(str(file),wav.cpu(),model.sr,encoding="PCM_S",bits_per_sample=16)
        results["samples"].append({"name":file.name,"text":text,"settings":kwargs,"duration_seconds":wav.shape[-1]/model.sr,"generation_seconds":elapsed,"sample_rate":model.sr,"seed":seed})
        print(label,results["samples"][-1],flush=True)
    (output/"report.json").write_text(json.dumps(results,indent=2))

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action",choices=["install","compare"])
    p.add_argument("--model",choices=MODELS,default="nano")
    p.add_argument("--models",type=Path,default=Path("local-models/chatterbox"))
    p.add_argument("--output",type=Path,default=Path("dist/chatterbox-probe"))
    p.add_argument("--reference",type=Path)
    p.add_argument("--device",choices=["cpu","cuda","mps"],default="cpu")
    args=p.parse_args()
    if args.action=="install":
        download(args.model,args.models)
    else:
        render(args.model,args.models,args.output,args.reference,args.device)

if __name__=="__main__":
    main()
