"""Check Windows engine selection with no hardware or real downloads."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import server


class MemoryPolicy(unittest.TestCase):
    def test_low_headroom_only_and_legacy_runtime(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(server.sys,'platform','win32'), \
                patch.object(server.shutil,'which',return_value='nvidia-smi'), \
                patch.object(server.subprocess,'check_output') as smi:
            runtime=Path(tmp)
            smi.return_value='12288, 7680\n'
            self.assertEqual(server.constrained_gpu_args(runtime),[])
            args=runtime/'ComfyUI/comfy/cli_args.py'
            args.parent.mkdir(parents=True)
            args.write_text('--lowvram')
            self.assertEqual(server.constrained_gpu_args(runtime),['--reserve-vram','6.00','--lowvram'])
            args.write_text('--lowvram --disable-dynamic-vram --disable-async-offload --disable-cuda-malloc')
            self.assertEqual(len(server.constrained_gpu_args(runtime)),6)
            smi.return_value='8192, 1600'
            self.assertEqual(server.constrained_gpu_args(runtime)[1],'5.00')
            for free in ('12288, 10240','24576, 16000','8192, 9999','unavailable',''):
                smi.return_value=free
                self.assertEqual(server.constrained_gpu_args(runtime),[])
            smi.side_effect=OSError()
            self.assertEqual(server.constrained_gpu_args(runtime),[])

    def test_other_systems(self):
        with patch.object(server.sys,'platform','darwin'),patch.object(server.shutil,'which') as probe:
            self.assertEqual(server.constrained_gpu_args(Path('.')),[])
            probe.assert_not_called()
