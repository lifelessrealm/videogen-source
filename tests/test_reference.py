"""Ref2VA conditioning and real FFmpeg staging, with no user media or model loads."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import pipeline


SETTINGS = dict(prompt='Replace the person on the left', quality='draft',
                steps=20, seed=2**32 - 1)


class ReferenceGraphTest(unittest.TestCase):
    def test_native_reference_inputs(self):
        opts = dict(SETTINGS, width=640, height=352, frames=24, audio=True)
        graph = pipeline.reference_graph(opts, ['a.jpg', 'b.png'], 'clip.mp4')
        self.assertIn('ref2va', graph['37']['inputs']['unet_name'])
        self.assertEqual(graph['55']['class_type'], 'MiniMaxH3ReferenceToVideo')
        data = graph['55']['inputs']
        self.assertEqual(data['length'], 39)
        self.assertEqual(data['ref_image_size'], 'match')
        self.assertEqual(data['ref_images.ref_image_0'], ['100', 0])
        self.assertEqual(data['ref_images.ref_image_1'], ['101', 0])
        self.assertEqual(data['ref_videos.ref_video_0'], ['86', 0])
        self.assertEqual(graph['85']['inputs']['file'], 'clip.mp4')
        self.assertNotIn('audio', graph['57']['inputs'])
        with self.assertRaises(ValueError):
            pipeline.reference_graph(opts, ['a.jpg'] * 10)


def ffmpeg(*args):
    return subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', *map(str, args)],
                          creationflags=pipeline.FLAGS, capture_output=True,
                          timeout=30, check=True).stdout


def decode_colors(path):
    # A single RGB pixel for every frame of a solid-color clip.
    raw = ffmpeg('-i', path, '-vf', 'scale=1:1', '-an', '-pix_fmt', 'rgb24',
                 '-f', 'rawvideo', 'pipe:1')
    return [max(range(3), key=raw[i:i+3].__getitem__) for i in range(0, len(raw), 3)]


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs FFmpeg')
class ReferencePipelineTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / 'ComfyInputs'
        self.image = self.root / 'picture.png'
        ffmpeg('-f', 'lavfi', '-i', 'color=red:s=160x120', '-frames:v', '1', self.image)
        self.reports = []

    def render(self, source, ref, output, generate):
        with patch.object(pipeline.engine, 'generate', side_effect=generate):
            pipeline.replace_scene('', SETTINGS, source, [ref], output,
                                   lambda p, msg: self.reports.append(p),
                                   lambda: False, self.root)
        self.assertFalse(list(self.inputs.iterdir()))
        self.assertEqual(self.reports[-1], 100)

    def test_video_keeps_final_frames_and_restores_audio(self):
        video = self.root / 'source.mp4'
        out = self.root / 'result.mp4'
        # Two shots of 60 and 61 frames each, with a green final frame.
        ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=160x120:r=24:d=5.04',
               '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=5.04',
               '-vf', "drawbox=w=iw:h=ih:c=lime:t=fill:enable='eq(n,59)+eq(n,120)'",
               '-c:v', 'libx264', '-c:a', 'aac', video)
        original = video.read_bytes()
        seeds = []

        def generate(base, guide, photo, raw, report, stop, *, graph_override):
            staged = self.inputs / graph_override['85']['inputs']['file']
            colors = decode_colors(staged)
            self.assertEqual(len(colors), guide['frames'])
            self.assertEqual(len(colors) % 17, 5)
            self.assertEqual(colors, [2] * (59 + len(seeds)) + [1] * (14 - len(seeds)))
            self.assertFalse(pipeline.probe(staged)['audio'])
            self.assertIn('<Video 1>', guide['prompt'])
            self.assertIn('<Picture 1>', guide['prompt'])
            seeds.append(guide['seed'])
            shutil.copyfile(staged, raw)

        # JPEG inputs can return an empty file on a seek to zero.
        jpeg = self.root / "replacement.jpg"
        ffmpeg('-i', self.image, '-frames:v', '1', jpeg)
        self.render(video, jpeg, out, generate)
        self.assertEqual(seeds, [2**32 - 1, 0])
        self.assertEqual(decode_colors(out), [2] * 59 + [1] + [2] * 60 + [1])
        self.assertTrue(pipeline.probe(out)['audio'])
        self.assertEqual(video.read_bytes(), original)

    def test_picture_with_video_appearance_reference(self):
        ref = self.root / 'reference.mp4'
        out = self.root / 'result.png'
        ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=128x144:r=24:d=1', ref)

        def generate(base, guide, photo, raw, report, stop, *, graph_override):
            self.assertNotIn('85', graph_override)
            for i in range(3):
                staged = self.inputs / graph_override[str(100 + i)]['inputs']['image']
                self.assertEqual(decode_colors(staged), [2 if i else 0])
                self.assertIn(f'<Picture {i+1}>', guide['prompt'])
            self.assertAlmostEqual(guide['width']/guide['height'], 4/3, delta=.05)
            shutil.copyfile(ref, raw)

        self.render(self.image, ref, out, generate)
        self.assertEqual(decode_colors(out), [2])


if __name__ == '__main__':
    unittest.main()
