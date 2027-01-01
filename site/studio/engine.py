"""Local ComfyUI client for Wan 2.2 TI2V-5B and the optional H3 workflow."""
from __future__ import annotations

import asyncio
import http.client
import json
import re
import time
import uuid
from contextlib import suppress
from pathlib import Path
from typing import Callable
from urllib.parse import urlencode, urlsplit


FPS = 24
_DIT = "diffusion_models/wan2.2_ti2v_5B_fp16.safetensors"
_TE = "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors"
_VAE = "vae/wan2.2_vae.safetensors"
_REPO = "https://huggingface.co/Comfy-Org/Wan-2.2/resolve/main/split_files/"
MODELS = {p: _REPO + p for p in (_DIT, _TE, _VAE)}
# Taken from the corresponding /raw/main/split_files/ Git LFS pointers.
SIZES = {_DIT: 9999658848, _TE: 6735906897, _VAE: 1409400960}
HASHES = {
    _DIT: "456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e",
    _TE: "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68",
    _VAE: "e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156",
}


class Cancelled(RuntimeError):
    """The user stopped this job."""


def _node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


CAMERAS = {'auto':'', 'locked':'Locked off tripod, stationary camera.', 'push':'Slow smooth dolly in toward the subject.',
           'panleft':'The camera pans smoothly to the left from a fixed position.',
           'panright':'The camera pans smoothly to the right from a fixed position.',
           'rise':'The camera rises vertically in a smooth crane shot, keeping the subject in frame.',
           'track':'Side tracking shot matching the movement of the subject.',
           'orbit':'Smooth orbit around the subject.', 'pull':'Dolly backward to reveal the surroundings.',
           'aerial':'Elevated aerial shot gliding forward.', 'handheld':'Natural subtle handheld camera movement.'}
LENSES = {'auto':'', 'wide':'18 mm wide angle lens, deep focus.', 'normal':'Natural perspective, 35 mm cinema lens.',
          'portrait':'85 mm portrait lens, shallow depth of field, soft background separation.',
          'macro':'100 mm macro lens, crisp close-up detail.'}


def directed_prompt(settings):
    return ' '.join(x for x in (settings['prompt'], CAMERAS.get(settings.get('camera')),
                               LENSES.get(settings.get('lens'))) if x)


def workflow(settings: dict, uploaded_image: str | None = None) -> dict:
    """Native video_wan2_2_5B_ti2v template, with a tiled video decoder."""
    w, h, n = settings["width"], settings["height"], settings["frames"]
    if min(w, h) < 32 or w % 32 or h % 32 or n < 5 or n % 4 != 1:
        raise ValueError("Wan requires dimensions divisible by 32 and a frame count of 4n + 1.")
    graph = {
        "37": _node("UNETLoader", unet_name=Path(_DIT).name, weight_dtype="default"),
        "38": _node("CLIPLoader", clip_name=Path(_TE).name, type="wan", device="default"),
        "39": _node("VAELoader", vae_name=Path(_VAE).name),
        "6": _node("CLIPTextEncode", text=directed_prompt(settings), clip=["38", 0]),
        "7": _node("CLIPTextEncode", text=settings.get("negative", ""), clip=["38", 0]),
        "48": _node("ModelSamplingSD3", model=["37", 0], shift=settings.get("shift", 8.0)),
        "55": _node("Wan22ImageToVideoLatent", vae=["39", 0], width=w,
                    height=h, length=n, batch_size=1),
        "3": _node("KSampler", model=["48", 0], positive=["6", 0], negative=["7", 0],
                   latent_image=["55", 0], seed=settings["seed"], steps=settings["steps"],
                   cfg=settings.get("cfg", 5.0), sampler_name=settings.get("sampler", "uni_pc"), scheduler=settings.get("scheduler", "simple"),
                   denoise=1.0),
        "8": _node("VAEDecodeTiled", samples=["3", 0], vae=["39", 0], tile_size={"small": 256, "balanced": 384, "large": 640}[settings.get("tile", "balanced")],
                   overlap=64, temporal_size=32, temporal_overlap=8),
        "57": _node("CreateVideo", images=["8", 0], fps=FPS),
        "58": _node("SaveVideo", video=["57", 0], filename_prefix="VideoGen/" + uuid.uuid4().hex,
                    format="mp4", codec="h264"),
    }
    if uploaded_image:
        graph["56"] = _node("LoadImage", image=uploaded_image)
        graph["55"]["inputs"]["start_image"] = ["56", 0]
    return graph


def _error_detail(body: bytes) -> str:
    try:
        info = json.loads(body)
    except (ValueError, UnicodeError):
        return body.decode("utf-8", errors="replace")[:480]
    if not isinstance(info, dict):
        return str(info)[:480]
    err = info.get("error", {})
    reasons = [str(err.get("message", "")) if isinstance(err, dict) else str(err)]
    for item in (info.get("node_errors") or {}).values():
        for reason in item.get("errors", []):
            reasons.append(f"{item.get('class_type', 'Node')} - "
                           f"{reason.get('message', '')} {reason.get('details', '')}")
    return " ".join(reasons).strip()[:600] or "Unexpected response from ComfyUI."


