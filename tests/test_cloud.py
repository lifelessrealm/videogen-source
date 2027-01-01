"""Cloud assistant contract checks. The credential store and TLS client are fakes."""
import io
import json
from pathlib import Path
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import cloud


class CloudTests(unittest.TestCase):
    key = 'unit-test-synthetic-credential'
    prompt = 'Two cranes fly over the lake at dawn.'

    def setUp(self):
        self.saved = {}
        self.store = Mock(spec=['get_password', 'set_password', 'delete_password'])
        self.store.get_password.side_effect = lambda service, k: self.saved.get((service, k))
        self.store.set_password.side_effect = lambda service, k, v: self.saved.update({(service, k): v})
        self.store.delete_password.side_effect = lambda service, k: self.saved.pop((service, k))
        self.mock_vault = self.enterContext(patch.object(cloud, '_vault', return_value=self.store))
        self.enterContext(patch.object(cloud, '_session', {}))
        self.enterContext(patch.object(cloud, '_sending', threading.Lock()))
        self.enterContext(patch.dict(sys.modules, certifi=SimpleNamespace(where=lambda: 'fake-ca-file')))
        self.tls = self.enterContext(patch.object(cloud.ssl, 'create_default_context'))
        self.network = self.enterContext(patch.object(cloud.http.client, 'HTTPSConnection'))
        self.client = self.network.return_value

    def call(self, action, provider='openai', **data):
        return cloud.handle(dict(provider=provider, action=action, **data))

    def send(self, action='prompt', provider='openai', **data):
        args = dict(text=self.prompt, model='example-1.2', confirmed=True)
        args.update(data)
        return self.call(action, provider, **args)

    def reply(self, value, status=200):
        body = io.BytesIO(value if isinstance(value, bytes) else json.dumps(value).encode())
        body.status = status
        self.client.getresponse.return_value = body

    def test_session_is_temporary_and_providers_are_independent(self):
        self.assertEqual(self.call('save', key=self.key), {'state': 'saved'})
        self.store.set_password.assert_called_once_with(cloud.SERVICE, 'openai', self.key)
        self.assertEqual(self.call('status', 'anthropic'), {'state': 'empty'})
        self.assertEqual(self.call('session', key='another-fake-session'), {'state': 'session'})
        self.assertEqual(self.call('status'), {'state': 'session'})
        self.reply({'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': 'Wide shot.'}]}]})
        self.send()
        self.assertEqual(self.client.request.call_args.kwargs['headers']['Authorization'],
                         'Bearer another-fake-session')
        self.call('clear')
        self.assertEqual(self.call('status'), {'state': 'saved'})
        self.assertEqual(self.call('remove'), {'state': 'removed'})
        self.store.delete_password.assert_called_once_with(cloud.SERVICE, 'openai')
        self.assertEqual(self.call('status'), {'state': 'empty'})
        self.assertFalse(self.saved)
        self.assertFalse(cloud._session)

    def test_unavailable_store_does_not_fall_back_to_disk(self):
        self.mock_vault.side_effect = OSError('internal diagnostic ' + self.key)
        failure = self.call('save', key=self.key)
        self.assertIn('error', failure)
        self.assertNotIn(self.key, str(failure))
        self.assertFalse(cloud._session)
        self.assertFalse(self.saved)
        self.assertEqual(self.call('session', key=self.key), {'state': 'session'})
        self.assertEqual(self.call('status'), {'state': 'session'})
        self.call('clear')
        self.assertFalse(cloud._session)
        self.network.assert_not_called()

    def test_invalid_or_unconfirmed_requests_stay_local(self):
        for key in ('', 'tiny', 'x'*513, 'x'*15+' key', 'x'*10+'\n'+'y'*10):
            self.assertIn('error', self.call('session', key=key))
        for args in (dict(confirmed=False), dict(confirmed=1), dict(confirmed='true'),
                     dict(model='https://example.invalid'), dict(model='a b'), dict(model='a\nb'),
                     dict(text='  '), dict(text='x'*2401), dict(action='plan', text='x'*6001),
                     dict(provider='unsupported'), dict(action='get')):
            self.assertIn('error', self.send(**args), args)
        self.mock_vault.assert_not_called()
        self.assertIn('error', self.send())  # Missing credential.
        self.network.assert_not_called()

    def test_openai_request_is_text_only_and_prompt_requires_usable_output(self):
        self.call('session', key=self.key)
        self.reply({'output': [
            {'type': 'reasoning', 'content': [{'type': 'output_text', 'text': 'ignored'}]},
            {'type': 'message', 'content': [{'type': 'output_text', 'text': ' Fly.'},
                                            {'type': 'output_text', 'text': 'Glide. '}]},
        ]})
        result = self.send(assets=['unrelated'], project='private')
        self.assertEqual(result, {'text': 'Fly.\nGlide.'})
        self.tls.assert_called_once_with(cafile='fake-ca-file')
        self.network.assert_called_once_with('api.openai.com', timeout=100, context=self.tls.return_value)
        args, kw = self.client.request.call_args
        self.assertEqual(args, ('POST', '/v1/responses'))
        self.assertEqual(kw['headers']['Authorization'], 'Bearer ' + self.key)
        self.assertNotIn('x-api-key', kw['headers'])
        self.assertEqual(json.loads(kw['body']), dict(
            model='example-1.2', input=self.prompt, store=False,
            instructions=cloud.INSTRUCTIONS['prompt'], max_output_tokens=5000))
        self.client.close.assert_called_once()
        for text in ('', 'x'*2401, self.key):
            self.reply({'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': text}]}]})
            response = self.send()
            self.assertIn('error', response)
            self.assertNotIn(self.key, str(response))

    def test_grok_session_and_provider_isolation(self):
        self.assertIn('error', self.call('session','xai',key='sk-foreign-key-example'))
        self.assertIn('error', self.call('session','openai',key='xai-foreign-key-example'))
        self.assertEqual(self.call('save','xai',key=self.key), {'state':'saved'})
        self.assertEqual(self.call('status','openai'), {'state':'empty'})
        self.assertEqual(self.call('status','anthropic'), {'state':'empty'})
        self.assertEqual(self.call('status','xai'), {'state':'saved'})
        self.assertIn('error', self.send(provider='xai',confirmed=False))
        self.assertIn('error', self.call('check','xai'))
        self.assertIn('error', self.call('check','openai',confirmed=True))
        self.network.assert_not_called()
        self.assertEqual(self.call('remove','xai'), {'state':'removed'})
        self.assertIn('error', self.call('check','xai',confirmed=True))
        self.network.assert_not_called()

    def test_grok_check_fetches_only_text_model_ids_from_fixed_host(self):
        self.call('session','xai',key=self.key)
        self.reply({'models':[
            {'id':'grok-4.7','aliases':['grok-4.7','grok-4.7-latest']},
            {'id':'latest','aliases':['grok-4.3']}, {'id':'grok-imagine-video'},
            {'id':'grok-audio','output_modalities':['audio']},
            {'id':'grok-bad/id'}, {'id':'grok-'+self.key}, None]})
        self.assertEqual(self.call('check','xai',confirmed=True,text='private',url='invalid'),
                         {'models':['grok-4.7','grok-4.3']})
        self.network.assert_called_once_with('api.grok.com',timeout=15,context=self.tls.return_value)
        self.client.request.assert_called_once_with('GET','/v1/language-models',
                                                   headers={'Authorization':'Bearer '+self.key})
        self.client.close.assert_called_once()
        self.reply(self.key.encode(),401)
        result=self.call('check','xai',confirmed=True)
        self.assertIn('401',result['error'])
        self.assertNotIn(self.key,str(result))

    def test_grok_console_is_opt_in_and_does_not_take_a_url(self):
        with patch('webbrowser.open',return_value=True) as visit:
            self.assertIn('error',self.call('console','xai'))
            visit.assert_not_called()
            self.assertEqual(self.call('console','xai',confirmed=True,url='bad'),{'opened':True})
            visit.assert_called_once_with('https://console.x.ai/team/default/api-keys')
        self.network.assert_not_called()
        self.mock_vault.assert_not_called()

    def test_grok_responses_prompt_and_plan(self):
        self.call('session','xai',key=self.key)
        def response(text, status='completed'):
            self.reply({'status':status,'output':[
                {'type':'reasoning','encrypted_content':'omit'},
                {'type':'message','content':[{'type':'output_text','text':text}]}]})
        response('A clean shot.')
        self.assertEqual(self.send(provider='xai',model='grok-4.7',project='private'),{'text':'A clean shot.'})
        self.assertEqual(self.network.call_args.args[0],'api.grok.com')
        args, kw=self.client.request.call_args
        self.assertEqual(args,('POST','/v1/responses'))
        self.assertEqual(kw['headers']['Authorization'],'Bearer '+self.key)
        self.assertEqual(json.loads(kw['body']),dict(model='grok-4.7',store=False,max_output_tokens=5000,
             input=[dict(role='system',content=cloud.INSTRUCTIONS['prompt']),dict(role='user',content=self.prompt)]))
        shots=[dict(camera='Pan',text='A sunset.')]*3
        response(json.dumps(shots))
        self.assertEqual(self.send('plan','xai'),{'shots':shots})
        response('Partial text','incomplete')
        self.assertIn('error',self.send(provider='xai'))
        response(self.key)
        self.assertIn('error',self.send(provider='xai'))
        self.reply(self.key.encode(),402)
        self.assertIn('billing',self.send(provider='xai')['error'])

    def test_anthropic_storyboard_json_and_role_separation(self):
        self.call('session', 'anthropic', key=self.key)
        shot = {'camera': ' Wide ', 'text': ' The sun rises. ', 'ignored': 'discard'}
        fence = chr(96)*3
        self.reply({'content': [{'type': 'thinking', 'text': 'ignored'},
                                {'type': 'text', 'text': fence+'json\n'+json.dumps([shot]*3)+'\n'+fence}]})
        self.assertEqual(self.send('plan', 'anthropic'),
                         {'shots': [{'camera': 'Wide', 'text': 'The sun rises.'}]*3})
        self.assertEqual(self.network.call_args.args[0], 'api.anthropic.com')
        args, kw = self.client.request.call_args
        self.assertEqual(args, ('POST', '/v1/messages'))
        self.assertEqual(kw['headers']['x-api-key'], self.key)
        self.assertEqual(kw['headers']['anthropic-version'], '2023-06-01')
        self.assertNotIn('Authorization', kw['headers'])
        self.assertEqual(json.loads(kw['body']), dict(
            model='example-1.2', system=cloud.INSTRUCTIONS['plan'], max_tokens=3600,
            messages=[{'role': 'user', 'content': self.prompt}]))
        for invalid in ('bad JSON', '{}', '[]', '[{}]', '[null]', '[{"camera": "x", "text": " "}]',
                        json.dumps([shot]*61)):
            self.reply({'content': [{'type': 'text', 'text': invalid}]})
            self.assertIn('error', self.send('plan', 'anthropic'))

    def test_rate_limit_oversize_and_connection_errors_are_redacted(self):
        self.call('session', key=self.key)
        diagnostic = self.key + ' ' + self.prompt
        for status in (400, 401, 403, 404, 429, 503):
            self.reply(diagnostic.encode(), status=status)
            result = self.send()
            self.assertIn(str(status), result['error'])
            self.assertNotIn(diagnostic, str(result))
        self.reply(b'x'*2_000_001)
        self.assertIn('too large', self.send()['error'])
        self.client.request.side_effect = OSError(diagnostic)
        result = self.send()
        self.assertIn('error', result)
        self.assertNotIn(self.key, str(result))
        self.assertNotIn(self.prompt, str(result))
        self.assertFalse(cloud._sending.locked())
        self.assertEqual(self.client.close.call_count, 8)

    def test_no_double_send(self):
        self.call('session', key=self.key)
        with cloud._sending:
            self.assertIn('error', self.send())
        self.network.assert_not_called()


if __name__ == '__main__':
    unittest.main()
