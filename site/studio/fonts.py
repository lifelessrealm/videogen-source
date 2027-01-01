"""Private timeline fonts. Never install fonts globally or use a supplied filename as a path."""
from __future__ import annotations

import base64
from functools import lru_cache
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import struct
import tempfile
import unicodedata
import zipfile

HERE = Path(__file__).resolve().parent
SYSTEM = ('Arial', 'Georgia', 'Verdana', 'Courier New', 'Trebuchet MS', 'Times New Roman',
          'Arial Black', 'Impact')
BUNDLED = ('Abril Fatface', 'Anton', 'Archivo Black', 'Bangers', 'Bebas Neue', 'Bungee',
           'Cardo', 'DM Serif Display', 'Fira Sans', 'Great Vibes', 'IBM Plex Mono',
           'Kalam', 'Lilita One', 'Lobster', 'Pacifico', 'Play', 'Poppins', 'Rajdhani',
           'Righteous', 'Space Mono')
CUSTOM = re.compile(r'u[0-9a-f]{64}')
MAX_BYTES = 16 * 1024 * 1024
ARCHIVE_HASH = 'ca2a2fefc1fdd05b2a6d6dc648ad74f05e05a4912acf5c309146dcebc5835e3d'
UNAVAILABLE = (ValueError, OSError, zipfile.BadZipFile, KeyError)


@lru_cache(maxsize=1)
def _bundle():
    # Archive stays in memory. No embedded file or directory name becomes a disk path.
    raw = base64.b64decode((HERE / 'typography.txt').read_bytes())
    if hashlib.sha256(raw).hexdigest() != ARCHIVE_HASH:
        raise ValueError('The bundled font collection is damaged. Reinstall the studio.')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = json.loads(archive.read('catalog.json'))
        result = {}
        for item in entries:
            data = archive.read(item['file'])
            if item['name'] not in BUNDLED or hashlib.sha256(data).hexdigest() != item['sha256']:
                raise ValueError('Invalid studio font.')
            result[item['id']] = (item['name'], data)
        return result


def _inspect(data):
    # Reject collections, webfonts, embedded SVG and malformed table directories before
    # asking FreeType to identify the font. Accept TTF and OpenType CFF outlines.
    if not 128 <= len(data) <= MAX_BYTES or data[:4] not in (b'\0\1\0\0', b'OTTO'):
        raise ValueError('Choose a valid TTF or OTF file up to 16 MB.')
    count = int.from_bytes(data[4:6], 'big')
    start = 12 + 16 * count
    if not 1 <= count <= 128 or start > len(data):
        raise ValueError('Invalid font directory.')
    names, intervals = set(), []
    for i in range(count):
        tag, _, begin, length = struct.unpack_from('>4sIII', data, 12 + 16 * i)
        if tag in names or begin < start or begin + length > len(data):
            raise ValueError('Invalid font tables.')
        names.add(tag)
        if length:
            intervals.append((begin, begin + length))
    intervals.sort()
    outlines = ({b'glyf', b'loca'} <= names or b'CFF ' in names or b'CFF2' in names)
    required = {b'head', b'cmap', b'maxp', b'name', b'hhea', b'hmtx'}
    if (not outlines or b'SVG ' in names or not required <= names
            or any(left[1] > right[0] for left, right in zip(intervals, intervals[1:]))):
        raise ValueError('Use a TTF or OTF with standard outline glyphs.')
    from PIL import ImageFont
    try:
        face = ImageFont.truetype(io.BytesIO(data), 24)
        family, style = face.getname()
        face.getbbox('Aa')
    except (OSError, ValueError, TypeError, UnicodeError):
        raise ValueError('The font could not be opened.') from None
    # libass style lines are comma-delimited. Neither control codes nor ASS syntax
    # are ever accepted as a family name, even when they came from font metadata.
    if (not isinstance(family, str) or not 1 <= len(family.strip()) <= 100
            or any(c not in " ._-'&()+" and unicodedata.category(c)[0] not in 'LMN' for c in family)):
        raise ValueError('The font family name is not supported.')
    return family.strip()


