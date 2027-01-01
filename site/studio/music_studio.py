"""Local song arrangement, audio editing, stem separation and final delivery."""
from __future__ import annotations

import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave

import media
import music
import pipeline
from model_manager import CATALOG, MUSIC_MODELS, SPLEETER

SECTIONS = ('Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Hook', 'Bridge', 'Break', 'Solo', 'Outro')
VOICES = dict(auto='', female='female vocal', male='male vocal', duet='male and female duet',
              choir='choir', instrumental='instrumental')
DELIVERY = dict(auto='', soft='soft breathy', powerful='powerful', rap='rhythmic rap',
                spoken='spoken word', melodic='melodic', gritty='raspy')
# All filters are fixed or use range-checked numbers. No user-provided FFmpeg expressions.
EFFECTS = dict(clean='', warm='bass=g=2:f=140,treble=g=-1:f=8000',
               bright='highpass=f=40,treble=g=2.5:f=6000',
               space='aecho=0.85:0.88:72|140:0.19|0.09',
               punch='acompressor=threshold=0.16:ratio=3:attack=20:release=150:makeup=1.35')
LEVELS = dict(dry='', stream='loudnorm=I=-14:TP=-1.5:LRA=11', cinema='loudnorm=I=-23:TP=-2:LRA=15')
CODECS = dict(mp3=['-c:a', 'libmp3lame', '-b:a', '320k'],
              wav=['-c:a', 'pcm_s24le'], flac=['-c:a', 'flac', '-sample_fmt', 's32'])
INPUTS = dict(source=pipeline.AUD, reference=pipeline.AUD | pipeline.VID, backing=pipeline.AUD)
MASTER = ('eqLow', 'eqMid', 'eqHigh', 'reverb', 'compression')
CHANNELS = dict(vocals='lead', instrumental='bed', drums='drum', bass='bass', other='other')


def _choice(p, key, default, allowed):
    value = p.get(key, default)
    if not isinstance(value, str) or value not in allowed:
        raise ValueError(f'Check the {key} selection in Music.')
    return value


def _number(p, key, default, low, high, *, integer=False):
    value = p.get(key, default)
    if type(value) not in ((int,) if integer else (int, float)) or not low <= value <= high:
        raise ValueError(f'Choose {key} between {low} and {high}.')
    return value


def _sections(value):
    if not isinstance(value, list) or len(value) > 24:
        raise ValueError('Arrange up to 24 song sections.')
    result = []
    for row in value:
        if not isinstance(row, dict):
            raise ValueError('Check the arrangement.')
        words, direction = row.get('lyrics', ''), row.get('direction', '')
        if (not isinstance(words, str) or len(words) > 6000 or '\0' in words
                or not isinstance(direction, str) or len(direction) > 64
                or any(c in direction for c in '[]\r\n\0')):
            raise ValueError('Check the lyrics and section direction.')
        result.append(dict(type=_choice(row, 'type', 'Verse', SECTIONS), lyrics=words.strip(),
                           vocalStyle=_choice(row, 'vocalStyle', 'auto', VOICES),
                           delivery=_choice(row, 'delivery', 'auto', DELIVERY),
                           direction=direction.strip(), repeat=_number(row, 'repeat', 1, 1, 4, integer=True)))
    if sum(len(r['lyrics']) for r in result) > 6000:
        raise ValueError('Use up to 6,000 characters of lyrics.')
    return result


