"""Image editing and local audio production. All inputs use opaque studio IDs."""
from __future__ import annotations

from contextlib import suppress
from functools import lru_cache
import io
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode
import uuid
import wave

import numpy as np
from PIL import Image, ImageChops, ImageFilter, ImageOps

import engine
import pipeline

PACKS = {
    'sd15': 'checkpoints/sd15.safetensors',
    'sdxl': 'checkpoints/sdxl.safetensors',
    'realesrgan': 'upscale_models/RealESRGAN_x4plus.pth',
    'u2netp': 'Background/u2netp.onnx',
    'mdx': 'Stems/UVR-MDX-NET-Inst_HQ_3.onnx',
    'whisper_tiny': 'Whisper/tiny.pt',
    'whisper_base': 'Whisper/base.pt',
}
SHAPES = {
    'sd15': {'square': (512, 512), 'wide': (768, 448), 'tall': (448, 768)},
    'sdxl': {'square': (1024, 1024), 'wide': (1344, 768), 'tall': (768, 1344)},
}
AUDIO = pipeline.AUD | pipeline.VID
MAX_PIXELS = 40_000_000


def available():
    return dict(image=True, narrate=bool(shutil.which('ffmpeg') and shutil.which('ffprobe')),
                speech=sys.platform in ('darwin', 'win32'))


