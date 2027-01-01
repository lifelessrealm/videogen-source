"""Video Gen local desktop studio. No telemetry, accounts or hosted generation."""
from __future__ import annotations

import base64
import binascii
import io
import json
import math
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import tempfile
import time
import traceback
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

APP = Path(__file__).resolve().parent
sys.path.insert(0, str(APP))  # The Windows embedded interpreter uses an isolated path.
import engine
import assistant, updates, trash, director, studio_system, portable
import media, pipeline, model_manager, runtimes, workspace, desktop_host

ROOT = APP.parent
RUNTIME = ROOT / 'runtime'
STATIC = APP / 'web'
MODELS = RUNTIME / 'ComfyUI' / 'models'
H3_SIZES = {i['path']: i['size'] for i in json.loads((APP / 'h3-models.json').read_text(encoding='utf-8-sig'))}
PENDING = ('queued', 'rendering', 'stopping')
DIMS = {'draft': [(640,352),(352,640),(480,480)],
        'standard': [(864,480),(480,864),(640,640)],
        'high': [(1280,704),(704,1280),(928,928)]}
H3_HIGH = [(1344,768),(768,1344),(1024,1024)]
RATIOS = ['wide', 'tall', 'square']
MAX_BODY = 30*1024*1024
TOKEN = secrets.token_hex(24)

def save(path, obj):
    stream = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    tmp = Path(stream.name)
    try:
        with stream:
            stream.write(json.dumps(obj, ensure_ascii=True).encode('utf-8'))
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)

def bounded(v, a, b):
    if type(v) is not int or v < a or v > b:
        raise ValueError(f'Choose a whole number from {a} to {b}.')
    return v

def video_options(data, model):
    """Only pass sampler names supported by the bundled engine into a graph."""
    def choice(key, default, allowed):
        value = data.get(key, default)
        if value not in allowed:
            raise ValueError('Check the ' + key + ' setting.')
        return value

    def number(key, default, low, high):
        value = data.get(key, default)
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError(f'Set {key} between {low} and {high}.')
        return round(float(value), 3)

    samplers = ('res_multistep', 'euler', 'heun', 'dpmpp_2m')
    if model == 'wan':
        samplers = ('uni_pc', 'uni_pc_bh2') + samplers
    result = dict(sampler=choice('sampler', samplers[0], samplers),
                  scheduler=choice('scheduler', 'simple', ('simple', 'normal', 'sgm_uniform', 'beta')),
                  seedMode=choice('seedMode', 'increment', ('increment', 'locked')),
                  continuity=choice('continuity', 'bridge', ('bridge', 'first', 'cut')),
                  camera=choice('camera', 'auto', tuple(engine.CAMERAS)),
                  lens=choice('lens', 'auto', tuple(engine.LENSES)))
    if model == 'wan':
        result.update(cfg=number('cfg', 5., 1, 14), shift=number('shift', 8., 1, 16),
                      tile=choice('tile', 'balanced', ('small', 'balanced', 'large')))
    return result

def settings(data):
    model = data.get('model')
    if model not in ('wan', 'h3'):
        raise ValueError('Choose Wan or MiniMax.')
    quality, ratio = data.get('quality'), data.get('ratio')
    if ratio not in RATIOS or quality not in DIMS:
        raise ValueError('Choose an available size and shape.')
    w,h = (H3_HIGH if model == 'h3' and quality == 'high' else DIMS[quality])[RATIOS.index(ratio)]
    extend = data.get('extend') is True
    duration = bounded(data['duration'], 10 if extend else 4 if model == 'h3' else 1, 300 if extend else 10 if model == 'h3' else 8)
    export = data.get('export','original')
    if export not in ('original','hd','uhd','720'):raise ValueError('Choose a supported export size.')
    shots = data.get('shots','').strip() if extend else ''
    if len(shots)>15000 or len(shots.splitlines())>60:raise ValueError('Use up to 60 shot instructions and 15,000 characters.')
    frames = 5 + 17*math.ceil((24*duration - 5)/17) if model == 'h3' else duration*24+1
    text = data.get('prompt','').strip()
    neg = data.get('negative','').strip() if model == 'wan' else ''
    if not text or len(text) > 2400 or len(neg) > 1600:
        raise ValueError('Add a prompt up to 2,400 characters. Negative prompts allow 1,600.')
    seed = data.get('seed')
    if seed is None:
        seed = secrets.randbelow(2**32)
    return dict(model=model, prompt=text, negative=neg, width=w, height=h, frames=duration*24 if extend else frames,
                extend=extend, shots=shots, export=export,
                ratio=ratio, quality=quality, duration=duration, **video_options(data, model),
                steps=bounded(data['steps'], 8, 80), seed=bounded(seed,0,4294967295),
                audio=(model=='h3' and data.get('audio',True) is True))

