"""Timeline validation and FFmpeg render checks. Test assets never leave temp."""
import array
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import editor
import pipeline


def ff(*args):
    return subprocess.run([pipeline.app_path('ffmpeg'), '-hide_banner', '-loglevel', 'error',
                           '-nostdin', *map(str, args)], check=True, capture_output=True,
                          creationflags=pipeline.FLAGS, timeout=60).stdout


def pixel(path, when):
    return tuple(ff('-ss', when, '-i', path, '-an', '-vf', 'scale=8:8',
                    '-frames:v', 1, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')[:3])


class EditorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "Studio's drafts [tests], café"
        self.root.mkdir()
        self.app = SimpleNamespace(root=self.root, inputs=self.root, cache=self.root)
        self.assets = self.root / 'Assets'
        self.assets.mkdir()
        self.red, self.blue = 'a' * 32 + '.png', 'b' * 32 + '.png'
        for key, color in ((self.red, 'red'), (self.blue, 'blue')):
            Image.new('RGB', (160, 120), color=color).save(self.assets / key)
        self.source = dict(model='editor', export='720', fit='fill', fps=24, assets={
            'visuals': [dict(id=self.red, name='red.png', seconds=.75),
                        dict(id=self.blue, name='blue.png', seconds=.5)]})
        self.messages = []

    def render(self, **options):
        s, ext = editor.settings(self.app, {**self.source, **options})
        self.assertEqual(ext, '.mp4')
        out = self.root / 'out.mp4'
        with patch.object(pipeline, 'ENC', pipeline.SOFT):
            editor.generate(self.app, s, out, lambda p, msg: self.messages.append(p), lambda: False)
        self.assertEqual(self.messages[-1], 100)
        info = pipeline.probe(out)
        self.assertEqual((info['width'], info['height']), (s['width'], s['height']))
        self.assertAlmostEqual(info['duration'], s['duration'], delta=.05)
        self.assertFalse([p for p in self.root.iterdir() if p.is_dir() and p != self.assets])
        return out

    def test_validation(self):
        for changes in [dict(transition='fade;movie=bad'), dict(fps=44),
                        dict(assets={'visuals': []}), dict(assets={'visuals': [{}]}),
                        dict(assets={'visuals': [dict(id='../a.png', name='x')]}),
                        dict(assets={'visuals': [dict(id=self.blue, name='x', seconds=float('nan'))]}),
                        dict(captions=[dict(at=2, text='Late')]),
                        dict(captions=[dict(text='  ')])]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                editor.settings(self.app, {**self.source, **changes})

    def test_caption_text_is_not_script(self):
        payload = {**self.source, 'captions': [dict(text='Line 1\nDialogue: test {\\pos(1,2)}')]}
        config, _ = editor.settings(self.app, payload)
        path = self.root / 'cue.ass'
        editor._subtitles(path, config)
        data = path.read_text(encoding='utf-8-sig').splitlines()
        self.assertEqual(len([x for x in data if x.startswith('Dialogue:')]), 1)
        self.assertNotIn('\\pos(', data[-1])

    def test_cancel_before_start(self):
        with self.assertRaises(pipeline.engine.Cancelled):
            editor.generate(self.app, {}, self.root / 'x.mp4', None, lambda: True)

    def test_timeline_options_are_strict(self):
        item = self.source['assets']['visuals'][0]
        invalid = [dict(masterVolume=201), dict(muted='false')]
        for change in (dict(look='custom;movie=bad'), dict(transition='unknown'), dict(overlap=3),
                       dict(speed='1'), dict(speed=.2), dict(muted=1), dict(fadeOut=-1)):
            invalid.append(dict(assets={'visuals': [{**item, **change}]}))
        for change in (dict(font='Arial,1'), dict(stroke='red'), dict(color='#FF0'),
                       dict(boxColor='#abc123\n'), dict(x=101), dict(y=float('nan')),
                       dict(size=26), dict(bold='yes'), dict(italic=[]), dict(box=1),
                       dict(outline=-1), dict(shadow=100), dict(animation='random')):
            invalid.append(dict(captions=[dict(text='Check', **change)]))
        for changes in invalid:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                editor.settings(self.app, {**self.source, **changes})

    def test_transparent_colors(self):
        for field in ('color','stroke','boxColor'):
            token = editor._color({field:'transparent'},field,'#123456')
            self.assertEqual(editor._ass_color(token,'33'),'&HFF000000')

    def test_styled_ass(self):
        cues = [dict(text='ABC', at=.1, x=25, y=75, font='Georgia', size=10,
                     color='#12abEF', stroke='#122334', bold=False, italic=True, box=True,
                     boxColor='#223344', animation=motion) for motion in editor.MOTIONS]
        config, _ = editor.settings(self.app, dict(self.source, captions=cues))
        path = self.root/'titles.ass'
        editor._subtitles(path, config)
        data = path.read_text(encoding='utf-8-sig')
        self.assertEqual(data.count('Style: cue'), 1)
        self.assertEqual(data.count('Dialogue: '), len(cues))
        self.assertIn(',Georgia,72,&H00EFAB12,&HFF000000,&H00342312,&H33443322,0,-1,', data)
        self.assertIn(r'\pos(320,540)', data)
        for tag in ('move', 'fad', 'fscx', 'frz', 'ko'):
            self.assertIn('\\' + tag, data)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_transition_chain_with_cuts_and_looks(self):
        # Keep each mixed chain within the 24-clip limit. Exercise every
        # transition as an incoming effect, even the first one in each batch.
        base = self.source['assets']['visuals']
        for start in range(0, len(editor.TRANSITIONS), 15):
            clips = [dict(base[0], seconds=.5)]
            for i, kind in enumerate(editor.TRANSITIONS[start:start+15]):
                clips.append(dict(base[(i+1)%2], transition=kind, overlap=.125, seconds=.5,
                                  look=list(editor.LOOKS)[i % len(editor.LOOKS)]))
                if i == 4:
                    clips.append(dict(base[0], transition='cut', seconds=.25))
            with patch.object(pipeline, 'dims', return_value=(256, 144)):
                out = self.render(assets={'visuals': clips}, transition='fade', overlap=.2)
            expected = sum(c['seconds']-(0 if c.get('transition','cut')=='cut' else .125) for c in clips)
            self.assertAlmostEqual(pipeline.probe(out)['duration'], expected, delta=.025)

    def test_motion_validation(self):
        item = self.source['assets']['visuals'][0]
        for keys in ([{}], [dict(at=0, x=-1)], [dict(at=5, zoom=401)], [dict(at=101)],
                     [dict(at=1), dict(at=1)], [dict(at=i) for i in range(13)], [dict(at=4, y='20')]):
            with self.subTest(keys=keys), self.assertRaises(ValueError):
                editor.settings(self.app, dict(self.source, assets=dict(visuals=[dict(item, keyframes=keys)])))

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_camera_keyframes_pan_and_zoom(self):
        image = Image.new('RGB', (320,180), 'black')
        image.paste('red', (0,0,160,90))
        image.paste('lime', (160,90,320,180))
        image.save(self.assets/self.red)
        item = dict(self.source['assets']['visuals'][0], seconds=1,
                    keyframes=[dict(at=0,zoom=250,x=0,y=0),dict(at=50,zoom=100),
                               dict(at=100,zoom=250,x=100,y=100)])
        with patch.object(pipeline,'dims',return_value=(320,180)):
            out = self.render(assets=dict(visuals=[item]))
        data = ff('-i', out, '-vf', 'scale=8:8', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')
        size = 8*8*3
        self.assertEqual(len(data),24*size)
        self.assertGreater(min(data[:size:3]),200)
        self.assertGreater(min(data[-size+1::3]),200)
        self.assertGreater(data[size*12],200)
        self.assertGreater(data[size*13-2],200)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_animated_title_renders(self):
        if ' ass ' not in ff('-filters').decode('utf8','ignore'):
            self.skipTest('This FFmpeg lacks the ASS renderer')
        motions = ('focus','tracking','flip','stamp','swing','elastic','drift','wipe','words','pulse')
        Image.new('RGB',(320,180),'black').save(self.assets/self.red)
        clip = dict(self.source['assets']['visuals'][0], seconds=len(motions))
        cues = [dict(text='Once Upon A Time',at=i,seconds=1,x=50,y=50,size=10,
                     style='title',shadow=0,outline=0,animation=m) for i,m in enumerate(motions)]
        with patch.object(pipeline,'dims',return_value=(320,180)):
            out = self.render(assets=dict(visuals=[clip]),captions=cues)
        frames = ff('-i',out,'-vf','scale=160:90','-pix_fmt','gray','-f','rawvideo','pipe:1')
        def frame(n):
            return frames[160*90*n:160*90*(n+1)]
        for idx, motion in enumerate(motions):
            with self.subTest(motion=motion):
                start = frame(idx*24+3)
                hold = frame(idx*24+18)
                self.assertGreater(sum(v>100 for v in hold), 35)
                self.assertGreater(sum(abs(a-b)>28 for a,b in zip(start,hold)), 45)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_speed_fades_and_video_mute(self):
        src = 'e'*32 + '.mp4'
        ff('-f', 'lavfi', '-i', 'color=red:s=160x120:r=24:d=2',
           '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-vf',
           "drawbox=color=lime:w=iw:h=ih:t=fill:enable='gte(t,1)'",
           '-c:v', 'libx264', '-c:a', 'aac', self.assets/src)
        clip = dict(id=src, name='source.mp4', seconds=1, speed=2, fadeIn=.2, fadeOut=.25)
        out = self.render(assets={'visuals':[clip]})
        self.assertLess(max(pixel(out, 0)), 32)
        self.assertGreater(pixel(out, .33)[0], 210)
        self.assertGreater(pixel(out, .66)[1], 200)
        self.assertLess(pixel(out, .95)[1], 95)
        self.assertTrue(pipeline.probe(out)['audio'])
        out = self.render(assets={'visuals':[dict(clip, speed=.5, look='mono', muted=True)]})
        self.assertFalse(pipeline.probe(out)['audio'])
        rgb = pixel(out, .65)
        self.assertLess(max(rgb)-min(rgb), 10)
        self.assertGreater(min(rgb), 35)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_position_color_backdrop_and_reveal(self):
        if ' ass ' not in ff('-filters').decode(errors='replace'):
            self.skipTest('This FFmpeg lacks the ASS renderer')
        title = dict(text='TITLE', x=25, y=25, size=11, color='#00ff00', box=True,
                     boxColor='#0000ff', outline=0, animation='typewriter', seconds=.75)
        out = self.render(captions=[title])

        def counts(t, x=80, y=100):
            pixels = ff('-ss', t, '-i', out, '-frames:v', 1, '-vf', f'crop=480:160:{x}:{y}',
                        '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')
            return tuple(sum(c>155 for c in pixels[i::3]) for i in range(3))

        early, full = counts(.05), counts(.62)
        self.assertGreater(full[1], 400)
        self.assertGreater(full[1], early[1]*1.5)
        self.assertGreater(full[2], 1000)
        self.assertEqual(counts(.62, 700, 460)[1], 0)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_caption_mix_uses_audio_roles_and_timeline_clock(self):
        src, tone = 'c'*32+'.mp4', 'd'*32+'.wav'
        ff('-f', 'lavfi', '-i', 'color=red:s=160x120:r=24:d=2',
           '-f', 'lavfi', '-i', 'sine=frequency=360:duration=2',
           '-c:v', 'libx264', '-c:a', 'aac', self.assets/src)
        ff('-f', 'lavfi', '-i', 'sine=frequency=450:duration=2', self.assets/tone)
        job = dict(visuals=[dict(id=src, name=src, seconds=.25, speed=4),
                            dict(id=self.red, name='still.png', seconds=1.25)],
                   sound=[dict(id=tone, name=tone, seconds=.3, at=.45, role='dialogue', speed=.25, fade=0),
                          dict(id=tone, name=tone, seconds=.3, at=.90, role='music', fade=0),
                          dict(id=tone, name=tone, seconds=.3, at=1.15, role='effects', muted=True)])
        s, _ = editor.settings(self.app, dict(self.source, assets=job))

        def levels(source, **kw):
            path = self.root/(source+str(len(self.messages))+'.wav')
            editor.mix_audio(self.app, dict(s, **kw), path, lambda p,m:self.messages.append(p), lambda:False, source)
            with wave.open(str(path), 'rb') as wav:
                self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (16000, 1, 2))
                self.assertAlmostEqual(wav.getnframes()/16000, 1.5, delta=.001)
                data = array.array('h', wav.readframes(wav.getnframes()))
            return [max(data[round(t*16000):round((t+.06)*16000)]) for t in (.08,.32,.54,1.0,1.33)]

        full = levels('mix')
        self.assertEqual([v>200 for v in full], [True,False,True,True,False])
        self.assertEqual([v>200 for v in levels('dialogue')], [True,False,True,False,False])
        self.assertEqual([v>200 for v in levels('clips')], [True,False,False,False,False])
        self.assertEqual([v>200 for v in levels('sound')], [False,False,True,True,False])
        self.assertAlmostEqual(levels('mix', masterVolume=50)[2]/full[2], .5, delta=.01)
        for source, opts in [('invalid',{}), ('mix', {'muted':True}), ('mix', {'masterVolume':0})]:
            with self.assertRaises(ValueError):
                levels(source, **opts)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_silent_cut_and_dissolve(self):
        cut = self.render()
        self.assertGreater(pixel(cut, 0)[0], 220)
        self.assertGreater(pixel(cut, 1)[2], 220)
        self.assertFalse(pipeline.probe(cut)['audio'])
        fade = self.render(transition='fade', overlap=.25, ratio='square')
        self.assertAlmostEqual(pipeline.probe(fade)['duration'], 1, delta=.02)
        center = pixel(fade, .625)
        self.assertTrue(min(center[0], center[2]) > 55, center)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_burned_title(self):
        available = ff('-filters').decode(errors='replace')
        if ' ass ' not in available:
            self.skipTest('This FFmpeg lacks the ASS renderer')
        out = self.render(captions=[dict(at=.1, seconds=.5, text="Hello, world's end",
                                         animation='rise', style='title')])
        data = ff('-ss', .4, '-i', out, '-frames:v', 1, '-vf', 'crop=600:100',
                  '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1')
        self.assertGreater(max(data), 220)

    @unittest.skipUnless(editor.available(), 'Needs FFmpeg and ffprobe')
    def test_trim_enhance_and_mix(self):
        src = 'c' * 32 + '.mp4'
        tone = 'd' * 32 + '.wav'
        ff('-f', 'lavfi', '-i', 'color=black:s=160x120:r=24:d=1',
           '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1', '-vf',
           "drawbox=color=lime:w=iw:h=ih:t=fill:enable='gte(t,0.5)'",
           '-c:v', 'libx264', '-c:a', 'aac', self.assets/src)
        ff('-f', 'lavfi', '-i', 'sine=frequency=430:duration=1', self.assets/tone)
        job = dict(visuals=[dict(id=src, name='in.mp4', trim=.5, seconds=.5)],
                   sound=[dict(id=tone, name='cue.wav', at=.26, trim=.1, seconds=.2, fade=.02),
                          dict(id=tone, name='cue.wav', at=.29, seconds=.2, volume=25)])
        out = self.render(assets=job, ratio='tall', denoise=True, sharpen=True,
                          interpolate=True, stabilize=True)
        self.assertGreater(pixel(out, .2)[1], 160)
        self.assertTrue(pipeline.probe(out)['audio'])
        samples = array.array('h', ff('-i', out, '-vn', '-ac', 1, '-ar', 8000,
                                      '-f', 's16le', 'pipe:1'))
        self.assertLess(max(samples[:1400]), 40)
        self.assertGreater(max(samples[2500:3000]), 200)


if __name__ == '__main__':
    unittest.main()
