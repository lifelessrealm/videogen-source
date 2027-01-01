"""Only synthetic bytes in a temporary model folder. No network, software setup or live models."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from test_model_manager import DATA, FILE, SECOND, PACKS, mm


def artifact(path, data):
    return mm.Artifact(path, FILE.url, len(data), hashlib.sha256(data).hexdigest())


class ScanTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.folder = self.root/'Manual models'
        self.folder.mkdir()
        self.dest = self.folder/FILE.path
        self.other = self.folder/SECOND.path
        self.m = self.manager(PACKS)

    def manager(self, packs):
        self.enterContext(patch.object(mm, 'CATALOG', packs))
        m = mm.Manager(self.root, prepare=Mock(), runtime_ready=Mock(return_value=True))
        m.opener = Mock()
        m.post(dict(action='save', folder=str(self.folder)))
        return m

    def write(self, name, data=DATA):
        path = self.folder/name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def finish(self, status='done'):
        self.m.thread.join(5)
        self.assertFalse(self.m.busy)
        self.assertEqual(self.m.transfer['status'], status, self.m.transfer)
        self.assertEqual(self.m.transfer['action'], 'scan')
        self.m.opener.open.assert_not_called()
        self.m.prepare.assert_not_called()
        self.assertFalse(list(self.folder.rglob('*.import')))
        return self.m.transfer.get('summary')

    def scan(self, status='done'):
        state = self.m.post(dict(action='scan', folder=str(self.folder), ids=[]))
        self.assertTrue(state['busy'])
        self.assertEqual(state['transfer']['action'], 'scan')
        return self.finish(status)

    def test_recursive_renamed_duplicate_shared_files_and_restart(self):
        source = self.write('nested/downloads/reorganized weights.gguf')
        duplicate = self.write('a second copy with no extension')
        self.write('metadata.txt', b'unrecognized')
        self.m.on_change = Mock()
        with patch.object(self.m, '_digest', wraps=self.m._digest) as hashes:
            result = self.scan()
            self.assertEqual(hashes.call_count, 1)
        self.assertEqual(result['added'], ['demo', 'two'])
        self.assertEqual(result['copied'], 2)
        self.assertEqual(self.m.transfer['progress'], 100)
        self.m.on_change.assert_called_once()
        for path in (source, duplicate, self.dest, self.other):
            self.assertEqual(path.read_bytes(), DATA)
        self.assertEqual(self.m.selected, ['demo', 'two'])
        self.assertTrue(all(self.m.available().values()))
        self.assertNotIn(str(source), self.m.config.read_text(encoding='utf8'))
        self.m = mm.Manager(self.root, prepare=Mock())
        self.m.opener = Mock()
        with patch.object(self.m, '_digest', wraps=self.m._digest) as hashes:
            result = self.scan()
            if mm._stamp(self.dest, self.dest.stat()):
                hashes.assert_not_called()
        self.assertEqual(result['existing'], ['demo', 'two'])
        self.assertEqual(result['added'], [])
        self.assertEqual(result['copied'], 0)
        self.assertEqual(self.m.find(FILE.path), self.dest)
        self.assertEqual(source.read_bytes(), DATA)

    def test_in_place_original_and_manual_overwrite_never_acquire_ownership(self):
        self.write(FILE.path)
        result = self.scan()
        self.assertEqual(result['copied'], 1)
        self.assertNotIn(str(self.dest), self.m.owned)
        self.assertIn(str(self.other), self.m.owned)
        self.assertIsNone(mm.Manager(self.root).state()['packs'][0]['removal'])
        backup = self.other.with_name('keep original')
        self.other.rename(backup)
        self.write(SECOND.path)
        self.scan()
        self.assertNotIn(str(self.other), self.m.owned)
        self.assertIsNone(self.m.state()['packs'][1]['removal'])
        self.assertEqual(backup.read_bytes(), DATA)

    def test_same_size_tampering_and_conflicts_preserve_both_files(self):
        source = self.write('my-copy')
        self.scan()
        for path in (self.dest, self.other):
            info = path.stat()
            path.write_bytes(b'?'*len(DATA))
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
        result = self.scan()
        self.assertEqual(result['conflicts'], ['demo', 'two'])
        self.assertEqual(result['added'], [])
        self.assertFalse(any(self.m.available().values()))
        for path in (self.dest, self.other):
            self.assertEqual(path.read_bytes(), b'?'*len(DATA))
            self.assertNotIn(str(path), self.m.owned)
        self.assertEqual(source.read_bytes(), DATA)

    def test_incomplete_pack_same_size_different_hashes_and_shared_path(self):
        distinct = DATA[::-1]
        extra = artifact('extra/weights.bin', distinct)
        self.m = self.manager(dict(one=mm.Pack('Two files', 'Image', '', (FILE, extra)),
                                   shared=mm.Pack('Shared', 'Image', '', (FILE,))))
        self.write('part one', DATA)
        self.write('not part two', b'!'*len(DATA))
        result = self.scan()
        self.assertEqual(result['added'], ['shared'])
        self.assertFalse((self.folder/extra.path).exists())
        self.assertFalse(self.m.available()['one'])
        self.write('nested/second part', distinct)
        result = self.scan()
        self.assertEqual(result['existing'], ['shared'])
        self.assertEqual(result['added'], ['one'])
        self.assertEqual(result['copied'], 1)
        self.assertEqual((self.folder/extra.path).read_bytes(), distinct)
        self.assertTrue(all(self.m.available().values()))
        self.assertIsNone(self.m.state()['packs'][1]['removal'])

    def test_missing_part_and_software_requirements(self):
        extra = artifact('extra/blob.bin', DATA[::-1])
        self.m = self.manager({'pack': mm.Pack('Multi', 'Image', '', (FILE, extra))})
        self.write('one-file')
        result = self.scan()
        self.assertEqual(result['incomplete'], ['pack'])
        self.assertFalse(self.dest.exists())
        self.write('second-file', DATA[::-1])
        self.m.runtime_ready.return_value = False
        result = self.scan()
        self.assertEqual(result['added'], ['pack'])
        self.assertEqual(result['needsSetup'], ['pack'])
        self.assertFalse(self.m.state()['packs'][0]['installed'])
        self.assertTrue(self.m.state()['packs'][0]['verified'])

    def test_studio_saved_folder_scan_refreshes_live_availability(self):
        # Exercise the actual HTTP handler and Studio callback, using an in-memory socket.
        import test_server
        import creative
        import voice
        server = test_server.server
        self.enterContext(patch.object(server, 'MODELS', self.root/'mock runtime weights'))
        self.enterContext(patch.object(server.media, 'available', return_value=dict(
            voice=False, h3=False, reference=False)))
        self.enterContext(patch.object(creative, 'available', return_value={}))
        self.enterContext(patch.object(voice, 'ready', return_value=False))
        ready = self.enterContext(patch.object(server.runtimes.Runtime, 'ready', side_effect=lambda k: k != 'two'))
        self.app = server.Studio(self.root)
        self.fake_server = SimpleNamespace(studio=self.app, host=test_server.HOST)
        self.m = self.app.models
        self.m.opener = self.m.prepare = Mock()
        saved = self.m.state()['savedFolder']
        self.assertEqual(saved, str(self.folder))
        self.assertFalse(self.app.available['demo'])
        self.write('download.bin')
        payload = dict(action='scan', folder=saved)
        with self.app.projects.planner:
            self.assertEqual(test_server.StudioTests.request(self, '/api/models', payload)[0], 400)
        self.app.jobs.append(dict(status='queued'))
        self.assertEqual(test_server.StudioTests.request(self, '/api/models', payload)[0], 400)
        self.app.jobs.clear()
        self.assertEqual(test_server.StudioTests.request(self, '/api/models', payload)[0], 200)
        self.assertEqual(self.finish()['needsSetup'], ['two'])
        self.assertTrue(self.app.reload_engine)
        self.assertTrue(self.app.available['demo'])
        self.assertFalse(json.loads(self.app.state())['available']['two'])
        ready.side_effect = lambda k: True
        self.assertEqual(self.scan()['needsSetup'], [])
        self.assertTrue(self.app.available['two'])

    def test_saved_folder_only_no_hard_links_no_partials(self):
        outside = self.root/'outside.bin'
        outside.write_bytes(DATA)
        os.link(outside, self.folder/'looks-like-weights')
        self.write('.vg-' + FILE.sha256 + '.part')
        self.write('unknown.txt', b'other file')
        for overrides in (dict(folder=str(self.root)), dict(folder=str(self.root/'different')),
                          dict(source=str(outside)), dict(folder='../bad'), dict(id='demo')):
            with self.subTest(overrides), self.assertRaises(ValueError):
                self.m.post(dict(action='scan', **overrides))
        with self.m.reader(), self.assertRaises(ValueError):
            self.m.post({'action': 'scan'})
        with patch.object(self.m, '_digest', wraps=self.m._digest) as hashes:
            result = self.scan()
            hashes.assert_not_called()
        self.assertGreater(result['skipped'], 0)
        self.assertEqual(result['added'], [])
        self.assertEqual(outside.read_bytes(), DATA)
        self.assertFalse(self.dest.exists())

    def test_linked_subdirectory_and_target_are_never_followed(self):
        outside = self.root/'private'
        outside.mkdir()
        (outside/'nested.bin').write_bytes(DATA)
        try:
            (self.folder/'linked').symlink_to(outside, target_is_directory=True)
            self.dest.parent.symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest('This system does not allow symbolic links')
        with patch.object(self.m, '_digest', wraps=self.m._digest) as hashes:
            result = self.scan()
            hashes.assert_not_called()
        self.assertIn('demo', result['conflicts'])
        self.assertEqual(result['added'], [])
        self.assertEqual(len(list(outside.iterdir())), 1)
        with self.assertRaises(ValueError):
            self.m.post(dict(action='save', folder=str(self.folder/'linked')))

    def test_restrictions_disk_space_and_empty_folder(self):
        self.assertEqual(self.scan()['added'], [])
        self.write('source')
        with patch.object(mm, '_free', return_value=0):
            result = self.scan()
        self.assertEqual(result['noSpace'], ['demo', 'two'])
        self.assertFalse(self.dest.exists())
        with patch.object(mm, '_restriction', side_effect=lambda k:'unsupported' if k=='demo' else ''):
            result = self.scan()
        self.assertEqual(result['added'], ['two'])
        self.assertEqual(result['needsSetup'], ['two'])
        self.assertFalse(self.dest.exists())

    def test_cancellation_after_staging_and_reader_lock(self):
        source = self.write('nested/source')
        ready, release = threading.Event(), threading.Event()
        stage = mm._FolderScan._stage

        def pause(scan, *args):
            stage(scan, *args)
            ready.set()
            release.wait(5)

        with patch.object(mm._FolderScan, '_stage', pause):
            self.m.post({'action': 'scan'})
            try:
                self.assertTrue(ready.wait(3))
                self.assertGreater(self.m.state()['transfer']['progress'], 0)
                with self.assertRaises(ValueError):
                    self.m.post({'action': 'scan'})
                with self.assertRaises(ValueError), self.m.reader():
                    self.fail('Reader acquired during scan')
                self.m.post({'action': 'cancel'})
            finally:
                release.set()
            self.finish('cancelled')
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.other.exists())
        self.assertEqual(source.read_bytes(), DATA)
        self.assertEqual(self.m.verified, {})

    def test_late_conflict_and_config_write_failure_roll_back(self):
        source = self.write('source')
        old = self.m.config.read_bytes()
        with patch.object(self.m, '_save', side_effect=OSError('disk full')):
            self.scan('error')
        self.assertEqual(self.m.config.read_bytes(), old)
        self.assertEqual(self.m.verified, {})
        self.assertEqual(self.m.owned, {})
        self.assertEqual(self.m.stamps, {})
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.other.exists())
        stage = mm._FolderScan._stage

        def late_file(scan, *args):
            stage(scan, *args)
            self.write(SECOND.path, b'user file')

        with patch.object(mm._FolderScan, '_stage', late_file):
            self.scan('error')
        self.assertFalse(self.dest.exists())
        self.assertEqual(self.other.read_bytes(), b'user file')
        self.assertEqual(source.read_bytes(), DATA)
        self.assertEqual(self.m.config.read_bytes(), old)


if __name__ == '__main__':
    unittest.main()
