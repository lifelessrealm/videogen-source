"""Recover reviewed project archives and hidden Library jobs. Never accept a client file path."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import stat
import time

import media
from model_manager import _stamp as _file_stamp


_ID = re.compile('[0-9a-f]{24}')
_BATCH = re.compile('([0-9]{19})-[0-9a-f]{16}')
_REFERENCE = re.compile(r'(?:job\.|/(?:media|frame|poster)/)?([0-9a-f]{24})')
_OUTPUTS = {
    'wan': ('.mp4',), 'h3': ('.mp4',), 'edit': ('.mp4',), 'montage': ('.mp4',),
    'image': ('.png',), 'editor': ('.mp4', '.srt'), 'narrate': ('.srt', '.mp3'),
    'music': ('.mp3', '.flac', '.wav'), 'voice': ('.mp3', '.flac', '.wav'), 'mesh': ('.glb',),
    'faces': ('.mp4', '.png'), 'reference': ('.mp4', '.png'),
}
_BUSY = ('queued', 'rendering', 'stopping')
_UNREADABLE = (ValueError, OSError, TypeError, KeyError, AttributeError, RecursionError)
_CHANGED = 'Trash changed. Refresh it and review the selected items again.'


def _id(value):
    return isinstance(value, str) and bool(_ID.fullmatch(value))


def _identity(info):
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def _check(path, *, directory=False):
    """Reject redirected ancestors, linked files, sockets and devices, even inside the app."""
    for node in reversed((path, *path.parents)):
        try:
            info = node.lstat()
        except FileNotFoundError:
            return None
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError('Trash cannot follow a link.')
        if directory or node != path:
            if not stat.S_ISDIR(info.st_mode):
                raise ValueError('Check the app folders before changing Trash.')
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError('Only ordinary local files can be changed.')
    if directory:
        return _identity(info)
    # Include change time even on Windows, where st_ctime records creation time.
    stamp = _file_stamp(path, info)
    if not stamp:
        raise ValueError(_CHANGED)
    return stamp


def _unique(pairs):
    item = {}
    for key, value in pairs:
        if key in item:
            raise ValueError('Duplicate key in project metadata.')
        item[key] = value
    return item


def _json(path, expected, *, optional=False, limit=16*1024**2):
    stamp = _check(path)
    if not stamp and optional:
        return expected(), None
    if not stamp or (limit and stamp[2] > limit):
        raise ValueError('A project record is missing or too large.')
    with path.open('rb') as stream:
        # Windows can report different creation/change times through an open handle.
        if _identity(os.fstat(stream.fileno()))[:4] != stamp[:4]:
            raise ValueError(_CHANGED)
        data = json.loads(stream.read(stamp[2]+1), object_pairs_hook=_unique)
    if not isinstance(data, expected) or _check(path) != stamp:
        raise ValueError('A project record changed or is damaged.')
    return data, stamp


def _files(app, job):
    """Only known, generated outputs and per-job sidecars. Never user imports or shared assets."""
    key, name, settings = job['id'], job['file'], job['settings']
    model = settings['model']
    if not _id(key) or model not in _OUTPUTS or not isinstance(name, str):
        raise ValueError('Unrecognized Library record.')
    date = datetime.strptime(name[:19], '%Y-%m-%d_%H-%M-%S')
    prefix = date.strftime('%Y-%m-%d_%H-%M-%S') + '_' + model + '_' + key[:6]
    if not any(name == prefix + ext for ext in _OUTPUTS[model]):
        raise ValueError('Unrecognized Library output.')
    output = app.root / media.FOLDERS[Path(name).suffix] / name
    paths = []
    if job['status'] == 'done':
        paths.append(output)
    elif _check(output):
        raise ValueError('A file now occupies an unused output name.')
    if job.get('image') is True and model in ('wan', 'h3'):
        paths.append(app.inputs / (key + '.png'))
    if job.get('thumb') is True and job['status'] in ('done', 'missing'):
        paths.append(app.data / (key + '.jpg'))
    seconds = settings.get('duration')
    if (model in ('wan', 'h3') and settings.get('extend') is True
            and type(seconds) is int and 10 <= seconds <= 300):
        checkpoint = app.cache / 'Checkpoints' / key
        if _check(checkpoint, directory=True):
            parts = (seconds + 4) // 5
            for n in range(parts):
                paths.append(checkpoint / f'clip{n}.mp4')
                if n < parts-1 and settings.get('continuity', 'bridge') == 'bridge':
                    paths.append(checkpoint / f'bridge{n}.png')
    return {path: stamp for path in paths if (stamp := _check(path))}


def _stamps(app, files):
    return {path.relative_to(app.root).as_posix(): stamp for path, stamp in files.items()}


def removal_info(app, job):
    """Bind newly hidden output files to the versions that were actually removed."""
    try:
        # A staged move followed by rollback changes ctime but preserves identity and mtime.
        # Review receipts separately bind *all* fields, including the latest change time.
        files = {key: stamp[:4] for key, stamp in _stamps(app, _files(app, job)).items()}
    except _UNREADABLE:
        files = None
    return dict(time=time.time_ns()//1_000_000, nonce=secrets.token_hex(12), files=files)


def _references(data):
    stack = [data]
    while stack:
        value = stack.pop()
        if isinstance(value, dict):
            stack.extend(value.values())
        elif isinstance(value, list):
            stack.extend(value)
        elif isinstance(value, str) and (match := _REFERENCE.fullmatch(value)):
            yield match[1]


def _record(row):
    if (not isinstance(row, dict) or not _id(row.get('id')) or not isinstance(row.get('name'), str)
            or not 1 <= len(row['name'].strip()) <= 80 or type(row.get('updated')) is not int
            or not 0 <= row['updated'] < 2**53 or not isinstance(row.get('versions'), list)
            or not all(type(v) is int and 0 <= v < 2**53 for v in row['versions'])):
        raise ValueError('Invalid project record.')
    return row['id']


def _library_stamp(app):
    """Do not write an in-memory index over a conflicting or externally changed Library."""
    saved, stamp = _json(app.path, list, limit=None)
    if len(saved) != len(app.jobs):
        raise ValueError(_CHANGED)
    for original, current in zip(saved, app.jobs):
        # Startup reconciles missing files and interrupted renders. Live progress is transient.
        if ((original['status'] == 'done' and current['status'] == 'missing')
                or (original['status'] in _BUSY and current['status'] == 'failed')
                or original['status'] == current['status'] == 'rendering'):
            for field in ('status', 'message', 'progress'):
                original[field] = current[field]
        if original != current and original != json.loads(json.dumps(current)):
            raise ValueError(_CHANGED)
    return stamp


@dataclass
class _Entry:
    row: dict
    record: dict
    files: dict
    batch: Path | None = None


class _Inventory:
    def __init__(self, app, protected):
        self.app = app
        self.base = app.projects.base
        self.index = self.base / 'projects.json'
        self.archives = {}
        self.entries = {}
        self.refs = {}
        self.uncertain = False
        self.active = self.index_stamp = None
        self.busy = {j.get('project') for j in app.jobs
                     if j['status'] in _BUSY or j['id'] == app.current}
        self._projects()
        for job in app.jobs:
            for key in _references(job.get('settings')):
                self.refs.setdefault(key, 'Used by another Library item or render job.')
        for key in protected:
            self.refs[key] = 'Used by the open workspace.'
        self._library()

    def _add(self, kind, key, name, detail, removed, reason, record, files, batch=None, restore=True):
        row = dict(kind=kind, id=key, name=name, detail=detail, removedAt=removed,
                   bytes=sum(s[2] for s in files.values()), files=len(files),
                   canRestore=restore, canPurge=not reason, reason=reason)
        self.entries[kind, key] = _Entry(row, record, files, batch)

    def _draft(self, folder, row):
        key = _record(row)
        names = [key + '.json', *(f'{key}-{v}.json' for v in dict.fromkeys(row['versions']))]
        files = {}
        for name in names:
            path = folder / name
            draft, files[path] = _json(path, dict)
            self.refs.update(dict.fromkeys(_references(draft),
                'Used by a saved project or version.' if folder == self.base else 'Used by a project in Trash.'))
        return files

    def _projects(self):
        try:
            records, stamp = _json(self.index, list, optional=True)
            active = [_record(r) for r in records]
            if len(set(active)) != len(active):
                raise ValueError('Duplicate project ID.')
            self.active, self.index_stamp = records, stamp
            indexed = set()
            for row in records:
                indexed.update(self._draft(self.base, row))
            # An interrupted save can leave a valid draft without an index entry.
            for path in self.base.iterdir():
                if path not in indexed and re.fullmatch(r'[0-9a-f]{24}(?:-[0-9]+)?\.json', path.name):
                    draft, _ = _json(path, dict)
                    self.refs.update(dict.fromkeys(_references(draft), 'Used by a saved draft.'))
            for profile in ('voice.json', 'character.json'):
                items, _ = _json(self.base / profile, list, optional=True)
                self.refs.update(dict.fromkeys(_references(items), 'Used by a voice or character profile.'))
        except _UNREADABLE:
            self.uncertain = True

        root = self.base / 'Trash'
        try:
            batches = list(root.iterdir()) if _check(root, directory=True) else []
        except _UNREADABLE:
            self.uncertain = True
            return
        counts = Counter()
        for batch in batches:
            if not _BATCH.fullmatch(batch.name):
                continue
            try:
                rows, stamp = _json(batch / 'projects.json', list)
                ids = [_record(row) for row in rows]
                counts.update(ids)
                self.archives[batch] = rows, stamp
            except _UNREADABLE:
                self.uncertain = True
        active = {r['id'] for r in self.active or []}
        for batch, (rows, _) in self.archives.items():
            for row in rows:
                key = row['id']
                if counts[key] != 1:
                    self.uncertain = True
                    continue
                files = {}
                reason = ''
                restore = True
                try:
                    files = self._draft(batch, row)
                    if self.active is None or key in active or any(_check(self.base / p.name) for p in files):
                        reason = 'A current project or draft conflicts with this archive.'
                        restore = False
                except _UNREADABLE:
                    self.uncertain = True
                    reason = 'An archived draft or version is missing, linked or unreadable.'
                    restore = False
                if key in self.busy:
                    reason = 'Wait for the active project render to finish.'
                count = len(row['versions'])
                self._add('project', key, row['name'], f'{count} saved version' + ('' if count == 1 else 's'),
                          int(batch.name[:19])//1_000_000, reason, row, files, batch, restore)

    def _library(self):
        app = self.app
        ids = Counter(j['id'] for j in app.jobs if _id(j.get('id')))
        names = Counter(j['file'].casefold() for j in app.jobs if isinstance(j.get('file'), str))
        if not any(j.get('hiddenLibrary') is True for j in app.jobs):
            return
        try:
            if len(ids) != len(app.jobs):
                raise ValueError(_CHANGED)
            self.library_stamp = _library_stamp(app)
        except _UNREADABLE:
            self.library_stamp = None
            self.uncertain = True
        for job in app.jobs:
            if job.get('hiddenLibrary') is not True:
                continue
            key = job.get('id')
            if not _id(key) or ids[key] != 1:
                self.uncertain = True
                continue
            files, reason, restore = {}, '', True
            info = job.get('_trash')
            removed = info.get('time') if isinstance(info, dict) else None
            if type(removed) is not int or not 0 < removed < 2**53:
                removed = None
            try:
                if not self.library_stamp or names[job['file'].casefold()] != 1:
                    raise ValueError('Invalid Library index.')
                files = _files(app, job)
                if info is not None:
                    stamps = info['files']
                    if not isinstance(stamps, dict) or any(stamps.get(k) != v[:4] for k,v in _stamps(app, files).items()):
                        reason = 'Files changed after removal. Restore this item to check it.'
                if not reason and self.uncertain:
                    reason = 'Check unreadable project records before deleting media.'
                if not reason:
                    reason = self.refs.get(key, '')
            except _UNREADABLE:
                reason = 'The saved files could not be verified safely.'
                restore = False
            if job.get('status') not in ('done', 'missing', 'cancelled', 'failed') or key == app.current:
                reason = 'Wait for this render to finish.'
                restore = False
            detail = job.get('file') if restore else 'Library item'
            if restore and job['status'] in ('done', 'missing') and app.file(job) not in files:
                detail += ' · Output unavailable'
            prompt = job['settings'].get('prompt') if isinstance(job.get('settings'), dict) else None
            self._add('library', key, str(prompt or detail)[:200],
                      detail, removed, reason, job, files, restore=restore)

    def list(self):
        rows = []
        for entry in self.entries.values():
            batch = entry.batch
            scope = [entry.row, entry.record, _stamps(self.app, entry.files),
                     [batch.name, self.archives[batch][1]] if batch else None]
            data = json.dumps(scope, sort_keys=True, separators=(',', ':')).encode()
            token = hmac.digest(self.app.trash_key, data, 'sha256').hex()
            rows.append(dict(entry.row, receipt=token))
        rows.sort(key=lambda row: row['removedAt'] or 0, reverse=True)
        warning = ('Some local records are unreadable or ambiguous. Media deletion may be limited.'
                   if self.uncertain else '')
        return dict(items=rows, count=len(rows), bytes=sum(r['bytes'] for r in rows), warning=warning)


class _Change:
    """Stage exact paths on their own volume, then replace the affected indexes under both locks."""

    def __init__(self, inventory):
        self.inventory = inventory
        self.app = inventory.app
        self.moves = []
        self.rewrites = []
        self.cleanup = []

    @staticmethod
    def _move_new(src, dest):
        if os.name == 'nt':
            src.rename(dest)  # Never overwrite a later file.
        else:
            os.link(src, dest, follow_symlinks=False)
            try:
                src.unlink()
            except OSError:
                dest.unlink()
                raise

    def _move(self, src, stamp, dest=None):
        purge = dest is None
        if purge:
            dest = src.with_name('.vg-trash-' + secrets.token_hex(16))
        if _check(src) != stamp or _check(dest) is not None:
            raise ValueError(_CHANGED)
        self._move_new(src, dest)
        self.moves.append((src, dest, stamp[:4], purge))
        moved = _check(dest)
        if not moved or moved[:4] != stamp[:4]:
            raise ValueError(_CHANGED)
        self.moves[-1] = (src, dest, moved, purge)

    def _rewrite(self, path, stamp, old, new):
        if _check(path) != stamp:
            raise ValueError(_CHANGED)
        self.app.projects._write(path, new)
        self.rewrites.append((path, old, _check(path)))

    def _undo(self):
        incomplete = False
        for path, old, stamp in reversed(self.rewrites):
            try:
                if _check(path) != stamp:
                    raise ValueError(_CHANGED)
                self.app.projects._write(path, old)
            except _UNREADABLE:
                incomplete = True
        for src, dest, stamp, _ in reversed(self.moves):
            try:
                current = _check(dest)
                if _check(src) or not current or current[:len(stamp)] != stamp:
                    raise ValueError(_CHANGED)
                self._move_new(dest, src)
            except _UNREADABLE:
                incomplete = True
        if incomplete:
            raise ValueError('Trash rollback was incomplete. Check permissions and preserve any .vg-trash- files.')

    def apply(self, selected, purge, save):
        inventory, app = self.inventory, self.app
        batches, jobs, active = {}, set(), []
        try:
            for entry in selected:
                key = entry.row['id']
                if entry.batch:
                    batches.setdefault(entry.batch, set()).add(key)
                    if not purge:
                        active.append(entry.record)
                else:
                    jobs.add(key)
                if purge or entry.batch:
                    for path, stamp in entry.files.items():
                        self._move(path, stamp, None if purge else inventory.base / path.name)
            for batch, ids in batches.items():
                old, stamp = inventory.archives[batch]
                manifest = batch / 'projects.json'
                remaining = [row for row in old if row['id'] not in ids]
                staged = {dest for _, dest, _, _ in self.moves if dest.parent == batch}
                if remaining or any(path != manifest and path not in staged for path in batch.iterdir()):
                    self._rewrite(manifest, stamp, old, remaining)
                else:
                    self._move(manifest, stamp)
                    self.cleanup.append(batch)
            if active:
                self._rewrite(inventory.index, inventory.index_stamp, inventory.active, active + inventory.active)
            if jobs:
                updated = []
                for row in app.jobs:
                    if row['id'] not in jobs:
                        updated.append(row)
                    elif not purge:
                        restored = dict(row)
                        restored.pop('hiddenLibrary')
                        restored.pop('_trash', None)
                        if restored['status'] == 'done' and not _check(app.file(row)):
                            restored.update(status='missing', message='This file has moved. You can still reuse these settings.')
                        updated.append(restored)
                if _check(app.path) != inventory.library_stamp:
                    raise ValueError(_CHANGED)
                save(app.path, updated)
                app.jobs[:] = updated
        except Exception:
            self._undo()
            raise

        # The index changes have succeeded. Never erase a replacement or an unreviewed sibling.
        leftovers = False
        for _, path, stamp, erase in self.moves:
            if erase:
                try:
                    if _check(path) != stamp:
                        raise ValueError(_CHANGED)
                    path.unlink()
                except (ValueError, OSError):
                    leftovers = True
        for batch in self.cleanup:
            try:
                if _check(batch, directory=True):
                    batch.rmdir()  # Empty directories only. Never recursively remove content.
            except (ValueError, OSError):
                pass
        result = dict(ok=True, changed=len(selected))
        if leftovers:
            result['warning'] = 'Some staged files could not be removed. Check free space and file permissions.'
        return result


def handle(app, payload, save):
    action = payload.get('action')
    protected = payload.get('protected', [])
    if (action not in ('list', 'restore', 'purge') or not isinstance(protected, list)
            or not all(_id(k) for k in protected)):
        raise ValueError('Refresh Trash and check the open workspace.')
    if action == 'list':
        if payload.keys() - {'action', 'protected'}:
            raise ValueError('Invalid Trash request.')
    else:
        items = payload.get('items')
        if (payload.keys() - {'action', 'items', 'protected', 'confirmed'}
                or not isinstance(items, list) or not items or
                (action == 'purge' and (payload.get('confirmed') is not True or 'protected' not in payload))):
            raise ValueError('Review the selected Trash items and confirm permanent deletion.')
        for item in items:
            if (not isinstance(item, dict) or item.keys() != {'kind', 'id', 'receipt'}
                    or item['kind'] not in ('library', 'project') or not _id(item['id'])
                    or not isinstance(item['receipt'], str) or not re.fullmatch('[0-9a-f]{64}', item['receipt'])):
                raise ValueError(_CHANGED)

    with app.lock, app.projects.lock:
        try:
            inventory = _Inventory(app, protected)
            listing = inventory.list()
            if action == 'list':
                return listing
            rows = {(r['kind'], r['id']): r for r in listing['items']}
            selected = {}
            permission = 'canPurge' if action == 'purge' else 'canRestore'
            for item in items:
                key = item['kind'], item['id']
                row = rows.get(key)
                if (key in selected or not row or not row[permission]
                        or not hmac.compare_digest(item['receipt'], row['receipt'])):
                    raise ValueError(_CHANGED)
                selected[key] = inventory.entries[key]
            return _Change(inventory).apply(list(selected.values()), action == 'purge', save)
        except (OSError, TypeError, AttributeError, KeyError, RecursionError):
            raise ValueError('Trash could not be updated. Check local files and permissions, then refresh.') from None
