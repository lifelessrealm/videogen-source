"""ACE-Step 1.5 MP3 and lossless workflows on the studio's local ComfyUI instance.

Reference audio invokes the native cover conditioning node. It supplies an
arrangement and timbre hint, not a persistent trained model or speaker clone.
"""
from __future__ import annotations

import http.client
import io
import json
from pathlib import Path
import re
import secrets
import time
from contextlib import suppress
from urllib.parse import urlencode
import uuid
import wave

if __package__:
    from . import engine
else:
    import engine

_FILES = json.loads(Path(__file__).with_name("music-models.json").read_text(encoding="utf-8-sig"))
MODELS = {m["path"]: m["url"] for m in _FILES}
SIZES = {m["path"]: m["size"] for m in _FILES}
HASHES = {m["path"]: m["sha256"] for m in _FILES}
_CHECKPOINT = Path(_FILES[0]["path"]).name
_LANGUAGES = frozenset(
    "ar az bg bn ca cs da de el en es fa fi fr he hi hr ht hu id is it ja ko la lt ms ne nl "
    "no pa pl pt ro ru sa sk sr sv sw ta te th tl tr uk ur vi yue zh unknown".split()
)
_KEYS = {f"{name} {mode}" for mode in ("major", "minor")
         for name in "C C# Db D D# Eb E F F# Gb G G# Ab A A# Bb B".split()}


def settings(payload: dict) -> dict:
    """Normalize only the fields that affect the music render."""
    def integer(key, default, low, high):
        n = payload.get(key, default)
        if type(n) is not int or not low <= n <= high:
            raise ValueError(f"Choose a whole number from {low} to {high} for {key}.")
        return n

    def text(key, default=""):
        value = payload.get(key, default)
        if not isinstance(value, str) or "\0" in value:
            raise ValueError(f"Check the {key} field.")
        return value.strip()

    prompt, lyrics = text("prompt"), text("lyrics")
    if not 1 <= len(prompt) <= 2400:
        raise ValueError("Describe the music in 1–2,400 characters.")
    if len(lyrics) > 6000:
        raise ValueError("Use up to 6,000 characters of lyrics.")
    lang, key, signature = text("language", "en"), text("keyscale", "C major"), text("timesignature", "4")
    if lang not in _LANGUAGES or key not in _KEYS or signature not in ("2", "3", "4", "6"):
        raise ValueError("Choose a supported language, key and time signature.")
    seed = secrets.randbelow(2**32) if payload.get("seed") in (None, "") else integer("seed", 0, 0, 2**32 - 1)
    return dict(model="music", prompt=prompt, lyrics=lyrics, seed=seed, bpm=integer("bpm", 120, 30, 240),
                duration=integer("duration", 30, 10, 300), keyscale=key, timesignature=signature, language=lang)


def build_graph(data: dict, reference_name: str | None = None, codec="mp3") -> dict:
    """Keep the AIO encoders and VAE, substituting only a catalogued diffusion model."""
    s = settings(data)
    if codec not in ('mp3', 'flac'):
        raise ValueError("Choose an MP3 or FLAC render.")
    n = engine._node
    duration = s["duration"]
    instrumental = not s["lyrics"] or s["lyrics"].lower() == "[instrumental]" or data.get("noVocals") is True
    positive = ["30", 0] if reference_name else ["6", 0]
    graph = {
        "1": n("CheckpointLoaderSimple", ckpt_name=_CHECKPOINT),
        "2": n("ModelSamplingAuraFlow", model=["1", 0], shift=3.0, sampling="flow"),
        "6": n("TextEncodeAceStepAudio1.5", clip=["1", 1],
               tags=s["prompt"] + (", instrumental, no vocals" if instrumental else ""),
               lyrics=s["lyrics"] or "[Instrumental]",
               language="unknown" if instrumental else s["language"],
               duration=duration, bpm=s["bpm"], timesignature=s["timesignature"],
               keyscale=s["keyscale"], seed=s["seed"], generate_audio_codes=not reference_name,
               cfg_scale=2.0, temperature=0.85, top_p=0.9, top_k=0, min_p=0.0),
        "7": n("ConditioningZeroOut", conditioning=positive),
        "9": n("EmptyAceStep1.5LatentAudio", seconds=duration, batch_size=1),
        "3": n("KSampler", model=["2", 0], positive=positive, negative=["7", 0],
               latent_image=["9", 0], seed=s["seed"], steps=8, cfg=1.0, sampler_name="euler",
               scheduler="simple", denoise=1.0),
        "8": n("VAEDecodeAudio", samples=["3", 0], vae=["1", 2]),
        "58": n("SaveAudioAdvanced", audio=["8", 0], filename_prefix="VideoGen/" + uuid.uuid4().hex,
                format=codec, **({"format.quality": "320k"} if codec == "mp3" else {})),
    }
    model = data.get("musicModel", "music")
    if model != "music":
        from model_manager import MUSIC_MODELS
        if model not in MUSIC_MODELS:
            raise ValueError("Choose an installed music model.")
        graph["4"] = n("UNETLoader", unet_name=Path(MUSIC_MODELS[model].files[0].path).name,
                       weight_dtype="default")
        graph["2"]["inputs"]["model"] = ["4", 0]
        if model != "music_xl":
            graph["3"]["inputs"].update(steps=50, cfg=7.0)
    if duration > 45:
        graph["8"] = n("VAEDecodeAudioTiled", samples=["3", 0], vae=["1", 2],
                       tile_size=512, overlap=64)
    if reference_name:
        graph["28"] = n("LoadAudio", audio=reference_name)
        graph["29"] = n("VAEEncodeAudio", audio=["28", 0], vae=["1", 2])
        graph["30"] = n("ReferenceTimbreAudio", conditioning=["6", 0], latent=["29", 0])
    return graph


