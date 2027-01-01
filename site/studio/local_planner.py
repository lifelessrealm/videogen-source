"""Shared local inference for the Transformers storyboard and chat planners."""
from __future__ import annotations

import gc
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time


_LABEL = {"cuda": "CUDA", "mps": "Metal", "cpu": "CPU"}
_DEVICE_ERRORS = (RuntimeError, MemoryError, OSError, AttributeError, TypeError, ValueError, AssertionError)


def _required(pack, tokens):
    # All curated planners use two-byte weights. Reserve space for attention,
    # temporary tensors and a full KV cache at up to 36 layers and 8 KV heads.
    weights = sum(f.size for f in pack.files if f.path.endswith(".safetensors"))
    reserve = 1024**3 + tokens * (36 * 8 * 128 * 2 * 2)
    return weights + reserve


def _device(torch, pack, tokens):
    required = _required(pack, tokens)
    try:
        if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] >= required:
            return "cuda"
    except _DEVICE_ERRORS:
        pass
    try:
        if torch.backends.mps.is_available():
            free = torch.mps.recommended_max_memory() - torch.mps.driver_allocated_memory()
            if free >= required:
                return "mps"
    except _DEVICE_ERRORS:
        pass
    return "cpu"


def _attempt(torch, device, pack, directory, data, limit, sampling, cancelled, progress, *, legacy=False):
    """Keep model and device tensors inside one call so a retry can release them."""
    from transformers import AutoModelForCausalLM, StoppingCriteriaList

    label = _LABEL[device]
    progress(f"Loading {pack.name} on {label}…")
    # On CPU retain the on-disk precision. Expanding to fp32 may double RAM use.
    precision = {"torch_dtype": "auto"} if legacy else {"dtype": "auto"}
    model = AutoModelForCausalLM.from_pretrained(
        directory, local_files_only=True, trust_remote_code=False, use_safetensors=True, **precision)
    if cancelled():
        return None
    model.eval()
    if device != "cpu":
        dtype = torch.float16
        if device == "cuda" and torch.cuda.is_bf16_supported(including_emulation=False):
            dtype = torch.bfloat16
        if device == "mps" and torch.backends.mps.is_macos_or_newer(14, 0):
            dtype = torch.bfloat16
        model.to(device=device, dtype=dtype)
        # Keep the original CPU encoding intact for a fresh fallback attempt.
        data = {key: tensor.to(device) for key, tensor in data.items()}
    if cancelled():
        return None
    length = data["input_ids"].shape[1]

    def stop(input_ids, scores, **kwargs):
        generated = input_ids.shape[1] - length
        if generated % 16 == 0:
            progress(f"Generating locally · {label} · {generated} tokens")
        return cancelled()

    progress(f"Generating locally · {label}")
    with torch.inference_mode():
        output = model.generate(**data, max_new_tokens=limit, **sampling,
                                stopping_criteria=StoppingCriteriaList([stop]))
        if cancelled():
            return None
        generated = output[0][length:]
        return generated.cpu() if device != "cpu" else generated


def generate(pack, directory, data, limit, *, cancelled, sampling=None, progress=None, app=None):
    """Return generated CPU token IDs and the backend used. Never retry cancellation."""
    if cancelled():
        return None, None
    import torch

    progress = progress or (lambda message: None)
    sampling = sampling or {"do_sample": False}
    device = _device(torch, pack, data["input_ids"].shape[1] + limit)
    if app and getattr(app, "current", None):
        device = "cpu"
    elif (device == "cpu" and app and sys.platform == "win32"
          and getattr(getattr(torch, "version", None), "cuda", None) is None):
        try:
            python = _cuda_runtime(app.root, pack, directory)
            if python and not cancelled():
                tokens = _isolated(python, pack, directory, data, limit, sampling, cancelled, progress)
                if cancelled():
                    return None, None
                if tokens:
                    progress("Generated locally · CUDA")
                    return tokens, "CUDA"
                progress("CUDA unavailable · retrying on CPU…")
        except (*_DEVICE_ERRORS, subprocess.SubprocessError):
            if not cancelled():
                progress("CUDA unavailable · retrying on CPU…")
    if device != "cpu":
        try:
            return _attempt(torch, device, pack, directory, data, limit, sampling, cancelled, progress), _LABEL[device]
        except _DEVICE_ERRORS:
            # Available memory can change while a model loads. Let the traceback
            # and its device-resident tensors go before retrying from CPU inputs.
            pass
        finally:
            gc.collect()
            try:
                getattr(torch, device).empty_cache()
            except _DEVICE_ERRORS:
                pass
        if cancelled():
            return None, None
        progress(f"{_LABEL[device]} unavailable · retrying on CPU…")
    if cancelled():
        return None, None
    return _attempt(torch, "cpu", pack, directory, data, limit, sampling, cancelled, progress), _LABEL["cpu"]


