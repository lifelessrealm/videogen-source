"""Offline tests for pinned local 3D packs, isolated inference and GLB export."""
import hashlib
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_media as api
import engine
import model_manager as mm
import runtimes as rt
import tripo


class TripoRuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.setup = rt.Runtime(self.root)

    def test_pinned_sources_and_wheels(self):
        for key in ("triposr", "triposg"):
            spec = tripo.SPECS[key]
            self.assertRegex(spec["revision"], r"^[a-f0-9]{40}$")
            self.assertIn("LICENSE", spec["source"])
            self.assertTrue("MIT" in mm.CATALOG[key].note)
            self.assertFalse(mm.CATALOG[key].requires)
            for name, digest in spec["source"].items():
                self.assertRegex(digest, r"^[a-f0-9]{64}$")
                self.assertNotIn("flashvdm", name.lower())
            for item in mm.CATALOG[key].files:
                self.assertRegex(item.url, r"^https://huggingface\.co/(VAST-AI/TripoSG|stabilityai/TripoSR|facebook/dino-vitb16)/resolve/[a-f0-9]{40}/")
                self.assertEqual(mm._path(self.root, item), self.root / item.path)
                self.assertIn(Path(item.path).suffix, (".json", ".safetensors", ".ckpt", ".yaml"))
                with self.assertRaises(ValueError):
                    mm.Artifact("TripoSR/../x", item.url, item.size, item.sha256)
        for line in tripo.LOCK.read_text().splitlines():
            if line and not line.startswith("#"):
                self.assertIn("==", line)
                self.assertRegex(line, r"--hash=sha256:[a-f0-9]{64}")

    def test_hardware_restrictions(self):
        with (patch.object(self.setup, "backend", return_value="cuda"),
              patch.object(rt.subprocess, "check_output", return_value=b"6144\n"),
              patch.object(rt, "_download") as download):
            with self.assertRaisesRegex(ValueError, "8 GB"):
                self.setup._prepare_tripo("triposg", Mock(), lambda: False)
            download.assert_not_called()
        with (patch.object(mm.platform, "system", return_value="Darwin"),
              patch.object(mm.platform, "machine", return_value="arm64")):
            self.assertFalse(mm._restriction("triposr"))
            self.assertIn("NVIDIA", mm._restriction("triposg"))
        with (patch.object(mm.platform, "system", return_value="Windows"),
              patch.object(mm.shutil, "which", return_value=None)):
            self.assertFalse(mm._restriction("triposr"))
            self.assertIn("NVIDIA", mm._restriction("triposg"))

    def test_install_integrity_and_unlisted_modules(self):
        for path in (self.setup.uv, rt._python(self.setup.core)):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        data = b"# fixture"
        digest = hashlib.sha256(data).hexdigest()
        key = "triposr"
        spec = tripo.SPECS[key]

        def fetch(url, sha, target, *_):
            self.assertIn(spec["revision"], url)
            self.assertEqual(sha, digest)
            target.write_bytes(data)

        def run(args, cancelled):
            if args[1] == "venv":
                python = rt._python(self.setup.tripo_env)
                python.parent.mkdir(parents=True)
                python.touch()
            elif args[1] == "pip":
                self.assertIn("--require-hashes", args)
                self.assertIn("--only-binary", args)
                self.assertIn(tripo.LOCK, args)
            else:
                self.assertEqual(args[1:4], ["-I", "-B", tripo.SCRIPT])
                self.assertEqual(args[-1], "--check")

        with (patch.dict(spec, source={"tsr/one.py": digest}),
              patch.object(rt, "_download", side_effect=fetch) as download,
              patch.object(self.setup, "_command", side_effect=run) as command):
            self.setup.prepare(key, Mock(), lambda: False)
            self.assertTrue(self.setup.ready(key))
            self.setup.prepare(key, Mock(), lambda: False)
            download.assert_called_once()
            self.assertEqual(command.call_count, 3)
            parent = tripo.source_dir(self.setup.runtime, key)
            (parent / "tsr/extra.py").write_bytes(b"# ignored")
            tripo._stage_code(self.setup.runtime, key, self.root / "stage")
            self.assertFalse((self.root / "stage/tsr/extra.py").exists())
            (parent / "tsr/one.py").write_bytes(b"# edited")
            self.assertFalse(self.setup.ready(key))
            with self.assertRaisesRegex(ValueError, "checksum"):
                tripo._stage_code(self.setup.runtime, key, self.root / "other")

    def test_reject_tampered_checkpoint_before_loading(self):
        data = b"fixture"
        row = dict(path="TripoSR/model.ckpt", size=len(data), sha256=hashlib.sha256(data).hexdigest())
        path = self.root / "model.ckpt"
        fake = Mock()
        with (patch.dict(tripo.SPECS["triposr"], weights=[row]),
              patch.dict(sys.modules, torch=fake)):
            path.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "checksum"):
                tripo._load_state_sr(self.root)
            fake.load.assert_not_called()
            path.write_bytes(data)
            tripo._load_state_sr(self.root)
            self.assertEqual(fake.load.call_args.kwargs, {"map_location": "cpu", "weights_only": True})


