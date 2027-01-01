"""Offline font catalog, private import and FFmpeg rendering regression tests."""
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import editor
import fonts
import pipeline


class TimelineFonts(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = SimpleNamespace(root=self.root, inputs=self.root, cache=self.root)
        self.ttf = fonts.content(self.app, 'bungee')[0]

    def register(self):
        return fonts.upload(self.app, io.BytesIO(self.ttf), 'My font.TTF', len(self.ttf))

    def test_pack_and_notices(self):
        self.assertEqual(len(set(editor.FONTS)), 28)
        rows = fonts.catalog(self.app)['fonts']
        self.assertEqual(len(rows), 20)
        self.assertEqual({row['name'] for row in rows}, set(fonts.BUNDLED))
        notices = fonts.content(self.app, 'licenses')[0].decode('utf8')
        self.assertIn('SIL OPEN FONT LICENSE', notices)
        for row in rows:
            with self.subTest(row['name']):
                self.assertIn(row['name'], notices)
                self.assertFalse(row['custom'])
                raw, mime = fonts.content(self.app, row['id'])
                self.assertEqual(mime, 'font/ttf')
                self.assertEqual(fonts._inspect(raw), row['name'])
                self.assertEqual(fonts.prepare(self.app, [{'font': row['key']}], self.root/'staged'),
                                 {row['key']: row['name']})

    def test_import_deduplicates_persists_and_falls_back(self):
        row = self.register()
        key = row['key']
        self.assertTrue(row['custom'])
        self.assertEqual(self.register(), row)
        self.assertEqual(len(list((self.root / 'Fonts').iterdir())), 1)
        reopened = SimpleNamespace(root=self.root)
        self.assertIn(row, fonts.catalog(reopened)['fonts'])
        self.assertEqual(fonts.content(reopened, key)[0], self.ttf)
        cues = [{'font': key}, {'font': key}, {'font': 'Arial'}]
        self.assertEqual(fonts.prepare(reopened, cues, self.root/'staged'), {key: 'Bungee'})
        self.assertEqual(len(list((self.root / 'staged').iterdir())), 1)
        path = self.root / 'Fonts' / (key + '.ttf')
        path.write_bytes(self.ttf[:-1])
        with self.assertRaises(ValueError):
            fonts.content(reopened, key)
        self.assertNotIn(row, fonts.catalog(reopened)['fonts'])
        self.assertEqual(fonts.prepare(reopened, cues, self.root/'bad'), {key: 'Arial'})
        path.unlink()
        self.assertEqual(fonts.prepare(reopened, cues, self.root/'missing'), {key: 'Arial'})

    def test_reject_invalid_imports_and_metadata(self):
        for key in ('../bad', 'u' + 'g'*64, 'Arial,1', 'Arial\nStyle: x', None):
            with self.assertRaises(ValueError):
                fonts.choice(key)
        for key in ('../bungee', 'u' + 'a'*63, '/fonts.py', 'licenses.txt'):
            with self.assertRaises(ValueError):
                fonts.content(self.app, key)
        for name in ('../Bad.ttf', r'..\bad.ttf', 'blob.js', 'file.otf.exe', 'x:side.ttf'):
            with self.assertRaises(ValueError):
                fonts.upload(self.app, io.BytesIO(self.ttf), name, len(self.ttf))
        for size in (0, len(self.ttf)+1, fonts.MAX_BYTES+1):
            with self.assertRaises(ValueError):
                fonts.upload(self.app, io.BytesIO(self.ttf), 'file.ttf', size)
        for raw in (b'bad'*500, self.ttf[:20]+b'\xff'*4+self.ttf[24:],
                    self.ttf[:12]+b'SVG '+self.ttf[16:], self.ttf[:300]):
            with self.assertRaises(ValueError):
                fonts.upload(self.app, io.BytesIO(raw), 'file.ttf', len(raw))
        with patch('PIL.ImageFont.truetype') as reader:
            reader.return_value.getname.return_value = ('Attack,inject', 'Regular')
            with self.assertRaises(ValueError):
                self.register()
        self.assertFalse((self.root/'Fonts').exists())

    def test_local_opentype_when_available(self):
        locations = [Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts',
                     Path('/System/Library/Fonts'), Path('/usr/share/fonts/opentype')]
        for folder in locations:
            if not folder.exists():
                continue
            for path in folder.rglob('*.otf'):
                data = path.read_bytes()
                if data[:4] != b'OTTO':
                    continue
                row = fonts.upload(self.app, io.BytesIO(data), 'custom.otf', len(data))
                self.assertEqual(fonts.content(self.app, row['key']), (data, 'font/otf'))
                return
        self.skipTest('No local OpenType CFF fixture')

    @unittest.skipUnless(editor.available(), 'Needs ffmpeg and ffprobe')
    def test_synthetic_export_renders_selected_fonts(self):
        (self.root/'Assets').mkdir()
        key = 'a'*32 + '.png'
        Image.new('RGB', (320, 180), '#171717').save(self.root/'Assets'/key)

        def frame(face):
            source = dict(model='editor', export='720', fit='fill', fps=24,
                          assets={'visuals': [dict(id=key, name='photo.png', seconds=.5)]},
                          captions=[dict(text='Video Gen', at=0, seconds=.5, style='title',
                                         size=12, font=face, animation='none')])
            settings, _ = editor.settings(self.app, source)
            out = self.root / (face + '.mp4')
            with patch.object(pipeline, 'ENC', pipeline.SOFT):
                editor.generate(self.app, settings, out, lambda p, m: None, lambda: False)
            return subprocess.check_output(
                [pipeline.app_path('ffmpeg'), '-v', 'error', '-nostdin', '-i', str(out),
                 '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'],
                creationflags=pipeline.FLAGS, timeout=30)

        bungee = frame('Bungee')
        self.assertGreater(max(bungee), 200)
        self.assertNotEqual(bungee, frame('Pacifico'))
        self.assertEqual(bungee, frame(self.register()['key']))


if __name__ == '__main__':
    unittest.main()
