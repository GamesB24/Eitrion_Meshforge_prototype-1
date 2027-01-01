"""Shared Ethri installer and local launcher for Windows, macOS and Linux."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENV = ROOT / ".venv"
VPY = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
MARKER = VENV / "meshforge_setup_ok.txt"
TRIPOSR_SHA = "107cefdc244c39106fa830359024f6a2f1c78871"


def run(args):
    print("+ " + " ".join(str(a) for a in args), flush=True)
    subprocess.run([str(a) for a in args], cwd=ROOT, check=True)


def pip(*args):
    run([VPY, "-m", "pip", "install", *args])


def check_python(full=False):
    version = sys.version_info[:2]
    if version < (3, 10):
        raise RuntimeError("Python 3.10 or newer is required. Install Python 3.11 from https://www.python.org/downloads/.")
    if full and version > (3, 12):
        raise RuntimeError("Image-to-3D setup requires Python 3.10, 3.11 or 3.12. "
                           "If Ethri_Engine/.venv uses another version, remove that environment "
                           "and install again with Python 3.11. The standard editor install works without it.")


def get_triposr():
    dest = ROOT / "third_party" / "TripoSR"
    if (dest / "tsr" / "system.py").is_file():
        return
    if dest.exists():
        raise RuntimeError(f"{dest} exists but is incomplete. Move or remove that folder and retry.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        tmp = Path(tmp)
        archive = tmp / "triposr.zip"
        url = f"https://github.com/VAST-AI-Research/TripoSR/archive/{TRIPOSR_SHA}.zip"
        print(f"Downloading TripoSR from {url}", flush=True)
        urllib.request.urlretrieve(url, archive)
        with zipfile.ZipFile(archive) as z:
            for member in z.infolist():
                target = (tmp / "src" / member.filename).resolve()
                if not target.is_relative_to((tmp / "src").resolve()):
                    raise RuntimeError("Unexpected path in TripoSR archive.")
            z.extractall(tmp / "src")
        source = tmp / "src" / f"TripoSR-{TRIPOSR_SHA}"
        if not (source / "tsr" / "system.py").is_file():
            raise RuntimeError("Downloaded TripoSR archive is incomplete.")
        shutil.move(str(source), str(dest))


def install(full=False):
    check_python(full)
    previous = MARKER.read_text().strip() if MARKER.exists() else ""
    if not VPY.exists():
        print(f"Creating virtual environment in {VENV}", flush=True)
        run([sys.executable, "-m", "venv", VENV])
    if MARKER.exists():
        MARKER.unlink()
    constraints = str(ROOT / "windows-constraints.txt")
    use_cuda = sys.platform != "darwin" and shutil.which("nvidia-smi") is not None
    if use_cuda:
        try:
            use_cuda = subprocess.run(["nvidia-smi"], stdout=subprocess.DEVNULL,
                                      stderr=subprocess.DEVNULL).returncode == 0
        except OSError:
            use_cuda = False
    keep_full = not full and previous.startswith("setup ok")
    extra = ["-c", constraints] if (full or keep_full) else []
    if full:
        get_triposr()
        if sys.platform == "darwin":
            pip("torch==2.5.1", "torchvision==0.20.1")
        else:
            index = "cu121" if use_cuda else "cpu"
            pip("torch==2.5.1", "torchvision==0.20.1", "--index-url",
                f"https://download.pytorch.org/whl/{index}")
        pip("-r", ROOT / "requirements-core.txt", "-r", ROOT / "requirements.txt", *extra)
        gpu_ok = False
        if use_cuda:
            try:
                pip("rembg[gpu]", "onnxruntime-gpu", *extra)
                gpu_ok = True
            except subprocess.CalledProcessError:
                print("GPU background removal could not be installed; using CPU.", flush=True)
                run([VPY, "-m", "pip", "uninstall", "-y", "onnxruntime-gpu"])
        if not gpu_ok:
            pip("rembg[cpu]", "onnxruntime", *extra)
        site = subprocess.check_output(
            [str(VPY), "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
            text=True).strip()
        shutil.copyfile(ROOT / "torchmcubes_shim.py", Path(site) / "torchmcubes.py")
        run([VPY, "-c",
             "import sys; sys.path.insert(0, 'third_party/TripoSR'); "
             "import torch, torchmcubes, rembg, onnxruntime, tsr.system"])
    else:
        pip("-r", ROOT / "requirements-core.txt", *extra)
    run([VPY, "-c",
         "import meshforge.server, backend.multiplayer, backend.hub; "
         "import fastapi, uvicorn, websockets, numpy, trimesh; "
         "print('Ethri dependencies OK')"])
    MARKER.write_text("setup ok full\n" if (full or keep_full) else "core\n")
    print("\nSetup finished. Start Ethri with run.bat (Windows) or ./run.sh (macOS/Linux).", flush=True)


def start(args):
    if not VPY.exists() or not MARKER.exists():
        print("Ethri is not installed yet. Installing the standard editor first...", flush=True)
        install(False)
    args = list(args)
    no_browser = "--no-browser" in args
    args = [a for a in args if a != "--no-browser"]
    for i, arg in enumerate(args):
        if arg == "--project" and i + 1 < len(args):
            args[i + 1] = str(Path(args[i + 1]).expanduser().resolve())
        elif arg.startswith("--project="):
            args[i] = "--project=" + str(Path(arg.split("=", 1)[1]).expanduser().resolve())
    if not no_browser and "--open" not in args and "--help" not in args and "-h" not in args:
        args.insert(0, "--open")
    env = dict(os.environ)
    env.setdefault("HF_HOME", str(ROOT / "models" / "huggingface"))
    env.setdefault("U2NET_HOME", str(ROOT / "models" / "u2net"))
    env.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    if no_browser:
        env["MESHFORGE_OPEN_BROWSER"] = "0"
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [str(VPY), "-m", "meshforge.server", *args]
    if os.name != "nt":
        os.chdir(ROOT)
        os.execve(str(VPY), cmd, env)
    proc = subprocess.Popen(cmd, cwd=ROOT, env=env)
    while True:
        try:
            return proc.wait()
        except KeyboardInterrupt:
            # The console sends Ctrl+C to the server too; wait for it to shut down.
            continue


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    args = sys.argv[2:]
    try:
        if mode == "install":
            if args in (["--help"], ["-h"]):
                print("Usage: install [--full]\nInstalls the standard editor. --full also installs optional TripoSR image-to-3D.")
                return 0
            if args not in ([], ["--full"]):
                raise RuntimeError("Usage: install [--full]")
            install(args == ["--full"])
            return 0
        if mode == "run":
            return start(args)
        raise RuntimeError("Unknown launcher mode.")
    except subprocess.CalledProcessError as err:
        print(f"\nEthri setup failed (exit {err.returncode}). Check the error above and run the installer again.", file=sys.stderr)
        if sys.platform.startswith("linux"):
            print("On Debian/Ubuntu, install the venv module if needed: sudo apt install python3-venv", file=sys.stderr)
        return err.returncode or 1
    except KeyboardInterrupt:
        return 130
    except Exception as err:
        print(f"\nEthri could not continue: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
