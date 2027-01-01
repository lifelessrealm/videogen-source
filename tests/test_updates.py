"""Offline update tests. Ephemeral keys, tiny archives and isolated temporary app folders only."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import zipfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import model_manager
import updates
import update_worker as worker


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.private = Ed25519PrivateKey.generate()
        self.public = self.private.public_key().public_bytes_raw()
        self.next = f"{updates.number(updates.VERSION)[0] + 1}.0.0"
        self.app = SimpleNamespace(root=self.root, data=self.root / "Data", models=model_manager.Manager(self.root),
                                   current=None, jobs=[], assistant=SimpleNamespace(thread=None),
                                   window=Mock(), lock=threading.RLock())
        self.updater = updates.Updater(self.app)
        self.fetch = self.enterContext(patch.object(updates, "fetch", side_effect=AssertionError("unexpected fetch")))
        self.popen = self.enterContext(patch.object(updates.subprocess, "Popen", side_effect=AssertionError("unexpected launch")))

    def archive(self, extra=None):
        members = {
            "studio/version.txt": self.next, "studio/server.py": "# fixture", "studio/desktop_host.py": "# fixture",
            "studio/update_worker.py": "# fixture", "studio/web/index.html": "<html></html>",
            "studio/web/app.js": "// fixture", "studio/release-key.txt": self.public.hex(),
        }
        if extra:
            members.update(extra)
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w") as z:
            for name, data in members.items():
                z.writestr(name, data)
        return raw.getvalue()

    def metadata(self, archive, version=None, catalog=1):
        return dict(product="videogen-desktop-v1", version=version or self.next, notes="Fixture",
                    files={updates.PACKAGE: dict(bytes=len(archive), sha256=hashlib.sha256(archive).hexdigest())},
                    catalog=dict(schema=1, version=catalog, packs={}))

    def signed(self, info):
        content = json.dumps(info).encode()
        return json.dumps(dict(payload=base64.b64encode(content).decode(),
                               signature=base64.b64encode(self.private.sign(content)).decode())).encode()

    def verifier(self):
        original = updates.verified
        return patch.object(updates, "verified", side_effect=lambda raw: original(raw, self.public))

    def test_ephemeral_signature_tamper_and_wrong_product(self):
        info = self.metadata(self.archive())
        raw = self.signed(info)
        self.assertEqual(updates.verified(raw, self.public), info)
        envelope = json.loads(raw)
        bad = dict(info, notes="tampered")
        envelope["payload"] = base64.b64encode(json.dumps(bad).encode()).decode()
        for blob in (b"{}", b"broken", json.dumps(envelope).encode(),
                     self.signed(dict(info, product="other")), self.signed(dict(info, version="invalid"))):
            with self.assertRaises(ValueError):
                updates.verified(blob, self.public)
        with self.assertRaises(ValueError):
            updates.verified(raw, Ed25519PrivateKey.generate().public_key().public_bytes_raw())

    def test_archive_checks_digest_version_and_traversal(self):
        archive = self.archive()
        meta = self.metadata(archive)
        target = self.root / "valid"
        updates.extract(archive, meta, target)
        self.assertEqual((target / "studio/version.txt").read_text(), self.next)
        with self.assertRaises(ValueError):
            updates.extract(archive[:-1] + bytes([archive[-1] ^ 1]), meta, self.root / "tampered")
        with self.assertRaises(ValueError):
            updates.extract(archive, dict(meta, version="0.0.1"), self.root / "wrong-version")
        for index, path in enumerate(("../outside.txt", "studio/../../outside.txt", r"studio\..\outside.txt",
                                      "studio/web/../../outside.txt", "Data/library.json", "Models/weights.bin",
                                      "studio/runnable.exe")):
            blob = self.archive({path: "unsafe"})
            with self.subTest(path=path), self.assertRaises(ValueError):
                updates.extract(blob, self.metadata(blob), self.root / f"stage-{index}")
        self.assertFalse((self.root / "outside.txt").exists())
        self.assertFalse((self.app.data / "library.json").exists())

    def test_independent_catalog_cache_preferences_and_conflict(self):
        current = self.signed(self.metadata(self.archive(), updates.VERSION, catalog=3))
        self.fetch.side_effect = [current, self.signed(self.metadata(self.archive(), catalog=2))]
        with self.verifier():
            state = self.updater.handle({"action": "check"})
            self.assertEqual(state["catalog"], 3)
            self.assertFalse(state["available"])
            self.assertEqual(self.updater.cache.read_bytes(), current)
            self.updater.handle(dict(action="automatic", value=False))
            state = self.updater.handle({"action": "check"})
            self.assertTrue(state["available"])
            self.assertEqual(state["catalog"], 3)
            self.updater.handle(dict(action="later"))
            self.app.models = model_manager.Manager(self.root)
            restarted = updates.Updater(self.app).state()
            self.assertEqual(restarted["catalog"], 3)
            self.assertEqual(restarted["snooze"], self.next)
            self.assertFalse(restarted["automatic"])
            self.updater.cache.write_bytes(b"invalid")
            self.app.models = model_manager.Manager(self.root)
            self.assertEqual(updates.Updater(self.app).catalog, 0)
        self.assertEqual(self.fetch.call_count, 2)

    def test_reject_downgrade_mismatch_and_busy_queue(self):
        for version in ("0.0.1", updates.VERSION):
            self.updater.offer = self.metadata(self.archive(), version)
            with self.assertRaisesRegex(ValueError, "newer"):
                self.updater.install(version)
        self.updater.offer = self.metadata(self.archive())
        with self.assertRaisesRegex(ValueError, "newer"):
            self.updater.install("9.9.9")
        live = self.root / "studio"
        live.mkdir()
        (self.root / ".studio-env").mkdir()
        (self.root / ".studio-env/pyvenv.cfg").touch()
        self.app.jobs = [dict(status="queued")]
        with patch.object(updates, "HERE", live):
            with self.assertRaisesRegex(ValueError, "queue"):
                self.updater.install(self.next)
            self.app.jobs = []
            self.app.assistant.thread = Mock()
            self.app.assistant.thread.is_alive.return_value = True
            with self.assertRaisesRegex(ValueError, "assistant"):
                self.updater.install(self.next)
        self.assertFalse(self.updater.restarting)
        self.fetch.assert_not_called()
        self.popen.assert_not_called()

    def test_bad_archive_never_replaces_live_studio(self):
        live = self.root / "studio"
        live.mkdir()
        (live / "server.py").write_text("existing")
        (self.root / ".studio-env").mkdir()
        (self.root / ".studio-env/pyvenv.cfg").touch()
        self.updater.offer = self.metadata(self.archive())
        self.fetch.side_effect = None
        self.fetch.return_value = b"invalid"
        with patch.object(updates, "HERE", live):
            result = self.updater.handle(dict(action="install", version=self.next))
        self.assertIn("error", result)
        self.assertFalse(self.updater.restarting)
        self.assertEqual((live / "server.py").read_text(), "existing")
        self.assertFalse(list(self.root.glob("studio-update-*")))
        self.popen.assert_not_called()
        self.app.window.destroy.assert_not_called()


class LaunchRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.stage = self.root / "studio-update-test"
        self.data = self.root / "Data"
        self.user_files = {"Data/Projects/example.json": "project", "Data/library.json": "library",
                           "Models/demo.safetensors": "weights", "Videos/render.mp4": "movie"}
        for path, data in self.user_files.items():
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(data)
        for folder, content in [(self.root, "original"), (self.stage, "new")]:
            for path in ("studio/server.py", ".studio-env/pyvenv.cfg"):
                file = folder / path
                file.parent.mkdir(parents=True)
                file.write_text(content)
        self.launch = self.enterContext(patch.object(worker, "launch"))

    def assert_install(self, expected):
        for path in ("studio/server.py", ".studio-env/pyvenv.cfg"):
            self.assertEqual((self.root / path).read_text(), expected)
        for path, data in self.user_files.items():
            self.assertEqual((self.root / path).read_text(), data)
        for path in ("Projects/example.json", "library.json"):
            self.assertEqual((self.stage / "previous" / path).read_text(), (self.data / path).read_text())
        self.assertFalse((self.stage / "previous/Models").exists())

    def test_successful_launch_keeps_backup_and_consumes_ready_marker(self):
        def launch(root, nonce):
            self.assertEqual(root, self.root)
            self.assertRegex(nonce, r"^[a-f0-9]{32}$")
            with patch.dict(os.environ, VIDEOGEN_HEALTH=nonce):
                app = SimpleNamespace(data=self.data)
                updates.Updater(app).handle(dict(action="ready"))
            self.assertTrue((self.data / ("ready-" + nonce)).exists())
            return Mock()
        self.launch.side_effect = launch
        self.assertTrue(worker.swap(self.root, self.stage))
        self.assert_install("new")
        self.assertEqual((self.stage / "previous/studio/server.py").read_text(), "original")
        self.assertEqual((self.stage / "previous/.studio-env/pyvenv.cfg").read_text(), "original")
        self.assertFalse(list(self.data.glob("ready-*")))

    def test_resume_project_only_after_authenticated_restart(self):
        app = SimpleNamespace(data=self.data)
        with patch.dict(os.environ, VIDEOGEN_HEALTH='b'*32, VIDEOGEN_REOPEN_PROJECT='a'*24):
            updater=updates.Updater(app)
            self.assertEqual(updater.handle({'action':'ready'})['resume'],'a'*24)
            self.assertNotIn('resume',updater.handle({'action':'ready'}))
        with patch.dict(os.environ, VIDEOGEN_HEALTH='b'*32, VIDEOGEN_REOPEN_PROJECT='../untrusted'):
            self.assertNotIn('resume',updates.Updater(app).handle({'action':'ready'}))

    def test_child_exits_without_health_marker_and_old_app_relaunches(self):
        self.launch.return_value.poll.return_value = 1
        with patch.object(worker, "__file__", str(self.stage / "apply.py")):
            worker.main()
        self.assert_install("original")
        self.assertEqual((self.stage / "failed-studio/server.py").read_text(), "new")
        self.assertEqual(self.launch.call_count, 2)
        self.launch.assert_called_with(self.root, "")
        updater = updates.Updater(SimpleNamespace(data=self.data))
        self.assertTrue(updater.handle(dict(action="ready"))["recovered"])
        self.assertNotIn("recovered", updater.handle(dict(action="ready")))

    def test_failed_process_creation_rolls_back(self):
        self.launch.side_effect = OSError("simulated launch error")
        self.assertFalse(worker.swap(self.root, self.stage))
        self.assert_install("original")

    def test_unresponsive_candidate_stops_after_deadline_and_rolls_back(self):
        child = self.launch.return_value
        child.poll.return_value = None
        child.wait.side_effect = [worker.subprocess.TimeoutExpired("test candidate", 10), 1]
        clock = Mock()
        clock.monotonic.side_effect = [0, 151]
        with patch.object(worker, "time", clock):
            self.assertFalse(worker.swap(self.root, self.stage))
        child.terminate.assert_called_once()
        child.kill.assert_called_once()
        self.assertEqual(child.wait.call_count, 2)
        self.assert_install("original")

    def test_missing_staged_files_restore_original(self):
        (self.stage / "studio").rename(self.stage / "incomplete")
        with self.assertRaises(OSError):
            worker.swap(self.root, self.stage)
        self.assert_install("original")
        self.launch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
