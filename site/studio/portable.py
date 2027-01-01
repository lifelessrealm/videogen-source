"""Portable project snapshots. Never unpack archive paths or save external file references."""
import contextlib
import hashlib
import json
import math
import re
import secrets
import shutil
import stat
import tempfile
import zipfile
from pathlib import Path

import media
import pipeline
import trash

TYPES = pipeline.IMG | pipeline.VID | pipeline.AUD
PANELS = {'edit', 'music', 'montage', 'voice', 'faces', 'reference', 'mesh'}
TOOLS = PANELS | {'editor', 'narrate', 'video', 'image'}
MAX_TOTAL = 16 * 1024 ** 3
MAX_JSON = 8 * 1024 ** 2
MAX_FILES = 512
CHUNK = 1024 ** 2
BAD = 'This portable project is invalid or damaged. Please export it again.'
ASSET = re.compile(r'[0-9a-f]{32}\.[a-z0-9]{2,4}')


@contextlib.contextmanager
def _transfer(app):
    with app.lock:
        if app.updater.restarting or not app.portable_lock.acquire(blocking=False):
            raise ValueError('Finish the current transfer or update first.')
    try:
        yield
    except (zipfile.BadZipFile, zipfile.LargeZipFile, EOFError, UnicodeError, RecursionError,
            KeyError, TypeError, OverflowError, NotImplementedError, json.JSONDecodeError) as exc:
        raise ValueError(BAD) from exc
    finally:
        app.portable_lock.release()


def _require(test):
    if not test:
        raise ValueError(BAD)


def _space(app, size):
    if size > MAX_TOTAL or shutil.disk_usage(app.root).free < size + 2 * 1024**3:
        raise ValueError('Projects must fit within 16 GB and leave 2 GB free on this drive.')


def _draft(draft, replace):
    _require(isinstance(draft, dict) and draft.get('version') == 1 and draft.get('tool') in TOOLS)
    _require(draft.keys() <= {'version','tool','video','panels','editor','image','narrate','board','director'})
    _require(isinstance(draft['video'],dict) and not draft['video'].get('reuse'))
    _require(isinstance(draft['panels'],dict) and draft['panels'].keys() <= PANELS)
    for panel in draft['panels'].values():
        _require(isinstance(panel, dict) and isinstance(panel['assets'], dict))
        for batch in panel['assets'].values():
            _require(isinstance(batch, list) and all(isinstance(a, dict) and 'id' in a for a in batch))
    for section in ('editor','image','narrate','board','director'):
        _require(draft.get(section) is None or isinstance(draft[section],dict))

    def clean(obj, depth=0):
        _require(depth < 32)
        if isinstance(obj, dict):
            for key in list(obj):
                k = key.lower()
                _require(k not in {'__proto__','prototype','constructor','file','path','url','src','href','innerhtml','outerhtml'})
                if k in {'apikey','api_key','token','password','secret','authorization','credentials','connections','providerkey'}:
                    obj.pop(key)
                elif k in {'authorized','confirmed','consent','permission','approved','autostart','useprofile'}:
                    obj[key] = False
                elif k in {'pending','pendingsong','pendingexport'}:
                    obj[key] = ''
                elif key == 'id':
                    _require(isinstance(obj[key],str))
                    obj[key] = replace(obj[key])
                else:
                    clean(obj[key], depth+1)
        elif isinstance(obj, list):
            _require(len(obj) <= 20000)
            for entry in obj:
                clean(entry, depth+1)
        elif isinstance(obj, float):
            _require(math.isfinite(obj))
        elif isinstance(obj, str):
            _require('\x00' not in obj and len(obj) <= MAX_JSON)
            obj.encode('utf8')
    clean(draft)
    return draft


def _limit(ext):
    _require(ext in TYPES)
    return 64 * 1024**2 if ext in pipeline.IMG else 2 * 1024**3


def _copy(src, dest, size):
    sha = hashlib.sha256()
    while size:
        data = src.read(min(CHUNK, size))
        if not data:
            raise ValueError(BAD)
        sha.update(data)
        dest.write(data)
        size -= len(data)
    return sha.hexdigest()


