"""Local shot planning and frame-accurate assembly for Music Video Director."""
from __future__ import annotations

import math
from pathlib import Path
import re
import secrets
import shutil
import stat
import tempfile

import media
import pipeline
import rhythm
from model_manager import PLANNERS

STYLES = {
    'neon': 'Neon color palette with electric magenta and cyan, luminous reflections and deep shadows',
    'mono': 'Monochrome black and white photography, silver highlights and deep blacks',
    'cinema': 'Cinematic realism, layered depth, soft film grain and amber rim light',
    'performance': 'Live stage performance, concert lighting and handheld close-ups',
    'narrative': 'Narrative short film, recurring locations and motivated camera movement',
    'dream': 'Surreal dreamscape, floating objects and luminous atmospheric color',
    'animation': 'Hand-drawn animation with expressive shapes and painted backgrounds',
    'abstract': 'Abstract rhythmic light sculpture, glossy textures and bold geometry',
}
MOVES = (
    'Wide establishing view, slowly revealing the setting',
    'Tracking shot moving alongside the main subject',
    'Close detail, a subtle change in focus reveals a clue',
    'Overhead crane move tracing intersecting paths',
    'Low-angle orbit around the subject in motion',
    'A still portrait, wind moves the foreground',
)
PRESETS = {
    'story': MOVES + ('Slow pullback to a final silhouette',),
    'concert': (
        'Wide view from backstage as the lights rise through haze',
        'Handheld close-up on the performer taking the stage',
        'Macro detail of hands playing an instrument',
        'Fast lateral follow shot in silhouette across the stage',
        'Reverse angle, the audience moving together in the lights',
        'Crane up over the crowd as the stage falls dark',
    ),
    'travel': (
        'Aerial at dawn, reveal a route extending into the distance',
        'Low trailing shot, foreground streaks past the traveling subject',
        'Reflection in a window, the landscape changes behind it',
        'Wide lateral track across an open horizon',
        'Close portrait, wind and passing light on the face',
        'Wide stationary shot as the traveler disappears at dusk',
    ),
    'visualizer': (
        'Macro view of a single luminous motif suspended in darkness',
        'Push in as the motif breaks into particles',
        'Symmetrical overhead view of a pulsing radial pattern',
        'Orbit a spiraling sculpture as it reaches full brightness',
        'Pull back through repeated geometric forms',
        'All light converges back into the original isolated motif',
    ),
}


def _text(request, field, limit):
    value = request.get(field, '')
    if not isinstance(value, str) or len(value) > limit or '\0' in value:
        raise ValueError('Check the ' + field + ' field.')
    return value.strip()


def _number(value, lo, hi, name):
    if type(value) not in (int, float) or not lo <= value <= hi:
        raise ValueError(f'Choose {name} between {lo} and {hi}.')
    return value


def _analyze(app, req):
    song = req.get('song')
    bpm = req.get('bpm', 0)
    if type(bpm) not in (int, float) or bpm != 0:
        _number(bpm, 30, 240, 'a tempo')
    selected, offset, levels = 'manual' if bpm else 'estimate', 0, None
    if song is None:
        duration = _number(req.get('duration', 30), 10, 300, 'a song length')
    else:
        if not isinstance(song, dict) or not isinstance(song.get('id'), str):
            raise ValueError('Choose an imported track or a song in Library.')
        source = media.resolve(app, song, media.AUD)
        meta = pipeline.probe(source)
        if not meta['audio']:
            raise ValueError('This file contains no soundtrack.')
        duration = _number(meta['duration'], 1, 301, 'a track length in seconds')
        try:
            levels = rhythm._levels(source, 0, duration)
            if not bpm:
                beat = rhythm._beats(levels, 1)
                bpm, offset, selected = beat['bpm'], beat['offset'], 'detected'
        except (ImportError, ValueError, RuntimeError, OSError):
            pass  # A quiet intro or missing optional analysis library is not a failed plan.
    return dict(duration=round(duration, 3), bpm=bpm or 120, offset=offset, tempoSource=selected), levels


def _sections(text):
    phrases, section = [], 'Verse'
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        tag = re.match(r'^\[([^\]]{1,45})\]\s*', line)
        if tag:
            section, line = tag[1], line[tag.end():]
        if line:
            phrases.append((section, line))
    return phrases


