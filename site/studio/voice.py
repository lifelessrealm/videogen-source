"""Local singing voice conversion for vocal recordings supplied with permission."""
from __future__ import annotations

from array import array
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import wave

import pipeline


MODEL_PATH = None
ROOT = Path(__file__).resolve().parents[1]
_MODEL = json.loads(Path(__file__).with_name("voice-models.json").read_text(encoding="utf-8-sig"))[0]
_RATE = 44100
# Leave room for the reference inside Seed-VC's 30 second context window.
_REFERENCE_SECONDS = 10
_SEGMENT = _RATE * 18
_FADE = _RATE // 5


def authorize(payload):
    """Consent comes from the current conversion request, never the profile library."""
    if payload.get("authorized") is not True:
        raise ValueError("Confirm that you have permission to use this singer's voice.")
    return True


def _assets():
    model = MODEL_PATH or ROOT / "Models" / _MODEL["path"]
    expected = _MODEL["size"]
    if not model.is_file() or not model.stat().st_size or (expected and model.stat().st_size != expected):
        raise RuntimeError("Install the Seed-VC voice model in Video Gen first.")
    with model.open("rb") as handle:
        if handle.read(4) != b"GGUF":
            raise RuntimeError("The Seed-VC model is incomplete. Run the voice installer again.")
    tools = ROOT / "Tools" / "audio-cpp"
    options = sorted((p for p in tools.rglob("audiocpp_cli*") if p.name in ("audiocpp_cli.exe","audiocpp_cli") and p.is_file()),
                     key=lambda p: ("cuda" not in str(p).lower(), len(p.parts)))
    if not options:
        raise RuntimeError("Install the audio.cpp runtime in Video Gen first.")
    return options[0], model


def ready():
    try:
        _assets()
        return True
    except (RuntimeError, OSError):
        return False


def _input(value, name, *, reference=False):
    if not value or not isinstance(value, (str, os.PathLike)):
        raise ValueError(f"Choose a local {name} file.")
    path = Path(value)
    allowed = pipeline.AUD | {".opus"} | (pipeline.VID if reference else set())
    if path.suffix.lower() not in allowed or not path.is_file():
        raise ValueError(f"Choose a supported {name} file, such as WAV, MP3 or FLAC.")
    return path.resolve()


def _decode(source, wav, cancelled, seconds=None):
    args = [*pipeline.NOEXT, "-i", source, "-map", "0:a:0"]
    if seconds:
        args += ["-t", str(seconds)]
    args += ["-ar", str(_RATE), "-ac", "1", "-c:a", "pcm_s16le", "-map_metadata", "-1"]
    pipeline.convert(args, wav, cancelled, encode=False)


class _ProcessError(RuntimeError):
    pass


def _run(command, cancelled):
    """Keep the model process off the UI thread and stop it on queue cancellation."""
    pipeline.checked(cancelled)
    with tempfile.TemporaryFile() as log:
        proc = subprocess.Popen(list(map(str, command)), cwd=Path(command[0]).parent,
                                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                creationflags=pipeline.FLAGS)
        try:
            while proc.poll() is None:
                pipeline.checked(cancelled)
                time.sleep(.2)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
        pipeline.checked(cancelled)
        if proc.returncode:
            log.seek(max(0, log.tell() - 650))
            detail = log.read().decode("utf-8", errors="replace").strip()
            raise _ProcessError(f"Seed-VC stopped (exit {proc.returncode}). {detail}")


