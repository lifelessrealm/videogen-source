"""Authenticated desktop updates. Only the token-checked native bridge can install."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
VERSION = (HERE/'version.txt').read_text().strip()
WHATS_NEW = (HERE/'whats-new.txt').read_text(encoding='utf-8').strip()
ORIGIN = 'https://videogen.fun/downloads/'
PUBLIC = bytes.fromhex((HERE/'release-key.txt').read_text().strip())
PACKAGE = 'Video-Gen-Studio.zip'
MAX = 16 << 20
FLAGS = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def number(v):
    if not isinstance(v, str) or not re.fullmatch(r'\d{1,5}\.\d{1,5}\.\d{1,10}', v):
        raise ValueError('Invalid studio version.')
    return tuple(map(int, v.split('.')))


def verified(raw, public=PUBLIC):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.exceptions import InvalidSignature
    try:
        envelope = json.loads(raw)
        content, signature = [base64.b64decode(envelope[k], validate=True) for k in ('payload','signature')]
        Ed25519PublicKey.from_public_bytes(public).verify(signature, content)
        info = json.loads(content)
        if info['product'] != 'videogen-desktop-v1':
            raise ValueError()
        number(info['version'])
        f = info['files'][PACKAGE]
        if not (0 < f['bytes'] <= MAX and re.fullmatch('[a-f0-9]{64}', f['sha256'])):
            raise ValueError()
        if not isinstance(info['notes'],str) or not isinstance(info['catalog'],dict):
            raise ValueError()
        return info
    except (KeyError, InvalidSignature, TypeError, ValueError) as e:
        raise ValueError('The release signature or metadata is invalid. No files were installed.') from e


class _FixedOrigin(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('Unexpected redirect during the update check.')


def fetch(name, limit):
    if name not in ('release.json', PACKAGE):
        raise ValueError('Unknown release file.')
    import ssl
    import certifi
    tls=urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=certifi.where()))
    req = urllib.request.Request(ORIGIN+name, headers={'Cache-Control':'no-cache','User-Agent':'VideoGenUpdater/1'})
    with urllib.request.build_opener(_FixedOrigin(),tls).open(req, timeout=30) as r:
        raw = r.read(limit+1)
        if r.status != 200 or len(raw) > limit:
            raise ValueError('Unexpected release size. Check for updates again.')
        return raw


def extract(raw, info, target):
    meta = info['files'][PACKAGE]
    if len(raw) != meta['bytes'] or hashlib.sha256(raw).hexdigest() != meta['sha256']:
        raise ValueError('Update checksum mismatch. Check for updates again.')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(m.file_size for m in z.infolist()) > MAX:
            raise ValueError('Studio bundle too large.')
        for m in z.infolist():
            if not re.fullmatch(r'studio/(?:web/)?[a-zA-Z0-9_-]+\.(?:py|txt|json|ico|css|js|html|svg|webp|jpg|woff2|png)', m.filename):
                raise ValueError('Unexpected file in update.')
            dest = target / m.filename
            dest.parent.mkdir(parents=True,exist_ok=True)
            with dest.open('xb') as output:
                output.write(z.read(m))
    app = target/'studio'
    if (app/'version.txt').read_text().strip() != info['version'] or not all(
            (app/name).is_file() for name in ('server.py','desktop_host.py','update_worker.py','web/index.html','web/app.js','release-key.txt')):
        raise ValueError('The desktop bundle is incomplete.')


def _atomic(path, raw):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(raw)
    os.replace(f.name,path)


def _runtime(root, stage):
    # Keep optional engines and libraries. Prepare changed core dependencies offline
    # from the live environment so a failed install cannot damage the running app.
    arch = 'windows' if os.name=='nt' else ('aarch64' if platform.machine()=='arm64' else 'x86_64')+'-apple-darwin'
    name = 'base-'+arch+'.txt'
    lock = stage/'studio'/name
    if (root/'studio'/name).read_bytes() == lock.read_bytes():
        return
    uv = root/'Tools'/('uv.exe' if os.name=='nt' else 'uv')
    env = stage/'.studio-env'
    current = root/'.studio-env'
    if not uv.is_file() or current.is_symlink() or current.is_junction():
        raise ValueError('Install the latest full setup to refresh your runtime.')
    shutil.copytree(current,env,symlinks=True)
    python = env/('Scripts/python.exe' if os.name=='nt' else 'bin/python3')
    with (stage/'runtime.log').open('w') as log:
        for cmd in ([uv,'pip','install','--no-config','--require-hashes','--python',python,'-r',lock],
                    [python,'-I','-B','-c','import webview, cryptography, numpy, PIL, scipy, av, aiohttp, keyring']):
            subprocess.run(cmd,check=True,stdout=log,stderr=log,timeout=1200,creationflags=FLAGS)


class Updater:
    def __init__(self, app):
        self.app = app
        self.busy = threading.Lock()
        self.restarting = False
        self.offer = None
        self.pref = app.data/'update-preferences.json'
        try:
            settings = json.loads(self.pref.read_text())
            self.auto = settings.get('automatic') is not False
            self.skip = str(settings.get('snooze',''))
        except (OSError,ValueError,AttributeError):
            self.auto, self.skip = True, ''
        self.cache = app.data/'signed-catalog.json'
        self.catalog = 0
        try:
            self._catalog(verified(self.cache.read_bytes())['catalog'])
        except (OSError,ValueError,ImportError):
            pass

    def _catalog(self, data):
        self.catalog = self.app.models.update_catalog(data)['version']

    def _idle(self):
        app = self.app
        if getattr(app, 'portable_lock', None) and app.portable_lock.locked():
            raise ValueError('Finish the project transfer before updating.')
        if app.current or app.models.busy or any(j['status'] in ('queued','rendering','stopping') for j in app.jobs):
            raise ValueError('Finish the queue and model downloads before updating.')
        if any(f.exists() and f.resolve().is_relative_to(app.root.resolve()/'studio')
               for f in [app.models.folder,*app.models.history]):
            raise ValueError('Your models are in the app code folder. Move them outside studio and update Model settings before upgrading.')
        if getattr(app.assistant, 'thread', None) and app.assistant.thread.is_alive():
            raise ValueError('Wait for the assistant to finish.')

    def state(self):
        info=self.offer or {}
        return dict(current=VERSION, currentNotes=WHATS_NEW, automatic=self.auto, snooze=self.skip, catalog=self.catalog,
                    latest=info.get('version',''),notes=info.get('notes',''),
                    available=bool(info and number(info['version'])>number(VERSION)))

    def handle(self, payload):
        if not self.busy.acquire(blocking=False):
            return {'error':'An update check is already running.'}
        try:
            if self.restarting:
                return {'error':'Restart in progress.'}
            action=payload.get('action') if isinstance(payload,dict) else None
            if action=='ready':
                # A fresh studio proves that its native window and JS loaded.
                nonce=os.environ.pop('VIDEOGEN_HEALTH','')
                if re.fullmatch('[a-f0-9]{32}',nonce):
                    (self.app.data/('ready-'+nonce)).touch()
                    resume=os.environ.pop('VIDEOGEN_REOPEN_PROJECT','')
                    if re.fullmatch('[0-9a-f]{24}',resume):
                        return dict(self.state(),resume=resume)
                failure=self.app.data/'update-failed.txt'
                if failure.exists():
                    failure.unlink()
                    return dict(self.state(), recovered=True)
            elif action=='check':
                self.offer = None
                raw=fetch('release.json', 2<<20)
                info=verified(raw)
                if info['catalog'].get('version',0)>self.catalog and not self.app.models.busy:
                    # A future release may support packs this build cannot parse.
                    try:
                        self._catalog(info['catalog'])
                        _atomic(self.cache,raw)
                    except ValueError:
                        if number(info['version'])<=number(VERSION):
                            raise
                self.offer=info
            elif action in ('automatic','later'):
                if action=='automatic':
                    self.auto = payload.get('value') is True
                elif self.offer:
                    self.skip = self.offer['version']
                _atomic(self.pref,json.dumps(dict(automatic=self.auto,snooze=self.skip)).encode())
            elif action=='install':
                self.install(payload.get('version'),payload.get('project'))
            elif action!='state':
                raise ValueError('Unknown update action.')
            return self.state()
        except (OSError,ValueError,ImportError,subprocess.SubprocessError,KeyError,TypeError,zipfile.BadZipFile) as e:
            return {'error':str(e) if isinstance(e, ValueError) else 'Update unavailable. Check your internet connection and disk space, then retry.'}
        finally:
            self.busy.release()

    def install(self, version, project=None):
        app=self.app
        root=app.root.resolve()
        live=root/'studio'
        if not self.offer or version != self.offer['version'] or number(version)<=number(VERSION):
            raise ValueError('Check for a newer build first.')
        if (live != HERE or live.is_symlink() or live.is_junction() or not app.window
                or not (root/'.studio-env'/'pyvenv.cfg').is_file() or (root/'.git').exists()):
            raise ValueError('Open your installed desktop app to update.')
        with app.lock:
            self._idle()
        if project is not None and (not isinstance(project,str) or not re.fullmatch('[0-9a-f]{24}',project)
                or not (app.data/'Projects'/(project+'.json')).is_file()):
            raise ValueError('Save the current project before restarting.')
        raw=fetch(PACKAGE,self.offer['files'][PACKAGE]['bytes'])
        stage=Path(tempfile.mkdtemp(prefix='studio-update-',dir=root))
        try:
            extract(raw,self.offer,stage)
            _runtime(root,stage)
            shutil.copyfile(HERE/'update_worker.py',stage/'apply.py')
            with app.lock:
                self._idle()
                self.restarting=True
                base=Path(sys._base_executable)
                if os.name=='nt':
                    base=base.with_name('python.exe')
                with (stage/'update.log').open('w') as log:
                    subprocess.Popen([base,'-I','-B',stage/'apply.py'],cwd=root,
                                     stdin=subprocess.DEVNULL,stdout=log,stderr=log,creationflags=FLAGS,
                                     env=dict(os.environ,VIDEOGEN_REOPEN_PROJECT=project or ''))
        except Exception:
            self.restarting=False
            shutil.rmtree(stage,ignore_errors=True)
            raise
        threading.Timer(.45,app.window.destroy).start()
