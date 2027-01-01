"""Curated, version-pinned model store. No network requests until Install is clicked."""
from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
import platform
import re
import secrets
import shutil
import ssl
import stat
import subprocess
import threading
from contextlib import contextmanager
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

import engine
import tripo


@dataclass(frozen=True)
class Artifact:
    path: str
    url: str
    size: int
    sha256: str

    def __post_init__(self):
        if not (re.fullmatch(r"(?:[\w-]+/){1,2}[A-Za-z0-9_+-][A-Za-z0-9_.+-]{0,160}", self.path)
                and re.fullmatch(r"https://(?:huggingface\.co|github\.com|openaipublic\.azureedge\.net)/[a-zA-Z0-9_./+%-]+", self.url)
                and re.fullmatch(r"[a-f0-9]{64}", self.sha256)
                and type(self.size) is int and 0 < self.size <= 100 * 1024**3):
            raise ValueError("Invalid model manifest entry.")


@dataclass(frozen=True)
class Pack:
    name: str
    group: str
    description: str
    files: tuple[Artifact, ...]
    note: str = ""
    requires: tuple[str, ...] = ()


def _manifest(name):
    rows = json.loads(Path(__file__).with_name(name + "-models.json").read_text(encoding="utf-8-sig"))
    if not rows:
        raise ValueError(f"Empty {name} manifest.")
    # The original Seed-VC manifest left its verified file length for the installer to resolve.
    if name == "voice" and rows[0]["size"] == 0 and rows[0]["sha256"] == "17aaccb16e230a5b105187b7bccf3a67ec9899047cddac255c335c73091a88c8":
        rows[0]["size"] = 3120809440
    return tuple(Artifact(**row) for row in rows)


def _whisper(name, length, digest):
    return Artifact(f"Whisper/{name}.pt",
                    f"https://openaipublic.azureedge.net/main/whisper/models/{digest}/{name}.pt",
                    length, digest)


# Each planner needs its own complete local Transformers directory. The files
# below are byte-identical across the indicated upstream revisions.
_BPE = (
    ("merges.txt", 1671839, "599bab54075088774b1733fde865d5bd747cbcc7a547c5bc12610e874e26f5e3"),
    ("vocab.json", 2776833, "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"),
)
_QWEN25_TOKENIZER = (
    ("tokenizer.json", 7031645, "c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539"),
    ("tokenizer_config.json", 7305, "5b5d4f65d0acd3b2d56a35b56d374a36cbc1c8fa5cf3b3febbbfabf22f359583"),
)
_QWEN_SMALL_CONFIG = ("generation_config.json", 242, "e558847a8b4402616f1273797b015104dc266fe4b520056fca88823ba8f8ebe6")


_QWEN3_CHAT = (
    ("generation_config.json", 239, "2325da0f15bb848e018c5ae071b7943332e9f871d6b60e2ed22ca97d4cb993d2"),
    ("tokenizer.json", 11422654, "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"),
    ("tokenizer_config.json", 9732, "d5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101"),
)
_QWEN3_BPE = (
    ("merges.txt", 1671853, "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5"),
    _BPE[1],
)
REASONING = frozenset(("qwen17", "qwen8", "qwen8gguf"))


def _planner(title, description, folder, repo, commit, files, bpe=_BPE):
    source = f"https://huggingface.co/Qwen/{repo}/resolve/{commit}/"
    artifacts = tuple(Artifact(f"{folder}/{name}", source + name, size, sha)
                      for name, size, sha in (*files, *bpe))
    return Pack(title, "Planning", description, artifacts, "Apache 2.0 · Local GPU when available, with CPU fallback.")


PLANNERS = {
    "qwen": _planner("Qwen 2.5 · 0.5B", "Quick storyboard drafts. The smallest local planner.",
        "Qwen", "Qwen2.5-0.5B-Instruct", "7ae557604adf67be50417f59c2c2f167def9a775", (
            ("config.json", 659, "18e18afcaccafade98daf13a54092927904649e1dd4eba8299ab717d5d94ff45"),
            _QWEN_SMALL_CONFIG, *_QWEN25_TOKENIZER,
            ("model.safetensors", 988097824, "fdf756fa7fcbe7404d5c60e26bff1a0c8b8aa1f72ced49e7dd0210fe288fb7fe"),
        )),
    "qwen15": _planner("Qwen 2.5 · 1.5B", "Turn short scripts into camera directions. Allow 8 GB of system RAM.",
        "Qwen25-1_5B", "Qwen2.5-1.5B-Instruct", "989aa7980e4cf806f80c7fef2b1adb7bc71aa306", (
            ("config.json", 660, "98d2ff8cc47488d08a2b0b3acf4eb99ef210779b42bd48605f6b8e36acdbf670"),
            _QWEN_SMALL_CONFIG, *_QWEN25_TOKENIZER,
            ("model.safetensors", 3087467144, "dd924a11b4c220f385b51ffa522daea7c9f3d850e31b162bb5661df483c6d3ee"),
        )),
    "qwen17": _planner("Qwen 3 · 1.7B", "Lightweight chat and optional reasoning. Allow 8 GB of system RAM.",
        "Qwen3-1_7B", "Qwen3-1.7B", "70d244cc86ccca08cf5af4e1e306ecf908b1ad5e", (
            ("config.json", 726, "1ddb5b89ebc90dcb417a45c213d818577e65976454d29385c8f6140771d95197"),
            *_QWEN3_CHAT,
            ("model.safetensors.index.json", 25605, "0d660e94b165eb912669a5249dff44b83188c4777a07ddb9611fb78d91b0578d"),
            ("model-00001-of-00002.safetensors", 3441185608, "169ad53ec313c3a34b06c0809216e4fc072cce444a5d4ff2b59690d064130ed5"),
            ("model-00002-of-00002.safetensors", 622329984, "912becff8d60672aa8628ef08c05898d9adf17c2ad4ae3caf99b065622fdeff9"),
        ), _QWEN3_BPE),
    "qwen4": _planner("Qwen 3 · 4B Instruct 2507", "Plan detailed shots from a script. Allow 16 GB of system RAM.",
        "Qwen3-4B-2507", "Qwen3-4B-Instruct-2507", "cdbee75f17c01a7cc42f958dc650907174af0554", (
            ("config.json", 727, "5beea1a4a34c62782bfb2f911c606741a3bab8f92d80a118fa053c28af12e8ba"),
            ("generation_config.json", 238, "835fffe355c9438e7a25be099b3fccaa98350b83451f9fd2d99512e74f1ade48"),
            ("tokenizer.json", 11422654, "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4"),
            ("tokenizer_config.json", 9377, "a62ff0a2472a0fa1b8eaabcb57c59b58afa42a22831dc141400b6e0cf2b65ce3"),
            ("model.safetensors.index.json", 32819, "d6c42883a895dfef5b0080ed2116a1bcd764f558406b98923d675978a1abf29c"),
            ("model-00001-of-00003.safetensors", 3957900840, "75311d91bb08cf0b882913da464a1e722a31fb44db35208663487efb7a3d8ed6"),
            ("model-00002-of-00003.safetensors", 3987450520, "0b48adbb1f60e901153d91907ba11ce63bd4b8b584482e730f48808d055dfba1"),
            ("model-00003-of-00003.safetensors", 99630640, "7dd39ccca5e4de123c74c14af44c9bf2eb75df33b4614382af0134528e060d5d"),
        )),
    "qwen7": _planner("Qwen 2.5 · 7B", "Plan complex scenes. Slow on CPU. Allow 24 GB or more of system RAM.",
        "Qwen25-7B", "Qwen2.5-7B-Instruct", "a09a35458c702b33eeacc393d103063234e8bc28", (
            ("config.json", 663, "7463bb0ea78315365e6c6b74de4e73bbcc8359dfb0c5a737584e077d42c0b03c"),
            ("generation_config.json", 243, "3a8f9087e486054c8a4a08dae2e5a3ba62e23da212b5b8c08bc42cb983c3459f"),
            *_QWEN25_TOKENIZER,
            ("model.safetensors.index.json", 27752, "624bf7c47cd12468fdc16e38a47cf4f19e0415b859a223ba3c027eed2f0e1028"),
            ("model-00001-of-00004.safetensors", 3945441440, "a1333e6293854747c481288ea83b348226af178dd565c49b6f9495ba1966aba7"),
            ("model-00002-of-00004.safetensors", 3864726352, "f5d25a2772cb825164a2a2c0fb6d51a87e282abf21e4dd75bc5cfb3cd0ea6185"),
            ("model-00003-of-00004.safetensors", 3864726424, "8efdec4c1bc12317ae1a38dc42b595ce777738a64deea3fcb8a0a91381bcdfd5"),
            ("model-00004-of-00004.safetensors", 3556377672, "1a72d403cdf0c1ec3cb7f289f17b394a01e64394c2e9b3c0f94dbce3faf879bd"),
        )),
    "qwen8": _planner("Qwen 3 · 8B", "Optional reasoning for complex studio plans. Slow on CPU. Allow 24 GB or more of system RAM.",
        "Qwen3-8B", "Qwen3-8B", "b968826d9c46dd6066d109eabc6255188de91218", (
            ("config.json", 728, "f7c4eadfbbf522470667b797a3c89be2524832d2d599797248dc304fff447c30"),
            *_QWEN3_CHAT,
            ("model.safetensors.index.json", 32878, "f9fdbcb91c23971c13ec5d5f2573d2349e8f61f2f049371ec699281748fdb1bc"),
            ("model-00001-of-00005.safetensors", 3996250744, "31d6a825ae35f11fb85b195b4c42c146c051e446433125a215336abdf95cbf5f"),
            ("model-00002-of-00005.safetensors", 3993160032, "5991236cea6fe21f3d43cab0f0e84448734fbbe0789816202989f2ddc9d18282"),
            ("model-00003-of-00005.safetensors", 3959604768, "c5185c4794be2d8a9784d5753c9922db38df478ce11f9ed0b415b7304d896836"),
            ("model-00004-of-00005.safetensors", 3187841392, "b5ee7de71fbf17db3d5704e0c8f2bc7d005ca9e1d7ca2aeb19827b0cfcaa917a"),
            ("model-00005-of-00005.safetensors", 1244659840, "20c2d6366ab85c90786ccdd829cd2b9e7d30ef3b2ebbb998280e7e4014b542ff"),
        ), _QWEN3_BPE),
}