def arrangement(s):
    """ACE-Step uses one coherent performance with natural-language section hints."""
    prompt, lyrics = s['prompt'], s['lyrics']
    sections = s['sections'] if s['musicMode'] == 'advanced' else []
    vocal, style = s['vocalStyle'], s['delivery']
    if sections:
        blocks, chorus = [], ''
        singing = False
        for part in sections:
            words = part['lyrics']
            if part['type'] == 'Chorus':
                chorus = words = words or chorus
            if part['vocalStyle'] == 'instrumental' and words:
                raise ValueError('Remove the words from instrumental sections or choose a singing style.')
            singing |= bool(words)
            direction = [VOICES[part['vocalStyle']], DELIVERY[part['delivery']], part['direction']]
            if not words:
                direction = ['instrumental', part['direction']]
            hints = ', '.join(filter(None, direction))
            tag = part['type'] + (' - ' + hints if hints else '')
            blocks.extend([f'[{tag}]\n{words}'.strip()] * part['repeat'])
        lyrics = '\n\n'.join(blocks)
    else:
        singing = bool(lyrics and lyrics.lower() != '[instrumental]')
    if singing and vocal == 'instrumental':
        raise ValueError('Choose a vocal style for these lyrics or clear the words for an instrumental.')
    if singing:
        prompt = ', '.join(filter(None, [prompt, VOICES[vocal], DELIVERY[style]]))
    if len(lyrics) > 6000 or len(prompt) > 2400:
        raise ValueError('Shorten the style or repeated sections. Expanded lyrics must fit 6,000 characters.')
    return dict(s, lyrics=lyrics, prompt=prompt, noVocals=not singing)


def _separate(s):
    return bool(s['separator'] == 'spleeter4' or s['stem'] != 'mix' or s['assets']['reference'] or s['leadGain'] or s['bedGain']
                or s['leadPan'] or s['bedPan']
                or (s['assets']['backing'] and s['backingMode'] == 'replace'))


def _direct(s):
    return (s['musicOperation'] == 'generate' and s['format'] != 'wav' and not s['assets']['backing']
            and not _separate(s) and not s['masterGain'] and not s['fadeIn'] and not s['fadeOut']
            and s['effect'] == 'clean' and s['loudness'] == 'dry' and not any(s[k] for k in MASTER))


def settings(app, p):
    op = _choice(p, 'musicOperation', 'generate', ('generate', 'extend', 'replace', 'remix'))
    assets = p.get('assets', {})
    if not isinstance(assets, dict) or set(assets) - INPUTS.keys():
        raise ValueError('Choose Music audio inputs.')
    groups = {}
    for role, extensions in INPUTS.items():
        selected = assets.get(role, [])
        if not isinstance(selected, list) or len(selected) > 1:
            raise ValueError('Use one recording per audio input.')
        groups[role] = []
        for asset in selected:
            if not isinstance(asset, dict) or not isinstance(asset.get('name'), str):
                raise ValueError('Reselect this recording.')
            media.resolve(app, asset, extensions)
            groups[role].append(dict(id=asset['id'], name=Path(asset['name']).name[:200]))
    if op != 'generate' and not groups['source']:
        raise ValueError('Add the original track to edit or remix.')
    if op == 'remix':
        p = dict(p, prompt=p.get('prompt') or 'Mix · ' + groups['source'][0]['name'])
    s = music.settings(p)
    s.update(assets=groups, musicOperation=op,
             musicMode=_choice(p, 'musicMode', 'advanced' if p.get('sections') else 'simple', ('simple', 'advanced')),
             musicModel='edit' if op == 'remix' else _choice(p, 'musicModel', 'music', ('music', *MUSIC_MODELS)),
             format=_choice(p, 'format', 'mp3', CODECS),
             vocalStyle=_choice(p, 'vocalStyle', 'auto', VOICES),
             delivery=_choice(p, 'delivery', 'auto', DELIVERY),
             sections=_sections(p.get('sections', [])),
             separator=_choice(p, 'separator', 'mdx', ('mdx', 'spleeter4')),
             stem=_choice(p, 'stem', 'mix', ('mix', 'instrumental', *SPLEETER)),
             effect=_choice(p, 'effect', 'clean', EFFECTS),
             loudness=_choice(p, 'loudness', 'dry', LEVELS),
             backingMode=_choice(p, 'backingMode', 'layer', ('layer', 'replace')),
             regionStart=_number(p, 'regionStart', 0, 0, 1800),
             crossfade=_number(p, 'crossfade', 0.5, 0, 3),
             fadeIn=_number(p, 'fadeIn', 0, 0, 15), fadeOut=_number(p, 'fadeOut', 0, 0, 15),
             take=_number(p, 'take', 1, 1, 4, integer=True))
    for key in ('leadGain', 'bedGain', 'drumGain', 'bassGain', 'otherGain', 'backingGain', 'masterGain'):
        s[key] = _number(p, key, -6 if key == 'backingGain' else 0, -36, 12)
    for channel in (*CHANNELS.values(), 'backing'):
        s[channel+'Pan'] = _number(p, channel+'Pan', 0, -100, 100)
    for key in MASTER:
        low, high = (-12, 12) if key.startswith('eq') else (0, 100)
        s[key] = _number(p, key, 0, low, high)
    if s['separator'] == 'mdx' and (s['stem'] in ('drums','bass','other')
                                   or any(s[k] for k in ('drumGain','bassGain','otherGain','drumPan','bassPan','otherPan'))):
        raise ValueError('Choose Spleeter for separate drums, bass and instrument controls.')
    if op != 'remix':
        arrangement(s)
    if s['stem'] != 'mix' and groups['backing']:
        raise ValueError('Remove backing audio for an isolated stem export.')
    if s['stem'] not in ('mix', 'vocals') and groups['reference']:
        raise ValueError('Remove the singer for a stem without vocals.')
    if groups['reference']:
        import voice
        s['authorized'] = voice.authorize(p)
    required = [s['musicModel']]
    if not _direct(s):
        required.append('edit')
    if _separate(s):
        required.append(s['separator'])
    if groups['reference']:
        required.append('voice')
    for key in required:
        if not app.available.get(key):
            if key == 'edit':
                raise ValueError('Install FFmpeg and FFprobe to mix audio.')
            raise ValueError('Install ' + CATALOG[key].name + ' in Models first.')
    return s, '.' + s['format']


