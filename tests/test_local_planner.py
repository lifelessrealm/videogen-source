"""Shared local planners. Mock hardware and token tensors, never load a user model."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "site" / "studio"))

import assistant
import local_planner
import tripo
from workspace import Workspace, PLANNERS


class Tensor:
    def __init__(self, device="cpu", length=3):
        self.device = device
        self.shape = (1, length)

    def to(self, device):
        return Tensor(device, self.shape[1])


class PlannerTests(unittest.TestCase):
    def setUp(self):
        self.torch = torch = MagicMock()
        torch.cuda.is_available.return_value = True
        torch.cuda.mem_get_info.return_value = (6 * 1024**3, 8 * 1024**3)
        torch.cuda.is_bf16_supported.return_value = True
        torch.backends.mps.is_available.return_value = False
        self.lib = lib = MagicMock()
        lib.StoppingCriteriaList = list
        self.data = {"input_ids": Tensor(), "attention_mask": Tensor()}
        self.tokenizer = lib.AutoTokenizer.from_pretrained.return_value
        self.tokenizer.return_value = self.data
        self.load = lib.AutoModelForCausalLM.from_pretrained
        self.model = self.load.return_value
        self.model.generate.side_effect = self.complete
        self.enterContext(patch.dict(sys.modules, torch=torch, transformers=lib))
        self.stop = threading.Event()
        self.status = []
        self.pack = PLANNERS["qwen"]

    def complete(self, **options):
        device = options["input_ids"].device
        self.assertEqual(options["attention_mask"].device, device)
        self.assertFalse(options["stopping_criteria"][0](Tensor(device, 19), None))
        if device == "cpu":
            return [[1, 2, 3, 4, 5]]
        self.model.to.assert_called_once()
        self.assertEqual(self.model.to.call_args.kwargs["device"], device)
        output = MagicMock()
        output.__getitem__.return_value.cpu.return_value = [4, 5]
        return [output]

    def generate(self):
        return local_planner.generate(self.pack, "fixture", self.data, 620, cancelled=self.stop.is_set,
                                      progress=self.status.append)

    def test_cuda_and_token_progress(self):
        self.assertEqual(self.generate(), ([4, 5], "CUDA"))
        self.model.to.assert_called_once_with(device="cuda", dtype=self.torch.bfloat16)
        self.assertIn("Generating locally · CUDA · 16 tokens", self.status)
        self.assertEqual(self.data["input_ids"].device, "cpu")
        self.torch.cuda.empty_cache.assert_called_once_with()
        self.load.assert_called_once_with("fixture", local_files_only=True, trust_remote_code=False,
                                          use_safetensors=True, dtype="auto")

    def test_metal_capacity_and_half_precision(self):
        self.torch.cuda.is_available.return_value = False
        self.torch.backends.mps.is_available.return_value = True
        self.torch.backends.mps.is_macos_or_newer.return_value = False
        self.torch.mps.recommended_max_memory.return_value = 6 * 1024**3
        self.torch.mps.driver_allocated_memory.return_value = 1024**3
        self.assertEqual(self.generate(), ([4, 5], "Metal"))
        self.model.to.assert_called_once_with(device="mps", dtype=self.torch.float16)
        self.torch.mps.empty_cache.assert_called_once_with()
        self.torch.mps.driver_allocated_memory.return_value = 5 * 1024**3
        self.assertEqual(self.generate(), ([4, 5], "CPU"))

    def test_large_weights_or_failed_probe_start_on_cpu(self):
        self.pack = PLANNERS["qwen8"]
        self.assertEqual(self.generate(), ([4, 5], "CPU"))
        self.pack = PLANNERS["qwen"]
        self.torch.cuda.mem_get_info.side_effect = RuntimeError("No driver")
        self.assertEqual(self.generate(), ([4, 5], "CPU"))
        self.model.to.assert_not_called()
        self.torch.cuda.empty_cache.assert_not_called()

    def test_retry_uses_original_cpu_tensors_and_fresh_model(self):
        second = MagicMock()
        second.generate.side_effect = self.complete
        self.load.side_effect = [self.model, second]
        self.model.generate.side_effect = RuntimeError("device out of memory")
        self.assertEqual(self.generate(), ([4, 5], "CPU"))
        self.assertEqual(self.load.call_count, 2)
        self.assertIs(second.generate.call_args.kwargs["input_ids"], self.data["input_ids"])
        second.to.assert_not_called()
        self.torch.cuda.empty_cache.assert_called_once_with()
        self.assertIn("retrying on CPU", " ".join(self.status))

    def test_cancelled_device_run_never_retries(self):
        def cancel(**opts):
            self.stop.set()
            self.assertTrue(opts["stopping_criteria"][0](Tensor("cuda", 4), None))
            raise RuntimeError("backend stopped")

        self.model.generate.side_effect = cancel
        self.assertIsNone(self.generate()[0])
        self.assertIsNone(self.generate()[0])
        self.assertEqual(self.load.call_count, 1)
        self.torch.cuda.empty_cache.assert_called_once_with()

    def test_cuda_worker_only_accepts_managed_python_and_direct_paths(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        windows = root / "Windows"
        self.enterContext(patch.dict(os.environ, SystemRoot=str(windows)))
        home = root / "Tools/python/cpython-3.12.12-windows-x86_64-none"
        folder = root / "Models/Qwen"
        pack = SimpleNamespace(files=[SimpleNamespace(path="Qwen/config.json", size=0)])
        self.assertIsNone(local_planner._cuda_runtime(root, pack, folder))
        env = root / "runtime/tripo-env"
        site = env / "Lib/site-packages"
        marker = tripo.marker(env, "triposg")
        for path in (marker, windows / "System32/nvcuda.dll", env / "Scripts/python.exe",
                     site / "torch/__init__.py", site / "torch/lib/torch_cuda.dll",
                     site / "transformers/__init__.py", site / "transformers-4.51.3.dist-info/METADATA",
                     home / "python.exe", home / "python312.dll", home / "Lib/os.py", folder / "config.json"):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        cfg = env / "pyvenv.cfg"
        cfg.write_text(f"home = {home}\n", encoding="utf-8")
        self.assertEqual(local_planner._cuda_runtime(root, pack, folder), home / "python.exe")
        cfg.write_text(f"home = {root / 'elsewhere'}\n", encoding="utf-8")
        self.assertIsNone(local_planner._cuda_runtime(root, pack, folder))
        cfg.write_text(f"home = {home}\n", encoding="utf-8")
        with patch.object(assistant.models, "_direct", side_effect=ValueError("linked folder")):
            with self.assertRaisesRegex(ValueError, "linked folder"):
                local_planner._cuda_runtime(root, pack, folder)
        (folder / "adapter_config.json").touch()
        self.assertIsNone(local_planner._cuda_runtime(root, pack, folder))

    def worker_fixture(self):
        self.enterContext(patch.dict(os.environ, SYSTEMROOT="Windows", OPENAI_API_KEY="private",
                                     ANTHROPIC_API_KEY="private", HF_TOKEN="private", PYTHONPATH="private"))
        spawn = self.enterContext(patch.object(subprocess, "Popen"))
        proc = spawn.return_value.__enter__.return_value
        proc.returncode = proc.poll.return_value = 0
        ids = MagicMock()
        ids.__getitem__.return_value.tolist.return_value = [7302, 7445, 1414]
        self.data["input_ids"] = ids
        return spawn, proc

    def test_cuda_worker_keeps_prompt_and_credentials_out_of_process_options(self):
        spawn, proc = self.worker_fixture()
        proc.communicate.side_effect = [subprocess.TimeoutExpired("worker", .25), (b"[5, 7]", None)]
        output = local_planner._isolated("owned/python.exe", self.pack, "local/model", self.data, 600,
                                         {"do_sample": False}, self.stop.is_set, self.status.append)
        self.assertEqual(output, [5, 7])
        self.assertNotIn("7302", str(spawn.call_args))
        self.assertNotIn("private", str(spawn.call_args))
        self.assertNotIn("local/model", str(spawn.call_args))
        self.assertEqual(spawn.call_args.args[0][0:5], ["owned/python.exe", "-I", "-S", "-B", "-u"])
        self.assertEqual(spawn.call_args.kwargs["env"]["HF_HUB_OFFLINE"], "1")
        request = json.loads(proc.communicate.call_args_list[0].args[0])
        self.assertEqual(request["ids"], [7302, 7445, 1414])
        self.assertIsNone(proc.communicate.call_args_list[1].args[0])

    def test_cancel_worker_kills_and_drains_process(self):
        _, proc = self.worker_fixture()
        proc.poll.return_value = None

        def communicate(*args, **kwargs):
            if self.stop.is_set():
                return b"", None
            self.stop.set()
            raise subprocess.TimeoutExpired("worker", .25)

        proc.communicate.side_effect = communicate
        out = local_planner._isolated("owned/python.exe", self.pack, "local/model", self.data, 600,
                                      {"do_sample": False}, self.stop.is_set, self.status.append)
        self.assertIsNone(out)
        proc.kill.assert_called_once()
        self.assertEqual(proc.communicate.call_count, 2)

    def test_cpu_runtime_worker_success_failure_and_active_render(self):
        self.torch.cuda.is_available.return_value = False
        self.torch.version.cuda = None
        app = SimpleNamespace(root=Path("owned"), current=None)
        with (patch.object(sys, "platform", "win32"),
              patch.object(local_planner, "_cuda_runtime", return_value="owned/python.exe"),
              patch.object(local_planner, "_isolated", side_effect=[[42], OSError("worker closed")]) as worker):
            def attempt():
                return local_planner.generate(self.pack, "model", self.data, 620, app=app,
                                              progress=self.status.append, cancelled=self.stop.is_set)
            self.assertEqual(attempt(), ([42], "CUDA"))
            self.load.assert_not_called()
            self.assertEqual(attempt(), ([4, 5], "CPU"))
            app.current = "rendering"
            self.assertEqual(attempt(), ([4, 5], "CPU"))
            self.assertEqual(worker.call_count, 2)

    def test_chat_and_storyboard_share_backend_and_release_locks(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        app = SimpleNamespace(models=assistant.models.Manager(root), projects=Workspace(root), stop=self.stop,
                              available={"qwen": True})
        self.tokenizer.decode.return_value = "Wide | Empty field"
        board = app.projects.plan(app, {"ai": True, "script": "Dawn."})
        self.assertEqual(board["backend"], "CUDA")
        self.assertEqual(board["shots"], [{"camera": "Wide", "text": "Empty field"}])
        self.model.to.reset_mock()
        self.tokenizer.decode.return_value = '{"text":"Ready","actions":[]}<|im_end|>'
        self.assertEqual(assistant._local(app, "qwen", [{"role": "user", "content": "Start."}], False,
                                          self.status.append, self.stop.is_set), '{"text":"Ready","actions":[]}')
        self.assertIn("CUDA", " ".join(self.status))
        self.assertEqual(self.torch.cuda.empty_cache.call_count, 2)
        self.assertFalse(app.projects.planner.locked())
        self.assertEqual(app.models.readers, 0)


if __name__ == "__main__":
    unittest.main()
