"""Offline checks for the local MiniMax H3 text and image graphs."""
import json
from pathlib import Path
import sys
import unittest


sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / "studio"))
import h3


class LocalH3Tests(unittest.TestCase):
    def setUp(self):
        self.settings = dict(width=864, height=480, frames=120, steps=20, seed=42,
                             prompt="Rain hitting the harbor. Waves splash against the dock.")

    def test_text_with_sound(self):
        graph = json.loads(json.dumps(h3.build_graph(self.settings)))
        self.assertEqual(graph["55"]["class_type"], "MiniMaxH3ImageToVideo")
        self.assertEqual(graph["55"]["inputs"]["length"], 124)
        self.assertNotIn("first_frame", graph["55"]["inputs"])
        self.assertEqual(graph["38"]["inputs"]["type"], "minimax")
        self.assertEqual(graph["51"]["inputs"]["conditioning"], ["55", 0])
        self.assertEqual(graph["3"]["inputs"]["latent_image"], ["55", 1])
        self.assertEqual(graph["53"]["inputs"]["noise_seed"], 42)
        self.assertEqual(graph["52"]["inputs"]["steps"], 20)
        self.assertEqual(graph["57"]["inputs"], {"images": ["8", 0], "fps": 24, "audio": ["9", 0]})
        self.assertEqual(graph["8"]["inputs"]["samples"], graph["9"]["inputs"]["samples"])
        self.assertEqual(graph["58"]["inputs"]["codec"], "h264")
        self.assertEqual(graph["58"]["inputs"]["format"], "mp4")
        self.assertNotIn("https://", json.dumps(graph))

    def test_image_crop_and_silent_output(self):
        graph = h3.build_graph({**self.settings, "audio": False}, "start.png")
        self.assertEqual(graph["56"]["inputs"]["image"], "start.png")
        self.assertEqual(graph["60"]["inputs"]["crop"], "center")
        self.assertEqual(graph["55"]["inputs"]["first_frame"], ["60", 0])
        self.assertNotIn("audio", graph["57"]["inputs"])
        self.assertNotIn("VAEDecodeAudio", {n["class_type"] for n in graph.values()})

    def test_grid(self):
        for frames in range(5, 363):
            snapped = h3.snap_frames(frames)
            self.assertIn(snapped, range(5, 363, 17))
            self.assertLessEqual(frames, snapped)
            self.assertLess(snapped, frames + 17)
        with self.assertRaises(ValueError):
            h3.build_graph({**self.settings, "width": 863})
        with self.assertRaises(ValueError):
            h3.snap_frames(363)
        del self.settings["frames"]
        graph = h3.build_graph({**self.settings, "duration": 15})
        self.assertEqual(graph["55"]["inputs"]["length"], 362)

    def test_all_links_and_downloads(self):
        graph = h3.build_graph(self.settings, "frame.jpg")
        visited = set()

        def visit(key):
            if key in visited:
                return
            visited.add(key)
            for arg in graph[key]["inputs"].values():
                if isinstance(arg, list):
                    visit(arg[0])
        visit("58")
        self.assertEqual(visited, set(graph))
        self.assertEqual(set(h3.MODELS), set(h3.SIZES))
        self.assertEqual(set(h3.MODELS), set(h3.HASHES))
        for path, url in h3.MODELS.items():
            self.assertTrue(url.startswith("https://huggingface.co/Comfy-Org/MiniMax-H3/"))
            self.assertTrue(url.endswith(path))
            self.assertIn(Path(path).name, json.dumps(graph))
            self.assertRegex(h3.HASHES[path], r"^[0-9a-f]{64}$")
        self.assertEqual(sum(h3.SIZES.values()), 35087209179)


if __name__ == "__main__":
    unittest.main()
