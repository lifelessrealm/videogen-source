"""Non-destructive timeline export. Only studio asset IDs can become FFmpeg inputs."""
from __future__ import annotations

import math
from pathlib import Path
import re
import shutil
import tempfile

import fonts
import media
import pipeline as pipe


TRANSITIONS = (
    'cut', 'fade', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
    'slideleft', 'slideright', 'slideup', 'slidedown', 'circleopen', 'circleclose',
    'fadeblack', 'fadewhite', 'smoothleft', 'smoothright', 'pixelize', 'radial', 'zoomin',
    'dissolve', 'hblur', 'fadegrays', 'diagtl', 'vertopen', 'rectcrop', 'hlslice', 'squeezeh', 'hlwind', 'wipetr',
)
LOOKS = {
    'none': '',
    'mono': 'hue=s=0',
    'warm': 'colorbalance=rm=.10:bm=-.08:rh=.06:bh=-.06',
    'cool': 'colorbalance=rm=-.08:bm=.10:rh=-.06:bh=.06',
    'vivid': 'eq=saturation=1.38:contrast=1.08',
    'cinema': 'eq=contrast=1.13:saturation=.84,colorbalance=rs=-.07:bs=.06:rh=.07:bh=-.03',
    'vintage': 'eq=contrast=.87:brightness=.035:saturation=.72,colorbalance=rm=.08:bm=-.09:bh=-.10',
}
FONTS = fonts.SYSTEM + fonts.BUNDLED
MOTIONS = ('none', 'fade', 'rise', 'pop', 'slide', 'typewriter', 'zoom', 'drop', 'bounce', 'spin',
           'focus', 'tracking', 'flip', 'stamp', 'swing', 'elastic', 'drift', 'wipe', 'words', 'pulse')
AUDIO_SOURCES = ('mix', 'dialogue', 'clips', 'sound')


def available():
    return bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))


def _number(item, key, default, lo, hi):
    value = item.get(key, default)
    if type(value) not in (float, int) or not lo <= value <= hi:
        raise ValueError(f'Choose {key} between {lo} and {hi}.')
    return round(float(value), 4)


def _choice(item, key, default, options):
    value = item.get(key, default)
    if value not in options:
        raise ValueError('Check the ' + key + ' setting.')
    return value


def _flag(item, key, default=False):
    value = item.get(key, default)
    if not isinstance(value, bool):
        raise ValueError(f'Check the {key} setting.')
    return value


