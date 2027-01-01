"""Adversarial Trash fixtures. All paths, links and media are in a new temporary tree."""
import json
import os
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_server as api
from test_server import server


class TrashSafety(unittest.TestCase):
    request = api.StudioTests.request

    def setUp(self):
        api.StudioTests.setUp(self)
        self.outside = self.root.parent / "Other files"
        self.outside.mkdir()
        self.base = self.app.projects.base

    def listed(self):
        status, result, _ = self.request("/api/trash", dict(action="list", protected=[]))
        self.assertEqual(status, 200, result)
        return result["items"]

    def ticket(self, kind, key):
        found = [i for i in self.listed() if i["kind"] == kind and i["id"] == key]
        self.assertEqual(len(found), 1, found)
        row, = found
        self.assertTrue(row["canPurge"], row)
        return {k: row[k] for k in ("kind", "id", "receipt")}

    def act(self, action, *items):
        payload = dict(action=action, items=list(items), protected=[])
        if action == "purge":
            payload["confirmed"] = True
        status, body, _ = self.request("/api/trash", payload)
        self.assertIn(status, (200, 400, 409), body)
        return status, body

    def reject(self, action, *items):
        status, body = self.act(action, *items)
        if status == 200:
            self.assertEqual(body["changed"], 0, body)
        else:
            self.assertIn("error", body)

    def protected(self, original):
        status, result, _ = self.request("/api/trash", dict(action="list", protected=[]))
        self.assertIn(status, (200, 400, 409), result)
        if status == 200:
            for row in result["items"]:
                if row["id"] == original["id"] and row["kind"] == original["kind"]:
                    self.assertFalse(row["canPurge"], row)
        self.reject("purge", original)

    def library_item(self, with_frame=False):
        key = self.app.add(dict(api.PAYLOAD, image=api.fixture() if with_frame else ""))
        row = self.app.find(key)
        row.update(status="done", thumb=True)
        output = self.app.file(row)
        output.write_bytes(api.VIDEO)
        (self.app.data / (key + ".jpg")).write_bytes(b"poster")
        self.app.queue(dict(action="removeLibrary", confirmed=True, ids=[key]))
        return row, output, self.ticket("library", key)

    def archived(self):
        project = self.app.projects.handle
        key = project(dict(action="create", name="Test", draft={"seed": 10}))["project"]["id"]
        rev = project(dict(action="snapshot", id=key, draft={"seed": 11}))["project"]["versions"][0]
        project(dict(action="delete", ids=[key], confirmed=True))
        batch, = (self.base / "Trash").iterdir()
        return batch, batch / f"{key}.json", batch / f"{key}-{rev}.json", self.ticket("project", key)

    def redirect_directory(self, directory):
        # On Windows use a real directory reparse point without requiring symlink privileges.
        target = self.outside / directory.name
        directory.rename(target)
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(target), str(directory))
            self.assertTrue(directory.is_junction())
        else:
            directory.symlink_to(target, target_is_directory=True)
        return target

    def test_untrusted_job_filename_cannot_select_arbitrary_files(self):
        row, output, original = self.library_item()
        chosen = self.app.video / "vacation.mp4"
        sibling = self.root / "private.mp4"
        external = self.outside / "external.mp4"
        for file in (chosen, sibling, external):
            file.write_bytes(b"unrelated")
        for name in ("../private.mp4", r"..\private.mp4", str(external), chosen.name,
                     output.name + ":stream.mp4", "prefix-" + output.name, "con.mp4"):
            with self.subTest(filename=name):
                row["file"] = name
                server.save(self.app.path, self.app.jobs)
                self.protected(original)
                self.assertEqual(output.read_bytes(), api.VIDEO)
                for file in (chosen, sibling, external):
                    self.assertEqual(file.read_bytes(), b"unrelated")

    def test_non_completed_rows_never_delete_an_unrelated_matching_output(self):
        for status in ("failed", "cancelled", "missing"):
            with self.subTest(status=status):
                key = self.app.add(api.PAYLOAD)
                job = self.app.find(key)
                job.update(status=status)
                output = self.app.file(job)
                output.write_bytes(b"not a completed export")
                self.app.queue(dict(action="removeLibrary", confirmed=True, ids=[key]))
                for item in self.listed():
                    if item["id"] == key and item["canPurge"]:
                        ticket = {k: item[k] for k in ("kind", "id", "receipt")}
                        self.act("purge", ticket)
                self.assertEqual(output.read_bytes(), b"not a completed export")

    def test_replacing_output_after_review_even_with_same_size_and_timestamp(self):
        row, output, original = self.library_item()
        before = output.stat()
        previous = self.outside / output.name
        output.rename(previous)
        replacement = b"X" * before.st_size
        output.write_bytes(replacement)
        os.utime(output, ns=(before.st_atime_ns, before.st_mtime_ns))
        # A fresh review must not silently adopt a different file either.
        self.protected(original)
        self.assertEqual(output.read_bytes(), replacement)
        self.assertEqual(previous.read_bytes(), api.VIDEO)
        self.assertTrue(self.app.find(row["id"])["hiddenLibrary"])

    def test_late_shared_output_blocks_the_entire_reviewed_set(self):
        _, first, valid = self.library_item()
        _, second, changed = self.library_item()
        shared = self.outside / "family.mp4"
        os.link(second, shared)
        self.reject("purge", valid, changed)
        self.assertEqual(first.read_bytes(), api.VIDEO)
        self.assertEqual(second.read_bytes(), api.VIDEO)
        self.assertTrue(second.samefile(shared))

    def test_tampered_or_duplicate_tickets_cannot_authorize_a_batch(self):
        _, first, valid = self.library_item()
        _, second, other = self.library_item()
        for forged in (dict(other, receipt=valid["receipt"]), dict(other, path=str(first)),
                       dict(other, canPurge=True), valid):
            with self.subTest(forged=forged):
                self.reject("purge", valid, forged)
                self.reject("restore", valid, forged)
                self.assertEqual(first.read_bytes(), api.VIDEO)
                self.assertEqual(second.read_bytes(), api.VIDEO)
                self.assertTrue(self.app.find(valid["id"])["hiddenLibrary"])
                self.assertTrue(self.app.find(other["id"])["hiddenLibrary"])

    def test_hard_linked_starting_frame_never_touched(self):
        row, output, original = self.library_item(with_frame=True)
        frame = self.app.inputs / (row["id"] + ".png")
        external = self.outside / "shared.png"
        os.link(frame, external)
        before = frame.read_bytes()
        self.protected(original)
        self.assertTrue(frame.samefile(external))
        self.assertEqual(external.read_bytes(), before)
        self.assertEqual(output.read_bytes(), api.VIDEO)

    def test_output_also_bound_to_another_library_record_is_not_unique(self):
        _, output, original = self.library_item()
        other = self.app.find(self.app.add(api.PAYLOAD))
        other.update(file=output.name, status="done")
        server.save(self.app.path, self.app.jobs)
        self.protected(original)
        self.assertEqual(output.read_bytes(), api.VIDEO)

    def test_retained_retry_settings_still_reference_a_removed_source(self):
        row, output, original = self.library_item()
        self.app.available["edit"] = True
        source = dict(id="job." + row["id"], name=output.name)
        dependent = self.app.add(dict(model="edit", assets=dict(source=[source])))
        self.app.cancel_job(dependent)
        self.protected(original)
        self.assertEqual(server.media.resolve(self.app, source, server.pipeline.VID), output)
        self.assertEqual(output.read_bytes(), api.VIDEO)

    def test_unrelated_imports_and_checkpoint_notes_survive_purging_the_job(self):
        row, output, original = self.library_item()
        notes = self.app.cache / "Checkpoints" / row["id"] / "notes.txt"
        source = self.app.inputs / "Assets" / ("b" * 32 + ".mp4")
        other = self.app.video / ("copy-" + output.name)
        for path in (notes, source, other):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"unrelated media or notes")
        ticket = self.ticket("library", original["id"])
        code, _ = self.act("purge", ticket)
        self.assertEqual(code, 200)
        self.assertFalse(output.exists())
        for path in (notes, source, other):
            self.assertEqual(path.read_bytes(), b"unrelated media or notes")

    def test_cancelled_sequence_frees_only_expected_checkpoint_parts(self):
        key = self.app.add(dict(api.PAYLOAD, extend=True, duration=11, continuity="bridge"))
        self.app.cancel_job(key)
        checkpoint = self.app.cache / "Checkpoints" / key
        checkpoint.mkdir(parents=True)
        owned = ["clip0.mp4", "bridge0.png", "clip1.mp4", "bridge1.png", "clip2.mp4"]
        unrelated = ["clip3.mp4", "bridge2.png", "notes.txt", "clip-secret.mp4"]
        for name in owned + unrelated:
            (checkpoint / name).write_bytes(name.encode())
        self.app.queue(dict(action="removeLibrary", confirmed=True, ids=[key]))
        item = next(row for row in self.listed() if row["id"] == key)
        self.assertEqual(item["files"], len(owned))
        self.assertEqual(item["bytes"], sum(len(name) for name in owned))
        code, body = self.act("purge", self.ticket("library", key))
        self.assertEqual(code, 200, body)
        for name in owned:
            self.assertFalse((checkpoint / name).exists())
        for name in unrelated:
            self.assertEqual((checkpoint / name).read_bytes(), name.encode())

    def test_redirected_output_directory_is_not_followed(self):
        _, output, original = self.library_item()
        moved = self.redirect_directory(output.parent)
        self.protected(original)
        self.assertEqual((moved / output.name).read_bytes(), api.VIDEO)

    def test_hard_linked_archive_member_blocks_restore_and_purge(self):
        _, current, revision, original = self.archived()
        shared = self.outside / "shared.json"
        os.link(revision, shared)
        self.protected(original)
        self.reject("restore", original)
        self.assertTrue(shared.samefile(revision))
        self.assertTrue(current.is_file())
        self.assertFalse((self.base / current.name).exists())

    def test_redirected_archive_batch_does_not_restore_or_delete_external_records(self):
        batch, draft, revision, original = self.archived()
        moved = self.redirect_directory(batch)
        before = {file: file.read_bytes() for file in moved.iterdir()}
        self.protected(original)
        self.reject("restore", original)
        self.assertEqual(before, {file: file.read_bytes() for file in moved.iterdir()})
        self.assertFalse((self.base / draft.name).exists())
        self.assertFalse((self.base / revision.name).exists())

    def test_malformed_archive_manifest_cannot_escape_its_batch(self):
        batch, current, revision, original = self.archived()
        index = batch / "projects.json"
        record, = json.loads(index.read_bytes())
        unrelated = self.base / "voice.json"
        unrelated.write_bytes(b"[]")
        before = current.read_bytes(), revision.read_bytes()
        for forged in ([dict(record, versions=["../../voice"])],
                       [dict(record, versions=[True])],
                       [dict(record, id="../../voice")],
                       [record, dict(record)],
                       {"id": record["id"]}):
            with self.subTest(forged=forged):
                content = json.dumps(forged).encode()
                index.write_bytes(content)
                self.protected(original)
                self.reject("restore", original)
                self.assertEqual(index.read_bytes(), content)
                self.assertEqual((current.read_bytes(), revision.read_bytes()), before)
                self.assertEqual(unrelated.read_bytes(), b"[]")
                self.assertFalse((self.base / current.name).exists())

    def test_incomplete_or_corrupt_revision_cannot_be_purged(self):
        _, draft, revision, original = self.archived()
        revision.rename(self.outside / revision.name)
        self.protected(original)
        revision.write_bytes(b'{"assets":')
        self.protected(original)
        self.assertTrue(draft.is_file())
        self.assertEqual(revision.read_bytes(), b'{"assets":')

    def test_unrelated_files_inside_a_project_batch_are_never_recursively_deleted(self):
        batch, _, _, original = self.archived()
        private = batch / "Imports" / "example.mov"
        private.parent.mkdir()
        private.write_bytes(b"original media")
        loose = batch / (original["id"] + "-1234.json")
        loose.write_bytes(b"unindexed")
        for item in self.listed():
            if item["id"] == original["id"] and item["canPurge"]:
                ticket = {k: item[k] for k in ("kind", "id", "receipt")}
                code, result = self.act("purge", ticket)
                self.assertEqual(code, 200, result)
                # Leaving unrelated items behind must not corrupt the archive index.
                self.library_item()
        self.assertEqual(private.read_bytes(), b"original media")
        self.assertEqual(loose.read_bytes(), b"unindexed")