def _reference_wav(path: Path, duration: int, cancelled) -> bytes:
    """Keep the original untouched. Only decode the requested excerpt."""
    import av
    formats = {".mp3": "mp3", ".wav": "wav", ".flac": "flac", ".ogg": "ogg",
               ".m4a": "mov", ".aac": "aac", ".opus": "ogg"}
    fmt = formats.get(path.suffix.lower())
    if not fmt:
        raise ValueError("Choose a WAV, MP3, M4A, FLAC, OGG, Opus or AAC audio reference.")
    output = io.BytesIO()
    rate, frames = 48000, 0
    try:
        with path.open("rb") as source, av.open(source, format=fmt, mode="r",
                options={"protocol_whitelist": "pipe"}) as src, wave.open(output, "wb") as dst:
            if not src.streams.audio:
                raise ValueError("The reference has no audio track.")
            dst.setparams((2, 2, rate, 0, "NONE", "NONE"))
            resampler = av.AudioResampler(format="s16", layout="stereo", rate=rate)
            for frame in src.decode(audio=0):
                if cancelled():
                    raise engine.Cancelled("Music generation stopped.")
                for sample in resampler.resample(frame):
                    take = min(sample.samples, rate * duration - frames)
                    dst.writeframesraw(bytes(sample.planes[0])[:take * 4])
                    frames += take
                if frames >= rate * duration:
                    break
            if frames < rate * duration:
                for sample in resampler.resample(None):
                    take = min(sample.samples, rate * duration - frames)
                    dst.writeframesraw(bytes(sample.planes[0])[:take * 4])
                    frames += take
    except (OSError, av.error.FFmpegError, wave.Error) as exc:
        raise ValueError("This reference could not be decoded. Try exporting it as WAV.") from exc
    if frames < rate:
        raise ValueError("Select a reference containing at least one second of audio.")
    return output.getvalue()


def _upload(client, audio: bytes) -> str:
    boundary = uuid.uuid4().hex
    name = f"vg_{uuid.uuid4().hex}.wav"
    head = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\n'
            'Content-Type: audio/wav\r\n\r\n').encode()
    result = client.request("/api/upload/image", head + audio + f"\r\n--{boundary}--\r\n".encode(),
                            content_type=f"multipart/form-data; boundary={boundary}", timeout=90)
    if result.get("name") != name or result.get("type") != "input" or result.get("subfolder"):
        raise RuntimeError("ComfyUI did not accept the guide audio.")
    return name


def _output(record: dict, prefix: str, codec="mp3") -> str:
    status = record.get("status", {})
    if status.get("status_str") == "error" or any(
        m[0] in ("execution_error", "execution_interrupted") for m in status.get("messages", [])
    ):
        try:
            engine._output(record)
        except engine.Cancelled:
            raise
        except RuntimeError as exc:
            if "out of GPU memory" in str(exc):
                raise RuntimeError("The song ran out of GPU memory. Try a shorter duration.") from exc
            raise
    entries = record.get("outputs", {}).get("58", {}).get("audio", [])
    for item in entries:
        if (item.get("type") == "output" and item.get("subfolder") == "VideoGen"
                and re.fullmatch(re.escape(Path(prefix).name) + r"_\d+\." + re.escape(codec), item.get("filename", ""))):
            return "/api/view?" + urlencode(dict(filename=item["filename"], subfolder="VideoGen", type="output"))
    raise RuntimeError(f"ComfyUI did not return the expected {codec.upper()} file.")