def settings(app, payload):
    import media
    p = payload
    model = p.get('model')
    if model not in ('image', 'narrate'):
        raise ValueError('Unknown creative tool.')
    s = dict(model=model, assets={})

    def choice(key, default, options):
        value = p.get(key, default)
        if not isinstance(value, str) or value not in options:
            raise ValueError(f'Choose a valid {key}.')
        s[key] = value
        return value

    def number(key, default, lo, hi):
        value = p.get(key, default)
        if type(value) is not int or not lo <= value <= hi:
            raise ValueError(f'Choose a {key} between {lo} and {hi}.')
        s[key] = value
        return value

    def text(key, limit, required=False):
        value = p.get(key, '')
        if not isinstance(value, str) or '\x00' in value or len(value) > limit or (required and not value.strip()):
            raise ValueError(f'Check the {key} field. Use up to {limit:,} characters.')
        s[key] = value.strip()
        return s[key]

    def asset(key, kinds):
        assets = p.get('assets')
        group = assets.get(key) if isinstance(assets, dict) else None
        if not isinstance(group, list) or len(group) != 1 or not isinstance(group[0], dict):
            raise ValueError(f'Choose one {key} file.')
        a = group[0]
        if not isinstance(a.get('id'), str) or not isinstance(a.get('name'), str):
            raise ValueError('Select the original file again.')
        media.resolve(app, a, kinds)
        clean = dict(id=a['id'], name=Path(a['name']).name[:200])
        s['assets'][key] = [clean]
        return clean['name']

    def require(pack):
        if not app.available.get(pack):
            raise ValueError(f'Install {pack} in Settings before using this option.')

    def seed():
        if p.get('seed') in (None, ''):
            s['seed'] = secrets.randbits(32)
        else:
            number('seed', 0, 0, 2**32 - 1)

    if model == 'image':
        op = choice('operation', 'generate', ('generate', 'inpaint', 'cutout', 'upscale'))
        if op != 'generate':
            s['prompt'] = asset('source', pipeline.IMG)
        if op in ('generate', 'inpaint'):
            checkpoint = choice('checkpoint', 'sd15', SHAPES)
            require(checkpoint)
            text('prompt', 2400, True)
            text('negative', 1200)
            number('steps', 22, 5, 60)
            number('guidance', 7, 1, 15)
            seed()
            if op == 'generate':
                shape = choice('ratio', 'square', SHAPES[checkpoint])
                s['width'], s['height'] = SHAPES[checkpoint][shape]
            else:
                asset('mask', {'.png'})
                number('feather', 4, 0, 30)
        elif op == 'cutout':
            if choice('method', 'u2netp', ('u2netp', 'color')) == 'u2netp':
                require('u2netp')
            else:
                number('tolerance', 30, 1, 160)
        else:
            if choice('method', 'lanczos', ('lanczos', 'realesrgan')) == 'realesrgan':
                require('realesrgan')
            if number('scale', 2, 2, 4) not in (2, 4):
                raise ValueError('Choose 2× or 4×.')
        return s, '.png'

    op = choice('operation', 'speak', ('speak', 'record', 'clean', 'captions', 'stems', 'convert'))
    if op == 'speak':
        if not available()['speech']:
            raise ValueError('System narration is available on Windows and macOS.')
        text('prompt', 5000, True)
        number('speed', 100, 60, 180)
        name = text('speaker', 150)
        if name and name not in speakers():
            raise ValueError('Select an installed system voice.')
    else:
        s['prompt'] = asset('source', AUDIO)
    if op == 'convert' or (op == 'speak' and p.get('useProfile') is True):
        require('voice')
        if p.get('authorized') is not True:
            raise ValueError('Confirm that the reference speaker authorized this use.')
        asset('reference', AUDIO)
        s.update(useProfile=True, authorized=True)
        seed()
    if op == 'clean':
        number('reduction', 12, 1, 35)
    if op == 'captions':
        require(choice('transcriber', 'whisper_tiny', ('whisper_tiny', 'whisper_base')))
        choice('language', 'auto', ('auto', 'en', 'zh', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt', 'ru', 'ar', 'hi', 'nl'))
        choice('translation', 'original', ('original', 'english'))
        return s, '.srt'
    if op == 'stems':
        choice('part', 'vocals', ('vocals', 'instrumental'))
        require('mdx')
    return s, '.mp3'


def _pack(app, key):
    path = app.models.find(PACKS[key])
    if not path or not Path(path).is_file():
        raise RuntimeError(f'Install {key} in Settings and try again.')
    return Path(path)


def _session(app, key):
    # An older, portable Windows deployment stores ONNX Runtime with the Faces pack.
    legacy = app.root / 'Packages' / 'Faces'
    portable = app.root / 'runtime' / 'python_embeded' / 'python.exe'
    if (legacy.is_dir() and Path(sys.executable).resolve() == portable.resolve()
            and str(legacy) not in sys.path and 'onnxruntime' not in sys.modules):
        sys.path.append(str(legacy))
    try:
        import onnxruntime as ort
    except ImportError as exc:
        raise RuntimeError('Install the ONNX runtime in Settings, then restart the app.') from exc
    return ort.InferenceSession(str(_pack(app, key)), providers=['CPUExecutionProvider'])


def _picture(path):
    with Image.open(path, formats=['PNG', 'JPEG', 'WEBP']) as image:
        if image.width * image.height > MAX_PIXELS:
            raise ValueError('Use a picture under 40 megapixels.')
        return ImageOps.exif_transpose(image).convert('RGBA')


def _remove_background(app, source, s, cancel):
    rgb = source.convert('RGB')
    if s['method'] == 'color':
        # Sample the border to infer a uniform backdrop, keeping partial edge opacity.
        border = np.asarray(rgb.resize((100, 100)), dtype=np.float32)
        swatch = np.median(np.concatenate((border[0], border[-1], border[:, 0], border[:, -1])), axis=0)
        alpha = Image.new('L', rgb.size)
        for top in range(0, rgb.height, 256):
            pipeline.checked(cancel)
            piece = rgb.crop((0, top, rgb.width, min(top + 256, rgb.height)))
            delta = np.max(np.abs(np.asarray(piece, dtype=np.float32) - swatch), axis=2)
            opacity = ((delta - s['tolerance']) * (255 / 16)).clip(0, 255).astype('uint8')
            alpha.paste(Image.fromarray(opacity), (0, top))
    else:
        session = _session(app, 'u2netp')
        small = np.asarray(rgb.resize((320, 320), Image.Resampling.LANCZOS), dtype=np.float32)
        small /= max(1.0, float(small.max()))
        small -= np.array([.485, .456, .406], dtype=np.float32)
        small /= np.array([.229, .224, .225], dtype=np.float32)
        mask = session.run(None, {session.get_inputs()[0].name: small.transpose(2, 0, 1)[None]})[0][0, 0]
        mask = (mask - mask.min()) / max(float(np.ptp(mask)), 1e-6)
        alpha = Image.fromarray((mask * 255).astype('uint8')).resize(rgb.size, Image.Resampling.LANCZOS)
    source.putalpha(ImageChops.multiply(source.getchannel('A'), alpha))
    return source


def image_graph(s, filename=None):
    n = engine._node
    graph = {'58': n('SaveImage', images=['8', 0], filename_prefix='VideoGen/' + uuid.uuid4().hex)}
    if filename:
        graph['10'] = n('LoadImage', image=filename)
    if s['operation'] == 'upscale':
        graph['1'] = n('UpscaleModelLoader', model_name=Path(PACKS['realesrgan']).name)
        graph['8'] = n('ImageUpscaleWithModel', upscale_model=['1', 0], image=['10', 0])
    else:
        graph.update({
            '1': n('CheckpointLoaderSimple', ckpt_name=Path(PACKS[s['checkpoint']]).name),
            '6': n('CLIPTextEncode', text=s['prompt'], clip=['1', 1]),
            '7': n('CLIPTextEncode', text=s['negative'], clip=['1', 1]),
            '3': n('KSampler', model=['1', 0], positive=['6', 0], negative=['7', 0],
                   latent_image=['9', 0], seed=s['seed'], steps=s['steps'], cfg=float(s['guidance']),
                   sampler_name='dpmpp_2m', scheduler='karras', denoise=1.0),
            '8': n('VAEDecode', vae=['1', 2], samples=['3', 0]),
        })
        if filename:
            graph['9'] = n('VAEEncodeForInpaint', pixels=['10', 0], mask=['10', 1], vae=['1', 2], grow_mask_by=8)
        else:
            graph['9'] = n('EmptyLatentImage', width=s['width'], height=s['height'], batch_size=1)
    return graph


def _receive_image(client, graph, progress, cancel):
    token = uuid.uuid4().hex
    prefix = Path(graph['58']['inputs']['filename_prefix']).name
    sock = engine._open_progress(client, token)
    try:
        pipeline.checked(cancel)
        job = client.request('/prompt', {'prompt': graph, 'client_id': token}, timeout=60).get('prompt_id')
        if not job or not re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', job):
            raise RuntimeError('ComfyUI did not accept this image.')
        deadline, poll = time.monotonic() + 3600, 0
        while True:
            if cancel() or time.monotonic() >= deadline:
                with suppress(Exception):
                    client.interrupt(job)
                pipeline.checked(cancel)
                raise RuntimeError('Image rendering timed out. Try a smaller picture.')
            if time.monotonic() >= poll:
                record = client.request('/history/' + job, timeout=12).get(job)
                if record:
                    break
                poll = time.monotonic() + 1
            try:
                event = engine._event(sock)
            except ConnectionError:
                sock = None
                continue
            info = (event or {}).get('data') or {}
            if info.get('prompt_id') != job:
                continue
            if event['type'] == 'progress' and info.get('max'):
                progress(10 + 80 * info['value'] / info['max'], f"Rendering image · {info['value']} of {info['max']}")
            elif event['type'] in ('execution_success', 'execution_error', 'execution_interrupted'):
                poll = 0
    finally:
        if sock:
            with suppress(Exception):
                sock.close()
    if record.get('status', {}).get('status_str') == 'error':
        engine._output(record)  # Same structured execution errors for all Comfy jobs.
    for item in record.get('outputs', {}).get('58', {}).get('images', []):
        name = item.get('filename', '')
        if (item.get('type') == 'output' and item.get('subfolder') == 'VideoGen'
                and re.fullmatch(re.escape(prefix) + r'_\d+_?\.png', name)):
            query = urlencode(dict(filename=name, subfolder='VideoGen', type='output'))
            return _picture(io.BytesIO(client.request('/view?' + query, raw=True, timeout=120)))
    raise RuntimeError('ComfyUI returned no matching picture.')


def _render_image(app, s, source, mask_path, progress, cancel):
    op = s['operation']
    image = _picture(source) if source else None
    if op == 'cutout':
        progress(15, 'Separating the subject')
        return _remove_background(app, image, s, cancel)
    prepared, mask = None, None
    if op == 'upscale':
        out_size = tuple(v * s['scale'] for v in image.size)
        multiplier = 4 if s['method'] == 'realesrgan' else s['scale']
        if image.width * image.height * multiplier**2 > MAX_PIXELS:
            raise ValueError('The enlarged picture would exceed 40 megapixels. Select a smaller source.')
        if s['method'] == 'lanczos':
            progress(15, 'Enlarging and sharpening')
            larger = image.resize(out_size, Image.Resampling.LANCZOS)
            result = larger.convert('RGB').filter(ImageFilter.UnsharpMask(radius=1.5, percent=80, threshold=3))
            result.putalpha(larger.getchannel('A'))
            return result
        prepared = image.convert('RGB')
    elif op == 'inpaint':
        mask = _picture(mask_path).convert('L').resize(image.size, Image.Resampling.NEAREST)
        if not mask.getbbox():
            raise ValueError('Paint over the part of the image to replace.')
        edge = 768 if s['checkpoint'] == 'sd15' else 1280
        size = tuple(max(64, round(d * edge / max(image.size) / 8) * 8) for d in image.size)
        prepared = image.resize(size, Image.Resampling.LANCZOS)
        prepared.putalpha(ImageOps.invert(mask.resize(size, Image.Resampling.NEAREST)))
    progress(6, 'Preparing the local image model')
    client = engine._Client(app.engine_url)
    filename = None
    if prepared:
        with tempfile.TemporaryDirectory(dir=app.cache) as temp:
            png = Path(temp) / 'canvas.png'
            prepared.save(png)
            filename = client.upload(png)
    result = _receive_image(client, image_graph(s, filename), progress, cancel)
    if op == 'upscale':
        result = result.resize(out_size, Image.Resampling.LANCZOS)
        result.putalpha(image.getchannel('A').resize(out_size, Image.Resampling.LANCZOS))
    elif op == 'inpaint':
        # Preserve every unpainted pixel. Soften only on the inside of the mask.
        if s['feather']:
            mask = ImageChops.darker(mask, mask.filter(ImageFilter.GaussianBlur(s['feather'])))
        result = Image.composite(result.resize(image.size, Image.Resampling.LANCZOS), image, mask)
    return result


# Keep all text and paths separate from executable instructions.
_SAPI = r"""
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$reader = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    if ($env:VG_VOICE) { $reader.SelectVoice($env:VG_VOICE) }
    $reader.SetOutputToWaveFile($env:VG_OUTPUT)
    $reader.Speak([IO.File]::ReadAllText($env:VG_TEXT))
} finally { $reader.Dispose() }
"""
_LIST_SAPI = r"""
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$reader = New-Object System.Speech.Synthesis.SpeechSynthesizer
try { $reader.GetInstalledVoices() | ForEach-Object { if ($_.Enabled) { $_.VoiceInfo.Name } } }
finally { $reader.Dispose() }
"""


def _powershell(script):
    exe = Path(os.environ.get('SystemRoot', 'C:/Windows')) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    return [str(exe), '-NoProfile', '-NonInteractive', '-Command', script]


@lru_cache(maxsize=1)
def speakers():
    if sys.platform not in ('win32', 'darwin'):
        return []
    command = _powershell(_LIST_SAPI) if sys.platform == 'win32' else ['/usr/bin/say', '-v', '?']
    try:
        result = subprocess.run(command, capture_output=True, creationflags=pipeline.FLAGS, timeout=12, check=True)
    except (OSError, subprocess.SubprocessError):
        return []
    rows = result.stdout.decode('utf-8', 'replace').splitlines()
    if sys.platform == 'darwin':
        rows = [m[1] for row in rows if (m := re.match(r'^(.+?)\s+[a-zA-Z]{2,3}[_-][^\s]+\s+#', row))]
    return sorted({v.strip() for v in rows if v.strip() and not v.startswith('-')})


def _speak(tmp, s, cancel):
    script = tmp / 'narration.txt'
    script.write_text(s['prompt'], encoding='utf-8')
    env = os.environ.copy()
    if sys.platform == 'win32':
        recording = tmp / 'speech.wav'
        env.update(VG_VOICE=s['speaker'], VG_OUTPUT=str(recording), VG_TEXT=str(script))
        command = _powershell(_SAPI)
    elif sys.platform == 'darwin':
        recording = tmp / 'speech.aiff'
        command = ['/usr/bin/say', '-o', str(recording), '-f', str(script)]
        if s['speaker']:
            command.extend(['-v', s['speaker']])
    else:
        raise RuntimeError('System voices require Windows or macOS.')
    with subprocess.Popen(command, env=env, creationflags=pipeline.FLAGS, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as task:
        deadline = time.monotonic() + 300
        try:
            while task.poll() is None:
                pipeline.checked(cancel)
                if time.monotonic() > deadline:
                    raise RuntimeError('The system voice did not finish in five minutes. Try shorter text.')
                time.sleep(.15)
        finally:
            if task.poll() is None:
                task.kill()
                task.wait()
    if task.returncode or not recording.is_file() or recording.stat().st_size < 45:
        raise RuntimeError('Could not access that system voice. Choose the default voice or install one in system settings.')
    return recording


def _decode(source, wav, rate, channels, cancel, filters=''):
    args = [*pipeline.NOEXT, '-i', source, '-map', '0:a:0', '-vn']
    if filters:
        args += ['-af', filters]
    args += ['-ar', rate, '-ac', channels, '-c:a', 'pcm_s16le', '-map_metadata', '-1']
    pipeline.convert(args, wav, cancel, encode=False)


def _timecode(seconds):
    hours, ms = divmod(round(max(0, seconds) * 1000), 3600000)
    minutes, ms = divmod(ms, 60000)
    whole, ms = divmod(ms, 1000)
    return f'{hours:02}:{minutes:02}:{whole:02},{ms:03}'


def _segments(track):
    """Cut near a quiet run at the end of each Whisper context, with no dropped samples."""
    rate = track.getframerate()
    total = track.getnframes()
    while track.tell() < total:
        start = track.tell()
        frames = np.frombuffer(track.readframes(29 * rate), dtype='<i2').astype(np.float32) / 32768
        if track.tell() < total:
            window = rate // 8
            tail = frames[22 * rate:].reshape(-1, window)
            quiet = int(np.square(tail).mean(axis=1).argmin())
            end = 22 * rate + quiet * window + window // 2
            track.setpos(start + end)
            frames = frames[:end]
        yield start / rate, frames


def _phrases(piece, limit):
    """Split using measured word boundaries, retaining the original language's spacing."""
    words = piece.get('words') if limit else None
    if not words:
        if limit == 1:
            # Karaoke requires word boundaries. A full segment is not a timed word.
            return
        yield piece
        return
    group = []
    for word in words:
        group.append(word)
        if len(group) >= limit or word['word'].strip().endswith(('.', '?', '!', '。', '！', '？')):
            yield dict(text=''.join(w['word'] for w in group), start=group[0]['start'], end=word['end'])
            group = []
    if group:
        yield dict(text=''.join(w['word'] for w in group), start=group[0]['start'], end=group[-1]['end'])


def _transcribe(app, wav, s, target, progress, cancel):
    try:
        import whisper
    except ImportError as exc:
        raise RuntimeError('The Whisper runtime is missing. Install it in Settings and reopen the app.') from exc
    progress(7, 'Loading Whisper')
    recognizer = whisper.load_model(str(_pack(app, s['transcriber'])), device='cpu')
    task = 'translate' if s['translation'] == 'english' else 'transcribe'
    language = None if s['language'] == 'auto' else s['language']
    cues = []
    with wave.open(str(wav), 'rb') as source:
        duration = source.getnframes() / source.getframerate()
        for offset, samples in _segments(source):
            pipeline.checked(cancel)
            progress(10 + 85 * offset / duration, f'Listening · {_timecode(offset)[:-4]} of {_timecode(duration)[:-4]}')
            if len(samples) < 1600 or float(np.max(np.abs(samples))) < .002:
                continue
            limit = s.get('words', 0) if task == 'transcribe' else 0
            result = recognizer.transcribe(samples, language=language, task=task, fp16=False,
                                            **({'word_timestamps': True} if limit else {}),
                                            condition_on_previous_text=False, temperature=0.0, verbose=None)
            if not language and result.get('segments'):
                language = result.get('language')
            for piece in (row for seg in result.get('segments', []) for row in _phrases(seg, limit)):
                text = ' '.join(piece['text'].split()).replace('-->', '→')
                lo = max(offset, offset + piece['start'])
                hi = min(offset + len(samples) / 16000, offset + piece['end'])
                if text and hi - lo > .025:
                    cues.append(f'{len(cues) + 1}\n{_timecode(lo)} --> {_timecode(hi)}\n{text}\n')
    if not cues:
        raise ValueError('Whisper found no speech. Try a clearer recording or choose the language manually.')
    pipeline.checked(cancel)
    target.write_text('\n'.join(cues), encoding='utf-8')


# UVR-MDX-NET-Inst_HQ_3 predicts stereo complex instrumental spectra at 44.1 kHz.
_NFFT, _HOP, _FRAMES = 6144, 1024, 256
_BLOCK = (_FRAMES - 1) * _HOP


def _instrumental(session, stereo):
    window = np.hanning(_NFFT + 1)[:-1].astype(np.float32)
    pad = _NFFT // 2
    centered = np.pad(stereo, ((0, 0), (pad, pad)), mode='reflect')
    frames = np.lib.stride_tricks.sliding_window_view(centered, _NFFT, axis=1)[:, ::_HOP, :]
    bins = np.fft.rfft(frames * window, axis=-1)[:, :, :-1].transpose(0, 2, 1)
    data = np.stack((bins.real, bins.imag), axis=1).reshape(1, 4, pad, _FRAMES)
    prediction = session.run(None, {session.get_inputs()[0].name: np.ascontiguousarray(data, dtype='float32')})[0][0]
    spectrum = (prediction[::2] + 1j * prediction[1::2]).transpose(0, 2, 1)
    restored = np.fft.irfft(np.pad(spectrum, ((0, 0), (0, 0), (0, 1))), n=_NFFT, axis=-1)
    output = np.zeros_like(centered)
    weights = np.zeros(centered.shape[1], dtype=np.float32)
    for index in range(_FRAMES):
        span = slice(index * _HOP, index * _HOP + _NFFT)
        weights[span] += window**2
        output[:, span] += restored[:, index] * window
    return output[:, pad:-pad] / weights[None, pad:-pad]


def _isolate(app, mix, target, part, progress, cancel):
    """Stream overlapping context windows; memory use is independent of track length."""
    progress(6, 'Loading MDX')
    session = _session(app, 'mdx')
    pad, blend = 12 * _HOP, 4 * _HOP
    stride = _BLOCK - 2 * pad - blend
    ramp = np.linspace(0., 1., blend, dtype=np.float32)
    previous = None
    with wave.open(str(mix), 'rb') as source, wave.open(str(target), 'wb') as output:
        output.setparams(source.getparams())
        total = source.getnframes()
        for index in range(0, total, stride):
            pipeline.checked(cancel)
            progress(10 + 82 * index / total, f'Separating {part} · {int(100 * index / total)}%')
            source.setpos(max(0, index - pad))
            data = np.frombuffer(source.readframes(_BLOCK), dtype='<i2').reshape(-1, 2).T
            stereo = np.zeros((2, _BLOCK), dtype=np.float32)
            pos = pad if not index else 0
            length = min(data.shape[1], _BLOCK - pos)
            stereo[:, pos:pos+length] = data[:, :length] / 32768.0
            bed = _instrumental(session, stereo)
            result = (stereo - bed if part == 'vocals' else bed)[:, pad:-pad]
            if previous is not None:
                result[:, :blend] = ramp * result[:, :blend] + (1 - ramp) * previous
            previous = result[:, stride:].copy()
            pcm = result[:, :min(stride, total-index)].T
            output.writeframesraw((pcm * 32768).clip(-32768, 32767).astype('<i2').tobytes())


def _render_audio(app, s, source, reference, target, tmp, progress, cancel):
    op = s['operation']
    filters = ''
    if op == 'speak':
        progress(5, 'Reading the script with the system voice')
        source = _speak(tmp, s, cancel)
        filters = 'atempo=' + str(s['speed'] / 100)
    else:
        meta = pipeline.probe(source)
        if not meta['audio']:
            raise ValueError('Choose a recording that includes audio.')
        if meta['duration'] > 3600:
            raise ValueError('Split the recording into sections of one hour or less.')
    if op == 'captions':
        wav = tmp / 'speech.wav'
        _decode(source, wav, 16000, 1, cancel)
        return _transcribe(app, wav, s, target, progress, cancel)
    if reference:
        import voice
        progress(8, 'Preparing the authorized voice sample')
        guide, lead = tmp / 'reference.wav', tmp / 'lead.wav'
        _decode(reference, guide, 44100, 1, cancel, 'atrim=duration=10')
        _decode(source, lead, 44100, 1, cancel, filters)
        return voice.generate(app.engine_url, dict(s, reference=guide), lead, target,
                              pipeline.subprogress(progress, 10, 89), cancel)
    if op == 'stems':
        wav = tmp / 'mix.wav'
        _decode(source, wav, 44100, 2, cancel)
        source = tmp / 'part.wav'
        _isolate(app, wav, source, s['part'], progress, cancel)
    if op == 'clean':
        filters = f"highpass=f=70,afftdn=nr={s['reduction']}:tn=1,loudnorm=I=-16:TP=-1.5:LRA=11"
    progress(93 if op == 'stems' else 34, 'Encoding the audio')
    args = [*pipeline.NOEXT, '-i', source, '-map', '0:a:0', '-vn', '-map_metadata', '-1']
    if filters:
        args += ['-af', filters]
    pipeline.convert([*args, '-ar', 44100, '-c:a', 'libmp3lame', '-b:a', '256k'], target, cancel, encode=False)


def generate(app, s, target, progress, cancelled):
    import media
    pipeline.checked(cancelled)
    target = Path(target)
    if target.exists():
        raise FileExistsError('Choose an unused output name.')

    def resolve(role, allowed):
        files = s['assets'].get(role)
        return media.resolve(app, files[0], allowed) if files else None

    image = s['model'] == 'image'
    source = resolve('source', pipeline.IMG if image else AUDIO)
    progress(1, 'Opening the source' if source else 'Preparing the studio')
    with tempfile.TemporaryDirectory(dir=app.cache) as directory:
        tmp = Path(directory)
        result = tmp / ('result' + target.suffix)
        if image:
            picture = _render_image(app, s, source, resolve('mask', {'.png'}), progress, cancelled)
            pipeline.checked(cancelled)
            progress(97, 'Saving the picture')
            picture.save(result, format='PNG')
        else:
            _render_audio(app, s, source, resolve('reference', AUDIO), result, tmp, progress, cancelled)
        pipeline.checked(cancelled)
        target.parent.mkdir(parents=True, exist_ok=True)
        result.replace(target)
    progress(100, 'Saved')

