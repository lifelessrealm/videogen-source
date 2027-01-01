"""Local timeline analysis. Read only registered assets and return timings, never audio."""
import subprocess
import threading
import media
import pipeline as pipe

_analyzing = threading.BoundedSemaphore(1)


def _number(request, key, default, low, high):
    value = request.get(key, default)
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError('Check the ' + key + ' value.')
    return value


def _levels(source, start, duration):
    import numpy as np
    cmd = [pipe.app_path('ffmpeg'), '-nostdin', '-v', 'error', *pipe.NOEXT,
           '-ss', str(start), '-i', str(source), '-t', str(duration), '-map', '0:a:0',
           '-vn', '-sn', '-dn', '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1']
    try:
        decoded = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 timeout=100, creationflags=pipe.FLAGS)
    except subprocess.TimeoutExpired:
        raise ValueError('Audio analysis timed out. Try a shorter clip.') from None
    if decoded.returncode or len(decoded.stdout)<3200:
        raise ValueError('Choose a clip containing audio.')
    samples = np.frombuffer(decoded.stdout, dtype='<f4')
    frames = samples[:len(samples)//80*80].reshape(-1, 80)
    return np.sqrt(np.mean(np.square(np.nan_to_num(frames).clip(-1,1)), axis=1))


def _beats(levels, speed):
    import numpy as np
    if len(levels)<200:
        raise ValueError('Detect the beat on at least two seconds of music, or enter a tempo.')
    attack = np.maximum(np.diff(levels, prepend=0), 0)
    strongest = float(attack.max())
    if strongest < .0002:
        raise ValueError('No clear beats found. Enter the tempo in BPM.')
    # Autocorrelation from 70–180 BPM; refine the winning lag over longer intervals.
    v = attack - np.mean(attack)
    energy = float(v @ v)
    if energy<1e-8:
        raise ValueError('No clear beats found. Enter the tempo in BPM.')
    n = 1 << (len(v)*2-1).bit_length()
    spec = np.fft.rfft(v, n)
    ac = np.fft.irfft(spec*spec.conj(), n)[:len(v)]/energy
    coarse = max(range(33,86),key=lambda i:ac[i])
    if ac[coarse]<.035:
        raise ValueError('No steady pulse found. Enter the tempo in BPM.')
    multiple = min(12,len(v)//(coarse*2))
    lag = float(coarse)
    if multiple>1:
        lo = (coarse-1)*multiple
        fine = lo + int(ac[lo:(coarse+1)*multiple+1].argmax())
        if ac[fine]>.04:
            lag = fine/multiple
    bpm = round(6000/lag,1)
    phases = np.arange(len(attack)) % lag
    strength = np.bincount(phases.astype(int),weights=attack)
    phase = int(np.argmax(strength))
    if phase>=lag-1.2: phase=0
    return dict(bpm=round(bpm*speed,2),offset=round(phase/100/speed,3))


def _silences(levels, duration, speed, db, pause, padding):
    import numpy as np
    active = levels >= 10**(db/20)
    if not active.any():
        raise ValueError('The whole clip is below the threshold. Lower the threshold to keep quieter speech.')
    quiet = np.r_[False,~active,False]
    ranges = np.flatnonzero(quiet[:-1]!=quiet[1:]).reshape(-1,2)
    cuts=[]
    for a,b in ranges:
        left = a/100/speed
        right = min(b/100/speed,duration)
        if right-left < pause: continue
        left = 0 if a==0 else left+padding
        right = duration if right>=duration-.025 else right-padding
        if right-left>=.1:cuts.append([round(left,3),round(right,3)])
    return dict(cuts=cuts)


def analyze(app, request):
    if not _analyzing.acquire(blocking=False):
        raise ValueError('Wait for the current audio analysis to finish.')
    try:
        source=media.resolve(app,request,pipe.AUD|pipe.VID)
        duration=_number(request,'seconds',0,.1,1800)
        speed=_number(request,'speed',1,.25,4)
        start=_number(request,'trim',0,0,86400)
        if request.get('action')=='beat':
            return _beats(_levels(source,start,min(duration*speed,90)),speed)
        if request.get('action')!='silence':
            raise ValueError('Unknown audio analysis.')
        if duration*speed>1800:
            raise ValueError('Analyze at most 30 minutes of source audio at once.')
        threshold=_number(request,'threshold',-38,-65,-15)
        pause=_number(request,'pause',.6,.2,5)
        padding=_number(request,'padding',.1,0,.5)
        return _silences(_levels(source,start,duration*speed),duration,speed,threshold,pause,padding)
    finally:
        _analyzing.release()
