"""The timeline and voice fixtures generate synthetic solids and silence only."""
from pathlib import Path
import shutil
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_editor as edits
import test_voice as vocals
import test_timeline_speech as speech
from workspace import Workspace
import editor
import media
import voice


class Branding(unittest.TestCase):
    setUp = edits.EditorTest.setUp
    render = edits.EditorTest.render

    def test_only_uploaded_images_and_valid_layout(self):
        mark = dict(id=self.blue, name='mark.png')
        for fields in (dict(id='job.'+'f'*24), dict(id='../'+self.blue), dict(id='a'*32+'.svg'),
                       dict(width=0), dict(corner='[test]'), dict(opacity=101), dict(width=True)):
            with self.subTest(fields=fields),self.assertRaises(ValueError):
                editor.settings(self.app, dict(self.source,logo={**mark,**fields}))

    def test_karaoke_word_timing_and_validation(self):
        cue=dict(text="First second third",at=0,seconds=1,color="#ffa000",waitingColor="#ffffff")
        for invalid in ([0,.2], [0,.4,.2], [0,.2,1.1], [0,True,1], [.1,.2,.3], 'invalid'):
            with self.subTest(invalid=invalid),self.assertRaises(ValueError):
                editor.settings(self.app,dict(self.source,captions=[dict(cue,karaoke=invalid)]))
        good=dict(cue,karaoke=[0,.18,.72])
        data,_=editor.settings(self.app,dict(self.source,captions=[good]))
        path=self.root/'words.ass'
        editor._subtitles(path,data)
        contents=path.read_text('utf-8-sig')
        self.assertIn(r'{\k18}First {\k54}second {\k28}third',contents)
        self.assertIn('&H00FFFFFF',contents.upper())

    @unittest.skipUnless(editor.available(),'FFmpeg required')
    def test_export_highlights_at_a_measured_word_boundary(self):
        # The second word starts at 0.4s. Both samples share the same solid red background.
        out=self.render(captions=[dict(text='TEST TEST',karaoke=[0,.4],style='title',seconds=1,
                                       color='#00ff00',waitingColor='#ffffff')])
        def green_pixels(t):
            frame=edits.ff('-ss',t,'-i',out,'-an','-vf','crop=420:150:640:285',
                           '-frames:v',1,'-f','rawvideo','-pix_fmt','rgb24','pipe:1')
            return sum(1 for r,g,b in zip(frame[0::3],frame[1::3],frame[2::3]) if g>140 and r<110 and b<110)
        self.assertGreater(green_pixels(.6),green_pixels(.2)+100)


@unittest.skipUnless(editor.available(),'FFmpeg required')
class TimedWords(unittest.TestCase):
    setUp=speech.TimelineSpeechTests.setUp

    def test_local_transcription_uses_individual_word_starts(self):
        self.payload['autoCaption']['words']=1
        settings,ext=media.settings(self.app,self.payload)
        self.assertEqual(ext,'.srt')
        with speech.fake_whisper() as call:
            speech.timeline_speech.generate(self.app,settings,self.target,lambda *args:None,lambda:False)
        self.assertTrue(call.call_args.kwargs['word_timestamps'])
        cues=self.target.read_text(encoding='utf-8')
        self.assertEqual(cues.count('-->'),5)
        self.assertIn('00:00:00,750 --> 00:00:01,100\nclouds',cues)


@unittest.skipUnless(editor.available(),'FFmpeg required')
class BrandExport(unittest.TestCase):
    setUp=edits.EditorTest.setUp
    render=edits.EditorTest.render

    def test_brand_logo_is_visible_across_timeline_cuts(self):
        from PIL import Image
        key = 'c'*32+'.png'
        Image.new('RGBA',(100,100),(0,255,0,255)).save(self.assets/key)
        path = self.render(logo=dict(id=key,name='mark.png',width=14,opacity=100,corner='tr'))
        for second in (.3, .95):
            def sample(x):
                return tuple(edits.ff('-ss',second,'-i',path,'-an','-vf',f'crop=10:10:{x}:50',
                                      '-frames:v',1,'-f','rawvideo','-pix_fmt','rgb24','pipe:1')[:3])
            r,g,b = sample(1200)
            self.assertGreater(g,200)
            self.assertLess(max(r,b),50)
            self.assertLess(sample(50)[1],50)


class SingerPermission(unittest.TestCase):
    setUp = edits.EditorTest.setUp

    def test_format_and_consent_checked_when_enqueuing(self):
        key = 'a'*32+'.wav'
        folder = self.app.inputs/'Assets'
        folder.mkdir(exist_ok=True)
        vocals.silence(folder/key,1.5)
        ref = [dict(id=key,name='sample.wav')]
        payload = dict(model='voice',assets=dict(source=ref,reference=ref))
        for invalid in [dict(),dict(authorized='yes'),dict(authorized=1),dict(authorized=False),
                        dict(authorized=True,format='../wav')]:
            with self.subTest(opts=invalid),self.assertRaises(ValueError):
                media.settings(self.app,{**payload,**invalid})
        for fmt in ('wav','flac','mp3'):
            settings,ext = media.settings(self.app,dict(payload,authorized=True,format=fmt))
            self.assertEqual(ext,'.'+fmt)
            self.assertIs(settings['authorized'],True)

    def test_brand_profiles_persist_separately(self):
        api=Workspace(self.root).handle
        profiles=[dict(name='Ink',font='Arial',color='#231231',stroke='#ffffff')]
        self.assertEqual(api(dict(action='profiles',kind='brand',items=profiles))['items'],profiles)
        self.assertEqual(api(dict(action='profiles',kind='brand'))['items'],profiles)
        self.assertEqual(api(dict(action='profiles',kind='voice'))['items'],[])


@unittest.skipUnless(shutil.which('ffmpeg'),'FFmpeg required')
class LosslessVocals(unittest.TestCase):
    setUp = vocals.VoiceTests.setUp
    fixtures = vocals.VoiceTests.fixtures
    render = vocals.VoiceTests.render
    cli = vocals.VoiceTests.cli

    def test_wav_and_flac_are_not_relabelled_mp3(self):
        self.fixtures()
        for ext,header in [('wav',b'RIFF'),('flac',b'fLaC')]:
            self.target=self.root/('result.'+ext)
            with patch.object(voice,'_run',side_effect=self.cli):
                self.render(authorized=True)
            self.assertEqual(self.target.read_bytes()[:4],header)
