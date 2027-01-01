"""Run with Video Gen's portable Python to cover both mesh paths offline."""
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import mesh
import model_manager


def _sheet(path, grid=False):
    y, x = np.mgrid[-48:48, -48:48]
    panels = []
    for diameter, color in [(36, [235, 70, 17]), (20, [48, 74, 163]),
                            (36, [19, 76, 167]), (20, [83, 117, 220])]:
        pixels = np.zeros((96, 96, 4), dtype=np.uint8)
        body = (x/diameter)**2 + (y/41)**2 < 1
        pixels[body] = color + [255]
        panels.append(pixels)
    pixels = (np.vstack([np.hstack(panels[:2]), np.hstack(panels[2:])])
              if grid else np.hstack(panels))
    Image.fromarray(pixels).save(path)


class MeshTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.asset = self.root / "sheet.png"
        self.out = self.root / "closed.glb"

    def test_template_and_manifest(self):
        filenames = {view: view+".png" for view in ("front", "back", "left", "right")}
        graph = mesh.build_graph(filenames, "draft", 9876)
        meta = json.loads((Path(mesh.__file__).parent/"mesh-models.json").read_text())[0]
        self.assertEqual(meta["path"], "checkpoints/"+graph["54"]["inputs"]["ckpt_name"])
        self.assertEqual(meta["size"], 4928151562)
        self.assertRegex(meta["sha256"], "^[a-f0-9]{64}$")
        self.assertEqual(graph["3"]["inputs"]["seed"], 9876)
        self.assertEqual(graph["83"]["class_type"], "SaveGLB")
        self.assertEqual(graph["82"]["inputs"]["algorithm"], "surface net")
        self.assertEqual(graph["61"]["inputs"]["octree_resolution"], 96)
        for key, name in filenames.items():
            encoder = graph["65"]["inputs"][key][0]
            self.assertEqual(graph[encoder]["inputs"]["clip_vision"], ["54", 1])
            loader = graph[encoder]["inputs"]["image"][0]
            self.assertEqual(graph[loader]["inputs"]["image"], name)
        single = mesh.build_graph({"front": "item.png"})
        self.assertEqual(list(single["65"]["inputs"]), ["front"])

    def test_invalid_sheet_or_method(self):
        for options in [dict(layout="grid",views="front,front,left,right"),
                        dict(layout="triple",views=["front","back"]), dict(layout="other"),
                        dict(views="left"),dict(views="front,wrong")]:
            with self.assertRaises(ValueError):
                mesh.read_views(None, options)
        with self.assertRaises(ValueError):
            mesh.generate("", {"method":"other"}, None, self.out, Mock(), lambda:False)
        with self.assertRaises(mesh.engine.Cancelled):
            mesh.generate("", {}, None, self.out, Mock(), lambda:True)
        self.assertFalse(self.out.exists())

    def test_single_view_graphs_follow_comfy_templates(self):
        for key, latent, cfg, steps in [("hunyuan2", 3072, 8, 20), ("hunyuan21", 4096, 5, 30)]:
            graph = mesh.build_graph({"front": "cutout.png"}, seed=44, method=key)
            checkpoint = graph["54"]["inputs"]["ckpt_name"]
            self.assertEqual("checkpoints/"+checkpoint, model_manager.HUNYUAN[key].files[0].path)
            self.assertEqual(graph["65"]["class_type"], "Hunyuan3Dv2Conditioning")
            self.assertEqual(graph["65"]["inputs"], {"clip_vision_output":["101", 0]})
            self.assertEqual(graph["101"]["inputs"]["crop"], "center")
            self.assertEqual(graph["66"]["inputs"]["resolution"], latent)
            self.assertEqual(graph["3"]["inputs"]["cfg"], cfg)
            self.assertEqual(graph["3"]["inputs"]["steps"], steps)
            high = mesh.build_graph({"front": "cutout.png"}, detail="high", method=key)
            self.assertEqual(high["61"]["inputs"]["octree_resolution"], 256)
            with self.assertRaises(ValueError):
                mesh.build_graph({"front": "a.png", "back": "b.png"}, method=key)

    def test_glb_boundaries(self):
        for bad in (b"", b"glTF"+bytes(82), b'<html>error</html>'):
            with self.assertRaises(RuntimeError):
                mesh._check_glb(bad)

    def test_history_and_cancel(self):
        client = Mock()
        filename = "a"*32+"_00001_.glb"
        record = {"abc": {"outputs":{"83":{"3d":[dict(
            filename=filename, subfolder="VideoGen", type="output")]}}}}
        client.request.side_effect = [record, b"mesh"]
        self.assertEqual(mesh._wait(client,"abc",None,Mock(),lambda:False),b"mesh")
        self.assertIn("/api/view?",client.request.call_args.args[0])
        record["abc"]["outputs"]["83"]["3d"][0]["subfolder"] = ".."
        client.request.side_effect = [record]
        with self.assertRaises(RuntimeError):
            mesh._wait(client,"abc",None,Mock(),lambda:False)
        with self.assertRaises(mesh.engine.Cancelled):
            mesh._wait(client,"abc",None,Mock(),lambda:True)
        client.interrupt.assert_called_once_with("abc")

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "use portable Python")
    def test_closed_vertex_colored_mesh_and_layout(self):
        for layout in ("grid", "strip"):
            _sheet(self.asset, layout == "grid")
            views = mesh.read_views(self.asset, {"layout": layout, "views":"front,left,back,right"})
            self.assertEqual(list(views), ["front","left","back","right"])
            self.assertGreater(views["front"][0].shape[1], views["left"][0].shape[1])
        p, n, colors, f = mesh._geometry(views, 64)
        self.assertGreater(len(f),1000)
        self.assertGreater(np.ptp(p[:,0]), np.ptp(p[:,2]))
        self.assertEqual(p[:,1].min(), 0)
        self.assertTrue(np.allclose(np.linalg.norm(n,axis=1), 1, atol=1e-6))
        self.assertGreater((n*(p-p.mean(0))).sum(1).mean(), 0)
        self.assertGreater(colors[n[:,2]>.9,0].mean(), .7)
        self.assertGreater(colors[n[:,2]<-.9,2].mean(), .3)
        edges = np.sort(np.vstack((f[:,:2], f[:,1:], f[:,[2,0]])), axis=1)
        self.assertTrue(np.all(np.unique(edges,axis=0,return_counts=True)[1] == 2))
        progress = Mock()
        mesh.generate("", {"layout":"strip","detail":"draft"}, self.asset,
                      self.out, progress, lambda:False)
        raw = self.out.read_bytes()
        mesh._check_glb(raw)
        length = struct.unpack_from("<I",raw,12)[0]
        doc = json.loads(raw[20:20+length])
        self.assertEqual(doc["accessors"][3]["count"],f.size)
        self.assertEqual(doc["accessors"][2]["count"],len(p))
        self.assertEqual(progress.call_args.args[0],100)
        with self.assertRaises(ValueError):
            mesh.generate("",{"layout":"strip"},self.asset,self.out,progress,lambda:False)

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "use portable Python")
    def test_plain_background_and_single_panel(self):
        pixels = np.full((128,128,3),255,dtype=np.uint8)
        Image.fromarray(pixels).save(self.asset)
        with self.assertRaises(ValueError):
            mesh.read_views(self.asset,{})
        pixels[18:104,24:101]=[70,41,29]
        pixels[49:59,48:72]=255
        Image.fromarray(pixels).save(self.asset)
        views=mesh.read_views(self.asset,{})
        self.assertTrue(views["front"][0].all())
        p,n,colors,f=mesh._geometry(views,64)
        self.assertGreater(np.ptp(p[:,2]),.5)
        self.assertFalse(np.any(np.isnan(p)))
        self.assertTrue(np.all(np.isfinite(colors)))
        self.assertFalse(np.any(np.isnan(n)))

    @unittest.skipUnless(importlib.util.find_spec("scipy"), "use portable Python")
    def test_native_multiview_with_fake_transport(self):
        _sheet(self.asset, True)
        views = mesh.read_views(self.asset, {"layout":"grid"})
        geometry = mesh._glb(*mesh._geometry(views,64))
        client = Mock()
        client.upload.side_effect = lambda p:p.name
        client.request.side_effect = [{"prompt_id":"job1"},
            {"job1":{"outputs":{"83":{"3d":[dict(filename="a"*32+"_00001_.glb",
            subfolder="VideoGen",type="output")]}}}}, geometry]
        with patch.object(mesh.engine,"_Client",return_value=client), patch.object(mesh.engine,"_open_progress", return_value=None):
            mesh.generate("",dict(layout="grid",method="hunyuan"),self.asset,
                          self.out,Mock(),lambda:False)
        self.assertEqual(self.out.read_bytes(),geometry)
        self.assertEqual(client.upload.call_count,4)
        self.assertEqual(client.request.call_args_list[0].args[0],"/api/prompt")


if __name__ == "__main__":
    unittest.main()