ASSISTANTS = dict(PLANNERS, qwen8gguf=Pack(
    "Qwen3 8B · Compact", "Planning", "Reasoning and chat for Studio Assistant. 4-bit model with GPU acceleration and CPU fallback.",
    (Artifact("Assistant/Qwen3-8B-Q4_K_M.gguf",
              "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf",
              5027783488, "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785"),),
    "Qwen · Apache 2.0 · llama.cpp · Windows x64 or Apple silicon. Allow 8 GB of free RAM."))

_TENCENT = "Tencent’s community license excludes the EU, UK and South Korea, including use of outputs."
TRIPO = {
    "triposr": Pack("TripoSR", "3D", "Full-color mesh from a cutout. Runs on CPU or NVIDIA GPU.",
        tuple(Artifact(**item) for item in tripo.SPECS["triposr"]["weights"]),
        "Tripo AI & Stability AI · MIT · No fee or account. Allow 8 GB RAM, plus runtime space."),
    "triposg": Pack("TripoSG", "3D", "Detailed untextured shape from a cutout. Windows NVIDIA GPU, 8 GB+ VRAM.",
        tuple(Artifact(**item) for item in tripo.SPECS["triposg"]["weights"]),
        "VAST-AI-Research · MIT with Apache 2.0 components · No fee or account."),
}
HUNYUAN = {
    "hunyuan": Pack("Hunyuan3D 2 MV", "3D", "Build an untextured mesh from one to four views.",
                    _manifest("mesh"), _TENCENT),
    "hunyuan2": Pack("Hunyuan3D 2", "3D", "Single-image geometry. Plan for about 6 GB of VRAM.", (
        Artifact("checkpoints/hunyuan3d-dit-v2_fp16.safetensors",
                 "https://huggingface.co/Comfy-Org/Hunyuan-3D-2.0/resolve/15c2937a842a1f8cb5cedc840790ef973b583e5f/split_files/hunyuan3d-dit-v2_fp16.safetensors",
                 4928151562, "360bc281fc956d4acac0c3d36d5ec0ebf8cdddbf4b8892e894d12419388d479b"),), _TENCENT),
    "hunyuan21": Pack("Hunyuan3D 2.1", "3D", "Detailed geometry from one image. Plan for about 10 GB of VRAM.", (
        Artifact("checkpoints/hunyuan_3d_v2.1.safetensors",
                 "https://huggingface.co/Comfy-Org/Hunyuan-3D-2.1/resolve/d28dcff0eb85a3740955e24cb1d53def66591278/hunyuan_3d_v2.1.safetensors",
                 7365943290, "5f21e98a6cb99b13b5e224abaee33929570fff7af2b6a0060001559a04ba9d72"),), _TENCENT),
}

def _ace_pack(title, variant, description, size, sha256):
    path = f"diffusion_models/acestep_v1.5_{variant}.safetensors"
    repo = "https://huggingface.co/Comfy-Org/ACE-Step-1.5/resolve/371bb1680f8c88d8c1083f6ffb6330d3d55bff76/"
    return Pack("ACE-Step 1.5 " + title, "Audio", description,
                (Artifact(path, repo + "split_files/" + path, size, sha256),),
                "Apache 2.0 · Shares the text encoders and audio VAE from Turbo.", ("music",))


MUSIC_MODELS = {
    "music_base": _ace_pack("Base", "base", "50 sampling steps with guidance for more varied arrangements.",
                            4787825604, "4177f600501a6d4bd81cadaa0abac557ffd15c54e5c8cb52053cdb24a0844d6b"),
    "music_xl": _ace_pack("XL Turbo", "xl_turbo_bf16", "Larger 4B model with fast 8-step sampling. Uses more memory.",
                          9974719892, "86a1afb0a1f711f0e3304ff65d874df3ae6783db683dcf982513fb9b6d14ae71"),
    "music_xl_sft": _ace_pack("XL SFT", "xl_sft_bf16", "Fine-tuned 4B model with 50 guided steps. Uses more memory.",
                              9974719930, "3c05ae268353b3540fb1fd7db4fd77ffbda9802ec641b624e15648e030ecf3ce"),
    "music_xl_base": _ace_pack("XL Base", "xl_base_bf16", "4B base model with 50 guided steps. Uses more memory.",
                               9974719930, "56bf816fc9a69a5f45635e867b2ad742e1e648eb51fadb7d124cb8332d2e0940"),
}


def _stem_graph(stem, size, digest):
    repo = "https://huggingface.co/Best-Practice/spleeter-4stems-onnx/resolve/486643021f18a4d057d282fff1d11b89a30e9887/"
    return Artifact("Stems/Spleeter4/" + stem + ".onnx", repo + stem + ".onnx", size, digest)


SPLEETER = {
    "vocals": _stem_graph("vocals", 39361004, "341bd47da8a0ea590178e9d342cbd6ac168cf05f0bf8ce6a62d1ef18f8358701"),
    "drums": _stem_graph("drums", 39361003, "fe832ff1b9ea54b7d3fd8256fa464e21dbccb3cafa83d4f72d3ee2d5dc21f997"),
    "bass": _stem_graph("bass", 39361002, "be84af108ec6a5b538d35fd5643799393c4c0bbfa21f2ea1308ca1364a076d81"),
    "other": _stem_graph("other", 39361003, "9fa7fc4ecbe8d75f0b3c9fea65a0c8b7a32518a7c0ed55339036ad342fb8bedd"),
}


