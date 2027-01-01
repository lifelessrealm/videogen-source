"""Manual pack import and reviewed uninstall. Uses only local byte fixtures."""
import json
import os
import threading
import unittest
from unittest.mock import Mock, patch

import test_model_manager as fixture
from test_model_manager import mm, DATA, FILE, SECOND


class FileTests(unittest.TestCase):
    finish = fixture.ModelManagerTests.finish
    start = fixture.ModelManagerTests.start

    def setUp(self):
        fixture.ModelManagerTests.setUp(self)
        self.src = self.root / "User originals"
        self.src.mkdir()
        self.original = self.src / "renamed local weights.gguf"
        self.original.write_bytes(DATA)

    def copy(self, path=None, key="demo"):
        return self.m.post(dict(action="import", folder=str(self.folder), id=key,
                                source=str(path if path else self.original)))

    def pack(self, key="demo"):
        return next(p for p in self.m.state()["packs"] if p["id"] == key)

    def removal(self, key="demo"):
        preview = self.pack(key)["removal"]
        self.assertIsNotNone(preview)
        return dict(action="uninstall", folder=str(self.folder), id=key, confirmed=True,
                    receipt=preview["receipt"])

    def test_renamed_single_import_restart_uninstall(self):
        self.m.prepare = Mock()
        self.assertTrue(self.copy()["busy"])
        self.finish()
        self.m.prepare.assert_called_once()
        self.m.opener.open.assert_not_called()
        self.assertEqual(self.dest.read_bytes(), DATA)
        self.assertEqual(self.pack()["files"][0]["sha256"], FILE.sha256)
        self.assertEqual(self.pack()["removal"]["files"], [FILE.path])
        self.assertEqual(self.pack()["removal"]["size"], len(DATA))
        self.assertFalse(self.pack()["removal"]["previous"])
        sibling = self.dest.with_name("private.txt")
        sibling.write_text("keep")
        old = self.removal()
        self.m = mm.Manager(self.root)
        self.assertTrue(self.m.available()["demo"])
        with self.assertRaises(ValueError):
            self.m.post(old)  # stale preview from a different session
        self.m.post(self.removal())
        self.finish()
        self.assertFalse(self.dest.exists())
        self.assertEqual(sibling.read_text(), "keep")
        self.assertEqual(self.original.read_bytes(), DATA)
        self.assertFalse(mm.Manager(self.root).available()["demo"])
        self.assertFalse(self.pack()["removal"])

    def test_multifile_pack_bad_checksum_no_partial_writes(self):
        multi = {"demo": mm.Pack("Multi", "Image", "", (FILE, SECOND))}
        self.enterContext(patch.object(mm, "CATALOG", multi))
        self.m = mm.Manager(self.root)
        with self.assertRaisesRegex(ValueError, "folder"):
            self.copy()
        (self.src / "test.safetensors").write_bytes(DATA)
        second = self.src / SECOND.path
        second.parent.mkdir()
        second.write_bytes(b"x" * len(DATA))
        self.copy(self.src)
        self.finish("error")
        self.assertIn("SHA-256", self.m.transfer["message"])
        self.assertFalse(self.dest.exists())
        self.assertFalse(list(self.folder.rglob(".vg-*")))
        second.write_bytes(DATA)
        self.copy(self.src)
        self.finish()
        self.assertEqual(len(self.pack()["removal"]["files"]), 2)
        # Failure committing the updated receipts must put both files back.
        with patch.object(self.m, "_save", side_effect=OSError("disk full")):
            self.m.post(self.removal())
            self.finish("error")
        self.assertTrue(self.pack()["installed"])
        self.assertFalse(list(self.folder.rglob(".vg-*")))
        self.m.post(self.removal())
        self.finish()
        self.assertFalse(self.dest.exists())
        self.assertFalse((self.folder / SECOND.path).exists())
        self.assertEqual(second.read_bytes(), DATA)

    def test_preserve_original_in_place_even_on_restart(self):
        self.dest.parent.mkdir(parents=True)
        self.dest.write_bytes(DATA)
        self.copy(self.dest)
        self.finish()
        self.assertTrue(self.pack()["verified"])
        self.assertIsNone(self.pack()["removal"])
        self.m = mm.Manager(self.root)
        self.assertIsNone(self.pack()["removal"])
        self.start()
        self.finish()
        self.assertIsNone(self.pack()["removal"])
        self.assertEqual(self.dest.read_bytes(), DATA)

    def test_preserve_conflicting_target(self):
        self.dest.parent.mkdir(parents=True)
        damaged = b"?" * len(DATA)
        self.dest.write_bytes(damaged)
        self.copy()
        self.finish("error")
        self.assertEqual(self.dest.read_bytes(), damaged)
        self.assertIsNone(self.pack()["removal"])

    def test_download_receipt_and_dependency(self):
        self.start("two")
        self.finish()
        self.assertIsNone(self.pack()["removal"])
        self.assertIn("Second", self.pack()["protection"])
        self.m.post(self.removal("two"))
        self.finish()
        self.m.post(self.removal())
        self.finish()
        self.assertFalse(self.dest.exists())

    def test_protect_shared_weights(self):
        packs = {"demo": fixture.PACKS["demo"], "other": mm.Pack("Other", "Image", "", (FILE,))}
        self.enterContext(patch.object(mm, "CATALOG", packs))
        self.m = mm.Manager(self.root)
        self.copy()
        self.finish()
        self.assertIsNone(self.pack()["removal"])
        self.assertIsNone(self.pack("other")["removal"])

    def test_protect_previous_or_other_folder(self):
        self.start()
        self.finish()
        old = self.removal()
        self.m.post(dict(action="save", folder=str(self.m.default)))
        self.finish()
        self.assertTrue(self.pack()["installed"])
        self.assertIsNone(self.pack()["removal"])
        with self.assertRaises(ValueError):
            self.m.post(old)
        self.assertEqual(self.dest.read_bytes(), DATA)
        # A pre-ownership receipt for an external folder never enables deletion.
        payload = json.loads(self.m.config.read_text())
        payload.pop("owned")
        payload["folder"] = str(self.folder)
        self.m.config.write_text(json.dumps(payload))
        self.m = mm.Manager(self.root)
        self.assertIsNone(self.pack()["removal"])

    def test_legacy_default_requires_additional_confirmation(self):
        self.folder = self.m.default
        self.start()
        self.finish()
        payload = json.loads(self.m.config.read_text())
        payload.pop("owned")
        self.m.config.write_text(json.dumps(payload))
        self.m = mm.Manager(self.root)
        self.assertTrue(self.pack()["removal"]["previous"])
        with self.assertRaises(ValueError):
            self.m.post(self.removal())
        self.m.post(dict(self.removal(), reviewPrevious=True))
        self.finish()
        self.assertFalse((self.folder / FILE.path).exists())

    def test_tampered_contents_same_timestamp_never_deleted(self):
        self.start()
        self.finish()
        request = self.removal()
        with self.assertRaises(ValueError):
            self.m.post(dict(request, confirmed=False))
        with self.assertRaises(ValueError):
            self.m.post(dict(request, receipt="bad"))
        before = self.dest.stat()
        damaged = b"X" * len(DATA)
        self.dest.write_bytes(damaged)
        os.utime(self.dest, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.m.post(request)
        self.finish("error")
        self.assertEqual(self.dest.read_bytes(), damaged)
        self.assertFalse(self.pack()["installed"])
        self.assertIsNone(self.pack()["removal"])

    def test_cancellation_and_busy(self):
        def pause(path, tick):
            active.set()
            resume.wait(5)
            return digest(path, tick)
        digest = self.m._digest
        for importing in (True, False):
            if not importing:
                self.copy()
                self.finish()
            active, resume = threading.Event(), threading.Event()
            with patch.object(self.m, "_digest", side_effect=pause):
                if importing:
                    self.copy()
                else:
                    self.m.post(self.removal())
                try:
                    self.assertTrue(active.wait(3))
                    self.assertTrue(self.m.state()["busy"])
                    with self.assertRaises(ValueError):
                        self.copy()
                    self.m.post(dict(action="cancel"))
                finally:
                    resume.set()
                self.finish("cancelled")
            self.assertEqual(self.dest.exists(), not importing)
            self.assertEqual(self.original.read_bytes(), DATA)
            self.assertFalse(list(self.folder.rglob(".vg-*")))

    def test_reject_hard_links_and_untrusted_paths(self):
        for path in ("relative", "https://example.org/file", str(self.src / ".." / "other")):
            with self.assertRaises(ValueError):
                self.copy(path)
        self.folder = self.root / "Projects" / "models"
        with self.assertRaises(ValueError):
            self.copy()
        self.folder = self.root / "External models"
        linked = self.root / "linked"
        os.link(self.original, linked)
        with self.assertRaises(ValueError):
            self.copy(linked)
        linked.unlink()
        self.copy()
        self.finish()
        remove = self.removal()
        os.link(self.dest, linked)
        self.assertIsNone(self.pack()["removal"])
        with self.assertRaises(ValueError):
            self.m.post(remove)
        self.assertEqual(linked.read_bytes(), DATA)

    def test_no_space_and_no_active_readers(self):
        with patch.object(mm, "_free", return_value=0):
            self.copy()
            self.finish("error")
            self.assertFalse(self.dest.exists())
        self.copy()
        self.finish()
        with self.m.reader():
            with self.assertRaises(ValueError):
                self.copy()
            with self.assertRaises(ValueError):
                self.m.post(self.removal())
