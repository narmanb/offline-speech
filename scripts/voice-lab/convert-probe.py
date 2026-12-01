"""Convert offline performer clips to one synthetic target reference with OpenVoice V2."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time

try:
    import resource
except ImportError:
    resource = None


def peak_kib():
    if resource is None:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak // 1024 if sys.platform == "darwin" else peak


UPSTREAM = "74a1d147b17a8c3092dd5430504bd83ef6c7eb23"
ASSETS = {
    "checkpoint.pth": (131320490, "9652c27e92b6b2a91632590ac9962ef7ae2b712e5c5b7f4c34ec55ee2b37ab9e"),
    "config.json": (838, "9dfff60350b8c63f2c664efd92a61b2516efb22671466960f0e5dfebd881fa47"),
}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--upstream", required=True, type=Path)
    cli.add_argument("--assets", required=True, type=Path)
    cli.add_argument("--performer", required=True, type=Path)
    cli.add_argument("--reference", required=True, type=Path)
    cli.add_argument("--output", required=True, type=Path)
    args = cli.parse_args()
    upstream = args.upstream.resolve()
    if subprocess.check_output(["git", "-C", upstream, "rev-parse", "HEAD"], text=True).strip() != UPSTREAM:
        raise ValueError("Check out the pinned upstream commit")
    for name, (size, digest) in ASSETS.items():
        asset = args.assets / name
        with asset.open("rb") as source:
            if asset.stat().st_size != size or hashlib.file_digest(source, "sha256").hexdigest() != digest:
                raise ValueError(f"Invalid OpenVoice asset: {name}")

    sys.path.insert(0, str(upstream))
    import librosa
    import numpy as np
    import soundfile
    import torch
    from openvoice.models import SynthesizerTrn
    from openvoice.mel_processing import spectrogram_torch

    torch.set_num_threads(2)
    meta = json.loads((args.assets / "config.json").read_text())
    data = meta["data"]
    rate = data["sampling_rate"]
    start = time.perf_counter()
    model = SynthesizerTrn(len(meta.get("symbols", [])), data["filter_length"]//2+1,
                           n_speakers=data["n_speakers"], **meta["model"])
    checkpoint = torch.load(args.assets / "checkpoint.pth", weights_only=True, map_location="cpu")
    incompatible = model.load_state_dict(checkpoint["model"], strict=False)
    if incompatible.missing_keys:
        raise RuntimeError(f"Missing conversion tensors: {incompatible.missing_keys}")
    del checkpoint
    model.eval()

    def spectrogram(path):
        samples, _ = librosa.load(path, sr=rate, mono=True)
        return spectrogram_torch(torch.from_numpy(samples)[None], data["filter_length"], rate,
                                 data["hop_length"], data["win_length"], center=False)

    rows = []
    with torch.inference_mode():
        target = model.ref_enc(spectrogram(args.reference).transpose(1, 2)).unsqueeze(-1)
        source = model.ref_enc(spectrogram(args.performer / "neutral.wav").transpose(1, 2)).unsqueeze(-1)
        similarity = float(torch.nn.functional.cosine_similarity(source.flatten(), target.flatten(), dim=0))
        load = time.perf_counter()-start
        args.output.mkdir(parents=True, exist_ok=True)
        for path in sorted(args.performer.glob("*.wav")):
            torch.manual_seed(2026)
            start = time.perf_counter()
            spec = spectrogram(path)
            produced = model.voice_conversion(spec, torch.tensor([spec.shape[-1]]),
                                               sid_src=source, sid_tgt=target, tau=.3)[0][0,0].numpy()
            elapsed = time.perf_counter()-start
            output = args.output / path.name
            if not produced.size or not np.isfinite(produced).all() or np.max(np.abs(produced))<.001:
                raise ValueError(f"Invalid converted waveform: {path.name}")
            soundfile.write(output, produced, rate, subtype="PCM_16")
            produced_se = model.ref_enc(spectrogram(output).transpose(1, 2)).unsqueeze(-1)
            model_embedding_cosine = float(torch.nn.functional.cosine_similarity(produced_se.flatten(), target.flatten(), dim=0))
            duration = produced.size/rate
            row = dict(file=path.name, conversionSeconds=elapsed, duration=duration,
                       realTimeFactor=elapsed/duration, converterTargetCosine=model_embedding_cosine)
            rows.append(row)
            print(json.dumps(row),flush=True)
    with args.reference.open("rb") as stream:
        digest = hashlib.file_digest(stream,"sha256").hexdigest()
    metrics = dict(engine="OpenVoice V2", upstream=UPSTREAM, torch=torch.__version__, rate=rate, seed=2026,
                   processPeakKiB=peak_kib(), loadSeconds=load,
                   targetReference=args.reference.name, targetReferenceSha256=digest, sourceTargetCosine=similarity,
                   note="Cosine is a diagnostic from the same converter, not an independent speaker evaluation.",
                   samples=rows)
    (args.output / "metrics.json").write_text(json.dumps(metrics,indent=2)+"\n")


if __name__ == "__main__":
    main()