class TripoIntegrationTests(unittest.TestCase):
    request = api.MediaTests.request
    setUp = api.MediaTests.setUp
    upload_raw = api.MediaTests.upload_raw
    upload = api.MediaTests.upload
    enqueue = api.MediaTests.enqueue
    reject = api.MediaTests.reject
    work = api.MediaTests.work

    def test_queue_and_local_glb_export_without_comfy(self):
        src = self.upload("cutout.png", api.sheet())
        jobs = []
        for key in ("triposr", "triposg"):
            args = dict(model="mesh", method=key, assets={"source": [src]})
            self.reject(**args)
            self.app.available[key] = True
            self.reject(**args, layout="pair")
            job = self.enqueue(**args, detail="draft", seed=27, motion="sway", finish="gloss", texture=True)
            self.assertFalse(job["settings"]["texture"])
            jobs.append(job)

        def infer(app, key, folder, job, detail, seed, update, cancelled):
            self.assertEqual(folder.name, tripo.SPECS[key]["name"])
            self.assertEqual((detail, seed), ("draft", 27))
            with Image.open(job / "input.png") as image:
                self.assertEqual(image.size, (512, 512))
                self.assertEqual(image.getpixel((0, 0)), (128 if key == "triposr" else 255,)*3)
            pts = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], np.float32)
            tri = np.array([[0, 1, 2], [3, 2, 1], [1, 3, 0], [2, 3, 0]], np.uint32)
            np.savez(job / "mesh.npz", points=pts, normals=pts, colors=pts, faces=tri)

        self.app.start_comfy = True
        with (patch.object(self.app, "ensure_engine") as comfy, patch.object(tripo, "run", side_effect=infer)):
            self.work(*jobs)
            comfy.assert_not_called()
        for job in jobs:
            raw = self.app.file(job).read_bytes()
            length, kind = struct.unpack_from("<I4s", raw, 12)
            self.assertEqual(kind, b"JSON")
            doc = json.loads(raw[20:20+length])
            mesh = doc["meshes"][0]
            self.assertIn("COLOR_0", mesh["primitives"][0]["attributes"])
            self.assertEqual(mesh["name"], tripo.SPECS[job["settings"]["method"]]["name"])
            self.assertTrue(doc["animations"])
            self.assertTrue(doc["skins"])

    def test_cancel_stops_private_worker(self):
        with patch.object(tripo.subprocess, "Popen") as spawn:
            worker = spawn.return_value
            worker.poll.return_value = None
            with self.assertRaises(engine.Cancelled):
                tripo.run(self.app, "triposr", self.root, self.root, "draft", 9, Mock(), lambda: True)
            worker.terminate.assert_called_once()
            worker.wait.assert_called_once()


if __name__ == "__main__":
    unittest.main()
