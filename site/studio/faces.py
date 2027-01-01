"""On-device face replacement for an authorized photo or video.

YuNet gives five facial landmarks. ArcFace selects one consistent person, then
INSwapper edits their face. Hair, clothes, body and background are not rebuilt.
The OpenCV YuNet weights use MIT. The InsightFace weights require a separate
license for uses beyond non-commercial research. No remote inference or training.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

import numpy as np

if __package__:
    from .engine import Cancelled
else:
    from engine import Cancelled

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = ROOT / 'Models'
PACKAGES = ROOT / 'Packages' / 'Faces'
MANIFEST = json.loads(Path(__file__).with_name('face-models.json').read_text(encoding='utf-8-sig'))
STILLS = {'.png', '.jpeg', '.jpg', '.webp', '.bmp', '.tif', '.tiff'}
# Standard ArcFace 112-pixel landmark reference coordinates, in image order.
# https://github.com/deepinsight/insightface/blob/master/python-package/insightface/utils/face_align.py
CROP = np.array([[38.2946,51.6963], [73.5318,51.5014], [56.0252,71.7366],
                 [41.5493,92.3655], [70.7299,92.2041]], dtype=np.float32)


def available():
    """Cheap startup check. The installer verifies SHA-256 before deployment."""
    return ((PACKAGES/'onnxruntime').is_dir() and (PACKAGES/'cv2').is_dir()
            and (PACKAGES/'onnx').is_dir()
            and all((WEIGHTS/item['path']).is_file() and
                    (WEIGHTS/item['path']).stat().st_size == item['size'] for item in MANIFEST))


def _check(cancelled):
    if cancelled():
        raise Cancelled('Face replacement cancelled.')


def _unit(v):
    v = np.asarray(v, dtype=np.float32).reshape(-1)
    length = float(np.linalg.norm(v))
    if not np.isfinite(length) or length < 1e-7:
        raise ValueError('The face is unclear. Use a sharper, front-facing reference.')
    return v / length


def _transform(xy, size):
    """Least-squares, orientation-preserving similarity from image points to model crop."""
    src = np.asarray(xy, dtype=np.float32)
    dst = CROP if size == 112 else (CROP + [8, 0]) * (size/128)
    p, q = src - src.mean(axis=0), dst - dst.mean(axis=0)
    denom = float(np.sum(p*p))
    if denom <= 1e-5:
        raise ValueError('The face is too small to align.')
    a = np.sum(p*q)/denom
    b = np.sum(p[:,0]*q[:,1] - p[:,1]*q[:,0])/denom
    rot = np.array([[a, -b], [b, a]], dtype=np.float32)
    return np.column_stack((rot, dst.mean(axis=0)-rot@src.mean(axis=0))).astype(np.float32)


def _image(path):
    from PIL import Image, ImageOps
    with Image.open(path, formats=('PNG', 'JPEG', 'WEBP', 'BMP', 'TIFF')) as im:
        if max(im.size) > 16384 or im.width*im.height > 60_000_000:
            raise ValueError('Resize the photo below 60 megapixels before editing it.')
        im = ImageOps.exif_transpose(im)
        alpha = im.convert('RGBA').getchannel('A') if 'A' in im.getbands() or 'transparency' in im.info else None
        return np.ascontiguousarray(np.asarray(im.convert('RGB'))[:,:,::-1]), alpha


def _read_video(path):
    import av
    # Files supplied in the app are local, never accept network playlists.
    media = av.open(str(path), mode='r', options={'protocol_whitelist':'file'})
    if media.format.name.split(',')[0] not in ('mov','matroska','avi','mpeg','mpegts','flv','asf','ogg'):
        media.close()
        raise ValueError('Choose an MP4, MOV, MKV, AVI or WebM video.')
    if not media.streams.video:
        media.close()
        raise ValueError('The file has no video track.')
    return media


def _frame(f):
    # PyAV reports display rotation in counter-clockwise degrees.
    a = f.to_ndarray(format='bgr24')
    r = round((getattr(f, 'rotation', 0) or 0) / 90) % 4
    return np.ascontiguousarray(np.rot90(a, r)) if r else a


def _reference_frames(path, cancelled):
    if path.suffix.lower() in STILLS:
        yield _image(path)[0]
        return
    with _read_video(path) as media:
        stream = media.streams.video[0]
        rate = float(stream.average_rate or 24)
        # Sample a short burst of poses. Never decode a whole feature as a reference.
        interval = max(1, round(rate/3))
        for i, f in enumerate(media.decode(stream)):
            _check(cancelled)
            if i >= interval*21:
                break
            if i % interval == 0:
                yield _frame(f)


@dataclass
class Face:
    points: np.ndarray
    identity: np.ndarray
    score: float


class Track:
    """Lock to the original identity, reject ambiguous frames and smooth minor jitter."""
    def __init__(self, anchor=None):
        self.anchor = anchor
        self.previous = None
        self.matched = 0

    def select(self, faces):
        chosen = None
        if faces:
            if self.anchor is None:
                if len(faces) > 1:
                    raise ValueError('Several people are visible. Add a single-person photo of the original face to select who to replace.')
                chosen = faces[0]
                self.anchor = chosen.identity.copy()
            else:
                scores = np.asarray([self.anchor @ f.identity for f in faces])
                best = int(scores.argmax())
                margin = float(scores[best]-np.partition(scores, -2)[-2]) if len(scores)>1 else 1.
                # Avoid switching identities during cuts or passing occlusions.
                if scores[best] >= .36 and margin >= .07:
                    chosen = faces[best]
        if chosen is None:
            self.previous = None
            return None
        xy = chosen.points.copy()
        if self.previous is not None:
            span = max(8., float(np.linalg.norm(xy[0]-xy[1])))
            motion = float(np.linalg.norm(xy-self.previous,axis=1).mean())/span
            mix = max(0., .55 - 5.5*motion)
            xy = (1-mix)*xy + mix*self.previous
        self.previous = xy
        self.matched += 1
        return xy


def _identity(references, model, cancelled):
    """Average only consistent, high confidence samples. No persistent face index."""
    samples = []
    for ref in references:
        _check(cancelled)
        group = []
        for frame in _reference_frames(Path(ref), cancelled):
            found = model.detect(frame)
            if len(found)>1:
                raise ValueError('Use a cropped reference with just one person in every shot.')
            if not found:
                continue
            face = found[0]
            if group and float(face.identity @ group[0].identity) < .35:
                continue
            group.append(face)
            if len(group)>=8:
                break
        if not group:
            raise ValueError('No clear face was found in a reference. Try a well-lit portrait or a short, close video.')
        avg = _unit(sum(f.identity*f.score for f in group))
        if samples and float(avg @ samples[0]) < .35:
            raise ValueError('The faces in the references do not match. Use images of one person.')
        samples.append(avg)
    return _unit(sum(samples))


class _Ort:
    def __init__(self, ort, path, gpu=True):
        self.ort = ort
        self.path = str(path)
        self.gpu = gpu and 'DmlExecutionProvider' in ort.get_available_providers()
        self.start()

    def start(self):
        options = self.ort.SessionOptions()
        options.enable_mem_pattern = False
        options.execution_mode = self.ort.ExecutionMode.ORT_SEQUENTIAL
        options.intra_op_num_threads = max(1,min(6,(os.cpu_count() or 4)//2))
        options.log_severity_level = 3
        providers = ['CPUExecutionProvider']
        if self.gpu:
            providers.insert(0, 'DmlExecutionProvider')
        try:
            self.session = self.ort.InferenceSession(self.path, sess_options=options, providers=providers)
            self.gpu = 'DmlExecutionProvider' in self.session.get_providers()
        except Exception:
            if not self.gpu:
                raise
            self.gpu = False
            self.start()

    def run(self, image, latent=None):
        inputs = {}
        for spec in self.session.get_inputs():
            array = image if len(spec.shape)==4 else latent
            if array is None:
                raise RuntimeError('Unexpected ONNX face model. Check the installed model set.')
            dtype = np.float16 if spec.type=='tensor(float16)' else np.float32
            inputs[spec.name] = np.ascontiguousarray(array,dtype=dtype)
        try:
            return self.session.run(None, inputs)[0].astype(np.float32)
        except Exception:
            if not self.gpu:
                raise
            self.gpu = False
            self.start()
            return self.run(image,latent)


def _tensor(frame):
    return np.ascontiguousarray(frame[:,:,::-1].transpose(2,0,1)[None],dtype=np.float32)


class Models:
    def __init__(self, cpu=False):
        if not available():
            raise RuntimeError('Install the Face models and Windows face packages, then reopen Video Gen.')
        if str(PACKAGES) not in sys.path:
            sys.path.insert(0, str(PACKAGES))
        try:
            import cv2
            import onnx
            import onnxruntime as ort
        except ImportError as exc:
            raise RuntimeError('The face runtime could not load. Run the face setup again. '+str(exc)) from exc
        self.cv = cv2
        weights = WEIGHTS/'Faces'
        self.detector = cv2.FaceDetectorYN.create(str(weights/'face_detection_yunet_2023mar.onnx'), '', (640,640), .76, .32, 1000)
        self.enc = _Ort(ort, weights/'arcface_w600k_r50.onnx', not cpu)
        path = weights/'inswapper_128_fp16.onnx'
        # The identity projection is stored in the model itself as an initializer.
        model = onnx.load(str(path),load_external_data=False)
        projection = next((z for z in reversed(model.graph.initializer) if list(z.dims)==[512,512]),None)
        if projection is None:
            raise RuntimeError('The face model is missing its identity projection.')
        self.matrix = onnx.numpy_helper.to_array(projection).astype(np.float32,copy=True)
        del projection, model
        self.swapper = _Ort(ort,path,not cpu)

    def detect(self, frame):
        cv = self.cv
        h,w = frame.shape[:2]
        scale = min(2., 1024./max(h,w))
        sw,sh = max(1,round(w*scale)),max(1,round(h*scale))
        resized = cv.resize(frame,(sw,sh),interpolation=cv.INTER_AREA if scale<1 else cv.INTER_LINEAR)
        # Pad to strides accepted by the ONNX graph. Retain aspect ratio.
        padded = cv.copyMakeBorder(resized,0,(-sh)%32,0,(-sw)%32,cv.BORDER_CONSTANT)
        self.detector.setInputSize((padded.shape[1],padded.shape[0]))
        rows = self.detector.detect(padded)[1]
        result = []
        if rows is None:
            return result
        if len(rows)>32:
            raise ValueError('Too many faces. Crop the source around the person to edit.')
        for row in rows:
            points = row[4:14].reshape(5,2) / scale
            if min(row[2:4])/scale < 28 or np.linalg.norm(points[0]-points[1]) < 9:
                continue
            crop = cv.warpAffine(frame,_transform(points,112),(112,112),flags=cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT_101)
            emb = _unit(self.enc.run((_tensor(crop)-127.5)/127.5))
            result.append(Face(points,emb,float(row[14])))
        return result

    def project(self, vec):
        return _unit(vec @ self.matrix)[None]

    def _predict(self, crop, latent):
        y = self.swapper.run(_tensor(crop)/255.,latent)[0]
        if not np.isfinite(y).all():
            raise RuntimeError('The model returned invalid face pixels. Try another reference or CPU mode.')
        return np.clip(y.transpose(1,2,0)[:,:,::-1]*255.,0,255)

    def swap(self, frame, points, latent, strength, fine):
        cv = self.cv
        # Interleave four subpixel grids on close-ups to retain more local detail.
        scale = 2 if fine and np.linalg.norm(points[1]-points[0])>42 else 1
        side = 128*scale
        M = _transform(points,side)
        crop = cv.warpAffine(frame,M,(side,side),flags=cv.INTER_CUBIC,borderMode=cv.BORDER_REFLECT_101)
        generated = np.empty(crop.shape,np.float32)
        for i in range(scale):
            for j in range(scale):
                generated[i::scale,j::scale] = self._predict(crop[i::scale,j::scale], latent)
        if scale==2:
            generated = cv.GaussianBlur(generated,(3,3),.65)
        # Feather a crop-space face oval, protecting most of the original hair.
        yy,xx = np.ogrid[:side,:side]
        d = ((xx/scale-64.)/47.)**2 + ((yy/scale-67.)/58.)**2
        alpha = np.clip((1.-d)/.44,0.,1.).astype(np.float32)
        alpha = alpha*alpha*(3.-2.*alpha)
        core = d < .53
        delta = crop[core].mean(axis=0)-generated[core].mean(axis=0)
        generated = np.clip(generated+np.clip(delta,-25.,25.)*.62,0.,255.).astype(np.float32)
        # Restrict compositing to the face ROI even when the source is 4K.
        inverse = cv.invertAffineTransform(M)
        corners = np.array([[0,0],[0,side],[side,side],[side,0]],np.float32)
        corners = corners@inverse[:,:2].T+inverse[:,2]
        left,top = np.maximum(np.floor(corners.min(axis=0)).astype(int)-1,0)
        right,bottom = np.minimum(np.ceil(corners.max(axis=0)).astype(int)+2, [frame.shape[1],frame.shape[0]])
        if right<=left or bottom<=top:
            return frame
        inverse[:,2]-=np.array([left,top])
        wh = (int(right-left),int(bottom-top))
        edited = cv.warpAffine(generated,inverse,wh,flags=cv.INTER_CUBIC)
        mask = cv.warpAffine(alpha,inverse,wh)[:,:,None]*strength
        result = frame.copy()
        roi = result[top:bottom,left:right]
        roi[:] = np.clip(roi*(1.-mask)+edited*mask+.5,0.,255.).astype(np.uint8)
        return result



def _mux(silent, original, outpath, offset, cancelled):
    exe = shutil.which('ffmpeg.exe') or shutil.which('ffmpeg')
    if not exe:
        raise RuntimeError('FFmpeg is needed to keep the original sound. Install it and restart the studio.')
    cmd = [exe,'-nostdin','-loglevel','error','-n','-i',str(silent),
           '-itsoffset',str(round(offset,6)),'-protocol_whitelist','file','-i',str(original),
           '-map','0:v:0','-map','1:a?','-map_metadata','-1','-c:v','copy',
           '-c:a','aac','-b:a','192k','-movflags','+faststart',str(outpath)]
    with tempfile.TemporaryFile() as log:
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=log,
                             creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as proc:
            while proc.poll() is None:
                if cancelled():
                    proc.terminate()
                    try:
                        proc.wait(5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                    raise Cancelled('Face replacement cancelled.')
                try:
                    proc.wait(.2)
                except subprocess.TimeoutExpired:
                    pass
            if proc.returncode:
                log.seek(0)
                raise RuntimeError('Could not preserve the original audio. '+log.read(350).decode(errors='replace'))


def _movie(path, silent, process, update, cancelled):
    import av
    with _read_video(path) as src, av.open(str(silent),'w',format='mp4',options={'movflags':'+faststart'}) as dest:
        stream = src.streams.video[0]
        if stream.width*stream.height > 35_000_000:
            raise ValueError('Choose a video no larger than 8K.')
        fps = stream.average_rate or stream.base_rate or Fraction(30,1)
        if not 1 <= float(fps) <= 240:
            raise ValueError('Choose a video between 1 and 240 frames per second.')
        fps = Fraction(fps).limit_denominator(1001)
        total = stream.frames or int((src.duration or 0)*float(fps)/av.time_base)
        out = None
        last = -1
        timebase = Fraction(1,90000)
        offset = 0.
        for index,f in enumerate(src.decode(stream)):
            _check(cancelled)
            frame = process(_frame(f))
            h,w = frame.shape[:2]
            if out is None:
                out = dest.add_stream('libx264',rate=fps)
                out.width = w+(w%2)
                out.height = h+(h%2)
                out.pix_fmt = 'yuv420p'
                out.codec_context.time_base = timebase
                out.time_base = timebase
                out.options = {'crf':'17','preset':'veryfast'}
                origin = f.time or 0.
                offset = (src.start_time or 0)/av.time_base-origin
            if h+(h%2) != out.height or w+(w%2)!=out.width:
                raise ValueError('The video changes dimensions. Export it at a single resolution before editing.')
            if h%2 or w%2:
                frame = np.pad(frame,((0,h%2),(0,w%2),(0,0)),mode='edge')
            edited = av.VideoFrame.from_ndarray(np.ascontiguousarray(frame),format='bgr24')
            edited.time_base = timebase
            stamp = f.time-origin if f.time is not None else index/float(fps)
            edited.pts = max(last+1,round(stamp/timebase))
            last = edited.pts
            for packet in out.encode(edited):
                dest.mux(packet)
            if index%3==0:
                pct = 12 + 83*min(1.,(index+1)/total) if total else 15
                update(pct,'Editing frame '+str(index+1)+(f' of {total}' if total else ''))
        if out is None:
            raise ValueError('No decodable video frames were found.')
        for packet in out.encode(None):
            dest.mux(packet)
        return bool(src.streams.audio),offset


def generate(base_url, settings, source_path, target, update, cancelled):
    """Edit local assets only. The caller resolves asset IDs to trusted paths."""
    from PIL import Image
    _check(cancelled)
    source,target = Path(source_path),Path(target)
    if target.exists():
        raise FileExistsError('The requested face edit already exists.')
    if not settings.get('reference'):
        raise ValueError('Add a photo or video of the replacement face.')
    photo = source.suffix.lower() in STILLS
    if target.suffix.lower() != ('.png' if photo else '.mp4'):
        raise ValueError('Use PNG for edited photos and MP4 for video.')
    strength = float(settings.get('strength',1.))
    if not .1 <= strength <= 1.:
        raise ValueError('Face blend must be between 0.1 and 1.0.')
    refs = [settings['reference'],*(settings.get('references') or [])]
    if len(refs)>12:
        raise ValueError('Choose at most 12 references of the same person.')
    update(1,'Loading local face models')
    model = Models(cpu=settings.get('cpu') is True)
    update(4,'Reading replacement face')
    latent = model.project(_identity(refs,model,cancelled))
    track = Track()
    if settings.get('match'):
        update(8,'Identifying the original face')
        track.anchor = _identity([settings['match']],model,cancelled)
    fine = settings.get('detail','normal') == 'fine'
    def process(frame):
        _check(cancelled)
        points = track.select(model.detect(frame))
        if points is None:
            return frame
        return model.swap(frame,points,latent,strength,fine)
    update(12,'Matching the original face')
    target.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='face-',dir=target.parent) as folder:
        ready = Path(folder)/target.name
        if photo:
            pixels, alpha = _image(source)
            output = Image.fromarray(process(pixels)[:,:,::-1].copy())
            if alpha is not None:
                output.putalpha(alpha)
            output.save(ready,format='PNG')
        else:
            silent = Path(folder)/'track-video.mp4'
            has_audio, offset = _movie(source,silent,process,update,cancelled)
        if track.matched == 0:
            raise ValueError('No matching face was visible. Use a closer, clearer shot of the original person.')
        if not photo:
            if has_audio:
                update(97,'Restoring the original audio')
                _mux(silent,source,ready,offset,cancelled)
            else:
                silent.rename(ready)
        _check(cancelled)
        ready.rename(target)
    update(100,'Edited photo saved' if photo else f'Video saved. Matched {track.matched} frames.')

