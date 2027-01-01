"""Exercise the Mac launcher offline. Only fixture programs and a temporary home are used."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


BASH = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git/bin/bash.exe" if os.name == "nt" else Path("/bin/bash")
LAUNCHER = (Path(__file__).resolve().parents[1] / 'site') / "desktop/launch-mac"


# Fake tools never run a real Python, package manager, downloader, or GUI.
TOOLS = r"""#!/bin/bash
set -eu
case "$0" in
  */mkdir)
    # Git Bash mkdir -p may attempt to traverse unreadable parent directories.
    cd "$HOME"
    args=()
    for path in "$@"; do
      case "$path" in
        *"/../"*) exit 1 ;;
        "$HOME"/*) args+=("./${path#"$HOME"/}") ;;
        -p) args+=("$path") ;;
        *) exit 1 ;;
      esac
    done
    exec /bin/mkdir "${args[@]}" ;;
  */uname) echo "$CPU" ;;
  */sysctl)
    case "$*" in
      *sysctl.proc_translated*) echo "$TRANSLATED" ;;
      *hw.optional.arm64*) echo "$SILICON" ;;
      *) exit 1 ;;
    esac ;;
  */arch)
    [ "$1" = -arm64 ] && [ "$SILICON" = 1 ] || exit 1
    echo arm64 >> "$HOME/reexec"
    shift
    export CPU=arm64 TRANSLATED=0
    exec "$@" ;;
  */file)
    binary="${!#}"
    arch="$(sed -n 's/^# CPU //p' "$binary")"
    echo "Mach-O 64-bit executable $arch" ;;
  */osascript) cat >/dev/null ;;
  */shasum) if [[ "$*" != *checksums.sha256* ]]; then cat >/dev/null; fi ;;
  */curl)
    echo "$*" >> "$HOME/downloads"
    while [ "$1" != --output ]; do shift; done
    case "$*" in
      *arm64.whl*) cp "$HOME/uv-arm64" "$2" ;;
      *x86_64.whl*) cp "$HOME/uv-x86_64" "$2" ;;
      *) exit 1 ;;
    esac ;;
  */unzip) cat "$2" ;;
  *) exit 127 ;;
esac
"""

UV = r"""#!/bin/bash
# CPU @ARCH@
set -eu
echo "@ARCH@ $*" >> "$HOME/uv-commands"
case "$1" in
  --version) echo 'uv 0.9.26' ;;
  venv)
    dest="${!#}"
    mkdir -p "$dest/bin"
    cp "$HOME/python-@ARCH@" "$dest/bin/python3"
    echo 'version = 3.12' > "$dest/pyvenv.cfg"
    if [ "$FAIL_MODE" = handoff ]; then touch "$dest/bin/fixture-broken"; fi ;;
  pip)
    if [ "$FAIL_MODE" = install ]; then echo "install failed" >> "$HOME/failed"; exit 1; fi ;;
  *) exit 2 ;;
esac
"""

PYTHON = r"""#!/bin/bash
# CPU @ARCH@
set -eu
case "$*" in
  *--desktop*) echo '@ARCH@' >> "$HOME/launches" ;;
  *platform.machine*)
    if [[ "$0" = */.studio-env/bin/python3 ]] && [ -f "$(dirname "$0")/fixture-broken" ]; then
      echo "handoff failed" >> "$HOME/failed"
      exit 1
    fi
    echo '@ARCH@' ;;
  *-c*) exit 0 ;;
  *) cat >/dev/null ;;