def _spans(total):
    # Divide evenly so the last section is never just a few samples.
    count = max(1, (total - _FADE + _SEGMENT - 1) // _SEGMENT)
    for index in range(count):
        start = index * total // count
        end = (index + 1) * total // count
        yield start, end + (_FADE if index + 1 < count else 0)


def _crossfade(left, right):
    # The bundled Windows runtime uses little-endian signed 16-bit PCM.
    first, second = array("h", left), array("h", right)
    n = len(first) - 1
    for i in range(n + 1):
        first[i] = round((first[i] * (n - i) + second[i] * i) / n)
    return first.tobytes()


def _vocals(exe, model, source, reference, result, seed, update, cancelled):
    tmp = result.parent
    clip, raw, normalized = tmp / "clip.wav", tmp / "svc.wav", tmp / "normalized.wav"
    backend = "cuda" if shutil.which("nvidia-smi") or "cuda" in str(exe).lower() else "cpu"
    if "windows-cpu" in str(exe).lower():
        backend = "cpu"
    with wave.open(str(source), "rb") as song, wave.open(str(result), "wb") as vocals:
        vocals.setparams(song.getparams())
        if song.getnframes() < _RATE:
            raise ValueError("Choose a lead vocal at least one second long.")
        spans = list(_spans(song.getnframes()))
        previous = b""
        for i, (start, end) in enumerate(spans):
            pipeline.checked(cancelled)
            song.setpos(start)
            with wave.open(str(clip), "wb") as part:
                part.setparams(song.getparams())
                part.writeframes(song.readframes(end - start))
            progress = 8 + 83 * i / len(spans)
            while True:
                update(progress, f"Converting vocals {i + 1} of {len(spans)} on {backend.upper()}")
                command = [exe, "--task", "svc", "--family", "seed_vc", "--model", model,
                           "--backend", backend, "--task-route", "v1_svc", "--audio", clip,
                           "--voice-ref", reference, "--num-inference-steps", "30", "--out", raw]
                if seed is not None:
                    command.extend(["--seed", str(seed)])
                raw.unlink(missing_ok=True)
                try:
                    _run(command, cancelled)
                    if not raw.is_file() or raw.stat().st_size <= 44:
                        raise _ProcessError("Seed-VC returned an empty audio file.")
                    break
                except _ProcessError as exc:
                    if "requires voiced F0" in str(exc):
                        raise ValueError(
                            f"Seed-VC could not find a sung pitch in part {i+1} or the reference. "
                            "Use isolated vocals. Trim silence and instrumental sections, and choose "
                            "a sample that starts with clear singing."
                        ) from exc
                    if backend != "cuda":
                        raise
                    update(progress, "The GPU attempt failed. Retrying on the CPU.")
                    backend = "cpu"

            _decode(raw, normalized, cancelled)
            with wave.open(str(normalized), "rb") as part:
                length = end - start
                if abs(part.getnframes() - length) > _RATE // 2:
                    raise RuntimeError("The converted vocal timing changed unexpectedly. Check the source recording.")
                # Compensate for decoder hop rounding before mixing with the original backing.
                pcm = part.readframes(length).ljust(2 * length, b"\0")
            if previous:
                vocals.writeframesraw(_crossfade(previous, pcm[:len(previous)]))
                pcm = pcm[len(previous):]
            if i + 1 < len(spans):
                previous = pcm[-2 * _FADE:]
                pcm = pcm[:-2 * _FADE]
            vocals.writeframesraw(pcm)


def _mix(vocals, backing, target, cancelled):
    args = [*pipeline.NOEXT, "-i", vocals]
    limiter = "alimiter=limit=0.95:level=0:latency=1"
    if backing:
        mix = ("[0:a:0]aformat=channel_layouts=stereo[lead];"
               "[1:a:0]aformat=channel_layouts=stereo[bed];"
               "[lead][bed]amix=inputs=2:weights='1 0.55':normalize=0:duration=longest," + limiter + "[song]")
        args += [*pipeline.NOEXT, "-i", backing, "-filter_complex", mix, "-map", "[song]"]
    else:
        args += ["-map", "0:a:0", "-af", limiter]
    codecs = {".mp3": ["libmp3lame", "-b:a", "320k"], ".wav": ["pcm_s16le"], ".flac": ["flac"]}
    args += ["-map_metadata", "-1", "-ar", str(_RATE), "-ac", "2", "-c:a", *codecs[target.suffix]]
    pipeline.convert(args, target, cancelled, encode=False)


def generate(base_url, settings, source_path, target, update, cancelled):
    """Convert an isolated lead, optionally mixing a separate backing track from time zero."""
    pipeline.checked(cancelled)
    source = _input(source_path, "lead vocal")
    reference = _input(settings.get("reference"), "singer reference", reference=True)
    backing = _input(settings["backing"], "backing track") if settings.get("backing") else None
    seed = settings.get("seed")
    if seed is not None and (type(seed) is not int or not 0 <= seed < 2**32):
        raise ValueError("Choose a whole-number seed between 0 and 4294967295.")
    target = Path(target).resolve()
    suffix = target.suffix.lower()
    if suffix not in (".mp3", ".wav", ".flac"):
        raise ValueError("Save the converted vocals as MP3, WAV or FLAC.")
    if target in (source, reference, backing):
        raise ValueError("Save the converted vocals to a new file.")
    exe, model = _assets()
    target.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix="vocals-", dir=target.parent) as folder:
        tmp = Path(folder)
        guide, lead, result = tmp / "guide.wav", tmp / "lead.wav", tmp / "converted.wav"
        update(2, "Preparing your singer reference")
        _decode(reference, guide, cancelled, _REFERENCE_SECONDS)
        with wave.open(str(guide), "rb") as sample:
            if sample.getnframes() < _RATE:
                raise ValueError("Choose at least one second of clean reference vocals. Try 5–10 seconds.")
        update(5, "Preparing lead vocals")
        _decode(source, lead, cancelled)
        _vocals(exe, model, lead, guide, result, seed, update, cancelled)
        update(94, "Mixing with the backing track" if backing else "Encoding vocals")
        encoded = tmp / ("song" + suffix)
        _mix(result, backing, encoded, cancelled)
        pipeline.checked(cancelled)
        encoded.replace(target)
    update(100, "Vocals saved as " + suffix[1:].upper())