def save_image(data, path):
    from PIL import Image, ImageOps
    try:
        if not isinstance(data,str) or not re.match(r'^data:image/(png|jpeg|webp);base64,',data):
            raise ValueError()
        raw = base64.b64decode(data.split(',',1)[1],validate=True)
        if len(raw)>20*1024*1024:
            raise ValueError()
        with Image.open(io.BytesIO(raw), formats=('PNG','JPEG','WEBP')) as im:
            if im.width*im.height > 44000000 or min(im.size)<32:
                raise ValueError()
            image = ImageOps.exif_transpose(im).convert('RGB')
            image.thumbnail((2048,2048),Image.Resampling.LANCZOS)
            image.save(path,'PNG')
    except (OSError,ValueError,Image.DecompressionBombError,binascii.Error) as exc:
        raise ValueError('Choose a valid PNG, JPEG or WebP under 20 MB and 44 megapixels.') from exc

def thumb(video, dest):
    try:
        import av
        with av.open(str(video)) as src:
            frame = next(src.decode(video=0)).to_image()
            frame.thumbnail((640,440))
            frame.convert('RGB').save(dest,'JPEG',quality=85)
    except Exception:
        pass  # A missing thumbnail does not invalidate an MP4.

def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        return sock.getsockname()[1]

def browse(url):
    for folder,exe in [('Google/Chrome/Application','chrome.exe'),('Microsoft/Edge/Application','msedge.exe')]:
        for key in ('ProgramFiles','ProgramFiles(x86)','LOCALAPPDATA'):
            candidate = Path(os.environ.get(key,'')) / folder / exe
            if candidate.is_file():
                try:
                    subprocess.Popen([str(candidate),'--app='+url,'--window-size=1420,950',
                                      '--user-data-dir='+str(ROOT/'Cache'/'Browser'),'--no-first-run',
                                      '--no-default-browser-check','--disable-background-networking'])
                    return
                except OSError:
                    continue
    webbrowser.open(url)

def constrained_gpu_args(runtime):
    # On a busy Windows desktop, a 6+ GB text encoder alone can exhaust the
    # remaining dedicated memory. Keep it on the CPU and stage video layers.
    if sys.platform != 'win32' or not shutil.which('nvidia-smi'):
        return []
    try:
        raw = subprocess.check_output(['nvidia-smi','--query-gpu=memory.total,memory.free',
            '--format=csv,noheader,nounits'],timeout=6,creationflags=pipeline.FLAGS,
            stderr=subprocess.DEVNULL,text=True)
        total, free = map(int,raw.splitlines()[0].split(','))
        if not 0 < free <= total or free >= 10240:
            return []
        options = (runtime/'ComfyUI/comfy/cli_args.py').read_text(encoding='utf-8')
        if '--lowvram' not in options:
            return []
        # WDDM may count shared system RAM as available to a CUDA process.
        # Account for other software before choosing how many layers to stage.
        reserve = max(1.5,min((total-3072)/1024, (total-free)/1024 + 1.5))
        return ['--reserve-vram',f'{reserve:.2f}'] + [flag for flag in ('--lowvram','--disable-dynamic-vram',
            '--disable-async-offload','--disable-cuda-malloc') if flag in options]
    except (OSError,ValueError,IndexError,subprocess.SubprocessError):
        return []


