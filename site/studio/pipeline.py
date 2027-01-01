"""Offline video editing, continuation and beat-synced assembly."""
from __future__ import annotations
import json,math,os,subprocess,tempfile,shutil,uuid,time
from pathlib import Path
import engine

IMG={'.png','.jpg','.jpeg','.webp'}
VID={'.mp4','.mov','.webm','.mkv','.m4v','.avi'}
AUD={'.mp3','.wav','.flac','.m4a','.ogg','.aac'}
FLAGS=getattr(subprocess,'CREATE_NO_WINDOW',0)
NOEXT=['-protocol_whitelist','file,pipe']
ENC=['-c:v','h264_nvenc','-preset','p5','-rc','vbr','-cq','17','-b:v','0']
SOFT=['-c:v','libx264','-preset','veryfast','-crf','17']
OUT=['-pix_fmt','yuv420p','-movflags','+faststart','-map_metadata','-1']
AC=['-c:a','aac','-b:a','256k','-ar','48000']
FORMATS={'.mp4':'video/mp4','.png':'image/png','.mp3':'audio/mpeg','.glb':'model/gltf-binary',
         '.srt':'text/plain; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
         '.mov':'video/quicktime','.webm':'video/webm','.mkv':'video/x-matroska','.m4v':'video/mp4',
         '.avi':'video/x-msvideo','.wav':'audio/wav','.flac':'audio/flac','.m4a':'audio/mp4',
         '.aac':'audio/aac','.ogg':'audio/ogg'}
def app_path(tool):
    found=shutil.which(tool)
    if not found:
        raise RuntimeError(f'Install FFmpeg including {tool} and restart Video Gen.')
    return found
def checked(cancel):
    if cancel(): raise engine.Cancelled('Stopped')
def probe(file):
    fields='stream=codec_type,width,height,duration:stream_side_data=rotation:stream_tags=rotate:stream_disposition=attached_pic:format=duration'
    cmd=[app_path('ffprobe'),'-v','error',*NOEXT,'-show_entries',fields,'-of','json',str(file)]
    r=subprocess.run(cmd,capture_output=True,timeout=25,creationflags=FLAGS)
    if r.returncode: raise ValueError('This file could not be opened. Try a standard MP4, PNG or WAV file.')
    info=json.loads(r.stdout)
    st=info.get('streams',[])
    vid=next((s for s in st if s.get('codec_type')=='video' and not s.get('disposition',{}).get('attached_pic')),{})
    # Match FFmpeg's automatic orientation for phone clips. Prefer the actual
    # picture length so trailing audio padding doesn't add another scene.
    w,h=vid.get('width',0),vid.get('height',0)
    rotation=next((item['rotation'] for item in vid.get('side_data_list',[]) if 'rotation' in item),
                  vid.get('tags',{}).get('rotate',0))
    try:
        if abs(float(rotation)%180-90)<1: w,h=h,w
    except (TypeError,ValueError):
        pass
    dur=float(vid.get('duration') or info.get('format',{}).get('duration') or 0)
    return dict(width=w,height=h,duration=dur,
                audio=any(s.get('codec_type')=='audio' for s in st))

def convert(args,target,cancel,progress=None,seconds=None,encode=True):
    """Always transcode to a new file. Do not change the user's source."""
    checked(cancel)
    target=Path(target)
    for encoder in (([ENC,SOFT] if os.name=='nt' else [SOFT]) if encode else [[]]):
        cmd=[app_path('ffmpeg'),'-nostdin','-v','error','-y','-nostats','-progress','pipe:1',
             *map(str,args),*encoder,*(OUT if encode else []),str(target)]
        with tempfile.TemporaryFile() as errors,tempfile.TemporaryFile() as record:
            p=subprocess.Popen(cmd,stdin=subprocess.DEVNULL,stdout=record,stderr=errors,creationflags=FLAGS)
            try:
                while p.poll() is None:
                    checked(cancel)
                    time.sleep(.2)
            finally:
                if p.poll() is None:
                    p.kill()
                    p.wait()
            if p.returncode==0 and target.exists() and target.stat().st_size:
                if progress:progress(1.0)
                return
            errors.seek(0)
            reason=errors.read().decode(errors='replace')[-460:]
    raise RuntimeError('FFmpeg could not finish this export. '+reason)

def dims(export,ratio):
    w,h={'hd':(1920,1080),'uhd':(3840,2160),'720':(1280,720)}[export]
    return (h,w) if ratio=='tall' else (h,h) if ratio=='square' else (w,h)

def scale_filter(w,h,mode='fit',sharp=False):
    if mode=='fit':
        base=f'scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black'
    else:
        base=f'scale={w}:{h}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos,crop={w}:{h}'
    return base+',setsar=1'+(',unsharp=5:5:0.38:3:3:0' if sharp else '')

