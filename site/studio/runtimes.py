"""Install opt-in runtimes in Video Gen's own directories. Never modify system Python."""
from __future__ import annotations

import hashlib
import importlib
import os
import platform
import shutil
import ssl
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path, PurePosixPath
from urllib.request import HTTPSHandler, Request, build_opener

from model_manager import HUNYUAN, PLANNERS, MUSIC_MODELS, _Redirect
import tripo


_COMFY = {"wan", "h3", "reference", "music", *MUSIC_MODELS, *HUNYUAN, "sd15", "sdxl", "realesrgan"}
_COMFY_VERSION = "0.50.0"
_COMFY_SOURCE = (
    f"https://codeload.github.com/Comfy-Org/ComfyUI/zip/refs/tags/v{_COMFY_VERSION}",
    "914b7c513f268050f540cf42cd169aa4a67b2d26dad61ed0cbdb1547f0c2ba85",
)
_AUDIO = {
    "windows-x64-cpu-portable.zip": "31a4b8efeeaedd77214d04f3b8e41374ff15028bcae4367d7847befac25b8bf4",
    "macos-arm64-metal.tar.gz": "090b762746f191343b185a98378f4c2c69d916f28d4a0cf5c943a90a6414fc9d",
    "macos-x64-cpu.tar.gz": "6db4eb65a52fe9aa7cf38e826befdc16e6743e977214ca8319013cc4b323a4f4",
}
_ORT = "onnxruntime==1.23.2" if sys.platform == "darwin" else "onnxruntime==1.24.4"
_TORCH = "torch==2.11.0"
_WHISPER = ("openai-whisper==20250625", _TORCH)
# Python packages used by the main application. The optional GPU runtime has a
# separate environment so its dependency resolver cannot change the desktop UI.
_PACKAGES = {
    "faces": (_ORT, "onnx==1.20.1", "opencv-python-headless==4.13.0.92"),
    "u2netp": (_ORT,),
    "mdx": (_ORT,),
    "spleeter4": (_ORT,),
    **dict.fromkeys(PLANNERS, ("transformers==4.57.6", _TORCH)),
    "whisper_tiny": _WHISPER,
    "whisper_base": _WHISPER,
}
_MODULES = {
    "faces": ("onnxruntime", "onnx", "cv2"),
    "u2netp": ("onnxruntime",),
    "mdx": ("onnxruntime",),
    "spleeter4": ("onnxruntime",),
    **dict.fromkeys(PLANNERS, ("transformers", "torch")),
    "whisper_tiny": ("whisper", "torch"),
    "whisper_base": ("whisper", "torch"),
}


def _check(cancelled):
    if cancelled():
        raise RuntimeError("Runtime installation cancelled.")


def _download(url, sha256, dest, cancelled, report):
    # Some managed Python builds on macOS do not ship a default CA bundle.
    try:
        import certifi
        context = ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        context = ssl.create_default_context()
    opener = build_opener(_Redirect(), HTTPSHandler(context=context))
    digest = hashlib.sha256()
    request = Request(url, headers={"User-Agent": "VideoGen-Studio-Setup"})
    with opener.open(request, timeout=40) as response, dest.open("xb") as dst:
        total = int(response.headers.get("Content-Length") or 0)
        while data := response.read(1024**2):
            _check(cancelled)
            digest.update(data)
            dst.write(data)
            if dst.tell() > 1024**3:
                raise ValueError("The runtime archive exceeded 1 GiB.")
            report(dst.tell(), total)
    if digest.hexdigest() != sha256:
        raise ValueError("Runtime checksum mismatch. The downloaded archive was not opened.")


def _extract(archive, dest, cancelled):
    """Unpack only verified archives, into a new staging directory."""
    dest.mkdir()
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as z:
            for entry in z.infolist():
                _check(cancelled)
                name = PurePosixPath(entry.filename.replace("\\", "/"))
                if (name.is_absolute() or ".." in name.parts or ":" in entry.filename
                        or stat.S_ISLNK(entry.external_attr >> 16)):
                    raise ValueError("Unexpected runtime archive path.")
                z.extract(entry, dest)
    else:
        # Python 3.12+ data filter rejects paths, devices and links outside dest.
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar:
                _check(cancelled)
                tar.extract(member, dest, filter="data")


