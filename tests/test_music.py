"""Offline checks for Video Gen's native ACE-Step bridge. No model download."""
import io
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import wave

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import music
import engine

try:
    import av
except ImportError:
    av = None


class MusicTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.target = Path(self.temp.name) / "sample.mp3"
        self.payload = dict(prompt="A delicate acoustic arrangement", seed=12, duration=10)

    def test_inputs(self):
        s = music.settings(self.payload)
        self.assertEqual((s["bpm"], s["seed"], s["duration"]), (120, 12, 10))
        self.assertLess(music.settings({"prompt": "pop"})["seed"], 2**32)
        for key, value in [("seed", -1), ("bpm", True), ("bpm", 241), ("duration", 301),
                           ("duration", "10"), ("timesignature", "18"), ("keyscale", "ff"), ("prompt", "  "),
                           ("lyrics", "x"*6001), ("language", "xyz")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                music.settings({**self.payload, key: value})

    def test_instrumental(self):
        graph = music.build_graph(self.payload)
        self.assertEqual(graph["6"]["inputs"]["lyrics"], "[Instrumental]")
        self.assertEqual(graph["6"]["inputs"]["language"], "unknown")
        self.assertTrue(graph["6"]["inputs"]["generate_audio_codes"])
        self.assertEqual(graph["3"]["inputs"]["positive"], ["6", 0])
        self.assertEqual(graph["3"]["inputs"]["seed"], graph["6"]["inputs"]["seed"])
        self.assertEqual(graph["58"]["inputs"]["format.quality"], "320k")
        self.assertIn("checkpoints/" + graph["1"]["inputs"]["ckpt_name"], music.SIZES)
        self.assertEqual(list(music.SIZES.values()), [10025478736])
        for path in music.SIZES:
            self.assertTrue(music.MODELS[path].endswith("/" + path))
            self.assertRegex(music.HASHES[path], r"^[0-9a-f]{64}$")

    def test_lyrics_and_cover(self):
        g = music.build_graph(dict(self.payload, lyrics="My own words", duration=120, language="fr"), "guide.wav")
        self.assertEqual(g["6"]["inputs"]["lyrics"], "My own words")
        self.assertEqual(g["6"]["inputs"]["language"], "fr")
        self.assertFalse(g["6"]["inputs"]["generate_audio_codes"])
        self.assertEqual(g["30"]["class_type"], "ReferenceTimbreAudio")
        self.assertEqual(g["28"]["inputs"]["audio"], "guide.wav")
        self.assertEqual(g["3"]["inputs"]["positive"], ["30", 0])
        self.assertEqual(g["8"]["class_type"], "VAEDecodeAudioTiled")
        for node in g.values():
            for value in node["inputs"].values():
                if isinstance(value, list):
                    self.assertIn(value[0], g)

    def test_upload_and_progress(self):
        def received(route, payload, **kw):
            self.assertEqual(route, "/api/upload/image")
            self.assertIn(b"audio/wav", payload)
            name = re.search(br'filename="(vg_[a-f0-9]{32}\.wav)"', payload)[1].decode()
            return {"name":name, "subfolder":"", "type":"input"}
        client = Mock()
        client.request.side_effect = received
        self.assertTrue(music._upload(client, b"RIFF....").endswith(".wav"))
        client.request.side_effect = None
        client.request.return_value = {}
        with self.assertRaises(engine.Cancelled):
            music._wait(client, "a", "x", None, Mock(), lambda: True)
        client.interrupt.assert_called_once_with("a")

    def test_errors(self):
        with self.assertRaisesRegex(RuntimeError, "shorter duration"):
            music._output({"status":{"messages":[["execution_error", {"exception_message":"CUDA out of memory"}]]}}, "x")
        with self.assertRaisesRegex(RuntimeError, "expected MP3"):
            music._output({"outputs":{"58":{"audio":[{"filename":"../secret.mp3","type":"output","subfolder":"VideoGen"}]}}}, "x")
        with self.assertRaises(engine.Cancelled):
            music.generate("http://127.0.0.1:8189", self.payload, None, self.target, Mock(), lambda: True)
        self.assertFalse(self.target.exists())

    @unittest.skipIf(av is None, "Use the portable build to test audio codecs")
    def test_resample_guide(self):
        guide = self.target.with_suffix(".wav")
        with wave.open(str(guide), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", "NONE"))
            wav.writeframes(b"\0"*(16000*2*3))
        data = music._reference_wav(guide, 2, lambda: False)
        with wave.open(io.BytesIO(data), "rb") as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getnframes()), (48000, 2, 96000))
        with self.assertRaises(engine.Cancelled):
            music._reference_wav(guide, 1, lambda: True)
        self.assertTrue(guide.is_file())

    @unittest.skipIf(av is None, "Use the portable build to test audio codecs")
    def test_mp3_generation_transport_with_silence(self):
        # A valid silent MP3 exercises PyAV and the API transport without generating music.
        buf = io.BytesIO()
        with av.open(buf, "w", format="mp3") as container:
            stream = container.add_stream("libmp3lame", rate=48000, layout="stereo")
            stream.bit_rate = 320000
            for i in range(10):
                frame = av.AudioFrame(format="s16", layout="stereo", samples=48000)
                for plane in frame.planes:
                    plane.update(bytes(plane.buffer_size))
                frame.sample_rate = 48000
                frame.pts = i * 48000
                container.mux(stream.encode(frame))
            container.mux(stream.encode(None))
        data = buf.getvalue()
        prompt = {}
        def api(route, payload=None, **kw):
            if route == "/api/prompt":
                prompt.update(payload["prompt"])
                return {"prompt_id":"job"}
            if route == "/api/history/job":
                filename = Path(prompt["58"]["inputs"]["filename_prefix"]).name + "_00001.mp3"
                return {"job":{"outputs":{"58":{"audio":[{"filename":filename, "type":"output","subfolder":"VideoGen"}]}}}}
            self.assertTrue(route.startswith("/api/view?filename="))
            return data
        update = Mock()
        with patch.object(engine._Client, "request", side_effect=api), patch.object(engine, "_open_progress", return_value=None):
            music.generate("http://127.0.0.1:8189", self.payload, None, self.target, update, lambda:False)
        self.assertEqual(self.target.read_bytes(), data)
        self.assertEqual(update.call_args.args[0], 100)
        with self.assertRaises(ValueError):
            music._validate(data, 20)
        with self.assertRaises(RuntimeError):
            music._validate(b"bad data", 10)


if __name__ == "__main__":
    unittest.main()

