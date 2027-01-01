"""Offline tests with in-memory responses, never touching installed models."""
import hashlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import model_manager as mm


DATA = b'example bytes of a working model'
FILE = mm.Artifact('checkpoints/test.safetensors', 'https://huggingface.co/test/demo',
                   len(DATA), hashlib.sha256(DATA).hexdigest())
SECOND = mm.Artifact('vae/two.safetensors', 'https://huggingface.co/test/second', FILE.size, FILE.sha256)
PACKS = {'demo':mm.Pack('Demo', 'Image', '', (FILE,)),
         'two':mm.Pack('Second', 'Image', '', (SECOND,), requires=('demo',))}


def response(data=DATA, offset=0):
    stream = io.BytesIO(data[offset:])
    stream.status = 206 if offset else 200
    stream.headers = {'Content-Length':str(len(data)-offset),
                      'Content-Range':f'bytes {offset}-{len(data)-1}/{len(data)}'}
    return stream


class ModelManagerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.enterContext(patch.object(mm, 'CATALOG', PACKS))
        self.notice = Mock()
        self.m = mm.Manager(self.root, on_change=self.notice)
        self.folder = self.root/'External models'
        self.dest = self.folder/FILE.path
        self.m.opener = Mock()
        self.m.opener.open.side_effect = lambda *a, **kw: response()

    def finish(self, status='done'):
        self.m.thread.join(8)
        self.assertFalse(self.m.busy)
        self.assertEqual(self.m.transfer['status'],status,self.m.transfer)

    def start(self, key='demo'):
        self.m.post(dict(action='install', ids=[key], folder=str(self.folder)))

    def test_install_verify_recheck_restart_and_dependencies(self):
        prepare = Mock()
        self.m.prepare = prepare
        self.start('two')
        self.finish()
        self.assertEqual([call.args[0] for call in prepare.call_args_list],['demo','two'])
        self.assertEqual(self.m.opener.open.call_count,2)
        self.assertEqual(self.dest.read_bytes(),DATA)
        self.assertEqual(self.m.available(),{'demo':True,'two':True})
        self.assertEqual(self.m.state()['packs'][0]['remaining'],0)
        self.assertTrue(self.m.state()['packs'][1]['verified'])
        self.notice.assert_called_once_with()
        self.start()
        self.finish()
        self.assertEqual(self.m.opener.open.call_count,2)
        second = mm.Manager(self.root)
        self.assertEqual(second.folder,self.folder)
        self.assertEqual(second.find(FILE.path),self.dest)
        self.assertEqual(second.selected,['demo'])
        self.assertTrue(second.available()['two'])
        self.dest.unlink()
        self.assertFalse(second.available()['two'])

    def test_folder_change_preserves_previous_packs_and_comfy_settings(self):
        self.start()
        self.finish()
        other = self.root/'another location'
        data = self.m.post(dict(action='inspect', folder=str(other)))
        self.assertFalse(other.exists())
        self.assertEqual(self.m.folder,self.folder)
        self.assertTrue(data['packs'][0]['installed'])
        self.m.post(dict(action='save',folder=str(other),ids=['two']))
        self.finish()
        restored = mm.Manager(self.root)
        self.assertEqual(restored.folder,other)
        self.assertEqual(restored.find(FILE.path),self.dest)
        args = restored.comfy_args()
        self.assertEqual(args[0],'--extra-model-paths-config')
        paths = json.loads(Path(args[1]).read_text(encoding='utf-8'))
        self.assertIn(str(self.folder/'checkpoints'),[entry['checkpoints'] for entry in paths.values()])
        self.assertEqual(list(paths.values())[-1]['checkpoints'],str(other/'checkpoints'))

    def test_previous_models_reused(self):
        with patch.object(mm, '_LEGACY', {'demo'}):
            path = self.m.comfy/FILE.path
            path.parent.mkdir(parents=True)
            path.write_bytes(DATA)
            self.assertTrue(self.m.available()['demo'])
            self.start()
            self.finish()
            self.assertEqual(self.m.find(FILE.path),path)
            self.m.opener.open.assert_not_called()

    def test_invalid_hash_keeps_previous_content_and_retry_repairs(self):
        self.dest.parent.mkdir(parents=True)
        self.dest.write_bytes(b'old version')
        self.m.opener.open.side_effect = lambda *a, **kw: response(b'!'*len(DATA))
        self.start()
        self.finish('error')
        self.assertIn('SHA-256', self.m.transfer['message'])
        self.assertEqual(self.dest.read_bytes(), b'old version')
        self.assertFalse(self.m.available()['demo'])
        self.m.opener.open.side_effect = lambda *a, **kw: response()
        self.start()
        self.finish()
        self.assertEqual(self.dest.read_bytes(),DATA)
        self.assertEqual(next(self.dest.parent.glob('*.previous-*')).read_bytes(),b'old version')

    def test_resume_previous_partial(self):
        self.dest.parent.mkdir(parents=True)
        part = self.dest.parent/('.vg-'+FILE.sha256+'.part')
        part.write_bytes(DATA[:4])
        self.m.opener.open.side_effect = lambda *a,**kw: response(offset=4)
        self.start()
        self.finish()
        self.assertFalse(part.exists())
        self.assertEqual(self.dest.read_bytes(),DATA)
        self.assertEqual(self.m.opener.open.call_args.args[0].get_header('Range'),'bytes=4-')

    def test_refuse_changed_range_or_size(self):
        for bad in ['Content-Range','Content-Length']:
            part=self.dest.parent/('.vg-'+FILE.sha256+'.part')
            part.parent.mkdir(parents=True,exist_ok=True)
            part.write_bytes(DATA[:3])
            stream = response(offset=3)
            stream.headers[bad] = '999'
            self.m.opener.open.side_effect = lambda *a,**kw: stream
            self.start()
            self.finish('error')
            self.assertFalse(self.dest.exists())
            self.assertEqual(part.read_bytes(),DATA[:3])

    def test_cancel_and_concurrent_lock(self):
        entered = threading.Event()
        ready = threading.Event()
        def download(*a,**kw):
            entered.set()
            ready.wait(3)
            return response()
        self.m.opener.open.side_effect = download
        self.start()
        self.assertTrue(entered.wait(3))
        with self.assertRaises(ValueError):
            self.start()
        with self.assertRaises(ValueError):
            self.m.post(dict(action='save',folder=str(self.root)))
        self.m.post({'action':'cancel'})
        ready.set()
        self.finish('cancelled')
        self.assertFalse(self.dest.exists())

    def test_reject_unknown_models_and_hostile_paths(self):
        for path in ('..','../../', 'http://example.com', '//server/share', str(self.folder/'..'/'out')):
            with self.assertRaises(ValueError):
                self.m.post(dict(action='install', ids=['demo'],folder=path))
        with self.assertRaises(ValueError):
            self.start('https://invalid.local/bad')
        with self.assertRaises(ValueError):
            self.m.find('../outside')
        with self.assertRaises(ValueError):
            mm.Artifact('../etc/passwd', FILE.url, FILE.size, FILE.sha256)
        with self.assertRaises(ValueError):
            mm.Artifact(FILE.path, 'https://untrusted.site/payload', FILE.size, FILE.sha256)
        with self.assertRaises(ValueError):
            mm._Redirect().redirect_request(None,None,302,'',{},'http://localhost:3000')
        self.m.opener.open.assert_not_called()

    def test_refuse_linked_target(self):
        original = self.root/'external'
        original.write_bytes(DATA)
        self.dest.parent.mkdir(parents=True)
        os.link(original,self.dest)
        self.start()
        self.finish('error')
        self.assertEqual(original.read_bytes(),DATA)
        self.m.opener.open.assert_not_called()

    def test_full_disk(self):
        with patch.object(mm.shutil,'disk_usage',return_value=Mock(free=1)):
            self.start()
            self.finish('error')
        self.assertIn('space', self.m.transfer['message'])
        self.m.opener.open.assert_not_called()


