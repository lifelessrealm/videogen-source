"""GLB surface, skin and animation checks. No downloaded assets needed."""
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import unittest
import numpy as np
from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import mesh


def fixture(**options):
    y, x = np.mgrid[-48:48, -48:48]
    panels = {}
    for side, color in [('front', [238, 112, 30]), ('left', [52, 65, 149]),
                        ('back', [14, 182, 164]), ('right', [91, 23, 99])]:
        radius = 30 if side in ('front', 'back') else 20
        fg = (x / radius)**2 + (y / 45)**2 < 1
        colors = np.full((96, 96, 3), color, dtype=np.uint8)
        colors[32:46, 32:60] //= 2
        panels[side] = (fg, colors)
    geometry = mesh._geometry(panels, 64)
    raw = mesh._glb(*geometry, settings=options, pictures=panels)
    mesh._check_glb(raw)
    return raw


@unittest.skipUnless(importlib.util.find_spec('scipy'), 'requires scipy for silhouette reconstruction')
class RigTests(unittest.TestCase):
    def decode(self, **options):
        raw = fixture(**options)
        length = struct.unpack_from('<I', raw, 12)[0]
        self.doc = json.loads(raw[20:20+length])
        self.binary = raw[28+length:]
        self.prim = self.doc['meshes'][0]['primitives'][0]
        self.attr = self.prim['attributes']
        self.assertEqual(len(self.binary), self.doc['buffers'][0]['byteLength'])
        for block in self.doc['bufferViews']:
            self.assertEqual(block['byteOffset'] % 4, 0)
            self.assertLessEqual(block['byteOffset']+block['byteLength'], len(self.binary))

    def block(self, index):
        view = self.doc['bufferViews'][index]
        start = view['byteOffset']
        return self.binary[start:start + view['byteLength']]

    def data(self, accessor):
        acc = self.doc['accessors'][accessor]
        dtype = {5121:'u1', 5125:'<u4', 5126:'<f4'}[acc['componentType']]
        return np.frombuffer(self.block(acc['bufferView']), dtype).reshape(acc['count'], -1)

    def test_static_defaults(self):
        self.decode()
        self.assertEqual(set(self.attr), {'POSITION', 'NORMAL', 'COLOR_0'})
        for key in ('animations', 'skins', 'textures'):
            self.assertNotIn(key, self.doc)

    def test_uv_and_atlas(self):
        self.decode(texture=True, finish='metal')
        self.assertNotIn('COLOR_0', self.attr)
        uv = self.data(self.attr['TEXCOORD_0'])
        points = self.data(self.attr['POSITION'])
        self.assertEqual(uv.shape, (len(points), 2))
        self.assertTrue(np.all((uv > 0) & (uv < 1)))
        faces = self.data(self.prim['indices']).reshape(-1, 3)
        self.assertLess(faces.max(), len(points))
        self.assertLess(np.ptp(uv[faces], axis=1).max(), .5)
        colors = self.doc['images'][0]
        self.assertEqual(colors['mimeType'], 'image/png')
        with Image.open(io.BytesIO(self.block(colors['bufferView']))) as atlas:
            self.assertEqual(atlas.getpixel((8, 8)), (238, 112, 30))
            self.assertEqual(atlas.getpixel((8, atlas.height-8)), (14, 182, 164))
        material = self.doc['materials'][0]['pbrMetallicRoughness']
        self.assertGreater(material['metallicFactor'], .8)
        self.assertEqual(material['baseColorTexture']['index'], 0)

    def test_skin_rest_pose_and_animation(self):
        self.decode(texture=True, rig='spine', motion='sway', finish='gloss')
        skin = self.doc['skins'][0]
        self.assertEqual(skin['joints'], [1, 2, 3])
        self.assertEqual(self.doc['nodes'][0]['skin'], 0)
        weights = self.data(self.attr['WEIGHTS_0'])
        joints = self.data(self.attr['JOINTS_0'])
        self.assertEqual(weights.shape, joints.shape)
        self.assertTrue(np.allclose(weights.sum(axis=1), 1))
        self.assertGreaterEqual(weights.min(), 0)
        self.assertEqual(set(np.unique(joints)), {0, 1, 2})
        self.assertTrue((np.count_nonzero(weights, axis=1) == 2).any())
        inverse = self.data(skin['inverseBindMatrices']).reshape(3, 4, 4)
        transform = np.eye(4)
        for i, joint in enumerate(skin['joints']):
            transform[:3, 3] += self.doc['nodes'][joint].get('translation', [0, 0, 0])
            self.assertTrue(np.allclose(transform @ inverse[i].T, np.eye(4), atol=1e-6))
        clip = self.doc['animations'][0]
        self.assertEqual(clip['name'], 'Sway')
        self.assertEqual([ch['target']['node'] for ch in clip['channels']], [2, 3])
        for sampler in clip['samplers']:
            times, rotations = self.data(sampler['input']).ravel(), self.data(sampler['output'])
            self.assertTrue((np.diff(times) > 0).all())
            self.assertTrue(np.allclose(np.linalg.norm(rotations, axis=1), 1))
            self.assertTrue(np.allclose(rotations[0], rotations[-1], atol=1e-6))
            self.assertGreater(np.ptp(rotations[:, 2]), .05)

    def test_turntable_with_and_without_bones(self):
        for rig, index in [('none', 0), ('spine', 1)]:
            self.decode(rig=rig, motion='turn')
            clip = self.doc['animations'][0]
            self.assertEqual(clip['name'], 'Turntable')
            self.assertEqual(clip['channels'][0]['target']['node'], index)
            track = self.data(clip['samplers'][0]['output'])
            self.assertTrue(np.allclose(track[0], -track[-1], atol=1e-6))
            self.assertAlmostEqual(track[len(track)//2, 1], 1.)

    def test_unrecognized_motion(self):
        with self.assertRaises(ValueError):
            self.decode(motion='unknown')


if __name__ == '__main__':
    unittest.main()
