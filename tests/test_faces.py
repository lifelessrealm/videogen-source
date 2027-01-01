"""No personal media, downloads or live inference are needed for these checks."""
import importlib.util
import os
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

sys.path.insert(0,str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import faces

ID_A = np.array([1.,0.,0.],np.float32)
ID_B = np.array([0.,1.,0.],np.float32)


def face(who=ID_A, delta=0.):
    return faces.Face(faces.CROP+delta,who.copy(),.95)


class FakeModels:
    def __init__(self,**kw): pass
    def detect(self,frame): return [face()]
    def project(self,vec): return vec
    def swap(self,frame,points,latent,strength,fine):
        out=frame.copy()
        out[20:64,20:64]=[10,20,220]
        return out


class FaceTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name)
        self.src=self.root/'source.png'
        Image.new('RGBA',(180,130),(5,10,20,183)).save(self.src)
        self.settings={'reference':self.src,'match':self.src,'detail':'fine'}
        self.report=[]
        self.emit=lambda p,m:self.report.append((p,m))

    def test_manifest(self):
        self.assertEqual(sum(m['size'] for m in faces.MANIFEST),452301892)
        for item in faces.MANIFEST:
            self.assertRegex(item['sha256'],'^[a-f0-9]{64}$')
            self.assertTrue(item['url'].endswith('/'+Path(item['path']).name))

    def test_similarity(self):
        # A scale, rotation and translation must be recovered without a mirror.
        R=np.array([[.75,-.25],[.25,.75]])
        points=faces.CROP@R.T+[8,14]
        for size in (112,128,256):
            M=faces._transform(points,size)
            out=points@M[:,:2].T+M[:,2]
            target=faces.CROP if size==112 else (faces.CROP+[8,0])*size/128
            np.testing.assert_allclose(out,target,atol=.0001)
            self.assertGreater(np.linalg.det(M[:,:2]),0.)

    def test_track_lock_and_reacquire(self):
        track=faces.Track()
        with self.assertRaises(ValueError):
            track.select([face(),face(ID_B)])
        self.assertIsNotNone(track.select([face()]))
        self.assertIsNone(track.select([face(ID_B)]))
        self.assertIsNone(track.select([]))
        self.assertIsNone(track.select([face(),face()]))
        points=track.select([face(ID_B),face(delta=7)])
        np.testing.assert_allclose(points,faces.CROP+7)
        self.assertEqual(track.matched,2)
        self.assertLess(track.select([face(delta=7.1)])[0,0],faces.CROP[0,0]+7.1)

    def test_ambiguous_reference(self):
        fake=FakeModels()
        fake.detect=lambda _: [face(),face(ID_B)]
        with self.assertRaisesRegex(ValueError,'just one person'):
            faces._identity([self.src],fake,lambda:False)

    def test_rgba_still(self):
        target=self.root/'new.png'
        with patch.object(faces,'Models',FakeModels):
            faces.generate('',self.settings,self.src,target,self.emit,lambda:False)
        with Image.open(target) as im:
            self.assertEqual(im.getpixel((0,0)),(5,10,20,183))
            self.assertEqual(im.getpixel((40,40)),(220,20,10,183))
        self.assertEqual(self.report[-1][0],100)

    def test_refuse_missing_identity(self):
        target=self.root/'new.png'
        with patch.object(faces,'Models',FakeModels),patch.object(faces,'_identity',side_effect=[ID_A,ID_B]):
            with self.assertRaisesRegex(ValueError,'No matching'):
                faces.generate('',self.settings,self.src,target,self.emit,lambda:False)
        self.assertFalse(target.exists())
        self.assertEqual(list(self.root.iterdir()),[self.src])

    def test_cancel(self):
        with self.assertRaises(faces.Cancelled):
            faces.generate('',self.settings,self.src,self.root/'new.png',self.emit,lambda:True)

    @unittest.skipUnless(os.environ.get('VIDEO_GEN_TEST_FACES')=='1','opt-in test of installed models')
    def test_installed_face_models(self):
        # A synthetic gradient exercises alignment and both networks without a person's media.
        root=Path(os.environ.get('VIDEO_GEN_ROOT','D:/Video Gen'))
        site=Path(sysconfig.get_path('purelib'))
        packages=site if (site/'cv2').is_dir() else root/'Packages'/'Faces'
        with patch.object(faces,'WEIGHTS',root/'Models'),patch.object(faces,'PACKAGES',packages):
            net=faces.Models()
        x=np.indices((224,224)).sum(axis=0).astype(np.uint8)
        img=np.repeat(x[:,:,None],3,axis=2)
        self.assertEqual(net.detect(img),[])
        emb=faces._unit(net.enc.run((faces._tensor(img[:112,:112])-127.5)/127.5))
        self.assertEqual(emb.shape,(512,))
        latent=net.project(emb)
        self.assertEqual(latent.shape,(1,512))
        for fine in [False,True]:
            out=net.swap(img,faces.CROP*2,latent,1.,fine)
            self.assertEqual(out.shape,img.shape)
            self.assertTrue(np.any(out!=img))
            np.testing.assert_array_equal(out[0,0],img[0,0])

    @unittest.skipUnless(importlib.util.find_spec('av') and shutil.which('ffmpeg'),'needs bundled PyAV and FFmpeg')
    def test_video_preserves_audio_duration_and_frame_count(self):
        import av
        clip=self.root/'original clip.mp4'
        out=self.root/'replaced clip.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=blue:s=160x128:d=1:r=24000/1001',
                        '-f','lavfi','-i','anullsrc=r=44100:cl=stereo:d=1','-c:v','libx264','-c:a','aac',
                        str(clip)],check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        with patch.object(faces,'Models',FakeModels):
            faces.generate('',self.settings,clip,out,self.emit,lambda:False)
        with av.open(str(out)) as media:
            self.assertEqual(len(media.streams.audio),1)
            self.assertEqual(media.streams.audio[0].channels,2)
            self.assertAlmostEqual(media.duration/av.time_base,1.,delta=.05)
            frames=list(media.decode(video=0))
            self.assertEqual(len(frames),24)
            self.assertGreater(frames[-1].to_ndarray(format='rgb24')[36,36,0],180)
            self.assertAlmostEqual(frames[-1].time,float(23*Fraction(1001,24000)),delta=.001)
        self.assertGreater(len(list(faces._reference_frames(clip,lambda:False))),1)
        self.assertEqual(self.report[-1][0],100)


if __name__=='__main__':
    unittest.main()

