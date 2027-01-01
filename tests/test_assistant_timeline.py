"""Validate reviewable assistant plans without a model, media files, or provider requests."""
import json
from pathlib import Path
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'site' / 'studio'))
import assistant as a
import editor
import fonts


def point(at=0, zoom=100, x=50, y=50):
    return dict(at=at, zoom=zoom, x=x, y=y)


class AssistantTimeline(unittest.TestCase):
    def setUp(self):
        self.t = dict(visuals=3, sound=2, captions=1, visualKinds=['video', 'video', 'image'],
                      soundRoles=['dialogue', 'music'], fonts=['Anton', 'My Local Font'])
        self.context = dict(tool='editor', timeline=self.t)
        self.beat = dict(type='beat_sync', index=2, beats=4)
        self.duck = dict(type='smart_audio', index=2, level='balanced')
        self.trim = dict(type='trim_silence', track='sound', index=1)
        self.motion = dict(type='motion', index=1, preset='push', zoom=135, easing='smooth')
        self.custom = dict(type='motion', index=2, keyframes=[point(), point(100, 145, 75, 20)])
        self.visual = dict(type='clip', track='visuals', index=2, look='cinema')
        self.sound = dict(type='clip', track='sound', index=2, volume=75)
        self.caption = dict(type='caption', text='Morning', font='Anton')
        self.render = dict(type='render', target='editor')
        self.plan = [
            dict(self.sound, role='music', clean=False),
            self.beat, self.duck,
            dict(self.visual, trim=.4, seconds=5.4, transition='hblur', overlap=.3),
            self.motion, self.custom,
            dict(self.trim, threshold=-38, padding=.1, pause=.6),
            dict(self.caption, style='title', size=10, at=1, seconds=4, animation='stamp',
                 color='#ffffff', bold=False, italic=True, box=True, boxColor='transparent',
                 stroke='#010203', outline=1, shadow=3, x=50, y=90),
            dict(type='timeline', export='hd', fps=30), self.render
        ]

    def test_local_model_conventions_stay_reviewable(self):
        steps=[dict(self.beat,beats=[4]),dict(type='motion',index=2,preset='push',speed=.5),
               dict(type='clip',track='visuals',index=2,transition='Whip Blur'),
               dict(type='render',target='video')]
        actions=a._response(json.dumps(dict(text='Plan',actions=steps)),self.context)['actions']
        self.assertEqual(actions[0],self.beat)
        self.assertEqual(actions[1],dict(type='motion',index=2,preset='push',zoom=117.5))
        self.assertEqual(actions[2]['transition'],'hblur')
        self.assertEqual(actions[3],self.render)
        self.assertEqual(a._timeline_aliases(steps, {})[-1]['target'],'video')
        for bad in ([1,4],[True],['4'],[1234]):
            with self.assertRaises(a.Invalid):
                a._response(json.dumps(dict(text='Plan',actions=[dict(self.beat,beats=bad)])),self.context)

    def test_explicit_short_trim_cannot_supply_the_next_beat(self):
        short = dict(self.visual, index=1, seconds=2.5)
        beat = dict(self.beat, beats=8, bpm=120)
        with self.assertRaisesRegex(a.Invalid, 'shortened below the beat interval'):
            a._validate_actions([short,beat],self.context)
        for steps in ([dict(short,seconds=4),beat], [dict(short,index=3),beat], [short,self.beat]):
            self.assertEqual(a._validate_actions(steps,self.context),steps)

    def test_compact_retries_once_without_cloud_or_partial_edits(self):
        invalid=json.dumps(dict(text='Plan',actions=[dict(self.motion,keyframes=[point()])]))
        request=[dict(role='user',content='Animate the current shot')]
        correction=json.dumps(dict(text='Plan',actions=[self.motion]))
        for retry,expected in [(correction,'done'),(invalid,'error'),
                                (json.dumps(dict(text='Rejected',actions=[dict(type='project',name='Other')])),'error')]:
            worker=a.Assistant(SimpleNamespace(stop=threading.Event()))
            with patch.object(a,'_local',side_effect=[invalid,retry]) as infer:
                worker._work('local','qwen8gguf',request,self.context,True)
                self.assertEqual(infer.call_count,2)
                self.assertFalse(infer.call_args.args[3])
                self.assertEqual(worker.result['status'],expected)
                self.assertEqual(worker.result.get('actions',[]),[self.motion] if expected=='done' else [])
        worker=a.Assistant(SimpleNamespace(stop=threading.Event()))
        with patch.object(a.cloud,'conversation',return_value=invalid) as cloud:
            worker._work('openai','model',request,self.context,False)
            cloud.assert_called_once()
            self.assertEqual(worker.result['status'],'error')

    def test_compact_plan_is_data_only_and_retains_all_requested_actions(self):
        model = MagicMock()
        model.generate.return_value = json.dumps(dict(text='Review the timeline.', actions=self.plan))
        app = SimpleNamespace(stop=threading.Event(), available={'qwen8gguf': True},
                              projects=SimpleNamespace(planner=threading.Lock()), models=MagicMock(busy=False))
        bot = a.Assistant(app)
        payload = dict(action='start', model='qwen8gguf', context=self.context, messages=[
            dict(role='user', content='Sync to every four beats, duck the music, remove speech gaps, '
                                      'add camera motion and a title, then export in HD.')])
        with (patch.dict(sys.modules, local_gguf=model), patch.object(a.cloud, 'conversation') as remote,
              patch.object(editor, 'generate') as export, patch('rhythm.analyze') as analyze):
            start = bot.handle(payload)
            bot.thread.join(3)
            result = bot.handle(dict(action='poll', id=start['id']))
            self.assertEqual(result['status'], 'done', result)
            self.assertEqual(result['actions'], self.plan)
            remote.assert_not_called()
            analyze.assert_not_called()
            export.assert_not_called()
        _, instructions, history, *_ = model.generate.call_args.args
        for name in ('beat_sync', 'smart_audio', 'trim_silence', 'motion', 'caption', 'clip'):
            self.assertIn(name, instructions)
        self.assertIn('"target":"editor"', instructions)
        self.assertIn('"soundRoles":["dialogue","music"]', str(history))
        self.assertIn('My Local Font', str(history))

    def test_only_selected_non_file_context_and_no_custom_fonts_in_cloud(self):
        self.t.update(files=['private.wav'], id='internal', path='private', lyrics='secret')
        self.t['fonts'] += ['../private.ttf', 'u'+'a'*64, 'Anton', 'Bungee', 'My,Invalid', None]
        cloud = a._context(self.context)
        self.assertEqual(cloud['timeline']['fonts'], ['Anton', 'Bungee'])
        local = a._context(self.context, local=True)
        self.assertEqual(local['timeline']['fonts'], ['Anton', 'My Local Font', 'Bungee'])
        for context in (cloud, local):
            self.assertNotIn('private', str(context))
            self.assertNotIn('secret', str(context))
        self.t.update(soundRoles=['music', 'private.wav'], visualKinds=['image'],
                      fonts=['Local '+str(i) for i in range(50)])
        cleaned = a._context(self.context, local=True)['timeline']
        self.assertEqual(len(cleaned['fonts']), 48)
        self.assertNotIn('soundRoles', cleaned)
        self.assertNotIn('visualKinds', cleaned)

        app = SimpleNamespace(stop=threading.Event())
        bot = a.Assistant(app)
        payload = dict(action='start', provider='openai', model='test', context=self.context,
                       messages=[dict(role='user', content='What can I edit?')])
        with patch.object(a.cloud, 'conversation', return_value='Advice') as remote:
            self.assertEqual(bot.handle(payload, native=True)['status'], 'error')
            self.assertEqual(bot.handle(dict(payload, confirmed=True))['status'], 'error')
            remote.assert_not_called()
            bot.handle(dict(payload, confirmed=True), native=True)
            bot.thread.join(3)
            remote.assert_called_once()
            self.assertNotIn('Local 0', str(remote.call_args.args[3]))
            self.assertNotIn('private', str(remote.call_args.args[3]))

    def test_valid_points_and_editor_bounds(self):
        self.assertEqual(a._validate_actions(self.plan, self.context), self.plan)
        for action in (
            dict(self.beat, beats=16, bpm=760), dict(self.beat, beats=1, bpm=15),
            dict(self.duck, level='off'), dict(self.trim, track='visuals', padding=0, pause=.2, threshold=-65),
            dict(self.trim, padding=.5, pause=5, threshold=-15),
            dict(self.custom, keyframes=[point(i, 400, 0, 100) for i in range(12)], easing='linear'),
            dict(type='motion', preset='reset', index=3),
            dict(self.visual, trim=86400, seconds=1800, transition='inherit', overlap=2),
            dict(self.sound, trim=0, seconds=.1, volume=75.5, speed=1.7, clean=True, role='effects'),
            dict(self.caption, text='A'*500, at=0, seconds=.05, size=25, outline=10, shadow=0, x=0, y=100),
            dict(self.caption, seconds=1800, size=2, color='transparent', stroke='transparent', boxColor='#FEfD12')
        ):
            with self.subTest(action):
                self.assertEqual(a._validate_actions([action], self.context), [action])
        for family in (*fonts.SYSTEM, *fonts.BUNDLED, 'My Local Font', 'Łódź (日本語)'):
            action = dict(self.caption, font=family)
            self.assertEqual(a._validate_actions([action], self.context), [action])
        self.assertEqual(a._validate_actions([dict(self.caption, font='anton')], self.context), [self.caption])
        self.assertEqual(a._validate_actions([dict(self.caption, font='my local font')], self.context)[0]['font'],
                         'My Local Font')
        self.assertEqual(set(a._RULES['timeline']['transition'].split('|')), set(editor.TRANSITIONS))
        self.assertEqual(set(a._RULES['caption']['animation'].split('|')), set(editor.MOTIONS))

    def test_invalid_action_invalidates_entire_plan(self):
        invalid = [
            dict(type='beat_sync', index=1), dict(self.beat, bpm=None), dict(self.beat, bpm=0),
            dict(self.beat, bpm=float('nan')), dict(self.beat, beats=3), dict(self.beat, beats=True),
            dict(self.beat, index=0), dict(self.duck, level='auto'), dict(self.duck, index=3),
            dict(self.trim, threshold=-14), dict(self.trim, pause=.1), dict(self.trim, padding=-.01),
            dict(self.trim, track='visuals', index=3), dict(self.trim, track='voice'),
            dict(self.trim, path='private.wav'), dict(self.trim, id='job.'+'a'*24),
            dict(self.motion, index=4), dict(self.motion, easing='easeIn'), dict(self.motion, preset='move'),
            dict(type='motion', index=1), dict(self.motion, keyframes=[point()]), dict(self.custom, zoom=135),
            dict(self.custom, keyframes=[point(i) for i in range(13)]),
            dict(self.custom, keyframes=[]), dict(self.custom, keyframes=[point(5), point(2)]),
            dict(self.custom, keyframes=[point(), point(.00001)]),
            dict(self.custom, keyframes=[{'at': 42}]), dict(self.custom, keyframes=[dict(point(), command='test')]),
            dict(self.custom, keyframes=[point(zoom=99)]), dict(self.custom, keyframes=[point(y=False)]),
            dict(self.custom, keyframes=[point(float('inf'))]), dict(self.custom, keyframes=[None]),
            dict(self.visual, role='dialogue'), dict(self.visual, clean=False),
            dict(self.visual, index=3, trim=.2), dict(self.visual, index=3, muted=True),
            dict(self.sound, transition='cut'), dict(self.sound, overlap=1), dict(self.sound, seconds=.01),
            dict(self.sound, trim=86401), dict(self.sound, clean=1), dict(self.visual, transition='unknown'),
            dict(self.caption, size=27), dict(self.caption, outline=-1), dict(self.caption, x=101),
            dict(self.caption, y=-.1), dict(self.caption, box='true'), dict(self.caption, stroke='red'),
            dict(self.caption, bold=1), dict(self.caption, shadow=11), dict(self.caption, boxColor='#aa112233')
        ]
        invalid.extend(dict(self.caption, font=bad) for bad in
                       ('', ' ', 'u'+'a'*64, 'http://example.invalid', 'Arial,1', 'A\nB', 'x'*101, '../foo.ttf'))
        for step in invalid:
            with self.subTest(step), self.assertRaises(a.Invalid):
                a._validate_actions([self.motion, step, self.render], self.context)
        duplicate = ('{"text":"Review","actions":[{"type":"motion","index":1,"keyframes":'
                     '[{"at":0,"zoom":100,"x":10,"x":50,"y":50}]}]}')
        with self.assertRaises(a.Invalid):
            a._response(duplicate, self.context)

    def test_counts_render_and_sequence_scope(self):
        off = [dict(self.duck, index=1, level='off')]
        self.assertEqual(a._validate_actions(off, {'timeline': {'sound': 0}}), off)
        first = dict(type='video', prompt='A lake in autumn', duration=5)
        new, last = (dict(type='sequence', source=s) for s in ('new', 'last'))
        for actions in ([first, self.motion, self.caption, new], [self.motion, last], [self.caption]*12):
            self.assertEqual(a._validate_actions(actions, {}), actions)
        for actions, context in (
            ([self.beat], {'timeline': {'visuals': 1}}),
            ([self.beat], {'timeline': {'sound': 0}}),
            ([self.caption], {'timeline': {'captions': 2000}}),
            ([self.render], {'timeline': {'visuals': 0}}),
            ([self.caption]*13, {}), ([self.motion, dict(self.render, target='video')], self.context),
            ([first, self.custom, new], {}), ([self.trim, last], self.context),
            ([first, self.beat, new], {}), ([first, self.duck, new], {}),
            ([first, self.motion, new], self.context),
            ([first, dict(self.visual, index=1, seconds=1), dict(self.caption, at=1), new], {})
        ):
            with self.subTest(actions), self.assertRaises(a.Invalid):
                a._validate_actions(actions, context)


if __name__ == '__main__':
    unittest.main()