def _wait(client, job, prefix, sock, update, cancelled, codec="mp3"):
    next_poll, previous, failures = 0.0, 5, 0
    deadline = time.monotonic() + 3600
    while True:
        if cancelled() or time.monotonic() >= deadline:
            with suppress(Exception):
                client.interrupt(job)
            if cancelled():
                raise engine.Cancelled("Music generation stopped.")
            raise RuntimeError("Song rendering exceeded one hour. Try a shorter song.")
        if time.monotonic() >= next_poll:
            try:
                result = client.request("/api/history/" + job, timeout=10).get(job)
                failures = 0
                if result:
                    return _output(result, prefix, codec)
            except (OSError, http.client.HTTPException) as exc:
                failures += 1
                if failures >= 4:
                    raise RuntimeError("Lost contact with ComfyUI while creating the song.") from exc
            next_poll = time.monotonic() + 1.5
        try:
            event = engine._event(sock)
        except ConnectionError:
            sock = None
            continue
        if not event:
            continue
        info = event.get("data") or {}
        if info.get("prompt_id") != job:
            continue
        kind, node = event.get("type"), str(info.get("node"))
        pct, label = 0, ""
        if kind == "executing":
            pct, label = {"1": (7, "Loading ACE-Step"), "29": (10, "Analyzing guide audio"),
                          "6": (12, "Planning the arrangement"), "3": (44, "Generating music"),
                          "8": (90, "Decoding stereo audio"), "58": (96, "Encoding " + codec.upper())}.get(node, (0, ""))
        elif kind == "progress" and node in ("3", "6") and info.get("max"):
            value, total = info["value"], info["max"]
            pct = (44 + 45 * value / total) if node == "3" else (12 + 31 * value / total)
            label = f"Generating music · {value} of {total}" if node == "3" else "Planning the arrangement"
        elif kind in ("execution_success", "execution_error", "execution_interrupted"):
            next_poll = 0.0
        if previous <= pct <= 97:
            update(pct, label)
            previous = pct


def _validate(data: bytes, seconds: int, codec="mp3"):
    import av
    try:
        with av.open(io.BytesIO(data), format=codec, mode="r") as src:
            track = src.streams.audio[0]
            allowed = ("flac",) if codec == "flac" else ("mp3", "mp3float")
            if track.codec_context.name not in allowed or track.channels != 2:
                raise ValueError("The local encoder returned an unexpected audio format.")
            samples = sum(frame.samples for frame in src.decode(audio=0))
            if abs(samples / track.rate - seconds) > 1.0 or samples == 0:
                raise ValueError("The audio length did not match the requested song.")
    except (IndexError, OSError, av.error.FFmpegError) as exc:
        raise RuntimeError(f"ComfyUI returned an incomplete {codec.upper()}.") from exc


def generate(base_url, settings, image_path_or_None, target, update, cancelled):
    """Create stereo audio. The optional path is an authorized guide recording."""
    if cancelled():
        raise engine.Cancelled("Music generation stopped.")
    client = engine._Client(base_url)
    target = Path(target)
    if target.exists():
        raise FileExistsError(f"An output named {target.name} already exists.")
    s = normalize(settings)
    codec = target.suffix.lower().lstrip('.')
    s.update(musicModel=settings.get('musicModel', 'music'), noVocals=settings.get('noVocals', False))
    reference = None
    if image_path_or_None is not None:
        update(2, "Preparing guide audio")
        audio = _reference_wav(Path(image_path_or_None), s["duration"], cancelled)
        reference = _upload(client, audio)
        del audio
    graph = build_graph(s, reference, codec)
    prefix = graph["58"]["inputs"]["filename_prefix"]
    token = uuid.uuid4().hex
    sock = engine._open_progress(client, token)
    try:
        if cancelled():
            raise engine.Cancelled("Music generation stopped.")
        update(5, "Sending music to the local engine")
        queued = client.request("/api/prompt", {"prompt": graph, "client_id": token}, timeout=60)
        job = queued.get("prompt_id")
        if not job or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", job):
            raise RuntimeError("ComfyUI did not accept the song.")
        url = _wait(client, job, prefix, sock, update, cancelled, codec)
    finally:
        if sock:
            with suppress(Exception):
                sock.close()
    update(98, "Saving " + codec.upper())
    data = client.request(url, raw=True, timeout=120)
    _validate(data, s["duration"], codec)
    if cancelled():
        raise engine.Cancelled("Music generation stopped.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as output:
        output.write(data)
    update(100, codec.upper() + " saved")


normalize = settings

