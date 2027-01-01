"""Bounded, frame-at-a-time Real-ESRGAN exports for the Resize tool."""
from __future__ import annotations

from contextlib import suppress
from fractions import Fraction
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile

from PIL import Image

import creative
import engine
import media
import pipeline


MAX_SECONDS = 12
MAX_RATE = 30
# Restrict user media to the containers accepted by the video importer.
INPUT = [*pipeline.NOEXT, '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi']


def _inspect(app, settings):
    if not app.available.get('realesrgan'):
        raise ValueError('Install Real-ESRGAN in Models or choose Lanczos.')
    source = media.files(app, settings)['source'][0]
    fields = ('stream=codec_name,codec_type,width,height,duration,avg_frame_rate:'
              'stream_side_data=rotation:stream_tags=rotate:stream_disposition=attached_pic:format=duration')
    cmd = [pipeline.app_path('ffprobe'), '-v', 'error', *INPUT, '-show_entries', fields,
           '-of', 'json', str(source)]
    result = subprocess.run(cmd, capture_output=True, timeout=25, creationflags=pipeline.FLAGS)
    if result.returncode:
        raise ValueError('Choose a readable MP4, MOV, MKV, WebM or AVI clip.')
    info = json.loads(result.stdout)
    streams = info.get('streams', [])
    video = next((s for s in streams if s.get('codec_type') == 'video'
                  and not s.get('disposition', {}).get('attached_pic')), {})
    audio = next((s.get('codec_name') for s in streams if s.get('codec_type') == 'audio'), None)
    w, h = video.get('width', 0), video.get('height', 0)
    if min(w, h) < 16 or max(w, h) > 1920 or w * h > 1920 * 1080:
        raise ValueError('For AI resize, choose a video up to 1080p. Use Lanczos for larger originals.')
    rotation = next((d['rotation'] for d in video.get('side_data_list', []) if 'rotation' in d),
                    video.get('tags', {}).get('rotate', 0))
    if abs(float(rotation) % 180 - 90) < 1:
        w, h = h, w
    seconds = float(video.get('duration') or info.get('format', {}).get('duration') or 0)
    if not 0 < seconds <= MAX_SECONDS:
        raise ValueError('AI resize needs a clip up to 12 seconds. Trim it in Timeline or use Lanczos.')
    try:
        rate = Fraction(video.get('avg_frame_rate', '0/0')).limit_denominator(1001)
    except (ValueError, ZeroDivisionError):
        rate = Fraction(24)
    rate = min(Fraction(MAX_RATE), rate) if rate >= 1 else Fraction(24)
    shape = settings['ratio']
    if shape == 'auto':
        shape = 'square' if .93 < w / h < 1.07 else 'tall' if w < h else 'wide'
    return source, seconds, rate, audio, (w, h), pipeline.dims(settings['export'], shape)


def configure(app, settings, payload):
    method = payload.get('method', 'lanczos')
    if method not in ('lanczos', 'realesrgan'):
        raise ValueError('Choose Lanczos or Real-ESRGAN.')
    if method == 'realesrgan':
        _inspect(app, settings)
    settings['method'] = method


def _enhance(client, cache, path, image, size, fit, cancel):
    """Reuse Image studio's audited transport, then discard only this frame's files."""
    image.save(path, compress_level=1)
    pipeline.checked(cancel)
    name = client.upload(path)
    graph = creative.image_graph({'operation': 'upscale'}, name)
    prefix = Path(graph['58']['inputs']['filename_prefix']).name
    # Scale on the engine before saving. Avoid sending a 33 MP image through
    # the loopback connection for each HD input frame.
    w, h = size
    if fit:
        factor = min(w / image.width, h / image.height)
        w, h = round(image.width * factor), round(image.height * factor)
    graph['11'] = engine._node('ImageScale', image=['8', 0], upscale_method='lanczos',
                               width=w, height=h, crop='disabled' if fit else 'center')
    graph['58']['inputs']['images'] = ['11', 0]
    try:
        result = creative._receive_image(client, graph, lambda *_: None, cancel)
        if result.size != (w, h):
            raise RuntimeError('The AI engine returned an unexpected frame size.')
        if result.size == size:
            return result.convert('RGB')
        frame = Image.new('RGB', size, 'black')
        frame.paste(result, ((size[0] - w) // 2, (size[1] - h) // 2))
        return frame
    finally:
        inputs = cache / 'ComfyInputs'
        outputs = cache / 'ComfyOutputs' / 'VideoGen'
        with suppress(OSError):
            if re.fullmatch(r'vg_[0-9a-f]{32}\.png', name) and inputs.resolve().is_relative_to(cache.resolve()):
                (inputs / name).unlink(missing_ok=True)
            if re.fullmatch('[0-9a-f]{32}', prefix) and outputs.resolve().is_relative_to(cache.resolve()):
                for file in outputs.glob(prefix + '_*.png'):
                    if re.fullmatch(prefix + r'_\d+_?\.png', file.name):
                        file.unlink(missing_ok=True)


def generate(app, settings, target, progress, cancel):
    import av

    pipeline.checked(cancel)
    source, seconds, rate, audio, original, size = _inspect(app, settings)
    expected = max(1, round(seconds * rate))
    frame_limit = math.ceil(MAX_SECONDS * rate)
    client = engine._Client(app.engine_url)
    with tempfile.TemporaryDirectory(dir=app.cache) as directory:
        tmp = Path(directory)
        prepared, encoded = tmp / 'source.mkv', tmp / 'video.mp4'
        progress(3, 'Preparing frames for Real-ESRGAN')
        # FFmpeg handles phone rotation and irregular timestamps. The lossless
        # intermediate keeps decoding and cancellation independent of inference.
        pipeline.convert([*INPUT, '-i', source, '-map', '0:V:0', '-t', str(seconds),
                          '-vf', f'fps={rate}', '-frames:v', frame_limit, '-c:v', 'ffv1',
                          '-pix_fmt', 'yuv420p', '-map_metadata', '-1'], prepared, cancel, encode=False)
        count = 0
        with av.open(str(prepared)) as frames, av.open(str(encoded), 'w') as output:
            stream = output.add_stream('libx264', rate=rate, options={'crf': '17', 'preset': 'veryfast'})
            stream.width, stream.height = size
            stream.pix_fmt = 'yuv420p'
            for frame in frames.decode(video=0):
                pipeline.checked(cancel)
                if (frame.width, frame.height) != original or count >= frame_limit:
                    raise ValueError('This clip changed dimensions or length. Export it with Lanczos first.')
                progress(5 + 89 * min(1, count / expected), f'Real-ESRGAN · Frame {count + 1} of {max(expected, count + 1)}')
                image = _enhance(client, app.cache, tmp / 'frame.png', frame.to_image(), size,
                                 settings['fit'] == 'fit', cancel)
                pipeline.checked(cancel)
                rendered = av.VideoFrame.from_image(image)
                rendered.pts = count
                output.mux(stream.encode(rendered))
                count += 1
            if not count:
                raise ValueError('No frames found. Choose a longer clip or use Lanczos.')
            output.mux(stream.encode())
        progress(96, 'Finishing MP4 and restoring audio')
        codec = ['-c:a', 'copy'] if audio == 'aac' else pipeline.AC
        pipeline.convert(['-i', encoded, *INPUT, '-i', source, '-map', '0:v:0', '-map', '1:a:0?',
                          '-c:v', 'copy', *codec, '-t', f'{count / float(rate):.6f}', '-movflags', '+faststart',
                          '-map_metadata', '-1'], target, cancel, encode=False)
        pipeline.checked(cancel)
        progress(100, 'Export complete')
