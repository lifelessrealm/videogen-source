"""Offline-state and hardware checks. All service calls are local stubs."""
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_server as fixture
import desktop_host
import studio_system


class SystemTests(unittest.TestCase):
    setUp = fixture.StudioTests.setUp
    request = fixture.StudioTests.request

    def offline(self, enabled=True, status=200):
        code, data, _ = self.request('/api/system',dict(action='offline',enabled=enabled))
        self.assertEqual(code,status,data)
        if code==200:
            self.assertIs(data['offline'],enabled)
            self.assertIs(self.app.network.offline,enabled)
        else:
            self.assertIn('error',data)

    def test_persist_mode_and_keep_local_render_queue_and_plans(self):
        self.assertFalse(studio_system.Network(self.app.data).offline)
        self.offline()
        self.assertTrue(studio_system.Network(self.app.data).offline)
        self.assertTrue(json.loads(self.app.state())['offline'])
        code,job,_=self.request('/api/render',fixture.PAYLOAD)
        self.assertEqual(code,200,job)
        self.assertEqual(self.app.find(job['id'])['status'],'queued')
        code,plan,_=self.request('/api/plan',dict(ai=False,script='Clouds shift above the hills. The frame widens.'))
        self.assertEqual(code,200,plan)
        self.assertTrue(plan['shots'])
        self.offline(False)
        self.assertFalse(studio_system.Network(self.app.data).offline)
        self.assertFalse(json.loads(self.app.state())['offline'])
        for invalid in (1,0,'yes',None):
            self.offline(invalid,400)
        self.assertFalse(studio_system.Network(self.app.data).offline)

    def test_mode_cannot_be_changed_without_request_token(self):
        status,_,_=self.request('/api/system',dict(action='offline',enabled=True),authenticated=False)
        self.assertEqual(status,403)
        self.assertFalse(studio_system.Network(self.app.data).offline)

    def test_model_download_and_import_blocked_before_runtime_preparation(self):
        self.offline()
        with patch.object(self.app.models,'post',return_value=dict(checked=True)) as manager:
            for action in ('install','import'):
                code,data,_=self.request('/api/models',dict(action=action,ids=['qwen']))
                self.assertEqual(code,400)
                self.assertEqual(data['error'],studio_system.BLOCKED)
            manager.assert_not_called()
            for action in ('save','scan','uninstall','cancel','inspect'):
                code,data,_=self.request('/api/models',dict(action=action))
                self.assertEqual(code,200,data)
                self.assertEqual(manager.call_args.args[0]['action'],action)
            self.offline(False)
            for action in ('install','import'):
                code,data,_=self.request('/api/models',dict(action=action))
                self.assertEqual(code,200,data)
                self.assertEqual(manager.call_args.args[0]['action'],action)

    def test_offline_native_services_only_invoke_local_handlers(self):
        self.offline()
        call=self.app.network.call
        service=Mock(return_value={'local':True})
        for channel,actions in {
            'cloud':['check','console','plan','prompt','generate'],
            'connectors':['connect','refresh','review','call'],
            'updates':['check','install']
        }.items():
            for action in actions:
                with self.subTest(channel=channel,action=action):
                    result=call(channel,dict(action=action,confirmed=True),service)
                    self.assertEqual(result['error'],studio_system.BLOCKED)
        for provider in ('openai','anthropic','xai'):
            result=call('assistant',dict(action='start',provider=provider,confirmed=True),service)
            self.assertEqual(result['error'],studio_system.BLOCKED)
        service.assert_not_called()
        for channel,actions in {
            'cloud':['status','save','session','remove','clear'],
            'connectors':['disconnect','status','cancelSignIn'],
            'updates':['ready','state','later','automatic'],
            'assistant':['models','poll','cancel','start']
        }.items():
            for action in actions:
                expected=call(channel,dict(action=action),service)
                self.assertEqual(expected,{'local':True})
        self.assertEqual(call('assistant',dict(action='start',provider='local'),service),{'local':True})

    def test_http_assistant_never_forwards_to_remote_provider(self):
        self.offline()
        with patch('cloud.conversation') as send:
            result=self.request('/api/assistant',dict(action='start',provider='openai',confirmed=True,
                model='test-provider',messages=[dict(role='user',content='Offline test')]))[1]
            self.assertEqual(result['status'],'error')
            send.assert_not_called()

    def test_active_transfer_and_cancelled_provider_thread_block_offline_switch(self):
        with patch.object(self.app.models,'busy',True):
            self.offline(status=400)
        assistant=self.app.assistant
        assistant.result=dict(status='running')
        self.offline(status=400)
        assistant.result.update(status='cancelled')
        worker=Mock()
        assistant.thread=worker
        worker.is_alive.return_value=True
        self.offline(status=400)
        self.assertFalse(studio_system.Network(self.app.data).offline)
        worker.is_alive.return_value=False
        self.offline()

    def test_failed_connection_releases_busy_gate(self):
        def in_progress(_):
            self.offline(status=400)
            raise RuntimeError('fixture')
        with self.assertRaisesRegex(RuntimeError,'fixture'):
            self.app.network.call('connectors',dict(action='connect'),in_progress)
        self.assertEqual(self.app.network.busy,0)
        self.offline()

    def test_offline_startup_uses_cached_media_without_fetching_missing_binaries(self):
        for cached in (True,False):
            folder=self.root/'Tools'
            package=SimpleNamespace(FFMPEG_PATH=folder/'ffmpeg' if cached else None,
                                    FFPROBE_PATH=folder/'ffprobe' if cached else None,init=Mock())
            with self.subTest(cached=cached),patch.dict(sys.modules,ffmpeg_binaries=package), \
                    patch.dict(os.environ,PATH='fixture'),patch('shutil.which',return_value=None):
                desktop_host.initialize_media(offline=True)
                package.init.assert_not_called()
                self.assertEqual(os.environ['PATH'],str(folder)+os.pathsep+'fixture' if cached else 'fixture')
                desktop_host.initialize_media(offline=False)
                package.init.assert_called_once_with()

    def test_hardware_reports_available_capacity_and_handles_missing_gpu_values(self):
        self.offline()
        self.disk.return_value=(4096,1024,3072)
        def telemetry(program,*args):
            if program=='nvidia-smi':
                return 'Studio device, 128, 1024, 36, 42\nSecond, N/A, 2048, N/A, N/A\n'
            raise OSError('Optional readings unavailable')
        with patch.object(studio_system,'_read',side_effect=telemetry),patch('shutil.which',return_value='nvidia-smi'):
            status,data,_=self.request('/api/system',dict(action='hardware'))
            self.assertEqual(status,200,data)
            self.assertTrue(data['offline'])
            self.assertEqual((data['free'],data['disk']),(3072,4096))
            self.assertGreater(data['threads'],0)
            self.assertEqual(data['gpus'][0],dict(name='Studio device',used=128,capacity=1024,usage=36,temp=42))
            self.assertIsNone(data['gpus'][1]['usage'])
            with patch.object(studio_system,'_read',side_effect=OSError):
                self.assertEqual(studio_system.hardware(self.app)['gpus'],[])