class CatalogTests(unittest.TestCase):
    def test_known_manifests_and_dependency_ids(self):
        self.assertTrue({"wan","h3","reference","music","voice","faces","u2netp","realesrgan",
                         "mdx","sd15","sdxl","whisper_tiny","whisper_base",*mm.ASSISTANTS,*mm.HUNYUAN}
                        <= mm.CATALOG.keys())
        paths=set()
        for key,pack in mm.CATALOG.items():
            self.assertTrue(pack.files)
            for artifact in pack.files:
                self.assertNotIn(artifact.path,paths)
                paths.add(artifact.path)
                self.assertGreater(artifact.size,0)
            self.assertTrue(set(pack.requires)<=mm.CATALOG.keys())

    def test_local_planners_are_complete_and_pinned(self):
        directories=set()
        for key, shards in {"qwen":1, "qwen15":1, "qwen4":3, "qwen7":4}.items():
            pack=mm.PLANNERS[key]
            names={Path(f.path).name for f in pack.files}
            self.assertTrue({"config.json","tokenizer.json","tokenizer_config.json",
                             "generation_config.json","merges.txt","vocab.json"} <= names)
            self.assertEqual({f.url.rsplit("/",1)[0] for f in pack.files},
                             {pack.files[0].url.rsplit("/",1)[0]})
            self.assertRegex(pack.files[0].url,r"/resolve/[0-9a-f]{40}/")
            directories.add(Path(pack.files[0].path).parent)
            if shards==1:
                self.assertIn("model.safetensors",names)
            else:
                self.assertIn("model.safetensors.index.json",names)
                for n in range(1,shards+1):
                    self.assertIn(f"model-{n:05d}-of-{shards:05d}.safetensors",names)
        self.assertEqual(len(directories),4)

    def test_mac_native_and_translated(self):
        with (patch.object(mm.platform,'system',return_value='Darwin'),
              patch.object(mm.platform,'machine',return_value='arm64'),
              patch.object(mm,'_mac_can_run_arm64') as probe):
            for key in ('wan', 'whisper_tiny', 'triposr', *mm.ASSISTANTS):
                self.assertFalse(mm._restriction(key))
            self.assertIn('NVIDIA',mm._restriction('h3'))
            probe.assert_not_called()
        with (patch.object(mm.platform,'system',return_value='Darwin'),
              patch.object(mm.platform,'machine',return_value='x86_64'),
              patch.object(mm,'_mac_can_run_arm64',return_value=True)):
            for key in ('wan', 'whisper_base', 'triposr', *mm.ASSISTANTS):
                self.assertIn('Rosetta',mm._restriction(key))
                self.assertIn('videogen.fun',mm._restriction(key))
            self.assertFalse(mm._restriction('faces'))
            self.assertIn('NVIDIA',mm._restriction('reference'))

    def test_mac_arm_probe(self):
        for result,expected in [(Mock(returncode=0,stdout=b'arm64'),True),
                                (Mock(returncode=1,stdout=b''),False),
                                (OSError(),False)]:
            mm._mac_can_run_arm64.cache_clear()
            with patch.object(mm.subprocess,'run',side_effect=[result]) as command:
                self.assertEqual(mm._mac_can_run_arm64(),expected)
                self.assertEqual(mm._mac_can_run_arm64(),expected)
                command.assert_called_once()
        mm._mac_can_run_arm64.cache_clear()

    def test_mac_restrictions(self):
        with patch.object(mm.platform,'system',return_value='Darwin'),patch.object(mm.platform,'machine',return_value='x86_64'):
            self.assertTrue(mm._restriction('h3'))
            self.assertTrue(mm._restriction('whisper_tiny'))
            for key in (*mm.PLANNERS,*mm.HUNYUAN):
                self.assertTrue(mm._restriction(key))
            self.assertFalse(mm._restriction('voice'))
            self.assertFalse(mm._restriction('u2netp'))


if __name__=='__main__':
    unittest.main()