class _Client:
    def __init__(self, base_url):
        url = urlsplit(base_url)
        if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
                or url.username is not None or url.path not in ("", "/") or url.query or url.fragment):
            raise ValueError("Video generation requires a local ComfyUI address.")
        self.base = url.netloc

    def request(self, route, payload=None, *, content_type="application/json", timeout=15, raw=False):
        if payload is not None and not isinstance(payload, bytes):
            payload = json.dumps(payload, allow_nan=False).encode()
        # Direct connections ignore proxies and never follow redirects with user media.
        conn = http.client.HTTPConnection(self.base, timeout=timeout)
        try:
            conn.request("GET" if payload is None else "POST", route, body=payload,
                         headers={"Content-Type": content_type} if payload is not None else {})
            with conn.getresponse() as reply:
                if reply.status != 200:
                    detail = _error_detail(reply.read(65536))
                    raise RuntimeError(f"ComfyUI returned {reply.status}. {detail}")
                data = reply.read()
            return data if raw else (json.loads(data) if data else {})
        finally:
            conn.close()

    def upload(self, path):
        ext = path.suffix.lower()
        mime = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp"}.get(ext)
        if not mime:
            raise ValueError("Choose a PNG, JPEG or WebP image.")
        boundary = uuid.uuid4().hex
        name = f"vg_{uuid.uuid4().hex}{ext}"
        head = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; '
                f'filename="{name}"\r\nContent-Type: image/{mime}\r\n\r\n').encode()
        body = head + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
        result = self.request("/upload/image", body, timeout=60,
                              content_type=f"multipart/form-data; boundary={boundary}")
        if result.get("name") != name or result.get("subfolder") or result.get("type") != "input":
            raise RuntimeError("ComfyUI did not accept the start image.")
        return name

    def interrupt(self, job):
        # Remove a pending item first so it cannot become active after the check.
        self.request("/queue", {"delete": [job]}, timeout=5)
        queue = self.request("/queue", timeout=5)
        if any(row[1] == job for row in queue.get("queue_running", [])):
            self.request("/interrupt", {"prompt_id": job}, timeout=5)


def health(base_url: str) -> bool:
    """A listening port alone is not a working ComfyUI installation."""
    try:
        stats = _Client(base_url).request("/system_stats", timeout=2)
        return isinstance(stats, dict) and "system" in stats and "devices" in stats
    except (OSError, http.client.HTTPException, ValueError, RuntimeError):
        return False


class _Progress:
    """Use the same aiohttp installation as the portable ComfyUI runtime."""

    def __init__(self, url):
        import aiohttp
        self.loop = asyncio.new_event_loop()

        async def connect():
            self.session = aiohttp.ClientSession(trust_env=False)
            self.stream = await self.session.ws_connect(url)

        try:
            self.loop.run_until_complete(asyncio.wait_for(connect(), 4))
        except Exception:
            self.close()
            raise

    def recv(self):
        import aiohttp
        try:
            msg = self.loop.run_until_complete(self.stream.receive(timeout=0.5))
            if msg.type == aiohttp.WSMsgType.BINARY:
                return None
            if msg.type == aiohttp.WSMsgType.TEXT:
                return msg.json()
            raise ConnectionError("Progress connection closed.")
        except asyncio.TimeoutError:
            return None
        except (aiohttp.ClientError, ValueError, OSError) as exc:
            raise ConnectionError("Progress connection interrupted.") from exc

    def close(self):
        if hasattr(self, "stream"):
            with suppress(Exception):
                self.loop.run_until_complete(asyncio.wait_for(self.stream.close(), 1))
        if hasattr(self, "session"):
            self.loop.run_until_complete(self.session.close())
        self.loop.close()


def _open_progress(client, token):
    # The history endpoint remains authoritative if progress events are unavailable.
    try:
        return _Progress(f"ws://{client.base}/ws?clientId={token}")
    except Exception:
        return None


def _event(sock):
    if sock is None:
        time.sleep(0.4)
        return None
    return sock.recv()


def _progress(event: dict, job: str):
    data = event.get("data") or {}
    if data.get("prompt_id") != job:
        return None
    tag, node = event.get("type"), str(data.get("node"))
    if tag == "execution_start":
        return 6, "Preparing models"
    if tag == "executing":
        return {
            "6": (8, "Encoding the prompt"),
            "3": (12, "Loading the video model"),
            "8": (90, "Decoding video frames"),
            "57": (94, "Assembling the clip"),
            "58": (96, "Encoding MP4"),
        }.get(node)
    if tag == "progress" and node == "3" and data.get("max"):
        done, total = data["value"], data["max"]
        return 12 + 77 * min(1.0, done / total), f"Rendering step {done} of {total}"
    return None


