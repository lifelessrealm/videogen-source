"""Offline installer tests. No external requests or environment changes."""
import hashlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import runtimes as rt


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.setup = rt.Runtime(self.root)
        self.progress = Mock()

    def touch(self,path):
        path.parent.mkdir(parents=True,exist_ok=True)
        path.touch()

    def test_legacy_runtime(self):
        self.touch(self.setup.legacy)
        self.touch(self.setup.comfy/'main.py')
        self.touch(self.setup.audio/('audiocpp_cli.exe' if rt.os.name=='nt' else 'audiocpp_cli'))
        self.assertEqual(self.setup.comfy_python(), self.setup.legacy)
        self.assertTrue(self.setup.ready('voice'))
        for key in rt._COMFY:
            self.assertTrue(self.setup.ready(key))
        self.setup.prepare('wan',self.progress,lambda:False)
        self.progress.assert_not_called()

    def test_install_checks_all_modules(self):
        self.touch(rt._python(self.setup.core))
        self.touch(self.setup.uv)
        site = next(self.setup._sites('faces'))
        self.assertFalse(self.setup.ready('faces'))
        self.touch(site/'onnxruntime/__init__.py')
        self.assertTrue(self.setup.ready('mdx'))
        self.assertFalse(self.setup.ready('faces'))
        self.touch(site/'cv2/__init__.py')
        self.assertFalse(self.setup.ready('faces'))
        self.touch(site/'onnx/__init__.py')
        self.assertTrue(self.setup.ready('faces'))

    def test_all_planners_share_the_transformers_runtime(self):
        self.touch(rt._python(self.setup.core))
        self.touch(self.setup.uv)
        site = next(self.setup._sites('qwen4'))
        def install(args, cancelled):
            if args[0] == self.setup.uv:
                self.assertIn('transformers==4.57.6', args)
                self.assertIn(rt._TORCH, args)
                self.touch(site/'transformers/__init__.py')
                self.touch(site/'torch/__init__.py')
            else:
                self.assertIn('Qwen3ForCausalLM', args[-1])
        with patch.object(self.setup, '_command', side_effect=install) as command:
            self.setup.prepare('qwen4', self.progress, lambda:False)
            for key in rt.PLANNERS:
                self.assertTrue(self.setup.ready(key))
                self.setup.prepare(key, self.progress, lambda:False)
            self.assertEqual(command.call_count, 2)

    def test_reject_unknown_or_cancelled(self):
        with self.assertRaises(ValueError):
            self.setup.prepare('foo',self.progress,lambda:False)
        for key in ('voice','mdx','wan'):
            with self.assertRaisesRegex(RuntimeError,'cancelled'):
                self.setup.prepare(key,self.progress,lambda:True)
        with self.assertRaisesRegex(RuntimeError,'desktop setup'):
            self.setup.prepare('sd15',self.progress,lambda:False)

    def test_torch_and_whisper_use_core_not_system(self):
        self.touch(rt._python(self.setup.core))
        self.touch(self.setup.uv)
        site = next(self.setup._sites('whisper_tiny'))
        def fake(args,cancelled):
            if args[0] == self.setup.uv:
                self.assertIn(rt._python(self.setup.core),args)
                self.assertIn(rt._TORCH,args)
                self.touch(site/'whisper/__init__.py')
                self.touch(site/'torch/__init__.py')
        with patch.object(self.setup,'_command',side_effect=fake) as wrapped:
            self.setup.prepare('whisper_tiny',self.progress,lambda:False)
            self.assertEqual(wrapped.call_count,2)
            self.assertTrue(self.setup.ready('whisper_base'))

    def test_preserve_models_during_comfy_bootstrap(self):
        self.touch(rt._python(self.setup.core))
        self.touch(self.setup.uv)
        existing = self.setup.comfy/'models/checkpoints/keep.bin'
        self.touch(existing)
        existing.write_bytes(b'saved')
        def fake_download(url,sha256,path,*rest):
            self.assertIn('ComfyUI',url)
            with zipfile.ZipFile(path,'w') as z:
                prefix = 'ComfyUI-'+rt._COMFY_VERSION+'/'
                for name in ('main.py','requirements.txt','models/placeholder'):
                    z.writestr(prefix+name,name)
        def fake_run(args,cancelled):
            if args[1]=='venv':
                self.touch(self.setup.comfy_python())
            if args[1]=='pip':
                self.assertIn(self.setup.comfy_python(),args)
                self.assertIn(self.setup.comfy/'requirements.txt',args)
                self.assertNotIn(rt._python(self.setup.core),args)
        with patch.object(rt,'_download',side_effect=fake_download),patch.object(self.setup,'_command',side_effect=fake_run):
            self.setup.prepare('sdxl',self.progress,lambda:False)
        self.assertTrue(self.setup.ready('wan'))
        self.assertEqual(existing.read_bytes(),b'saved')

    def test_refuse_checksum_mismatch(self):
        buf = io.BytesIO(b'different contents')
        buf.headers = {}
        with patch.object(rt,'build_opener') as factory:
            factory.return_value.open.return_value=buf
            with self.assertRaisesRegex(ValueError,'checksum'):
                rt._download('https://github.com/test/',hashlib.sha256(b'expected').hexdigest(),
                             self.root/'archive.zip',lambda:False,Mock())

    def test_archive_containment(self):
        path = self.root/'unsafe.zip'
        with zipfile.ZipFile(path,'w') as z:
            z.writestr('../file.bin',b'bad')
        with self.assertRaises(ValueError):
            rt._extract(path,self.root/'out',lambda:False)
        self.assertFalse((self.root/'file.bin').exists())


if __name__=='__main__':
    unittest.main()

