"""Optional Chromium integration suite. Requires node + playwright on NODE_PATH."""
from pathlib import Path
import sys
import subprocess
import threading
import tempfile

root = (Path(__file__).resolve().parents[1] / 'site')
sys.path.insert(0, str(root / 'studio'))
import server
import desktop_host

if __name__=='__main__':
    desktop_host.initialize_media()
    with tempfile.TemporaryDirectory() as temp:
        app = server.Studio(Path(temp))
        app.ready = True
        with server.LocalServer(app) as host:
            threading.Thread(target=host.serve_forever,daemon=True).start()
            try:
                subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),
                                'http://'+host.host+'/',str(root/'studio'/'web'/'abyss.jpg')], check=True,timeout=90)
            finally:host.shutdown()
