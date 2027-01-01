"""Real FFmpeg integration over synthetic colors and digital silence, no models or user files."""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import pipeline as pipe


def cancel():
    return False


def command(*args):
    result = subprocess.run(list(map(str,args)),stdin=subprocess.DEVNULL,capture_output=True,
                            timeout=30,creationflags=pipe.FLAGS)
    if result.returncode:
        raise AssertionError(result.stderr.decode(errors='replace')[-500:])
    return result.stdout


def ff(*args):
    return command(pipe.app_path('ffmpeg'), '-nostdin', '-v', 'error', *args)


def tracks(path):
    doc = json.loads(command(pipe.app_path('ffprobe'), '-v','error','-show_entries',
                             'stream=codec_type,codec_name,channels,nb_frames,duration,start_time,width,height',
                             '-of','json',path))
    return {s['codec_type']:s for s in doc['streams']}


def color(path, shade, frames=12, audio=True, size='192x128', filters=None):
    duration=frames/24
    args=['-f','lavfi','-i',f'color=c={shade}:s={size}:r=24:d={duration}']
    if audio:
        args += ['-f','lavfi','-i',f'anullsrc=r=48000:cl=stereo:d={duration}','-c:a','aac']
    if filters:
        args += ['-vf',filters]
    ff(*args,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',path)


def center(path, when):
    data = ff('-ss',str(when),'-i',path,'-frames:v','1','-vf','crop=4:4:(iw-4)/2:(ih-4)/2',
              '-an','-pix_fmt','rgb24','-f','rawvideo','pipe:1')
    return tuple(data[:3])


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'Needs FFmpeg and FFprobe')
class FFmpegPipelineTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "Test studio's media"
        self.root.mkdir()
        self.reports=[]
        self.update=lambda p,m:self.reports.append((p,m))

    def assert_video(self,path,dimensions,duration,audio=True,frames=None):
        info=tracks(path)
        self.assertSetEqual(set(info),{'audio','video'} if audio else {'video'})
        v=info['video']
        self.assertEqual(v['codec_name'],'h264')
        self.assertEqual((v['width'],v['height']),dimensions)
        self.assertAlmostEqual(float(v['duration']),duration,delta=.055)
        if frames is not None:
            self.assertEqual(int(v['nb_frames']),frames)
        if audio:
            a=info['audio']
            self.assertEqual(a['codec_name'],'aac')
            self.assertEqual(a['channels'],2)
            self.assertAlmostEqual(float(a['duration']),duration,delta=.055)
        # Decode the whole result and fail on corrupt frames, not just bad headers.
        ff('-xerror','-i',path,'-f','null','-')

    def test_hd_and_4k_export_retain_audio(self):
        original=self.root/'tiny source.mp4'
        color(original,'red',4)
        data=original.read_bytes()
        for name,dimensions in [('hd',(1920,1080)),('uhd',(3840,2160))]:
            with self.subTest(name=name):
                out=self.root/(name+'.mp4')
                pipe.upscale(original,out,dict(export=name,ratio='auto',fit='fit'),self.update,cancel)
                self.assert_video(out,dimensions,4/24,frames=4)
                self.assertGreater(center(out,0)[0],200)
                self.assertEqual(original.read_bytes(),data)
                self.assertEqual(self.reports[-1][0],100)

    def test_portrait_silent_fill_cpu_fallback(self):
        original=self.root/'narrow.mp4'
        color(original,'blue',5,False,size='96x160')
        out=self.root/'vertical.mp4'
        with patch.object(pipe,'ENC',['-c:v','unavailable_encoder']):
            pipe.upscale(original,out,dict(export='720',fit='fill'),self.update,cancel)
        self.assert_video(out,(720,1280),5/24,audio=False,frames=5)
        self.assertGreater(center(out,.05)[2],200)

    def test_phone_rotation_and_padded_audio(self):
        original=self.root/'sensor.mp4'
        phone=self.root/'phone.mov'
        out=self.root/'portrait.mp4'
        color(original,'blue',frames=12,audio=False)
        ff('-display_rotation:v:0','90','-i',original,'-f','lavfi','-i',
           'anullsrc=r=48000:cl=stereo:d=0.54','-c:v','copy','-c:a','aac',phone)
        meta=pipe.probe(phone)
        self.assertEqual((meta['width'],meta['height']),(128,192))
        self.assertAlmostEqual(meta['duration'],.5)
        pipe.upscale(phone,out,dict(export='720',ratio='auto'),self.update,cancel)
        self.assert_video(out,(720,1280),.5,frames=12)
        self.assertEqual((pipe.probe(out)['width'],pipe.probe(out)['height']),(720,1280))

    def test_join_preserves_order_and_sound(self):
        red,blue=self.root/'first.mp4',self.root/'second.mp4'
        color(red,'red')
        color(blue,'blue')
        out=self.root/'two colors.mp4'
        pipe.join([red,blue],self.root,out,cancel)
        self.assert_video(out,(192,128),1.,frames=24)
        self.assertGreater(center(out,.25)[0],200)
        self.assertGreater(center(out,.75)[2],200)
        repeated=self.root/'long.mp4'
        pipe.join([red,blue]*12,self.root,repeated,cancel)
        self.assert_video(repeated,(192,128),12.,frames=288)
        self.assertGreater(center(repeated,11.75)[2],200)

    def test_audio_and_image_video_montage(self):
        wave=self.root/'silent track.wav'
        ff('-f','lavfi','-i','anullsrc=r=44100:cl=stereo:d=2.15','-c:a','pcm_s16le',wave)
        self.assertEqual(pipe.estimate_grid(wave),(120,0.))
        self.assertEqual(pipe.estimate_grid(wave,113),(113,0.))
        photo=self.root/'red photo.png'
        Image.new('RGB',(90,120),(255,0,0)).save(photo)
        vid=self.root/'blue clip.mp4'
        color(vid,'blue',frames=4,audio=False)
        for style in ('clean','pulse'):
            with self.subTest(style=style):
                dest=self.root/(style+'.mp4')
                pipe.montage(dict(export='720',ratio='square',style=style,beats=1,bpm=120),
                             dict(soundtrack=[wave],visuals=[photo,vid]),dest,self.update,cancel,self.root)
                self.assert_video(dest,(720,720),2.15)
                for t,primary in ((.2,0),(.7,2),(1.2,0),(1.7,2)):
                    self.assertGreater(center(dest,t)[primary],190)
                self.assertEqual(self.reports[-1][0],100)

    def test_generate_long_video_uses_precise_bridge(self):
        # H3 overshoots the requested duration by several frames. Only the
        # single green frame immediately after the retained range is correct.
        for model,with_audio in [('h3',True),('wan',False)]:
            calls=[]
            def fake_generate(base,shot,start,raw,report,stopped):
                if calls:
                    with Image.open(start) as im:
                        r,g,b=im.convert('RGB').getpixel((95,63))
                    self.assertTrue(g>200 and r<45 and b<45, (r,g,b))
                else:
                    self.assertIsNone(start)
                calls.append(shot)
                bridge=shot['duration']*24
                draw=f"drawbox=w=iw:h=ih:c=lime:t=fill:enable='eq(n,{bridge})'"
                color(raw,'red' if len(calls)==1 else 'blue',frames=shot['frames'],
                      audio=with_audio,filters=draw)
                report(100,'Rendered synthetic color clip')
            with self.subTest(model=model),patch.object(pipe.engine,'generate',side_effect=fake_generate):
                cfg=dict(model=model,seed=4294967295,duration=8,extend=True,prompt='color',
                         shots='one\ntwo',export='original',audio=with_audio)
                dest=self.root/(model+'.mp4')
                pipe.generate_video('',cfg,None,dest,self.update,cancel,self.root)
                self.assertEqual([s['duration'] for s in calls],[4,4])
                self.assertEqual([s['seed'] for s in calls],[4294967295,0])
                self.assertEqual([s['prompt'] for s in calls],['color one','color two'])
                self.assert_video(dest,(192,128),8.,audio=with_audio,frames=192)
                self.assertGreater(center(dest,3.85)[0],200)
                self.assertGreater(center(dest,4.12)[2],200)
                self.assertFalse(any(p.is_dir() for p in self.root.iterdir()))

    def test_cancel_before_transcode(self):
        out=self.root/'should-not-exist.mp4'
        with self.assertRaises(pipe.engine.Cancelled):
            pipe.convert([],out,lambda:True)
        self.assertFalse(out.exists())


if __name__=='__main__':
    unittest.main()

