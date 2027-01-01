"""Native local MiniMax H3 FL2VA graphs for ComfyUI 0.50 (text or first image).

Uses the core MiniMaxH3ImageToVideo node and H3's joint video/audio latent.
See https://docs.comfy.org/tutorials/video/minimax/minimax-h3-native .
"""
from __future__ import annotations

import uuid
from pathlib import Path


FPS = 24
_DIT = "diffusion_models/minimax_h3_fl2va_pruned_w6a8.safetensors"
_TE = "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
_VIDEO = "vae/minimax_h3_video_vae_int8_convrot.safetensors"
_AUDIO = "vae/minimax_h3_audio_vae_fp32.safetensors"
_ROOT = "https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/"
MODELS = {p: _ROOT + p for p in (_DIT, _TE, _VIDEO, _AUDIO)}
# Byte lengths and SHA-256 from the corresponding /raw/main/ LFS pointers.
SIZES = {_DIT: 15983746636, _TE: 15687142551, _VIDEO: 2811065184, _AUDIO: 605254808}
HASHES = {
    _DIT: "ac746a2e41628ab25afd44d2b22a7fab8d7e66cd07a01bf89ed9d74b0d3f0c35",
    _TE: "35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6",
    _VIDEO: "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e",
    _AUDIO: "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48",
}


def snap_frames(frames: int) -> int:
    """Round up to H3's 17k+5 grid, capped at its trained 15-second endpoint."""
    if not isinstance(frames, int) or not 5 <= frames <= 362:
        raise ValueError("Choose an H3 clip up to 15 seconds.")
    return 5 + ((frames - 5 + 16) // 17) * 17


def _node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def build_graph(settings: dict, image_name: str | None = None) -> dict:
    """Create a local ComfyUI API prompt. Audio can be omitted from the MP4."""
    from engine import directed_prompt
    width, height = settings["width"], settings["height"]
    if min(width, height) < 32 or width % 32 or height % 32:
        raise ValueError("MiniMax H3 requires dimensions divisible by 32.")
    frames = settings.get("frames")
    if frames is None:
        frames = round(settings.get("duration", 5) * FPS)
    length = snap_frames(frames)
    graph = {
        "37": _node("UNETLoader", unet_name=Path(_DIT).name, weight_dtype="default"),
        "38": _node("CLIPLoader", clip_name=Path(_TE).name, type="minimax", device="default"),
        "39": _node("VAELoader", vae_name=Path(_VIDEO).name),
        "55": _node("MiniMaxH3ImageToVideo", clip=["38", 0], vae=["39", 0],
                    prompt=directed_prompt(settings), width=width, height=height, length=length),
        "51": _node("BasicGuider", model=["37", 0], conditioning=["55", 0]),
        "52": _node("BasicScheduler", model=["37", 0], scheduler=settings.get("scheduler", "simple"),
                    steps=settings.get("steps", 20), denoise=1.0),
        "53": _node("RandomNoise", noise_seed=settings["seed"]),
        "54": _node("KSamplerSelect", sampler_name=settings.get("sampler", "res_multistep")),
        "3": _node("SamplerCustomAdvanced", noise=["53", 0], guider=["51", 0],
                   sampler=["54", 0], sigmas=["52", 0], latent_image=["55", 1]),
        "8": _node("VAEDecode", samples=["3", 0], vae=["39", 0]),
        "57": _node("CreateVideo", images=["8", 0], fps=FPS),
        "58": _node("SaveVideo", video=["57", 0], filename_prefix="VideoGen/" + uuid.uuid4().hex,
                    format="mp4", codec="h264"),
    }
    if settings.get("audio", True):
        graph["40"] = _node("VAELoader", vae_name=Path(_AUDIO).name)
        graph["9"] = _node("VAEDecodeAudio", samples=["3", 0], vae=["40", 0])
        graph["57"]["inputs"]["audio"] = ["9", 0]
    if image_name:
        # H3's first-frame input would otherwise stretch a mismatched aspect ratio.
        graph["56"] = _node("LoadImage", image=image_name)
        graph["60"] = _node("ImageScale", image=["56", 0], upscale_method="lanczos",
                            width=width, height=height, crop="center")
        graph["55"]["inputs"]["first_frame"] = ["60", 0]
    return graph
