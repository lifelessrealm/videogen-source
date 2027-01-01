"""Check the desktop source distribution. No credentials or network access required."""
import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWED = re.compile(
    r"(?:LICENSE|README\.md|CONTRIBUTING\.md|SECURITY\.md|\.gitignore|\.gitattributes|"
    r"\.github/workflows/verify\.yml|tools/verify-source\.py|"
    r"site/desktop/(?:base\.txt|Setup\.cs|launch-mac|bootstrap\.ps1|build-win\.ps1|build-mac\.py)|"
    r"site/studio/(?:VideoGen\.ico|[\w-]+\.(?:py|txt)|[\w-]+-models\.json|web/[\w-]+\.(?:js|html|svg|css))|"
    r"tests/[\w-]+\.(?:cjs|py))")
SENSITIVE = re.compile(rb"-----BEGIN (?:\w+ )?PRIVATE KEY|(?:github_pat_|gh[pousr]_|sk-(?:ant-|proj-)?|hf_|xai-|vercel_blob_rw_)[A-Za-z0-9_-]{24,}|(?:[a-z]:[\\/]+Users[\\/]+(?!Public[\\/])|/Users/)[\w.-]+", re.I)


def check():
    failed = []
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().strip('\0').split('\0')
    for name in paths:
        path = ROOT / name
        if not ALLOWED.fullmatch(name) or path.is_symlink() or not path.is_file():
            failed.append(name)
            continue
        data = path.read_bytes()
        if len(data) > 8 * 1024**2 or (name.endswith(".ico") and not data.startswith(b"\0\0\1\0")):
            failed.append(name)
        elif not name.endswith(".ico") and (b'\0' in data or SENSITIVE.search(data)):
            failed.append(name)
    if failed:
        raise SystemExit("Review files before publishing " + ", ".join(failed))
    for name in ["LICENSE", "site/studio/release-key.txt", "site/studio/web/index.html", "site/desktop/Setup.cs"]:
        assert name in paths, name
    key = bytes.fromhex((ROOT/"site/studio/release-key.txt").read_text().strip())
    assert len(key) == 32
    print(len(paths), "source files checked. Release verification key fingerprint", hashlib.sha256(key).hexdigest())


def prepare():
    from PIL import Image, ImageDraw
    for i, name in enumerate(("abyss", "bloom", "halo", "pulse")):
        dest = ROOT / ("site/studio/web/" + name + ".jpg")
        if dest.exists():
            continue
        image = Image.new("RGB", (720, 480), "#141417")
        draw = ImageDraw.Draw(image)
        for j in range(14):
            draw.ellipse((30+j*20, -110+i*30, 530+j*20, 390+i*30), outline=("#93aaf4", "#f98746", "#b290ef", "#94e2be")[i], width=4)
        with dest.open("xb") as out:
            image.save(out, format="JPEG", quality=91)


if __name__ == "__main__":
    check()
    if "--prepare" in sys.argv:
        prepare()
