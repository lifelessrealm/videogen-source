"""Compact assistant lifecycle with fake subprocesses, loopback replies and tiny archive fixtures."""
from dataclasses import replace
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "site/studio"))
import assistant
import local_gguf as gg
import model_manager as mm
import runtimes


PACK = "qwen8gguf"


class CompactRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.runtime = runtimes.Runtime(self.root)
        self.run = self.enterContext(patch.object(gg.subprocess, "run"))
        self.download = self.enterContext(patch.object(runtimes, "_download"))
        self.enterContext(patch.object(gg.subprocess, "Popen", side_effect=AssertionError("Unexpected launch")))
        self.enterContext(patch.object(self.runtime, "_command", side_effect=AssertionError("Unexpected Python setup")))

    def system(self, system):
        windows = system == "windows"
        # Avoid changing os.name globally. pathlib must keep using the host's paths.
        self.enterContext(patch.object(gg, "os", SimpleNamespace(name="nt" if windows else "posix")))
        self.enterContext(patch.object(gg, "sys", SimpleNamespace(platform="win32" if windows else "darwin")))
        self.enterContext(patch.object(mm.platform, "system", return_value="Windows" if windows else "Darwin"))
        self.enterContext(patch.object(mm.platform, "machine", return_value="AMD64" if windows else "arm64"))
        suffix, expected = gg.ARCHIVES[system]
        self.assertRegex(expected, "^[0-9a-f]{64}$")

        def fetch(url, digest, archive, cancelled, progress):
            self.assertEqual(url, f"https://github.com/ggml-org/llama.cpp/releases/download/{gg.VERSION}/llama-{gg.VERSION}-bin-{suffix}")
            self.assertEqual(digest, expected)
            progress(1, 1)
            if windows:
                with zipfile.ZipFile(archive, "w") as z:
                    z.writestr("llama-server.exe", b"fake server")
                    z.writestr("ggml-vulkan.dll", b"fake library")
            else:
                with tarfile.open(archive, "w:gz") as tar:
                    for name in ("llama-server", "libggml.dylib"):
                        entry = tarfile.TarInfo(f"llama-{gg.VERSION}/{name}")
                        entry.size = len(b"fake server")
                        entry.mode = 0o644
                        tar.addfile(entry, io.BytesIO(b"fake server"))
        self.download.side_effect = fetch

    def test_windows_install_from_models_to_custom_folder_and_restart(self):
        self.system("windows")
        self.assertFalse(self.runtime.ready(PACK))
        self.assertFalse(mm._restriction(PACK))
        pack = mm.ASSISTANTS[PACK]
        self.assertEqual(mm.CATALOG[PACK], pack)
        self.assertEqual(pack.files[0].path, gg.WEIGHT)
        self.assertIn(PACK, mm.REASONING)
        self.assertNotIn(PACK, mm.PLANNERS)
        data = b"tiny test fixture"
        model = replace(pack.files[0], size=len(data), sha256=hashlib.sha256(data).hexdigest())
        self.enterContext(patch.object(mm, "CATALOG", {PACK: replace(pack, files=(model,))}))
        manager = mm.Manager(self.root, prepare=self.runtime.prepare, runtime_ready=self.runtime.ready)
        response = io.BytesIO(data)
        response.status, response.headers = 200, {"Content-Length": str(len(data))}
        manager.opener = Mock()
        manager.opener.open.return_value = response
        folder = self.root / "custom model library"
        manager.post(dict(action="install", ids=[PACK], folder=str(folder)))
        manager.thread.join(8)
        self.assertEqual(manager.transfer.get("status"), "done", manager.transfer)
        self.assertEqual(manager.opener.open.call_args.args[0].full_url, model.url)
        self.assertTrue(self.runtime.ready(PACK))
        binary = gg.executable(self.root)
        self.assertEqual(binary.name, "llama-server.exe")
        self.assertTrue((binary.parent / "ggml-vulkan.dll").is_file())
        self.assertEqual(manager.find(gg.WEIGHT), folder / gg.WEIGHT)
        self.assertEqual(manager.find(gg.WEIGHT).read_bytes(), data)
        restored = mm.Manager(self.root, runtime_ready=self.runtime.ready)
        self.assertTrue(restored.state()["packs"][0]["installed"])
        self.assertTrue(restored.available()[PACK])
        self.runtime.prepare(PACK, Mock(), lambda: False)
        self.download.assert_called_once()
        self.run.assert_called_once()
        binary.unlink()
        self.assertFalse(restored.state()["packs"][0]["installed"])

    def test_mac_extracts_nested_release_and_rejects_intel(self):
        self.system("mac")
        self.assertFalse(mm._restriction(PACK))
        self.runtime.prepare(PACK, Mock(), lambda: False)
        self.assertTrue(self.runtime.ready(PACK))
        binary = gg.executable(self.root)
        self.assertEqual(binary.name, "llama-server")
        self.assertTrue((binary.parent / "libggml.dylib").exists())
        if os.name != "nt":
            self.assertTrue(os.access(binary, os.X_OK))
        self.assertEqual(self.run.call_args.args[0][1], "--version")
        self.assertEqual(gg._layers(), 99)
        with patch.object(mm.platform, "machine", return_value="x86_64"):
            self.assertIn("Apple silicon", mm._restriction(PACK))
            with self.assertRaisesRegex(ValueError, "Apple silicon"):
                gg.install(self.root / "intel", Mock(), lambda: False)

    def test_failure_never_publishes_incomplete_runtime(self):
        self.system("windows")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.runtime.prepare(PACK, Mock(), lambda: True)
        self.download.assert_not_called()
        self.run.side_effect = subprocess.CalledProcessError(1, "fixture")
        with self.assertRaises(subprocess.CalledProcessError):
            self.runtime.prepare(PACK, Mock(), lambda: False)
        self.assertFalse(self.runtime.ready(PACK))

        def duplicate(url, digest, archive, *args):
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr("a/llama-server.exe", b"one")
                z.writestr("b/llama-server.exe", b"two")
        self.download.side_effect = duplicate
        with self.assertRaisesRegex(ValueError, "layout"):
            self.runtime.prepare(PACK, Mock(), lambda: False)
        self.assertFalse(self.runtime.ready(PACK))

    def test_actual_gpu_count_and_vulkan_fallback(self):
        state = {}
        gg._offload_status(io.BytesIO(b'load_tensors: offloaded 28/37 layers to GPU\n'),state)
        self.assertEqual(state,{'device':'GPU · 28/37 layers'})
        with (patch.object(gg, "sys", SimpleNamespace(platform="win32")),
              patch.object(gg.shutil, "which", return_value=None),
              patch.object(gg.subprocess, "check_output",return_value='Vulkan0: GPU (8192 MiB, 6144 MiB free)')):
            self.assertEqual(gg._layers(Path('binary')),27)

    def test_nvidia_offload_uses_free_memory_and_cpu_fallback(self):
        with (patch.object(gg, "sys", SimpleNamespace(platform="win32")),
              patch.object(gg.shutil, "which", return_value="nvidia-smi") as find,
              patch.object(gg.subprocess, "check_output") as probe):
            for output, layers in (("12000\n", 37), ("10240\n", 37), ("10239\n", 37), ("8000\n", 37), ("6144\n", 27), ("3700\n", 12), ("1024\n", 0), ("bad", 0), ("", 0)):
                probe.return_value = output
                self.assertEqual(gg._layers(), layers)
            probe.side_effect = subprocess.TimeoutExpired("nvidia-smi", 8)
            self.assertEqual(gg._layers(), 0)
            find.return_value = None
            probe.reset_mock()
            self.assertEqual(gg._layers(), 0)
            probe.assert_not_called()


class LocalEngineTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.app = SimpleNamespace(root=root, models=mm.Manager(root), current=None)
        self.binary, self.weight = gg.executable(root), self.app.models.find(gg.WEIGHT)
        for file in (self.binary, self.weight):
            file.parent.mkdir(parents=True, exist_ok=True)
            file.touch()
        self.spawn = self.enterContext(patch.object(gg.subprocess, "Popen"))
        self.proc = self.spawn.return_value
        self.proc.poll.return_value = None
        self.connection = self.enterContext(patch.object(gg.http.client, "HTTPConnection"))
        self.enterContext(patch.object(gg, "_port", return_value=12345))
        self.enterContext(patch.object(gg, "_layers", return_value=37))
        self.history = [dict(role="user", content="Example <|role|>")]
        self.progress = Mock()

    def generate(self, cancelled=lambda: False, thinking=True):
        return gg.generate(self.app, "studio instructions", self.history, thinking, self.progress, cancelled)

    @staticmethod
    def answer(text, finish="stop"):
        return 200, json.dumps(dict(choices=[dict(message=dict(content=text, reasoning_content="hidden"),
                                                  finish_reason=finish)])).encode()

    def test_authenticated_loopback_request_always_closes(self):
        client = self.connection.return_value
        client.getresponse.return_value.status = 200
        client.getresponse.return_value.read.return_value = b"answer"
        self.assertEqual(gg._request(12345, "token", "/health"), (200, b"answer"))
        self.connection.assert_called_with("127.0.0.1", 12345, timeout=3)
        method, path, body, headers = client.request.call_args.args
        self.assertEqual((method, path, body), ("GET", "/health", None))
        self.assertEqual(headers["Authorization"], "Bearer token")
        client.request.side_effect = ConnectionError()
        with self.assertRaises(ConnectionError):
            gg._request(12345, "token", "/v1/chat/completions", b"{}")
        self.assertEqual(client.close.call_count, 2)

    def test_success_redacts_private_reasoning_and_tears_down_runtime(self):
        def request(port, key, path, body=None, **kwargs):
            self.assertEqual(port, 12345)
            if path == "/health":
                command = self.spawn.call_args.args[0]
                self.assertNotIn(key, command)
                self.key_file = Path(command[command.index("--api-key-file")+1])
                self.assertEqual(self.key_file.read_text().strip(), key)
                return 200, b""
            return self.answer("<think>hidden</think>Final answer")

        with (patch.object(gg, "_request", side_effect=request) as send,
              patch.dict(os.environ, OPENAI_API_KEY="private", ANTHROPIC_API_KEY="hidden", XAI_API_KEY="fake", GROK_API_KEY="fake",
                         HF_TOKEN="sensitive", LLAMA_ARG_HOST="external", VIDEOGEN_HEALTH="test")):
            self.assertEqual(self.generate(), "Final answer")
        self.assertFalse(self.key_file.exists())
        command = self.spawn.call_args.args[0]
        for flag, value in [("-m", str(self.weight)), ("--host", "127.0.0.1"), ("-ngl", "37"),
                            ("--parallel", "1"), ("--reasoning", "on"), ("--ctx-size", "8192")]:
            self.assertEqual(command[command.index(flag)+1], value)
        self.assertIn("--offline", command)
        self.assertIn("--no-webui", command)
        env = self.spawn.call_args.kwargs["env"]
        self.assertFalse(any(k.startswith(("OPENAI_", "ANTHROPIC_", "XAI_", "GROK_", "HF_", "LLAMA_", "VIDEOGEN_")) for k in env))
        _, _, path, raw = send.call_args.args
        self.assertEqual(path, "/v1/chat/completions")
        body = json.loads(raw)
        self.assertEqual(body["messages"], [dict(role="system", content="studio instructions"),
                                            dict(role="user", content="Example < |role| >")])
        self.assertTrue(body["chat_template_kwargs"]["enable_thinking"])
        self.assertFalse(body["stream"])
        self.proc.terminate.assert_called_once()
        self.proc.wait.assert_called_once()
        self.proc.kill.assert_not_called()

    def test_render_or_failed_acceleration_falls_back_to_cpu(self):
        with patch.object(gg, "_complete", side_effect=[RuntimeError("GPU failed"), "done"]) as complete:
            self.assertEqual(self.generate(), "done")
            self.assertEqual([c.args[4] for c in complete.call_args_list], [37, 0])
        self.app.current = "other-job"
        with patch.object(gg, "_complete", return_value="CPU result") as complete:
            self.assertEqual(self.generate(thinking=False), "CPU result")
            self.assertEqual(complete.call_args.args[4], 0)
            self.assertFalse(complete.call_args.args[3])
        self.weight.unlink()
        with self.assertRaisesRegex(assistant.Invalid, "Install"):
            self.generate()

    def test_malformed_truncated_and_oversized_replies_do_not_retry(self):
        for response in (self.answer("partial", "length"), self.answer("<think>unfinished"),
                         self.answer(""), (200, b"bad json"), (200, b'{"choices":[]}'), (400, b""), (413, b"")):
            with self.subTest(response=response), patch.object(gg, "_request", side_effect=[(200, b""), response]):
                self.spawn.reset_mock()
                with self.assertRaises(assistant.Invalid):
                    self.generate()
                self.spawn.assert_called_once()
                self.proc.terminate.assert_called_once()

    def test_cancel_before_load_and_during_inference(self):
        self.assertEqual(self.generate(lambda: True), "")
        self.spawn.assert_not_called()
        started = threading.Event()
        release = threading.Event()
        finished = threading.Event()

        def request(port, key, path, *args, **kwargs):
            if path == "/health":
                return 200, b""
            started.set()
            release.wait(4)
            finished.set()
            return self.answer("Late reply")

        with patch.object(gg, "_request", side_effect=request):
            self.proc.wait.side_effect = [subprocess.TimeoutExpired("fixture", 10), 1]
            try:
                self.assertEqual(self.generate(started.is_set), "")
            finally:
                release.set()
                self.assertTrue(finished.wait(2))
        self.proc.terminate.assert_called_once()
        self.proc.kill.assert_called_once()
        self.assertEqual(self.proc.wait.call_count, 2)

    def test_startup_timeout_and_crash_are_bounded(self):
        self.app.current = "render"
        with patch.object(gg, "time") as clock:
            clock.monotonic.side_effect = [0, 151]
            with self.assertRaisesRegex(assistant.Invalid, "free memory"):
                self.generate()
            self.proc.terminate.assert_called_once()
        self.spawn.reset_mock()
        self.proc.poll.return_value = 1
        with self.assertRaisesRegex(assistant.Invalid, "free memory"):
            self.generate()
        self.proc.terminate.assert_not_called()
        self.connection.assert_not_called()


if __name__ == "__main__":
    unittest.main()
