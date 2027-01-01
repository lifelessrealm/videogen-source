"""Exercise projects, storyboards and queue recovery without models or network access."""
from pathlib import Path
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_server as api
from test_server import server


class WorkspaceTests(unittest.TestCase):
    request = api.StudioTests.request
    run_worker = api.StudioTests.run_worker

    def setUp(self):
        api.StudioTests.setUp(self)
        self.enterContext(patch.object(server.pipeline, "probe", return_value={}))

    def reopen(self):
        self.app = self.fake_server.studio = server.Studio(self.root)
        self.app.available["wan"] = True
        self.app.ready = True

    def post(self, route, status=200, **payload):
        code, data, _ = self.request("/api/" + route, payload)
        self.assertEqual(code, status, data)
        if status != 200:
            self.assertIn("error", data)
        return data

    def project(self, action, **payload):
        return self.post("projects", action=action, **payload)

    def test_named_projects_are_independent_and_track_outputs(self):
        draft = {"video": api.PAYLOAD, "board": {"script": "A river."}}
        first = self.project("create", name="  Rivière  ", draft=draft)["project"]
        second = self.project("create", name="Field study", draft={})["project"]
        self.assertRegex(first["id"], r"^[0-9a-f]{24}$")
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(first["name"], "Rivière")
        self.assertEqual(self.project("list")["projects"], [second, first])
        updated = self.project("save", id=first["id"], name="Otters", draft=draft)["project"]
        job = self.post("render", project=first["id"], **api.PAYLOAD)["id"]
        self.reopen()
        self.assertEqual(self.project("list")["projects"], [updated, second])
        self.assertEqual(self.project("get", id=first["id"])["draft"], draft)
        self.assertEqual(self.project("get", id=second["id"])["draft"], {})
        self.assertEqual(self.app.find(job)["project"], first["id"])

    def test_snapshot_survives_autosave_and_can_be_restored(self):
        key = self.project("create", name="Reel", draft={})["project"]["id"]
        draft = {"editor": {"visuals": [{"id": "a" * 32 + ".png", "seconds": 3}]},
                 "board": {"shots": [{"text": "Sunset", "camera": "Wide"}]}}
        saved = self.project("snapshot", id=key, draft=draft)["project"]
        version, = saved["versions"]
        changed = {"editor": {"visuals": []}}
        self.project("save", id=key, draft=changed)
        self.reopen()
        old = self.project("get", id=key, version=version)
        self.assertEqual(old["draft"], draft)
        self.assertEqual(self.project("get", id=key)["draft"], changed)
        # Opening a version in workspace.js saves it as the new working copy.
        self.project("save", id=key, draft=old["draft"])
        restored = self.project("get", id=key)
        self.assertEqual(restored["draft"], draft)
        self.assertEqual(restored["project"]["versions"], [version])
        self.project("get", id=key, version=version + 1, status=400)

    def test_invalid_edits_leave_the_project_and_index_intact(self):
        record = self.project("create", name="Draft", draft={"seed": 42})["project"]
        for name, draft in [(" ", {}), ("a" * 81, {}), ("Bad draft", [])]:
            self.project("save", id=record["id"], name=name, draft=draft, status=400)
        self.project("get", id="../library", status=400)
        self.project("save", id="0" * 24, draft={}, status=400)
        self.assertEqual(self.project("get", id=record["id"])["draft"], {"seed": 42})
        self.assertEqual(self.project("list")["projects"], [record])

    def test_character_and_voice_profiles_persist_separately(self):
        cast = [{"name": "Ada", "description": "Red scarf", "asset": {"id": "b" * 32 + ".png"}}]
        voices = [{"name": "Narrator", "asset": {"id": "c" * 32 + ".wav"}}]
        for kind, items in [("character", cast), ("voice", voices)]:
            self.assertEqual(self.project("profiles", kind=kind)["items"], [])
            self.project("profiles", kind=kind, items=items)
        self.project("profiles", kind="projects", items=[], status=400)
        self.project("profiles", kind="character", items=cast * 201, status=400)
        self.reopen()
        self.assertEqual(self.project("profiles", kind="character")["items"], cast)
        self.project("profiles", kind="character", items=[])
        self.assertEqual(self.project("profiles", kind="voice")["items"], voices)
        self.assertEqual(self.project("profiles", kind="character")["items"], [])

    def test_offline_planner_sentences_lines_and_limits(self):
        script = "  Dusk. The fox waits!\n\nFootsteps\nWhere is it?  "
        shots = self.post("plan", script=script, ai=False)["shots"]
        self.assertEqual([s["text"] for s in shots], ["Dusk.", "The fox waits!", "Footsteps", "Where is it?"])
        self.assertTrue(all(s["camera"] for s in shots))
        self.assertGreater(len({s["camera"] for s in shots}), 1)
        self.assertEqual(len(self.post("plan", script="Cut.\n" * 60)["shots"]), 60)
        for invalid in (" \n ", "x" * 6001, "Cut. " * 61):
            self.post("plan", script=invalid, status=400)
        self.assertIn("Qwen", self.post("plan", script=script, ai=True, status=400)["error"])

    def test_select_local_planner_uses_private_files_and_rejects_unknown_keys(self):
        self.post("plan", script="Dawn.", ai=True, planner="../bad", status=400)
        self.post("plan", script="Dawn.", ai=True, planner="qwen7", status=400)
        lib = MagicMock()
        tokenizer = lib.AutoTokenizer.from_pretrained.return_value
        tokenizer.return_value = {"input_ids": MagicMock(shape=(1, 2))}
        tokenizer.decode.return_value = "Tracking | The fox runs.\nClose-up | A paw print."
        model = lib.AutoModelForCausalLM.from_pretrained.return_value
        model.generate.return_value = [[4, 5, 6, 7]]
        with patch.dict(sys.modules, {"transformers": lib, "torch": MagicMock()}):
            for key, pack in server.model_manager.PLANNERS.items():
                self.app.available[key] = True
                result = self.post("plan", script="Dawn.", ai=True, planner=key)
                directory = str((self.app.models.default / pack.files[0].path).parent)
                lib.AutoTokenizer.from_pretrained.assert_called_with(
                    directory, local_files_only=True, trust_remote_code=False)
                lib.AutoModelForCausalLM.from_pretrained.assert_called_with(
                    directory, local_files_only=True, trust_remote_code=False, use_safetensors=True, dtype="auto")
                tokenizer.decode.assert_called_with([6, 7], skip_special_tokens=True)
                self.assertEqual(result["shots"][1], {"camera":"Close-up","text":"A paw print."})
        self.assertFalse(self.app.projects.planner.locked())

    def idle_tick(self):
        with (patch.object(self.app.stop, "wait", side_effect=[False, True]),
              patch.object(server.engine, "generate") as generate,
              patch.object(server.engine, "_Client")):
            self.app.worker()
        generate.assert_not_called()
        self.assertIsNone(self.app.current)

    def test_pause_blocks_new_work_and_resume_honors_last_priority_then_fifo(self):
        keys = [self.app.add(dict(api.PAYLOAD, seed=n)) for n in range(3)]
        self.post("queue", action="pause")
        self.assertTrue(self.request("/api/state")[1]["paused"])
        self.post("queue", action="first", id=keys[1])
        self.post("queue", action="first", id=keys[2])
        self.idle_tick()
        self.assertEqual([j["id"] for j in self.app.jobs if j.get("first")], [keys[2]])
        self.assertTrue(all(j["status"] == "queued" for j in self.app.jobs))
        self.post("queue", action="resume")
        self.assertFalse(self.request("/api/state")[1]["paused"])
        order = []

        def render(url, settings, image, target, progress, cancelled):
            order.append(self.app.current)
            target.write_bytes(api.VIDEO)

        self.run_worker(render, rounds=3)
        self.assertEqual(order, [keys[2], keys[0], keys[1]])
        self.assertTrue(all(j["status"] == "done" and not j.get("first") for j in self.app.jobs))
        self.post("queue", action="first", id=keys[0], status=400)
        self.post("queue", action="retry", id=keys[0], status=400)

    def test_retry_keeps_original_settings_and_never_overwrites_existing_output(self):
        key = self.app.add(api.PAYLOAD)
        job = self.app.find(key)
        self.post("cancel", id=key)
        self.assertEqual(job["status"], "cancelled")
        output = self.app.file(job)
        output.write_bytes(b"existing")
        self.post("queue", action="retry", id=key, status=400)
        self.assertEqual(output.read_bytes(), b"existing")
        output.rename(self.root / "existing.mp4")
        self.post("queue", action="retry", id=key)
        self.assertEqual(job["status"], "queued")
        self.assertEqual(job["progress"], 0)
        self.assertEqual(job["settings"], server.settings(api.PAYLOAD))
        self.assertEqual(len(self.app.jobs), 1)
        self.post("queue", action="retry", id=key, status=400)
        self.run_worker(lambda url, settings, image, target, *args: target.write_bytes(api.VIDEO))
        self.assertEqual(self.request("/media/" + key)[1], api.VIDEO)

    def test_linked_job_pause_then_reopen_retries_only_incomplete_shot(self):
        key = self.app.add(dict(api.PAYLOAD, duration=10, extend=True, shots="Dive\nSurface"))
        checkpoint = self.app.cache / "Checkpoints" / key
        calls = []

        def render(url, settings, image, target, progress, cancelled):
            calls.append((settings["seed"], image.read_bytes() if image else None))
            if len(calls) == 2:
                self.post("queue", action="pause")
                server.pipeline.checked(cancelled)
            target.write_bytes(str(settings["seed"]).encode())

        def convert(args, target, cancel, **kwargs):
            raw = args[args.index("-i") + 1].read_bytes()
            target.write_bytes((b"bridge" if target.suffix == ".png" else b"clip") + raw)

        def join(pieces, tmp, target, cancel):
            target.write_bytes(b"".join(p.read_bytes() for p in pieces))

        with (patch.object(server.pipeline, "convert", side_effect=convert),
              patch.object(server.pipeline, "join", side_effect=join)):
            # A paused job is still pending, so the worker may keep the model loaded.
            with (patch.object(self.app.stop, "wait", side_effect=[False, True]),
                  patch.object(server.engine, "generate", side_effect=render),
                  patch.object(server.engine, "_Client")):
                self.app.worker()
            self.assertTrue(self.app.paused)
            self.assertEqual(self.app.find(key)["status"], "queued")
            self.assertFalse(self.app.file(self.app.find(key)).exists())
            self.assertEqual((checkpoint / "clip0.mp4").read_bytes(), b"clip42")
            self.assertEqual((checkpoint / "bridge0.png").read_bytes(), b"bridge42")
            self.assertFalse((checkpoint / "clip1.mp4").exists())
            (checkpoint / "notes.txt").write_bytes(b"preserve")
            self.reopen()
            self.assertEqual(self.app.find(key)["status"], "failed")
            self.post("queue", action="retry", id=key)
            self.run_worker(render)
        self.assertEqual(calls, [(42, None), (43, b"bridge42"), (43, b"bridge42")])
        self.assertEqual(self.request("/media/" + key)[1], b"clip42clip43")
        self.assertEqual([p.name for p in checkpoint.iterdir()], ["notes.txt"])


if __name__ == "__main__":
    unittest.main()
