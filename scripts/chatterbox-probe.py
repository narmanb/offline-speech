#!/usr/bin/env python3
"""Experimental local reference backend; not yet an Android or browser engine."""
import argparse
import base64
import contextlib
import io
import math
import sys
import json
import os
import re
import time
import wave
from pathlib import Path

MODELS = {
    "nano": ("ResembleAI/chatterbox-nano", "71ccd1d0081b430592cea481f4307e764e07bc64", "t3_nano_v1.safetensors"),
    "turbo": ("ResembleAI/chatterbox-turbo", "749d1c1a46eb10492095d68fbcf55691ccf137cd", "t3_turbo_v1.safetensors"),
    "original": ("ResembleAI/chatterbox", "5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18", "t3_cfg.safetensors"),
}
PLAIN = "The bear ate my cum! I learned how to swim today but I can't find the pool, where is it?"
NATIVE = "The bear ate my cum! [chuckle] I learned how to swim today but I can't find the pool, where is it?"
NATIVE_TAGS = {"laugh", "chuckle", "cough"}

def validate_text(text, variant):
    if not isinstance(text,str) or not text.strip() or len(text) > 400:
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

def capabilities(variant):
    return {
        "engine": "chatterbox-" + variant,
        "voices": ["reference" , "bundled"],
        "native_tags": sorted(NATIVE_TAGS) if variant != "original" else [],
        "exaggeration": variant == "original",
        "cfg_weight": variant == "original",
        "named_emotions": False,
        "speed": False,
        "phonemes": False,
        "max_text_chars": 400,
        "sample_rate": 24000,
        "transport": "local-stdio-v1",
    }

def validate_request(request, variant):
    if not isinstance(request,dict):
        raise ValueError("Request must be an object.")
    if set(request)-{"id","action","text","seed","settings"}:
        raise ValueError("Unknown request fields.")
    if request.get("action") != "synthesize":
        raise ValueError("Expected synthesize action.")
    text=validate_text(request.get("text"),variant)
    seed=request.get("seed",42)
    if type(seed) is not int or not 0 <= seed < 2**32:
        raise ValueError("Seed must be an unsigned 32-bit integer.")
    kwargs=request.get("settings",{})
    if not isinstance(kwargs,dict):
        raise ValueError("Settings must be an object.")
    allowed={"temperature":(.1,1.5)}
    if variant=="original":
        allowed.update(exaggeration=(0,1),cfg_weight=(0,1))
    for key,value in kwargs.items():
        if key not in allowed:
            raise ValueError(f"{variant} does not support setting {key}.")
        lo,hi=allowed[key]
        if type(value) not in (float,int) or not math.isfinite(value) or not lo <= value <= hi:
            raise ValueError(f"{key} must be between {lo} and {hi}.")
    return text,seed,kwargs