def _output(record: dict) -> str:
    status = record.get("status", {})
    for kind, info in reversed(status.get("messages", [])):
        if kind == "execution_interrupted":
            raise Cancelled("Generation stopped.")
        if kind == "execution_error":
            detail = str(info.get("exception_message", "")).strip()
            node = info.get("node_type") or info.get("node_id") or "ComfyUI"
            if "out of memory" in detail.lower() or "OutOfMemory" in str(info.get("exception_type")):
                raise RuntimeError(f"{node} ran out of GPU memory. Try a smaller frame size "
                                   "or shorter clip, and close other GPU-heavy apps.")
            raise RuntimeError(f"{node} failed. {detail[:520]}")
    if status.get("status_str") == "error":
        raise RuntimeError("ComfyUI failed. Check the local engine log for details.")
    video = record.get("outputs", {}).get("58", {})
    # SaveVideo returns MP4s under 'images' on current versions.
    for field in ("images", "videos", "gifs"):
        for item in video.get(field, []):
            name, folder = item.get("filename", ""), item.get("subfolder", "")
            if (name.lower().endswith(".mp4") and item.get("type") == "output"
                    and not any(p in name for p in ("/", "\\", "..", ":"))
                    and folder in ("", "VideoGen")):
                return "/view?" + urlencode({"filename": name, "subfolder": folder, "type": "output"})
    raise RuntimeError("ComfyUI finished without an MP4 file.")


def _wait(client, job, sock, update, cancelled):
    poll, last_pct, failures = 0.0, 5.0, 0
    deadline = time.monotonic() + 8 * 3600
    while True:
        if cancelled() or time.monotonic() > deadline:
            with suppress(OSError, http.client.HTTPException, RuntimeError):
                client.interrupt(job)
            if cancelled():
                raise Cancelled("Generation stopped.")
            raise RuntimeError("Generation exceeded eight hours. Check the ComfyUI log.")
        if time.monotonic() >= poll:
            try:
                record = client.request("/history/" + job, timeout=8).get(job)
                failures = 0
            except (OSError, http.client.HTTPException) as exc:
                failures += 1
                if failures >= 4:
                    raise RuntimeError("Lost contact with ComfyUI. Check the engine log and restart.") from exc
                record = None
            if record:
                return _output(record)
            poll = time.monotonic() + 2
        try:
            event = _event(sock)
        except ConnectionError:
            sock = None
            continue
        if not event:
            continue
        if event.get("type") in ("execution_success", "execution_error", "execution_interrupted"):
            poll = 0.0
        progress = _progress(event, job)
        if progress and progress[0] >= last_pct:
            last_pct = progress[0]
            update(*progress)


def generate(base_url: str, settings: dict, image_path: Path | None, target: Path,
             update: Callable[[float, str], None], cancelled: Callable[[], bool], *, graph_override=None) -> None:
    """Queue one local render, track only its progress and write the completed MP4."""
    if cancelled():
        raise Cancelled("Generation stopped.")
    client = _Client(base_url)
    target = Path(target)
    if target.exists():
        raise FileExistsError(f"An output named {target.name} already exists.")
    update(2, "Preparing start image" if image_path else "Preparing the workflow")
    image_name = client.upload(Path(image_path)) if image_path else None
    if graph_override is not None:
        graph=graph_override
    elif settings.get("model") == "h3":
        if __package__:
            from . import h3
        else:
            import h3
        graph = h3.build_graph(settings, image_name)
    else:
        graph = workflow(settings, image_name)
    # Current ComfyUI uses DynamicCombo for format. Keep the legacy field too.
    graph["58"]["inputs"].update({"format.codec": "h264", "format.codec.encoding": "auto",
                                  "codec.encoding": "auto"})
    token = uuid.uuid4().hex
    sock = _open_progress(client, token)
    try:
        if cancelled():
            raise Cancelled("Generation stopped.")
        queued = client.request("/prompt", {"prompt": graph, "client_id": token}, timeout=60)
        job = queued.get("prompt_id")
        if not job or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", job):
            raise RuntimeError("ComfyUI did not accept the render.")
        update(5, "Waiting for ComfyUI" if sock else "Rendering locally")
        media_url = _wait(client, job, sock, update, cancelled)
    finally:
        if sock:
            with suppress(Exception):
                sock.close()
    update(98, "Saving video")
    data = client.request(media_url, timeout=120, raw=True)
    if len(data) < 32 or data[4:8] != b"ftyp" or b"moov" not in data or b"mdat" not in data:
        raise RuntimeError("ComfyUI returned incomplete or invalid MP4 data.")
    if cancelled():
        raise Cancelled("Generation stopped.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as out:
        out.write(data)
    update(100, "Video saved")
