"""Run with Python's unittest. Fake API only, no GPU or downloads required."""
import io
import json
import re
import sys
import tempfile
import unittest
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import engine


SETTINGS = dict(prompt="A sailboat off the coast", negative="fog", width=640, height=352,
                frames=49, steps=12, seed=123, cfg=5)
VIDEO = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2\x00\x00\x00\x08moov\x00\x00\x00\x08mdat"


class FakeComfy(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, obj, status=200):
        body = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/system_stats":
            return self.reply(dict(system={}, devices=[]))
        if self.path == "/history/id1":
            return self.reply({"id1": self.server.record})
        if self.path == "/queue":
            return self.reply({"queue_running": [[7, "id1"]]})
        if self.path == "/view?filename=output.mp4&subfolder=VideoGen&type=output":
            return self.reply(self.server.video)
        self.reply({"error": "Unknown route"}, 404)

    def do_POST(self):
        data = self.rfile.read(int(self.headers.get("Content-Length")))
        if self.path == "/upload/image":
            name = re.search(br'filename="(vg_[a-f0-9]+\.png)"', data)[1].decode()
            return self.reply(dict(name=name, subfolder="", type="input"))
        self.server.calls[self.path] = json.loads(data)
        if self.path == "/prompt":
            if self.server.reject:
                return self.reply({"error": {"message": "Invalid prompt"}, "node_errors": {
                    "37": {"class_type": "UNETLoader", "errors": [{"details": "Model missing"}]}}}, 400)
            return self.reply({"prompt_id": "id1"})
        self.reply(b"")


class MemorySocket:
    """Exercise real HTTP request and response parsing without network access."""
    def __init__(self, server):
        self.server = server
        self.data = bytearray()
        self.responding = False

    def sendall(self, data):
        self.data.extend(data)

    def makefile(self, *args):
        if self.responding:
            return self.incoming
        self.responding = True
        self.incoming = io.BytesIO(self.data)
        self.data.clear()
        FakeComfy(self, ("127.0.0.1", 5555), self.server)
        return io.BytesIO(self.data)

    def close(self):
        pass


class EngineTest(unittest.TestCase):
    def setUp(self):
        self.base = "http://127.0.0.1:8189"
        self.server = SimpleNamespace()
        self.enterContext(patch.object(engine.http.client.HTTPConnection, "connect",
                                       lambda conn: setattr(conn, "sock", MemorySocket(self.server))))
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.target = Path(folder.name) / "render.mp4"
        self.notify = Mock()
        self.server.video = VIDEO
        self.server.calls = {}
        self.server.reject = False
        self.server.record = {"outputs": {"58": {"images": [
            {"filename": "output.mp4", "subfolder": "VideoGen", "type": "output"}]}}}

    def render(self, settings=SETTINGS, image=None, cancel=lambda: False):
        with patch.object(engine, "_open_progress", return_value=None):
            engine.generate(self.base, settings, image, self.target, self.notify, cancel)
        return self.server.calls["/prompt"]["prompt"]

    def test_wan_prompt(self):
        self.assertTrue(engine.health(self.base))
        self.assertFalse(engine.health("https://example.org"))
        graph = self.render()
        self.assertEqual(self.target.read_bytes(), VIDEO)
        self.assertEqual(graph["55"]["inputs"]["length"], 49)
        self.assertNotIn("start_image", graph["55"]["inputs"])
        self.assertEqual(graph["8"]["class_type"], "VAEDecodeTiled")
        self.assertEqual(graph["57"]["inputs"]["fps"], 24)
        self.assertEqual(graph["58"]["inputs"]["format"], "mp4")
        self.assertEqual(graph["58"]["inputs"]["format.codec"], "h264")
        self.assertEqual(graph["3"]["inputs"]["seed"], SETTINGS["seed"])
        self.assertEqual(self.notify.call_args.args[0], 100)

    def test_wan_image(self):
        image = self.target.with_name("input.png")
        image.write_bytes(b"test image")
        graph = self.render(image=image)
        self.assertIn("start_image", graph["55"]["inputs"])
        self.assertRegex(graph["56"]["inputs"]["image"], r"^vg_[a-f0-9]+\.png$")

    def test_h3(self):
        graph = self.render(dict(SETTINGS, model="h3", frames=120))
        self.assertEqual(graph["55"]["class_type"], "MiniMaxH3ImageToVideo")
        self.assertEqual(graph["55"]["inputs"]["length"], 124)
        self.assertIn("audio", graph["57"]["inputs"])

    def test_bad_dimensions(self):
        with self.assertRaisesRegex(ValueError, "divisible"):
            self.render(dict(SETTINGS, width=635))
        self.assertFalse(self.server.calls)

    def test_server_validation(self):
        self.server.reject = True
        with self.assertRaisesRegex(RuntimeError, "UNETLoader.*Model missing"):
            self.render()
        self.assertFalse(self.target.exists())

    def test_render_failure(self):
        self.server.record = {"status": {"messages": [["execution_error", {
            "node_type": "KSampler", "exception_message": "CUDA out of memory"}]]}}
        with self.assertRaisesRegex(RuntimeError, "smaller frame size"):
            self.render()
        self.assertFalse(self.target.exists())

    def test_targeted_interruption(self):
        with self.assertRaises(engine.Cancelled):
            self.render(cancel=lambda: "/prompt" in self.server.calls)
        self.assertEqual(self.server.calls["/queue"], {"delete": ["id1"]})
        self.assertEqual(self.server.calls["/interrupt"], {"prompt_id": "id1"})
        self.assertFalse(self.target.exists())

    def test_corrupt_output(self):
        self.server.video = b"Not a video"
        with self.assertRaisesRegex(RuntimeError, "invalid MP4"):
            self.render()
        self.assertFalse(self.target.exists())

    def test_progress(self):
        event = {"type": "progress", "data": {"node": "3", "prompt_id": "id1", "value": 5, "max": 10}}
        self.assertIsNone(engine._progress(event, "other"))
        pct, text = engine._progress(event, "id1")
        self.assertAlmostEqual(pct, 50.5)
        self.assertIn("5 of 10", text)


if __name__ == "__main__":
    unittest.main()
