"""Offline tests of the studio API. No processes, HTTP listeners, or models needed."""
import base64
import io
import json
import sys
import tempfile
import unittest
from http.client import HTTPResponse
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import server


PAYLOAD = dict(model="wan", prompt="  An otter swimming  ", quality="draft", ratio="wide",
               duration=2, steps=12, seed=42, negative="text")
VIDEO = b"0123456789" * 20
HOST = "127.0.0.1:8050"


class MemoryRequest:
    """Emulate just the socket interface used to parse one HTTP/1.1 exchange."""

    def __init__(self, raw):
        self.incoming = raw
        self.outgoing = bytearray()

    def makefile(self, *args):
        return io.BytesIO(self.incoming)

    def sendall(self, data):
        self.outgoing.extend(data)


def fixture(size=(80, 50), fmt="PNG"):
    stream = io.BytesIO()
    Image.new("RGB", size, (45, 96, 123)).save(stream, format=fmt)
    return f"data:image/{fmt.lower()};base64," + base64.b64encode(stream.getvalue()).decode()


class StudioTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "Video Gen"
        self.enterContext(patch.object(server, "MODELS", self.root / "models"))
        self.disk = self.enterContext(patch.object(server.shutil, "disk_usage",
                                                  return_value=SimpleNamespace(free=80 * 2**30)))
        self.app = server.Studio(self.root)
        self.app.available = {"wan": True, "h3": True}
        self.app.ready = True
        self.fake_server = SimpleNamespace(host=HOST, studio=self.app)

    def request(self, route, payload=None, headers=None, authenticated=True):
        method = "GET" if payload is None else "POST"
        body = b"" if payload is None else json.dumps(payload).encode()
        fields = {"Host": HOST, "Sec-Fetch-Site": "same-origin"}
        if authenticated:
            fields["X-Studio"] = server.TOKEN
        if body:
            fields.update({"Content-Type": "application/json", "Content-Length": len(body),
                           "Origin": "http://" + HOST})
        fields.update(headers or {})
        lines = [f"{method} {route} HTTP/1.1"] + [f"{k}: {v}" for k, v in fields.items()]
        sock = MemoryRequest(("\r\n".join(lines) + "\r\n\r\n").encode() + body)
        server.Handler(sock, ("127.0.0.1", 9999), self.fake_server)
        resp = HTTPResponse(MemoryRequest(sock.outgoing))
        resp.begin()
        data = resp.read()
        self.assertEqual(len(data), int(resp.headers["Content-Length"]))
        if resp.headers.get_content_type() == "application/json":
            data = json.loads(data)
        return resp.status, data, resp.headers

    def run_worker(self, render, rounds=1):
        with (patch.object(self.app.stop, "wait", side_effect=[False] * rounds + [True]),
              patch.object(server.engine, "generate", side_effect=render),
              patch.object(server, "thumb", side_effect=lambda _, path: path.write_bytes(b"poster")),
              patch.object(server.engine, "_Client") as client):
            self.app.worker()
        client.return_value.request.assert_called_once_with(
            "/free", {"unload_models": True, "free_memory": True}, timeout=5)
        self.assertIsNone(self.app.current)

    def test_mode_defaults_and_frame_grids(self):
        for model in ("wan", "h3"):
            for quality in server.DIMS:
                for ratio in server.RATIOS:
                    with self.subTest(model=model, quality=quality, ratio=ratio):
                        data = server.settings(dict(PAYLOAD, model=model, quality=quality,
                                                    ratio=ratio, duration=5))
                        self.assertEqual(data["width"] % 32, 0)
                        self.assertEqual(data["height"] % 32, 0)
                        self.assertEqual(data["frames"], 124 if model == "h3" else 121)
                        self.assertEqual(data["audio"], model == "h3")
                        self.assertEqual(data["negative"], "" if model == "h3" else "text")
                        self.assertEqual(data["prompt"], "An otter swimming")
                        self.assertEqual(data["seed"], 42)
        self.assertFalse(server.settings(dict(PAYLOAD, model="h3", audio=False, duration=5))["audio"])

    def test_input_limits(self):
        for changes in ({"duration": 0}, {"steps": True}, {"seed": 2**32}, {"duration": 9},
                        {"ratio": "invalid"}, {"model": "h3", "duration": 3}, {"model": "remote"},
                        {"prompt": "  "}, {"prompt": "a" * 2401}, {"negative": "b" * 1601}):
            with self.subTest(changes=tuple(changes)):
                code, result, _ = self.request("/api/render", dict(PAYLOAD, **changes))
                self.assertEqual(code, 400)
                self.assertIn("error", result)
        self.assertEqual(self.request("/api/render", [], {})[0], 400)
        self.assertEqual(self.request("/api/render", PAYLOAD,
                                      {"Content-Length": server.MAX_BODY + 1})[0], 400)
        self.assertEqual(self.app.jobs, [])

    def test_rejects_bad_frames(self):
        for image in ("data:image/png;base64,@@@@", "not an image", fixture((20, 80)),
                      "data:image/png;base64,AAAA", "data:image/gif;base64,AAAA"):
            self.assertEqual(self.request("/api/render", dict(PAYLOAD, image=image))[0], 400)
        self.assertFalse(self.app.jobs)
        self.assertFalse(list(self.app.inputs.iterdir()))

    def test_image_conversion_and_reuse(self):
        key = self.app.add(dict(PAYLOAD, image=fixture((3000, 1200), "JPEG")))
        code, png, headers = self.request("/frame/" + key)
        self.assertEqual(code, 200)
        self.assertEqual(headers["Content-Type"], "image/png")
        with Image.open(io.BytesIO(png)) as frame:
            self.assertEqual(frame.format, "PNG")
            self.assertEqual(frame.mode, "RGB")
            self.assertEqual(frame.width, 2048)
        second = self.app.add(dict(PAYLOAD, reuse=key))
        self.assertEqual(self.request("/frame/" + second)[1], png)
        self.assertNotEqual(key, second)
        self.assertNotIn("base64", self.app.path.read_text(encoding="utf-8"))
        text_only = self.app.add(PAYLOAD)
        self.assertEqual(self.request("/api/render", dict(PAYLOAD, reuse=text_only))[0], 400)

    def test_host_origin_and_token(self):
        code, html, headers = self.request("/", authenticated=False)
        self.assertEqual(code, 200)
        self.assertIn(server.TOKEN.encode(), html)
        self.assertNotIn(b"__TOKEN__", html)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertIn("media-src 'self' blob:;", headers["Content-Security-Policy"])
        self.assertNotEqual(self.request("/api/state", authenticated=False)[0], 200)
        self.assertEqual(self.request("/api/render", PAYLOAD, authenticated=False)[0], 403)
        for name, value in [("X-Studio", "bad"), ("Host", "other-host.invalid"),
                            ("Origin", "https://other-host.invalid"), ("Sec-Fetch-Site", "cross-site"),
                            ("Content-Type", "text/plain")]:
            self.assertEqual(self.request("/api/render", PAYLOAD, {name: value})[0], 403)
        self.assertFalse(self.app.jobs)
        self.assertEqual(self.request("/api/state")[1]["jobs"], [])
        self.assertEqual(self.request("/api/identity", authenticated=False)[1]["app"], "video-gen")

    def test_model_availability_and_space(self):
        self.app.available["wan"] = False
        self.assertEqual(self.request("/api/render", PAYLOAD)[0], 400)
        self.app.available["wan"] = True
        self.app.ready = False
        self.assertEqual(self.request("/api/render", PAYLOAD)[0], 400)
        self.app.ready = True
        self.disk.return_value.free = 1024
        self.assertEqual(self.request("/api/render", PAYLOAD)[0], 400)
        self.assertFalse(self.app.jobs)

    def test_queue_limit_and_restart(self):
        keys = [self.app.add(PAYLOAD) for _ in range(10)]
        self.assertEqual(self.request("/api/render", PAYLOAD)[0], 400)
        self.assertEqual(self.request("/api/quit", {})[0], 400)
        self.assertFalse(self.app.stop.is_set())
        self.assertEqual(self.request("/api/cancel", {"id": keys[-1]})[0], 200)
        self.assertEqual(self.request("/api/render", PAYLOAD)[0], 200)
        restored = server.Studio(self.root)
        self.assertEqual(restored.find(keys[-1])["status"], "cancelled")
        self.assertEqual(restored.find(keys[0])["status"], "failed")
        self.assertEqual(restored.find(keys[0])["settings"]["seed"], 42)

    def test_active_cancellation(self):
        key = self.app.add(PAYLOAD)

        def render(url, settings, image, target, progress, cancelled):
            self.assertEqual(self.app.current, key)
            self.assertFalse(cancelled())
            self.assertEqual(self.request("/api/cancel", {"id": key})[0], 200)
            self.assertTrue(cancelled())
            self.assertEqual(self.app.find(key)["status"], "stopping")
            raise server.engine.Cancelled("Stopped")

        self.run_worker(render)
        self.assertEqual(self.app.find(key)["status"], "cancelled")
        self.assertEqual(self.request("/api/quit", {})[0], 200)
        self.assertTrue(self.app.stop.is_set())
        self.assertFalse(self.app.ready)

    def test_worker_order_media_persistence_and_seeking(self):
        first = self.request("/api/render", PAYLOAD)[1]["id"]
        second = self.request("/api/render", dict(PAYLOAD, image=fixture(), seed=43))[1]["id"]
        self.assertEqual(self.request("/media/" + second)[0], 404)
        order = []

        def render(url, settings, image, target, progress, cancelled):
            order.append(settings["seed"])
            if image:
                self.assertEqual(image.name, second + ".png")
                self.assertTrue(image.exists())
            progress(50, "Rendering")
            self.assertEqual(self.app.find(self.app.current)["progress"], 50)
            target.write_bytes(VIDEO)

        self.run_worker(render, 2)
        self.assertEqual(order, [42, 43])
        self.assertEqual(self.request("/poster/" + first)[1], b"poster")
        restored = server.Studio(self.root)
        self.assertEqual(restored.find(first)["status"], "done")
        self.assertEqual(restored.find(second)["progress"], 100)
        route = "/media/" + first
        self.assertEqual(self.request(route)[1], VIDEO)
        for requested, a, b in (("0-20", 0, 20), ("190-", 190, 199),
                                ("-8", 192, 199), ("191-300", 191, 199)):
            code, data, headers = self.request(route, headers={"Range": "bytes=" + requested})
            self.assertEqual(code, 206)
            self.assertEqual(data, VIDEO[a:b + 1])
            self.assertEqual(headers["Content-Range"], f"bytes {a}-{b}/200")
        self.assertEqual(self.request(route, headers={"Range": "bytes=300-400"})[0], 416)
        self.assertEqual(self.request(route, headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        restored.file(restored.find(first)).rename(self.root / "moved.mp4")
        self.assertEqual(server.Studio(self.root).find(first)["status"], "missing")
        self.assertEqual(self.request(route)[0], 404)


if __name__ == "__main__":
    unittest.main()