def _seconds(path):
    info = pipeline.probe(path)
    length = info['duration']
    if not info['audio'] or not math.isfinite(length) or not 0 < length <= 1800:
        raise ValueError('Choose audio up to 30 minutes long.')
    return length


def _inputs(*paths):
    return [arg for path in paths for arg in (*pipeline.NOEXT, '-i', path)]


def _encode(paths, graph, target, codec, cancel):
    args = [*_inputs(*paths), '-filter_complex', graph, '-map', '[out]', '-vn',
            '-map_metadata', '-1', '-ar', 48000, '-ac', 2, *CODECS[codec]]
    pipeline.convert(args, target, cancel, encode=False)


def _cut(original, generated, total, s, target, cancel):
    """Crossfade new audio into a copy. Only the selected span changes in replace mode."""
    start, length, fade = s['regionStart'], s['duration'], s['crossfade']
    extend = s['musicOperation'] == 'extend'
    a, b = (total, total) if extend else (start, min(total, start+length))
    fade = min(fade, a if extend else (b-a)/2)
    fmt = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS'
    lines = [f'[1:a:0]{fmt},apad,atrim=duration={length if extend else b-a}[part]']
    join = f'acrossfade=d={fade}:c1=tri:c2=tri' if fade else 'concat=n=2:v=0:a=1'
    previous = 'part'
    if a > 0:
        end = a if extend else a+fade
        lines.extend([f'[0:a:0]atrim=end={end},{fmt}[head]', f'[head][part]{join}[joined]'])
        previous = 'joined'
    if not extend and b < total - 0.01:
        lines.extend([f'[0:a:0]atrim=start={b-fade},{fmt}[tail]', f'[{previous}][tail]{join}[out]'])
    else:
        lines.append(f'[{previous}]anull[out]')
    _encode([original, generated], ';'.join(lines), target, 'flac', cancel)


