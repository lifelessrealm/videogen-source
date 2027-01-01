"""No model downloads, sockets or inference. FFmpeg checks use synthetic tones."""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import wave

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import creative
import engine
import media
import model_manager as mm
import music
import music_studio as studio
import pipeline
import runtimes
import voice

import test_server as api

try:
    import av
except ImportError:
    av = None


def tone(path, seconds, hz=220):
    t = np.arange(round(48000 * seconds), dtype=np.float64) / 48000
    y = np.rint(5000 * np.sin(2 * np.pi * hz * t)).astype('<i2')
    with wave.open(str(path), 'wb') as output:
        output.setparams((2, 2, 48000, 0, 'NONE', 'NONE'))
        output.writeframes(np.repeat(y, 2).tobytes())


def channel(path):
    raw = subprocess.run([pipeline.app_path('ffmpeg'), '-nostdin', '-v', 'error', '-i', path,
                          '-map', '0:a:0', '-ar', '48000', '-ac', '1', '-f', 'f32le', '-'],
                         check=True, capture_output=True, timeout=15, creationflags=pipeline.FLAGS)
    return np.frombuffer(raw.stdout, '<f4')


class MusicStudio(unittest.TestCase):
    request = api.StudioTests.request

    def setUp(self):
        api.StudioTests.setUp(self)
        self.app.available.update(dict.fromkeys(['music', 'edit', 'mdx', 'voice', *mm.MUSIC_MODELS], True))
        self.asset = dict(id='b' * 32 + '.wav', name='synthetic.wav')
        self.source = self.app.inputs / 'Assets' / self.asset['id']
        self.source.parent.mkdir(parents=True, exist_ok=True)
        tone(self.source, 2)
        self.mix = dict(model='music', musicOperation='remix', assets=dict(source=[self.asset]))

    def song(self, **params):
        return media.settings(self.app, dict(model='music', prompt='Ambient', seed=44, **params))[0]

    def test_performance_structure_and_idempotent_queue(self):
        s = self.song(sections=[dict(type='Intro'), dict(type='Verse', lyrics='First', vocalStyle='male'),
                                dict(type='Chorus', lyrics='Hook', delivery='powerful', direction='open'),
                                dict(type='Bridge', vocalStyle='female', lyrics='Bridge'), dict(type='Chorus', repeat=2)],
                      vocalStyle='duet', delivery='melodic')
        self.assertEqual(self.song(sections=s['sections'], vocalStyle='duet', delivery='melodic'),
                         media.settings(self.app, s)[0])
        arr = studio.arrangement(s)
        self.assertIn('duet', arr['prompt'])
        self.assertIn('melodic', arr['prompt'])
        self.assertEqual(arr['lyrics'].count('Hook'), 3)
        self.assertIn('[Intro - instrumental]', arr['lyrics'])
        self.assertIn('[Verse - male vocal]', arr['lyrics'])
        self.assertIn('[Chorus - powerful, open]', arr['lyrics'])
        self.assertIn('[Bridge - female vocal]', arr['lyrics'])
        self.assertEqual(music.build_graph(arr)['6']['inputs']['lyrics'], arr['lyrics'])
        instrumental = music.build_graph(studio.arrangement(self.song(sections=[dict(type='Solo')])))
        self.assertEqual(instrumental['6']['inputs']['language'], 'unknown')
        self.assertIn('[Solo - instrumental]', instrumental['6']['inputs']['lyrics'])

    def test_unsupported_or_unsafe_settings(self):
        for change in (dict(format='../wav'), dict(musicModel='unverified'), dict(musicMode='wrong'),
                       dict(masterGain='5;unsafe'), dict(leadGain=float('nan')), dict(fadeOut=True),
                       dict(stem='unknown'), dict(crossfade=3.1), dict(effect='[out]'), dict(take=5),
                       dict(leadPan=True), dict(bedPan=-101), dict(bassPan=20), dict(otherPan=101),
                       dict(eqLow=13), dict(eqMid=-13), dict(eqHigh='unsafe'), dict(reverb=-1), dict(compression=101),
                       dict(musicOperation='replace'), dict(musicOperation='extend'), dict(musicOperation='remix'),
                       dict(sections=[{}]*25), dict(sections=[dict(type='Verse', repeat=0)]),
                       dict(sections=[dict(direction='[]')]), dict(sections=[dict(lyrics='x'*1800, repeat=4)]),
                       dict(vocalStyle='instrumental', lyrics='words'), dict(assets={'source':[self.asset]*2}),
                       dict(assets={'source':[dict(self.asset, id='../source.wav')]}),
                       dict(assets={'reference':[self.asset]}, authorized=1)):
            with self.subTest(change=tuple(change)), self.assertRaises((ValueError, TypeError)):
                self.song(**change)
        assistant = dict(model='music', prompt='Original', assets=dict(reference=[self.asset]))
        for auth in (False, 'true', None, 1):
            self.assertEqual(self.request('/api/render', dict(assistant, authorized=auth))[0], 400)
        self.assertFalse(self.app.jobs)

    def test_offline_pack_requirements(self):
        for key, args in [('mdx', dict(stem='vocals')), ('mdx', dict(bedGain=-4)),
                          ('voice', dict(assets=dict(reference=[self.asset]), authorized=True)),
                          ('music_base', dict(musicModel='music_base'))]:
            with self.subTest(key=key), patch.dict(self.app.available, {key:False}), self.assertRaises(ValueError):
                self.song(**args)
        self.app.available['music'] = False
        self.assertEqual(studio.settings(self.app, self.mix)[0]['musicModel'], 'edit')

    def test_model_manifest_graph_and_lossless_save(self):
        self.assertEqual(len(mm.MUSIC_MODELS), 4)
        for key, pack in mm.MUSIC_MODELS.items():
            artifact, = pack.files
            self.assertIn(key, runtimes._COMFY)
            self.assertEqual(pack.requires, ('music',))
            self.assertRegex(artifact.url, r'^https://huggingface\.co/Comfy-Org/ACE-Step-1\.5/resolve/[a-f0-9]{40}/split_files/')
            self.assertTrue(artifact.url.endswith('/'+artifact.path))
            graph = music.build_graph(self.song(musicModel=key), 'reference.wav', 'flac')
            self.assertEqual(graph['4']['class_type'], 'UNETLoader')
            self.assertEqual(graph['4']['inputs']['unet_name'], Path(artifact.path).name)
            self.assertEqual(graph['2']['inputs']['model'], ['4', 0])
            self.assertEqual(graph['6']['inputs']['clip'], ['1', 1])
            self.assertEqual(graph['8']['inputs']['vae'], ['1', 2])
            self.assertEqual(graph['3']['inputs']['steps'], 8 if key == 'music_xl' else 50)
            self.assertEqual(graph['58']['inputs']['format'], 'flac')
            self.assertNotIn('format.quality', graph['58']['inputs'])
        with self.assertRaises(ValueError):
            music.build_graph(dict(prompt='Original', musicModel='../other'))

    def test_shared_checkpoint_cannot_be_removed_while_variants_are_installed(self):
        def pack(name, data, requires):
            path = 'checkpoints/'+name+'.safetensors'
            item = mm.Artifact(path, 'https://huggingface.co/fixture/model/resolve/main/'+path,
                               len(data), hashlib.sha256(data).hexdigest())
            return mm.Pack(name, 'Audio', '', (item,), requires=requires)

        catalog = dict(music=pack('base', b'main', ()), music_xl=pack('xl', b'variant', ('music',)))
        with patch.object(mm, 'CATALOG', catalog):
            m = mm.Manager(self.root)
            m.opener = Mock()
            parts = []
            for data in (b'main', b'variant'):
                part = io.BytesIO(data)
                part.status, part.headers = 200, {'Content-Length': str(len(data))}
                parts.append(part)
            m.opener.open.side_effect = parts
            m.post(dict(action='install', ids=['music_xl']))
            m.thread.join(5)
            self.assertEqual(m.transfer['status'], 'done', m.transfer)
            self.assertTrue(all(m.available().values()))
            base, xl = m.state()['packs']
            self.assertIsNone(base['removal'])
            self.assertIn('first', base['protection'])
            self.assertIsNotNone(xl['removal'])

    @unittest.skipUnless(av, 'Needs portable PyAV')
    def test_flac_transport_and_response_validation(self):
        data = io.BytesIO()
        with av.open(data, 'w', format='flac') as output:
            stream = output.add_stream('flac', rate=48000, layout='stereo')
            for i in range(10):
                frame = av.AudioFrame(format='s16', layout='stereo', samples=48000)
                frame.sample_rate = 48000
                frame.pts = i*48000
                for plane in frame.planes:
                    plane.update(bytes(plane.buffer_size))
                output.mux(stream.encode(frame))
            output.mux(stream.encode(None))
        graph = {}

        def request(route, payload=None, **kwargs):
            if route == '/api/prompt':
                graph.update(payload['prompt'])
                return dict(prompt_id='local')
            if route == '/api/history/local':
                filename = Path(graph['58']['inputs']['filename_prefix']).name + '_00001.flac'
                return {'local':{'outputs':{'58':{'audio':[dict(filename=filename, type='output', subfolder='VideoGen')]}}}}
            self.assertTrue(route.startswith('/api/view?filename=') and '.flac' in route)
            return data.getvalue()

        target = self.root/'render.flac'
        self.app.engine_url = 'http://127.0.0.1:8189'
        with patch.object(engine._Client,'request',side_effect=request), patch.object(engine,'_open_progress',return_value=None):
            media.run(self.app, self.song(duration=10, musicModel='music_xl', format='flac'), target, Mock(), lambda:False)
        self.assertEqual(target.read_bytes(), data.getvalue())
        self.assertIn('4', graph)
        with self.assertRaises(RuntimeError):
            music._output({'outputs':{'58':{'audio':[dict(filename='demo_0001.mp3', type='output', subfolder='VideoGen')]}}}, 'demo', 'flac')

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs local FFmpeg')
    def test_master_render_and_worker_remix_without_engine(self):
        original = self.source.read_bytes()
        for fmt, effect in [('wav','warm'), ('flac','punch'), ('mp3','space')]:
            args = dict(self.mix, format=fmt, effect=effect, fadeIn=.2, fadeOut=.25, loudness='stream')
            key = self.app.add(args)
            self.app.start_comfy = True
            with patch.object(self.app.stop, 'wait', side_effect=[False, True]), patch.object(self.app,'ensure_engine') as start:
                self.app.worker()
                start.assert_not_called()
            job = self.app.find(key)
            self.assertEqual(job['status'], 'done', job['message'])
            path = self.app.file(job)
            self.assertEqual(path.suffix, '.'+fmt)
            self.assertEqual(path.parent, self.root/'Music')
            self.assertEqual(self.request('/media/'+key)[2]['Content-Type'], pipeline.FORMATS[path.suffix])
            samples = channel(path)
            self.assertAlmostEqual(len(samples)/48000, 2, delta=.035)
            self.assertGreater(abs(samples).max(), .03)
            self.assertLess(abs(samples[:80]).mean(), abs(samples[18000:20000]).mean() / 8)
        self.assertEqual(original, self.source.read_bytes())

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs local FFmpeg')
    def test_source_region_replacement_and_crossfade_extension(self):
        tone(self.source, 15)
        untouched = self.source.read_bytes()
        original = channel(self.source)

        def generate(url, settings, guide, target, update, cancel):
            self.assertTrue(guide.is_file())
            replacement = target.with_suffix('.wav')
            tone(replacement, settings['duration'], 600)
            studio._encode([replacement], '[0:a]anull[out]', target, 'flac', cancel)

        with patch.object(music, 'generate', side_effect=generate):
            for op, length in [('replace',15), ('extend',24.5)]:
                path = self.root/(op+'.wav')
                args = dict(musicOperation=op, assets=self.mix['assets'], duration=10, regionStart=2, format='wav')
                media.run(self.app, self.song(**args), path, Mock(), lambda:False)
                result = channel(path)
                self.assertAlmostEqual(len(result)/48000, length, delta=.001)
                np.testing.assert_allclose(result[:48000], original[:48000], atol=.0001)
                if op=='replace':
                    np.testing.assert_allclose(result[-48000:], original[-48000:], atol=.0001)
                    self.assertGreater(abs(result[150000:250000]-original[150000:250000]).mean(), .03)
            with self.assertRaises(ValueError):
                media.run(self.app, self.song(**dict(args,musicOperation='replace',regionStart=10)),
                          self.root/'bad.wav', Mock(), lambda:False)
        self.assertEqual(untouched, self.source.read_bytes())

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs local FFmpeg')
    def test_split_singer_conversion_and_backing(self):
        def separate(app, mix, bed, part, progress, cancel):
            self.assertEqual(part, 'instrumental')
            tone(bed, 2, 660)

        def convert(url, settings, lead, output, update, cancel):
            self.assertTrue(settings['authorized'])
            self.assertEqual(settings['reference'], self.source)
            self.assertGreater(abs(channel(lead)).max(), .12)
            shutil.copyfile(lead, output)

        with patch.object(creative,'_isolate',side_effect=separate), patch.object(voice,'generate',side_effect=convert) as singer:
            stem = self.root/'instrumental.flac'
            args = dict(self.mix, format='flac', stem='instrumental')
            media.run(self.app, studio.settings(self.app,args)[0], stem, Mock(), lambda:False)
            self.assertAlmostEqual(len(channel(stem))/48000, 2, delta=.001)
            singer.assert_not_called()
            target = self.root/'converted.flac'
            args = dict(self.mix, format='flac', authorized=True, leadGain=-3, backingMode='replace',
                        assets=dict(source=[self.asset], reference=[self.asset], backing=[self.asset]))
            media.run(self.app, studio.settings(self.app,args)[0], target, Mock(), lambda:False)
            singer.assert_called_once()
            self.assertTrue(target.is_file())
            self.assertGreater(abs(channel(target)).max(), .03)
        with self.assertRaises(engine.Cancelled):
            media.run(self.app, self.song(format='wav'), self.root/'cancelled.wav', Mock(), lambda:True)
        self.assertFalse((self.root/'cancelled.wav').exists())

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs local FFmpeg')
    def test_independent_pan_and_master_processing(self):
        def render(name, **fields):
            args = dict(self.mix, format='wav', **fields)
            target = self.root/(name+'.wav')
            studio.generate(self.app, studio.settings(self.app,args)[0], target, Mock(), lambda:False)
            raw = subprocess.run([pipeline.app_path('ffmpeg'), '-nostdin', '-v', 'error', '-i', target,
                                  '-ac','2','-ar','48000','-f','f32le','-'], check=True,
                                 capture_output=True,timeout=10,creationflags=pipeline.FLAGS)
            return np.frombuffer(raw.stdout,'<f4').reshape(-1,2)

        def isolate(app, mix, bed, part, progress, cancel):
            tone(bed, 2, 880)

        with patch.object(creative,'_isolate',side_effect=isolate):
            stereo = render('panned', leadPan=-100, bedPan=100)
            flipped = render('flipped', leadPan=100, bedPan=-100)
            self.assertGreater(np.std(stereo[:,0]-stereo[:,1]),.05)
            np.testing.assert_allclose(stereo,flipped[:,::-1],atol=.00001)
        dry = render('dry')
        boosted = render('eq',eqLow=10,eqMid=-3,eqHigh=1)
        reduced = render('compressed',compression=95)
        self.assertGreater(np.std(boosted),np.std(dry)*1.1)
        self.assertLess(np.std(reduced),np.std(dry)*.8)
        with wave.open(str(self.source),'wb') as output:
            output.setparams((2,2,48000,0,'NONE','NONE'))
            impulse = np.zeros((96000,2),dtype='<i2')
            impulse[0,:]=16000
            output.writeframes(impulse.tobytes())
        room = render('wet', reverb=90,compression=20,eqLow=1,eqMid=2,eqHigh=1)
        self.assertEqual(room.shape,(96000,2))
        self.assertGreater(np.std(room[5000:12000]),.00001)
        self.assertGreater(np.std(room[5000:12000]),5*np.std(room[40000:47000]))
        self.assertLess(np.std(room[-4800:]),.000001)


if __name__ == '__main__':
    unittest.main()
