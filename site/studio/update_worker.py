"""Run with the base Python after the native app agrees to restart."""
from contextlib import contextmanager
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import time


@contextmanager
def exclusive(root):
    with (root/'Data'/'studio.lock').open('a+b') as f:
        for i in range(180):
            try:
                if os.name=='nt':
                    import msvcrt
                    f.seek(0)
                    msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
                else:
                    import fcntl
                    fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                break
            except OSError:
                time.sleep(.5)
        else:
            raise RuntimeError('Studio is still running. The update was not applied.')
        yield


def launch(root, nonce):
    python=root/'.studio-env'/('Scripts/pythonw.exe' if os.name=='nt' else 'bin/python3')
    return subprocess.Popen([python,'-B','-s',root/'studio'/'server.py','--desktop'],cwd=root,
                            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                            env=dict(os.environ,VIDEOGEN_HEALTH=nonce,
                                     VIDEOGEN_REOPEN_PROJECT=os.environ.get('VIDEOGEN_REOPEN_PROJECT','') if nonce else ''))


def healthy(root,nonce,child):
    marker=root/'Data'/('ready-'+nonce)
    deadline=time.monotonic()+150
    while not marker.exists():
        if time.monotonic()>=deadline:
            # Limit intervention to the candidate process launched by this worker.
            child.terminate()
            try:child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            return False
        if child.poll() is not None:
            return False
        time.sleep(.5)
    marker.unlink(missing_ok=True)
    return True


def swap(root,stage):
    backup=stage/'previous'
    backup.mkdir()
    names=['studio']
    if (stage/'.studio-env').exists():
        names.append('.studio-env')
    def undo():
        for name in reversed(names):
            if (backup/name).exists():
                if (root/name).exists():
                    (root/name).rename(stage/('failed-'+name))
                (backup/name).rename(root/name)
    nonce=secrets.token_hex(16)
    with exclusive(root):
        for name in names:
            path=root/name
            if not path.is_dir() or path.is_symlink() or path.is_junction():
                raise RuntimeError('Unexpected installation folder.')
        # A second copy of project metadata is available for manual recovery.
        # The update itself never replaces the library, project files or weights.
        data=root/'Data'
        if (data/'Projects').is_dir():
            shutil.copytree(data/'Projects',backup/'Projects',symlinks=True)
        if (data/'library.json').is_file():
            shutil.copy2(data/'library.json',backup/'library.json')
        try:
            for name in names:
                (root/name).rename(backup/name)
                (stage/name).rename(root/name)
        except OSError:
            undo()
            raise
    try:
        child=launch(root,nonce)
        if healthy(root,nonce,child):
            return True
    except OSError:
        pass
    with exclusive(root):
        undo()
    return False


def main():
    stage=Path(__file__).resolve().parent
    root=stage.parent
    if not stage.name.startswith('studio-update-') or not (stage/'studio'/'server.py').is_file():
        raise RuntimeError('Use the update command inside Video Gen.')
    try:
        if swap(root,stage):
            return
    except Exception:
        import traceback
        traceback.print_exc()
    (root/'Data'/'update-failed.txt').write_text(stage.name)
    launch(root,'')


if __name__=='__main__':
    main()