class Studio:
    def __init__(self, root=ROOT):
        self.root = root
        self.data, self.video, self.inputs, self.cache = [root / n for n in ('Data','Videos','Inputs','Cache')]
        for p in (self.data,self.video,self.inputs,self.cache,*(root/f for f in media.FOLDERS.values())):
            p.mkdir(parents=True,exist_ok=True)
        self.path = self.data/'library.json'
        self.lock = threading.RLock()
        self.jobs = json.loads(self.path.read_text(encoding='utf-8')) if self.path.exists() else []
        self.jobs = [j for j in self.jobs if not (j.get('removeAfterStop') and
                     j['status'] in PENDING and not self.file(j).exists())]
        for j in self.jobs:
            j.pop('removeAfterStop', None)
            if j['status'] in PENDING:
                j.update(status='failed', message='Session interrupted. Open the render queue and choose Retry.')
            elif j['status']=='done' and not self.file(j).is_file():
                j.update(status='missing',message='This file has moved. You can still reuse these settings.')
        self.process = None
        self.ready = False
        self.error = ''
        self.engine_url = ''
        self.stop = threading.Event()
        self.started = time.monotonic()
        self.last_seen = None
        self.available = {name:all((MODELS / path).is_file() and (MODELS / path).stat().st_size == size
                           for path,size in items.items()) for name,items in [('wan',engine.SIZES),('h3',H3_SIZES)]}
        self.gpu = 'NVIDIA GPU'
        self.cancel = threading.Event()
        self.current = None
        self.window = None
        self.hidden = threading.Event()
        self.minimized = False
        self.start_comfy = False
        self.reload_engine = False
        self.paused = False
        self.projects = workspace.Workspace(self.data)
        self.trash_key = secrets.token_bytes(32)
        self.network=studio_system.Network(self.data)
        self.portable_lock=threading.Lock()
        self.runtime = runtimes.Runtime(root)
        self.models = model_manager.Manager(root,on_change=self.models_changed,prepare=self.runtime.prepare,
                                            runtime_ready=self.runtime.ready)
        self.assistant=assistant.Assistant(self)
        self.updater=updates.Updater(self)
        self.check_packs()

    def models_changed(self):
        with self.lock:
            self.reload_engine=True
            self.check_packs()

    def check_packs(self):
        self.pack_check=time.monotonic()
        import editor,creative,voice,faces
        import sysconfig
        import importlib
        importlib.invalidate_caches()
        if self.root==ROOT:
            faces.WEIGHTS=self.models.find('Faces/arcface_w600k_r50.onnx').parent.parent
            site=Path(sysconfig.get_path('purelib'))
            faces.PACKAGES=site if (site/'cv2').exists() else self.root/'Packages'/'Faces'
            voice.MODEL_PATH=self.models.find('Voice/seed-vc-mlx-q8_0.gguf')
        self.available.update(media.available(MODELS))
        self.available.update(creative.available(),editor=editor.available())
        packs=self.models.available()
        self.available.update({key:val and self.runtime.ready(key) for key,val in packs.items()})
        self.available['voice'] &= voice.ready()
        self.available['reference'] &= self.available['h3']
        self.setup=''
        log=self.root/'media-setup.log'
        if log.exists():
            try:
                with log.open('rb') as fh:
                    fh.seek(max(0,log.stat().st_size-4096))
                    last=fh.read().decode('utf-8','replace').strip().splitlines()[-1]
                label=last.split('] ',1)[-1].strip()
                if 'Media packs complete.' not in label:
                    self.setup=label[:160]
                    name=next((p for p in (self.root/'downloads').glob('*.part') if p.stem in label),None)
                    if name:self.setup+=f' · {name.stat().st_size/1e9:.2f} GB received'
            except (OSError,IndexError):
                pass

    def file(self,job):
        name=job['file']
        if Path(name).name!=name:raise ValueError('Invalid saved filename.')
        return self.root/media.FOLDERS[Path(name).suffix]/name

    def state(self):
        with self.lock:
            if time.monotonic()-self.pack_check>8:self.check_packs()
            public_jobs = [{k:v for k,v in j.items() if k != '_trash'} if '_trash' in j else j for j in self.jobs]
            return json.dumps(dict(ready=self.ready,error=self.error,available=self.available,
                                   gpu=self.gpu, offline=self.network.offline, jobs=public_jobs,version=updates.VERSION,paused=self.paused,installing=self.models.busy,setup=self.setup,
                                   free=round(shutil.disk_usage(self.root).free/(1024**3)),
                                   folder=str(self.video)))

    def add(self, payload):
        # Resolve references and enqueue under the same lock as permanent Trash removal.
        with self.lock:
            return self._add(payload)

    def _add(self, payload):
        if payload.get('model') in ('wan','h3'):
            s,ext=settings(payload),'.mp4'
        else:
            s,ext=media.settings(self,payload)
            if s['model']=='edit':
                import video_ai
                video_ai.configure(self,s,payload)
        if not self.available.get(s.get('musicModel','music') if s['model']=='music' else s['model']):
            raise ValueError('Files are incomplete. Finish installing the selected pack.')
        if not self.ready:
            raise ValueError(self.error or 'Waiting for ComfyUI to start.')
        if shutil.disk_usage(self.root).free < 2*1024**3:
            raise ValueError('Free at least 2 GB on the video drive.')
        with self.lock:
            if self.models.busy:
                raise ValueError('Finish changing models before adding a render.')
            if sum(j['status'] in PENDING for j in self.jobs)>=10:
                raise ValueError('There are already ten jobs in the queue.')
            key = secrets.token_hex(12)
            initial = self.inputs / (key+'.png')
            if s['model'] in ('wan','h3') and payload.get('image'):
                save_image(payload['image'],initial)
            elif s['model'] in ('wan','h3') and payload.get('reuse'):
                other = self.find(payload['reuse'])
                if not other.get('image'):
                    raise ValueError('Choose a new starting frame.')
                src = self.inputs / (other['id']+'.png')
                if not src.is_file():
                    raise ValueError('The original frame has moved. Choose another image.')
                shutil.copyfile(src,initial)
            name = datetime.now().strftime('%Y-%m-%d_%H-%M-%S') + '_' + s['model'] + '_' + key[:6] + ext
            j = dict(id=key,settings=s,created=int(time.time()*1000),status='queued',
                     progress=0,message='Waiting in queue',file=name,image=initial.exists())
            if re.fullmatch('[a-f0-9]{24}',str(payload.get('project',''))):
                j['project']=payload['project']
            self.jobs.insert(0,j)
            save(self.path,self.jobs)
            return key

    def find(self,key):
        for j in self.jobs:
            if j['id']==key:
                return j
        raise ValueError('Clip not found.')

    def cancel_job(self,key):
        with self.lock:
            j = self.find(key)
            if j['status']=='queued':
                j.update(status='cancelled',message='Removed from queue')
            elif j['status']=='rendering':
                self.cancel.set()
                j.update(status='stopping',message='Stopping render')
            save(self.path,self.jobs)

    def queue(self,payload):
        action=payload['action']
        with self.lock:
            if action in ('hideRecent','showRecent'):
                job=self.find(payload.get('id'))
                if action=='hideRecent':
                    job['hiddenRecent']=True
                else:
                    job.pop('hiddenRecent',None)
            elif action in ('removeLibrary','restoreLibrary'):
                ids=payload.get('ids')
                hide=action=='removeLibrary'
                if ((hide and payload.get('confirmed') is not True) or not isinstance(ids,list)
                        or not ids or not all(isinstance(x,str) and x for x in ids)):
                    raise ValueError('Review the selected Library items first.')
                # Keep job references playable in existing projects, including their archived versions.
                targets=set(ids)
                rows=[j for j in self.jobs if j['id'] in targets and j['status'] not in PENDING
                      and j['id']!=self.current and bool(j.get('hiddenLibrary'))!=hide]
                previous=[row.copy() for row in rows]
                for row in rows:
                    if hide:
                        row['hiddenLibrary']=True
                        row['_trash']=trash.removal_info(self,row)
                    else:
                        row.pop('hiddenLibrary',None)
                        row.pop('_trash',None)
                if rows:
                    try:
                        save(self.path,self.jobs)
                    except Exception:
                        for row,old in zip(rows,previous):
                            row.clear()
                            row.update(old)
                        raise
                return {'ok':True,'changed':[j['id'] for j in rows]}
            elif action in ('remove','clear'):
                # Only affect the exact queue entries reviewed by the user.
                ids=[payload.get('id')] if action=='remove' else payload.get('ids')
                if (payload.get('confirmed') is not True or not isinstance(ids,list) or
                        not ids or not all(isinstance(x,str) for x in ids)):
                    raise ValueError('Review the jobs before removing them.')
                targets=set(ids)
                remove=set()
                for row in self.jobs:
                    if row['id'] not in targets or row.get('hiddenLibrary'):
                        continue
                    if row['status'] in ('failed','cancelled','queued'):
                        remove.add(row['id'])
                    elif row['status'] in ('stopping','rendering') and row['id']==payload.get('stopId')==self.current:
                        row.pop('pause',None)
                        row.update(status='stopping',message='Stopping before removal',removeAfterStop=True)
                        self.cancel.set()
                self.jobs[:]=[j for j in self.jobs if j['id'] not in remove]
                save(self.path,self.jobs)
                return {'ok':True,'removed':len(remove),'stopping':any(j.get('removeAfterStop') for j in self.jobs)}
            elif action in ('pause','resume'):
                self.paused=action=='pause'
                if self.paused and self.current:
                    row=self.find(self.current)
                    row.update(pause=True,status='stopping',message='Pausing after the last completed shot…')
                    self.cancel.set()
            else:
                job=self.find(payload['id'])
                if action=='first' and job['status']=='queued':
                    for row in self.jobs:row.pop('first',None)
                    job['first']=True
                elif action=='retry' and job['status'] in ('failed','cancelled'):
                    if self.file(job).exists():raise ValueError('Output already exists. Reuse the settings to make another copy.')
                    if sum(j['status'] in PENDING for j in self.jobs)>=10:raise ValueError('The queue is full.')
                    job.pop('pause',None)
                    job.pop('hiddenLibrary',None)
                    job.pop('_trash',None)
                    job.update(status='queued',message='Waiting to resume',progress=0)
                else:raise ValueError('This job can no longer be changed.')
            save(self.path,self.jobs)
        return {'ok':True}

    def run_engine(self):
        self.start_comfy=True
        self.gpu='Apple Metal' if self.runtime.backend()=='mps' else 'Local studio'
        self.ready=True
        try:
            if os.name=='nt' and shutil.which('nvidia-smi'):
                try:
                    res=subprocess.check_output(['nvidia-smi','--query-gpu=name,memory.total','--format=csv,noheader,nounits'],timeout=6,creationflags=pipeline.FLAGS)
                    name,vram=res.decode().splitlines()[0].split(',')
                    self.gpu=name.replace('NVIDIA GeForce ','')+'  ·  '+str(round(int(vram)/1024))+' GB'
                except Exception: pass
            self.worker()
        except Exception as e:
            self.error=str(e)
            self.ready=False
            traceback.print_exc()

    def ensure_engine(self):
        if self.process and self.process.poll() is None:
            if not self.reload_engine:return
            self.close_engine()
        self.reload_engine=False
        try:
            flags = getattr(subprocess,'CREATE_NO_WINDOW',0)
            env = os.environ.copy()
            for key in ('TEMP','TMP','HF_HOME','TORCH_HOME','CUDA_CACHE_PATH','TORCHINDUCTOR_CACHE_DIR'):
                folder = self.cache / key
                folder.mkdir(exist_ok=True)
                env[key]=str(folder)
            env.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',PYTHONUTF8='1')
            port = free_port()
            self.engine_url = 'http://127.0.0.1:'+str(port)
            runtime = self.root / 'runtime'
            cmd = [str(self.runtime.comfy_python()),'-s','ComfyUI/main.py',*self.models.comfy_args(),
                   '--listen','127.0.0.1','--port',str(port),'--disable-auto-launch',
                   '--disable-all-custom-nodes','--disable-api-nodes','--disable-metadata',
                   '--preview-method','none',
                   '--output-directory',str(self.cache/'ComfyOutputs'),
                   '--input-directory',str(self.cache/'ComfyInputs')]
            if self.runtime.backend()=='cpu':
                cmd.extend(['--cpu','--reserve-vram','1.5'])
            else:
                cmd.extend(constrained_gpu_args(runtime) or ['--reserve-vram','1.5'])
            for directory in ('ComfyOutputs','ComfyInputs'):
                (self.cache / directory).mkdir(exist_ok=True)
            with (self.data/'comfy.log').open('wb') as log:
                self.process = subprocess.Popen(cmd, cwd=runtime,env=env, stdout=log,
                                    stderr=subprocess.STDOUT,creationflags=flags)
            started=time.monotonic()
            while not self.stop.wait(1):
                if time.monotonic()-started>240:raise RuntimeError('Engine startup timed out. Check Data/comfy.log.')
                pipeline.checked(self.cancel.is_set)
                if self.process.poll() is not None:
                    raise RuntimeError('ComfyUI closed. Check Data\\comfy.log, then restart Video Gen.')
                if engine.health(self.engine_url):
                    stats = engine._Client(self.engine_url).request('/system_stats',timeout=4)
                    return
            raise engine.Cancelled('Stopped')
        except Exception:
            self.close_engine()
            raise

    def worker(self):
        while not self.stop.wait(.35):
            with self.lock:
                if self.paused or self.models.busy:continue
                pending=[row for row in reversed(self.jobs) if row['status']=='queued']
                j = next((row for row in pending if row.get('first')),pending[0] if pending else None)
                if not j:
                    continue
                self.current = j['id']
                self.cancel.clear()
                j.pop('first',None)
                j.update(status='rendering',progress=1,message='Preparing render',started=int(time.time()*1000))
                save(self.path,self.jobs)
            def progress(p,m):
                with self.lock:
                    if j['status']=='rendering':
                        j.update(progress=round(p),message=m)
            try:
                source = self.inputs / (j['id']+'.png') if j['image'] else None
                settings=j['settings']
                final=self.file(j)
                if final.exists():raise RuntimeError('A file already uses this output name.')
                needs_comfy=(settings['model'] in ('wan','h3','reference') or
                    (settings['model']=='music' and settings.get('musicOperation')!='remix') or
                    settings.get('method') in model_manager.HUNYUAN or settings.get('method')=='realesrgan' or
                    settings.get('operation') in ('generate','inpaint'))
                if self.start_comfy and needs_comfy:
                    progress(1,'Starting the local AI engine…')
                    self.ensure_engine()
                checkpoint=self.cache/'Checkpoints'/j['id']
                with tempfile.TemporaryDirectory(dir=self.cache) as tmp:
                    result=Path(tmp)/final.name
                    if settings['model'] in ('wan','h3'):
                        pipeline.generate_video(self.engine_url,settings,source,result,progress,self.cancel.is_set,self.cache,checkpoint)
                    elif settings['model']=='edit' and settings.get('method')=='realesrgan':
                        import video_ai
                        video_ai.generate(self,settings,result,progress,self.cancel.is_set)
                    else:
                        media.run(self,settings,result,progress,self.cancel.is_set)
                    pipeline.checked(self.cancel.is_set)
                    if not result.is_file() or not result.stat().st_size:
                        raise RuntimeError('No output file was returned.')
                    result.rename(final)
                if checkpoint.is_dir() and re.fullmatch('[0-9a-f]{24}',j['id']):
                    for entry in checkpoint.iterdir():
                        if re.fullmatch(r'(clip[0-9]+[.]mp4|bridge[0-9]+[.]png)',entry.name):
                            try:entry.unlink()
                            except OSError:pass
                poster = self.data / (j['id']+'.jpg')
                if final.suffix in ('.mp4','.png'):thumb(final,poster)
                changes = dict(status='done',progress=100,message='Saved',thumb=poster.exists())
                if final.suffix not in ('.glb','.srt'):
                    try: changes['media']=pipeline.probe(final)
                    except Exception: pass
            except Exception as exc:
                if self.cancel.is_set() or isinstance(exc,engine.Cancelled):
                    changes = dict(status='cancelled',message='Render stopped')
                else:
                    changes = dict(status='failed',message=str(exc)[:650] or 'Render failed. See Data\\comfy.log.')
                    traceback.print_exc()
            with self.lock:
                if j.pop('pause',False) and changes['status']=='cancelled' and not j.get('removeAfterStop'):
                    changes=dict(status='queued',message='Paused · unfinished operations restart on resume')
                drop=j.pop('removeAfterStop', False)
                j.update(**changes,finished=int(time.time()*1000))
                if drop and j['status'] in ('failed','cancelled'):
                    self.jobs.remove(j)
                self.current = None
                save(self.path,self.jobs)
            # Comfy's copies are temporary. Never remove files outside our own cache.
            for base,pattern in [('ComfyOutputs','VideoGen/*.*'),('ComfyInputs','vg_*.*')]:
                for f in (self.cache/base).glob(pattern):
                    if re.fullmatch(r'(?:vg_)?[0-9a-f]{32}(?:_[0-9]+_?)?\.(mp4|png|jpe?g|webp|mp3|wav|flac|glb)', f.name):
                        try:
                            f.unlink()
                        except OSError:
                            pass
            # Unload an idle model to return VRAM to games and other apps.
            pending=next((row for row in reversed(self.jobs) if row['status']=='queued'),None)
            if (self.engine_url or not self.start_comfy) and (not pending or pending['settings']['model']!=j['settings']['model']):
                try:
                    engine._Client(self.engine_url).request('/free',{'unload_models':True,'free_memory':True},timeout=5)
                except Exception:
                    pass

    def close(self):
        self.stop.set()
        self.models.cancel()
        self.close_engine()

    def close_engine(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()



class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass

    def headers_for(self,status,mime,n):
        self.send_response(status)
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(n))
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Cache-Control','no-store' if mime.startswith(('text/html','application/json')) else 'private, max-age=3600')
        self.send_header('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")

    def send(self,data,status=200,mime='application/json'):
        if isinstance(data,dict):
            data=json.dumps(data)
        if isinstance(data,str):
            data=data.encode()
        self.headers_for(status,mime,len(data))
        self.end_headers()
        self.wfile.write(data)

    def stream(self,path):
        length = path.stat().st_size
        a,b = 0,length-1
        requested = self.headers.get('Range')
        if requested:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)',requested)
            if not match or not any(match.groups()):
                return self.send_error(416)
            left,right = match.groups()
            if not left:
                a = max(0,length-int(right))
            else:
                a,b = int(left), min(b,int(right or b))
            if a>b:
                return self.send_error(416)
        self.headers_for(206 if requested else 200,pipeline.FORMATS[path.suffix],b-a+1)
        self.send_header('Accept-Ranges','bytes')
        if requested:
            self.send_header('Content-Range',f'bytes {a}-{b}/{length}')
        self.end_headers()
        with path.open('rb') as f:
            f.seek(a)
            while a<=b:
                block = f.read(min(b-a+1,512*1024))
                if not block: break
                self.wfile.write(block)
                a+=len(block)

    def allowed(self):
        return self.headers.get('Host')==self.server.host and self.headers.get('Sec-Fetch-Site','none') in ('same-origin','none')

    def do_GET(self):
        if not self.allowed():
            return self.send_error(403)
        route = urlsplit(self.path).path
        app = self.server.studio
        try:
            if route=='/':
                return self.send((STATIC/'index.html').read_text(encoding='utf-8').replace('__TOKEN__',TOKEN),200,'text/html; charset=utf-8')
            if route=='/api/state' and self.headers.get('X-Studio')==TOKEN:
                app.last_seen = time.monotonic()
                return self.send(app.state())
            if self.headers.get('X-Studio')==TOKEN:
                if route=='/api/models':return self.send(app.models.state())
                if route=='/api/fonts' or route.startswith('/api/fonts/'):
                    import fonts
                    if route=='/api/fonts':return self.send(fonts.catalog(app))
                    data,mime=fonts.content(app,route[len('/api/fonts/'):])
                    return self.send(data,200,mime)
                if route=='/api/speakers':
                    import creative
                    return self.send({'voices':creative.speakers()})
            if route=='/api/identity':
                return self.send({'app':'video-gen','version':3})
            if re.fullmatch(r'/((?:app|tools|mesh-viewer|models|creative|editor|shot-studio|shot-preview|timeline-media|audio-tools|workspace|cloud|speech|assistant|updates|connectors|tuning|trash|director|director-player|music-studio|vocal-studio|vocal-audio|swap-settings|swap-viewer|swap-studio|song-player|song-sections|studio-system|studio-kit)\.js|(?:style|tools|models|creative|editor|shot-studio|shot-preview|timeline-studio|workspace|tool-stage|cloud|assistant|updates|connectors|tuning|trash|director|director-player|director-launch|music-studio|vocal-studio|vocal-audio|swap-settings|swap-viewer|swap-studio|song-player|song-sections|songwriter|studio-system|studio-kit)\.css|(?:mark|director-art)\.svg|(?:abyss|halo|pulse|bloom)\.jpg)',route):
                content = {'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.jpg':'image/jpeg'}
                return self.send((STATIC/route[1:]).read_bytes(),200,content[Path(route).suffix])
            if re.fullmatch(r'/asset/[0-9a-f]{32}[.][a-z0-9]{2,4}',route):
                return self.stream(media.resolve(app,{'id':route[7:]},pipeline.IMG|pipeline.VID|pipeline.AUD))
            found = re.fullmatch(r'/(media|frame|poster)/([a-f0-9]{24})',route)
            if found:
                category,key = found.groups()
                j = app.find(key)
                if category=='media' and j['status']=='done':
                    return self.stream(app.file(j))
                if category=='frame' and j.get('image'):
                    return self.send((app.inputs/(key+'.png')).read_bytes(),200,'image/png')
                if category=='poster' and j.get('thumb'):
                    return self.send((app.data/(key+'.jpg')).read_bytes(),200,'image/jpeg')
            return self.send_error(404)
        except (ConnectionError,BrokenPipeError):
            return
        except (ValueError,FileNotFoundError):
            return self.send_error(404)

    def do_POST(self):
        route=urlsplit(self.path).path
        upload=route in ('/api/upload','/api/fonts','/api/project-import')
        if (not self.allowed() or self.headers.get('X-Studio')!=TOKEN or
            self.headers.get('Origin','http://'+self.server.host)!='http://'+self.server.host or
            self.headers.get_content_type()!=('application/octet-stream' if upload else 'application/json')):
            return self.send_error(403)
        app = self.server.studio
        try:
            size = int(self.headers.get('Content-Length',0))
            if upload:
                if app.updater.restarting:raise ValueError('Studio is restarting for an update.')
                if route=='/api/project-import':return self.send(portable.receive(app,self.rfile,size))
                name=parse_qs(urlsplit(self.path).query).get('name',[''])[0]
                if route=='/api/fonts':
                    import fonts
                    return self.send(fonts.upload(app,self.rfile,name,size))
                return self.send(media.upload(app,self.rfile,name,size))
            if not 0<size<=MAX_BODY:
                raise ValueError('Choose a frame under 20 MB.')
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload,dict):
                raise ValueError('Invalid request.')
            if app.updater.restarting:raise ValueError('Studio is restarting for an update.')
            if self.path=='/api/assistant':return self.send(app.assistant.handle(payload))
            if self.path=='/api/director':return self.send(director.handle(app,payload))
            if self.path=='/api/system':return self.send(studio_system.handle(app,payload))
            if self.path=='/api/project-export':return self.send(portable.export(app,payload))
            if self.path=='/api/projects':return self.send(app.projects.handle(payload))
            if self.path=='/api/trash':return self.send(trash.handle(app,payload,save))
            if self.path=='/api/plan':return self.send(app.projects.plan(app,payload))
            if self.path=='/api/queue':return self.send(app.queue(payload))
            if self.path=='/api/audio-tools':
                import rhythm
                return self.send(rhythm.analyze(app,payload))
            if self.path=='/api/focus':return self.send({'focused':desktop_host.focus(app)})
            if self.path=='/api/models':
                with app.lock:
                    if app.network.offline and payload.get('action') in ('install','import'):raise ValueError(studio_system.BLOCKED)
                    if payload.get('action') in ('import','scan','uninstall') and (
                            app.current or any(j['status'] in PENDING for j in app.jobs)
                            or app.projects.planner.locked()):
                        raise ValueError('Wait for planning to finish and finish or clear queued renders first.')
                    if app.current and payload.get('action') in ('install','save'):
                        raise ValueError('Finish or pause the current job before changing model files.')
                    return self.send(app.models.post(payload))
            if self.path=='/api/render':
                return self.send({'id':app.add(payload)})
            elif self.path=='/api/cancel':
                app.cancel_job(payload['id'])
            elif self.path=='/api/folder':
                folder=str(app.file(app.find(payload['id'])).parent if payload.get('id') else (app.root/'Exports' if payload.get('exports') is True else app.root))
                if os.name=='nt':os.startfile(folder)
                else:subprocess.Popen(['/usr/bin/open' if sys.platform=='darwin' else 'xdg-open',folder])
            elif self.path=='/api/quit':
                with app.lock:
                    if app.portable_lock.locked():raise ValueError('Wait for this project transfer to finish.')
                    if app.models.busy:raise ValueError('Wait for model setup or cancel it in Settings.')
                    if any(j['status'] in PENDING for j in app.jobs):
                        raise ValueError('Wait for your queue to finish or cancel the active jobs first.')
                    app.ready=False
                    app.stop.set()
                    if app.window:threading.Timer(.25,app.window.destroy).start()
            else:
                return self.send_error(404)
            self.send({'ok':True})
        except (KeyError,ValueError,TypeError,AttributeError,OSError,RuntimeError) as exc:
            self.send({'error':str(exc)[:250]},400)