def _color(item, key, default):
    value = item.get(key, default)
    if value == 'transparent':
        return value
    if not isinstance(value, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', value):
        raise ValueError(f'Choose a valid {key} color.')
    return value


def _entries(src, key, minimum, maximum):
    rows = src.get(key, [])
    if (not isinstance(rows, list) or not minimum <= len(rows) <= maximum
            or not all(isinstance(x, dict) for x in rows)):
        raise ValueError(f'Use between {minimum} and {maximum} {key} on the timeline.')
    return rows


def _name(value, limit):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or '\0' in value:
        raise ValueError(f'Enter text up to {limit} characters.')
    return value.strip()


def _sources(app, s):
    return {role: [media.resolve(app, item, extensions) for item in s['assets'][role]]
            for role, extensions in [('visuals', pipe.IMG | pipe.VID), ('sound', pipe.AUD)]}


def _brand_logo(app, raw):
    if not isinstance(raw, dict) or not isinstance(raw.get('id'), str) or not re.fullmatch(
            r'[a-f0-9]{32}\.(?:png|jpg|jpeg|webp)', raw['id']):
        raise ValueError('Choose an imported PNG, JPEG or WebP logo.')
    logo = dict(id=raw['id'], name=Path(_name(raw.get('name'), 240).replace('\\', '/')).name,
                width=_number(raw, 'width', 14, 4, 35), opacity=_number(raw, 'opacity', 100, 5, 100),
                corner=_choice(raw, 'corner', 'tr', ('tl', 'tr', 'bl', 'br')))
    source = media.resolve(app, logo, pipe.IMG)
    if source.stat().st_size > 10 * 1024**2:
        raise ValueError('Choose a logo under 10 MB.')
    return logo, source


def _logo_layer(app, settings, tmp):
    """Render just the first frame. Never pass a user-supplied graphic to the filter parser."""
    from PIL import Image, ImageOps
    logo, source = _brand_logo(app, settings['logo'])
    width, height = settings['width'], settings['height']
    with Image.open(source, formats=('PNG', 'JPEG', 'WEBP')) as file:
        if file.width * file.height > 16_000_000:
            raise ValueError('Use a smaller logo up to 16 megapixels.')
        image = ImageOps.exif_transpose(file).convert('RGBA')
    factor = min(width * logo['width'] / 100 / image.width, height * .22 / image.height)
    image = image.resize(tuple(max(1, round(side * factor)) for side in image.size), Image.Resampling.LANCZOS)
    image.putalpha(image.getchannel('A').point(lambda a: a * logo['opacity'] / 100))
    path = tmp / 'brand.png'
    image.save(path)
    x, y = round(width * .035), round(height * .035)
    if logo['corner'][1] == 'r':
        x = width - image.width - x
    if logo['corner'][0] == 'b':
        y = height - image.height - y
    return path, x, y


def _layout(s):
    """Quantize *boundaries* to whole frames, including overlapping transitions."""
    fps = s['fps']
    n = 0
    previous = 0
    layout = []
    for clip in s['assets']['visuals']:
        size = max(1, math.floor(clip['seconds'] * fps + .5))
        overlap = 0 if clip.get('transition', s['transition']) == 'cut' else min(
            size // 2, previous // 2, math.floor(clip.get('overlap', s['overlap']) * fps + .5))
        layout.append(((n - overlap) / fps, size / fps, overlap / fps))
        n += size - overlap
        previous = size
    return layout, n / fps


def settings(app, payload):
    """Validate cheap invariants in the request handler. Probe codecs in the worker."""
    s = dict(model='editor', prompt=_name(payload.get('prompt', 'Timeline edit'), 100),
             export=_choice(payload, 'export', 'hd', ('720', 'hd', 'uhd')),
             ratio=_choice(payload, 'ratio', 'wide', ('wide', 'tall', 'square')),
             fit=_choice(payload, 'fit', 'fit', ('fit', 'fill')),
             transition=_choice(payload, 'transition', 'cut', TRANSITIONS),
             overlap=_number(payload, 'overlap', .5, .1, 2),
             masterVolume=_number(payload, 'masterVolume', 100, 0, 200),
             duckLevel=_choice(payload,'duckLevel','off',('off','gentle','balanced','deep')),
             muted=_flag(payload, 'muted'),
             fps=_choice(payload, 'fps', 30, (24, 25, 30, 60)),
             preset=_choice(payload, 'preset', 'custom', ('custom', 'youtube', 'reels', 'square', 'shorts', 'uhd')),
             captions=[], assets={})
    s['fps'] = int(s['fps'])
    if payload.get('logo') is not None:
        s['logo'], _ = _brand_logo(app, payload['logo'])
    for option in ('denoise', 'stabilize', 'interpolate', 'sharpen'):
        s[option] = payload.get(option) is True
    if s['interpolate']:
        s['fps'] = 60
    assets = payload.get('assets')
    if not isinstance(assets, dict):
        raise ValueError('Add visual clips first.')
    for role, minimum, maximum in [('visuals', 1, 24), ('sound', 0, 8)]:
        rows = s['assets'][role] = []
        for item in _entries(assets, role, minimum, maximum):
            name = _name(item.get('name'), 240).replace('\\', '/').split('/')[-1]
            fade = _number(item, 'fade', .15 if role == 'sound' else 0, 0, 15)
            clip = dict(id=_name(item.get('id'), 64), name=name,
                        trim=_number(item, 'trim', 0, 0, 86400),
                        seconds=_number(item, 'seconds', 5, .1, 1800),
                        speed=_number(item, 'speed', 1, .25, 4),
                        muted=_flag(item, 'muted'),
                        fadeIn=_number(item, 'fadeIn', fade, 0, 15),
                        fadeOut=_number(item, 'fadeOut', fade, 0, 15),
                        volume=_number(item, 'volume', 100, 0, 200))
            if role == 'sound':
                clip.update(at=_number(item, 'at', 0, 0, 1800),
                            role=_choice(item, 'role', 'dialogue', ('dialogue', 'music', 'effects')),
                            fade=fade,
                            clean=item.get('clean') is True)
            else:
                clip['look'] = _choice(item, 'look', 'none', tuple(LOOKS))
                if 'keyframes' in item:
                    points = clip['keyframes'] = []
                    clip['easing'] = _choice(item, 'easing', 'smooth', ('smooth', 'linear'))
                    for point in _entries(item, 'keyframes', 0, 12):
                        at = _number(point, 'at', None, 0, 100)
                        if points and at <= points[-1]['at']:
                            raise ValueError('Keyframes must have distinct times in increasing order.')
                        points.append(dict(at=at, zoom=_number(point, 'zoom', 100, 100, 400),
                                           x=_number(point, 'x', 50, 0, 100), y=_number(point, 'y', 50, 0, 100)))
                if item.get('transition', 'inherit') != 'inherit':
                    clip['transition'] = _choice(item, 'transition', 'cut', TRANSITIONS)
                if 'overlap' in item:
                    clip['overlap'] = _number(item, 'overlap', .5, .1, 2)
            rows.append(clip)
    files = _sources(app, s)
    for index, source in enumerate(files['visuals']):
        if source.suffix in pipe.IMG:
            s['assets']['visuals'][index].update(trim=0, volume=0)

    _, s['duration'] = _layout(s)
    if s['duration'] > 1800:
        raise ValueError('Keep a timeline under 30 minutes.')
    for audio in s['assets']['sound']:
        if audio['at'] >= s['duration']:
            raise ValueError('An audio track starts after the last frame. Move it earlier or extend the video.')
    for item in _entries(payload, 'captions', 0, 2000):
        cue = dict(text=_name(item.get('text'), 500),
                   at=_number(item, 'at', 0, 0, 1800),
                   seconds=_number(item, 'seconds', 3, .05, 1800),
                   style=_choice(item, 'style', 'subtitle', ('subtitle', 'title', 'top')),
                   animation=_choice(item, 'animation', 'none', MOTIONS),
                   font=fonts.choice(item.get('font', 'Arial')),
                   size=_number(item, 'size', 8.6 if item.get('style') == 'title' else 5.6, 2, 25),
                   color=_color(item, 'color', '#ffffff'), stroke=_color(item, 'stroke', '#000000'),
                   outline=_number(item, 'outline', 3, 0, 10), shadow=_number(item, 'shadow', 2, 0, 10),
                   box=_flag(item, 'box'), boxColor=_color(item, 'boxColor', '#000000'),
                   bold=_flag(item, 'bold', True), italic=_flag(item, 'italic'))
        if 'x' in item or 'y' in item:
            cue['x'] = _number(item, 'x', 50, 0, 100)
            cue['y'] = _number(item, 'y', {'subtitle': 88, 'title': 50, 'top': 12}[cue['style']], 0, 100)
        if cue['at'] >= s['duration']:
            raise ValueError('A caption starts after the last frame. Move it earlier or extend the video.')
        starts = item.get('karaoke')
        if starts is not None:
            if (not isinstance(starts, list) or not 1 <= len(starts) <= 64
                    or len(starts) != len(cue['text'].split())
                    or any(type(n) not in (int, float) or not 0 <= n <= 1 for n in starts)
                    or starts[0] != 0 or starts != sorted(starts)):
                raise ValueError('Check the lyric word timings or remove the karaoke effect.')
            cue['karaoke'] = starts
            cue['waitingColor'] = _color(item, 'waitingColor', '#ffffff')
        s['captions'].append(cue)
    s['width'], s['height'] = pipe.dims(s['export'], s['ratio'])
    return s, '.mp4'


def _ass_time(seconds):
    centiseconds = round(seconds * 100)
    return (f'{centiseconds//360000}:{centiseconds//6000%60:02d}:'
            f'{centiseconds//100%60:02d}.{centiseconds%100:02d}')


def _ass_color(color, alpha='00'):
    if color == 'transparent':
        return '&HFF000000'
    return f'&H{alpha}{color[5:7]}{color[3:5]}{color[1:3]}'.upper()


def _motion_tags(motion, item, w, h, size, x, y):
    """ASS transforms with a short entrance, a legible hold and a brief exit."""
    total = max(1, round(item['seconds'] * 1000))
    ms = min(460, round(total * .36))
    fade = rf'\fad({round(ms*.42)},{round(ms*.32)})'
    if motion == 'drift':
        dx, dy = round(size*.42), round(size*.18)
        return rf'\move({x-dx},{y+dy},{x+dx},{y-dy},0,{total})' + fade
    if motion == 'wipe':
        return rf'\clip(0,0,0,{h})\t(0,{ms},\clip(0,0,{w},{h}))\fad(0,{round(ms*.32)})'
    if motion == 'focus':
        return (rf'\blur{min(w,h)*.011:.2f}\fscx110\fscy110'
                rf'\t(0,{ms},0.65,\blur0\fscx100\fscy100)' + fade)
    if motion == 'tracking':
        widest = max(map(len, item['text'].splitlines()), default=0)
        gap = min(size*.22, w*.16/max(1, widest))
        return rf'\fsp{gap:.2f}\t(0,{ms},0.65,\fsp0)' + fade
    if motion == 'flip':
        return rf'\frx-76\t(0,{ms},0.65,\frx0)' + fade
    # Time, width %, height %, counterclockwise degrees. Match the same
    # piecewise curves in the preview, with no continuous flashing on long cues.
    curves = {
        'stamp': [(0, 145, 145, 9), (.57, 94, 94, -2), (1, 100, 100, 0)],
        'swing': [(0, 100, 100, -16), (.48, 100, 100, 6), (.79, 100, 100, -2), (1, 100, 100, 0)],
        'elastic': [(0, 45, 128, 0), (.51, 115, 88, 0), (.77, 95, 105, 0), (1, 100, 100, 0)],
        'pulse': [(0, 100, 100, 0), (.22, 111, 111, 0), (.48, 100, 100, 0),
                  (.68, 105, 105, 0), (1, 100, 100, 0)],
    }
    if motion not in curves:
        return ''
    if motion == 'pulse':
        ms = min(950, round(total*.68))
    parts = [fade]
    last = 0
    for fraction, sx, sy, angle in curves[motion]:
        t = round(ms*fraction)
        pose = rf'\fscx{sx}\fscy{sy}\frz{angle}'
        parts.append(rf'\t({last},{t},{pose})' if t else pose)
        last = t
    return ''.join(parts)


def _caption_body(item, w, h, x, y, placed):
    motion = item['animation']
    ms = min(220, round(item['seconds'] * 350))
    size = min(w, h)*item.get('size', 8.6 if item['style'] == 'title' else 5.6)/100
    lines = item['text'].splitlines()
    height = round(size*1.1*len(lines))
    width = min(w*.88, size*.55*max(map(len, lines), default=1))
    shift = {'rise': (0, round(height*.6)), 'drop': (0, -height), 'slide': (-round(width*.45), 0)}
    place = rf'\pos({x},{y})' if placed else ''
    if motion in shift:
        dx, dy = shift[motion]
        place = rf'\move({x+dx},{y+dy},{x},{y},0,{ms})'
    fade = rf'\fad({ms},{ms})'
    effects = {
        'pop': rf'\fscx80\fscy80\t(0,{ms},\fscx100\fscy100)',
        'zoom': rf'\fscx165\fscy165\t(0,{ms},\fscx100\fscy100)' + fade,
        'bounce': (rf'\fscx72\fscy72\t(0,{ms},\fscx115\fscy115)'
                   rf'\t({ms},{ms*2},\fscx100\fscy100)'),
        'spin': rf'\frz35\fscx60\fscy60\t(0,{ms},\frz0\fscx100\fscy100)',
        'fade': fade,
    }
    custom = _motion_tags(motion, item, w, h, size, x, y)
    if motion == 'drift':
        place = ''
    tags = place + (custom or effects.get(motion, fade if motion in shift else ''))
    # Escape user data first. Never interpret pasted ASS tags or insert event lines.
    text = item['text'].translate(str.maketrans({'{': '｛', '}': '｝', '\\': '＼'}))
    text = '\n'.join(text.splitlines())
    if item.get('karaoke') and motion == 'none':
        # ASS karaoke uses centiseconds. Quantize absolute word starts before differencing.
        ends = [round(item['seconds'] * at * 100) for at in [*item['karaoke'], 1]]
        words = iter(zip(ends, ends[1:]))
        def highlight(match):
            start, end = next(words)
            return rf'{{\k{end-start}}}' + match[0]
        text = re.sub(r'\S+', highlight, text)
    if motion == 'words':
        # Keep the text in place, including line breaks, while words appear.
        count = max(1, len(re.findall(r'\S+', text)))
        step = min(200, item['seconds'] * 58) / count
        index = 0
        parts = []
        for word in re.findall(r'\S+|\s+', text):
            if not word.isspace():
                parts.append(rf'{{\ko{round((index+1)*step)-round(index*step)}}}')
                index += 1
            parts.append(word)
        text = ''.join(parts)
    if motion == 'typewriter':
        # ASS karaoke reveals the foreground over a transparent secondary color.
        # Round cumulative times to avoid timing drift for long captions.
        total = min(240, round(item['seconds'] * 65))
        step = total / max(1, len(text))
        text = ''.join(c if c == '\n' else rf'{{\ko{round((i+1)*step)-round(i*step)}}}' + c
                       for i, c in enumerate(text))
    return ('{' + tags + '}' if tags else '') + text.replace('\n', r'\N')


def _subtitles(path, s, families=None):
    w, h = s['width'], s['height']
    scale = min(w, h)
    # Explicit script dimensions keep the same placement across aspect ratios.
    lines = ['[Script Info]', 'ScriptType: v4.00+', 'ScaledBorderAndShadow: yes',
             f'PlayResX: {w}', f'PlayResY: {h}', 'WrapStyle: 0', '', '[V4+ Styles]',
             'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, '
             'BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, '
             'BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding']
    events = ['', '[Events]',
              'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']
    styles = {}
    for item in s['captions']:
        style = item['style']
        placed = 'x' in item and 'y' in item
        if placed:
            x, y = round(w * item['x']/100), round(h * item['y']/100)
            alignment = 5
        else:
            x, y = w//2, {'title': h//2, 'top': h//12, 'subtitle': h - h//12}[style]
            alignment = {'title': 5, 'top': 8, 'subtitle': 2}[style]
        size = round(scale * item.get('size', 8.6 if style == 'title' else 5.6) / 100)
        color = _ass_color(item.get('color', '#ffffff'))
        stroke = _ass_color(item.get('stroke', '#090e17'))
        bold = -int(item.get('bold', True))
        italic = -int(item.get('italic', False))
        outline = item.get('outline', 3) * scale / 1080
        shadow = item.get('shadow', 2) * scale / 1080
        box = item.get('box', False)
        # libass BorderStyle 4 uses BackColour and treats shadow depth as box padding.
        bg = _ass_color(item.get('boxColor', '#000000'), '33') if box else '&H82000000'
        depth = max(shadow, size*.16) if box else shadow
        key = fonts.choice(item.get('font', 'Arial'))
        family = (families or {}).get(key, key if key in FONTS else 'Arial')
        secondary = (_ass_color(item.get('waitingColor', '#ffffff'))
                     if item.get('karaoke') and item.get('animation') == 'none' else '&HFF000000')
        spec = (f"{family},{size},{color},{secondary},{stroke},{bg},"
                f'{bold},{italic},0,0,100,100,0,0,{4 if box else 1},{outline:.2f},{depth:.2f},'
                f'{alignment},{w//17},{w//17},{h//12},1')
        if spec not in styles:
            styles[spec] = f'cue{len(styles)}'
            lines.append(f'Style: {styles[spec]},{spec}')
        start, end = _ass_time(item['at']), _ass_time(item['at'] + item['seconds'])
        text = _caption_body(item, w, h, x, y, placed)
        events.append(f'Dialogue: 0,{start},{end},{styles[spec]},,0,0,0,,{text}')
    path.write_text('\n'.join(lines + events) + '\n', encoding='utf-8-sig')


def _filter_file(path):
    """Escape the filter option first, then the filtergraph metacharacters."""
    def escape(value, special):
        return ''.join(('\\' if c in special else '') + c for c in value)
    return escape(escape(path.resolve().as_posix(), "\\':"), "\\'[],;")


def _seconds(value):
    return f'{value:.7f}'


def _camera_filter(clip, frames):
    """Subpixel animated crop. Time and focal coordinates are percentages of the clip and frame."""
    points = clip.get('keyframes', [])
    if not points or all(p['zoom'] == 100 for p in points):
        return ''
    # The perspective filter counts the first frame as 1. Use the final visible
    # frame for the end key, including short clips after speed and fps changes.
    ramps = []
    for a, b in zip(points, points[1:]):
        t = f"clip((100*(on-1)/{max(1, frames-1)}-{a['at']})/{b['at']-a['at']:.4f},0,1)"
        if clip.get('easing', 'smooth') == 'smooth':
            t = f'((1-cos(PI*{t}))/2)'
        ramps.append(t)

    def value(key):
        parts = [str(points[0][key])]
        for i, t in enumerate(ramps):
            delta = points[i+1][key] - points[i][key]
            if delta:
                parts.append(f'({delta:.4f})*{t}')
        return '(' + '+'.join(parts) + ')'

    # For each axis the crop starts at (full - visible) * focal fraction.
    # Only validated numbers and fixed operator strings enter this filter.
    inv = f"(100/{value('zoom')})"
    corners = []
    for i in range(4):
        for axis, dim, far in [('x', 'W', i & 1), ('y', 'H', i & 2)]:
            pos = f"{value(axis)}/100*(1-{inv})"
            if far:
                pos += '+' + inv
            corners.append(f"{axis}{i}='{dim}*({pos})'")
    return 'perspective=eval=frame:interpolation=cubic:' + ':'.join(corners)


def _video_filters(s, clip, still, duration, fade_in, fade_out):
    fps = s['fps']
    speed = 1 if still else clip.get('speed', 1)
    chain = [f'setpts=(PTS-STARTPTS)/{_seconds(speed)}']
    if not still:
        if s['denoise']:
            chain.append('hqdn3d=3:2:4:3')
        if s['stabilize']:
            chain.append('deshake=edge=mirror')
        if s['interpolate']:
            chain += ['tpad=stop_mode=clone:stop=3', 'minterpolate=fps=60:mi_mode=mci']
    size = pipe.scale_filter(s['width'], s['height'], s['fit'], s['sharpen'])
    chain += [size, f'fps={fps}:start_time=0', 'format=yuv420p',
              f'tpad=stop_mode=clone:stop_duration={_seconds(duration)}',
              f'trim=end_frame={round(duration*fps)}', f'settb=1/{fps}', 'setpts=N']
    camera = _camera_filter(clip, round(duration*fps))
    if camera:
        chain.append(camera)
    look = LOOKS[clip.get('look', 'none')]
    if look:
        chain.append(look)
    if fade_in:
        chain.append(f'fade=t=in:d={_seconds(fade_in)}')
    if fade_out:
        chain.append(f'fade=t=out:st={_seconds(duration-fade_out)}:d={_seconds(fade_out)}')
    return ','.join(chain)


def _audio_filters(clip, at, duration, lead, tail):
    chain = ['asetpts=PTS-STARTPTS', 'aresample=48000', 'aformat=channel_layouts=stereo']
    # Chained atempo filters stay in the high-quality 0.5–2x range and preserve pitch.
    speed = clip.get('speed', 1)
    if speed != 1:
        if speed > 2 or speed < .5:
            factor = 2 if speed > 2 else .5
            chain.append(f'atempo={factor}')
            speed /= factor
        chain.append(f'atempo={_seconds(speed)}')
    chain.append(f'atrim=duration={_seconds(duration)}')
    if clip.get('clean'):
        chain += ['highpass=f=75', 'afftdn=nf=-25']
    if lead:
        chain.append(f'afade=t=in:d={_seconds(lead)}')
    if tail:
        chain.append(f'afade=t=out:st={_seconds(duration-tail)}:d={_seconds(tail)}')
    chain += [f'volume={clip["volume"]/100:.4f}', f'adelay={round(at*48000)}S:all=1']
    return ','.join(chain)


def _sequence(graph, s, layout):
    base = s['assets']['visuals']
    if len(base) == 1:
        return '[v0]'
    if not any(lead for _, _, lead in layout):
        inputs = ''.join(f'[v{i}]' for i in range(len(base)))
        graph.append(inputs + f'concat=n={len(base)}:v=1:a=0[seq]')
        return '[seq]'
    picture = '[v0]'
    for i, (at, _, overlap) in enumerate(layout[1:], start=1):
        if overlap:
            kind = base[i].get('transition', s['transition'])
            if kind == 'hlwind':
                # A repeatable 128-band wind wipe, also supported on bundled
                # FFmpeg 6 which predates native wind transitions. P runs 1 to 0.
                kind = "custom:expr='if(gte(X/W,1.2*P-0.2*mod(floor(Y*128/H)*37,97)/97),B,A)'"
            operation = f'xfade=transition={kind}:duration={_seconds(overlap)}:offset={_seconds(at)}'
        else:
            # concat changes timebase. Normalize before a following xfade.
            operation = f'concat=n=2:v=1:a=0,settb=1/{s["fps"]},setpts=N'
        graph.append(f'{picture}[v{i}]{operation}[seq{i}]')
        picture = f'[seq{i}]'
    return picture


def _build(app, s, tmp, report, cancel, audio_only=None):
    """Share one frame layout, speed and mix path for MP4 and transcript audio."""
    files = _sources(app, s)
    graph, audio, dialogue, music = [], [], [], []
    args = ['-filter_complex_threads', '2']
    layout, total = _layout(s)
    fps = s['fps']
    base, sound = s['assets']['visuals'], s['assets']['sound']
    metadata = {}
    master = 0 if s.get('muted') else s.get('masterVolume', 100)
    stream = 0
    for index, (item, source) in enumerate(zip(base + sound, files['visuals'] + files['sound'])):
        pipe.checked(cancel)
        report(5 + 45 * index / (len(base) + len(sound)), f'Preparing {item["name"]}')
        visual = index < len(base)
        still = source.suffix in pipe.IMG
        video = visual and audio_only is None
        audible = master and item['volume'] and not item.get('muted') and not still
        if (audio_only == 'clips' and not visual) or (audio_only == 'sound' and visual):
            continue
        if audio_only == 'dialogue' and not visual and item.get('role', 'dialogue') != 'dialogue':
            continue
        if not video and not audible:
            continue
        if source not in metadata:
            metadata[source] = pipe.probe(source)
        meta = metadata[source]
        if (visual and not meta['width']) or (not visual and not meta['audio']):
            raise ValueError('Incompatible source file. Choose a standard photo, MP4 or audio file.')
        if not video and not meta['audio']:
            continue
        if not still and meta['duration'] > 0 and item['trim'] >= meta['duration']:
            raise ValueError(f'The trim starts after the end of {item["name"]}.')
        if visual:
            at, duration, lead = layout[index]
            tail = layout[index+1][2] if index+1 < len(layout) else 0
        else:
            at, duration = item['at'], min(item['seconds'], total - item['at'])
            lead = tail = 0
        fade_in = min(duration / 2, item.get('fadeIn', item.get('fade', 0)))
        fade_out = min(duration / 2, item.get('fadeOut', item.get('fade', 0)))
        args += ['-threads', '2', *pipe.NOEXT]
        if still:
            args += ['-loop', '1', '-framerate', str(fps)]
        elif item['trim']:
            args += ['-ss', _seconds(item['trim'])]
        # The trim is in source time. The clip length and fades are in timeline time.
        source_length = duration * (1 if still else item.get('speed', 1))
        args += ['-t', _seconds(source_length + .2), '-i', source]
        if video:
            filters = _video_filters(s, item, still, duration, fade_in, fade_out)
            graph.append(f'[{stream}:V:0]{filters}[v{index}]')
        if audible and meta['audio']:
            filters = _audio_filters(item, at, duration, max(lead, fade_in), max(tail, fade_out))
            tag = f'[a{index}]'
            graph.append(f'[{stream}:a:0]{filters}{tag}')
            if s.get('duckLevel','off')!='off' and audio_only in (None,'mix'):
                if not visual and item.get('role')=='music': music.append(tag)
                elif visual or item.get('role','dialogue')=='dialogue': dialogue.append(tag)
                else: audio.append(tag)
            else:
                audio.append(tag)
        stream += 1

    if music and dialogue:
        # Split the dry dialogue bus to drive compression without changing the voice.
        def bus(tags, name):
            graph.append(''.join(tags)+f'amix=inputs={len(tags)}:normalize=0:duration=longest,'
                         f'apad,atrim=duration={_seconds(total)}[{name}]')
        bus(dialogue,'speechbus')
        bus(music,'musicbus')
        graph.append('[speechbus]asplit=2[dry][detector]')
        strength={'gentle':.48,'balanced':.77,'deep':.95}[s['duckLevel']]
        graph.append('[musicbus][detector]sidechaincompress=threshold=0.024:ratio=8:'
                     f'attack=18:release=320:knee=3:mix={strength}[ducked]')
        audio.extend(['[dry]','[ducked]'])
    else:
        audio.extend(dialogue+music)
    if audio_only is not None and not audio:
        raise ValueError('No audible tracks match this source. Unmute a track or choose a different mix.')
    if audio_only is None:
        picture = _sequence(graph, s, layout)
        if s.get('logo'):
            logo, x, y = _logo_layer(app, s, tmp)
            args += [*pipe.NOEXT, '-i', logo]
            graph.append(f'{picture}[{stream}:v:0]overlay=x={x}:y={y}:eof_action=repeat[branded]')
            picture = '[branded]'
        if s['captions']:
            path = tmp / 'titles.ass'
            font_dir = tmp / 'typefaces'
            families = fonts.prepare(app, s['captions'], font_dir)
            _subtitles(path, s, families)
            extra = f':fontsdir={_filter_file(font_dir)}' if font_dir.is_dir() else ''
            graph.append(f'{picture}ass=filename={_filter_file(path)}{extra}[burn]')
            picture = '[burn]'
    if audio:
        graph.append(''.join(audio) + f'amix=inputs={len(audio)}:normalize=0:duration=longest,'
                     f'volume={master/100:.4f},alimiter=limit=0.95:latency=1:level=0,'
                     f'apad,atrim=duration={_seconds(total)}[mixed]')
    script = tmp / 'timeline.graph'
    script.write_text(';\n'.join(graph), encoding='utf-8')
    args += ['-filter_complex_script', script]
    if audio_only is not None:
        return args + ['-map', '[mixed]', '-vn', '-ac', 1, '-ar', 16000, '-c:a', 'pcm_s16le',
                       '-map_metadata', '-1', '-t', _seconds(total)]
    args += ['-map', picture]
    args += ['-map', '[mixed]', *pipe.AC] if audio else ['-an']
    return args + ['-r', str(fps), '-t', _seconds(total)]


def mix_audio(app, s, target, progress, cancelled, source='mix'):
    """Export 16 kHz mono WAV from validated editor settings for timeline transcription.

    'dialogue' includes original clip audio plus dialogue layers. 'clips' uses
    only the original clips. 'sound' uses only additional layers. 'mix' uses both.
    """
    pipe.checked(cancelled)
    if source not in AUDIO_SOURCES:
        raise ValueError('Choose a valid timeline audio source.')
    target = Path(target)
    if target.suffix.lower() != '.wav' or target.exists():
        raise ValueError('Choose an unused WAV output file.')
    with tempfile.TemporaryDirectory(dir=app.cache) as directory:
        tmp = Path(directory)
        args = _build(app, s, tmp, progress, cancelled, audio_only=source)
        progress(50, 'Mixing audio for captions')
        result = tmp/'captions.wav'
        pipe.convert(args, result, cancelled, encode=False)
        pipe.checked(cancelled)
        result.replace(target)
        progress(100, 'Audio ready')
    return target


def generate(app, settings, target, progress, cancelled):
    pipe.checked(cancelled)
    with tempfile.TemporaryDirectory(dir=app.cache) as directory:
        args = _build(app, settings, Path(directory), progress, cancelled)
        progress(50, 'Compositing the timeline and mixing audio')
        try:
            pipe.convert(args, target, cancelled)
        except RuntimeError as exc:
            if 'No such filter' in str(exc):
                raise RuntimeError('Install full FFmpeg with libass and video filters, then retry. ' + str(exc)) from exc
            raise
        progress(100, 'Timeline exported')

