"""Offline integration of binary imports, typed jobs, the queue and local library."""
import io
import json
from http.client import HTTPResponse
from pathlib import Path
import struct
import sys
import unittest
from unittest.mock import patch
from urllib.parse import quote

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_server as api
from test_server import server
import faces
import media


def sheet():
    """Transparent two-view model sheet made entirely from basic shapes."""
    image = Image.new("RGBA", (192, 96))
    pen = ImageDraw.Draw(image)
    pen.ellipse((12, 8, 84, 88), fill="tomato")
    pen.ellipse((123, 8, 165, 88), fill="teal")
    buf = io.BytesIO()
    image.save(buf, "PNG")
    return buf.getvalue()


class MediaTests(unittest.TestCase):
    request = api.StudioTests.request

    def setUp(self):
        api.StudioTests.setUp(self)
        self.app.available.update(dict.fromkeys(media.TOOLS, True), hunyuan=False)
        self.assets = self.app.inputs / "Assets"

    def upload_raw(self, name, body, **headers):
        fields = {"Host": api.HOST, "Origin": "http://" + api.HOST, "Sec-Fetch-Site": "same-origin",
                  "X-Studio": server.TOKEN, "Content-Type": "application/octet-stream",
                  "Content-Length": len(body), **headers}
        route = "/api/upload?name=" + quote(name, safe="")
        request = [f"POST {route} HTTP/1.1", *(f"{k}: {v}" for k, v in fields.items())]
        sock = api.MemoryRequest(("\r\n".join(request) + "\r\n\r\n").encode() + body)
        server.Handler(sock, ("127.0.0.1", 9999), self.fake_server)
        resp = HTTPResponse(api.MemoryRequest(sock.outgoing))
        resp.begin()
        data = resp.read()
        if resp.headers.get_content_type() == "application/json":
            data = json.loads(data)
        return resp.status, data

    def upload(self, name, body=b"stub"):
        status, result = self.upload_raw(name, body)
        self.assertEqual(status, 200, result)
        return result

    def enqueue(self, **payload):
        status, result, _ = self.request("/api/render", payload)
        self.assertEqual(status, 200, result)
        return self.app.find(result["id"])

    def reject(self, **payload):
        status, result, _ = self.request("/api/render", payload)
        self.assertEqual(status, 400, result)
        self.assertTrue(result["error"])

    def work(self, *jobs):
        with (patch.object(self.app.stop, "wait", side_effect=[False]*len(jobs) + [True]),
              patch.object(server.engine, "_Client")):
            self.app.worker()
        for job in jobs:
            self.assertEqual(job["status"], "done", job["message"])
            self.assertEqual(job["progress"], 100)
        self.assertIsNone(self.app.current)

    def test_stream_import_uses_opaque_names_and_preserves_bytes(self):
        data = bytes(range(256))*4097
        first = self.upload("../folder/Test + side #1.PNG", data)
        other = self.upload(first["name"], b"different")
        self.assertEqual(first["name"], "Test + side #1.PNG")
        self.assertRegex(first["id"], r"^[0-9a-f]{32}\.png$")
        self.assertNotEqual(first["id"], other["id"])
        self.assertEqual((self.assets / first["id"]).read_bytes(), data)
        self.assertEqual((self.assets / other["id"]).read_bytes(), b"different")
        self.assertEqual(len(list(self.assets.iterdir())), 2)

    def test_upload_authentication_limits_and_partial_cleanup(self):
        for key, value in [("Host", "other.invalid"), ("Origin", "https://other.invalid"),
                           ("Sec-Fetch-Site", "cross-site"), ("X-Studio", ""),
                           ("Content-Type", "text/plain")]:
            with self.subTest(header=key):
                self.assertEqual(self.upload_raw("clip.mp4", b"abc", **{key: value})[0], 403)
        for name, size in [("clip.mp4.exe", 3), ("photo.jpg", 64*2**20+1),
                           ("music.mp3", 2*2**30+1), ("clip.mp4", 0), ("cut.wav", 50)]:
            with self.subTest(name=name):
                status, result = self.upload_raw(name, b"abc", **{"Content-Length": size})
                self.assertEqual(status, 400)
                self.assertTrue(result["error"])
        self.disk.return_value.free = 2*2**30
        self.assertEqual(self.upload_raw("movie.mp4", b"abc")[0], 400)
        self.assertFalse(list(self.assets.glob("*")))
        self.assertFalse(self.app.jobs)

    def test_asset_and_option_validation(self):
        photo, audio, movie = self.upload("still.png"), self.upload("guide.wav"), self.upload("film.mov")
        for ident in ["../still.png", "f"*32+".png", "job."+"f"*24, photo["id"]+"/../file.png"]:
            self.reject(model="mesh", assets={"source": [dict(photo, id=ident)]})
        for model, assets in [
            ("edit", {"source": [photo]}), ("voice", {"source": [audio]}),
            ("mesh", {"source": [photo, photo]}), ("montage", {"soundtrack": [audio], "visuals": [audio]}),
            ("faces", {"source": [movie], "reference": [photo]*13}),
            ("reference", {"source": [movie], "reference": [photo]*4}),
            ("music", {"source": [movie]})
        ]:
            with self.subTest(model=model):
                self.reject(model=model, assets=assets, prompt="test")
        for options in [dict(method="hunyuan"), dict(layout="pair", views="front,front"),
                        dict(layout="pair", views="left,right"), dict(views="front,back")]:
            self.reject(model="mesh", assets={"source": [photo]}, **options)
        for bpm in (29, 241, True):
            self.reject(model="montage", assets={"soundtrack": [audio], "visuals": [movie]}, bpm=bpm)
        self.assertFalse(self.app.jobs)

    def test_single_image_mesh_packs_require_install_and_dispatch_to_comfy(self):
        source = self.upload("object.png", sheet())
        jobs = []
        for key in ("hunyuan2", "hunyuan21"):
            args = dict(model="mesh", assets={"source":[source]}, method=key)
            self.reject(**args)
            self.app.available[key] = True
            self.reject(**args, layout="pair")
            job = self.enqueue(**args)
            self.assertEqual(job["settings"]["method"], key)
            jobs.append(job)
        self.app.start_comfy = True
        def fake_generate(base, settings, source, target, progress, cancelled):
            target.write_bytes(b"glTF")
        with (patch.object(self.app, "ensure_engine") as start,
              patch("mesh.generate", side_effect=fake_generate) as render):
            self.work(*jobs)
            self.assertEqual(start.call_count, 2)
            self.assertEqual([c.args[1]["method"] for c in render.call_args_list], ["hunyuan2", "hunyuan21"])

    def test_silhouette_upload_to_glb_download_and_restart(self):
        raw = sheet()
        original = self.upload("model sheet.png", raw)
        job = self.enqueue(model="mesh", detail="draft", layout="pair", views="Front, Right",
                           assets={"source": [original]})
        route = "/media/" + job["id"]
        self.assertEqual(self.request(route)[0], 404)
        self.work(job)
        path = self.app.file(job)
        self.assertEqual(path.parent, self.root / "Meshes")
        self.assertEqual(path.suffix, ".glb")
        status, data, headers = self.request(route)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "model/gltf-binary")
        self.assertEqual(data, path.read_bytes())
        self.assertEqual(struct.unpack_from("<4sII", data), (b"glTF", 2, len(data)))
        length, kind = struct.unpack_from("<I4s", data, 12)
        self.assertEqual(kind, b"JSON")
        doc = json.loads(data[20:20 + length])
        primitive = doc["meshes"][0]["primitives"][0]
        self.assertGreater(doc["accessors"][primitive["attributes"]["POSITION"]]["count"], 100)
        status, prefix, headers = self.request(route, headers={"Range": "bytes=0-11"})
        self.assertEqual((status, prefix), (206, data[:12]))
        self.assertEqual(headers["Content-Range"], f"bytes 0-11/{len(data)}")
        self.assertEqual((self.assets / original["id"]).read_bytes(), raw)
        restored = server.Studio(self.root)
        self.assertEqual(restored.find(job["id"])["status"], "done")
        self.assertEqual(restored.file(restored.find(job["id"])), path)

    def test_worker_dispatch_and_library_reuse(self):
        # Exercise the actual API and worker. Replace only model/FFmpeg calls and
        # metadata readers for these opaque test outputs.
        photo, alt = self.upload("portrait.png"), self.upload("second.jpg")
        clip, guide = self.upload("source.mp4"), self.upload("guide.wav")
        ref, backing = self.upload("voice.flac"), self.upload("backing.wav")
        def asset(item):
            return self.assets / item["id"]
        def library(job):
            return {"id": "job."+job["id"], "name": job["file"]}
        def renderer(obj, name, target):
            def invoke(*args):
                args[target].write_bytes(b"test output")
            return self.enterContext(patch.object(obj, name, autospec=True, side_effect=invoke))
        self.enterContext(patch.object(server, "thumb"))
        self.enterContext(patch.object(media.pipeline, "probe", return_value={}))
        music = renderer(media.music, "generate", 3)
        voice = renderer(media.voice, "generate", 3)
        swap = renderer(faces, "generate", 3)
        scene = renderer(media.pipeline, "replace_scene", 4)
        montage = renderer(media.pipeline, "montage", 2)
        edit = renderer(media.pipeline, "upscale", 1)
        song = self.enqueue(model="music", assets={"source": [guide]}, prompt="instrumental")
        self.reject(model="music", prompt="test", assets={"source": [library(song)]})
        vocals = self.enqueue(model="voice", authorized=True, assets={"source": [guide], "reference": [ref], "backing": [backing]})
        image = self.enqueue(model="faces", assets={"source": [photo], "reference": [alt, clip], "match": [photo]})
        video = self.enqueue(model="reference", prompt="replace the subject",
                             assets={"source": [clip], "reference": [photo, alt]})
        self.work(song, vocals, image, video)
        self.assertEqual(music.call_args.args[2], asset(guide))
        self.assertEqual(voice.call_args.args[1]["reference"], asset(ref))
        self.assertEqual(voice.call_args.args[1]["backing"], asset(backing))
        self.assertEqual(voice.call_args.args[2], asset(guide))
        self.assertEqual(swap.call_args.args[1]["reference"], asset(alt))
        self.assertEqual(swap.call_args.args[1]["references"], [asset(clip)])
        self.assertEqual(swap.call_args.args[1]["match"], asset(photo))
        self.assertEqual(scene.call_args.args[2:4], (asset(clip), [asset(photo), asset(alt)]))
        self.reject(model="edit", assets={"source": [library(song)]})
        mix = self.enqueue(model="montage", assets={"soundtrack": [library(song)],
                           "visuals": [library(video), library(image)]})
        self.work(mix)
        self.assertEqual(montage.call_args.args[1], {"soundtrack": [self.app.file(song)],
                         "visuals": [self.app.file(video), self.app.file(image)]})
        scaled = self.enqueue(model="edit", export="uhd", assets={"source": [library(mix)]})
        self.work(scaled)
        self.assertEqual(edit.call_args.args[0], self.app.file(mix))
        self.assertEqual(edit.call_args.args[2]["export"], "uhd")
        for job, folder, mime in [(song, "Music", "audio/mpeg"), (vocals, "Music", "audio/mpeg"),
                                  (image, "Pictures", "image/png"), (scaled, "Videos", "video/mp4")]:
            self.assertEqual(self.app.file(job).parent, self.root / folder)
            status, data, headers = self.request("/media/" + job["id"])
            self.assertEqual((status, data, headers["Content-Type"]), (200, b"test output", mime))
        self.assertNotIn("reference", image["settings"])  # Path objects stay out of the library.
        self.assertEqual(self.request("/api/state")[1]["jobs"][0]["id"], scaled["id"])
        self.app.file(mix).rename(self.root / "moved.mp4")
        self.reject(model="edit", assets={"source": [library(mix)]})

    def test_long_duration_and_shot_limits(self):
        shots = "\n".join(f"Shot {i}" for i in range(60))
        for model in ("h3", "wan"):
            long = dict(api.PAYLOAD, model=model, extend=True, shots=shots, export="uhd")
            for length in (10, 300):
                saved = self.enqueue(**dict(long, duration=length))["settings"]
                self.assertEqual(saved["frames"], 24*length)
                self.assertEqual(saved["shots"], shots)
                self.assertEqual(saved["export"], "uhd")
            for options in [dict(duration=9), dict(duration=301), dict(duration=True),
                            dict(duration=10, shots=shots+"\nextra"), dict(duration=10, shots="x"*15001),
                            dict(duration=10, export="unknown"), dict(duration=11, extend=False)]:
                with self.subTest(model=model, fields=tuple(options)):
                    self.reject(**dict(long, **options))
        for duration in (9, 301, False):
            self.reject(model="music", duration=duration, prompt="instrumental")
        self.assertEqual(self.enqueue(model="music", duration=300, prompt="instrumental")["settings"]["duration"], 300)


if __name__ == "__main__":
    unittest.main()
