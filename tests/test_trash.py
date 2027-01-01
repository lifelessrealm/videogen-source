"""Trash HTTP tests using isolated JSON, generated job descriptors and synthetic byte fixtures."""
import json
import os
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_server as api
from test_server import server


class TrashTests(unittest.TestCase):
    request = api.StudioTests.request

    def setUp(self):
        api.StudioTests.setUp(self)
        self.base = self.app.projects.base
        self.archives = self.base / 'Trash'

    def reopen(self):
        self.app = self.fake_server.studio = server.Studio(self.root)
        self.app.available['wan'] = True
        self.app.ready = True

    def trash(self, action='list', expected=200, **fields):
        code, body, _ = self.request('/api/trash', dict(action=action, **fields))
        self.assertEqual(code, expected, body)
        return body

    def submit(self, *rows, action='purge', expected=200, protected=()):
        items = [{k: row[k] for k in ('kind', 'id', 'receipt')} for row in rows]
        return self.trash(action, expected=expected, items=items, protected=list(protected), confirmed=True)

    def row(self, key, **kw):
        return next(r for r in self.trash(**kw)['items'] if r['id'] == key)

    def project(self, action, **fields):
        return self.app.projects.handle(dict(action=action, **fields))

    def create(self, name='Sample project', **draft):
        return self.project('create', name=name, draft=draft)['project']['id']

    def remove(self, *keys):
        self.project('clear', ids=list(keys), confirmed=True)

    def job(self, *, sidecars=False, old=False):
        key = self.app.add(dict(api.PAYLOAD, image=api.fixture() if sidecars else ''))
        job = self.app.find(key)
        job.update(status='done', thumb=sidecars, hiddenRecent=True)
        path = self.app.file(job)
        path.write_bytes(api.VIDEO)
        if sidecars:
            (self.app.data / (key+'.jpg')).write_bytes(b'preview')
        if old:
            job['hiddenLibrary'] = True
            server.save(self.app.path, self.app.jobs)
        else:
            self.app.queue(dict(action='removeLibrary', ids=[key], confirmed=True))
        return key, path

    def test_library_metadata_restore_reopen_and_real_byte_counts(self):
        key, output = self.job(sidecars=True)
        old, _ = self.job(old=True)
        poster = self.app.data / (key+'.jpg')
        frame = self.app.inputs / (key+'.png')
        sizes = sum(path.stat().st_size for path in (output, poster, frame))
        listing = self.trash()
        self.assertEqual(listing['count'], 2)
        self.assertEqual(listing['bytes'], sizes+len(api.VIDEO))
        new, legacy = listing['items']
        self.assertEqual(new['id'], key)
        self.assertEqual(new['bytes'], sizes)
        self.assertEqual(new['files'], 3)
        self.assertGreater(new['removedAt'], 0)
        self.assertEqual(legacy['id'], old)
        self.assertIsNone(legacy['removedAt'])
        self.assertNotIn('_trash', self.request('/api/state')[1]['jobs'][0])
        self.reopen()
        self.assertEqual(self.row(key)['removedAt'], new['removedAt'])
        self.submit(new, expected=400)  # Review belongs to the previous studio session.
        self.assertEqual(self.submit(*self.trash()['items'], action='restore')['changed'], 2)
        self.reopen()
        self.assertEqual(self.trash()['count'], 0)
        for asset in (key, old):
            job = self.app.find(asset)
            self.assertTrue(job['hiddenRecent'])
            self.assertNotIn('hiddenLibrary', job)
            self.assertNotIn('_trash', job)
        self.assertEqual(output.read_bytes(), api.VIDEO)
        self.assertTrue(poster.exists() and frame.exists())

    def test_restore_one_then_purge_other_from_same_batch(self):
        first, second = self.create('Original'), self.create('Other')
        revision = self.project('snapshot', id=first, draft=dict(scene='A'))['project']['versions'][0]
        self.project('save', id=first, draft=dict(scene='B'))
        self.remove(first, second)
        batch, = self.archives.iterdir()
        stray = batch / 'notes.txt'
        stray.write_bytes(b'not a draft')
        self.assertEqual(self.row(first)['files'], 2)
        self.submit(self.row(first), action='restore')
        self.reopen()
        self.assertEqual(self.project('get', id=first)['draft'], dict(scene='B'))
        self.assertEqual(self.project('get', id=first, version=revision)['draft'], dict(scene='A'))
        self.assertEqual(self.trash()['count'], 1)
        self.submit(self.row(second))
        self.assertEqual(self.trash()['count'], 0)
        self.assertEqual(set(batch.iterdir()), {stray, batch/'projects.json'})
        self.assertEqual(json.loads((batch/'projects.json').read_bytes()), [])
        self.assertEqual(stray.read_bytes(), b'not a draft')

    def test_clear_or_remove_queue_cannot_discard_items_in_trash(self):
        key = self.app.add(dict(api.PAYLOAD, image=api.fixture()))
        self.app.cancel_job(key)
        self.app.queue(dict(action='removeLibrary', ids=[key], confirmed=True))
        frame = self.app.inputs/(key+'.png')
        self.assertEqual(self.app.queue(dict(action='remove', id=key, confirmed=True))['removed'], 0)
        self.assertEqual(self.app.queue(dict(action='clear', ids=[key], confirmed=True))['removed'], 0)
        self.reopen()
        self.assertTrue(frame.exists())
        self.submit(self.row(key))
        self.assertFalse(frame.exists())

    def test_new_removals_and_rehidden_items_need_new_tickets(self):
        first, file1 = self.job()
        ticket = self.row(first)
        second, file2 = self.job()
        self.submit(ticket)
        self.assertFalse(file1.exists())
        self.assertTrue(file2.exists())
        old = self.row(second)
        self.app.queue(dict(action='restoreLibrary', ids=[second]))
        self.app.queue(dict(action='removeLibrary', ids=[second], confirmed=True))
        self.submit(old, expected=400)
        self.assertTrue(file2.exists())
        self.submit(self.row(second))
        self.assertFalse(file2.exists())
        self.assertEqual(json.loads(self.app.path.read_bytes()), [])

    def test_saved_version_and_archived_project_protection(self):
        key, path = self.job()
        original = self.row(key)
        ref = dict(id='job.'+key, name='source.mp4')
        project = self.create()
        self.project('snapshot', id=project, draft=dict(editor=dict(assets=dict(visuals=[ref]))))
        self.project('save', id=project, draft={})
        self.submit(original, expected=400)
        self.assertFalse(self.row(key)['canPurge'])
        self.remove(project)
        row = self.row(key)
        self.assertFalse(row['canPurge'])
        self.assertTrue(row['canRestore'])
        self.submit(row, self.row(project), expected=400)
        self.assertTrue(path.exists())
        self.submit(self.row(project))
        self.assertTrue(path.exists())
        self.submit(self.row(key))
        self.assertFalse(path.exists())

    def test_unsafe_requests_and_changed_draft_protection(self):
        key, path = self.job()
        row = self.row(key)
        ticket = {k: row[k] for k in ('kind', 'id', 'receipt')}
        fields = dict(confirmed=True, protected=[], items=[ticket])
        for bad in (dict(items=[]), dict(confirmed=1), dict(confirmed=False), dict(items=[ticket]*2),
                    dict(protected=['../a']), dict(items=[dict(ticket, id='../path')]),
                    dict(items=[dict(ticket, path=str(path))]), dict(items=[dict(ticket, receipt='0'*64)]),
                    dict(items=[dict(ticket, kind='project')])):
            self.trash('purge', expected=400, **{**fields, **bad})
        self.trash('purge', expected=400, items=[ticket], confirmed=True)
        self.assertEqual(self.request('/api/trash', dict(action='purge', **fields), authenticated=False)[0], 403)
        self.assertFalse(self.row(key, protected=[key])['canPurge'])
        self.submit(row, expected=400, protected=[key])
        self.assertEqual(path.read_bytes(), api.VIDEO)

    def test_frame_reuse_profiles_unreadable_draft_and_active_protection(self):
        key, output = self.job(sidecars=True)
        p = self.create(video=dict(reuse=key))
        self.assertFalse(self.row(key)['canPurge'])
        self.project('save', id=p, draft={})
        for kind in ('character', 'voice'):
            self.project('profiles', kind=kind, items=[dict(asset=dict(id='job.'+key))])
            self.assertFalse(self.row(key)['canPurge'])
            self.project('profiles', kind=kind, items=[])
        self.assertTrue(self.row(key)['canPurge'])
        self.app.current = key
        self.assertFalse(self.row(key)['canPurge'])
        self.app.current = None
        (self.base/(p+'.json')).write_bytes(b'{broken')
        self.assertFalse(self.row(key)['canPurge'])
        self.assertTrue(self.trash()['warning'])
        self.assertEqual(output.read_bytes(), api.VIDEO)

    def test_external_index_change_never_overwritten_by_a_stale_library(self):
        key, output = self.job()
        ticket = self.row(key)
        disk = json.loads(self.app.path.read_bytes())
        disk[0]['settings']['prompt'] = 'Changed externally'
        server.save(self.app.path, disk)
        self.submit(ticket, expected=400)
        self.submit(ticket, expected=400, action='restore')
        self.assertFalse(self.row(key)['canPurge'])
        self.assertEqual(json.loads(self.app.path.read_bytes()), disk)
        self.assertTrue(output.exists())

    def test_in_place_changes_retaining_size_and_mtime_require_new_review(self):
        key, output = self.job()
        ticket = self.row(key)
        info = output.stat()
        replacement = b'X' * info.st_size
        output.write_bytes(replacement)
        os.utime(output, ns=(info.st_atime_ns, info.st_mtime_ns))
        self.submit(ticket, expected=400)
        self.assertEqual(output.read_bytes(), replacement)
        self.assertTrue(self.app.find(key)['hiddenLibrary'])

    def test_missing_output_restores_settings_and_retains_reviewed_sidecars(self):
        key, output = self.job(sidecars=True)
        output.unlink()
        self.reopen()
        item = self.row(key)
        self.assertEqual(item['files'], 2)
        self.assertIn('unavailable', item['detail'])
        self.submit(item, action='restore')
        self.assertEqual(self.app.find(key)['status'], 'missing')
        self.assertTrue((self.app.inputs/(key+'.png')).exists())

    def test_orphan_draft_protects_the_source_without_exposing_it_to_purge(self):
        key, path = self.job()
        orphan = self.base/('b'*24+'.json')
        orphan.write_text(json.dumps(dict(asset=dict(id='job.'+key))))
        self.assertEqual(self.trash()['count'], 1)
        self.assertFalse(self.row(key)['canPurge'])
        self.assertTrue(path.exists())

    def test_mixed_bulk_purge_approved_files_only(self):
        first, output = self.job(sidecars=True)
        second, other = self.job()
        project = self.create()
        self.remove(project)
        frame = self.app.inputs/(first+'.png')
        poster = self.app.data/(first+'.jpg')
        self.assertTrue(poster.exists() and frame.exists())
        self.assertEqual(self.submit(*self.trash()['items'])['changed'], 3)
        self.assertFalse(any(p.exists() for p in (frame, poster, output, other)))
        self.assertFalse(list(self.archives.iterdir()))
        self.assertEqual(self.trash()['count'], 0)
        self.reopen()
        self.assertEqual(self.app.jobs, [])
        self.assertEqual(self.project('list')['projects'], [])

    def test_mixed_rollback_on_library_failure(self):
        for action in ('restore', 'purge'):
            with self.subTest(action):
                key, path = self.job()
                project, sibling = self.create(), self.create()
                self.remove(project, sibling)
                with patch.object(server, 'save', side_effect=OSError('write failed')):
                    self.submit(self.row(key), self.row(project), action=action, expected=400)
                self.assertTrue(self.app.find(key)['hiddenLibrary'])
                self.assertTrue(path.exists())
                self.assertFalse((self.base/(project+'.json')).exists())
                self.assertEqual({r['id'] for r in self.trash()['items']}, {key, project, sibling})
                self.submit(*self.trash()['items'])

    def test_partial_checkpoint_cleanup_is_job_scoped(self):
        key = self.app.add(api.PAYLOAD)
        job = self.app.find(key)
        job['settings'].update(extend=True, duration=10, continuity='bridge')
        self.app.cancel_job(key)
        checkpoint = self.app.cache / 'Checkpoints' / key
        checkpoint.mkdir(parents=True)
        known = ['clip0.mp4', 'clip1.mp4', 'bridge0.png']
        other = ['clip99.mp4', 'bridge1.png', 'personal.txt', 'clip0.part']
        for name in known+other:
            (checkpoint/name).write_bytes(b'test')
        self.app.queue(dict(action='removeLibrary', ids=[key], confirmed=True))
        self.assertEqual(self.row(key)['files'], len(known))
        self.submit(self.row(key))
        self.assertEqual(sorted(p.name for p in checkpoint.iterdir()), sorted(other))

    def test_purge_waits_for_a_concurrent_project_save(self):
        key, path = self.job()
        p = self.create()
        row = self.row(key)
        ticket = {k: row[k] for k in ('kind', 'id', 'receipt')}
        ready, results = threading.Event(), []

        def purge():
            ready.set()
            results.append(self.request('/api/trash', dict(action='purge', items=[ticket],
                                                           protected=[], confirmed=True))[0])

        worker = threading.Thread(target=purge)
        with self.app.projects.lock:
            worker.start()
            self.assertTrue(ready.wait(3))
            self.project('save', id=p, draft=dict(video=dict(reuse=key)))
        worker.join(4)
        self.assertEqual(results, [400])
        self.assertTrue(path.exists())


if __name__ == '__main__':
    unittest.main()