def export(app, payload):
    with _transfer(app):
        record = app.projects.handle(dict(action='get',id=payload['id'],version=payload.get('version')))
        draft = record['draft']
        name = record['project']['name']
        folder = app.root / 'Exports'
        trash._check(folder, directory=True)
        folder.mkdir(exist_ok=True)
        files, aliases, sources = {}, {}, {}
        reuse = draft['video'].get('reuse')
        if reuse:
            _require(isinstance(reuse,str) and re.fullmatch('[a-f0-9]{24}',reuse))
            draft['video'].update(asset={'id':'frame.'+reuse,'name':'start.png'},reuse=None)

        def add(key):
            if key not in aliases:
                if reuse and key == 'frame.' + reuse:
                    path = app.inputs / (reuse + '.png')
                else:
                    path = media.resolve(app, {'id':key}, TYPES)
                stamp = trash._check(path)
                if not stamp:
                    raise ValueError('A project asset is missing. Reconnect it before exporting.')
                size = path.stat().st_size
                if not 0 < size <= _limit(path.suffix) or len(files) >= MAX_FILES:
                    raise ValueError('Use at most 512 assets, 64 MB per picture and 2 GB per recording.')
                alias = secrets.token_hex(16) + path.suffix
                sources[alias] = (path,stamp)
                files[alias] = {'size':size}
                aliases[key] = alias
            return aliases[key]

        _draft(draft,add)
        _space(app,sum(f['size'] for f in files.values()) + 2*MAX_JSON)
        title = re.sub(r'[^\w -]+','_',name).strip()[:60] or 'Project'
        dest = folder / ('Video Gen - ' + title + '-' + secrets.token_hex(5) + '.vgproject')
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            tmp = Path(temp)/'snapshot'
            with zipfile.ZipFile(tmp,'x',compression=zipfile.ZIP_STORED) as z:
                for alias,(path,stamp) in sources.items():
                    _require(trash._check(path)==stamp)
                    with path.open('rb') as src, z.open('media/'+alias,'w',force_zip64=True) as out:
                        files[alias]['sha256'] = _copy(src,out,files[alias]['size'])
                        _require(not src.read(1))
                    _require(trash._check(path)==stamp)
                info = json.dumps(dict(format='videogen-project-1',name=name,draft=draft,files=files),
                                  allow_nan=False,ensure_ascii=False).encode()
                _require(len(info)<=MAX_JSON)
                z.writestr('manifest.json',info)
            _require(tmp.stat().st_size <= MAX_TOTAL and not dest.exists())
            tmp.rename(dest)
        return dict(file=dest.name, assets=len(files), bytes=dest.stat().st_size)


def _unique(pairs):
    value = dict(pairs)
    _require(len(pairs)==len(value))
    return value


def _read(app, z, created):
    entries = z.infolist()
    names = set(z.namelist())
    _require(len(names)==len(entries)<=MAX_FILES+1 and 'manifest.json' in names)
    for item in entries:
        _require(item.filename == item.orig_filename and item.compress_type == zipfile.ZIP_STORED
                 and item.compress_size == item.file_size and not (item.flag_bits & 1)
                 and stat.S_IFMT(item.external_attr>>16) in (0,stat.S_IFREG))
    _require(z.getinfo('manifest.json').file_size <= MAX_JSON)
    info = json.loads(z.read('manifest.json').decode(),object_pairs_hook=_unique)
    _require(isinstance(info,dict) and info.get('format')=='videogen-project-1')
    name, files = info['name'], info['files']
    _require(isinstance(name,str) and 0<len(name.strip())<=80 and name.isprintable())
    _require(isinstance(files,dict) and names == {'manifest.json'} | {'media/'+k for k in files})
    aliases = {}
    total = 0
    for key, meta in files.items():
        _require(ASSET.fullmatch(key) and isinstance(meta,dict))
        size = z.getinfo('media/'+key).file_size
        ext = Path(key).suffix
        _require(0 < size <= _limit(ext) and size == meta['size'] and re.fullmatch('[a-f0-9]{64}',meta['sha256']))
        total += size
        aliases[key] = secrets.token_hex(16) + ext
    _space(app,total)
    used = set()
    def replace(key):
        used.add(key)
        return aliases[key]
    draft = _draft(info['draft'],replace)
    _require(used == set(files))
    folder = app.inputs/'Assets'
    trash._check(folder,directory=True)
    folder.mkdir(exist_ok=True)
    for key, meta in files.items():
        path = folder / aliases[key]
        with z.open('media/'+key) as src, path.open('xb') as dest:
            created.append(path)
            _require(_copy(src,dest,meta['size'])==meta['sha256'] and not src.read(1))
    return app.projects.handle(dict(action='create',name=name[:69]+' (imported)',draft=draft))


def receive(app, stream, size):
    with _transfer(app):
        _require(0 < size <= MAX_TOTAL)
        _space(app,size)
        trash._check(app.cache,directory=True)
        created = []
        with tempfile.TemporaryFile(dir=app.cache) as tmp:
            _copy(stream,tmp,size)
            tmp.seek(0)
            # Bound central directory memory before constructing ZipInfo objects.
            end = zipfile._EndRecData(tmp)
            _require(end and end[zipfile._ECD_ENTRIES_TOTAL] <= MAX_FILES+1 and end[zipfile._ECD_SIZE] <= CHUNK)
            try:
                with zipfile.ZipFile(tmp) as archive:
                    return _read(app,archive,created)
            except Exception:
                for path in created:
                    path.unlink(missing_ok=True)
                raise
