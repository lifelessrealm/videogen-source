"""Private, offline Tripo worker. Only pinned source files may enter its import path."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

SCRIPT = Path(__file__).resolve()
LOCK = SCRIPT.with_name("tripo-deps.txt")
MANIFEST = SCRIPT.with_name("tripo-models.json")
SPECS = json.loads(MANIFEST.read_text(encoding="utf-8"))
TORCH_DIGESTS = {
    "cpu": "1abeaa46fa7532ed35ed79146f4de5d7a9d4b30462c98052ea4ddfe781ea3eca",
    "cu128": "7c78215c3af4f62e63f2b2e360f1722fc719b0853c7ac22666483d9810613a4c",
}
_RELEASE = hashlib.sha256(LOCK.read_bytes() + MANIFEST.read_bytes() +
                          json.dumps(TORCH_DIGESTS, sort_keys=True).encode("ascii")).hexdigest()[:12]


def marker(env, key):
    return env / f"{key}-{_RELEASE}.ready"


def source_dir(runtime, key):
    return runtime / "tripo-source" / (key + "-" + SPECS[key]["revision"][:12])


def matches(path, digest):
    if not path.is_file() or path.is_symlink():
        return False
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == digest


def source_ready(runtime, key):
    folder = source_dir(runtime, key)
    try:
        return all(matches(folder / name, sha) for name, sha in SPECS[key]["source"].items())
    except OSError:
        return False


def _stage_code(runtime, key, destination):
    # Recheck the exact bytes to be imported and exclude any unlisted additions
    # or bytecode. Never add the user-selected model folder to sys.path.
    source = source_dir(runtime, key)
    for name, sha in SPECS[key]["source"].items():
        path = source / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 500_000:
            raise ValueError("Missing Tripo code. Reinstall this pack in Models.")
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != sha:
            raise ValueError("Tripo source checksum mismatch. Reinstall this pack in Models.")
        dest = destination / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    if key == "triposg":
        # Only annotation names are referenced. Omit optional training dependencies.
        module = destination / "triposg/utils/typing.py"
        module.parent.mkdir()
        module.write_text("from typing import Callable, Tuple, List, Union\n", encoding="ascii")


def _weights(key, directory):
    for row in SPECS[key]["weights"]:
        path = directory / Path(row["path"]).relative_to(SPECS[key]["name"])
        if key == "triposr" and path.name == "model.ckpt":
            # Validate this checkpoint on the open stream used by the loader.
            continue
        if (not path.is_file() or path.stat().st_size != row["size"] or
                not matches(path, row["sha256"])):
            raise ValueError(f"Check {path.name} in Models. Its size or checksum changed.")


def _imports_sr():
    """TripoSR network layers need only a dataclass constructor from tsr.utils."""
    from dataclasses import dataclass
    from types import ModuleType
    from torch import nn
    from transformers import ViTConfig, ViTModel

    class BaseModule(nn.Module):
        @dataclass
        class Config:
            pass

        def __init__(self, settings):
            super().__init__()
            self.cfg = self.Config(**settings)
            self.configure()

    utils = ModuleType("tsr.utils")
    utils.BaseModule = BaseModule
    sys.modules["tsr.utils"] = utils
    from tsr.models.network_utils import NeRFMLP, TriplaneUpsampleNetwork
    from tsr.models.tokenizers.triplane import Triplane1DTokenizer
    from tsr.models.transformer.transformer_1d import Transformer1D
    return ViTConfig, ViTModel, NeRFMLP, TriplaneUpsampleNetwork, Triplane1DTokenizer, Transformer1D


def _network_sr(directory):
    import torch
    import yaml
    vit_config, vit, mlp, upsample, planes, backbone = _imports_sr()
    config = yaml.safe_load((directory / "config.yaml").read_text(encoding="utf-8"))
    config["backbone"]["in_channels"] = config["tokenizer"]["num_channels"]
    # Construct only the expected classes, regardless of the upstream YAML class strings.
    net = torch.nn.Module()
    net.image_tokenizer = torch.nn.Module()
    net.image_tokenizer.model = vit(vit_config.from_json_file(str(directory / "dino.json")))
    net.tokenizer = planes(config["tokenizer"])
    net.backbone = backbone(config["backbone"])
    net.post_processor = upsample(config["post_processor"])
    net.decoder = mlp(config["decoder"])
    return net, config


def _scene_sr(model, image, device):
    import numpy as np
    import torch
    data = torch.tensor(np.asarray(image), device=device, dtype=torch.float32) / 255
    data = (data - data.new_tensor([.485, .456, .406])) / data.new_tensor([.229, .224, .225])
    encoded = model.image_tokenizer.model(data.permute(2, 0, 1)[None], interpolate_pos_encoding=True)
    tokens = model.backbone(model.tokenizer(1), encoder_hidden_states=encoded.last_hidden_state)
    return model.post_processor(model.tokenizer.detokenize(tokens))[0]


def _surface_sr(model, planes, config, resolution, progress):
    """Sample density in bounded batches instead of materializing all XYZ and feature grids."""
    import numpy as np
    import torch
    from skimage.measure import marching_cubes
    device = planes.device

    def sample(xyz):
        grid = torch.stack((xyz[:, [0, 1]], xyz[:, [0, 2]], xyz[:, [1, 2]]), dim=0)[:, None]
        features = torch.nn.functional.grid_sample(planes, grid, align_corners=False)
        return model.decoder(features[:, :, 0, :].permute(2, 0, 1).reshape(len(xyz), -1))

    count = resolution ** 3
    chunk = 32768
    field = np.empty(count, np.float32)
    bias = config["renderer"]["density_bias"]
    for start in range(0, count, chunk):
        idx = torch.arange(start, min(start + chunk, count), device=device)
        coords = torch.stack((idx // (resolution**2), idx // resolution % resolution, idx % resolution), dim=-1)
        values = sample(coords.float() * (2 / (resolution - 1)) - 1)["density"]
        field[start:start+chunk] = (values.flatten() + bias).clamp(max=40).exp().cpu().numpy()
        progress(36 + int(44*start/count), "Sampling 3D density")
    progress(81, "Extracting surface colors")
    # Same density threshold as the official inference path. The returned
    # positions are in the exact normalized coordinate system of grid_sample.
    vertices, faces, _, _ = marching_cubes(field.reshape((resolution,)*3), 25.0)
    points = np.ascontiguousarray(vertices * (2 / (resolution-1)) - 1, dtype=np.float32)
    rgb = []
    for start in range(0, len(points), chunk):
        xyz = torch.as_tensor(points[start:start+chunk], device=device)
        rgb.append(sample(xyz)["features"].sigmoid().cpu().numpy())
    # Convert the source Z-up geometry into glTF Y-up space.
    return points[:, [1, 2, 0]] * [-1, 1, -1], faces, np.concatenate(rgb)


def _load_state_sr(directory):
    import torch
    row = next(w for w in SPECS["triposr"]["weights"] if w["path"] == "TripoSR/model.ckpt")
    path = directory / "model.ckpt"
    if not path.is_file() or path.is_symlink() or path.stat().st_size != row["size"]:
        raise ValueError("TripoSR checkpoint missing or invalid. Reinstall this pack in Models.")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != row["sha256"]:
            raise ValueError("TripoSR checkpoint checksum mismatch. Reinstall this pack in Models.")
        stream.seek(0)
        # Never opt into general pickle deserialization, even on load errors.
        return torch.load(stream, map_location="cpu", weights_only=True)


def _infer_sr(directory, image, detail, progress):
    import torch
    device = "cuda" if torch.cuda.is_available() and torch.cuda.mem_get_info()[0] >= 5 * 2**30 else "cpu"
    progress(14, "Loading TripoSR on " + device.upper())
    model, cfg = _network_sr(directory)
    state = _load_state_sr(directory)
    model.load_state_dict(state, strict=True)
    del state
    model.to(device).eval()
    progress(26, "Reconstructing the object")
    scene = _scene_sr(model, image, device)
    return _surface_sr(model, scene, cfg, {"draft":96, "standard":160, "high":256}[detail], progress)


def _imports_sg():
    from transformers import BitImageProcessor, Dinov2Model
    from triposg.models.autoencoders import TripoSGVAEModel
    from triposg.models.transformers import TripoSGDiTModel
    from triposg.pipelines.pipeline_triposg import TripoSGPipeline
    from triposg.schedulers import RectifiedFlowScheduler
    return TripoSGPipeline, BitImageProcessor, Dinov2Model, TripoSGVAEModel, TripoSGDiTModel, RectifiedFlowScheduler


def _network_sg(directory, dtype):
    pipeline, processor, encoder, vae, transformer, scheduler = _imports_sg()
    options = dict(local_files_only=True, use_safetensors=True, torch_dtype=dtype)
    # Explicit module classes and local safetensors avoid any custom pipeline
    # or auto-mapped Python from a user-selected weight directory.
    return pipeline(
        vae=vae.from_pretrained(str(directory / "vae"), low_cpu_mem_usage=False, **options),
        transformer=transformer.from_pretrained(str(directory / "transformer"), low_cpu_mem_usage=False, **options),
        scheduler=scheduler.from_pretrained(str(directory / "scheduler"), local_files_only=True),
        image_encoder_dinov2=encoder.from_pretrained(str(directory / "image_encoder_dinov2"), **options),
        feature_extractor_dinov2=processor.from_pretrained(str(directory / "feature_extractor_dinov2"),
                                                           local_files_only=True),
    )


def _infer_sg(directory, image, detail, seed, progress):
    import torch
    progress(14, "Loading TripoSG")
    pipe = _network_sg(directory, torch.float16).to("cuda")
    pipe.set_progress_bar_config(disable=True)
    steps, depth = {"draft":(20, 7), "standard":(35, 8), "high":(50, 9)}[detail]

    def step(_pipe, i, _time, data):
        if i+1 < steps:
            progress(20 + int(55*(i+1)/steps), f"TripoSG step {i+1} of {steps}")
        else:
            progress(76, "Decoding the surface")
        return data

    result = pipe(image=image, num_inference_steps=steps, guidance_scale=7.0,
                  generator=torch.Generator(device="cuda").manual_seed(seed),
                  dense_octree_depth=depth-1, hierarchical_octree_depth=depth,
                  use_flash_decoder=False, callback_on_step_end=step)
    vertices, faces = result.samples[0]
    return vertices, faces, None


def _save_surface(directory, vertices, faces, rgb):
    import numpy as np
    import trimesh
    surface = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    surface.fix_normals()
    points = np.asarray(surface.vertices, dtype=np.float32)
    extent = float(np.ptp(points, axis=0).max())
    if not np.isfinite(extent) or extent < 1.e-7:
        raise ValueError("No usable mesh. Try a clearer cutout.")
    center = (points.min(axis=0) + points.max(axis=0)) * .5
    center[1] = points[:, 1].min()
    points = (points-center) * (2/extent)
    if rgb is None:
        colors = np.full_like(points, .75)
    else:
        srgb = np.clip(rgb, 0, 1)
        colors = np.where(srgb <= .04045, srgb / 12.92, ((srgb+.055)/1.055)**2.4)
    np.savez(directory / "mesh.npz", points=points, normals=np.asarray(surface.vertex_normals, dtype=np.float32),
             colors=colors.astype(np.float32), faces=np.asarray(surface.faces, dtype=np.uint32))


def _worker(key, runtime, directory=None, job=None, detail=None, seed=0):
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      HF_HOME=str(runtime / "tripo-hf"), TORCH_FORCE_WEIGHTS_ONLY_LOAD="1")
    import torch
    from PIL import Image
    import trimesh
    from skimage.measure import marching_cubes
    if key == "triposg" and (not torch.cuda.is_available() or torch.cuda.get_device_properties(0).total_memory < 7.8*2**30):
        raise RuntimeError("TripoSG requires a CUDA-capable NVIDIA GPU with 8 GB VRAM or more.")
    with tempfile.TemporaryDirectory(dir=runtime) as tmp:
        _stage_code(runtime, key, Path(tmp))
        sys.path.insert(0, tmp)
        if directory is None:
            (_imports_sr if key=="triposr" else _imports_sg)()
            return

        last = None

        def progress(percent, text):
            nonlocal last
            if last == percent:
                return
            # The host polls this small file and ignores incomplete writes.
            try:
                (job / "progress").write_text(f"{percent} {text}", encoding="utf-8")
                last = percent
            except OSError:
                pass

        progress(8, "Verifying local weights")
        _weights(key, directory)
        with torch.inference_mode(), Image.open(job / "input.png") as image:
            if key == "triposr":
                result = _infer_sr(directory, image, detail, progress)
            else:
                result = _infer_sg(directory, image, detail, seed, progress)
            progress(89, "Orienting the GLB")
            _save_surface(job, *result)


def run(app, key, directory, job, detail, seed, update, cancelled):
    """Keep ML libraries out of the desktop process. Stop the worker on cancellation."""
    import engine
    python = app.runtime.tripo_env / ("Scripts/python.exe" if os.name == "nt" else "bin/python3")
    log_path = app.data / "tripo.log"
    args = [python, "-I", "-B", SCRIPT, key, app.runtime.runtime, directory, job, detail, str(seed)]
    update(6, "Starting " + SPECS[key]["name"])
    with log_path.open("wb") as log:
        worker = subprocess.Popen(args, cwd=job, stdout=log, stderr=subprocess.STDOUT,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            last = 0
            while worker.poll() is None:
                if cancelled() or app.stop.is_set():
                    raise engine.Cancelled("Mesh generation stopped.")
                try:
                    percent, message = (job / "progress").read_text(encoding="utf-8").split(" ", 1)
                    percent = int(percent)
                except (OSError, ValueError):
                    pass
                else:
                    if last < percent <= 90 and message:
                        update(percent, message)
                        last = percent
                time.sleep(.15)
        finally:
            if worker.poll() is None:
                worker.terminate()
                try:
                    worker.wait(4)
                except subprocess.TimeoutExpired:
                    worker.kill()
                    worker.wait()
    if worker.returncode:
        with log_path.open("rb") as log:
            log.seek(max(0, log_path.stat().st_size - 2048))
            lines = log.read().decode("utf-8", "replace").strip().splitlines()
        reason = lines[-1][:260] if lines else "Check available memory and try Draft detail."
        raise RuntimeError(f"{SPECS[key]['name']} failed. {reason} See Data/tripo.log.")


if __name__ == "__main__":
    key, runtime, *args = sys.argv[1:]
    if args == ["--check"]:
        _worker(key, Path(runtime))
    else:
        path, job, detail, seed = args
        _worker(key, Path(runtime), Path(path), Path(job), detail, int(seed))
