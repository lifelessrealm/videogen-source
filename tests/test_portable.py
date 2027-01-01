"""Portable draft roundtrip and failed-transfer cleanup. Only temporary fixtures."""
from copy import deepcopy
import hashlib
import io
import json
from pathlib import Path
import stat
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import warnings
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import portable
import workspace


def item(key, name):
    return dict(id=key, name=name)


def pack(info, media, *, extra=None, compression=zipfile.ZIP_STORED, manifest=None):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=compression) as z:
        z.writestr('manifest.json', json.dumps(info).encode() if manifest is None else manifest)
        for key, blob in media.items():
            z.writestr('media/' + key, blob)
        if extra:
            with warnings.catch_warnings():
                warnings.simplefilter('ignore', UserWarning)
                z.writestr(*extra)
    return buffer.getvalue()


class PortableTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name) / 'Studio 作品'
        (root/'Data').mkdir(parents=True)
        self.app = app = SimpleNamespace(root=root, inputs=root/'Inputs', cache=root/'Cache',
                                        lock=threading.RLock(), portable_lock=threading.Lock(),
                                        updater=SimpleNamespace(restarting=False),
                                        projects=workspace.Workspace(root/'Data'))
        self.assets = app.inputs / 'Assets'
        self.assets.mkdir(parents=True)
        app.cache.mkdir()
        self.exports = root/'Exports'
        self.key = '1'*24
        self.picture = 'b'*32+'.png'
        self.song = 'c'*32+'.flac'
        clip = item('job.'+self.key, 'film.mp4')
        song = item(self.song, 'track.flac')
        character = item(self.picture, 'portrait.png')
        self.source = root / 'film.mp4'
        self.source.write_bytes(b'fixture clip')
        (self.assets / self.picture).write_bytes(b'fixture portrait')
        (self.assets / self.song).write_bytes(b'fixture audio')
        (app.inputs / (self.key+'.png')).write_bytes(b'fixture start frame')
        app.find = lambda key: {'status':'done' if key == self.key else 'missing'}
        app.file = lambda job: self.source
        self.draft = dict(
            version=1, tool='editor', video=dict(prompt='Latest version', reuse=self.key),
            panels=dict(music=dict(model='music', assets=dict(source=[song]), authorized=True)),
            narrate=dict(operation='convert', useProfile=True, assets=dict(reference=[song])),
            image=dict(operation='generate', assets={}),
            board=dict(script='fixture', shots=[dict(camera='Wide',text='Story')]),
            editor=dict(assets=dict(visuals=[dict(clip, seconds=3)], sound=[dict(song,seconds=3)]),
                        captions=[dict(at=0,text='Hello')], logo=character),
            director=dict(music=dict(assets=dict(reference=[song]), authorized=True, token='PRIVATE'),
                          cast=dict(asset=character, password='PRIVATE'), song=song, output=clip,
                          pendingSong=self.key, pendingExport=self.key,
                          scenes=[dict(at=0,seconds=3,takes=[clip,character],locked=True,
                                       pick=0,pending=self.key,apiKey='PRIVATE')]))
        self.project = app.projects.handle(dict(action='create',name='Sky / 作品',draft=self.draft))['project']
        self.payload = {'id':self.project['id']}

    def export(self, **opts):
        result = portable.export(self.app, dict(self.payload, **opts))
        path = self.exports / result['file']
        self.assertEqual(path.parent, self.exports)
        self.assertEqual(path.suffix, '.vgproject')
        self.assertEqual(result['bytes'], path.stat().st_size)
        with zipfile.ZipFile(path) as z:
            info = json.loads(z.read('manifest.json'))
            self.assertEqual(result['assets'], len(info['files']))
            return info, {k:z.read('media/'+k) for k in info['files']}, path.read_bytes()

    def receive(self, data):
        return portable.receive(self.app, io.BytesIO(data), len(data))

    def tree(self):
        return {f.relative_to(self.app.root):f.read_bytes() for f in self.app.root.rglob('*') if f.is_file()}

    def reject(self, data):
        old = self.tree()
        with self.assertRaises(ValueError):
            self.receive(data)
        self.assertFalse(self.app.portable_lock.locked())
        self.assertEqual(old, self.tree())

    def test_nested_roundtrip_and_fresh_ids(self):
        info, media, raw = self.export()
        self.assertEqual(len(media), 4)
        self.assertCountEqual(media.values(), [b'fixture clip', b'fixture portrait', b'fixture audio', b'fixture start frame'])
        for key, blob in media.items():
            self.assertRegex(key, portable.ASSET)
            self.assertEqual(info['files'][key], dict(size=len(blob),sha256=hashlib.sha256(blob).hexdigest()))
        text = json.dumps(info)
        for blocked in ('PRIVATE', 'job.', self.key, self.picture, self.song, str(self.app.root)):
            self.assertNotIn(blocked, text)
        self.assertFalse(info['draft']['narrate']['useProfile'])
        self.assertFalse(info['draft']['panels']['music']['authorized'])
        created = set(media) | {self.picture, self.song}
        project_ids = {self.project['id']}
        for _ in range(2):
            record = self.receive(raw)['project']
            self.assertNotIn(record['id'], project_ids)
            project_ids.add(record['id'])
            self.assertIn('作品', record['name'])
            self.assertEqual(record['versions'], [])
            snapshot = self.app.projects.handle(dict(action='get', id=record['id']))['draft']
            editor, director = snapshot['editor'], snapshot['director']
            scene = director['scenes'][0]
            self.assertTrue(scene['locked'])
            self.assertFalse(scene['pending'] or director['pendingSong'] or director['pendingExport'])
            self.assertFalse(director['music']['authorized'])
            self.assertEqual(snapshot['panels']['music']['assets']['source'][0], director['song'])
            self.assertEqual(editor['assets']['visuals'][0]['id'], scene['takes'][0]['id'])
            self.assertEqual(editor['assets']['sound'][0]['id'], director['song']['id'])
            self.assertEqual(editor['logo'], director['cast']['asset'])
            self.assertEqual(scene['takes'], [director['output'], director['cast']['asset']])
            self.assertIsNone(snapshot['video']['reuse'])
            for entry, expected in ((scene['takes'][0], b'fixture clip'), (scene['takes'][1], b'fixture portrait'),
                                    (director['song'], b'fixture audio'), (snapshot['video']['asset'], b'fixture start frame')):
                key = entry['id']
                self.assertNotIn(key, created)
                self.assertRegex(key, portable.ASSET)
                self.assertEqual((self.assets/key).read_bytes(), expected)
                created.add(key)
        self.assertEqual(self.app.projects.handle(dict(action='get', **self.payload))['draft'], self.draft)
        self.assertEqual(len(self.app.projects.handle(dict(action='list'))['projects']), 3)

    def test_snapshot_selection_and_no_auto_start(self):
        older = deepcopy(self.draft)
        older['video']['prompt'] = 'Archived'
        saved = self.app.projects.handle(dict(action='snapshot',draft=older,**self.payload))['project']
        self.app.projects.handle(dict(action='save',draft=self.draft,**self.payload))
        version = saved['versions'][0]
        info, media, _ = self.export(version=version)
        self.assertEqual(info['draft']['video']['prompt'], 'Archived')
        self.assertEqual(self.export()[0]['draft']['video']['prompt'], 'Latest version')
        with self.assertRaises(ValueError):
            self.export(version=version+1)
        director = info['draft']['director']
        director.update(pendingSong=self.key, pendingExport=self.key, confirmed=True, autoStart=True, credentials='PRIVATE')
        director['scenes'][0].update(pending=self.key, authorization='PRIVATE', consent=True)
        result = self.receive(pack(info,media))['project']
        snapshot = self.app.projects.handle(dict(action='get',id=result['id']))['draft']
        self.assertNotIn('PRIVATE', json.dumps(snapshot))
        director = snapshot['director']
        self.assertFalse(director['pendingSong'] or director['pendingExport'] or director['confirmed'] or director['autoStart'])
        self.assertFalse(director['scenes'][0]['pending'] or director['scenes'][0]['consent'])

    def test_reject_unexpected_paths_entries_and_archive_types(self):
        info, media, raw = self.export()
        for path in ('../outside.png', '/absolute.png', 'C:\\outside.png', 'media/extra.png', 'manifest.json'):
            with self.subTest(path=path):
                self.reject(pack(info, media, extra=(path,b'bad')))
        key = next(iter(media))
        for name in ('../bad.png', 'nested/bad.png', 'Z:\\sample.wav', '1'*32+'.exe', 'job.'+self.key):
            renamed, files = deepcopy(info), dict(media)
            renamed['files'][name] = renamed['files'].pop(key)
            files[name] = files.pop(key)
            self.reject(pack(renamed, files))
        self.reject(pack(info, media, compression=zipfile.ZIP_DEFLATED))
        symlink = zipfile.ZipInfo('media/'+key)
        symlink.external_attr=(stat.S_IFLNK | 0o777)<<16
        self.reject(pack(info, {k:b for k,b in media.items() if k!=key}, extra=(symlink,media[key])))
        self.reject(b'not an archive')
        self.reject(raw[:-12])
        self.reject(pack(info, media, manifest=b'{"draft":{},"draft":{}}'))
        self.reject(pack(info, media, manifest=b'\xff'))
        self.reject(pack(info, media, manifest=b'[]'))

    def test_manifest_integrity_and_bad_references(self):
        info, media, _ = self.export()
        for key in ('url','path','file','__proto__','constructor','innerHTML','src'):
            doc=deepcopy(info)
            doc['draft']['director']['scenes'][0][key]='blocked'
            self.reject(pack(doc, media))
        for changes in ({'tool':'unknown'}, {'version':2}, {'video':{'reuse':self.key}}, {'editor':[]},
                        {'panels':{'music':{'assets':{'source':['track.wav']}}}}, {'cloud':{}},
                        {'director':{'song':{'id': 'job.'+self.key}}}, {'director':{'seconds':float('nan')}}):
            doc=deepcopy(info)
            doc['draft'].update(changes)
            self.reject(pack(doc,media))
        key = list(media)[-1]
        damaged = dict(media)
        damaged[key] = b'X'*len(media[key])
        self.reject(pack(info, damaged))
        damaged.pop(key)
        self.reject(pack(info, damaged))
        self.reject(pack(dict(info, format='unknown'),media))
        self.reject(pack(dict(info, name=''),media))
        doc = deepcopy(info)
        doc['files'][key]['size'] += 1
        self.reject(pack(doc, media))
        doc = deepcopy(info)
        extra = '7'*32+'.wav'
        doc['files'][extra] = info['files'][key]
        self.reject(pack(doc, dict(media, **{extra:media[key]})))

    def test_space_and_resource_bounds(self):
        _, _, raw = self.export()
        for key, value in (('MAX_FILES',2), ('MAX_TOTAL',len(raw)-1), ('MAX_JSON',100)):
            with self.subTest(key=key), patch.object(portable,key,value):
                self.reject(raw)
                with self.assertRaises(ValueError):
                    self.export()
        with patch.object(portable, '_limit', return_value=1):
            self.reject(raw)
            with self.assertRaises(ValueError):
                self.export()
        with patch.object(portable.shutil,'disk_usage',return_value=SimpleNamespace(free=1)):
            self.reject(raw)
            with self.assertRaises(ValueError):
                self.export()
        self.assertFalse(self.app.portable_lock.locked())

    def test_interrupted_transfer_and_concurrency(self):
        _,_,raw = self.export()
        old = self.tree()
        with self.assertRaises(ValueError):
            portable.receive(self.app,io.BytesIO(raw[:100]),len(raw))
        with patch.object(portable,'_copy',side_effect=OSError('fixture write failure')):
            with self.assertRaises(OSError):
                self.export()
        with patch.object(self.app.projects,'handle',side_effect=OSError('fixture interrupted')):
            with self.assertRaises(OSError):
                self.receive(raw)
        self.assertFalse(self.app.portable_lock.locked())
        self.assertEqual(old, self.tree())
        self.app.updater.restarting = True
        self.reject(raw)
        self.app.updater.restarting = False
        with self.app.portable_lock:
            with self.assertRaises(ValueError):
                self.receive(raw)
            with self.assertRaises(ValueError):
                self.export()
        self.assertEqual(old,self.tree())

    def test_rollback_if_index_write_fails(self):
        _,_,raw = self.export()
        original = self.app.projects._write
        old = self.tree()
        def fail_index(path, value):
            if path.name=='projects.json':
                raise OSError('fixture index write failure')
            return original(path,value)
        with patch.object(self.app.projects,'_write',side_effect=fail_index):
            with self.assertRaises(OSError):
                self.receive(raw)
        self.assertFalse(self.app.portable_lock.locked())
        self.assertEqual(set(old),set(self.tree()))
        self.assertEqual(old,self.tree())

    def test_collisions_and_file_changes_are_safe(self):
        _,_,raw = self.export()
        old = self.tree()
        random_id = portable.secrets.token_hex
        # Simulate a collision only at project creation, after media was copied.
        def project_collision(size):
            return self.project['id'] if size==12 else random_id(size)
        with patch.object(workspace.secrets, 'token_hex', side_effect=project_collision):
            self.reject(raw)
        copied = portable._copy
        def changing_source(source,dest,length):
            checksum = copied(source,dest,length)
            if Path(source.name)==self.source:
                self.source.write_bytes(b'changed while exporting')
            return checksum
        with patch.object(portable,'_copy',side_effect=changing_source):
            with self.assertRaises(ValueError):
                self.export()
        self.assertEqual(set(self.tree()),set(old))
        self.assertEqual(self.source.read_bytes(),b'changed while exporting')
        self.assertFalse(self.app.portable_lock.locked())


if __name__ == '__main__':
    unittest.main()
