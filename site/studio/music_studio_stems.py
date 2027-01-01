"""Bounded-memory four-part separation from self-contained Spleeter ONNX graphs.

Interface and model provenance: https://huggingface.co/Best-Practice/spleeter-4stems-onnx
All four magnitude estimates contribute to the normalized masks, even for a solo export.
"""
from __future__ import annotations

from contextlib import ExitStack
import hashlib
from pathlib import Path
import sys
import wave

import numpy as np

from model_manager import SPLEETER, _regular
import pipeline

_HOP = 1024
_NFFT = _HOP * 4
_BINS = 1024
_CONTEXT = 16
_FRAMES = 512
# Keep 16 context frames on either side. Three additional frames complete the overlap.
_CHUNK = (_FRAMES - 2 * _CONTEXT) * _HOP
_WINDOW = np.hanning(_NFFT + 1)[:-1].astype(np.float32)
_NORMALIZE = (_WINDOW.reshape(4, _HOP) ** 2).sum(axis=0)


def _verified(app, artifact):
    path = app.models.find(artifact.path)
    info = _regular(path)
    if info and info.st_size == artifact.size:
        with path.open('rb') as stream:
            data = stream.read(artifact.size + 1)
        if len(data) == artifact.size and hashlib.sha256(data).hexdigest() == artifact.sha256:
            return data
    raise ValueError('A Spleeter model changed. Verify all four graphs in Models.')


def _sessions(app, cancel):
    # Some portable installations already have a matching CPU runtime in the Faces package.
    legacy = app.root / 'Packages' / 'Faces'
    if (legacy.is_dir() and Path(sys.executable).resolve() == (app.root/'runtime/python_embeded/python.exe').resolve()
            and str(legacy) not in sys.path and 'onnxruntime' not in sys.modules):
        sys.path.append(str(legacy))
    try:
        import onnxruntime as ort
    except ImportError as exc:
        raise ValueError('Install Spleeter and its ONNX runtime in Models, then restart.') from exc
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.enable_cpu_mem_arena = False
    sessions = {}
    for name, artifact in SPLEETER.items():
        pipeline.checked(cancel)
        # Load exactly the bytes just verified. No path lookup for external data or custom ops.
        session = ort.InferenceSession(_verified(app, artifact), options, providers=['CPUExecutionProvider'])
        if ([item.name for item in session.get_inputs()] != ['x']
                or [item.name for item in session.get_outputs()] != ['y']):
            raise ValueError('Unsupported Spleeter graph. Reinstall the four-stem pack.')
        sessions[name] = session
    return sessions


def _spectrum(reader, offset):
    start = offset - (_CONTEXT + 3) * _HOP
    raw = np.zeros((2, (_FRAMES + 3) * _HOP), np.float32)
    reader.setpos(max(0, start))
    left = max(0, -start)
    pcm = np.frombuffer(reader.readframes(raw.shape[1] - left), dtype='<i2').reshape(-1, 2)
    raw[:, left:left + len(pcm)] = pcm.T / 32768.
    frames = np.lib.stride_tricks.sliding_window_view(raw, _NFFT, axis=1)[:, ::_HOP]
    return np.fft.rfft(frames * _WINDOW, axis=-1).astype(np.complex64, copy=False)


def _overlap(spectrum, samples):
    frames = np.fft.irfft(spectrum, n=_NFFT, axis=-1).astype(np.float32, copy=False)
    frames *= _WINDOW
    count = frames.shape[1]
    # Slice the 75% overlaps into four contiguous hop sequences for vectorized summation.
    quarters = frames.reshape(2, count, 4, _HOP)
    output = np.zeros((2, count - 3, _HOP), dtype=np.float32)
    for i in range(4):
        output += quarters[:, 3-i:count-i, i, :]
    output /= _NORMALIZE
    return output.reshape(2, -1)[:, :samples]


def _separate(spectrum, samples, sessions, wanted, cancel):
    inputs = np.ascontiguousarray(np.abs(spectrum[:, None, :, :_BINS]), dtype=np.float32)
    n = (samples + _HOP - 1) // _HOP + 3
    region = slice(_CONTEXT, _CONTEXT+n)
    total = np.full((2, n, _BINS), 1e-10, np.float32)
    power = {}
    for name, session in sessions.items():
        pipeline.checked(cancel)
        prediction = session.run(['y'], {'x':inputs})[0]
        if prediction.shape != inputs.shape or not np.isfinite(prediction).all():
            raise ValueError('The separator returned an invalid spectrum.')
        values = np.square(prediction[:, 0, region, :], dtype=np.float32)
        total += values
        if name in wanted:
            power[name] = values
    for name, values in power.items():
        pipeline.checked(cancel)
        mask = (values + 2.5e-11) / total
        # Distribute the top band using the same frame's mean ratio. Keep source phase.
        part = spectrum[:, region, :].copy()
        part[:, :, :_BINS] *= mask
        part[:, :, _BINS:] *= mask.mean(axis=2, keepdims=True)
        yield name, _overlap(part, samples)


def split(app, mix, destinations, progress, cancel):
    """Split a studio-created 44.1 kHz stereo WAV into the requested private temporary files."""
    if not destinations or not destinations.keys() <= SPLEETER.keys():
        raise ValueError('Select a supported stem.')
    progress(0, 'Checking four-stem models')
    sessions = _sessions(app, cancel)
    with wave.open(str(mix), 'rb') as reader, ExitStack() as stack:
        if (reader.getframerate(), reader.getnchannels(), reader.getsampwidth()) != (44100, 2, 2):
            raise ValueError('Spleeter needs stereo 44.1 kHz input.')
        total = reader.getnframes()
        outputs = {}
        for name, path in destinations.items():
            stream = stack.enter_context(Path(path).open('xb'))
            output = stack.enter_context(wave.open(stream, 'wb'))
            output.setparams(reader.getparams())
            outputs[name] = output
        for offset in range(0, total, _CHUNK):
            pipeline.checked(cancel)
            progress(5 + 94 * offset / total, 'Separating vocals, bass, drums and other instruments')
            count = min(total - offset, _CHUNK)
            spectrum = _spectrum(reader, offset)
            for name, samples in _separate(spectrum, count, sessions, outputs, cancel):
                pcm = np.rint(samples.T*32768).clip(-32768,32767).astype('<i2')
                outputs[name].writeframesraw(pcm.tobytes())
    progress(100, 'Stems separated')