def _run(args, folder, env, logfile, cancelled):
    """Run the package tool without a shell or interactive prompts."""
    _check(cancelled)
    logfile.parent.mkdir(parents=True, exist_ok=True)
    with logfile.open("ab") as log:
        proc = subprocess.Popen([str(a) for a in args], stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                cwd=folder, env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            while proc.poll() is None:
                _check(cancelled)
                time.sleep(.2)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        if proc.returncode:
            raise RuntimeError(f"Runtime setup failed. Check {logfile} for details.")


def _python(folder):
    return folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python3")


class Runtime:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.core = self.root / ".studio-env"
        self.runtime = self.root / "runtime"
        self.comfy = self.runtime / "ComfyUI"
        self.tools = self.root / "Tools"
        self.uv = self.tools / ("uv.exe" if os.name == "nt" else "uv")
        self.cache = self.root / "Cache"
        self.audio = self.tools / "audio-cpp"
        self.legacy = self.runtime / "python_embeded" / "python.exe"
        self.comfy_env = self.runtime / "comfy-env"
        self.tripo_env = self.runtime / "tripo-env"
        self.marker = self.comfy_env / ("comfy-" + _COMFY_VERSION + ".ready")
        self.log = self.root / "Data" / "runtime-install.log"
        self._backend = None

    def backend(self):
        if not self._backend:
            if sys.platform == "darwin":
                self._backend = "mps" if platform.machine() == "arm64" else "cpu"
            else:
                self._backend = "cuda" if shutil.which("nvidia-smi") else "cpu"
        return self._backend

    def comfy_python(self):
        if self.legacy.is_file():
            return self.legacy
        return _python(self.comfy_env)

    def _sites(self, key):
        yield self.core / ("Lib/site-packages" if os.name == "nt" else "lib/python3.12/site-packages")
        # The previous Windows installer used an embedded 3.13 runtime. Loading
        # its native wheels in a 3.12 environment would crash or fail to import.
        if (key in ("faces", "mdx", "spleeter4", "u2netp") and self.legacy.is_file()
                and Path(sys.executable).resolve() == self.legacy.resolve()):
            yield self.root / "Packages" / "Faces"

    def ready(self, key):
        if key == "qwen8gguf":
            import local_gguf
            return local_gguf.executable(self.root).is_file()
        if key in tripo.SPECS:
            return (_python(self.tripo_env).is_file()
                    and tripo.marker(self.tripo_env, key).is_file()
                    and tripo.source_ready(self.runtime, key))
        if key in _COMFY:
            return (self.comfy_python().is_file() and (self.comfy / "main.py").is_file()
                    and (self.legacy.is_file() or self.marker.is_file()))
        if key == "voice":
            name = "audiocpp_cli.exe" if os.name == "nt" else "audiocpp_cli"
            return self.audio.is_dir() and any(f.is_file() for f in self.audio.rglob(name))
        if key in _MODULES:
            return any(all((base / mod / "__init__.py").is_file() for mod in _MODULES[key])
                       for base in self._sites(key))
        return False

    def _command(self, args, cancelled):
        env = dict(os.environ)
        for name in list(env):
            if name.startswith(("UV_", "PIP_", "PYTHONPATH", "PYTHONHOME")) or name == "VIRTUAL_ENV":
                env.pop(name)
        env.update(UV_CACHE_DIR=str(self.cache / "uv"), UV_PYTHON_INSTALL_DIR=str(self.tools / "python"),
                   UV_NATIVE_TLS="true", UV_NO_PROGRESS="1", PYTHONUTF8="1")
        _run(args, self.root, env, self.log, cancelled)

    def prepare(self, key, progress, cancelled):
        _check(cancelled)
        if key == "qwen8gguf":
            import local_gguf
            local_gguf.install(self.root, progress, cancelled)
            return
        if key not in _COMFY and key not in _PACKAGES and key not in tripo.SPECS and key != "voice":
            raise ValueError("Unknown model runtime.")
        if key in ("h3", "reference") and self.backend() != "cuda":
            raise ValueError("This H3 build needs an NVIDIA GPU.")
        if self.ready(key):
            return
        self.cache.mkdir(exist_ok=True)
        self.tools.mkdir(exist_ok=True)
        if key == "voice":
            self._voice(progress, cancelled)
        else:
            if not self.uv.is_file() or not _python(self.core).is_file():
                raise RuntimeError("Run the desktop setup to install the private Python environment.")
            if key in tripo.SPECS:
                self._prepare_tripo(key, progress, cancelled)
            elif key in _COMFY:
                self._prepare_comfy(progress, cancelled)
            else:
                progress(10, "Installing local processing libraries…")
                python = _python(self.core)
                args = [self.uv, "pip", "install", "--no-config", "--python", python, *_PACKAGES[key]]
                if _TORCH in args and os.name == "nt":
                    args += ["--torch-backend", "cpu"]
                self._command(args, cancelled)
                progress(85, "Checking the local runtime…")
                imports = "import " + ", ".join(_MODULES[key])
                if key in PLANNERS:
                    imports += "; from transformers import Qwen2ForCausalLM, Qwen3ForCausalLM"
                self._command([python, "-s", "-B", "-c", imports], cancelled)
                importlib.invalidate_caches()
        if not self.ready(key):
            raise RuntimeError(f"The runtime is incomplete. See {self.log}.")
        progress(100, "Runtime ready.")

    def _prepare_tripo(self, key, progress, cancelled):
        if key == "triposg" and self.backend() != "cuda":
            raise ValueError("Use TripoSR for CPU rendering.")
        if key == "triposg":
            # Avoid fetching a large CUDA wheel on known-incompatible GPUs.
            # The private runtime checks CUDA and available hardware again.
            try:
                result = subprocess.check_output(
                    ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
                    timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                mib = int(result.splitlines()[0])
            except (OSError, ValueError, IndexError, subprocess.SubprocessError):
                mib = None
            if mib is not None and mib < 7.8 * 1024:
                raise ValueError("TripoSG requires 8 GB VRAM. Select TripoSR for this GPU.")
        self.runtime.mkdir(exist_ok=True)
        spec = tripo.SPECS[key]
        source = tripo.source_dir(self.runtime, key)
        # Fetch only the allowlisted modules. Omit the research demo, optional
        # restricted components, build scripts and model hub custom pipelines.
        for i, (name, digest) in enumerate(spec["source"].items()):
            _check(cancelled)
            progress(2 + 26*i/len(spec["source"]), "Checking " + spec["name"] + " runtime files…")
            target = source / name
            if tripo.matches(target, digest):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            url = f"https://raw.githubusercontent.com/VAST-AI-Research/{spec['name']}/{spec['revision']}/{name}"
            with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
                stage = Path(tmp)/"verified"
                _download(url, digest, stage, cancelled, lambda *_: None)
                stage.replace(target)
        python = _python(self.tripo_env)
        if not python.is_file():
            self._command([self.uv, "venv", "--no-config", "--python", _python(self.core), self.tripo_env], cancelled)
        progress(30, "Installing the private 3D runtime. PyTorch may take several minutes…")
        args = [self.uv, "pip", "install", "--no-config", "--python", python, "--only-binary", ":all:",
                "--require-hashes", "-r", tripo.LOCK]
        if os.name == "nt":
            backend = "cu128" if self.backend()=="cuda" else "cpu"
            digest = tripo.TORCH_DIGESTS[backend]
            args.append(f"torch @ https://download-r2.pytorch.org/whl/{backend}/torch-2.11.0%2B{backend}-cp312-cp312-win_amd64.whl#sha256={digest}")
        self._command(args, cancelled)
        progress(92, "Checking the isolated 3D runtime…")
        try:
            self._command([python, "-I", "-B", tripo.SCRIPT, key, self.runtime, "--check"], cancelled)
        except RuntimeError as exc:
            _check(cancelled)
            if key == "triposg":
                raise RuntimeError(f"TripoSG needs a compatible NVIDIA driver and 8 GB VRAM. {exc}") from exc
            raise
        tripo.marker(self.tripo_env, key).write_text("ready", encoding="ascii")

    def _voice(self, progress, cancelled):
        if sys.platform == "darwin":
            suffix = "macos-arm64-metal.tar.gz" if platform.machine() == "arm64" else "macos-x64-cpu.tar.gz"
        elif os.name == "nt" and platform.machine().lower() in ("amd64", "x86_64"):
            suffix = "windows-x64-cpu-portable.zip"
        else:
            raise ValueError("Choose Windows x64 or macOS for the Seed-VC runtime.")
        url = "https://github.com/0xShug0/audio.cpp/releases/download/v0.9.10-preview/audio-v0.9.10-preview-bin-" + suffix
        with tempfile.TemporaryDirectory(dir=self.cache) as tmp:
            archive, staging = Path(tmp) / suffix, Path(tmp) / "audio"
            progress(2, "Getting the voice conversion runtime…")
            _download(url, _AUDIO[suffix], archive, cancelled,
                      lambda n, total: progress(min(80, n*80/max(n,total)), f"Voice runtime · {n/1e6:.1f} MB"))
            progress(85, "Checking voice files…")
            _extract(archive, staging, cancelled)
            cli = next(staging.rglob("audiocpp_cli.exe" if os.name == "nt" else "audiocpp_cli"), None)
            if not cli or not cli.is_file():
                raise ValueError("The voice runtime is missing its command line tool.")
            if os.name != "nt":
                cli.chmod(cli.stat().st_mode | stat.S_IXUSR)
            self.audio.mkdir(exist_ok=True)
            dest = self.audio / ("windows-cpu" if os.name == "nt" else "macos")
            if dest.exists():
                raise ValueError(f"An incomplete voice runtime already exists at {dest}. Move it aside and retry.")
            staging.rename(dest)

    def _prepare_comfy(self, progress, cancelled):
        self.runtime.mkdir(exist_ok=True)
        if not (self.comfy / "main.py").is_file():
            with tempfile.TemporaryDirectory(dir=self.cache) as tmp:
                archive, staging = Path(tmp)/"comfy.zip", Path(tmp)/"comfy"
                progress(2, "Getting the image and video engine…")
                _download(*_COMFY_SOURCE, archive, cancelled,
                          lambda n, total: progress(min(14,n*14/max(n,total)), f"ComfyUI · {n/1e6:.1f} MB"))
                _extract(archive, staging, cancelled)
                source = staging / ("ComfyUI-" + _COMFY_VERSION)
                if not (source/"main.py").is_file():
                    raise ValueError("Unexpected ComfyUI archive layout.")
                if self.comfy.exists():
                    items = list(self.comfy.iterdir())
                    if len(items) > 1 or (items and (items[0].name != "models" or items[0].is_symlink())):
                        raise ValueError(f"Unrecognized engine files at {self.comfy}. Preserve them before reinstalling.")
                    # Some users pre-populate the checkpoint folder.
                    for item in sorted(source.iterdir(), key=lambda p:p.name == "main.py"):
                        if item.name == "models" and (self.comfy/"models").exists():
                            continue
                        item.rename(self.comfy/item.name)
                else:
                    source.rename(self.comfy)
        python = self.comfy_python()
        if not python.is_file():
            progress(18, "Creating a private environment for ComfyUI…")
            self._command([self.uv, "venv", "--no-config", "--python", _python(self.core), self.comfy_env], cancelled)
        progress(25, "Installing the rendering engine and PyTorch. This can take several minutes…")
        args = [self.uv, "pip", "install", "--no-config", "--python", python,
                "-r", self.comfy/"requirements.txt", _TORCH, "torchvision==0.26.0", "torchaudio==2.11.0"]
        if os.name == "nt":
            args += ["--torch-backend", "cu128" if self.backend()=="cuda" else "cpu"]
        self._command(args, cancelled)
        progress(92, "Checking the rendering engine…")
        script = "import torch, torchvision, torchaudio, yaml, aiohttp, av, safetensors, transformers"
        if self.backend()=="cuda":
            script += "; assert torch.cuda.is_available(), 'Check the NVIDIA driver and CUDA support.'"
        self._command([python, "-s", "-B", "-c", script], cancelled)
        self.marker.write_text(_COMFY_VERSION, encoding="ascii")

