"""Local named projects, shared profiles, and on-device shot planning."""
from __future__ import annotations
import json
import os
from pathlib import Path
import re
import secrets
import stat
import tempfile
import threading
import time

from model_manager import PLANNERS


class Workspace:
    def __init__(self, data):
        self.base = data / 'Projects'
        self.base.mkdir(exist_ok=True)
        self.lock = threading.RLock()
        self.planner = threading.Lock()

    def _read(self, file, fallback):
        if not file.exists():
            return fallback
        try:
            return json.loads(file.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            raise ValueError('This project could not be read. Check Data/Projects.')

    def _write(self, file, value):
        body = json.dumps(value, ensure_ascii=False,allow_nan=False).encode()
        if len(body) > 16*1024**2:
            raise ValueError('Use smaller project notes or fewer profiles.')
        stream = tempfile.NamedTemporaryFile(dir=file.parent, delete=False)
        temp = Path(stream.name)
        try:
            with stream:
                stream.write(body)
            temp.replace(file)
        finally:
            temp.unlink(missing_ok=True)

    @staticmethod
    def _plain(path, directory=False):
        """Removal may touch only ordinary project records, never links or shared files."""
        try:
            info = path.lstat()
        except FileNotFoundError:
            return False
        ordinary = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
        if not ordinary or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError('Check Data/Projects for links or unexpected files before removing projects.')
        return True

    def _remove_projects(self, request, index_path):
        """Archive exactly the reviewed records under the same lock used by autosave."""
        ids = request.get('ids')
        if (request.keys() != {'action', 'confirmed', 'ids'} or request.get('confirmed') is not True
                or not isinstance(ids, list) or not ids
                or (request['action'] == 'delete' and len(ids) != 1)
                or not all(isinstance(key, str) and re.fullmatch('[a-f0-9]{24}', key) for key in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError('Review and confirm the projects to remove.')
        self._plain(self.base.parent, directory=True)
        self._plain(self.base, directory=True)
        self._plain(index_path)
        index = self._read(index_path, [])
        if not isinstance(index, list) or not all(isinstance(row, dict) and isinstance(row.get('id'), str)
                                                  for row in index):
            raise ValueError('Check the project index before removing projects.')
        reviewed = set(ids)
        removed = [row for row in index if row['id'] in reviewed]
        kept = [row for row in index if row['id'] not in reviewed]
        result = dict(ok=True, removed=len(removed), ids=[row['id'] for row in removed], projects=kept)
        if not removed:
            return result

        # Only indexed JSON filenames are eligible. Never follow assets in a draft or glob by prefix.
        records = []
        if len(set(result['ids'])) != len(removed):
            raise ValueError('The project index contains duplicate records.')
        for row in removed:
            key = row['id']
            versions = row.get('versions', [])
            if not isinstance(versions, list) or not all(type(v) is int and 0 <= v < 2**53 for v in versions):
                raise ValueError('Check the saved project versions before removing projects.')
            records.append(self.base / f'{key}.json')
            records.extend(self.base / f'{key}-{v}.json' for v in dict.fromkeys(versions))

        trash = self.base / 'Trash'
        if not self._plain(trash, directory=True):
            trash.mkdir(mode=0o700)
        batch = trash / f'{time.time_ns()}-{secrets.token_hex(8)}'
        batch.mkdir(mode=0o700)
        manifest = batch / index_path.name
        moved = []
        try:
            self._write(manifest, removed)
            for file in records:
                if self._plain(file):
                    archived = batch / file.name
                    file.rename(archived)
                    moved.append((file, archived))
            # Removing the index entries prevents any late save or snapshot from recreating a draft.
            self._write(index_path, kept)
        except Exception:
            for file, archived in reversed(moved):
                if self._plain(file):
                    raise ValueError('A project changed. Other copies are preserved in Data/Projects/Trash.')
                archived.rename(file)
            manifest.unlink(missing_ok=True)
            batch.rmdir()
            raise
        return result

    def handle(self, p):
        action = p.get('action')
        with self.lock:
            if action == 'profiles':
                kind = p.get('kind')
                if kind not in ('voice','character','brand'):
                    raise ValueError('Unknown profile type.')
                file = self.base / (kind+'.json')
                if 'items' in p:
                    if not isinstance(p['items'],list) or len(p['items'])>200:
                        raise ValueError('Use up to 200 profiles.')
                    self._write(file,p['items'])
                return dict(items=self._read(file,[]))
            index_path = self.base/'projects.json'
            if action in ('delete', 'clear'):
                return self._remove_projects(p, index_path)
            index = self._read(index_path,[])
            if action=='list':
                return {'projects':index}
            key = p.get('id')
            if action=='create':
                key = secrets.token_hex(12)
                if os.path.lexists(self.base / (key+'.json')) or any(row['id']==key for row in index):
                    raise ValueError('Cannot allocate project ID. Please try again.')
                index.insert(0,dict(id=key,name='',updated=0,versions=[]))
            record = next((x for x in index if x['id']==key),None)
            if not record or not re.fullmatch('[a-f0-9]{24}',key):
                raise ValueError('Project not found.')
            file = self.base / (key+'.json')
            if action=='get':
                version = p.get('version')
                if version is not None:
                    if not isinstance(version,int) or version not in record['versions']:
                        raise ValueError('Revision not found.')
                    file = self.base / f'{key}-{version}.json'
                draft = self._read(file,None)
                if draft is None: raise ValueError('Project file missing.')
                return dict(project=record,draft=draft)
            if action not in ('create','save','snapshot'):
                raise ValueError('Unknown project operation.')
            name=p.get('name',record['name']).strip()
            if not 1<=len(name)<=80 or not isinstance(p.get('draft'),dict):
                raise ValueError('Choose a name up to 80 characters.')
            now=int(time.time()*1000)
            self._write(file,p['draft'])
            if action=='snapshot':
                self._write(self.base/f'{key}-{now}.json',p['draft'])
                record['versions'].insert(0,now)
            record.update(name=name,updated=now)
            index.remove(record)
            try:
                self._write(index_path,[record,*index])
            except Exception:
                if action=='create':
                    file.unlink(missing_ok=True)
                raise
            return dict(project=record)

    def plan(self, app, p):
        text = p.get('script','').strip()
        if not 1<=len(text)<=6000:raise ValueError('Use a script of up to 6,000 characters.')
        if not p.get('ai'):
            lines = re.split(r'\n+|(?<=[.!?])\s+',text)
            lines=[line.strip() for line in lines if line.strip()]
            if len(lines)>60:
                raise ValueError('Use up to 60 sentences or scenes.')
            moves=['Wide establishing shot','Medium tracking shot','Detail close-up','Slow push in','Overhead view']
            return dict(shots=[dict(text=s,camera=moves[i%len(moves)]) for i,s in enumerate(lines)])
        key = p.get('planner', 'qwen')
        if not isinstance(key, str) or key not in PLANNERS:
            raise ValueError('Choose a supported storyboard planner.')
        pack = PLANNERS[key]
        if not app.available.get(key):
            raise ValueError(f'Install {pack.name} in Models to enable this planner.')
        if app.models.busy:
            raise ValueError('Finish model installation before planning shots.')
        if not self.planner.acquire(blocking=False): raise ValueError('A storyboard is already in progress.')
        try:
            import local_planner
            from transformers import AutoTokenizer
            with app.models.reader():
                config = next(f.path for f in pack.files if f.path.endswith('/config.json'))
                folder = app.models.find(config).parent
                if (folder / 'adapter_config.json').exists():
                    raise ValueError('Unexpected model adapter. Choose a clean model folder.')
                directory = str(folder)
                tokenizer=AutoTokenizer.from_pretrained(directory,local_files_only=True,trust_remote_code=False)
                messages=[{'role':'system','content':'Write a concise film shot list for the script. Use one line per shot with the camera movement, then |, then a concrete visual description. No headings, numbering, explanations or markdown. Use 3 to 12 shots.'},
                          {'role':'user','content':text}]
                prompt=tokenizer.apply_chat_template(messages, tokenize=False,add_generation_prompt=True,enable_thinking=False)
                data=tokenizer(prompt,return_tensors='pt',add_special_tokens=False)
                generated,backend=local_planner.generate(pack,directory,data,620,cancelled=app.stop.is_set,app=app)
                if generated is None or app.stop.is_set():
                    raise ValueError('Shot planning was cancelled.')
                raw=tokenizer.decode(generated,skip_special_tokens=True)
            shots=[]
            for line in raw.strip().splitlines():
                camera,sep,scene=line.partition('|')
                if line.strip():
                    shots.append(dict(camera=camera.strip()[:100] if sep else 'Medium shot',text=(scene if sep else line).strip()[:700]))
            if not shots:raise ValueError('No shots returned. Use Split script instead.')
            return dict(shots=shots[:60],backend=backend)
        except MemoryError as exc:
            raise ValueError('Insufficient memory for this planner. Choose a smaller model.') from exc
        except (ImportError,RuntimeError,OSError) as exc:
            raise ValueError(f'Shot planning failed. Check {pack.name} or try a smaller model. '+str(exc)[:180]) from exc
        finally:
            self.planner.release()

