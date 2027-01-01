"""Offline tests for the voice bridge. Only silence is passed to FFmpeg."""
from array import array
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import wave

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import engine
import pipeline
import voice


def silence(path, seconds):
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(b"\0\0" * int(16000 * seconds))
    return path


def duration(path):
    with wave.open(str(path), "rb") as audio:
        return audio.getnframes() / audio.getframerate()


class VoiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="local voice test ")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.target = self.root / "new MP3.mp3"
        self.lead = silence(self.root / "lead vocal.wav", 1.4)
        self.ref = silence(self.root / "singer's guide.wav", 12)
        self.model = self.root / "Models" / voice._MODEL["path"]
        self.exe = self.root / "Tools" / "audio-cpp" / "windows-cuda-balance" / "bin" / "audiocpp_cli.exe"
        root = patch.object(voice, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)
        size = patch.dict(voice._MODEL, size=4)
        size.start()
        self.addCleanup(size.stop)
        self.calls = []
        self.update = Mock()
        self.cancelled = False

    def fixtures(self):
        self.model.parent.mkdir(parents=True)
        self.model.write_bytes(b"GGUF")
        self.exe.parent.mkdir(parents=True)
        self.exe.touch()

    def render(self, **settings):
        voice.generate("", {"reference": self.ref, **settings}, self.lead, self.target,
                       self.update, lambda: self.cancelled)

    def cli(self, command, cancelled):
        # Do not run the model. Validate the exact CLI contract and pass the silent WAV through.
        self.assertEqual(command[0], self.exe)
        opts = dict(zip(command[1::2], command[2::2]))
        self.assertEqual(opts["--model"], self.model)
        self.assertEqual((opts["--family"], opts["--task"], opts["--task-route"]),
                         ("seed_vc", "svc", "v1_svc"))
        self.assertEqual(opts["--num-inference-steps"], "30")
        self.assertEqual(duration(opts["--voice-ref"]), 10)
        self.assertLess(duration(opts["--audio"]), 19)
        self.calls.append(opts)
        shutil.copyfile(opts["--audio"], opts["--out"])

    def test_missing_files_and_bad_settings(self):
        self.assertFalse(voice.ready())
        with self.assertRaisesRegex(RuntimeError, "Seed-VC"):
            self.render()
        self.fixtures()
        self.assertTrue(voice.ready())
        for opts in ({"reference": None}, {"reference": "https://example.com/a.wav"},
                     {"backing": self.root / "missing.wav"}, {"seed": -1}, {"seed": True}):
            with self.subTest(opts=opts), self.assertRaises(ValueError):
                self.render(**opts)
        self.exe.unlink()
        self.assertFalse(voice.ready())
        with self.assertRaisesRegex(RuntimeError, "audio.cpp"):
            self.render()

    def test_bad_reference_does_not_repeat_on_cpu(self):
        self.fixtures()
        with patch.object(voice, "_run", side_effect=voice._ProcessError("Seed-VC V1 f0 adjustment requires voiced F0 values")) as run:
            with self.assertRaisesRegex(ValueError, "sung pitch"):
                self.render()
            self.assertEqual(run.call_count, 1)

    def test_stops_before_launch(self):
        self.cancelled = True
        with self.assertRaises(engine.Cancelled):
            self.render()
        self.assertFalse(self.target.exists())

    def test_stops_process_and_reports_failure(self):
        poll = Mock(side_effect=[False, True])
        with self.assertRaises(engine.Cancelled):
            voice._run([sys.executable, "-B", "-c", "import time; time.sleep(30)"], poll)
        with self.assertRaisesRegex(voice._ProcessError, "test diagnostic"):
            voice._run([sys.executable, "-B", "-c", "raise SystemExit('test diagnostic')"], lambda: False)

    def test_crossfade_and_spans(self):
        left = array("h", [30000] * 3).tobytes()
        right = array("h", [-30000] * 3).tobytes()
        self.assertEqual(array("h", voice._crossfade(left, right)).tolist(), [30000, 0, -30000])
        for seconds in (1, 18, 19, 36, 240, 615):
            total = seconds * voice._RATE
            parts = list(voice._spans(total))
            self.assertEqual((parts[0][0], parts[-1][1]), (0, total))
            for i, (start, end) in enumerate(parts):
                self.assertLessEqual(end - start, voice._SEGMENT + voice._FADE)
                if i:
                    self.assertEqual(parts[i - 1][1] - start, voice._FADE)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires FFmpeg")
    def test_real_mp3_with_backing_and_spaces(self):
        self.fixtures()
        bed = silence(self.root / "instrumental & mix.wav", 3)
        with patch.object(voice, "_run", self.cli):
            self.render(seed=45, backing=bed)
        self.assertEqual(self.calls[0]["--backend"], "cuda")
        self.assertEqual(self.calls[0]["--seed"], "45")
        self.assertAlmostEqual(pipeline.probe(self.target)["duration"], 3, delta=.08)
        self.assertFalse(list(self.root.glob("vocals-*")))
        self.assertEqual(duration(self.ref), 12)
        self.assertEqual(self.update.call_args.args[0], 100)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires FFmpeg")
    def test_long_lead_falls_back_and_stays_in_sync(self):
        self.fixtures()
        silence(self.lead, 37)
        def cpu_only(command, cancelled):
            if "cuda" in command:
                raise voice._ProcessError("Out of memory")
            self.cli(command, cancelled)
        with patch.object(voice, "_run", side_effect=cpu_only) as run:
            self.render()
        self.assertEqual(run.call_count, 4)
        self.assertEqual([c["--backend"] for c in self.calls], ["cpu"] * 3)
        self.assertAlmostEqual(pipeline.probe(self.target)["duration"], 37, delta=.08)

    @unittest.skipUnless(shutil.which("ffmpeg"), "requires FFmpeg")
    def test_failure_and_cancel_remove_temps(self):
        self.fixtures()
        with patch.object(voice, "_run", side_effect=voice._ProcessError("failed")):
            with self.assertRaisesRegex(RuntimeError, "failed"):
                self.render()
        with patch.object(voice, "_run", side_effect=engine.Cancelled("Stopped")) as run:
            with self.assertRaises(engine.Cancelled):
                self.render()
            self.assertEqual(run.call_count, 1)
        self.assertFalse(list(self.root.glob("vocals-*")))
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()