class LocalChatterbox:
    """One loaded local model, one speaker, repeated requests, no server socket."""
    def __init__(self,variant,root,reference=None,device="cpu"):
        os.environ["HF_HUB_OFFLINE"]="1"
        os.environ["TRANSFORMERS_OFFLINE"]="1"
        import torch
        import numpy as np
        self.torch,self.np=torch,np
        self.variant,self.device=variant,device
        info=json.loads((root/(variant+".json")).read_text())
        ckpt=Path(info["snapshot"])
        repo,revision,_=MODELS[variant]
        if not ckpt.is_dir() or info["repo"]!=repo or info["revision"]!=revision or ckpt.name!=revision:
            raise RuntimeError("Pinned model not installed; run install first.")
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
            self.model=ChatterboxTTS.from_local(ckpt,device)
        else:
            from chatterbox.tts_turbo import ChatterboxTurboTTS
            self.model=ChatterboxTurboTTS.from_local(ckpt,device,nano=variant=="nano")
        if reference:
            self.model.prepare_conditionals(str(reference))
        self.info={"variant":variant,"device":device,"model_revision":revision,"reference":reference.name if reference else "bundled","load_seconds":time.perf_counter()-start}
        self.features=capabilities(variant)
        self.features["voices"]=["reference" if reference else "bundled"]
        self.features["sample_rate"]=self.model.sr

    def synthesize(self,request):
        text,seed,kwargs=validate_request(request,self.variant)
        self.torch.manual_seed(seed)
        self.np.random.seed(seed)
        start=time.perf_counter()
        with self.torch.inference_mode():
            wav=self.model.generate(text,**kwargs)
        elapsed=time.perf_counter()-start
        if wav.ndim!=2 or wav.shape[0]!=1 or wav.shape[-1]<self.model.sr//10 or not self.torch.isfinite(wav).all() or wav.abs().max().item()<.001:
            raise RuntimeError("Invalid or silent speech output")
        samples=wav.detach().cpu().numpy().reshape(-1)
        pcm=self.np.clip(samples,-1,1)
        pcm=self.np.where(pcm<0,pcm*32768,pcm*32767).astype("<i2")
        buf=io.BytesIO()
        with wave.open(buf,"wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(self.model.sr)
            w.writeframes(pcm.tobytes())
        meta={"text":text,"settings":kwargs,"duration_seconds":len(samples)/self.model.sr,"generation_seconds":elapsed,"sample_rate":self.model.sr,"seed":seed}
        return buf.getvalue(),meta

def handle_request(engine,request):
    if not isinstance(request,dict):
        raise ValueError("Request must be an object.")
    rid=request.get("id")
    if request.get("action")=="capabilities":
        return {"id":rid,"ok":True,"capabilities":engine.features}
    data,meta=engine.synthesize(request)
    return {"id":rid,"ok":True,"wav_base64":base64.b64encode(data).decode("ascii"),"metadata":meta}

def serve(variant,root,reference=None,device="cpu"):
    # stdout is reserved for protocol responses; model logs belong on stderr.
    with contextlib.redirect_stdout(sys.stderr):
        engine=LocalChatterbox(variant,root,reference,device)
    print(json.dumps({"event":"ready","capabilities":engine.features,"metadata":engine.info}),flush=True)
    for line in sys.stdin:
        request=None
        try:
            if len(line)>8192:
                raise ValueError("Request exceeds 8192 characters.")
            request=json.loads(line)
            if isinstance(request,dict) and request.get("action")=="quit":
                print(json.dumps({"id":request.get("id"),"ok":True}),flush=True)
                break
            with contextlib.redirect_stdout(sys.stderr):
                reply=handle_request(engine,request)
        except Exception as exc:
            reply={"id":request.get("id") if isinstance(request,dict) else None,"ok":False,"error":str(exc)}
        print(json.dumps(reply,allow_nan=False),flush=True)

def render(variant,root,output,reference=None,device="cpu",seed=42):
    engine=LocalChatterbox(variant,root,reference,device)
    if variant=="original":
        # Only exaggeration varies, to isolate its effect on delivery.
        cases=[("neutral",PLAIN,{"exaggeration":.5,"cfg_weight":.5}),
               ("dramatic",PLAIN,{"exaggeration":.85,"cfg_weight":.5})]
    else:
        cases=[("neutral",PLAIN,{}),("native-chuckle",NATIVE,{})]
    output.mkdir(parents=True,exist_ok=True)
    results={**engine.info,"samples":[]}
    for label,text,kwargs in cases:
        response=handle_request(engine,{"id":label,"action":"synthesize","text":text,"seed":seed,"settings":kwargs})
        file=output/f"{variant}-{label}.wav"
        file.write_bytes(base64.b64decode(response["wav_base64"],validate=True))
        results["samples"].append({"name":file.name,**response["metadata"]})
        print(label,results["samples"][-1],flush=True)
    (output/"report.json").write_text(json.dumps(results,indent=2))

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action",choices=["install","compare","serve"])
    p.add_argument("--model",choices=MODELS,default="nano")
    p.add_argument("--models",type=Path,default=Path("local-models/chatterbox"))
    p.add_argument("--output",type=Path,default=Path("dist/chatterbox-probe"))
    p.add_argument("--reference",type=Path)
    p.add_argument("--device",choices=["cpu","cuda","mps"],default="cpu")
    args=p.parse_args()
    if args.action=="install":
        download(args.model,args.models)
    elif args.action=="compare":
        render(args.model,args.models,args.output,args.reference,args.device)
    else:
        serve(args.model,args.models,args.reference,args.device)

if __name__=="__main__":
    main()
