"""Project removal through the real API with temporary JSON and mock media only."""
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


class ProjectRemoval(unittest.TestCase):
    request = api.StudioTests.request

    def setUp(self):
        api.StudioTests.setUp(self)
        self.base = self.app.projects.base
        self.trash = self.base/'Trash'

    def post(self, action, status=200, **fields):
        code, response, _ = self.request('/api/projects', dict(action=action, **fields))
        self.assertEqual(code, status, response)
        if code != 200:
            self.assertIn('error', response)
        return response

    def create(self, name, **draft):
        return self.post('create', name=name, draft=draft)['project']['id']

    def ids(self):
        return [p['id'] for p in self.post('list')['projects']]

    def test_delete_preserves_versions_in_trash_and_leaves_library_assets_and_profiles(self):
        asset = self.app.inputs/'Assets'/('1'*32+'.png')
        asset.parent.mkdir(exist_ok=True)
        asset.write_bytes(b'still')
        key = self.create('Rivière')
        other = self.create('Other', art=asset.name)
        self.post('profiles', kind='character', items=[dict(name='Alice')])
        self.post('profiles', kind='voice', items=[dict(name='Bob')])
        draft = dict(editor=dict(visuals=[dict(id=asset.name)]))
        version = self.post('snapshot', id=key, draft=draft)['project']['versions'][0]
        record = self.post('save', id=key, draft=dict(art=asset.name))['project']
        job = self.app.add(dict(api.PAYLOAD, project=key))
        output = self.app.file(self.app.find(job))
        output.write_bytes(b'clip')
        stray = self.base/(key+'-1234.json')
        stray.write_bytes(b'unindexed')
        response = self.post('delete', ids=[key], confirmed=True)
        self.assertTrue(response['ok'])
        self.assertEqual(response['removed'], 1)
        self.assertEqual(response['ids'], [key])
        self.assertEqual([p['id'] for p in response['projects']], [other])
        batch, = self.trash.iterdir()
        self.assertEqual(json.loads((batch/'projects.json').read_bytes()), [record])
        self.assertEqual(json.loads((batch/f'{key}.json').read_bytes()), dict(art=asset.name))
        self.assertEqual(json.loads((batch/f'{key}-{version}.json').read_bytes()), draft)
        self.assertFalse((self.base/f'{key}.json').exists())
        self.assertFalse((self.base/f'{key}-{version}.json').exists())
        self.assertEqual(stray.read_bytes(), b'unindexed')
        self.assertEqual(asset.read_bytes(), b'still')
        self.assertEqual(output.read_bytes(), b'clip')
        self.assertEqual(self.app.find(job)['project'], key)
        self.assertEqual(self.post('profiles', kind='character')['items'], [dict(name='Alice')])
        self.assertEqual(self.post('profiles', kind='voice')['items'], [dict(name='Bob')])
        self.assertEqual(self.post('get', id=other)['draft'], dict(art=asset.name))
        self.app.projects = server.workspace.Workspace(self.app.data)
        self.assertEqual(self.ids(), [other])
        self.post('get', status=400, id=key)
        for action in ('save', 'snapshot'):
            self.post(action, status=400, id=key, name='Old draft', draft={})
        self.assertFalse((self.base/f'{key}.json').exists())

    def test_clear_affects_only_reviewed_projects_and_stale_requests_are_harmless(self):
        first, second = self.create('A'), self.create('B')
        reviewed = self.ids()
        self.post('delete', ids=[first], confirmed=True)
        recent = self.create('Created after opening the confirmation')
        response = self.post('clear', ids=reviewed, confirmed=True)
        self.assertEqual(response['ids'], [second])
        self.assertEqual(self.ids(), [recent])
        self.assertEqual(self.post('clear', ids=reviewed, confirmed=True)['removed'], 0)
        self.assertEqual(len(list(self.trash.iterdir())), 2)
        self.assertEqual(self.post('clear', ids=[recent], confirmed=True)['projects'], [])
        self.assertEqual(self.ids(), [])

    def test_reject_bad_review_and_unauthenticated_requests(self):
        first, second = self.create('A'), self.create('B')
        before = (self.base/'projects.json').read_bytes()
        payload = dict(action='delete', ids=[first], confirmed=True)
        self.assertEqual(self.request('/api/projects', payload, authenticated=False)[0], 403)
        self.post('delete', status=400, ids=[first, second], confirmed=True)
        for invalid in (dict(ids=[first]), dict(ids=[first], confirmed=False),
                        dict(ids=[first], confirmed=1), dict(confirmed=True, id=first),
                        dict(ids=[first], confirmed=True, folder='../other')):
            self.post('clear', status=400, **invalid)
        for ids in ([], None, first, [first, first], [first, '../library'], [1], [{}], ['x'*24]):
            self.post('clear', status=400, ids=ids, confirmed=True)
        self.assertFalse(self.trash.exists())
        self.assertEqual((self.base/'projects.json').read_bytes(), before)
        self.assertEqual(self.ids(), [second, first])

    def test_index_failure_rolls_back_every_moved_draft_and_snapshot(self):
        first, second = self.create('A'), self.create('B')
        self.post('snapshot', id=first, draft={'scene': 2})
        before = {p: p.read_bytes() for p in self.base.glob('*.json')}
        write = self.app.projects._write

        def fail(path, data):
            if path == self.base/'projects.json':
                raise OSError('disk full')
            write(path, data)

        with patch.object(self.app.projects, '_write', fail):
            self.post('clear', status=400, ids=[first, second], confirmed=True)
        self.assertEqual(before, {p: p.read_bytes() for p in self.base.glob('*.json')})
        self.assertEqual(list(self.trash.iterdir()), [])

    def test_no_links_or_untrusted_snapshot_paths(self):
        key = self.create('A')
        extra = self.root/'original.json'
        os.link(self.base/f'{key}.json', extra)
        self.post('delete', status=400, ids=[key], confirmed=True)
        self.assertEqual(extra.read_bytes(), b'{}')
        self.assertEqual(self.ids(), [key])
        index = self.base/'projects.json'
        record, = json.loads(index.read_bytes())
        record['versions'] = ['../outside']
        index.write_text(json.dumps([record]))
        self.post('delete', status=400, ids=[key], confirmed=True)
        self.assertTrue((self.base/f'{key}.json').exists())

    def test_reject_redirected_trash_directory(self):
        key = self.create('A')
        outside = self.root/'elsewhere'
        outside.mkdir()
        try:
            self.trash.symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest('System requires permission to create symbolic links')
        self.post('delete', status=400, ids=[key], confirmed=True)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertEqual(self.ids(), [key])

    def test_concurrent_autosave_cannot_restore_removed_project(self):
        key = self.create('Concurrent')
        entered, release = threading.Event(), threading.Event()
        write = self.app.projects._write
        errors = []

        def pause(path, data):
            if path == self.base/'projects.json' and not data:
                entered.set()
                release.wait(5)
            write(path, data)

        def request(payload):
            try:
                self.app.projects.handle(payload)
            except ValueError as exc:
                errors.append(str(exc))

        removing = threading.Thread(target=request, args=(dict(action='delete', ids=[key], confirmed=True),))
        saving = threading.Thread(target=request, args=(dict(action='save', id=key, draft={'late': True}),))
        with patch.object(self.app.projects, '_write', pause):
            removing.start()
            try:
                self.assertTrue(entered.wait(3))
                saving.start()
            finally:
                release.set()
            removing.join(5)
            saving.join(5)
        self.assertEqual(errors, ['Project not found.'])
        self.assertEqual(self.ids(), [])
        self.assertFalse((self.base/f'{key}.json').exists())


if __name__ == '__main__':
    unittest.main()
