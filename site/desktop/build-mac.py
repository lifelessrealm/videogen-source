"""Package the unsigned Video Gen app using Python 3.12+.

Usage: python desktop/build-mac.py Video-Gen-macOS.zip Video-Gen-macOS.tar.gz
On a Mac, pass Video-Gen-macOS.dmg to build a verified HFS+ disk image.

The archive has no model weights, private data, virtual environments or
third-party executables. Sign and notarize on a Mac before public distribution.
"""
from __future__ import annotations

import argparse
import datetime
import gzip
import hashlib
import io
import os
import plistlib
import re
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path, PurePosixPath

DESKTOP = Path(__file__).resolve().parent
STUDIO = DESKTOP.parent / 'studio'
CONTENTS = "Video Gen.app/Contents/"
EXECUTABLE = CONTENTS + "MacOS/VideoGen"
RESOURCES = CONTENTS + "Resources/"
ICON = "VideoGen.icns"
VERSION = (STUDIO/'version.txt').read_text().strip()
README = 'Install Video Gen.txt'
INSTRUCTIONS = f"""Video Gen {VERSION} for macOS 14 or later

1. Drag Video Gen.app into your Applications folder.
2. Open Video Gen from Applications while connected to the internet.
   The first launch sets up Python and the editing tools. Allow a few minutes.
3. Open Settings to choose your AI models and their storage folder.

Upgrading on Apple silicon
Quit Video Gen first and replace the old Video Gen.app in Applications.
The new launcher checks for an older Intel runtime and prepares a native
one if needed. Leave the Video Gen folder in Application Support in place.
Open Models after setup to reinstall any optional engines marked Needs setup.

This build is unsigned. If macOS blocks it, check the source and the published
SHA-256 of your download. Only proceed if you trust this copy. Apple's guidance
is available at https://support.apple.com/en-us/102445.

The app stores your projects and tools separately, in your Library.
To inspect the setup log, choose Go > Go to Folder in Finder and enter
~/Library/Application Support/Video Gen/Data
"""
INFO = {
    "CFBundleName": "Video Gen",
    "CFBundleDisplayName": "Video Gen",
    "CFBundleExecutable": "VideoGen",
    "CFBundleIdentifier": "studio.videogen.desktop",
    "CFBundleIconFile": ICON,
    "CFBundleVersion": VERSION,
    "CFBundleShortVersionString": VERSION,
    "CFBundleInfoDictionaryVersion": "6.0",
    "CFBundlePackageType": "APPL",
    "LSMinimumSystemVersion": "14.0",
    "LSApplicationCategoryType": "public.app-category.video",
    "NSHighResolutionCapable": True,
    "NSMicrophoneUsageDescription": "Video Gen uses your microphone to record a voice track when you press Record.",
    "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
}


def icon_bytes():
    """Repackage the supplied ICO's PNG versions as Apple icon container blocks."""
    data = (STUDIO / "VideoGen.ico").read_bytes()
    reserved, kind, count = struct.unpack_from("<HHH", data)
    if reserved or kind != 1:
        raise ValueError("Expected VideoGen.ico")
    codes = {16: b"icp4", 32: b"icp5", 64: b"icp6", 128: b"ic07", 256: b"ic08"}
    pieces = []
    for n in range(count):
        w, h, _, _, _, _, size, start = struct.unpack_from("<BBBBHHII", data, 6+n*16)
        png = data[start:start+size]
        if w == h and (w or 256) in codes and png.startswith(b"\x89PNG\r\n\x1a\n"):
            pieces.append(struct.pack(">4sI", codes[w or 256], len(png)+8) + png)
    if not pieces:
        raise ValueError("No compatible PNG icon entries.")
    parts = b"".join(pieces)
    return struct.pack(">4sI", b"icns", 8+len(parts)) + parts


def resources():
    root = {"base.txt": (DESKTOP / "base.txt").read_bytes(), ICON: icon_bytes()}
    for folder, extensions in ((STUDIO, {".py", ".json", ".txt", ".ico"}),
                               (STUDIO / "web", {".html", ".js", ".css", ".jpg", ".svg", ".woff2"})):
        for path in sorted(folder.iterdir()):
            if path.is_symlink() or not path.is_file() or path.name.startswith("."):
                continue
            if path.suffix.lower() not in extensions:
                continue
            if path.parent == STUDIO and path.suffix == ".json" and not path.name.endswith("-models.json"):
                continue
            relative = path.relative_to(STUDIO.parent).as_posix()
            root[relative] = path.read_bytes()
    required = ("studio/server.py", "studio/desktop_host.py", "studio/runtimes.py", "studio/model_manager.py",
                "studio/web/index.html", "studio/web/models.js", "studio/web/app.js")
    if not set(required) <= root.keys():
        raise ValueError("Incomplete studio source tree.")
    if sum(map(len, root.values())) > 16 * 1024**2:
        raise ValueError("Unexpectedly large source tree. Check for unintentional files.")
    checksums = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(root.items()))
    root["checksums.sha256"] = checksums.encode()
    return root


