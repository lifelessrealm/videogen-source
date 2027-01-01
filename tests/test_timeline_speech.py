"""Local speech tests. Pass --browser to run the optional Playwright integration test.

The synthetic fixtures use a color swatch and low-level noise. Only the Whisper
model is simulated. FFmpeg, timeline settings, the worker and SRT writer run locally.
"""
from contextlib import contextmanager
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import wave

import numpy as np
from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import creative
import editor
import media
import pipeline
import timeline_speech


def fixtures(folder):
    folder.mkdir(parents=True, exist_ok=True)
    image = folder/('a'*32+'.png')
    track = folder/('c'*32+'.wav')
    Image.new('RGB', (120, 80), '#244c92').save(image)
    with wave.open(str(track), 'wb') as wav:
        wav.setparams((1, 2, 16000, 0, 'NONE', ''))
        data = np.random.default_rng(42).integers(-2500, 2500, 40000, dtype='<i2')
        wav.writeframes(data.tobytes())
    return image, track


def pieces():
    return dict(
        language='en',
        segments=[dict(start=.250, end=2.1, text='Watch the clouds drift away.',
                       words=[dict(word=word, start=lo, end=hi) for word, lo, hi in [
                           (' Watch', .250, .6), (' the', .62, .73), (' clouds', .75, 1.1),
                           (' drift', 1.2, 1.45), (' away.', 1.5, 2.1)]])]
    )


@contextmanager
def fake_whisper():
    recognizer = Mock()
    recognizer.transcribe.return_value = pieces()
    whisper = SimpleNamespace(load_model=Mock(return_value=recognizer))
    with patch.dict(sys.modules, whisper=whisper), patch.object(creative, '_pack', return_value='mock-local-path'):
        yield recognizer.transcribe


class TimelineSpeechTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = SimpleNamespace(root=self.root, inputs=self.root, cache=self.root,
                                   available={'whisper_tiny': True, 'whisper_base': False})
        image, track = fixtures(self.root/'Assets')
        self.payload = dict(model='editor', prompt='Cloud study', assets=dict(
            visuals=[dict(id=image.name, name='still.png', seconds=3)],
            sound=[dict(id=track.name, name='noise.wav', seconds=2.25, at=.25, fade=0)]),
            autoCaption=dict(source='dialogue', words=3),
            captions=[dict(text='Original title', at=0, seconds=.15)])
        self.target = self.root/'captions.srt'

    def test_word_boundaries_punctuation_and_spacing(self):
        piece = pieces()['segments'][0]
        self.assertEqual(list(creative._phrases(piece, 0)), [piece])
        self.assertEqual(list(creative._phrases(piece, 3)), [
            dict(text=' Watch the clouds', start=.25, end=1.1),
            dict(text=' drift away.', start=1.2, end=2.1)])
        segment = {'text': 'No word timestamps.', 'start': .3, 'end': 2}
        self.assertEqual(list(creative._phrases(segment, 3)), [segment])
        rows = [dict(word=token, start=i, end=i+.5)
                for i, token in enumerate(('山', '。', '雲', '。', ' Look!', ' Again?', ' End'))]
        self.assertEqual([c['text'] for c in creative._phrases(dict(words=rows), 10)],
                         ['山。', '雲。', ' Look!', ' Again?', ' End'])

    def test_speech_is_a_separate_library_job(self):
        s, ext = media.settings(self.app, self.payload)
        self.assertEqual(ext, '.srt')
        self.assertEqual(s['model'], 'editor')
        self.assertEqual(s['autoCaption'], dict(source='dialogue', transcriber='whisper_tiny',
                                                translation='original', language='auto', words=3))
        self.assertFalse(s['captions'])
        self.assertEqual(self.payload['captions'][0]['text'], 'Original title')
        ordinary = self.payload.copy()
        del ordinary['autoCaption']
        normal, output = media.settings(self.app, ordinary)
        self.assertEqual(output, '.mp4')
        self.assertEqual(normal['captions'][0]['text'], 'Original title')
        with patch.object(editor, 'generate') as video, patch.object(timeline_speech, 'generate') as speech:
            media.run(self.app, normal, self.target.with_suffix('.mp4'), None, None)
            video.assert_called_once()
            speech.assert_not_called()
            media.run(self.app, s, self.target, None, None)
            speech.assert_called_once()
            video.assert_called_once()

    def test_rejects_invalid_settings_and_muted_master(self):
        for options in [None, 'enabled', dict(source='../data'), dict(words=True), dict(words=1),
                        dict(words=3.0), dict(transcriber='custom.pt'), dict(language='xx'),
                        dict(translation='unknown'), dict(transcriber='whisper_base')]:
            with self.subTest(options=options), self.assertRaises(ValueError):
                media.settings(self.app, dict(self.payload, autoCaption=options))
        for overrides in ({'masterVolume': 0}, {'muted': True}):
            with self.assertRaisesRegex(ValueError, 'master'):
                media.settings(self.app, dict(self.payload, **overrides))

    def test_cancelled_before_mix(self):
        s, _ = media.settings(self.app, self.payload)
        with patch.object(editor, 'mix_audio') as mix, self.assertRaises(pipeline.engine.Cancelled):
            media.run(self.app, s, self.target, lambda *_: None, lambda: True)
        mix.assert_not_called()
        self.assertFalse(self.target.exists())

    @unittest.skipUnless(editor.available(), 'Needs local FFmpeg and FFprobe')
    def test_actual_mix_then_transcription(self):
        s, _ = media.settings(self.app, self.payload)
        progress = []
        with fake_whisper() as recognize:
            media.run(self.app, s, self.target, lambda p, m: progress.append(p), lambda: False)
        recognize.assert_called_once()
        args, kw = recognize.call_args
        self.assertTrue(kw['word_timestamps'])
        self.assertEqual(kw['task'], 'transcribe')
        self.assertEqual(len(args[0]), 3*16000)
        self.assertLess(float(np.max(np.abs(args[0][:3200]))), .001)
        self.assertGreater(float(np.max(np.abs(args[0][4800:6000]))), .01)
        self.assertEqual(self.target.read_text(encoding='utf-8'),
                         '1\n00:00:00,250 --> 00:00:01,100\nWatch the clouds\n\n'
                         '2\n00:00:01,200 --> 00:00:02,100\ndrift away.\n')
        self.assertEqual(progress, sorted(progress))
        self.assertEqual(progress[-1], 100)
        self.assertFalse(any(self.root.rglob('mix.wav')))

    @unittest.skipUnless(editor.available(), 'Needs local FFmpeg and FFprobe')
    def test_translation_retains_full_phrase_and_trims_to_picture(self):
        options = dict(words=3, source='sound', language='es', translation='english')
        self.payload['assets']['visuals'][0]['seconds'] = 2
        s, _ = media.settings(self.app, dict(self.payload, autoCaption=options))
        with fake_whisper() as recognize:
            media.run(self.app, s, self.target, lambda *_: None, lambda: False)
        kw = recognize.call_args.kwargs
        self.assertEqual(kw['task'], 'translate')
        self.assertEqual(kw['language'], 'es')
        self.assertFalse(kw.get('word_timestamps'))
        self.assertEqual(self.target.read_text(encoding='utf-8'),
                         '1\n00:00:00,250 --> 00:00:02,000\nWatch the clouds drift away.\n')

    @unittest.skipUnless(editor.available(), 'Needs local FFmpeg and FFprobe')
    def test_no_dialogue_or_empty_response_yields_no_file(self):
        self.payload['assets']['sound'][0]['role'] = 'music'
        s, _ = media.settings(self.app, self.payload)
        with fake_whisper() as recognize:
            with self.assertRaisesRegex(ValueError, 'audible'):
                media.run(self.app, s, self.target, lambda *_: None, lambda: False)
            recognize.assert_not_called()
            recognize.return_value = dict(segments=[])
            s['autoCaption']['source'] = 'mix'
            with self.assertRaisesRegex(ValueError, 'no speech'):
                media.run(self.app, s, self.target, lambda *_: None, lambda: False)
        self.assertFalse(self.target.exists())


def browser_test():
    import server
    with tempfile.TemporaryDirectory() as temp, fake_whisper() as recognize:
        root = Path(temp)
        image, audio = fixtures(root/'fixtures')
        app = server.Studio(root)
        app.available.update(whisper_tiny=True, whisper_base=False)
        app.pack_check = float('inf')  # The simulated model is not in the user's catalog.
        app.ready = True
        app.start_comfy = True  # No engine or unload requests for an editor-only job.
        with server.LocalServer(app) as http:
            worker = threading.Thread(target=app.worker, daemon=True)
            loop = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            loop.start()
            try:
                subprocess.run(['node', str(Path(__file__).with_name('speech_browser.cjs')),
                                'http://'+http.host+'/', str(image), str(audio)], timeout=75, check=True)
                recognize.assert_called_once()
                assert recognize.call_args.kwargs['word_timestamps'] is True
                assert len(list((root/'Captions').glob('*.srt'))) == 1
            finally:
                app.close()
                http.shutdown()
                worker.join(5)
                loop.join(2)


if __name__ == '__main__':
    if '--browser' in sys.argv:
        browser_test()
    else:
        unittest.main()