esac
"""


def put(path, value, executable=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value, encoding='utf-8', newline='\n')
    if executable:
        path.chmod(0o755)


@unittest.skipUnless(BASH.is_file(), "Requires Bash or Git for Windows")
class MacLauncher(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.home = self.temp / 'home'
        self.root = self.home / 'Library/Application Support/Video Gen'
        app = self.temp / 'Video Gen.app/Contents'
        script = LAUNCHER.read_text(encoding='utf-8')
        script = re.sub(r'(?m)^export PATH=.*$', 'export PATH="$HOME/bin:/usr/bin:/bin"', script)
        # Only these local utilities can act on temporary fixture files.
        plain = set('bash cat chmod cmp cp date dirname find grep mktemp mv rm rmdir'.split())
        fake = set('arch curl file mkdir open osascript shasum sysctl uname unzip'.split())

        def sandbox(match):
            name = match[1]
            if name in plain:
                return match[0]
            self.assertIn(name, fake, "New launcher tool must be explicitly stubbed")
            return '"$HOME/bin/' + name + '"'

        script = re.sub(r'(?<![\w.$/-])/(?:usr/)?s?bin/([\w.-]+)', sandbox, script)
        for name in fake:
            put(self.home / 'bin' / name, TOOLS, True)
        for arch in ('arm64', 'x86_64'):
            put(self.home / ('uv-' + arch), UV.replace('@ARCH@', arch), True)
            put(self.home / ('python-' + arch), PYTHON.replace('@ARCH@', arch), True)
        put(app / 'MacOS/VideoGen', script.replace('@RESOURCE_DIGEST@', 'fixture'), True)
        resources = app / 'Resources'
        put(resources / 'checksums.sha256', 'fixture  studio/server.py\n')
        put(resources / 'base.txt', 'base')
        for filename in ('server.py', 'VideoGen.ico', 'base-aarch64-apple-darwin.txt',
                         'base-x86_64-apple-darwin.txt', 'version.txt'):
            put(resources / 'studio' / filename, 'bundle')
        self.user_data = ('Data/Projects/song.json', 'Data/library.json', 'Models/example.bin',
                          'runtime/ComfyUI/models/weights.bin')
        for dest in self.user_data:
            put(self.root / dest, 'user data')

    def cached(self, arch):
        put(self.root / 'Tools/uv', UV.replace('@ARCH@', arch), True)
        put(self.root / '.studio-env/bin/python3', PYTHON.replace('@ARCH@', arch), True)
        put(self.root / '.studio-env/pyvenv.cfg', 'version = 3.12')
        put(self.root / 'Data/desktop.version', 'fixture\n')
        put(self.root / 'Data/studio.lock', '')
        put(self.root / 'studio/server.py', 'in-app update')
        put(self.root / 'studio/VideoGen.ico', 'installed')
        for target in ('aarch64', 'x86_64'):
            put(self.root / f'studio/base-{target}-apple-darwin.txt', 'bundle')

    def launch(self, cpu, translated=False, fail=""):
        env = {k: os.environ[k] for k in ('SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SystemDrive') if k in os.environ}
        env.update(CPU=cpu, TRANSLATED=str(int(translated)), FAIL_MODE=fail,
                   SILICON=str(int(cpu == 'arm64' or translated)), PATH='/usr/bin:/bin')
        result = subprocess.run([str(BASH), '--noprofile', '--norc', '-c',
                                 'export HOME="$PWD/home"; exec /bin/bash "Video Gen.app/Contents/MacOS/VideoGen"'],
                                cwd=self.temp, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                timeout=45, text=True, errors='replace')
        log = self.root / 'Data/setup.log'
        self.logs = result.stderr + (log.read_text(errors='replace') if log.exists() else '')
        if fail:
            self.assertNotEqual(result.returncode, 0, self.logs)
        else:
            self.assertEqual(result.returncode, 0, self.logs)
        for dest in self.user_data:
            self.assertEqual((self.root / dest).read_text(), 'user data')
        self.assertFalse((self.root / 'Cache/desktop-setup.lock').exists(), self.logs)
        launches = self.home / 'launches'
        return launches.read_text().splitlines() if launches.exists() else []

    def test_first_launch_apple_silicon(self):
        self.assertEqual(self.launch('arm64'), ['arm64'], self.logs)
        self.assertIn('arm64.whl', (self.home / 'downloads').read_text())
        self.assertEqual((self.root / 'studio/server.py').read_text(), 'bundle')
        self.assertEqual((self.root / 'Data/desktop.version').read_text().strip(), 'fixture')

    def test_native_cached_apple_silicon(self):
        self.cached('arm64')
        self.assertEqual(self.launch('arm64'), ['arm64'], self.logs)
        self.assertFalse((self.home / 'downloads').exists())
        self.assertFalse((self.home / 'reexec').exists())
        self.assertEqual((self.root / 'studio/server.py').read_text(), 'in-app update')

    def test_intel_remains_intel(self):
        self.assertEqual(self.launch('x86_64'), ['x86_64'], self.logs)
        self.assertFalse((self.home / 'reexec').exists())
        calls = (self.home / 'uv-commands').read_text()
        self.assertIn('cpython-3.12-macos-x86_64-none', calls)
        self.assertIn('base-x86_64-apple-darwin.txt', calls)

    def test_translated_with_cached_intel_tools(self):
        self.cached('x86_64')
        for folder, arch in [('comfy-env', 'x86_64'), ('tripo-env', 'arm64')]:
            put(self.root / 'runtime' / folder / 'bin/python3', PYTHON.replace('@ARCH@', arch), True)
        put(self.root / 'Tools/audio-cpp/macos/bin/audiocpp_cli', '# CPU x86_64')
        self.assertEqual(self.launch('x86_64', translated=True), ['arm64'], self.logs)
        self.assertEqual((self.home / 'reexec').read_text().splitlines(), ['arm64'])
        calls = (self.home / 'uv-commands').read_text()
        self.assertIn('cpython-3.12-macos-aarch64-none', calls)
        self.assertIn('base-aarch64-apple-darwin.txt', calls)
        self.assertIn('--require-hashes', calls)
        self.assertIn('arm64.whl', (self.home / 'downloads').read_text())

        self.assertEqual((self.root / 'studio/server.py').read_text(), 'in-app update')
        backup, = (self.root / 'Backups').iterdir()
        self.assertTrue((backup / 'studio-env/bin/python3').exists())
        self.assertTrue((backup / 'comfy-env/bin/python3').exists())
        self.assertTrue((backup / 'audio-macos/bin/audiocpp_cli').exists())
        self.assertTrue((self.root / 'runtime/tripo-env/bin/python3').exists())
        self.assertEqual(self.launch('arm64'), ['arm64', 'arm64'], self.logs)
        self.assertEqual((self.home / 'uv-commands').read_text(), calls)

    def test_failed_migration_leaves_old_environment(self):
        self.check_rollback('install')

    def test_failure_after_runtime_swap_restores_original(self):
        self.check_rollback('handoff')

    def check_rollback(self, mode):
        self.cached('x86_64')
        old = {dest: (self.root / dest).read_bytes() for dest in
               ('.studio-env/bin/python3', 'Tools/uv', 'Data/desktop.version', 'studio/server.py')}
        self.assertEqual(self.launch('arm64', fail=mode), [], self.logs)
        self.assertEqual((self.home / 'failed').read_text().strip(), mode + ' failed')
        for dest, value in old.items():
            self.assertEqual((self.root / dest).read_bytes(), value, dest)


if __name__ == '__main__':
    unittest.main()