def _parts(app, s, source, reference, backing, tmp, report, cancel):
    import creative
    mix = tmp/'original.wav'
    creative._decode(source, mix, 44100, 2, cancel)
    progress = pipeline.subprogress(report, 62, 17)
    part = s['stem']
    gains = dict(vocals=s['leadGain'])
    if s['separator'] == 'spleeter4':
        gains.update(drums=s['drumGain'], bass=s['bassGain'], other=s['otherGain'])
    else:
        gains['instrumental'] = s['bedGain']
    if backing and s['backingMode'] == 'replace':
        wanted = ['vocals']
    elif part == 'instrumental':
        wanted = [name for name in gains if name != 'vocals']
    else:
        wanted = list(gains) if part == 'mix' else [part]
    paths = {name: tmp/(name+'.wav') for name in wanted}
    if s['separator'] == 'spleeter4':
        import music_studio_stems
        music_studio_stems.split(app, mix, paths, progress, cancel)
    else:
        bed = tmp/'instrumental.wav'
        creative._isolate(app, mix, bed, 'instrumental', progress, cancel)
        if 'vocals' in paths:
            # MDX predicts the backing. Subtract it once to obtain the complementary vocal.
            _encode([mix, bed], '[1:a]volume=-1[neg];[0:a][neg]amix=inputs=2:normalize=0:duration=first[out]',
                    paths['vocals'], 'wav', cancel)
    if reference:
        import voice
        converted = tmp/'singer.wav'
        voice.generate(app.engine_url, dict(reference=reference, seed=s['seed'], authorized=voice.authorize(s)),
                       paths['vocals'], converted, pipeline.subprogress(report, 80, 13), cancel)
        paths['vocals'] = converted
    return [(path, gains[name], s[CHANNELS[name]+'Pan']) for name, path in paths.items()]


def _pan(value):
    """Narrow towards mono at the edge so a stereo part never loses its opposite channel."""
    if not value:
        return ''
    amount = abs(value)/100
    near, far = (0, 1) if value < 0 else (1, 0)
    return (f'pan=stereo|c{near}={1-amount/2:.6f}*c{near}+{amount/2:.6f}*c{far}'
            f'|c{far}={1-amount:.6f}*c{far},')


def _room(path, amount):
    """Deterministic stereo impulse with early reflections and a damped 1.25 s decay."""
    import numpy as np
    rng = np.random.default_rng(977)
    response = np.zeros((60000, 2))
    t = np.arange(len(response)-1440)/48000
    for i in range(2):
        noise = rng.standard_normal(len(t))
        tail = np.convolve(noise, [.12,.23,.3,.23,.12], mode='same') * np.exp(-5.6*t)
        response[1440:, i] = .65 * tail / np.linalg.norm(tail)
        response[700+i*120, i] = .21
        response[1160-i*97, i] = -.14
    response *= amount/100
    response[0,:] = 1 - .35*amount/100
    with wave.open(str(path), 'wb') as out:
        out.setparams((2, 2, 48000, 0, 'NONE', 'NONE'))
        out.writeframes(np.rint(response*32767).astype('<i2').tobytes())