def upscale(source,target,s,update,cancel):
    info=probe(source)
    if not info['width']:raise ValueError('Choose a video to export.')
    ratio=s.get('ratio','auto')
    if ratio=='auto':
        a=info['width']/info['height']
        ratio='square' if .93<a<1.07 else 'tall' if a<1 else 'wide'
    w,h=dims(s['export'],ratio)
    mode=s.get('fit','fit')
    args=[*NOEXT,'-i',source,'-map','0:v:0','-map','0:a:0?','-vf',scale_filter(w,h,mode,True),*AC]
    update(5,'Scaling to %s × %s with Lanczos and sharpening'%(w,h))
    convert(args,target,cancel,encode=True)
    update(100,'Export complete')

def parts(duration,step):
    count=math.ceil(duration/step)
    return [duration//count+(1 if n<duration%count else 0) for n in range(count)]

def subprogress(update,start,extent,prefix=''):
    return lambda p,m:update(start+min(100,max(0,p))*extent/100,prefix+m)

def join(videos,tmp,dest,cancel):
    # Only generated ASCII names within our temporary directory are placed in this list.
    paths=tmp/'clips.ffconcat'
    paths.write_text('ffconcat version 1.0\n'+''.join(f"file '{f.name}'\n" for f in videos),encoding='ascii')
    convert(['-f','concat','-safe','1','-i',paths,'-map','0:v:0','-map','0:a:0?','-c','copy','-movflags','+faststart'],dest,cancel,encode=False)

def generate_video(base,s,source,target,update,cancel,cache,checkpoint=None):
    secs=s['duration']
    is_h3=s['model']=='h3'
    spans=parts(secs,5) if s.get('extend') else [secs]
    need_scale=s.get('export','original')!='original'
    if len(spans)==1 and not need_scale:
        return engine.generate(base,s,source,target,update,cancel)
    with tempfile.TemporaryDirectory(dir=cache) as directory:
        tmp=Path(directory)
        final=tmp/'source.mp4'
        start=source
        segments=[]
        prompts=[p.strip() for p in s.get('shots','').splitlines() if p.strip()]
        extent=88 if need_scale else 98
        for idx,d in enumerate(spans):
            checked(cancel)
            raw=tmp/f'raw{idx}.mp4'
            piece=tmp/f'clip{idx}.mp4'
            link=s.get('continuity','bridge')=='bridge'
            if idx and not link:
                start=source if s['continuity']=='first' else None
            if checkpoint and len(spans)>1:
                checkpoint.mkdir(parents=True,exist_ok=True)
                saved=checkpoint/piece.name
                bridge=checkpoint/f'bridge{idx}.png'
                if saved.exists() and (not link or idx==len(spans)-1 or bridge.exists()):
                    shutil.copyfile(saved,piece)
                    start=bridge
                    segments.append(piece)
                    update((idx+1)*extent/len(spans),f'Restored shot {idx+1} of {len(spans)}')
                    continue
            frames=(5+17*math.ceil((24*d-5)/17)) if is_h3 else d*24+1
            shot=s.copy()
            shot.update(frames=frames,duration=d,seed=(s['seed']+(0 if s.get('seedMode')=='locked' else idx))%(2**32))
            if prompts:shot['prompt']=s['prompt']+' '+prompts[min(idx,len(prompts)-1)]
            step=extent/len(spans)
            report=subprogress(update,idx*step,step*.95,f'Shot {idx+1} of {len(spans)} · ')
            engine.generate(base,shot,start,raw,report,cancel)
            if len(spans)==1:
                final=raw
                break
            # The first frame of the next shot is the frame after the end of the previous segment.
            if link and idx<len(spans)-1:
                start=tmp/f'bridge{idx}.png'
                convert(['-i',raw,'-vf',f'select=eq(n\\,{d*24})','-frames:v','1'],start,cancel,encode=False)
            args=['-i',raw,'-map','0:v:0','-t',str(d),'-r','24']
            if s.get('audio'):
                args+=['-map','0:a:0?','-af',f'apad,atrim=duration={d},afade=t=in:d=0.025,afade=t=out:st={d-.025}:d=0.025',*AC]
            convert(args,piece,cancel)
            if checkpoint:
                if link and idx<len(spans)-1:shutil.copyfile(start,bridge)
                pending=checkpoint/f'clip{idx}.part'
                shutil.copyfile(piece,pending)
                pending.replace(saved)
            raw.unlink()
            segments.append(piece)
        if segments:
            update(extent,'Joining shots')
            join(segments,tmp,final,cancel)
        if need_scale:
            upscale(final,target,dict(s,fit='fill'),subprogress(update,89,11),cancel)
        else:
            shutil.copyfile(final,target)

def estimate_grid(audio,bpm=0):
    """Infer a beat grid and phase from the strongest short-time energy changes."""
    import numpy as np
    p=subprocess.run([app_path('ffmpeg'),'-v','error','-nostdin',*NOEXT,'-i',str(audio),'-t','90','-vn','-ac','1','-ar','8000','-f','f32le','pipe:1'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=35,creationflags=FLAGS)
    x=np.frombuffer(p.stdout,dtype='<f4')
    if x.size<8000*2:return bpm or 120,0.
    x=x[:len(x)//80*80].reshape(-1,80)
    levels=np.sqrt((x*x).mean(axis=1))
    attacks=np.maximum(np.diff(levels),0)
    if np.max(attacks)<1e-6:return bpm or 120,0.
    if not bpm:
        vals=attacks-np.mean(attacks)
        lag=max(range(33,86),key=lambda j:float(vals[j:]@vals[:-j]))
        bpm=round(6000/lag)
    lag=6000/bpm
    phases=np.arange(len(attacks))%lag
    sums=np.bincount(phases.astype(int),weights=attacks)
    offset=(int(np.argmax(sums))+1)/100
    return bpm,offset

def montage(s,files,target,update,cancel,cache):
    audio=files['soundtrack'][0]
    visuals=files['visuals']
    meta=probe(audio)
    duration=meta['duration']
    if not meta['audio'] or not 0.5<=duration<=1800:
        raise ValueError('Use a soundtrack between half a second and 30 minutes.')
    w,h=dims(s['export'],s['ratio'])
    update(2,'Finding the beat')
    bpm,offset=estimate_grid(audio,s.get('bpm',0))
    seconds=60*s['beats']/bpm
    # Build one loop of the visuals at an integer frame count per cut. A long track is filled
    # with the loop. Avoid subframe drift by choosing the output timebase to fit the beat grid.
    per=round(seconds*30)
    fps=f'{per*bpm}/{60*s["beats"]}'
    sw,sh=dims('hd' if s['export']=='uhd' else s['export'],s['ratio'])
    with tempfile.TemporaryDirectory(dir=cache) as directory:
        tmp=Path(directory)
        pieces=[]
        for i,item in enumerate(visuals):
            update(4+65*i/len(visuals),f'Editing shot {i+1} of {len(visuals)} · {bpm} BPM')
            piece=tmp/f'part{i}.mp4'
            if item.suffix.lower() in IMG:
                vf=scale_filter(sw*2,sh*2,'fill')+f",zoompan=z='1+0.095*on/{per}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d={per}:s={sw}x{sh}:fps={fps}"
                args=[*NOEXT,'-i',item]
            else:
                vf=scale_filter(sw,sh,'fill')+',fps='+fps
                args=['-stream_loop','-1',*NOEXT,'-i',item]
            convert([*args,'-an','-vf',vf,'-frames:v',str(per)],piece,cancel)
            pieces.append(piece)
        update(70,'Syncing the clips to your song')
        loop=tmp/'loop.mp4'
        join(pieces,tmp,loop,cancel)
        vf=f'tpad=start_duration={offset:.4f}:start_mode=clone,'+scale_filter(w,h,'fill',s['export']=='uhd')
        if s['style']=='pulse':
            vf+=',format=yuv420p'
            graph='[0:v]'+vf+'[bg];[1:a]aformat=channel_layouts=mono,showwaves=s='+str(w)+'x'+str(h//7)+':mode=cline:colors=white@0.82:scale=sqrt:draw=full,format=rgba[wave];[bg][wave]overlay=0:H-h-48:shortest=0:eof_action=pass[out]'
            visual=['-filter_complex',graph,'-map','[out]']
        else:visual=['-vf',vf,'-map','0:v:0']
        convert(['-stream_loop','-1','-i',loop,*NOEXT,'-i',audio,*visual,'-map','1:a:0','-t',f'{duration:.5f}',*AC],target,cancel)
        update(100,'Music video saved')



def reference_graph(s,refs,video=None):
    import h3
    if len(refs)>9:
        raise ValueError('MiniMax H3 accepts up to nine reference pictures including the original.')
    graph=h3.build_graph({**s,'audio':False})
    graph['37']['inputs']['unet_name']='minimax_h3_ref2va_pruned_w6a8.safetensors'
    args=graph['55']['inputs']
    graph['55']['class_type']='MiniMaxH3ReferenceToVideo'
    args['ref_image_size']='match'
    for i,name in enumerate(refs):
        key=str(100+i)
        graph[key]=engine._node('LoadImage',image=name)
        args[f'ref_images.ref_image_{i}']=[key,0]
    if video:
        graph['85']=engine._node('LoadVideo',file=video)
        graph['86']=engine._node('GetVideoComponents',video=['85',0])
        args['ref_videos.ref_video_0']=['86',0]
    return graph

def replace_scene(base,s,source,refs,target,update,cancel,cache):
    """Reference-guided scene reconstruction, separate from the face-only tool."""
    import h3
    checked(cancel)
    if not refs:raise ValueError('Choose a photo or short clip of the replacement person.')
    meta=probe(source)
    still=source.suffix.lower() in IMG
    if not still and meta['duration']<0.25:raise ValueError('Use a video at least a quarter of a second long.')
    if meta['duration']>300:raise ValueError('Split this reference video into sections of five minutes or less.')
    if min(meta['width'],meta['height'])<32:raise ValueError('Choose a photo or video as the original.')
    # Match the source shape on H3's 32-pixel grid without cropping people at
    # the edges. Keep the same memory budget for portrait and landscape clips.
    width,height=meta['width'],meta['height']
    long_edge,short_edge=(864,480) if s['quality']=='standard' else (640,352)
    scale=min(long_edge/max(width,height),math.sqrt(long_edge*short_edge/(width*height)))
    w,h=(max(32,round(dim*scale/32)*32) for dim in (width,height))
    inputs=cache/'ComfyInputs'
    inputs.mkdir(exist_ok=True)
    staged=[]
    def stage(suffix):
        p=inputs/('vg_'+uuid.uuid4().hex+suffix)
        staged.append(p)
        return p
    try:
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            tmp=Path(directory)
            photos=[]
            if still:
                p=stage('.png')
                convert([*NOEXT,'-i',source,'-vf',scale_filter(w,h),'-frames:v','1'],p,cancel,encode=False)
                photos.append(p.name)
            for ref in refs:
                times=[0.]
                if ref.suffix.lower() in VID:
                    info=probe(ref)
                    length=info['duration']
                    if not info['width'] or length<.25:
                        raise ValueError('Choose a clear replacement video at least a quarter of a second long.')
                    times=[length*.2,length*.65]
                for seek in times:
                    p=stage('.png')
                    # Seeking to zero on standalone JPEGs can discard the only frame.
                    position=['-ss',str(seek)] if seek>0 else []
                    convert([*position,*NOEXT,'-i',ref,'-vf','scale=768:768:force_original_aspect_ratio=decrease','-frames:v','1'],p,cancel,encode=False)
                    photos.append(p.name)
            original='<Picture 1>' if still else '<Video 1>'
            names=' and '.join(f'<Picture {i+1}>' for i in range(int(still),len(photos)))
            prompt=f'Recreate {original} with the same framing and setting. {s["prompt"]}. Use {names} as identity and appearance references for the replacement. Preserve all other people, background, lighting, composition and camera motion.'
            total=1 if still else round(meta['duration']*h3.FPS)
            count=math.ceil(total/(4*h3.FPS))
            clips=[]
            for i in range(count):
                checked(cancel)
                start=i*total//count
                framecount=(i+1)*total//count-start
                frames=h3.snap_frames(max(22,framecount))
                raw=tmp/f'ref{i}.mp4'
                video=None
                if not still:
                    video=stage('.mp4')
                    # H3 truncates each video reference to the previous 17k+5
                    # boundary. Pad only the final source frame up to that grid.
                    vf=(f'fps={h3.FPS}:start_time=0,trim=end_frame={framecount},'
                        f'{scale_filter(w,h)},tpad=stop_mode=clone:stop={frames}')
                    convert(['-ss',f'{start/h3.FPS:.8f}',*NOEXT,'-i',source,
                             '-vf',vf,'-frames:v',str(frames),'-an'],video,cancel)
                guide=dict(s,width=w,height=h,frames=frames,prompt=prompt,seed=(s['seed']+i)%2**32)
                g=reference_graph(guide,photos,video.name if video else None)
                engine.generate(base,guide,None,raw,subprogress(update,i*92/count,92/count,f'Scene {i+1}/{count} · '),cancel,graph_override=g)
                if still:
                    convert(['-i',raw,'-frames:v','1'],target,cancel,encode=False)
                    update(100,'Picture saved')
                    return
                trimmed=tmp/f'cut{i}.mp4'
                convert(['-i',raw,'-frames:v',str(framecount),'-an'],trimmed,cancel)
                clips.append(trimmed)
                video.unlink(missing_ok=True)
                raw.unlink(missing_ok=True)
            update(94,'Restoring original soundtrack')
            joined=tmp/'joined.mp4'
            join(clips,tmp,joined,cancel)
            convert(['-i',joined,*NOEXT,'-i',source,'-map','0:v:0','-map','1:a:0?',
                     '-t',f'{total/h3.FPS:.8f}','-c:v','copy',*AC,
                     '-movflags','+faststart'],target,cancel,encode=False)
            update(100,'Video saved')
    finally:
        for f in staged:f.unlink(missing_ok=True)
