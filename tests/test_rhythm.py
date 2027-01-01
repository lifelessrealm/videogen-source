"""Offline waveform analysis and audio ducking in rendered timeline videos."""
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import editor
import pipeline
import rhythm

RATE = 8000


def clock(seconds):
    return np.arange(round(seconds * RATE)) / RATE


def tone(t, hz, level=.2):
    return level * np.sin(2 * np.pi * hz * t)


@unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
class AudioTools(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = SimpleNamespace(root=self.root, inputs=self.root, cache=self.root)
        self.assets = self.root / 'Assets'
        self.assets.mkdir()
        self.key = 'a'*32 + '.wav'

    def audio(self, samples, key=None):
        with wave.open(str(self.assets / (key or self.key)), 'wb') as stream:
            stream.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            stream.writeframes((samples * 32767).astype('<i2').tobytes())

    def analyze(self, **settings):
        request = {'id': self.key, 'action': 'beat', 'seconds': 10}
        return rhythm.analyze(self.app, {**request, **settings})

    def test_regular_pulses_in_timeline_time(self):
        t = clock(12)
        for bpm in (100, 120, 150):
            with self.subTest(bpm=bpm):
                # A 40 ms beep on each beat, starting 200 ms into the source.
                active = np.mod(np.arange(t.size) - 1600, round(RATE * 60/bpm)) < 320
                self.audio(active * tone(t, 700))
                result = self.analyze()
                self.assertEqual(set(result), {'bpm', 'offset'})
                self.assertAlmostEqual(result['bpm'], bpm, delta=.5)
                self.assertAlmostEqual(result['offset'], .2, delta=.011)
                result = self.analyze(trim=.1, speed=1.25, seconds=8)
                self.assertAlmostEqual(result['bpm'], bpm*1.25, delta=.5)
                self.assertAlmostEqual(result['offset'], .08, delta=.011)

    def test_pause_boundaries_padding_threshold_and_speed(self):
        t = clock(5)
        audible = ((t>=.6) & (t<1.4)) | ((t>=2.5) & (t<3.6)) | ((t>=3.8) & (t<4.2))
        self.audio(tone(t, 400) * np.where(audible, 1., .04))
        result = self.analyze(action='silence', seconds=5)
        self.assertEqual(result, {'cuts': [[0, .5], [1.5, 2.4], [4.3, 5]]})
        # The quieter background tone now lies above the selected threshold.
        self.assertEqual(self.analyze(action='silence', seconds=5, threshold=-50), {'cuts': []})
        result = self.analyze(action='silence', seconds=2, trim=.5, speed=2,
                              pause=.25, padding=.05)
        self.assertEqual(result, {'cuts': [[.5, .95]]})

    def test_unusable_audio(self):
        self.audio(np.zeros(RATE * 4))
        with self.assertRaisesRegex(ValueError, 'beats'):
            self.analyze(seconds=4)
        with self.assertRaisesRegex(ValueError, 'threshold'):
            self.analyze(seconds=4, action='silence')
        with self.assertRaisesRegex(ValueError, 'two seconds'):
            self.analyze(seconds=1)
        (self.assets/self.key).write_bytes(b'invalid audio')
        with self.assertRaisesRegex(ValueError, 'containing audio'):
            self.analyze()

    def test_invalid_inputs_never_reach_decoder(self):
        self.audio(np.zeros(RATE))
        bad = [
            {'id': '../sample.wav'}, {'id': 'b'*32+'.wav'}, {'id': 'c'*32+'.png'},
            {'action': 'unknown'}, {'seconds': 1801}, {'seconds': .02}, {'seconds': True},
            {'speed': .1}, {'speed': float('nan')}, {'trim': -1}, {'trim': '0'},
            {'action': 'silence', 'threshold': 1}, {'action': 'silence', 'pause': 0},
            {'action': 'silence', 'padding': 1}, {'action': 'silence', 'seconds': 1200, 'speed': 2}
        ]
        with patch.object(rhythm, '_levels') as decode:
            for request in bad:
                with self.subTest(request), self.assertRaises(ValueError):
                    self.analyze(**request)
            decode.assert_not_called()

    def test_export_only_ducks_music_under_dialogue(self):
        # Three isolated frequencies let us measure each bus in the encoded MP4.
        pic = 'b'*32+'.png'
        voice, fx = 'c'*32+'.wav', 'd'*32+'.wav'
        Image.new('RGB', (160, 90), 'navy').save(self.assets/pic)
        self.audio(tone(clock(2.5), 300))
        self.audio(tone(clock(1), 1200, .32), voice)
        self.audio(tone(clock(2.5), 900, .07), fx)
        source = dict(model='editor', fps=24, export='720', assets=dict(
            visuals=[dict(id=pic, name='slide.png', seconds=2.5)],
            sound=[
                dict(id=self.key, name='bed.wav', seconds=2.5, role='music', fade=0),
                dict(id=voice, name='speech.wav', seconds=1, role='dialogue', at=.5, fade=0),
                dict(id=fx, name='effects.wav', seconds=2.5, role='effects', fade=0)
            ]))
        with self.assertRaises(ValueError):
            editor.settings(self.app, dict(source, duckLevel='unknown'))

        def render(level):
            config, _ = editor.settings(self.app, dict(source, duckLevel=level))
            out = self.root/(level+'.mp4')
            with patch.object(pipeline, 'ENC', pipeline.SOFT):
                editor.generate(self.app, config, out, lambda *args: None, lambda: False)
            pcm = subprocess.check_output(
                [pipeline.app_path('ffmpeg'), '-v', 'error', '-nostdin', '-i', str(out),
                 '-map', '0:a:0', '-vn', '-ac', '1', '-ar', str(RATE), '-f', 'f32le', 'pipe:1'],
                creationflags=pipeline.FLAGS, timeout=30)
            samples = np.frombuffer(pcm, dtype='<f4')
            self.assertAlmostEqual(len(samples)/RATE, 2.5, delta=.05)

            def amplitude(hz, start):
                segment = samples[round(start*RATE):round((start+.25)*RATE)]
                return 2*abs(np.fft.rfft(segment)[hz//4])/len(segment)

            return (amplitude(300, .1), amplitude(300, .9), amplitude(300, 2.15),
                    amplitude(1200, .9), amplitude(900, .9))

        off = render('off')
        self.assertGreater(min(off), .015)
        self.assertAlmostEqual(off[1]/off[0], 1, delta=.08)
        previous = 1
        for level in ('gentle', 'balanced', 'deep'):
            with self.subTest(level=level):
                levels = render(level)
                for i in (0, 2, 3, 4):
                    self.assertAlmostEqual(levels[i]/off[i], 1, delta=.1)
                ratio = levels[1]/off[1]
                self.assertLess(ratio, previous-.07)
                previous = ratio
        self.assertLess(previous, .4)


if __name__ == '__main__':
    unittest.main()