CATALOG = {
    "sd15": Pack("Stable Diffusion 1.5", "Image", "Image generation at 512 px. A smaller first download.", (
        Artifact("checkpoints/sd15.safetensors",
                 "https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/451f4fe16113bff5a5d2269ed5ad43b0592e9a14/v1-5-pruned-emaonly.safetensors",
                 4265146304, "6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa"),),
        "CreativeML Open RAIL-M"),
    "sdxl": Pack("SDXL Base 1.0", "Image", "Larger images with more detail at 1024 px.", (
        Artifact("checkpoints/sdxl.safetensors",
                 "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/462165984030d82259a11f4367a4eed129e94a7b/sd_xl_base_1.0.safetensors",
                 6938078334, "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b"),),
        "Open RAIL++"),
    "u2netp": Pack("U²-Net Portable", "Image", "Cut out a subject and export a transparent image.", (
        Artifact("Background/u2netp.onnx",
                 "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
                 4574861, "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"),)),
    "realesrgan": Pack("Real-ESRGAN 4×", "Image", "Enhance detail in images and short videos.", (
        Artifact("upscale_models/RealESRGAN_x4plus.pth",
                 "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth",
                 67040989, "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1"),)),
    "wan": Pack("Wan 2.2 · 5B", "Video", "Generate silent video from a prompt or starting frame.",
                tuple(Artifact(path, url, engine.SIZES[path], engine.HASHES[path]) for path, url in engine.MODELS.items())),
    "h3": Pack("MiniMax H3", "Video", "Generate video with synchronized sound.", _manifest("h3"),
               "Check MiniMax terms and authorization before use."),
    "reference": Pack("MiniMax H3 Recast", "Video", "Change a subject with visual references.", _manifest("reference"),
                      "Adds MiniMax H3 automatically. Use authorized likenesses.", ("h3",)),
    "faces": Pack("Face swap", "Video", "Replace a face in an image or clip.", _manifest("face"),
                  "Use authorized faces. Review InsightFace licensing before use."),
    "whisper_tiny": Pack("Whisper Tiny", "Speech", "Transcribe captions with the smallest speech model.", (
        _whisper("tiny", 75572083, "65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9"),)),
    "whisper_base": Pack("Whisper Base", "Speech", "Transcribe multilingual speech with a larger model.", (
        _whisper("base", 145262807, "ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e"),)),
    "voice": Pack("Seed-VC", "Speech", "Convert an isolated performance using an authorized voice sample.", _manifest("voice")),
    "music": Pack("ACE-Step 1.5 Turbo", "Audio", "Generate original music with optional vocals.", _manifest("music")),
    **MUSIC_MODELS,
    "spleeter4": Pack("Spleeter · 4 stems", "Audio", "Mix or export vocals, drums, bass and other instruments separately.",
                      tuple(SPLEETER.values()), "Deezer Spleeter · Best-Practice community ONNX conversion (Apache 2.0). "
                      "Runs locally on CPU. Review the original weight terms before commercial use."),
    "mdx": Pack("MDX Inst HQ 3", "Audio", "Separate vocals and instrumental audio.", (
        Artifact("Stems/UVR-MDX-NET-Inst_HQ_3.onnx",
                 "https://huggingface.co/nomadkaraoke/public_uvr_models/resolve/f47f33a33c05035e6829432e3063c2e37a99263f/UVR-MDX-NET-Inst_HQ_3.onnx",
                 66759214, "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc"),)),
    **ASSISTANTS,
    **TRIPO,
    **HUNYUAN,
}
_COMFY_DIRS = ("checkpoints", "diffusion_models", "text_encoders", "vae", "upscale_models")
_LEGACY = frozenset(("wan", "h3", "reference", "music", "voice", "hunyuan", "faces"))
_CHUNK = 1024**2


@lru_cache(maxsize=1)
def _mac_can_run_arm64():
    """Distinguish a translated Intel interpreter from a real Intel Mac.

    Do not enable native packages until the active Python is native as well.
    """
    try:
        result = subprocess.run(
            ["/usr/bin/arch", "-arm64", "/usr/bin/uname", "-m"],
            capture_output=True, timeout=3, check=False)
        return result.returncode == 0 and result.stdout.strip() == b"arm64"
    except (OSError, subprocess.SubprocessError):
        return False


def _restriction(key):
    if key == "triposg" and (platform.system() != "Windows" or not shutil.which("nvidia-smi")):
        return "TripoSG requires an NVIDIA GPU on Windows. Choose TripoSR for CPU rendering."
    if platform.system() == "Windows" and key in ("h3", "reference") and not shutil.which("nvidia-smi"):
        return "This H3 build needs an NVIDIA GPU."
    if platform.system() == "Darwin":
        if key in ("h3", "reference"):
            return "This build needs the Windows NVIDIA runtime."
        if platform.machine() != "arm64" and (key in ASSISTANTS or key in TRIPO or key in ("whisper_tiny", "whisper_base") or
                                               any(f.path.split("/")[0] in _COMFY_DIRS for f in CATALOG[key].files)):
            if _mac_can_run_arm64():
                return ("Video Gen is using Intel Python through Rosetta on Apple silicon. "
                        "Quit Video Gen, replace Video Gen.app with the latest Mac download from "
                        "videogen.fun, then reopen it from Applications to repair the runtime.")
            return ("This model requires Apple silicon. The current macOS runtime is Intel. "
                    "You can still edit videos and use compatible models.")
    return ""


class _Redirect(HTTPRedirectHandler):
    """Follow model hosts' CDN redirects over TLS only."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urlsplit(newurl)
        host = url.hostname or ""
        if (url.scheme != "https" or url.username or url.password or url.port not in (None, 443) or
                not (host in {"github.com", "huggingface.co", "openaipublic.azureedge.net"}
                     or host.endswith((".huggingface.co", ".hf.co", ".githubusercontent.com", ".blob.core.windows.net")))):
            raise ValueError("Unexpected model download redirect.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class _Cancelled(Exception):
    pass


def _atomic(path, value):
    temp = path.with_name(path.name + "." + secrets.token_hex(8) + ".tmp")
    try:
        with temp.open("x", encoding="utf-8") as dst:
            json.dump(value, dst, ensure_ascii=False, indent=2)
            dst.flush()
            os.fsync(dst.fileno())
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _local_path(value):
    if (not isinstance(value, str) or not value.strip() or len(value) > 1500
            or any(ord(ch) < 32 for ch in value) or value.startswith(("//", "\\\\"))):
        raise ValueError("Choose an absolute local folder path.")
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("Choose an absolute local folder path.")
    if os.name == "nt" and any(re.search(r'[:*?"<>|]|[. ]$', part) for part in path.parts[1:]):
        raise ValueError("That Windows path contains an invalid character.")
    return path


def _folder(value):
    # Resolving a link at preference-load time could silently retarget a future scan.
    path = _local_path(value)
    if path.exists() and not _direct(path).is_dir():
        raise ValueError("Choose a folder instead of a file.")
    return path


def _direct(path):
    """Use only ordinary local paths. A resolved symlink is not user consent to a new location."""
    if os.name == "nt":
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) not in (2, 3, 6):
            raise ValueError("Choose a folder on a local drive.")
    for node in reversed((path, *path.parents)):
        try:
            info = node.lstat()
        except FileNotFoundError:
            break
        if (stat.S_ISLNK(info.st_mode) or
                getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("Choose a direct path without links, junctions or reparse points.")
    return path


def _identity(info):
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns] if info else None


def _stamp(path, info):
    """Reusing a SHA requires a stable file ID and metadata-change time, not just mtime."""
    if not info or not info.st_ino:
        return None
    changed = info.st_ctime_ns
    if os.name == "nt":  # Windows st_ctime is creation time. FILE_BASIC_INFO has ChangeTime.
        import ctypes
        import msvcrt
        basic = (ctypes.c_int64 * 5)()
        try:
            with path.open("rb") as stream:
                if _identity(os.fstat(stream.fileno())) != _identity(info):
                    return None
                handle = ctypes.c_void_p(msvcrt.get_osfhandle(stream.fileno()))
                if not ctypes.windll.kernel32.GetFileInformationByHandleEx(
                        handle, 0, ctypes.byref(basic), ctypes.sizeof(basic)):
                    return None
                changed = basic[3]
        except OSError:
            return None
    return [*_identity(info), changed] if changed else None


def _source_file(source, artifact, single):
    """Check exact catalog locations or publisher basenames. Never scan a drive."""
    if source.is_dir():
        local = Path(artifact.path)
        remote = urlsplit(artifact.url).path
        after = remote.split("/resolve/", 1)[-1].split("/", 1)
        publisher = Path(after[1]) if "/resolve/" in remote and len(after) == 2 else Path(remote).name
        candidates = (local, Path(*local.parts[1:]), publisher, local.name, Path(remote).name)
        for relative in dict.fromkeys(map(Path, candidates)):
            if not relative.parts:
                continue
            if relative.is_absolute() or ".." in relative.parts:
                raise ValueError("Unexpected model path.")
            path = _direct(source / relative)
            info = _regular(path)
            if info and info.st_size == artifact.size:
                return path, info
        raise ValueError(f"Missing or wrong size: {artifact.path}. Select the folder containing the complete pack.")
    if not single:
        raise ValueError("Select the folder containing all files for this pack.")
    info = _regular(source)
    if not info or info.st_size != artifact.size:
        raise ValueError(f"The file size does not match {Path(artifact.path).name}. Choose the exact version shown.")
    return source, info


def _free(folder):
    try:
        while not folder.exists() and folder != folder.parent:
            # Missing removable volumes must not silently become local mount directories.
            if folder.parent == Path("/Volumes"):
                return None
            folder = folder.parent
        return shutil.disk_usage(folder).free
    except OSError:
        return None


def _regular(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError(f"Expected an ordinary model file at {path}.")
    return info


def _path(base, artifact):
    target = base / artifact.path
    for parent in target.parents:
        if parent == base:
            break
        if parent.is_symlink() or getattr(parent, "is_junction", lambda: False)() or parent.resolve() != parent:
            raise ValueError(f"Model folder cannot be a link: {parent}")
    return target


def _catalog_entries(payload):
    """Validate a signed, complete set of overrides against this app's immutable pack definitions."""
    if (not isinstance(payload, dict) or set(payload) != {"schema", "version", "packs"}
            or type(payload["schema"]) is not int or payload["schema"] != 1
            or type(payload["version"]) is not int or not 1 <= payload["version"] <= 2**53-1
            or not isinstance(payload["packs"], dict) or len(payload["packs"]) > len(CATALOG)):
        raise ValueError("Invalid model catalog. Check for an app update.")
    catalog = dict(CATALOG)
    for key, rows in payload["packs"].items():
        if (key not in CATALOG or key in TRIPO or not isinstance(rows, list)
                or len(rows) != len(CATALOG[key].files)):
            raise ValueError("The model catalog contains an incompatible pack.")
        original = CATALOG[key]
        values = {}
        for row in rows:
            if (not isinstance(row, dict) or set(row) != {"path", "url", "size", "sha256"}
                    or not all(isinstance(row[k], str) for k in ("path", "url", "sha256"))
                    or row["path"] in values):
                raise ValueError("Invalid or duplicate file in the model catalog.")
            values[row["path"]] = Artifact(**row)
        overrides = []
        revisions = {}
        for old in original.files:
            new = values.get(old.path)
            if new is None:
                raise ValueError("Model file paths must match this application.")
            if old != new:
                # Keep hosts, repositories, remote filenames and local destinations immutable.
                # Do not change any tokenizer templates, shard mappings, executable formats or
                # files checked against independent runtime manifests.
                prefix, sep, tail = old.url.partition("/resolve/")
                if (not sep or not prefix.startswith("https://huggingface.co/") or "/" not in tail
                        or not new.url.startswith(prefix + sep)):
                    raise ValueError("Model update source does not match this application.")
                revision, _, remote = new.url[len(prefix + sep):].partition("/")
                if (remote != tail.split("/", 1)[1] or not re.fullmatch("[0-9a-f]{40}", revision)
                        or revisions.setdefault(prefix, revision) != revision):
                    raise ValueError("Pin the model update to the original repository and filename.")
                if (old.size, old.sha256) != (new.size, new.sha256):
                    if (not old.path.endswith(".safetensors") or not remote.endswith(".safetensors")
                            or new.size > old.size * 2 or new.size < old.size / 2
                            or new.sha256 == old.sha256):
                        raise ValueError("This model change requires an app update.")
            overrides.append(new)
        catalog[key] = replace(original, files=tuple(overrides))
    return catalog


