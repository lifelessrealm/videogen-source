"""Check actual Comfy graph inputs and multi-shot data flow without model inference."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import engine
import h3
import pipeline
import server


class FineTuningTests(unittest.TestCase):
    params = dict(model='wan', quality='standard', ratio='wide', duration=5,
                  steps=55, prompt='Wind in the trees.', seed=91)

    def test_graphs(self):
        s=server.settings(dict(self.params,cfg=6.8,shift=4.5,tile='small',camera='orbit',
                               lens='portrait',sampler='heun',scheduler='normal'))
        g=engine.workflow(s)
        self.assertEqual(g['3']['inputs']['cfg'],6.8)
        self.assertEqual(g['48']['inputs']['shift'],4.5)
        self.assertEqual(g['8']['inputs']['tile_size'],256)
        self.assertIn('85 mm',g['6']['inputs']['text'])
        self.assertIn('orbit',g['6']['inputs']['text'])
        self.assertEqual(g['3']['inputs']['sampler_name'],'heun')
        self.assertEqual(g['3']['inputs']['scheduler'],'normal')
        h=h3.build_graph(server.settings(dict(self.params,model='h3',camera='push',
                                             sampler='euler',scheduler='beta')))
        self.assertEqual(h['52']['inputs']['scheduler'],'beta')
        self.assertEqual(h['54']['inputs']['sampler_name'],'euler')
        self.assertIn('dolly',h['55']['inputs']['prompt'])
        self.assertEqual(s['prompt'],self.params['prompt'])

    def test_camera_directions_reach_both_video_models(self):
        for camera,phrase in [('panleft','to the left'),('panright','to the right'),('rise','rises vertically')]:
            for model in ('wan','h3'):
                with self.subTest(camera=camera,model=model):
                    settings=server.settings(dict(self.params,model=model,camera=camera,lens='portrait'))
                    prompt=(engine.workflow(settings)['6']['inputs']['text'] if model=='wan'
                            else h3.build_graph(settings)['55']['inputs']['prompt'])
                    self.assertIn(self.params['prompt'],prompt)
                    self.assertIn(phrase,prompt)
                    self.assertIn('85 mm',prompt)
                    self.assertEqual(settings['prompt'],self.params['prompt'])

    def test_validation_and_defaults(self):
        for edits in [dict(cfg=15),dict(shift=True),dict(steps=81),dict(tile='big'),dict(sampler='node'),
                      dict(model='h3',sampler='uni_pc'),dict(scheduler='unsafe'),dict(seedMode=1),
                      dict(continuity='none'),dict(camera='false'),dict(lens=['macro'])]:
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                server.settings(dict(self.params, **edits))
        self.assertEqual(server.settings(self.params)['sampler'],'uni_pc')
        self.assertEqual(server.settings(dict(self.params,model='h3'))['sampler'],'res_multistep')

    def test_shot_continuity(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for mode in ('first','cut','bridge'):
                sources=[]
                def generate(base,s,source,out,*args):
                    sources.append((s['seed'],source.name if source else None))
                    out.touch()
                def touch(args,target,*a,**kw):
                    target.touch()
                with patch.object(engine,'generate',generate),patch.object(pipeline,'convert',touch):
                    s=server.settings(dict(self.params,duration=10,extend=True,continuity=mode,
                                           seedMode='locked' if mode=='cut' else 'increment'))
                    pipeline.generate_video('',s,root/'first.png',root/'final.mp4',lambda *_:None,lambda:False,root)
                self.assertEqual(sources,[(91,'first.png'),(91 if mode=='cut' else 92,
                                         dict(cut=None,first='first.png',bridge='bridge0.png')[mode])])