def _cuda_runtime(root, pack, directory):
    """Only the app's pinned Tripo install is eligible, never a PATH interpreter."""
    from model_manager import _direct
    import tripo

    root = Path(root)
    if not root.is_absolute() or ".." in root.parts:
        return None
    env = root / "runtime" / "tripo-env"
    site = env / "Lib" / "site-packages"
    if not any(_direct(tripo.marker(env, key)).is_file() for key in ("triposg", "triposr")):
        return None
    for path in (Path(__file__), Path(os.environ.get("SystemRoot", "")) / "System32/nvcuda.dll",
                 env / "Scripts/python.exe", site / "torch/__init__.py", site / "torch/lib/torch_cuda.dll",
                 site / "transformers/__init__.py", site / "transformers-4.51.3.dist-info/METADATA"):
        if not path.is_absolute() or not _direct(path).is_file():
            return None
    # Invoke the app's base interpreter directly. A venv launcher can leave its
    # child alive on cancellation. -S skips all .pth hooks and user packages.
    cfg = _direct(env / "pyvenv.cfg").read_text(encoding="utf-8")
    home = Path(next((line.split("=", 1)[1].strip() for line in cfg.splitlines()
                      if line.startswith("home =")), ""))
    if home.parent != root / "Tools" / "python" or not re.fullmatch(r"cpython-3\.12\.\d+-windows-x86_64-none", home.name):
        return None
    for path in (home / "python.exe", home / "python312.dll", home / "Lib/os.py"):
        if not _direct(path).is_file():
            return None
    folder = Path(directory)
    if not folder.is_absolute() or ".." in folder.parts or (folder / "adapter_config.json").exists():
        return None
    for artifact in pack.files:
        file = _direct(folder / Path(artifact.path).name)
        if not file.is_file() or file.stat().st_size != artifact.size:
            return None
    return home / "python.exe"


def _environment(temp):
    env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS")
           if k in os.environ}
    env.update(PATH=str(Path(env["SYSTEMROOT"]) / "System32"), USERNAME="Studio", TEMP=temp, TMP=temp,
               HOME=temp, USERPROFILE=temp, LOCALAPPDATA=temp, APPDATA=temp, HF_HOME=temp, TORCH_HOME=temp,
               HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
               TOKENIZERS_PARALLELISM="false", CUDA_CACHE_DISABLE="1")
    return env


def _isolated(python, pack, directory, data, limit, sampling, cancelled, progress):
    ids = data["input_ids"][0].tolist()
    if not ids or len(ids) + limit > 24576:
        return None
    # Both callers produce a single unpadded prompt. No text, model paths or
    # inference options are placed in process arguments or temporary files.
    request = json.dumps(dict(directory=directory, ids=ids, limit=limit, sample=sampling["do_sample"],
                              required=_required(pack, len(ids) + limit))).encode("ascii")
    command = [str(python), "-I", "-S", "-B", "-u", str(Path(__file__).absolute())]
    progress(f"Checking CUDA for {pack.name}…")
    with tempfile.TemporaryDirectory() as temp, subprocess.Popen(
            command, cwd=temp, env=_environment(temp), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        start = time.monotonic()
        reported = 0
        try:
            while not cancelled():
                elapsed = int(time.monotonic() - start)
                if elapsed >= 300:
                    return None
                if elapsed >= reported + 5:
                    reported = elapsed
                    progress(f"{pack.name} · CUDA worker · {elapsed}s")
                try:
                    raw, _ = proc.communicate(request, timeout=.25)
                    break
                except subprocess.TimeoutExpired:
                    request = None
            else:
                return None
            if proc.returncode or not raw or len(raw) > 32768:
                return None
            result = json.loads(raw)
            if isinstance(result, list) and 0 < len(result) <= limit and all(
                    type(i) is int and 0 <= i < 200000 for i in result):
                return result
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
    return None


def _worker():
    """Short-lived Windows GPU worker. Import no ComfyUI or user paths."""
    if not (sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode):
        return 1
    request = json.loads(sys.stdin.buffer.read(300000))
    ids, limit = request["ids"], request["limit"]
    if (not 1 <= limit <= 2560 or not ids or len(ids) + limit > 24576 or
            not all(type(n) is int and 0 <= n < 200000 for n in ids)):
        return 1
    root = Path(sys.executable).parents[3]
    sys.path.append(str(root / "runtime/tripo-env/Lib/site-packages"))
    import torch
    if not torch.cuda.is_available() or torch.cuda.mem_get_info()[0] < request["required"]:
        return 1
    inputs = torch.tensor([ids], dtype=torch.long)
    data = {"input_ids": inputs, "attention_mask": torch.ones_like(inputs)}
    sampling = dict(do_sample=True, temperature=.6, top_p=.95, top_k=20) if request["sample"] else dict(do_sample=False)
    from types import SimpleNamespace
    out = _attempt(torch, "cuda", SimpleNamespace(name="Planner"), request["directory"], data, limit, sampling,
                   lambda: False, lambda message: None, legacy=True)
    sys.stdout.write(json.dumps(out.tolist()))
    return 0


if __name__ == "__main__":
    sys.exit(_worker())