def _scenes(analysis, count, concept, lyrics, levels, preset):
    duration, offset = analysis['duration'], analysis['offset']
    beat = 60 / analysis['bpm']
    cuts = [0.]
    for i in range(1, count):
        # Snap to beats when possible and keep enough room for short sections.
        ideal = duration * i / count
        snapped = offset + round((ideal - offset) / beat) * beat
        point = snapped if abs(snapped - ideal) <= duration / count * .42 else ideal
        cuts.append(round(max(cuts[-1] + .2, min(point, duration - .2 * (count-i))), 3))
    cuts.append(duration)
    words = _sections(lyrics)
    plan = []
    for i, (start, end) in enumerate(zip(cuts, cuts[1:])):
        section = 'Intro' if i == 0 else 'Outro' if i == count-1 else 'Hook' if i % 3 == 2 else 'Verse'
        cue = ''
        if words:
            at = i * len(words) // count
            stop = max(at+1, (i+1) * len(words) // count)
            section = words[at][0]
            cue = ' / '.join(row[1] for row in words[at:stop])[:500]
        energy = 0
        if levels is not None and len(levels):
            fragment = levels[int(start*100):int(end*100)]
            if len(fragment):
                energy = min(100, int(100*float(fragment.mean())/max(.0001, float(levels.max()))))
        moves = PRESETS[preset]
        move = moves[0] if i == 0 else moves[-1] if i == count-1 else moves[1 + (i-1) % (len(moves)-2)]
        scene = f'{move}. {concept}'
        if cue:
            scene += '. Visual motif inspired by ' + cue[:140]
        plan.append(dict(at=start, seconds=round(end-start, 3), section=section, cue=cue,
                         prompt=scene[:1200], energy=energy))
    return plan


def _cue(app, request):
    """Write one scene's audio for manual transfer. No provider or upload here."""
    if request.get('confirmed') is not True:
        raise ValueError('Review the requested audio clip before exporting.')
    item = request.get('source')
    if not isinstance(item, dict) or not isinstance(item.get('id'), str):
        raise ValueError('Choose a local recording.')
    source = media.resolve(app, item, media.AUD)
    at = _number(request.get('at'), 0, 301, 'a start time')
    length = _number(request.get('seconds'), .1, 30, 'a scene length')
    meta = pipeline.probe(source)
    if not meta['audio'] or at+length > meta['duration']+.035:
        raise ValueError('Use the full song or a matching full-length vocal stem.')
    directory = app.root / 'Exports'
    directory.mkdir(exist_ok=True)
    if (directory.is_symlink() or directory.resolve().parent != app.root.resolve()
            or getattr(directory.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError('Use an ordinary local Exports folder.')
    target = directory / ('scene-audio-' + secrets.token_hex(8) + '.wav')
    with tempfile.TemporaryDirectory(prefix='scene-audio-', dir=app.cache) as folder:
        tmp = Path(folder) / 'scene.wav'
        pipeline.convert([*pipeline.NOEXT, '-i', source, '-ss', f'{at:.4f}', '-t', f'{length:.4f}',
                          '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '48000',
                          '-c:a', 'pcm_s16le'], tmp, app.stop.is_set, encode=False)
        if abs(pipeline.probe(tmp)['duration'] - length) > .05:
            raise ValueError('Could not align this recording to the scene.')
        pipeline.checked(app.stop.is_set)
        with tmp.open('rb') as raw, target.open('xb') as dest:
            shutil.copyfileobj(raw, dest)
    return {'name': target.name}


def handle(app, request):
    action = request.get('action')
    if action == 'cue':
        return _cue(app, request)
    if action not in ('plan', 'analyze'):
        raise ValueError('Choose a Director operation.')
    analysis, levels = _analyze(app, request)
    if action == 'analyze':
        return analysis
    concept = _text(request, 'concept', 900)
    lyrics = _text(request, 'lyrics', 6000)
    style = _text(request, 'style', 25) or 'cinema'
    preset = _text(request, 'preset', 20) or 'story'
    planner = _text(request, 'planner', 30) or 'offline'
    count = request.get('scenes', 6)
    if type(count) is not int or not 1 <= count <= 24 or count*.25 > analysis['duration']:
        raise ValueError('Use 1 to 24 scenes and allow at least a quarter second per scene.')
    if not concept or style not in STYLES or preset not in PRESETS:
        raise ValueError('Describe your story and choose a visual style.')
    if planner != 'offline' and planner not in PLANNERS:
        raise ValueError('Choose a supported local planner.')
    shots = _scenes(analysis, count, concept, lyrics, levels, preset)
    method, warning = 'Offline storyboard', ''
    if planner != 'offline':
        try:
            structure = ' / '.join(PRESETS[preset])
            script = (f'Make {count} distinct music video shots. {STYLES[style]}. '
                      f'Move through this structure: {structure}. Story: {concept}\n{lyrics[:3800]}')
            result = app.projects.plan(app, dict(ai=True, planner=planner, script=script))
            generated = result['shots'][:count]
            if not generated:
                raise ValueError('No shots returned.')
            for i, shot in enumerate(generated):
                shots[i]['prompt'] = f"{shot['camera']}. {shot['text']}"[:1200]
            method = PLANNERS[planner].name + ' · ' + result.get('backend', 'local')
            if len(generated) < count:
                warning = f'Local AI supplied {len(generated)} shots. Offline planning filled the remaining scenes.'
        except (ImportError, ValueError, OSError, RuntimeError, MemoryError):
            warning = 'The selected local planner was unavailable. Review the offline storyboard instead.'
    return dict(**analysis, scenes=shots, method=method, warning=warning)


def configure(settings, payload):
    data = payload.get('director')
    if not isinstance(data, dict) or set(data) - {'lengths', 'title'}:
        raise ValueError('Check the Director edit.')
    lengths = data.get('lengths')
    if (not isinstance(lengths, list) or not 1 <= len(lengths) <= 24 or
            len(lengths) != len(settings['assets']['visuals'])):
        raise ValueError('Provide one scene length for each visual take.')
    seconds = [_number(n, .1, 301, 'a shot length') for n in lengths]
    if not 1 <= round(sum(seconds), 3) <= 301:
        raise ValueError('Director supports tracks up to five minutes.')
    settings['director'] = dict(lengths=seconds)
    settings['prompt'] = _text(data, 'title', 120) or 'Music video'


def compose(settings, files, target, report, cancelled, cache):
    """Cut at absolute frame boundaries, so fractional beats do not accumulate drift."""
    song = files['soundtrack'][0]
    meta = pipeline.probe(song)
    lengths = settings['director']['lengths']
    if not meta['audio'] or abs(meta['duration'] - sum(lengths)) > .1:
        raise ValueError('The song length changed. Refresh the storyboard timing.')
    width, height = pipeline.dims(settings['export'], settings['ratio'])
    with tempfile.TemporaryDirectory(prefix='director-', dir=cache) as folder:
        temp = Path(folder)
        pieces, elapsed, frame = [], 0, 0
        for i, (source, length) in enumerate(zip(files['visuals'], lengths)):
            pipeline.checked(cancelled)
            report(4 + int(82*i/len(lengths)), f'Cutting scene {i+1} of {len(lengths)}')
            elapsed += length
            end = round(elapsed*30) if i+1 < len(lengths) else math.ceil(meta['duration']*30)
            count, frame = max(1, end-frame), end
            path = temp / f'shot{i}.mp4'
            if source.suffix.lower() in pipeline.IMG:
                vf = pipeline.scale_filter(width, height, 'fill')
                vf += (f",zoompan=z='1+0.08*on/{count}':x='iw/2-iw/zoom/2':"
                       f"y='ih/2-ih/zoom/2':d={count}:s={width}x{height}:fps=30")
                args = [*pipeline.NOEXT, '-i', source]
            else:
                vf = pipeline.scale_filter(width, height, 'fill') + ',fps=30'
                args = ['-stream_loop', '-1', *pipeline.NOEXT, '-i', source]
            pipeline.convert([*args, '-an', '-vf', vf+',format=yuv420p,setsar=1', '-frames:v', count], path, cancelled)
            pieces.append(path)
        report(89, 'Joining the approved takes')
        movie = temp / 'picture.mp4'
        pipeline.join(pieces, temp, movie, cancelled)
        report(95, 'Mixing the soundtrack')
        pipeline.convert([*pipeline.NOEXT, '-i', movie, *pipeline.NOEXT, '-i', song, '-map', '0:v:0',
                          '-map', '1:a:0', '-c:v', 'copy', *pipeline.AC, '-t', f"{meta['duration']:.5f}",
                          '-movflags', '+faststart'], target, cancelled, encode=False)
