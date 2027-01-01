"""Typed local tool jobs and streaming media imports for Video Gen."""
from __future__ import annotations
import json, re, secrets, shutil
from pathlib import Path
import pipeline, music, voice
from model_manager import HUNYUAN, TRIPO
from pipeline import IMG, VID, AUD

# Permissions are scoped to opaque import identifiers and library items.
TOOLS={
    'edit':{'source':(VID,1,1)},
    'montage':{'soundtrack':(AUD,1,1),'visuals':(IMG|VID,1,32)},
    'music':{'source':(AUD,0,1)},
    'voice':{'source':(AUD,1,1),'reference':(AUD|VID,1,1),'backing':(AUD,0,1)},
    'faces':{'source':(IMG|VID,1,1),'reference':(IMG|VID,1,12),'match':(IMG|VID,0,1)},
    'reference':{'source':(IMG|VID,1,1),'reference':(IMG|VID,1,3)},
    'mesh':{'source':(IMG,1,1)}
}
FOLDERS={'.mp4':'Videos','.png':'Pictures','.mp3':'Music','.wav':'Music','.flac':'Music',
         '.glb':'Meshes','.srt':'Captions'}
def available(models):
    def installed(pack):
        files=json.loads(Path(__file__).with_name(pack+'-models.json').read_text(encoding='utf-8-sig'))
        return all((models/f['path']).is_file() and (models/f['path']).stat().st_size==f['size'] for f in files)
    try:
        import faces
        has_faces=faces.available()
    except ImportError:
        has_faces=False
    ff=bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))
    return dict(edit=ff,montage=ff,music=installed('music'),voice=ff and voice.ready(),
                faces=has_faces and ff,mesh=True,hunyuan=installed('mesh'),reference=ff and installed('reference'))

def upload(app,stream,name,size):
    name=Path(name).name[:200]
    ext=Path(name).suffix.lower()
    if ext not in IMG|VID|AUD:raise ValueError('Choose a supported photo, video or audio recording.')
    limit=64*1024**2 if ext in IMG else 2*1024**3
    if not 0<size<=limit:raise ValueError('Choose an image up to 64 MB or a recording up to 2 GB.')
    if shutil.disk_usage(app.root).free<size+2*1024**3:raise ValueError('There is not enough free space for this import.')
    key=secrets.token_hex(16)+ext
    dest=app.inputs/'Assets'/key
    dest.parent.mkdir(exist_ok=True)
    tmp=dest.with_suffix('.part')
    try:
        with tmp.open('xb') as out:
            while size:
                data=stream.read(min(size,1024*1024))
                if not data:raise ValueError('Import interrupted. Please choose that file again.')
                out.write(data)
                size-=len(data)
        tmp.replace(dest)
        return dict(id=key,name=name)
    finally:
        tmp.unlink(missing_ok=True)

def resolve(app,asset,extensions):
    ident=asset['id']
    if re.fullmatch(r'job\.[0-9a-f]{24}',ident):
        job=app.find(ident[4:])
        if job['status']!='done':raise ValueError('Choose a completed item.')
        p=app.file(job)
    elif re.fullmatch(r'[0-9a-f]{32}\.[a-z0-9]{2,4}',ident):
        p=app.inputs/'Assets'/ident
    else:
        raise ValueError('Please reselect the original file.')
    if p.suffix not in extensions:raise ValueError('This file type cannot be used in this field.')
    if not p.is_file():raise ValueError('This file moved. Choose the original again.')
    return p

def files(app,s):
    out={}
    for role,(extensions,low,high) in TOOLS[s['model']].items():
        batch=s['assets'].get(role,[])
        if not isinstance(batch,list) or not low<=len(batch)<=high:
            raise ValueError(f'Choose between {low} and {high} files for {role}.')
        out[role]=[resolve(app,a,extensions) for a in batch]
    return out