def _mix(app, s, source, reference, backing, target, tmp, report, cancel):
    seconds = _seconds(source)
    tracks = _parts(app, s, source, reference, backing, tmp, report, cancel) if _separate(s) else [(source, 0, 0)]
    if backing:
        tracks.append((backing, s['backingGain'], s['backingPan']))
    report(94, 'Balancing and mastering the mix')
    lines = [f'[{i}:a:0]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,'
             f'volume={gain}dB,{_pan(pan)}apad,atrim=duration={seconds}[t{i}]' for i, (_, gain, pan) in enumerate(tracks)]
    paths = [track[0] for track in tracks]
    inputs = ''.join(f'[t{i}]' for i in range(len(tracks)))
    bus = f'{inputs}amix=inputs={len(tracks)}:normalize=0'
    effects = [EFFECTS[s['effect']]]
    for key, eq in [('eqLow','bass=f=120'), ('eqMid','equalizer=f=1500:t=q:w=1'), ('eqHigh','treble=f=8000')]:
        if s[key]:
            effects.append(f'{eq}:g={s[key]}')
    if s['compression']:
        amount = s['compression']/100
        effects.append(f'acompressor=threshold={.3*.1**amount}:ratio={1+7*amount}:attack=12:release=160:makeup={1+.6*amount}')
    if s['reverb']:
        room = tmp/'room.wav'
        _room(room, s['reverb'])
        lines.append(','.join([bus, *filter(None,effects)])+'[dry]')
        # FFmpeg 6 uses gtype while newer releases expose irnorm.
        options = subprocess.check_output([pipeline.app_path('ffmpeg'), '-hide_banner', '-h', 'filter=afir'],
            stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, timeout=8, creationflags=pipeline.FLAGS)
        norm = 'irnorm=-1' if b'irnorm' in options else 'gtype=none'
        bus = f'[dry][{len(paths)}:a:0]afir={norm}:irfmt=input'
        paths.append(room)
        effects = []
    effects.extend([f"volume={s['masterGain']}dB", LEVELS[s['loudness']]])
    if not LEVELS[s['loudness']] and (len(tracks) > 1 or s['masterGain'] > 0 or s['effect'] != 'clean'
                                    or any(s[k] for k in MASTER) or any(gain > 0 for _, gain, _ in tracks)):
        effects.append('alimiter=limit=0.95:level=0:latency=1')
    if s['fadeIn']:
        effects.append(f"afade=t=in:d={min(seconds,s['fadeIn'])}")
    if s['fadeOut']:
        fade = min(seconds, s['fadeOut'])
        effects.append(f'afade=t=out:st={seconds-fade}:d={fade}')
    effects.append(f'atrim=duration={seconds}')
    lines.append(bus + ',' + ','.join(filter(None, effects)) + '[out]')
    _encode(paths, ';'.join(lines), target, s['format'], cancel)


def generate(app, s, target, report, cancel):
    pipeline.checked(cancel)
    target = Path(target)
    if target.exists():
        raise FileExistsError('Choose a new song filename.')
    # Revalidate restored queue jobs before using any filter parameters or model IDs.
    s, ext = settings(app, s)
    if target.suffix.lower() != ext:
        raise ValueError('The Music output format changed. Queue a new render.')
    source, reference, backing = (media.resolve(app, s['assets'][k][0], extensions)
                                  if s['assets'][k] else None for k, extensions in INPUTS.items())
    op = s['musicOperation']
    if _direct(s):
        return music.generate(app.engine_url, arrangement(s), source, target, report, cancel)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='mix-') as folder:
        tmp = Path(folder)
        audio = source
        if op != 'remix':
            guide = source
            if op in ('extend', 'replace'):
                import creative
                length = _seconds(source)
                if op == 'replace' and s['regionStart']+s['duration'] > length + 0.01:
                    raise ValueError('The replacement interval must fit inside the original recording.')
                if op == 'extend' and length+s['duration'] > 1800:
                    raise ValueError('The extended track may be up to 30 minutes long.')
                start = s['regionStart'] if op == 'replace' else max(0, length-min(s['duration'], 30))
                guide = tmp/'guide.wav'
                creative._decode(source, guide, 48000, 2, cancel, f"atrim=start={start}:duration={s['duration']}")
            audio = tmp/'song.flac'
            music.generate(app.engine_url, arrangement(s), guide, audio, pipeline.subprogress(report, 0, 60), cancel)
            if op in ('extend', 'replace'):
                report(61, 'Crossfading the new section')
                joined = tmp/'joined.flac'
                _cut(source, audio, length, s, joined, cancel)
                audio = joined
        out = tmp/('master'+ext)
        _mix(app, s, audio, reference, backing, out, tmp, report, cancel)
        pipeline.checked(cancel)
        with out.open('rb') as src, target.open('xb') as dst:
            shutil.copyfileobj(src, dst, 1024**2)
        report(100, s['format'].upper() + ' saved')