class LocalServer(ThreadingHTTPServer):
    # The desktop webview opens parallel connections for scripts, scene stills and video ranges.
    request_queue_size = 32
    allow_reuse_address = False
    daemon_threads = True
    def __init__(self,studio,port=0):
        super().__init__(('127.0.0.1',port),Handler)
        self.host = '127.0.0.1:'+str(self.server_address[1])
        self.studio = studio
        self.timeout = .5

def reopen(data):
    import http.client
    port = int((data/'port.txt').read_text())
    url = 'http://127.0.0.1:'+str(port)
    client = engine._Client(url)
    info = client.request('/api/identity', timeout=3)
    if info.get('app')!='video-gen':
        return
    if info.get('version')==3 and '--desktop' in sys.argv:
        page = client.request('/',raw=True,timeout=3)
        match = re.search(rb'<meta name="studio" content="([0-9a-f]{48})"',page)
        if match:
            conn=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
            try:
                conn.request('POST','/api/focus',body=b'{}',headers={
                    'Content-Type':'application/json','X-Studio':match[1].decode('ascii')})
                with conn.getresponse() as response:
                    if response.status==200 and json.loads(response.read()).get('focused'):
                        return
            finally:conn.close()
    browse(url)

def main():
    data = ROOT/'Data'
    data.mkdir(exist_ok=True)
    if '--desktop' in sys.argv:
        sys.stdout=sys.stderr=(data/'desktop.log').open('a',encoding='utf-8',buffering=1)
    desktop_host.initialize_media(offline=(data/'offline-mode').exists())
    lock = (data/'studio.lock').open('a+b')
    if os.name=='nt':
        import msvcrt
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:
            reopen(data)
            return
    else:
        import fcntl
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            reopen(data)
            return
    if os.environ.get('VIDEOGEN_HEALTH'):
        def unresponsive():
            if os.environ.get('VIDEOGEN_HEALTH'):
                os._exit(2)
        watchdog=threading.Timer(130,unresponsive)
        watchdog.daemon=True
        watchdog.start()
    app=Studio()
    with LocalServer(app) as http:
        (data/'port.txt').write_text(str(http.server_address[1]))
        url = 'http://'+http.host+'/'
        print('Video Gen   '+url,flush=True)
        thread = threading.Thread(target=app.run_engine,daemon=True)
        thread.start()
        try:
            desktop_host.run(app,http,TOKEN,browse)
        except KeyboardInterrupt:
            pass
        finally:
            app.close()
            lock.close()

if __name__=='__main__':
    main()
