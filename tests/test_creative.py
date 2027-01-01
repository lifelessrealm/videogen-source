"""Synthetic local checks. Network, microphone and AI model weights are unnecessary."""
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

import numpy as np
from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import creative
import engine
import pipeline


class CreativeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.files = root / 'Assets'
        self.files.mkdir()
        self.app = SimpleNamespace(root=root, inputs=root, cache=root, engine_url='http://127.0.0.1:8080',
                                   models=SimpleNamespace(find=lambda x: self.file),
                                   available=dict.fromkeys([*creative.PACKS, 'voice'], True))
        self.file = self.files / ('a' * 32 + '.png')
        self.payload = dict(model='image', assets={'source': [self.asset(self.file)]})
        pixels = Image.new('RGB', (128, 128), 'white')
        pixels.paste('purple', (10, 10, 90, 90))
        pixels.save(self.file)
        self.audio = self.files / ('f' * 32 + '.wav')
        with wave.open(str(self.audio), 'wb') as stream:
            stream.setparams((1, 2, 16000, 0, 'NONE', ''))
            stream.writeframes(np.random.default_rng(0).integers(-2048, 2048, size=32000, dtype='<i2').tobytes())

    def asset(self, path):
        return dict(name=path.name, id=path.name)

    def audio_job(self, operation, **kw):
        return dict(model='narrate', operation=operation, assets={'source': [self.asset(self.audio)]}, **kw)

    def render(self, payload, name='test'):
        s, ext = creative.settings(self.app, payload)
        output = self.app.root / (name + ext)
        creative.generate(self.app, s, output, lambda *args: None, lambda: False)
        return output

    def test_inputs_and_profiles(self):
        for payload in [
            dict(self.payload, operation='inpaint', prompt='Tree'),
            dict(self.payload, operation='cutout', assets=None),
            dict(self.payload, operation='upscale', assets={'source': [{'id': '../123.png', 'name': 'x'}]}),
            dict(self.payload, operation='upscale', scale=3),
            dict(self.payload, operation='generate', prompt='x', checkpoint='../model'),
            dict(self.payload, operation='generate', prompt='x', steps=True),
            self.audio_job('clean', reduction=2000),
            self.audio_job('captions', language='anything'),
            self.audio_job('stems', part='other'),
        ]:
            with self.assertRaises(ValueError):
                creative.settings(self.app, payload)
        p = self.audio_job('convert')
        p['assets']['reference'] = [self.asset(self.audio)]
        with self.assertRaisesRegex(ValueError, 'authorized'):
            creative.settings(self.app, p)
        s, ext = creative.settings(self.app, dict(p, authorized=True))
        self.assertEqual(ext, '.mp3')
        self.assertTrue(s['useProfile'])
        self.app.available['voice'] = False
        with self.assertRaisesRegex(ValueError, 'Install'):
            creative.settings(self.app, dict(p, authorized=True))

    def test_solid_cutout_and_enlarge(self):
        with Image.open(self.render(dict(self.payload, operation='cutout', method='color'))) as img:
            self.assertEqual(img.getpixel((0, 0))[3], 0)
            self.assertEqual(img.getpixel((40, 40))[3], 255)
        with Image.open(self.render(dict(self.payload, operation='upscale'), 'larger')) as img:
            self.assertEqual(img.size, (256, 256))
        with Image.open(self.file) as img:
            self.assertEqual(img.size, (128, 128))

    def test_comfy_settings_and_inpaint(self):
        s, ext = creative.settings(self.app, dict(model='image', operation='generate', prompt='Scene',
                                                   checkpoint='sdxl', ratio='wide', seed=125))
        graph = creative.image_graph(s)
        self.assertEqual(graph['9']['inputs']['width'], 1344)
        self.assertEqual(graph['3']['inputs']['seed'], 125)
        self.assertEqual(graph['1']['inputs']['ckpt_name'], 'sdxl.safetensors')
        mask = self.files / ('c' * 32 + '.png')
        selected = Image.new('L', (128, 128))
        selected.paste(255, (30, 30, 75, 75))
        selected.save(mask)
        self.payload['assets']['mask'] = [self.asset(mask)]
        payload = dict(self.payload, operation='inpaint', prompt='Blue', feather=0)
        with patch.object(engine._Client, 'upload', return_value='vg_test.png'), \
             patch.object(creative, '_receive_image', return_value=Image.new('RGBA', (128, 128), 'blue')) as receive:
            out = self.render(payload)
        self.assertEqual(receive.call_args.args[1]['9']['class_type'], 'VAEEncodeForInpaint')
        with Image.open(out) as image:
            self.assertEqual(image.getpixel((8, 8)), (255, 255, 255, 255))
            self.assertEqual(image.getpixel((40, 40)), (0, 0, 255, 255))

    def test_comfy_download_is_scoped_to_this_job(self):
        graph = creative.image_graph(dict(operation='upscale'), 'source.png')
        self.assertEqual(graph['8']['class_type'], 'ImageUpscaleWithModel')
        prefix = Path(graph['58']['inputs']['filename_prefix']).name
        item = dict(filename=prefix + '_00001_.png', type='output', subfolder='VideoGen')

        def request(path, *args, **kw):
            if path == '/prompt':
                return {'prompt_id': 'job-1'}
            if path == '/history/job-1':
                return {'job-1': {'outputs': {'58': {'images': [item]}}}}
            self.assertIn('/view?filename=' + prefix, path)
            self.assertTrue(kw['raw'])
            return self.file.read_bytes()

        client = SimpleNamespace(request=request)
        with patch.object(engine, '_open_progress', return_value=None):
            image = creative._receive_image(client, graph, None, lambda: False)
            self.assertEqual(image.size, (128, 128))
            item['filename'] = '../outside.png'
            with self.assertRaisesRegex(RuntimeError, 'matching picture'):
                creative._receive_image(client, graph, None, lambda: False)

    def test_mask_and_cancel(self):
        s, ext = creative.settings(self.app, dict(self.payload, operation='upscale'))
        target = self.app.root / ('stop' + ext)
        with self.assertRaises(engine.Cancelled):
            creative.generate(self.app, s, target, None, lambda: True)
        self.assertFalse(target.exists())

    def test_onnx_cutout(self):
        def segment(_, batch):
            self.assertEqual(batch['x'].shape, (1, 3, 320, 320))
            arr = np.zeros((1, 1, 320, 320))
            arr[:, :, 60:260, 60:260] = 1
            return [arr]

        model = SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name='x')], run=segment)
        with patch.object(creative, '_session', return_value=model):
            with Image.open(self.render(dict(self.payload, operation='cutout'))) as img:
                self.assertEqual(img.getpixel((0, 0))[3], 0)
                self.assertEqual(img.getpixel((64, 64))[3], 255)

    def test_overlap_audio_transform(self):
        def predict(_, batch):
            self.assertEqual(batch['x'].shape, (1, 4, 3072, 256))
            return [batch['x']]

        model = SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name='x')], run=predict)
        samples = np.zeros((2, creative._BLOCK), np.float32)
        samples[:, 8000:11000] = .7
        predicted = creative._instrumental(model, samples)
        self.assertLess(float(np.max(np.abs(predicted - samples))), .001)

    @unittest.skipUnless(creative.available()['narrate'], 'Needs FFmpeg')
    def test_audio_and_subtitles(self):
        for op in ('record', 'clean'):
            output = self.render(self.audio_job(op), op)
            self.assertTrue(pipeline.probe(output)['audio'])
        calls = []

        def transcribe(samples, **opts):
            calls.append(opts['task'])
            return {'segments': [{'start': 0, 'end': 1.275, 'text': ' Hello  world.'}]}

        mocked = SimpleNamespace(load_model=lambda *a, **kw: SimpleNamespace(transcribe=transcribe))
        with patch.dict(sys.modules, whisper=mocked):
            result = self.render(self.audio_job('captions', translation='english'))
            self.assertEqual(calls, ['translate'])
            self.assertEqual(result.read_text(encoding='utf-8'),
                             '1\n00:00:00,000 --> 00:00:01,275\nHello world.\n')
        self.assertEqual(creative._timecode(3661.25), '01:01:01,250')

    @unittest.skipUnless(creative.available()['narrate'], 'Needs FFmpeg')
    def test_stem_selection(self):
        model = SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name='x')],
                                run=lambda _, batch: [np.zeros_like(batch['x'])])
        with patch.object(creative, '_session', return_value=model):
            output = self.render(self.audio_job('stems'))
            self.assertAlmostEqual(pipeline.probe(output)['duration'], 2, delta=.1)

    def test_caption_chunks_keep_sample_timing(self):
        rate = 16000
        samples = np.random.default_rng(5).integers(-32768, 32767, 73 * rate + 151, dtype='<i2')
        samples[24*rate:25*rate] = 0
        with wave.open(str(self.audio), 'wb') as stream:
            stream.setparams((1, 2, rate, 0, 'NONE', ''))
            stream.writeframes(samples.tobytes())
        with wave.open(str(self.audio), 'rb') as stream:
            cursor = 0
            for offset, frames in creative._segments(stream):
                self.assertEqual(cursor, round(offset * rate))
                np.testing.assert_array_equal(frames * 32768, samples[cursor:cursor + len(frames)])
                cursor += len(frames)
        self.assertEqual(cursor, len(samples))

    def test_missing_weights(self):
        self.app.available.clear()
        for p in (dict(self.payload, operation='generate', prompt='test'), self.audio_job('stems'),
                  self.audio_job('captions'), dict(self.payload, operation='upscale', method='realesrgan')):
            with self.assertRaisesRegex(ValueError, 'Install'):
                creative.settings(self.app, p)


if __name__ == '__main__':
    unittest.main()
