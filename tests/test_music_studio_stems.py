"""Four-stem offline tests. The injected sessions estimate deterministic synthetic ratios."""
from __future__ import annotations

import hashlib
from pathlib import Path
import shutil
import sys
import types
import unittest
from unittest.mock import Mock, patch
import wave

import numpy as np

import test_server as api
import engine
import model_manager as mm
import music_studio as studio
import music_studio_stems as stems
import runtimes


class Predictor:
    def __init__(self, strength):
        self.strength = strength
        self.calls = 0

    def run(self, outputs, data):
        values = data['x']
        assert outputs == ['y']
        assert values.shape == (2, 1, 512, 1024) and values.dtype == np.float32
        assert (values >= 0).all() and np.isfinite(values).all()
        self.calls += 1
        return [np.full(values.shape, self.strength, np.float32)]


class FourStemTests(unittest.TestCase):
    def setUp(self):
        api.StudioTests.setUp(self)
        self.models = {name: Predictor(n+1) for n, name in enumerate(mm.SPLEETER)}
        self.app.available.update(edit=True, spleeter4=True, mdx=False)
        self.asset = dict(id='c'*32+'.wav', name='Noise.wav')
        self.mix = self.app.inputs/'Assets'/self.asset['id']
        self.mix.parent.mkdir(exist_ok=True)
        self.job = dict(model='music', musicOperation='remix', separator='spleeter4',
                        assets={'source':[self.asset]}, format='wav')

    def noise(self, samples):
        data = np.random.default_rng(48).integers(-12000, 12001, size=(samples, 2), dtype=np.int16)
        with wave.open(str(self.mix), 'wb') as out:
            out.setparams((2,2,44100,0,'NONE','NONE'))
            out.writeframes(data.tobytes())
        return data

    def test_pinned_graphs_immutable_config_and_runtime(self):
        self.assertEqual(set(mm.SPLEETER), {'vocals','drums','bass','other'})
        self.assertEqual(tuple(mm.SPLEETER.values()), mm.CATALOG['spleeter4'].files)
        self.assertEqual(sum(a.size for a in mm.SPLEETER.values()), 157444012)
        self.assertEqual(runtimes._PACKAGES['spleeter4'], runtimes._PACKAGES['mdx'])
        self.assertNotIn('spleeter4',mm._LEGACY)
        for name, item in mm.SPLEETER.items():
            self.assertRegex(item.url, r'/resolve/[a-f0-9]{40}/'+name+r'\.onnx$')
            self.assertEqual(item.path, 'Stems/Spleeter4/'+name+'.onnx')
            self.assertEqual(len(item.sha256),64)
        fixture = self.root/'graph.onnx'
        fixture.write_bytes(b'approved')
        asset = mm.Artifact('Stems/Spleeter4/fixture.onnx','https://huggingface.co/org/pack/resolve/main/fixture.onnx',
                            8, hashlib.sha256(b'approved').hexdigest())
        with patch.object(self.app.models, 'find', return_value=fixture):
            self.assertEqual(stems._verified(self.app,asset), b'approved')
            fixture.write_bytes(b'modified')
            with self.assertRaisesRegex(ValueError,'changed'):
                stems._verified(self.app,asset)
            fake = Mock()
            with patch.dict(sys.modules, onnxruntime=fake), patch.dict(mm.SPLEETER,{'test':asset},clear=True):
                with self.assertRaises(ValueError):
                    stems._sessions(self.app,lambda:False)
                fake.InferenceSession.assert_not_called()

    def test_four_masks_recombine_across_blocks_including_first_and_last_samples(self):
        data = self.noise(stems._CHUNK + 571)
        paths = {name:self.root/(name+'.wav') for name in self.models}
        with patch.object(stems,'_sessions',return_value=self.models):
            stems.split(self.app,self.mix,paths,Mock(),lambda:False)
        recombined = np.zeros(data.shape,np.int32)
        for name,path in paths.items():
            with wave.open(str(path),'rb') as source:
                self.assertEqual(source.getframerate(),44100)
                self.assertEqual(source.getnframes(),len(data))
                pcm = np.frombuffer(source.readframes(len(data)),dtype='<i2').reshape(-1,2)
            recombined += pcm
            np.testing.assert_allclose(pcm, data.astype(np.float64)*(self.models[name].strength**2/30), atol=1)
            self.assertEqual(self.models[name].calls,2)
        np.testing.assert_allclose(recombined,data,atol=2)

    def test_solo_export_still_uses_all_graphs_and_bad_predictions_are_rejected(self):
        self.noise(4032)
        with patch.object(stems,'_sessions',return_value=self.models):
            stems.split(self.app,self.mix,{'bass':self.root/'bass.wav'},Mock(),lambda:False)
            self.assertTrue(all(model.calls==1 for model in self.models.values()))
            self.assertFalse((self.root/'vocals.wav').exists())
            self.models['drums'].strength=float('nan')
            with self.assertRaisesRegex(ValueError,'invalid spectrum'):
                stems.split(self.app,self.mix,{'drums':self.root/'invalid.wav'},Mock(),lambda:False)
            with self.assertRaises(engine.Cancelled):
                stems.split(self.app,self.mix,{'drums':self.root/'cancelled.wav'},Mock(),lambda:True)

    def test_backend_selection_and_missing_pack(self):
        self.noise(64)
        for role in ('mix','vocals','instrumental','drums','bass','other'):
            normalized,ext = studio.settings(self.app,dict(self.job,stem=role))
            self.assertEqual((normalized['stem'],ext),(role,'.wav'))
        for fields in (dict(separator='mdx',stem='drums'),dict(stem='../bass'),dict(drumGain=13),dict(separator='unknown')):
            with self.assertRaises(ValueError):
                studio.settings(self.app,dict(self.job,**fields))
        with patch.dict(self.app.available,spleeter4=False):
            with self.assertRaisesRegex(ValueError,'Spleeter'):
                studio.settings(self.app,self.job)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'),'Needs local FFmpeg')
    def test_end_to_end_four_input_export_and_channel_fader(self):
        import test_music_studio
        self.noise(44100)
        with patch.object(stems,'_sessions',return_value=self.models):
            tracks=[]
            for i, changes in enumerate(({}, dict(drumGain=-12,bassGain=-12,otherGain=-12,leadGain=-12),
                                         dict(stem='bass'))):
                normalized,ext = studio.settings(self.app,dict(self.job,**changes))
                target = self.root/(str(i)+ext)
                studio.generate(self.app,normalized,target,Mock(),lambda:False)
                tracks.append(test_music_studio.channel(target))
            self.assertEqual(len(tracks[0]),48000)
            self.assertAlmostEqual(np.std(tracks[1])/np.std(tracks[0]),10**(-12/20),delta=.005)
            self.assertAlmostEqual(np.std(tracks[2])/np.std(tracks[0]),9/30,delta=.005)


if __name__ == '__main__':
    unittest.main()
