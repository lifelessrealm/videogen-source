"""Run a throwaway studio with Playwright and a simulated desktop credentials bridge."""
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site')/'studio'))
import server

if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        studio = server.Studio(Path(directory))
        studio.ready = True
        with server.LocalServer(studio) as host:
            worker = threading.Thread(target=host.serve_forever, daemon=True)
            worker.start()
            try:
                subprocess.run(['node', str(Path(__file__).with_suffix('.cjs')), 'http://'+host.host+'/'],
                               timeout=75, check=True)
            finally:
                host.shutdown()
                worker.join(2)
                studio.close()