def settings(app,p):
    k=p['model']
    if k=='music':
        import music_studio
        return music_studio.settings(app,p)
    if k=='editor':
        import editor
        if 'autoCaption' in p:
            import timeline_speech
            return timeline_speech.settings(app,p)
        return editor.settings(app,p)
    if k in ('image','narrate'):
        import creative
        return creative.settings(app,p)
    if k not in TOOLS:raise ValueError('Choose a studio tool.')
    def choice(name,default,opts):
        x=p.get(name,default)
        if x not in opts:raise ValueError('Check the '+name+' field.')
        return x
    def number(name,default,lo,hi):
        x=p.get(name,default)
        if type(x)!=int or not lo<=x<=hi:raise ValueError(f'Choose a {name} between {lo} and {hi}.')
        return x
    def seed():
        return secrets.randbits(32) if p.get('seed') is None else number('seed',0,0,2**32-1)
    s=dict(model=k)
    s['assets']={}
    for role,(_,_,high) in TOOLS[k].items():
        group=p.get('assets',{}).get(role,[])
        if not isinstance(group,list) or len(group)>high:raise ValueError(f'Choose at most {high} files for {role}.')
        s['assets'][role]=[dict(id=a['id'],name=Path(a['name']).name[:200]) for a in group]
    f=files(app,s)
    ext='.mp4'
    if k!='music':
        s['prompt']=s['assets']['soundtrack' if k=='montage' else 'source'][0]['name']
    if k in ('edit','montage'):
        s.update(export=choice('export','hd',('720','hd','uhd')),
                 ratio=choice('ratio','auto' if k=='edit' else 'wide',['wide','tall','square']+(['auto'] if k=='edit' else [])))
        if k=='edit':
            s['fit']=choice('fit','fit',('fit','fill'))
        else:
            s.update(bpm=number('bpm',0,0,240),beats=choice('beats',4,(1,2,4,8,16)),style=choice('style','clean',('clean','pulse')))
            if 0<s['bpm']<30:raise ValueError('Leave tempo at 0 for automatic or choose 30 to 240 BPM.')
            if 'director' in p:
                import director
                director.configure(s,p)
    if k in ('music','voice'):
        ext='.mp3'
        if k=='voice':
            s.update(seed=seed(),authorized=voice.authorize(p),format=choice('format','mp3',('mp3','wav','flac')))
            ext='.'+s['format']
    if k in ('faces','reference'):
        if f['source'][0].suffix in IMG:ext='.png'
        if k=='faces':
            strength=float(p.get('strength',1))
            if not .6<=strength<=1:raise ValueError('Face blend should range from 60 to 100%.')
            s.update(strength=strength,detail=choice('detail','normal',('normal','fine')),cpu=p.get('cpu') is True)
        else:
            prompt=p.get('prompt','').strip()
            if not 1<=len(prompt)<=1800:raise ValueError('Describe who to replace in up to 1,800 characters.')
            s.update(prompt=prompt,quality=choice('quality','draft',('draft','standard')),
                    seed=seed(),steps=number('steps',20,8,40),cfg=5.0,audio=False)
    if k=='mesh':
        ext='.glb'
        s.update(method=choice('method','silhouette',('silhouette',*TRIPO,*HUNYUAN)),
                 layout=choice('layout','single',('single','pair','triple','grid','strip')),
                 detail=choice('detail','standard',('draft','standard','high')),seed=seed())
        s['views']=p.get('views','').strip().lower()
        if s['views']:
            views=[v.strip() for v in s['views'].split(',')]
            if len(views)!={'single':1,'pair':2,'triple':3,'grid':4,'strip':4}[s['layout']] or 'front' not in views or len(set(views))!=len(views) or set(views)-{'front','back','left','right'}:
                raise ValueError('List one view per panel, including front. Use front, left, back or right once each.')
        if s['method'] in HUNYUAN:
            if s['method']!='hunyuan' and s['layout']!='single':
                raise ValueError('Use one front view or choose Hunyuan3D 2 MV for model sheets.')
            if not app.available.get(s['method']):
                raise ValueError('Install '+HUNYUAN[s['method']].name+' in Models or choose the built-in option.')
        if s['method'] in TRIPO:
            if s['layout']!='single':
                raise ValueError('Tripo needs one cutout. For sheets select Built-in or Hunyuan3D 2 MV.')
            if not app.available.get(s['method']):
                raise ValueError('Install '+TRIPO[s['method']].name+' in Models or choose the built-in option.')
        if s['method']=='silhouette' or s['method'] in TRIPO:
            s.update(texture=s['method']=='silhouette' and p.get('texture') in (True,'true'),
                     finish=choice('finish','matte',('matte','metal','gloss')),
                     rig=choice('rig','none',('none','spine')),
                     motion=choice('motion','still',('still','turn','sway')))
            if s['motion']=='sway':s['rig']='spine'
    return s,ext

def run(app,s,target,report,cancel):
    k=s['model']
    if k=='music':
        import music_studio
        return music_studio.generate(app,s,target,report,cancel)
    if k=='editor':
        import editor
        if 'autoCaption' in s:
            import timeline_speech
            return timeline_speech.generate(app,s,target,report,cancel)
        return editor.generate(app,s,target,report,cancel)
    if k in ('image','narrate'):
        import creative
        return creative.generate(app,s,target,report,cancel)
    f=files(app,s)
    src=next(iter(f.get('source',[])),None)
    base=app.engine_url
    if k=='edit':return pipeline.upscale(src,target,s,report,cancel)
    if k=='montage':
        if 'director' in s:
            import director
            return director.compose(s,f,target,report,cancel,app.cache)
        return pipeline.montage(s,f,target,report,cancel,app.cache)
    if k=='reference':return pipeline.replace_scene(base,s,src,f['reference'],target,report,cancel,app.cache)
    if k=='voice':
        voice.authorize(s)
        worker=voice
        s=dict(s,reference=f['reference'][0],backing=next(iter(f['backing']),None))
    elif k=='faces':
        import faces as worker
        s=dict(s,reference=f['reference'][0],references=f['reference'][1:],match=next(iter(f['match']),None))
    elif k=='mesh':
        import mesh as worker
        if s.get('method') in TRIPO:
            return worker.generate_tripo(app,s,src,target,report,cancel)
    else:raise ValueError('Unknown tool.')
    return worker.generate(base,s,src,target,report,cancel)
