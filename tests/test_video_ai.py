"""Real FFmpeg, PyAV and graph construction. Only the local Comfy engine is simulated."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import engine
import media
import pipeline
import video_ai


def ff(*args):
    return subprocess.run([pipeline.app_path('ffmpeg'), '-hide_banner', '-loglevel', 'error',
                           '-nostdin', *map(str, args)], check=True, capture_output=True,
                          creationflags=pipeline.FLAGS, timeout=60).stdout


class Engine:
    def __init__(self, root):
        self.root = root
        self.inputs = root / 'ComfyInputs'
        self.outputs = root / 'ComfyOutputs' / 'VideoGen'
        for path in [self.inputs, self.outputs]:
            path.mkdir(parents=True)
        self.graphs = []

    def upload(self, path):
        name = f'vg_{uuid4().hex}.png'
        shutil.copyfile(path, self.inputs / name)
        return name

    def request(self, url, data=None, **kwargs):
        if url == '/prompt':
            graph = data['prompt']
            self.graphs.append(graph)
            desc = graph['11']['inputs']
            self.out = self.root / 'ComfyOutputs' / (graph['58']['inputs']['filename_prefix'] + '_00001_.png')
            with Image.open(self.inputs / graph['10']['inputs']['image']) as im:
                if im.getpixel((im.width // 2, im.height // 2))[0] < 180:
                    raise AssertionError('Source frame was not red.')
            Image.new('RGB', (desc['width'], desc['height']), 'blue').save(self.out)
            return {'prompt_id': 'current'}
        if url == '/history/current':
            image = dict(type='output', filename=self.out.name, subfolder='VideoGen')
            return {'current': {'outputs': {'58': {'images': [image]}}}}
        if url.startswith('/view?'):
            return self.out.read_bytes()
        raise AssertionError('Unexpected request ' + url)


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'requires FFmpeg')
class VideoAI(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "My library [tests], café"
        self.app = SimpleNamespace(inputs=self.root, cache=self.root / 'cache', engine_url='local',
                                   available={'realesrgan': True, 'edit': True})
        self.fake = Engine(self.app.cache)
        self.source = self.root / 'Assets' / ('a' * 32 + '.mp4')
        self.source.parent.mkdir()
        self.output = self.root / 'finished.mp4'
        self.payload = dict(model='edit', export='720', method='realesrgan',
                            assets={'source': [dict(id=self.source.name, name='Test.mp4')]})

    def movie(self, rate=4, duration=1, audio=True):
        sound = ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-c:a', 'aac'] if audio else []
        ff('-f', 'lavfi', '-i', f'color=red:s=160x90:r={rate}', *sound, '-t', duration,
           '-c:v', 'libx264', '-pix_fmt', 'yuv420p', self.source)

    def configure(self):
        settings, ext = media.settings(self.app, self.payload)
        self.assertEqual(ext, '.mp4')
        video_ai.configure(self.app, settings, self.payload)
        return settings

    def render(self, cancel=lambda: False):
        progress = []
        with patch.object(engine, '_Client', return_value=self.fake), patch.object(engine, '_open_progress', return_value=None):
            video_ai.generate(self.app, self.configure(), self.output, lambda p, _: progress.append(p), cancel)
        self.assertEqual(progress[-1], 100)
        self.assertEqual(progress, sorted(progress))
        self.assertFalse(any(f.is_file() for f in self.app.cache.rglob('*')))
        return pipeline.probe(self.output)

    def test_method_and_input_validation(self):
        self.movie()
        self.app.available['realesrgan'] = False
        with self.assertRaisesRegex(ValueError, 'Models'):
            self.configure()
        self.payload.pop('method')
        self.assertEqual(self.configure()['method'], 'lanczos')
        self.payload['method'] = 'model.pth'
        with self.assertRaises(ValueError):
            self.configure()
        self.payload['assets']['source'][0]['id'] = '../clip.mp4'
        with self.assertRaises(ValueError):
            self.configure()

    def test_rejects_long_clip(self):
        self.movie(rate=1, duration=13, audio=False)
        with self.assertRaisesRegex(ValueError, '12 seconds'):
            self.configure()

    def test_rejects_large_frame(self):
        ff('-f', 'lavfi', '-i', 'color=black:s=2048x1152:r=1', '-frames:v', 1,
           '-c:v', 'libx264', self.source)
        with self.assertRaisesRegex(ValueError, '1080p'):
            self.configure()

    def test_graph_and_soundtrack(self):
        self.movie()
        self.payload['ratio'] = 'square'
        info = self.render()
        self.assertEqual((info['width'], info['height'], info['audio']), (720, 720, True))
        self.assertAlmostEqual(info['duration'], 1, delta=.02)
        self.assertEqual(len(self.fake.graphs), 4)
        graph = self.fake.graphs[0]
        self.assertEqual(graph['1']['inputs']['model_name'], 'RealESRGAN_x4plus.pth')
        self.assertEqual(graph['8']['class_type'], 'ImageUpscaleWithModel')
        self.assertEqual(graph['11']['inputs']['image'], ['8', 0])
        self.assertEqual(graph['58']['inputs']['images'], ['11', 0])
        pixels = ff('-i', self.output, '-vf', 'scale=4:4', '-frames:v', 1, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1')
        self.assertGreater(pixels[3 * 8 + 2], 170)  # Enhanced center is blue.
        self.assertLess(pixels[2], 90)             # Black bar above it.
        def aac(movie):
            return ff('-i', movie, '-map', '0:a', '-c:a', 'copy', '-f', 'adts', 'pipe:1')
        self.assertEqual(aac(self.output), aac(self.source))

    def test_60fps_silent_clip_and_fill(self):
        self.movie(rate=60, duration=.1, audio=False)
        self.payload.update(ratio='tall', fit='fill')
        info = self.render()
        self.assertEqual((info['width'], info['height'], info['audio']), (720, 1280, False))
        self.assertAlmostEqual(info['duration'], .1, delta=.02)
        self.assertEqual(len(self.fake.graphs), 3)
        self.assertEqual(self.fake.graphs[0]['11']['inputs']['crop'], 'center')

    def test_phone_rotation_and_fractional_rate(self):
        self.movie(rate='24000/1001', duration=.125, audio=False)
        original = self.root / 'original.mp4'
        self.source.rename(original)
        try:
            ff('-display_rotation:v:0', '90', '-i', original, '-c', 'copy', self.source)
        except subprocess.CalledProcessError:
            # Earlier FFmpeg builds use the rotate metadata tag.
            ff('-i', original, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', self.source)
        self.assertEqual(pipeline.probe(self.source)['height'], 160)
        info = self.render()
        self.assertEqual((info['width'], info['height']), (720, 1280))
        self.assertAlmostEqual(info['duration'], 3 * 1001 / 24000, delta=.001)
        self.assertEqual(len(self.fake.graphs), 3)

    def test_cancel_keeps_unrelated_files(self):
        self.movie()
        unrelated = self.fake.outputs / ('f' * 32 + '_00001_.png')
        unrelated.write_bytes(b'Unrelated job')
        with self.assertRaises(engine.Cancelled):
            self.render(lambda: bool(self.fake.graphs))
        self.assertFalse(self.output.exists())
        self.assertTrue(self.source.is_file())
        self.assertEqual([p for p in self.app.cache.rglob('*') if p.is_file()], [unrelated])


if __name__ == '__main__':
    unittest.main()