class _FolderScan:
    """One offline pass over the saved folder. Only complete, catalog-pinned packs are added."""

    def __init__(self, manager, folder, report):
        self.manager, self.folder, self.report = manager, folder, report
        self.device = folder.stat().st_dev
        self.summary = dict(added=[], existing=[], incomplete=[], conflicts=[], noSpace=[],
                            needsSetup=[], checked=0, copied=0, skipped=0)
        self.versions, self.targets, self.sizes, self.packs = {}, {}, {}, {}
        for key, pack in manager.catalog.items():
            if _restriction(key):
                continue
            # A signed update may be available while an older supported version is still in use.
            versions = dict.fromkeys((pack, manager.previous.get(key), CATALOG[key]))
            self.versions[key] = [version for version in versions if version]
            for version in self.versions[key]:
                for file in version.files:
                    self.targets.setdefault(folder / file.path, set()).add((file.size, file.sha256))
                    self.sizes.setdefault(file.size, set()).add(file.sha256)
                    self.packs.setdefault(file.sha256, set()).add(key)
        self.matches = {}   # (size, SHA-256) -> one verified source, regardless of its name
        self.direct = {}    # canonical path -> verified file already in place
        self.blocked = set()
        self.invalid = {}

    def _ordinary(self, path):
        info = _regular(_direct(path))
        if info and info.st_dev != self.device:
            raise ValueError("The file is on another volume.")
        return info

    def _discover(self):
        # Canonical files come first, including conflicting targets that must never be replaced.
        candidates = []
        for path in self.targets:
            self.manager._check()
            try:
                info = self._ordinary(path)
            except (OSError, ValueError):
                self.blocked.add(path)
                continue
            if info:
                if info.st_size in self.sizes:
                    candidates.append((path, info))
                else:
                    self.blocked.add(path)
        stack = [self.folder]
        visited = 0
        while stack:
            self.manager._check()
            directory = stack.pop()
            try:
                with os.scandir(_direct(directory)) as entries:
                    for entry in entries:
                        self.manager._check()
                        visited += 1
                        if visited % 256 == 0:
                            self.report(1, f"Searching the model folder · {visited:,} entries…")
                        path = Path(entry.path)
                        if path in self.targets or entry.name.startswith(".vg-"):
                            continue
                        try:
                            # lstat rather than DirEntry.stat: Windows caches incomplete link/device info.
                            info = path.lstat()
                            if (info.st_dev != self.device or stat.S_ISLNK(info.st_mode) or
                                    getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                                self.summary["skipped"] += 1
                            elif stat.S_ISDIR(info.st_mode):
                                stack.append(path)
                            elif stat.S_ISREG(info.st_mode) and info.st_size in self.sizes:
                                if info.st_nlink == 1:
                                    candidates.append((path, info))
                                else:
                                    self.summary["skipped"] += 1
                        except OSError:
                            self.summary["skipped"] += 1
            except (OSError, ValueError):
                if directory == self.folder:
                    raise ValueError("Could not read the saved model folder.") from None
                self.summary["skipped"] += 1
        return candidates

    def _receipt(self, path, info, stamp):
        row = self.manager.verified.get(str(path))
        if (stamp and self.manager.stamps.get(str(path)) == stamp
                and isinstance(row, list) and len(row) == 2 and row[1] == info.st_mtime_ns
                and isinstance(row[0], str) and (info.st_size, row[0]) in self.targets.get(path, ())):
            return row[0]

    def _verify(self, candidates):
        total = sum(info.st_size for _, info in candidates) or 1
        done = 0
        for path, info in candidates:
            self.manager._check()
            size = info.st_size
            canonical = path in self.targets
            if not canonical and not self.sizes[size]:
                done += size
                continue  # Every known hash of this size already has a verified source.
            try:
                if _identity(self._ordinary(path)) != _identity(info):
                    raise ValueError("A model changed during the scan.")
                stamp = _stamp(path, info) if canonical else None
                digest = self._receipt(path, info, stamp)
                if digest is None:
                    def tick(count, _message):
                        self.report(3 + 60*(done + count)/total, "Verifying model files…")
                    digest = self.manager._digest(path, tick)
                    self.summary["checked"] += 1
                    if (_identity(self._ordinary(path)) != _identity(info)
                            or stamp and _stamp(path, info) != stamp):
                        raise ValueError("A model changed during the scan.")
                fingerprint = size, digest
                if digest in self.sizes[size]:
                    self.matches[fingerprint] = (path, info)
                    self.sizes[size].discard(digest)
                if canonical:
                    if fingerprint in self.targets[path]:
                        self.direct[path] = (digest, info, stamp)
                    else:
                        self.blocked.add(path)
                        self.invalid[path] = info
            except (OSError, ValueError):
                self.summary["skipped"] += 1
                if canonical:
                    self.blocked.add(path)
            done += size

    def _plan(self):
        free = max(0, (_free(self.folder) or 0) - 32*_CHUNK)
        copies, reused = {}, {}
        for key, versions in self.versions.items():
            self.manager._check()
            conflict = partial = False
            for pack in versions:
                rows = [(self.folder / f.path, f) for f in pack.files]
                if any(p in self.blocked or p in self.direct and self.direct[p][0] != f.sha256
                       or p in copies and copies[p][1].sha256 != f.sha256 for p, f in rows):
                    conflict = True
                    continue
                found = [f for p, f in rows if (f.size, f.sha256) in self.matches]
                if len(found) != len(rows):
                    # Shared tokenizer files by themselves do not indicate a partial download.
                    partial |= any(p in self.direct for p, _ in rows) or any(
                        len(self.packs[f.sha256]) == 1 for f in found)
                    continue
                needed = sum(f.size for p, f in rows if p not in self.direct and p not in copies)
                if needed > free:
                    self.summary["noSpace"].append(key)
                    break
                free -= needed
                existing = True
                for path, file in rows:
                    if path in self.direct:
                        digest, info, _ = reused[path] = self.direct[path]
                        existing &= self.manager.verified.get(str(path)) == [digest, info.st_mtime_ns]
                    else:
                        copies.setdefault(path, (key, file, *self.matches[file.size, file.sha256]))
                        existing = False
                self.summary["existing" if existing else "added"].append(key)
                break
            else:
                if conflict or partial:
                    self.summary["conflicts" if conflict else "incomplete"].append(key)
        return copies, reused

    def _stage(self, copies, stages):
        total = sum(file.size for _, file, _, _ in copies.values())
        done = 0
        for target, (_, file, source, info) in copies.items():
            self.manager._check()
            _direct(target.parent).mkdir(parents=True, exist_ok=True)
            part = target.with_name(".vg-" + secrets.token_hex(16) + ".import")
            if self._ordinary(target) or _identity(self._ordinary(source)) != _identity(info):
                raise ValueError("The model folder changed during the scan. Scan again.")
            digest = hashlib.sha256()
            with source.open("rb") as src, part.open("xb") as dst:
                stages[target] = (part, os.fstat(dst.fileno()))
                if _identity(os.fstat(src.fileno())) != _identity(info):
                    raise ValueError("A model changed during import. Scan again.")
                while dst.tell() < file.size:
                    self.manager._check()
                    block = src.read(min(4*_CHUNK, file.size-dst.tell()))
                    if not block:
                        raise ValueError("Incomplete model file. Scan again after the download finishes.")
                    dst.write(block)
                    digest.update(block)
                    self.report(64 + 33*(done + dst.tell())/total, "Copying verified models…")
                dst.flush()
                os.fsync(dst.fileno())
            captured = self._ordinary(part)
            stages[target] = (part, captured)
            if (digest.hexdigest() != file.sha256 or not captured or captured.st_size != file.size
                    or _identity(self._ordinary(source)) != _identity(info)):
                raise ValueError("A model changed during import. Scan again.")
            done += file.size

    def _commit(self, copies, reused, stages):
        manager = self.manager
        with manager.lock:
            manager._check()
            self.report(99, "Registering verified model packs…")
            previous = dict(manager.verified), dict(manager.owned), dict(manager.stamps), manager.selected
            published = {}
            try:
                for path, info in self.invalid.items():
                    if _identity(self._ordinary(path)) == _identity(info):
                        manager.verified[str(path)] = ["invalid", info.st_mtime_ns]
                        manager.stamps.pop(str(path), None)
                        manager.owned.pop(str(path), None)
                for path, (digest, info, stamp) in reused.items():
                    if (_identity(self._ordinary(path)) != _identity(info)
                            or stamp and _stamp(path, info) != stamp):
                        raise ValueError("A model changed before registration. Scan again.")
                    manager.verified[str(path)] = [digest, info.st_mtime_ns]
                    manager.stamps[str(path)] = stamp
                    row = manager.owned.get(str(path))
                    if row and (not isinstance(row, list) or len(row) != 4 or row[2] != _identity(info)):
                        manager.owned.pop(str(path), None)
                for target, (key, file, source, info) in copies.items():
                    part, captured = stages[target]
                    if (self._ordinary(target) or _identity(self._ordinary(part)) != _identity(captured)
                            or _identity(self._ordinary(source)) != _identity(info)):
                        raise ValueError("The model folder changed before registration. Scan again.")
                    # Never replace a file that appeared during the scan, even between check and publish.
                    if os.name == "nt":
                        part.rename(target)  # Windows rename fails when the target already exists.
                    else:
                        os.link(part, target, follow_symlinks=False)
                        part.unlink()
                    published[target] = captured
                    record = self._ordinary(target)
                    if _identity(record) != _identity(captured):
                        raise ValueError("A model changed during registration. Scan again.")
                    manager.verified[str(target)] = [file.sha256, record.st_mtime_ns]
                    manager.stamps[str(target)] = _stamp(target, record)
                    manager.owned[str(target)] = [key, file.sha256, _identity(record), "managed"]
                manager.selected = list(dict.fromkeys([*manager.selected, *self.summary["added"]]))
                if copies or reused or self.invalid:
                    manager._save()
                self.summary["copied"] = len(copies)
            except Exception:
                manager.verified, manager.owned, manager.stamps, manager.selected = previous
                for path, info in published.items():
                    if _identity(self._ordinary(path)) == _identity(info):
                        path.unlink()
                raise

    def run(self):
        candidates = self._discover()
        self._verify(candidates)
        copies, reused = self._plan()
        stages = {}
        try:
            self._stage(copies, stages)
            self._commit(copies, reused, stages)
        finally:
            for path, info in stages.values():
                current = self._ordinary(path)
                if current and info and os.path.samestat(current, info):
                    path.unlink()
        summary = self.summary
        ready = self.manager.available()
        for key in summary["added"] + summary["existing"]:
            if not ready[key] or (self.manager.runtime_ready and any(
                    not self.manager.runtime_ready(k) for k in (key, *self.manager.catalog[key].requires))):
                summary["needsSetup"].append(key)
        message = f"Scan complete. {len(summary['added'])} added · {len(summary['existing'])} already verified."
        for key, label in (("incomplete", "incomplete"), ("conflicts", "with file conflicts"),
                           ("noSpace", "without enough space"), ("skipped", "unreadable or linked entries skipped")):
            n = summary[key] if key == "skipped" else len(summary[key])
            if n:
                message += f" {n} {label}."
        if summary["needsSetup"]:
            message += f" Use Install / update to finish setup for {len(summary['needsSetup'])}."
        return message


class Manager:
    """Manage a single background install with atomic publishing and resumable transfers."""

    def __init__(self, root, on_change=None, prepare=None, runtime_ready=None):
        self.root = Path(root).resolve()
        self.data = self.root / "Data"
        self.data.mkdir(exist_ok=True, parents=True)
        self.config = self.data / "model-store.json"
        self.default = self.root / "Models"
        self.comfy = self.root / "runtime" / "ComfyUI" / "models"
        self.on_change, self.prepare, self.runtime_ready = on_change, prepare, runtime_ready
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.busy = False
        self.readers = 0
        self.catalog = dict(CATALOG)
        self.previous = {}
        self.catalog_version = 0
        self.thread = None
        self.transfer = {}
        self.opener = None
        self.folder, self.history, self.selected, self.verified = self.default, [], [], {}
        self.owned = {}
        self.stamps = {}
        self._session = secrets.token_bytes(32)
        if self.config.is_file():
            try:
                settings = json.loads(self.config.read_text(encoding="utf-8"))
                self.folder = _folder(settings["folder"])
                self.history = [_folder(f) for f in settings.get("history", [])][:32]
                self.selected = [k for k in settings.get("selected", []) if k in CATALOG]
                if isinstance(settings.get("verified"), dict):
                    self.verified = settings["verified"]
                if isinstance(settings.get("stamps"), dict):
                    self.stamps = settings["stamps"]
                if isinstance(settings.get("owned"), dict):
                    self.owned = settings["owned"]
                elif "owned" not in settings:
                    self._previous_receipts()
            except (KeyError, OSError, TypeError, ValueError, RuntimeError):
                self.transfer = dict(status="error", message="Model settings could not be read. Check your model folder.")

    @contextmanager
    def reader(self):
        """Prevent installing into a local assistant's open model directory."""
        with self.lock:
            if self.busy:
                raise ValueError("Wait for model installation to finish.")
            self.readers += 1
        try:
            yield
        finally:
            with self.lock:
                self.readers -= 1

    def update_catalog(self, payload):
        """Called only after the release updater verifies the signature. Never downloads a model."""
        catalog = _catalog_entries(payload)
        version = payload["version"]
        with self.lock:
            if self.busy or self.readers:
                raise ValueError("Wait for the local model task to finish.")
            if version < self.catalog_version or (version == self.catalog_version and catalog != self.catalog):
                raise ValueError("The model catalog is older or conflicts with the installed version.")
            if version > self.catalog_version:
                for key, current in self.catalog.items():
                    if current != catalog[key] and not self._status(key)[3]:
                        self.previous[key] = current
                self.catalog = catalog
                self.catalog_version = version
        return dict(version=version, packs=list(payload["packs"]))

    def _save(self):
        _atomic(self.config, dict(folder=str(self.folder), history=list(map(str, self.history)),
                                 selected=self.selected, verified=self.verified, owned=self.owned, stamps=self.stamps))

    def _previous_receipts(self):
        # Older versions recorded verification, without distinguishing copies from
        # files verified in place. Only offer those in the built-in model folder
        # for separate, explicit user review. Never adopt an external installation.
        for key, pack in self.catalog.items():
            for artifact in pack.files:
                path = self.default / artifact.path
                if str(path) not in self.verified:
                    continue
                try:
                    info = _regular(_direct(path))
                    if (info and info.st_size == artifact.size and self.verified[str(path)] ==
                            [artifact.sha256, info.st_mtime_ns]):
                        self.owned[str(path)] = [key, artifact.sha256, _identity(info), "previous"]
                except (OSError, ValueError):
                    continue

    def _model_folder(self, path):
        path = _direct(path)
        if path == self.root or not path.name:
            raise ValueError("Choose a dedicated folder for models.")
        for name in ("Data", "Inputs", "Videos", "Pictures", "Music", "Meshes", "Captions",
                     "Cache", "Projects", "studio", "Tools", ".studio-env"):
            if path.is_relative_to(self.root / name):
                raise ValueError("Choose a separate model folder outside app and project files.")
        if path.is_relative_to(self.root / "runtime") and path != self.comfy:
            raise ValueError("Choose a model folder outside the runtime.")
        return path

    def _removal(self, key, folder):
        """Build the exact preview from app receipts, never from paths supplied by the UI."""
        if folder != self.folder:
            return None, "Save this model folder to manage its files."
        pack = self.catalog[key]
        matches = []
        try:
            eligible = [f for f in pack.files if str(folder / f.path) in self.owned]
            if not eligible:
                return None, "No app-managed files in this folder."
            self._model_folder(folder)
            for dep, other in self.catalog.items():
                if key in other.requires and not self._usable(dep)[3]:
                    return None, f"Uninstall {other.name} first. It needs this pack."
            shared = {f.path.casefold() for k, p in self.catalog.items() if k != key for f in p.files}
            for artifact in eligible:
                if artifact.path.casefold() in shared:
                    continue
                path = _path(folder, artifact)
                info = _regular(_direct(path))
                if not info:
                    continue
                entry = self.owned[str(path)]
                if (not isinstance(entry, list) or len(entry) != 4 or entry[0] != key
                        or entry[2] != _identity(info) or entry[3] not in ("managed", "previous")
                        or (entry[3] == "previous" and folder != self.default)
                        or self.verified.get(str(path)) != [entry[1], info.st_mtime_ns]
                        or info.st_dev != folder.stat().st_dev):
                    return None, "Files have changed. Review the model folder before removing them."
                variants = (pack, self.previous.get(key), CATALOG[key])
                if not any(f.path == artifact.path and f.sha256 == entry[1] and f.size == info.st_size
                           for version in variants if version for f in version.files):
                    return None, "The installed version cannot be verified."
                matches.append((artifact.path, entry))
        except (ValueError, OSError):
            return None, "Model files are linked or unavailable. Removal is disabled."
        if not matches:
            return None, "No removable files. Shared models stay in place."
        scope = json.dumps([key, str(folder), matches], separators=(",", ":")).encode()
        receipt = hmac.digest(self._session, scope, "sha256").hex()
        return dict(files=[name for name, _ in matches], size=sum(row[2][2] for _, row in matches),
                    previous=any(row[3] == "previous" for _, row in matches), receipt=receipt), ""

    def _roots(self, folder=None):
        return tuple(dict.fromkeys([folder or self.folder, self.folder, *self.history, self.default, self.comfy]))

    def comfy_args(self):
        # JSON is a YAML subset. Passing absolute paths as values avoids expansion of
        # environment variables or YAML punctuation in macOS/Windows folder names.
        with self.lock:
            paths = {}
            for i, root in enumerate(reversed(self._roots())):
                paths[f"vg_{i}"] = {"is_default": True, **{name: str(root/name) for name in _COMFY_DIRS}}
            config = self.data / "model-paths.yaml"
            _atomic(config, paths)
            return ["--extra-model-paths-config", str(config)]

    def _status(self, key, folder=None, pack=None):
        """Locate an entire pack on one disk. Keep legacy installations usable offline."""
        pack = pack or self.catalog[key]
        total = sum(file.size for file in pack.files)
        for base in self._roots(folder):
            present, missing, known, changed = False, 0, True, False
            for file in pack.files:
                try:
                    path = _path(base, file)
                    info = _regular(path)
                except (OSError, ValueError):
                    info = None
                if not info:
                    missing += file.size
                    continue
                present = True
                receipt = self.verified.get(str(path))
                verified = receipt == [file.sha256, info.st_mtime_ns]
                known &= verified
                legacy = (key in _LEGACY and base in (self.default, self.comfy) and receipt is None
                          and file in CATALOG[key].files)
                if info.st_size != file.size or (not verified and not legacy):
                    missing += file.size
                    changed = True
            if present:
                if missing == 0:
                    return base, known, False, 0
                if base == (folder or self.folder):
                    return base, False, True, missing
                if changed:
                    return folder or self.folder, False, True, total
        return folder or self.folder, False, False, total

    def _usable(self, key, folder=None, status=None):
        # A catalog check advertises an optional update. Keep using the working pack
        # until the user explicitly requests installation and every file verifies.
        status = status or self._status(key, folder)
        if status[3] and (key in self.previous or self.catalog[key] != CATALOG[key]):
            for old in (self.previous.get(key), CATALOG[key]):
                if old is not None and old != self.catalog[key]:
                    installed = self._status(key, folder, old)
                    if not installed[3]:
                        return installed
        return status

    def find(self, path):
        for key, pack in CATALOG.items():
            if any(file.path == path for file in pack.files):
                with self.lock:
                    return self._usable(key)[0] / path
        raise ValueError("Unknown model path.")

    def available(self):
        with self.lock:
            available = {key: not _restriction(key) and not self._usable(key)[3] for key in CATALOG}
            return {key: ok and all(available[d] for d in CATALOG[key].requires)
                    for key, ok in available.items()}

    def state(self, folder=None):
        with self.lock:
            folder = folder or self.folder
            packs = []
            ready = {}
            for key, pack in self.catalog.items():
                latest = self._status(key, folder)
                base, verified, repair, missing = self._usable(key, folder, latest)
                upgrade = bool(latest[3] and not missing)
                note = ("Update available. " if upgrade else "") + pack.note
                blocked = _restriction(key)
                runtime = bool(not self.runtime_ready or self.runtime_ready(key))
                ready[key] = not missing and runtime and not blocked and all(ready[d] for d in pack.requires)
                removal, protection = self._removal(key, folder)
                packs.append(dict(id=key, name=pack.name, group=pack.group, description=pack.description,
                                  note=note, size=sum(f.size for f in pack.files), requires=list(pack.requires),
                                  files=[dict(path=f.path, name=Path(urlsplit(f.url).path).name, size=f.size,
                                              sha256=f.sha256) for f in pack.files],
                                  removal=removal, protection=protection,
                                  remaining=latest[3], updateAvailable=upgrade, verified=verified, repair=repair, installed=ready[key],
                                  runtime=runtime, restriction=blocked, location=str(base)))
            return dict(catalogVersion=self.catalog_version, folder=str(folder), savedFolder=str(self.folder),
                        default=str(self.default), free=_free(folder), selected=list(self.selected),
                        packs=packs, busy=self.busy, transfer=self.transfer.copy())

    def cancel(self):
        self.stop.set()

    def post(self, payload):
        action = payload.get("action")
        with self.lock:
            if action == "cancel":
                self.cancel()
                return self.state()
            if self.busy:
                raise ValueError("Finish or cancel the current installation first.")
            if action in ("scan", "import", "uninstall"):
                return self._local_request(payload)
            folder = _folder(payload.get("folder", str(self.folder)))
            if action == "inspect":
                return self.state(folder)
            if action not in ("install", "save"):
                raise ValueError("Unknown model action.")
            if self.readers:
                raise ValueError("Finish the local assistant request before changing model files.")
            ids = payload.get("ids", [])
            if not isinstance(ids, list) or len(ids) > len(CATALOG) or any(type(k) is not str or k not in CATALOG for k in ids):
                raise ValueError("Choose models from the supplied list.")
            ids = list(dict.fromkeys(ids))
            keys = list(dict.fromkeys(x for key in ids for x in (*CATALOG[key].requires, key)))
            if action == "install":
                if not keys:
                    raise ValueError("Choose at least one model.")
                for key in keys:
                    if _restriction(key):
                        raise ValueError(_restriction(key))
            free = _free(folder)
            if free is None:
                raise ValueError("Cannot access this drive. Connect it or choose another folder.")
            folder.mkdir(parents=True, exist_ok=True)
            probe = folder / (".vg-write-test-" + secrets.token_hex(10))
            with probe.open("xb"):
                pass
            probe.unlink()
            changed = folder != self.folder
            old = self.folder, self.history, self.selected
            self.history = [p for p in self._roots() if p not in (folder, self.default, self.comfy)][:32]
            self.folder, self.selected = folder, ids
            try:
                self._save()
            except Exception:
                self.folder, self.history, self.selected = old
                raise
            self.transfer = dict(status="done", message="Model preferences saved.")
            if action == "install" or (changed and self.on_change):
                self.busy = True
                self.stop.clear()
                self.transfer = dict(status="active", message="Checking your installation…", progress=0)
                self.thread = threading.Thread(target=self._worker, args=(keys if action == "install" else [],),
                                               daemon=True, name="Model installer")
                self.thread.start()
            return self.state()

    def _local_request(self, payload):
        if self.readers:
            raise ValueError("Finish the local assistant request before changing model files.")
        key, action = payload.get("id"), payload["action"]
        if action == "scan":
            if (payload.keys() - {"action", "folder", "ids"} or
                    _local_path(payload.get("folder", str(self.folder))) != self.folder):
                raise ValueError("Save the model folder before scanning it.")
            folder = self._model_folder(self.folder)
            if self.root.is_relative_to(folder) or not folder.is_dir():
                raise ValueError("Save a dedicated local model folder first.")
            argument = None
        elif not isinstance(key, str) or key not in self.catalog:
            raise ValueError("Choose a model from the catalog.")
        else:
            folder = self._model_folder(_local_path(payload.get("folder")))
            if folder.exists() and not folder.is_dir():
                raise ValueError("Choose a folder for your models.")
        if action == "import":
            if _restriction(key):
                raise ValueError(_restriction(key))
            source = _direct(_local_path(payload.get("source")))
            if not source.is_dir() and not _regular(source):
                raise ValueError("The selected model file or folder could not be found.")
            if not source.is_dir() and len(self.catalog[key].files) > 1:
                raise ValueError("Choose a folder containing the complete pack.")
            argument = source
        elif action == "uninstall":
            argument, problem = self._removal(key, folder)
            if not argument:
                raise ValueError(problem)
            if (payload.get("confirmed") is not True or argument["receipt"] != payload.get("receipt")
                    or (argument["previous"] and payload.get("reviewPrevious") is not True)):
                raise ValueError("Review and confirm the exact files before uninstalling.")
        self.busy = True
        self.stop.clear()
        message = "Searching the model folder…" if action == "scan" else "Checking model files…"
        self.transfer = dict(status="active", action=action, pack=key, message=message, progress=0)
        self.thread = threading.Thread(target=self._local_worker, args=(action, key, folder, argument),
                                       name="Model " + action, daemon=True)
        self.thread.start()
        return self.state()

    def _local_worker(self, action, key, folder, argument):
        def report(value, message):
            with self.lock:
                self.transfer.update(message=message, progress=round(min(100, value), 1))
        try:
            self._check()
            detail = {}
            if action == "scan":
                scan = _FolderScan(self, folder, report)
                message = scan.run()
                detail["summary"] = scan.summary
            elif action == "import":
                message = self._import(key, folder, argument, report)
            else:
                message = self._uninstall(key, folder, argument, report)
            status = dict(status="done", message=message, progress=100, **detail)
        except _Cancelled:
            status = dict(status="cancelled", message="Stopped. Existing model files are unchanged.")
        except Exception as exc:
            status = (dict(status="cancelled", message="Stopped. Existing model files are unchanged.")
                      if self.stop.is_set() else dict(status="error", message=str(exc)))
        self._finish(dict(status, action=action, pack=key))

    def _import(self, key, folder, source, report):
        pack = self.catalog[key]
        files = []
        total = 0
        for file in pack.files:
            self._check()
            path, info = _source_file(source, file, len(pack.files) == 1)
            target = _direct(_path(folder, file))
            old = _regular(target)
            if old and old.st_size != file.size:
                raise ValueError(f"{target.name} already exists with different contents. Select another model folder.")
            files.append((file, path, info, target, old))
            total += file.size
        needed = sum(f.size for f, _, _, _, old in files if not old)
        if needed and (_free(folder) or 0) < needed + 32*_CHUNK:
            raise ValueError("Insufficient space for the imported copy. Choose another model folder.")

        done = 0
        pending, reused, stages = [], [], []
        try:
            for file, path, info, target, old in files:
                self._check()
                def tick(n, message):
                    report(80*(done + n)/total, message)
                if old:
                    # A user may already have placed the original at the exact
                    # destination. Register it without taking ownership.
                    if path != target and self._digest(path, tick) != file.sha256:
                        raise ValueError(f"SHA-256 mismatch for {path.name}. Choose the exact version shown.")
                    if self._digest(target, tick) != file.sha256:
                        raise ValueError(f"SHA-256 mismatch for {target.name}. Existing files will not be overwritten.")
                    reused.append((file, target, old))
                else:
                    _direct(target.parent).mkdir(parents=True, exist_ok=True)
                    part = target.with_name(".vg-" + secrets.token_hex(16) + ".import")
                    with _direct(path).open("rb") as src, part.open("xb") as dst:
                        stages.append(part)
                        if _identity(os.fstat(src.fileno())) != _identity(info):
                            raise ValueError("The source file changed. Choose it again.")
                        while dst.tell() < file.size:
                            self._check()
                            block = src.read(min(4*_CHUNK, file.size-dst.tell()))
                            if not block:
                                raise ValueError(f"{path.name} is incomplete.")
                            dst.write(block)
                            tick(dst.tell()/2, "Copying " + path.name + "…")
                    captured = _regular(part)
                    digest = self._digest(part, lambda count, msg: tick((count+file.size)/2, msg))
                    if digest != file.sha256:
                        raise ValueError(f"SHA-256 mismatch for {path.name}. Choose the exact version shown.")
                    pending.append((file, target, None, part, captured))
                if _identity(_regular(_direct(path))) != _identity(info):
                    raise ValueError("The source changed during import. Choose it again.")
                done += file.size
            self._check()
            if self.prepare and (not self.runtime_ready or not self.runtime_ready(key)):
                report(80, "Preparing the model runtime…")
                self.prepare(key, lambda value, msg: report(80 + .18*value, msg), self.stop.is_set)
            self._check()
            with self.lock:
                self._check()
                _direct(folder)
                previous = self.folder, self.history, self.selected
                self.history = [p for p in self._roots() if p not in (folder, self.default, self.comfy)][:32]
                self.folder = folder
                self.selected = list(dict.fromkeys([*self.selected, key]))
                try:
                    self._publish_pack(key, pending, reused)
                except Exception:
                    self.folder, self.history, self.selected = previous
                    raise
            message = f"{pack.name} imported and verified. Original files are unchanged."
            missing = [self.catalog[dep].name for dep in pack.requires if self._usable(dep)[3]
                       or (self.runtime_ready and not self.runtime_ready(dep))]
            if missing:
                message += " To use it, install " + ", ".join(missing) + "."
            return message
        finally:
            for part in stages:
                if part.exists() and _regular(_direct(part)):
                    part.unlink()

    def _uninstall(self, key, folder, preview, report):
        # Hash everything before the first rename. Recursively removing a directory
        # would also remove files owned by the user or another model.
        checked = []
        done = 0
        for name in preview["files"]:
            self._check()
            path = _direct(folder / name)
            row = self.owned[str(path)]
            if _identity(_regular(path)) != row[2]:
                raise ValueError(f"{path.name} has changed. Nothing was removed.")
            digest = self._digest(path, lambda count, msg: report(95*(done+count)/preview["size"], msg))
            if _identity(_regular(_direct(path))) != row[2]:
                raise ValueError(f"{path.name} has changed. Nothing was removed.")
            if digest != row[1]:
                # Size and timestamp alone no longer establish that this copy is safe to use.
                with self.lock:
                    self.verified[str(path)] = ["invalid", row[2][3]]
                    self._save()
                raise ValueError(f"SHA-256 mismatch for {path.name}. Nothing was removed.")
            done += row[2][2]
            checked.append((path, row))
        with self.lock:
            self._check()
            if self._removal(key, folder)[0] != preview:
                raise ValueError("The files changed. Review this model again.")
            report(98, "Removing verified files…")
            moved = []
            previous = dict(self.verified), dict(self.owned), dict(self.stamps), self.selected
            try:
                for path, row in checked:
                    hidden = path.with_name(".vg-" + secrets.token_hex(16) + ".removing")
                    _direct(path).rename(hidden)
                    moved.append((path, hidden, row))
                    if _identity(_regular(hidden)) != row[2]:
                        raise ValueError("Files changed during removal.")
                    self.owned.pop(str(path))
                    self.verified.pop(str(path))
                    self.stamps.pop(str(path), None)
                self.selected = [k for k in self.selected if k != key]
                self._save()
            except Exception:
                self.verified, self.owned, self.stamps, self.selected = previous
                for path, hidden, _ in reversed(moved):
                    if not path.exists():
                        hidden.rename(path)
                raise
            for _, hidden, row in moved:
                if _identity(_regular(_direct(hidden))) != row[2]:
                    raise ValueError("A staged file changed and was preserved.")
                hidden.unlink()
        return f"{self.catalog[key].name} uninstalled. Other models, software and projects are unchanged."

    def _check(self):
        if self.stop.is_set():
            raise _Cancelled()

    def _worker(self, keys):
        failed = []
        try:
            for index, key in enumerate(keys):
                pack = self.catalog[key]
                self._check()

                def report(percent, message):
                    with self.lock:
                        self.transfer = dict(status="active", pack=key, message=message,
                                             progress=round(100 * (index + min(1, max(0, percent/100))) / len(keys), 1))

                try:
                    if self.prepare and (not self.runtime_ready or not self.runtime_ready(key)):
                        report(0, f"Preparing {pack.name}…")
                        self.prepare(key, lambda p, m: report(p*.1, m), self.stop.is_set)
                    self._check()
                    with self.lock:
                        base = self._usable(key)[0]
                    pending = []
                    total = sum(f.size for f in pack.files)
                    done = 0
                    for file in pack.files:
                        self._check()
                        def tick(count, message):
                            report(10 + 90*(done + count)/total, message)
                        self._install(base, file, tick, pending)
                        done += file.size
                    self._check()
                    self._publish_pack(key, pending)
                    report(100, f"{pack.name} installed.")
                except _Cancelled:
                    raise
                except Exception as exc:
                    self._check()
                    failed.append(f"{pack.name}: {exc}")
            self._check()
            status = dict(status="done", progress=100, message="Models installed and verified." if keys else "Model preferences saved.")
            if failed:
                status = dict(status="error", message="\n".join(failed))
        except _Cancelled:
            status = dict(status="cancelled", message="Stopped. Install again to resume partial downloads.")
        except Exception as exc:
            status = dict(status="error", message=str(exc))
        self._finish(status)

    def _finish(self, status):
        try:
            if self.on_change:
                self.on_change()
        except Exception as exc:
            status = dict(status="error", message=f"{status['message']}\nCould not refresh models: {exc}")
        with self.lock:
            self.transfer = status
            self.busy = False

    def _digest(self, path, tick):
        digest = hashlib.sha256()
        info = _regular(_direct(path))
        with path.open("rb") as src:
            if not info or _identity(os.fstat(src.fileno())) != _identity(info):
                raise ValueError("The model changed before verification. Try again.")
            while block := src.read(4 * _CHUNK):
                self._check()
                digest.update(block)
                tick(src.tell(), f"Checking {path.name}…")
        return digest.hexdigest()

    def _record(self, target, file):
        with self.lock:
            info = _regular(_direct(target))
            self.verified[str(target)] = [file.sha256, info.st_mtime_ns]
            self.stamps[str(target)] = _stamp(target, info)
            self._save()

    def _install(self, base, file, tick, pending):
        target = _path(base, file)
        target.parent.mkdir(parents=True, exist_ok=True)
        old = _regular(target)
        if old and old.st_size == file.size:
            if self._digest(target, tick) == file.sha256:
                self._record(target, file)
                return
            # Do not report a failed legacy file as installed after cancellation.
            with self.lock:
                if str(target) not in self.verified:
                    self.verified[str(target)] = ["invalid", old.st_mtime_ns]
                    self._save()
        part = target.with_name(".vg-" + file.sha256 + ".part")
        info = _regular(part)
        size = info.st_size if info else 0
        if size > file.size:
            raise ValueError(f"Oversized partial file. Check {part}.")
        if shutil.disk_usage(base).free < file.size - size + 32 * _CHUNK:
            raise ValueError(f"Insufficient space in {base}. Free space and retry.")
        for attempt in range(3):
            self._check()
            try:
                self._fetch(file, part, tick)
                break
            except (HTTPError, URLError, TimeoutError, ConnectionError, http.client.HTTPException, EOFError) as exc:
                if isinstance(exc, HTTPError):
                    exc.close()
                    if exc.code in (401, 403, 404):
                        raise ValueError(f"Publisher returned HTTP {exc.code} for {target.name}. Check access or update Video Gen.") from exc
                if attempt == 2:
                    raise ValueError(f"Download interrupted for {target.name}. Check your connection and retry to resume.") from exc
                tick(0, f"Reconnecting for {target.name}…")
                self.stop.wait(2**attempt)
        self._check()
        if self._digest(part, lambda n, _: tick(file.size, f"Verifying {target.name} · {int(n*100/file.size)}%")) != file.sha256:
            part.unlink(missing_ok=True)
            raise ValueError(f"{target.name} failed SHA-256 verification. The incomplete download was discarded. Try again.")
        self._check()
        pending.append((file, target, old, part, _regular(part)))

    def _publish_pack(self, key, pending, reused=()):
        """Commit only verified downloads and restore replaced files if any rename fails."""
        if not pending and not reused:
            return
        with self.lock:
            changed = []
            receipts = dict(self.verified), dict(self.owned), dict(self.stamps)
            try:
                for file, target, old in reused:
                    if _identity(_regular(_direct(target))) != _identity(old):
                        raise ValueError(f"{target.name} changed during import.")
                    self.verified[str(target)] = [file.sha256, old.st_mtime_ns]
                    self.stamps[str(target)] = _stamp(target, old)
                for file, target, old, part, checked in pending:
                    if (_identity(_regular(_direct(target))) != _identity(old) or
                            _identity(_regular(_direct(part))) != _identity(checked)):
                        raise ValueError(f"{target.name} changed during installation. Please retry.")
                    backup = None
                    if old:
                        backup = target.with_name(target.name + ".previous-" + secrets.token_hex(6))
                        target.rename(backup)
                    changed.append((target, backup, part))
                    part.replace(target)
                    info = _regular(target)
                    self.verified[str(target)] = [file.sha256, info.st_mtime_ns]
                    self.stamps[str(target)] = _stamp(target, info)
                    self.owned[str(target)] = [key, file.sha256, _identity(info), "managed"]
                self._save()
            except Exception:
                self.verified, self.owned, self.stamps = receipts
                for target, backup, part in reversed(changed):
                    if not part.exists() and target.exists():
                        target.rename(part)
                    if backup and not target.exists():
                        backup.rename(target)
                raise

    def _fetch(self, file, part, tick):
        info = _regular(part)
        offset = info.st_size if info else 0
        if offset == file.size:
            return
        name = Path(file.path).name
        tick(offset, f"Connecting for {name}…")
        headers = {"User-Agent": "VideoGen-Model-Installer", "Accept-Encoding": "identity"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        if self.opener is None:
            context = ssl.create_default_context()
            try:
                import certifi
                context.load_verify_locations(cafile=certifi.where())
            except ImportError:
                pass
            self.opener = build_opener(_Redirect(), HTTPSHandler(context=context))
        with self.opener.open(Request(file.url, headers=headers), timeout=25) as response:
            if response.status == 206:
                expected = f"bytes {offset}-{file.size-1}/{file.size}"
                if response.headers.get("Content-Range") != expected:
                    raise ValueError("The publisher returned the wrong download range. Retry later.")
            elif response.status == 200:
                offset = 0
            else:
                raise ValueError("Unexpected download response.")
            length = response.headers.get("Content-Length")
            if length is not None and int(length) != file.size - offset:
                raise ValueError(f"Unexpected download size for {name}. Check for an app update.")
            with part.open("ab" if offset else ("wb" if info else "xb")) as out:
                while offset < file.size:
                    self._check()
                    chunk = response.read(min(_CHUNK, file.size-offset))
                    if not chunk:
                        raise EOFError()
                    out.write(chunk)
                    offset += len(chunk)
                    tick(offset, f"{name} · {offset / 1e6:,.1f} of {file.size / 1e6:,.1f} MB")


