"""Local-only Director checks with synthetic pictures and nonmusical audio."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import wave

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import assistant
import director
import engine
import media
import pipeline


def ff(*args):
    return subprocess.run([pipeline.app_path('ffmpeg'), '-hide_banner', '-loglevel', 'error',
                           '-nostdin', *map(str, args)], check=True, capture_output=True,
                          creationflags=pipeline.FLAGS, timeout=60).stdout


class DirectorTests(unittest.TestCase):
    def setUp(self):
        self.app = SimpleNamespace(projects=Mock())
        self.plan = dict(action='plan', concept='A kite crosses the mountains', scenes=4, duration=12,
                         bpm=120, lyrics='[Verse]\nFirst\nSecond\n[Hook]\nThird\nFourth')

    def test_storyboard(self):
        result = director.handle(self.app, self.plan)
        self.app.projects.plan.assert_not_called()
        shots = result['scenes']
        self.assertEqual([s['at'] for s in shots], [0, 3, 6, 9])
        self.assertEqual([s['section'] for s in shots], ['Verse', 'Verse', 'Hook', 'Hook'])
        self.assertEqual(shots[2]['cue'], 'Third')
        self.assertEqual(sum(s['seconds'] for s in shots), 12)
        presets = [director.handle(self.app, dict(self.plan, preset=k)) for k in director.PRESETS]
        self.assertEqual(len(set(r['scenes'][0]['prompt'] for r in presets)), len(director.PRESETS))
        self.app.projects.plan.return_value = dict(shots=[dict(camera='Orbit', text='The kite turns')], backend='CPU')
        local = director.handle(self.app, dict(self.plan, planner='qwen'))
        self.assertEqual(local['scenes'][0]['prompt'], 'Orbit. The kite turns')
        self.assertIn('CPU', local['method'])
        self.assertTrue(local['warning'])
        self.app.projects.plan.side_effect = ValueError()
        fallback = director.handle(self.app, dict(self.plan, planner='qwen'))
        self.assertEqual(fallback['scenes'], shots)
        self.assertIn('unavailable', fallback['warning'])

    def test_bounds(self):
        for changes in (dict(scenes=True), dict(scenes=25), dict(planner='http'), dict(duration=304),
                        dict(bpm=1), dict(song={'id': '../test.wav'}), dict(concept=''), dict(style='x'), dict(preset='../')):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                director.handle(self.app, dict(self.plan, **changes))
        for lengths in ([], [-1], [True], [301.01], [float('nan')], [1, 2]):
            with self.assertRaises(ValueError):
                director.configure(dict(assets=dict(visuals=[{}])), dict(director=dict(lengths=lengths)))

    def test_assistant(self):
        music = dict(type='music', prompt='Original instrumental', bpm=120, duration=25)
        scene = dict(type='scene', index=2, prompt='Wide crane shot')
        final = dict(type='director', source='new', concept='A city at night', scenes=6)
        current = dict(final, source='current')
        for proposal in ([music, scene, final], [current], [scene, current]):
            self.assertEqual(assistant._validate_actions(proposal, {}), proposal)
        for proposal in ([music, current], [scene], [final], [music, scene, scene, final],
                         [dict(scene, index=7), current], [dict(current, path='/x')],
                         [dict(current, concept='   ')], [current, dict(type='render', target='music')]):
            with self.assertRaises(assistant.Invalid):
                assistant._validate_actions(proposal, {})

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'requires FFmpeg')
    def test_real_composition(self):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root)
            folder = base / 'Assets'
            folder.mkdir()
            app = SimpleNamespace(inputs=base, cache=base, root=base, stop=threading.Event(), engine_url='')
            song, red, blue = 'a'*32+'.wav', 'b'*32+'.png', 'c'*32+'.mp4'
            item = lambda file: dict(id=file, name=file)
            with wave.open(str(folder / song), 'wb') as handle:
                handle.setparams((1, 2, 8000, 0, 'NONE', 'NONE'))
                handle.writeframes((b'\x00\x10'*160 + b'\0\0'*3840)*6)
            Image.new('RGB', (180, 100), 'red').save(folder / red)
            ff('-f', 'lavfi', '-i', 'color=c=blue:s=160x96:r=30:d=0.25', '-c:v', 'libx264', folder / blue)
            analysis = director.handle(app, dict(self.plan, song=item(song), bpm=0, scenes=2))
            self.assertAlmostEqual(analysis['duration'], 3)
            self.assertAlmostEqual(analysis['bpm'], 120)
            if analysis['tempoSource'] == 'detected':
                self.assertTrue(analysis['scenes'][0]['energy'])
            cue = dict(action='cue', source=item(song), at=.3, seconds=1.25)
            for values in ({}, {'confirmed': True, 'seconds':31}, {'confirmed': True, 'at':2.5},
                           {'confirmed': True, 'source':dict(id='../raw.wav')}):
                with self.assertRaises(ValueError):
                    director.handle(app, dict(cue, **values))
            self.assertFalse((base / 'Exports').exists())
            exported = director.handle(app, dict(cue, confirmed=True))
            self.assertEqual(set(exported), {'name'})
            self.assertRegex(exported['name'], r'^scene-audio-[0-9a-f]{16}\.wav$')
            with wave.open(str(base / 'Exports' / exported['name']), 'rb') as sample:
                self.assertEqual(sample.getnchannels(), 1)
                self.assertEqual(sample.getnframes(), 60000)
                self.assertEqual(sample.getframerate(), 48000)
            payload = dict(model='montage', ratio='wide', export='720',
                           assets=dict(visuals=[item(red), item(blue)], soundtrack=[item(song)]),
                           director=dict(lengths=[1.123, 1.877], title='Crossing'))
            settings, ext = media.settings(app, payload)
            self.assertEqual(ext, '.mp4')
            target = base / 'final.mp4'
            self.assertEqual(settings['prompt'], 'Crossing')
            with patch.object(pipeline, 'ENC', pipeline.SOFT):
                media.run(app, settings, target, lambda *a: None, lambda: False)
            output = pipeline.probe(target)
            self.assertAlmostEqual(output['duration'], 3, delta=.07)
            self.assertEqual((output['width'], output['height'], output['audio']), (1280, 720, True))
            def color(t):
                return ff('-ss', t, '-i', target, '-an', '-vf', 'scale=4:4', '-frames:v', 1,
                          '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')[:3]
            self.assertGreater(color(.95)[0], 200)
            self.assertGreater(color(1.3)[2], 200)
            self.assertGreater(color(2.8)[2], 200)
            with self.assertRaises(engine.Cancelled):
                media.run(app, settings, base / 'cancelled.mp4', lambda *a: None, lambda: True)
            self.assertFalse(list(base.glob('director-*')))
            with self.assertRaises(ValueError):
                media.run(app, dict(settings, director=dict(lengths=[1, 1])), target,
                          lambda *a: None, lambda: False)


if __name__ == '__main__':
    unittest.main()