def bundle():
    script = (DESKTOP / 'launch-mac').read_bytes().replace(b'\r\n', b'\n')
    if not script.startswith(b'#!/bin/bash\n') or b'\r' in script:
        raise ValueError('Invalid macOS launcher encoding.')
    data = resources()
    marker = b'@RESOURCE_DIGEST@'
    if script.count(marker) != 1:
        raise ValueError('Missing launcher integrity check.')
    script = script.replace(marker, hashlib.sha256(data['checksums.sha256']).hexdigest().encode('ascii'))
    files = {README: INSTRUCTIONS.encode(), EXECUTABLE: script,
             CONTENTS+'Info.plist': plistlib.dumps(INFO), CONTENTS+'PkgInfo': b'APPL????'}
    files.update((RESOURCES+name, value) for name, value in data.items())
    for name in list(files):
        parts = name.split('/')
        if len(name) > 99 or any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_ .-]*', p) for p in parts):
            raise ValueError('Unsafe archive path ' + name)
        for parent in PurePosixPath(name).parents:
            if parent.parts:
                files.setdefault(str(parent), None)
    if len({n.casefold() for n in files}) != len(files):
        raise ValueError('Case-insensitive filename collision.')
    return dict(sorted(files.items()))


def mode(name, value):
    return 0o755 if value is None or name == EXECUTABLE else 0o644


def portable_zip(out, files, epoch):
    stamp = datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc).timetuple()[:6]
    with zipfile.ZipFile(out, 'x', allowZip64=False) as archive:
        for name, value in files.items():
            folder = value is None
            entry = zipfile.ZipInfo(name + ('/' if folder else ''), stamp)
            entry.create_system = 3
            bits = (stat.S_IFDIR if folder else stat.S_IFREG) | mode(name, value)
            entry.external_attr = (bits << 16) | (0x10 if folder else 0x20)
            # Plain stored entries with local sizes, no ZIP64 or data descriptors.
            archive.writestr(entry, value or b'', compress_type=zipfile.ZIP_STORED)
    with zipfile.ZipFile(out) as archive:
        if archive.testzip() or len(archive.infolist()) != len(files):
            raise ValueError('ZIP verification failed.')
        for entry in archive.infolist():
            name = entry.filename.rstrip('/')
            data = files[name]
            if (entry.is_dir() != (data is None) or entry.flag_bits or
                    stat.S_IMODE(entry.external_attr >> 16) != mode(name, data)
                    or archive.read(entry) != (data or b'')):
                raise ValueError('ZIP verification failed for ' + name)


def portable_tar(out, files, epoch):
    with out.open('xb') as handle, gzip.GzipFile(filename='', fileobj=handle, mode='wb', mtime=epoch) as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as archive:
            for name, value in files.items():
                entry = tarfile.TarInfo(name)
                entry.type = tarfile.DIRTYPE if value is None else tarfile.REGTYPE
                entry.mode, entry.mtime, entry.size = mode(name, value), epoch, len(value or b'')
                archive.addfile(entry, io.BytesIO(value) if value is not None else None)
    with tarfile.open(out, 'r:gz') as archive:
        if archive.getnames() != list(files):
            raise ValueError('Invalid tar archive.')
        for entry in archive:
            data = files[entry.name]
            if (entry.mode != mode(entry.name, data) or entry.isdir() != (data is None)
                    or (data is not None and archive.extractfile(entry).read() != data)):
                raise ValueError('Tar verification failed for ' + entry.name)


def disk_image(out, files, epoch):
    if sys.platform != 'darwin':
        raise ValueError('Building a verified DMG requires hdiutil on macOS.')
    tree = out.parent / 'volume'
    tree.mkdir()
    for name, data in files.items():
        path = tree / name
        if data is None:
            path.mkdir()
        else:
            path.write_bytes(data)
        path.chmod(mode(name, data))
    (tree/'Applications').symlink_to('/Applications', target_is_directory=True)
    tool = '/usr/bin/hdiutil'
    subprocess.run([tool, 'create', '-srcfolder', tree, '-volname', 'Video Gen',
                    '-fs', 'HFS+', '-format', 'UDZO', out], check=True)
    subprocess.run([tool, 'verify', out], check=True)


def build(destination):
    destination = Path(destination).resolve()
    writers = {'.zip': portable_zip, '.tar.gz': portable_tar, '.dmg': disk_image}
    writer = next((fn for ext, fn in writers.items() if destination.name.lower().endswith(ext)), None)
    if not writer:
        raise ValueError('Choose .zip, .tar.gz or .dmg.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    files = bundle()
    epoch = int(os.environ.get('SOURCE_DATE_EPOCH', time.time()))
    with tempfile.TemporaryDirectory(dir=destination.parent) as work:
        output = Path(work) / destination.name
        writer(output, files, epoch)
        os.replace(output, destination)
    print(f'Verified Video Gen {VERSION} in {destination} ({destination.stat().st_size:,} bytes)')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('outputs', nargs='+', type=Path, help='Destination archive(s)')
    for path in parser.parse_args().outputs:
        build(path)
