"""Optional Chromium integration suite. Requires node + playwright on NODE_PATH."""
from pathlib import Path
import json
import sys
import subprocess
import threading
import tempfile
import zipfile

from PIL import Image

root = (Path(__file__).resolve().parents[1] / 'site')
sys.path.insert(0, str(root / 'studio'))
import server
import desktop_host

if __name__=='__main__':
    desktop_host.initialize_media(offline=True)
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        picture = folder / 'Reference frame.png'
        Image.new('RGB',(160,90),(55,130,185)).save(picture)
        studio = folder / 'Test studio'
        server.MODELS = studio / 'runtime' / 'ComfyUI' / 'models'
        app = server.Studio(studio)
        app.ready = True
        with server.LocalServer(app) as host:
            threading.Thread(target=host.serve_forever,daemon=True).start()
            try:
                subprocess.run(['node',str(Path(__file__).with_suffix('.cjs')),
                                'http://'+host.host+'/',str(picture),str(studio)], check=True,timeout=90)
            finally:host.shutdown()
        assert not app.network.offline and not (app.data / 'offline-mode').exists()
        package, = (studio / 'Exports').glob('*.vgproject')
        with zipfile.ZipFile(package) as archive:
            manifest = json.loads(archive.read('manifest.json'))
            assert manifest['format'] == 'videogen-project-1'
            assert manifest['name'] == 'Moonrise'
            asset, = manifest['files']
            assert manifest['draft']['video']['asset']['id'] == asset
            assert manifest['draft']['editor']['assets']['visuals'][0]['id'] == asset
            assert archive.read('media/'+asset) == picture.read_bytes()
        print('Verified one embedded image shared between two tools, with no persistent mode change.')