def _is_link(path):
    return path.is_symlink() or bool(getattr(path.lstat(), 'st_file_attributes', 0)
                                     & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _folder(app):
    path = Path(app.root) / 'Fonts'
    if path.is_symlink() or (path.exists() and (_is_link(path) or not path.is_dir())):
        raise ValueError('Choose a regular local Fonts folder.')
    return path


def _custom(path):
    if not path.is_file() or _is_link(path) or path.stat().st_size > MAX_BYTES:
        raise ValueError('Invalid font file.')
    with path.open('rb') as source:
        data = source.read(MAX_BYTES + 1)
    if 'u' + hashlib.sha256(data).hexdigest() != path.stem:
        raise ValueError('The font file has changed. Import it again.')
    return _inspect(data), data


@lru_cache(maxsize=128)
def _label(path, mtime_ns, size):
    return _custom(path)[0]


def catalog(app):
    rows = []
    try:
        for key, (family, _) in _bundle().items():
            rows.append(dict(id=key, key=family, name=family, custom=False))
    except UNAVAILABLE:
        pass  # Keep system fonts and user imports available.
    folder = _folder(app)
    if folder.is_dir():
        for path in folder.iterdir():
            if path.suffix not in ('.ttf', '.otf') or not CUSTOM.fullmatch(path.stem):
                continue
            try:
                info = path.stat()
                family = _label(path, info.st_mtime_ns, info.st_size)
                rows.append(dict(id=path.stem, key=path.stem, name=family, custom=True))
            except UNAVAILABLE:
                continue
    return {'fonts': sorted(rows, key=lambda r: r['name'].casefold())}


def _resource(app, key):
    if CUSTOM.fullmatch(key):
        folder = _folder(app)
        for ext in ('.ttf', '.otf'):
            path = folder / (key + ext)
            if path.is_file():
                return _custom(path)
    elif key in _bundle():
        return _bundle()[key]
    raise ValueError('Font not found.')


def content(app, key):
    if key == 'licenses':
        return (HERE / 'font-licenses.txt').read_bytes(), 'text/plain; charset=utf-8'
    _, data = _resource(app, key)
    return data, 'font/otf' if data.startswith(b'OTTO') else 'font/ttf'


def upload(app, stream, name, size):
    if (not isinstance(name, str) or not re.fullmatch(r'[^\\/:<>\x00-\x1f]{1,240}\.(ttf|otf)', name, re.I)
            or not 128 <= size <= MAX_BYTES):
        raise ValueError('Choose a single TTF or OTF file up to 16 MB.')
    data = stream.read(size)
    if len(data) != size:
        raise ValueError('Incomplete font upload.')
    family = _inspect(data)
    folder = _folder(app)
    folder.mkdir(exist_ok=True)
    key = 'u' + hashlib.sha256(data).hexdigest()
    target = folder / (key + ('.otf' if data[:4] == b'OTTO' else '.ttf'))
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as temp:
            path = Path(temp.name)
            try:
                temp.write(data)
                temp.close()
                os.replace(path, target)
            finally:
                path.unlink(missing_ok=True)
    else:
        _custom(target)
    return dict(id=key, key=key, name=family, custom=True)


def choice(value):
    if isinstance(value, str) and (value in SYSTEM or value in BUNDLED or CUSTOM.fullmatch(value)):
        return value
    raise ValueError('Check the font setting.')


def prepare(app, captions, destination):
    """Stage just the chosen faces for libass and map saved keys to validated family names."""
    families = {}
    for key in {choice(item.get('font', 'Arial')) for item in captions}:
        if key in SYSTEM:
            continue
        identifier = key if CUSTOM.fullmatch(key) else key.lower().replace(' ', '')
        try:
            family, data = _resource(app, identifier)
        except UNAVAILABLE:
            families[key] = 'Arial'
            continue
        destination.mkdir(exist_ok=True)
        ext = '.otf' if data.startswith(b'OTTO') else '.ttf'
        (destination / (identifier + ext)).write_bytes(data)
        families[key] = family
    return families
