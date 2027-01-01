"""Offline queue and Recent API behavior. Every job and output lives in a fixture."""
import json
import unittest
from unittest.mock import patch

import test_server as api
from test_server import server


class QueueManagementTests(unittest.TestCase):
    setUp = api.StudioTests.setUp
    request = api.StudioTests.request
    run_worker = api.StudioTests.run_worker

    def queue(self, action, expected=200, **fields):
        status, response, _ = self.request("/api/queue", dict(action=action, **fields))
        self.assertEqual(status, expected, response)
        return response

    def jobs(self):
        status, response, _ = self.request("/api/state")
        self.assertEqual(status, 200)
        return {j["id"]: j for j in response["jobs"]}

    def reopen(self):
        self.app = self.fake_server.studio = server.Studio(self.root)

    def test_review_required_and_only_reviewed_queue_entries_removed(self):
        a, b, c, newer = [self.app.add(api.PAYLOAD) for _ in range(4)]
        self.app.find(b)["status"] = "failed"
        self.app.cancel_job(c)
        for action, fields in (
            ("remove", {"id": a}),
            ("remove", {"id": a, "confirmed": 1}),
            ("clear", {"ids": [a, b]}),
            ("clear", {"ids": [], "confirmed": True}),
            ("clear", {"ids": [a, 1], "confirmed": True}),
            ("clear", {"ids": a, "confirmed": True}),
        ):
            self.queue(action, expected=400, **fields)
        self.assertEqual(set(self.jobs()), {a, b, c, newer})
        first = self.queue("remove", id=b, confirmed=True)
        self.assertEqual(first["removed"], 1)
        self.assertEqual(set(self.jobs()), {a, c, newer})
        result = self.queue("clear", ids=[a, a, b, c], confirmed=True)
        self.assertEqual(result["removed"], 2)
        self.assertFalse(result["stopping"])
        self.assertEqual(set(self.jobs()), {newer})
        self.assertEqual([j["id"] for j in json.loads(self.app.path.read_text())], [newer])

    def test_remove_preserves_existing_media_input_checkpoint_and_unrelated_files(self):
        key = self.app.add(dict(api.PAYLOAD, image=api.fixture()))
        job = self.app.find(key)
        self.app.cancel_job(key)
        checkpoint = self.app.cache / "Checkpoints" / key
        checkpoint.mkdir(parents=True)
        initial = self.app.inputs / (key + ".png")
        originals = {self.app.file(job): b"already saved", checkpoint / "clip0.mp4": b"checkpoint",
                     self.app.data / (key + ".jpg"): b"poster", self.root / "keep.txt": b"notes"}
        for path, data in originals.items():
            path.write_bytes(data)
        originals[initial] = initial.read_bytes()
        self.queue("remove", id=key, confirmed=True)
        self.reopen()
        self.assertNotIn(key, self.jobs())
        for path, data in originals.items():
            self.assertEqual(path.read_bytes(), data)

    def test_library_removal_preserves_project_media_and_recent_preferences(self):
        key = self.app.add(api.PAYLOAD)
        with patch.object(server.pipeline, "probe", return_value={}):
            self.run_worker(lambda url, opts, image, target, *args: target.write_bytes(api.VIDEO))
        self.queue("hideRecent", id=key)
        before = self.jobs()[key]
        for ids, confirmed in (([key], False), ([key], 1), ([], True), (key, True), ([key, 5], True)):
            self.queue("removeLibrary", expected=400, ids=ids, confirmed=confirmed)
        self.assertEqual(self.jobs()[key], before)
        self.assertEqual(self.queue("removeLibrary", ids=[key, key], confirmed=True)["changed"], [key])
        self.reopen()
        self.assertEqual(self.jobs()[key], dict(before, hiddenLibrary=True))
        self.assertEqual(self.request("/media/" + key)[1], api.VIDEO)
        self.assertEqual(self.queue("removeLibrary", ids=[key], confirmed=True)["changed"], [])
        self.assertEqual(self.queue("restoreLibrary", ids=[key])["changed"], [key])
        self.reopen()
        self.assertEqual(self.jobs()[key], before)

    def test_library_clear_skips_active_and_unreviewed_items(self):
        a, b, c, d, e, f = [self.app.add(api.PAYLOAD) for _ in range(6)]
        for key, status in zip([a, b, c, d, e, f], ["queued","rendering","stopping","failed","cancelled","done"]):
            self.app.find(key)["status"] = status
        self.app.current = b
        affected = self.queue("removeLibrary", ids=[a,b,c,d,e,"stale"], confirmed=True)["changed"]
        self.assertEqual(set(affected), {d,e})
        self.assertFalse(self.app.cancel.is_set())
        self.assertEqual({k for k, v in self.jobs().items() if v.get("hiddenLibrary")}, {d,e})
        self.queue("retry", id=d)
        self.assertNotIn("hiddenLibrary", self.jobs()[d])
        self.assertTrue(self.jobs()[e]["hiddenLibrary"])

    def test_hidden_recent_is_reversible_across_restart_and_retains_playback(self):
        key = self.app.add(api.PAYLOAD)
        with patch.object(server.pipeline, "probe", return_value={}):
            self.run_worker(lambda url, opts, image, target, *args: target.write_bytes(api.VIDEO))
        before = self.jobs()[key]
        self.queue("hideRecent", id=key)
        self.reopen()
        self.assertEqual(self.jobs()[key], dict(before, hiddenRecent=True))
        self.assertEqual(self.request("/media/" + key)[1], api.VIDEO)
        self.assertEqual(self.queue("clear", ids=[key], confirmed=True)["removed"], 0)
        self.assertEqual(self.queue("remove", id=key, confirmed=True)["removed"], 0)
        self.queue("showRecent", id=key)
        self.reopen()
        self.assertEqual(self.jobs()[key], before)
        self.assertEqual(self.request("/media/" + key)[1], api.VIDEO)
        self.queue("hideRecent", id="missing", expected=400)
        self.queue("showRecent", id="missing", expected=400)

    def test_queued_job_can_be_hidden_without_cancelling_render(self):
        key = self.app.add(api.PAYLOAD)
        self.queue("hideRecent", id=key)
        self.assertEqual(self.jobs()[key]["status"], "queued")
        with patch.object(server.pipeline, "probe", return_value={}):
            self.run_worker(lambda url, opts, image, target, *args: target.write_bytes(api.VIDEO))
        self.assertTrue(self.jobs()[key]["hiddenRecent"])
        self.assertEqual(self.jobs()[key]["status"], "done")
        self.queue("showRecent", id=key)
        self.assertNotIn("hiddenRecent", self.jobs()[key])

    def test_stop_active_and_clear_reviewed_queued_jobs_only(self):
        current, waiting, keep = [self.app.add(api.PAYLOAD) for _ in range(3)]
        cancelled_path = self.app.file(self.app.find(current))
        observed, order = [], []

        def render(url, options, image, target, progress, cancelled):
            order.append(self.app.current)
            if self.app.current == current:
                code, result, _ = self.request("/api/queue", {
                    "action": "clear", "ids": [current, waiting], "stopId": current, "confirmed": True})
                observed.append((code, result, cancelled(), self.app.find(current)["status"]))
            target.write_bytes(api.VIDEO)

        with patch.object(server.pipeline, "probe", return_value={}):
            self.run_worker(render, rounds=2)
        self.assertEqual(order, [current, keep])
        self.assertEqual(observed, [(200, dict(ok=True, removed=1, stopping=True), True, "stopping")])
        self.assertFalse(cancelled_path.exists())
        self.assertEqual(set(self.jobs()), {keep})
        self.assertEqual(self.jobs()[keep]["status"], "done")
        self.assertEqual(self.request("/media/" + keep)[1], api.VIDEO)

    def test_stale_confirmation_cannot_stop_another_active_render(self):
        current, waiting = [self.app.add(api.PAYLOAD) for _ in range(2)]
        observed = []

        def render(url, options, image, target, progress, cancelled):
            code, result, _ = self.request("/api/queue", {
                "action": "clear", "ids": [current, waiting], "stopId": waiting, "confirmed": True})
            observed.append((code, result["removed"], result["stopping"], cancelled()))
            target.write_bytes(api.VIDEO)

        with patch.object(server.pipeline, "probe", return_value={}):
            self.run_worker(render)
        self.assertEqual(observed, [(200, 1, False, False)])
        self.assertEqual(set(self.jobs()), {current})
        self.assertEqual(self.request("/media/" + current)[1], api.VIDEO)

    def test_pause_after_confirmed_stop_cannot_resurrect_removed_job(self):
        key = self.app.add(api.PAYLOAD)
        observed = []

        def render(url, options, image, target, progress, cancelled):
            observed.append(self.request("/api/queue", dict(
                action="remove", id=key, stopId=key, confirmed=True))[0])
            observed.append(self.request("/api/queue", dict(action="pause"))[0])
            server.pipeline.checked(cancelled)

        with (patch.object(self.app.stop, "wait", side_effect=[False, True]),
              patch.object(server.engine, "generate", side_effect=render),
              patch.object(server.engine, "_Client")):
            self.app.worker()
        self.assertEqual(observed, [200, 200])
        self.assertTrue(self.app.paused)
        self.assertNotIn(key, self.jobs())

    def test_interrupted_stop_discards_unfinished_row_but_preserves_saved_output(self):
        empty, saved = [self.app.add(api.PAYLOAD) for _ in range(2)]
        output = self.app.file(self.app.find(saved))
        output.write_bytes(api.VIDEO)
        for key in (empty, saved):
            self.app.current = key
            self.app.find(key)["status"] = "rendering"
            self.queue("remove", id=key, stopId=key, confirmed=True)
        self.reopen()
        self.assertEqual(set(self.jobs()), {saved})
        self.assertNotIn("removeAfterStop", self.jobs()[saved])
        self.assertEqual(output.read_bytes(), api.VIDEO)
