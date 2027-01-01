"""FastAPI app: REST API + static single-page frontend. Run: python -m meshforge.server"""
from __future__ import annotations
import json, mimetypes, os, sys
from pathlib import Path
from dataclasses import asdict
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi import Request, Body

from .agent_gateway import router as agent_router
from .controls import router as controls_router
from .crowd import router as crowd_router
from .pcg import router as pcg_router
from .smart_ui import router as smart_ui_router
from .web_export import router as web_export_router
from .plugins.manager import PluginManager, install_log_filter
from . import autosave as autosave_mod

from .engines import list_engines, TRIPOSR_DIR_ON_PATH  # noqa: F401  (puts TripoSR on sys.path)
from .jobs import JobQueue
from .runners import RUNNERS

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
app = FastAPI(title="MeshForge prototype")
jobs = JobQueue()
PLUGINS = Path(__file__).resolve().parent.parent / "plugins"
plugin_manager = PluginManager(PLUGINS)
install_log_filter()

# Windows reads MIME types from the registry, where .mjs is often missing or text/plain.
# Browsers refuse module scripts served as text/plain, so Rapier physics never loaded on Windows.
# Register the types explicitly on every platform. Original MIT code.
mimetypes.init()
STATIC_TYPES = {
    ".mjs": "text/javascript",
    ".js": "text/javascript",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".fbx": "application/octet-stream",
    ".mfproj": "application/zip",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".css": "text/css",
    ".html": "text/html",
}
for _ext, _type in STATIC_TYPES.items():
    mimetypes.add_type(_type, _ext, strict=True)

# Set by __main__ so /api/agent/status and the runtime file know the live port.
RUNTIME: dict = {"port": None, "host": None, "project": None, "cliProject": None}


@app.middleware("http")
async def static_file_headers(request: Request, call_next):
    """Correct Content-Type by extension and make browsers revalidate static files.

    Without Cache-Control, Chromium may reuse a cached response (with an old, wrong MIME type)
    for hours without asking the server. Conditional headers are dropped for these files so a
    stale cached copy is replaced by a full 200 response with the right headers.
    """
    ext = os.path.splitext(request.url.path)[1].lower()
    fixed = ext in STATIC_TYPES or request.url.path in ("/",)
    if fixed and request.scope.get("method") in ("GET", "HEAD"):
        request.scope["headers"] = [(k, v) for (k, v) in request.scope["headers"] if k not in (b"if-none-match", b"if-modified-since")]
    response = await call_next(request)
    if fixed:
        if ext in STATIC_TYPES and response.status_code == 200:
            ctype = STATIC_TYPES[ext]
            if ctype.startswith("text/") or ctype in ("application/json", "application/javascript"):
                ctype += "; charset=utf-8"
            response.headers["Content-Type"] = ctype
        response.headers["Cache-Control"] = "no-cache"
    return response




@app.get("/api/plugins")
def enabled_plugins():
    return [p for p in plugin_manager.scan() if p["enabled"]]


@app.get("/api/plugins/all")
def all_plugins():
    return plugin_manager.scan()


@app.post("/api/plugins/{pid}/enabled")
def set_plugin_enabled(pid: str, request: dict = Body(...)):
    plugin_manager.set_enabled(pid, bool(request.get("enabled")))
    return {"ok": True, "reloadRequired": True}


@app.get("/api/plugins/{pid}/jobs/{job_id}")
def plugin_job_status(pid: str, job_id: str):
    from .plugins import jobs as plugin_jobs
    job = plugin_jobs.get(pid, job_id)
    if not job:
        raise HTTPException(404, "No such plugin job")
    return job


# Zip install and backend import happen before the catch-all frontend mount.
for plugin in plugin_manager.scan(app):
    directory = PLUGINS / plugin["id"]
    if directory.is_dir():
        app.mount(f"/plugins/{plugin['id']}", StaticFiles(directory=str(directory)), name=f"plugin-{plugin['id']}")


@app.get("/api/autosave/settings")
def autosave_settings():
    return autosave_mod.status()


@app.post("/api/autosave/settings")
def autosave_settings_save(body: dict = Body(...)):
    if "dir" in body and body.get("dir"):
        info = autosave_mod.check_dir(body["dir"])
        if not info["ok"]:
            raise HTTPException(400, info["reason"] or "Folder is not writable")
        body = {**body, "dir": info["path"]}
    saved = autosave_mod.save_settings(body)
    return {"ok": True, "settings": saved, "status": autosave_mod.status()}


@app.post("/api/autosave/check")
def autosave_check(body: dict = Body(...)):
    return autosave_mod.check_dir(body.get("path") or body.get("dir") or "")


@app.post("/api/autosave/choose")
def autosave_choose():
    return autosave_mod.try_native_folder()


@app.post("/api/autosave")
async def autosave_write(request: Request):
    # Headers are ignored on purpose. A plugin secret must not land in the file or the manifest.
    data = await request.body()
    if len(data) > 80 * 1024 * 1024:
        raise HTTPException(413, "Autosave is too large")
    reason = request.query_params.get("reason") or "interval"
    folder = autosave_mod.active_dir()
    meta = autosave_mod.rotate_write(folder, data, reason)
    meta["dir"] = str(folder)
    return {"ok": True, **meta}


@app.get("/api/autosave/file/{name}")
def autosave_file(name: str):
    try:
        path = autosave_mod.read_copy(name)
    except FileNotFoundError:
        raise HTTPException(404, "No such autosave")
    return FileResponse(path, filename=name, media_type="application/zip")


@app.post("/api/projects/save")
async def project_save(request: Request):
    """Write a .mfproj the user named. The folder must already be writable."""
    raw = request.query_params.get("path") or ""
    if not raw.lower().endswith(".mfproj"):
        raise HTTPException(400, "Project path must end with .mfproj")
    dest = Path(raw).expanduser()
    info = autosave_mod.check_dir(str(dest.parent))
    if not info["ok"]:
        raise HTTPException(400, info["reason"] or "Folder is not writable")
    data = await request.body()
    if len(data) > 80 * 1024 * 1024:
        raise HTTPException(413, "Project is too large")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".mfproj.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, dest)
    autosave_mod.save_settings({"projectPath": str(dest), "lastManualSave": __import__("time").time()})
    return {"ok": True, "path": str(dest)}


@app.get("/api/config")
def config():
    runners = []
    for r in RUNNERS.values():
        try: runners.append(r.status())
        except Exception: runners.append({"id": "local" if r is RUNNERS.get("local") else "cloud", "device": "Unavailable (dependencies not installed)", "adapter": "unavailable"})
    return {"engines": [asdict(e) for e in list_engines()], "runners": runners}


@app.post("/api/jobs")
async def create_job(image: UploadFile = File(...), engine: str = Form("triposr"), runner: str = Form("local"),
                     remove_bg: bool = Form(True), params: str = Form("{}")):
    data = await image.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(413, "Image too large (20 MB max)")
    try:
        j = jobs.submit(data, engine, runner, remove_bg, json.loads(params or "{}"))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return asdict(j)


@app.get("/api/jobs")
def list_jobs():
    return sorted((asdict(j) for j in jobs.jobs.values()), key=lambda j: -j["created"])


def _job(jid):
    j = jobs.jobs.get(jid)
    if not j:
        raise HTTPException(404, "No such job")
    return j


@app.get("/api/jobs/{jid}")
def get_job(jid: str):
    return asdict(_job(jid))


@app.get("/api/jobs/{jid}/{name}")
def job_file(jid: str, name: str):
    if name not in ("mesh.glb", "mesh.obj", "raw.glb", "input", "processed.png"):
        raise HTTPException(404)
    path = Path(_job(jid).dir) / name
    if not path.is_file():
        raise HTTPException(404, "Not ready")
    return FileResponse(path, filename=f"meshforge_{jid}_{name}" if name.endswith((".glb", ".obj")) else None)


@app.delete("/api/jobs/{jid}")
def delete_job(jid: str):
    import shutil
    j = _job(jid)
    if j.status in ("queued", "running"):
        raise HTTPException(409, "Job is still running")
    shutil.rmtree(j.dir, ignore_errors=True); jobs.jobs.pop(jid)
    return {"ok": True}


app.include_router(agent_router)
app.include_router(controls_router)
app.include_router(crowd_router)
app.include_router(pcg_router)
app.include_router(smart_ui_router)
from .systems_menu import router as systems_menu_router  # v29 Content Browser Systems
app.include_router(systems_menu_router)
from .particles import router as particles_router  # v31 Particle System (Emitter + Hair)
app.include_router(particles_router)
from .physics import router as physics_router  # v32 Jolt Physics System
app.include_router(physics_router)
app.include_router(web_export_router)


# ---------- Google GNM v4 character demo (GNM Body 88-joint + GNM Head 4-joint), pure NumPy, Apache-2.0 weights ----------
# Original MIT integration code. GNM weights: Google LLC, Apache-2.0 (https://huggingface.co/google/gnm-v4).
@app.get("/api/gnm/status")
def gnm_status():
    from . import gnm_engine
    try:
        return gnm_engine.status()
    except Exception as e:
        raise HTTPException(500, f"GNM status failed: {e}")


@app.post("/api/gnm/generate")
def gnm_generate(body: dict = Body(default={})):
    import uuid, time as _time
    from dataclasses import asdict as _asdict
    from . import gnm_engine
    from .jobs import Job
    body = body or {}
    try:
        data, stats, rig = gnm_engine.generate(
            variant=body.get("variant", "body"),
            identity_preset=body.get("identityPreset", "neutral"),
            expression_preset=body.get("expressionPreset", "neutral"),
            seed=int(body.get("seed", 0) or 0),
            height=float(body.get("height", 0.0) or 0.0),
            build=float(body.get("build", 0.0) or 0.0),
            face_variation=float(body.get("faceVariation", 0.0) or 0.0),
            expression_strength=float(body.get("expressionStrength", 1.0) if body.get("expressionStrength") is not None else 1.0),
            include_rig=bool(body.get("includeRig", True)),
            include_morphs=bool(body.get("includeMorphs", True)),
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, f"GNM generation failed: {e}")
    variant = "head" if str(body.get("variant", "body")).lower() in ("head", "gnm_head", "gnm-head") else "body"
    jid = uuid.uuid4().hex[:12]
    j = Job(jid, f"gnm_{variant}", "local-cpu", False, {k: body.get(k) for k in ("variant", "identityPreset", "expressionPreset", "seed")})
    d = Path(j.dir); d.mkdir(parents=True, exist_ok=True)
    tmp = d / "mesh.glb.tmp"; tmp.write_bytes(data); os.replace(tmp, d / "mesh.glb")
    try:  # small thumbnail so the History list has an image for GNM jobs
        from PIL import Image as _Image, ImageDraw as _Draw
        im = _Image.new("RGB", (96, 96), (58, 52, 50)); dr = _Draw.Draw(im)
        dr.ellipse((30, 12, 66, 52), fill=(196, 150, 126))
        dr.rounded_rectangle((22, 54, 74, 96), 14, fill=(196, 150, 126))
        dr.text((6, 80), "GNM " + variant, fill=(240, 240, 240))
        im.save(d / "input", format="PNG")
    except Exception:
        (d / "input").write_bytes(b"")
    j.status, j.progress, j.message = "done", 1.0, "Done"
    j.seconds = round(stats["genMs"] / 1000, 2)
    j.stats = {k: v for k, v in stats.items()}
    jobs.jobs[jid] = j; jobs._save(j)
    filename = f"gnm_{variant}_{jid}.glb"
    return {"ok": True, "job_id": jid, "variant": variant, "glb_url": f"/api/jobs/{jid}/mesh.glb",
            "filename": filename, "stats": stats, "jointNames": rig["jointNames"], "license": gnm_engine.LICENSE,
            "attribution": gnm_engine.ATTRIBUTION}

# v6: scene files (scene.json + meshes/) live in data/scenes/<name>/ (or MESHFORGE_SCENES_DIR) and are served at /scenes/
SCENES = Path(os.environ.get("MESHFORGE_SCENES_DIR") or (Path(__file__).resolve().parent.parent / "data" / "scenes"))
SCENES.mkdir(parents=True, exist_ok=True)


@app.get("/api/scenes")
def list_scenes():
    out = []
    for p in sorted(SCENES.glob("*/scene.json")) + sorted(SCENES.glob("*.json")):
        rel = p.relative_to(SCENES).as_posix()
        out.append({"name": p.parent.name if p.name == "scene.json" else p.stem, "url": f"/scenes/{rel}", "open": f"/?scene=/scenes/{rel}"})
    return out


def _project_files() -> list[dict]:
    """Every .mfproj the server can open: the --project file first, then data/scenes/**/*.mfproj."""
    out: list[dict] = []
    cli = RUNTIME.get("cliProject")
    if cli and Path(cli).is_file():
        p = Path(cli)
        out.append({"id": "cli/" + p.name, "name": p.name, "source": "cli", "path": str(p),
                    "url": "/api/projects/cli/" + p.name, "open": "/?project=" + p.name + "&agents=1"})
    if SCENES.is_dir():
        for p in sorted(SCENES.rglob("*.mfproj")):
            rel = p.relative_to(SCENES).as_posix()
            out.append({"id": rel, "name": p.name, "source": "scenes", "path": str(p),
                        "url": "/api/projects/" + rel, "sceneUrl": "/scenes/" + rel,
                        "open": "/?project=" + p.name + "&agents=1"})
    return out


def find_project(name: str) -> Path | None:
    """Resolve a project by file name, id, or scenes-relative path. Never leaves the known folders."""
    want = (name or "").strip().replace("\\", "/").lstrip("/")
    if not want or ".." in want.split("/"):
        return None
    if not want.lower().endswith(".mfproj"):
        want += ".mfproj"
    items = _project_files()
    for it in items:
        if want in (it["id"], it["name"]) or it["id"].endswith("/" + want):
            return Path(it["path"])
    if want.startswith("scenes/"):
        return find_project(want[len("scenes/"):])
    return None


@app.get("/api/projects")
def list_projects():
    return _project_files()


@app.get("/api/projects/{name:path}")
def get_project(name: str):
    path = find_project(name)
    if not path or not path.is_file():
        raise HTTPException(404, "No project named " + name)
    return FileResponse(path, filename=path.name, media_type="application/zip",
                        headers={"Cache-Control": "no-cache"})


# ---------- Real-World Geo Blockout proxy (Landscape Mode) ----------
# Browser fetches of OpenStreetMap Overpass / elevation services can fail CORS, so the local server
# forwards them. Only fixed upstream hosts are contacted. A user Google key, when supplied, travels in
# the POST body (never this server's URL), is used for that one request and is never logged or stored.
# Original MIT code.
import urllib.request as _geo_urlreq
import urllib.parse as _geo_urlparse
import urllib.error as _geo_urlerr

_GEO_UA = 'Ethri-GeoBlockout/1.0 (local editor; MIT)'
_OVERPASS_HOSTS = ('https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://lz4.overpass-api.de/api/interpreter')
_GEO_CACHE = Path(__file__).resolve().parent.parent / 'data' / 'geo-cache'


def _geo_cache_path(query: str) -> Path:
    import hashlib
    return _GEO_CACHE / (hashlib.sha1(query.encode('utf-8')).hexdigest() + '.json')


def _geo_post(url: str, data: bytes, ctype: str, timeout: float = 40.0) -> bytes:
    req = _geo_urlreq.Request(url, data=data, headers={'User-Agent': _GEO_UA, 'Content-Type': ctype})
    with _geo_urlreq.urlopen(req, timeout=timeout) as resp:
        return resp.read(40 * 1024 * 1024)


def _geo_get(url: str, timeout: float = 40.0) -> bytes:
    req = _geo_urlreq.Request(url, headers={'User-Agent': _GEO_UA})
    with _geo_urlreq.urlopen(req, timeout=timeout) as resp:
        return resp.read(8 * 1024 * 1024)


@app.post('/api/geo/overpass')
def geo_overpass(payload: dict = Body(...)):
    query = str(payload.get('query') or '')
    if not query or len(query) > 8000 or '[out:json]' not in query:
        raise HTTPException(400, 'Invalid Overpass query')
    cache = _geo_cache_path(query)
    if cache.is_file() and not payload.get('refresh'):
        try:
            data = json.loads(cache.read_text())
            if isinstance(data, dict) and data.get('elements'):
                data['ethriCache'] = 'hit'
                return data
        except Exception:
            pass
    last = 'no response'
    for host in _OVERPASS_HOSTS:
        try:
            raw = _geo_post(host, _geo_urlparse.urlencode({'data': query}).encode(), 'application/x-www-form-urlencoded', timeout=30.0)
            data = json.loads(raw)
            if isinstance(data, dict) and data.get('elements'):
                try:
                    _GEO_CACHE.mkdir(parents=True, exist_ok=True)
                    tmp = cache.with_suffix('.tmp')
                    tmp.write_bytes(raw)
                    tmp.replace(cache)
                except Exception:
                    pass
                data['ethriCache'] = 'miss'
                data['ethriMirror'] = host.split('/')[2]
            return data
        except Exception as err:  # try the next mirror
            last = type(err).__name__
    raise HTTPException(502, 'Overpass unavailable (' + last + ')')


def _geo_points(payload: dict) -> list:
    out = []
    for p in (payload.get('points') or [])[:600]:
        try:
            lat, lon = float(p[0]), float(p[1])
        except Exception:
            continue
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            out.append((lat, lon))
    return out


@app.post('/api/geo/elevation')
def geo_elevation(payload: dict = Body(...)):
    pts = _geo_points(payload)
    if not pts:
        raise HTTPException(400, 'No valid points')
    provider = str(payload.get('provider') or 'open')
    key = payload.get('key') if provider == 'google' else None
    errors = []
    if provider == 'google' and key:
        try:
            locs = '|'.join('%.6f,%.6f' % (a, b) for a, b in pts)
            url = 'https://maps.googleapis.com/maps/api/elevation/json?' + _geo_urlparse.urlencode({'locations': locs, 'key': str(key)})
            data = json.loads(_geo_get(url))
            if data.get('status') == 'OK':
                return {'provider': 'google', 'elevations': [float(r['elevation']) for r in data.get('results', [])]}
            errors.append('google: ' + str(data.get('status')))
        except Exception as err:
            errors.append('google: ' + type(err).__name__)
    try:
        body = json.dumps({'locations': [{'latitude': a, 'longitude': b} for a, b in pts]}).encode()
        data = json.loads(_geo_post('https://api.open-elevation.com/api/v1/lookup', body, 'application/json'))
        vals = [float(r['elevation']) for r in data.get('results', [])]
        if len(vals) == len(pts):
            return {'provider': 'open-elevation', 'elevations': vals, 'notes': errors}
        errors.append('open-elevation: incomplete')
    except Exception as err:
        errors.append('open-elevation: ' + type(err).__name__)
    return {'provider': None, 'elevations': None, 'error': '; '.join(errors) or 'unavailable'}


@app.post('/api/geo/google-check')
def geo_google_check(payload: dict = Body(...)):
    """Validate a Google geo key: Map Tiles API session (satellite), then Elevation API."""
    key = str(payload.get('key') or '')
    if not key:
        return {'ok': False, 'status': 'empty'}
    out = {'ok': False, 'tiles': None, 'elevation': None}
    try:
        body = json.dumps({'mapType': 'satellite', 'language': 'en-GB', 'region': 'GB'}).encode()
        data = json.loads(_geo_post('https://tile.googleapis.com/v1/createSession?' + _geo_urlparse.urlencode({'key': key}), body, 'application/json', 20))
        out['tiles'] = 'ok' if data.get('session') else 'no session'
        if data.get('session'):
            out['ok'] = True
    except _geo_urlerr.HTTPError as err:
        out['tiles'] = 'HTTP %d' % err.code
    except Exception as err:
        out['tiles'] = type(err).__name__
    try:
        url = 'https://maps.googleapis.com/maps/api/elevation/json?' + _geo_urlparse.urlencode({'locations': '51.5033,-0.1195', 'key': key})
        data = json.loads(_geo_get(url, 20))
        out['elevation'] = str(data.get('status'))
        if data.get('status') == 'OK':
            out['ok'] = True
    except _geo_urlerr.HTTPError as err:
        out['elevation'] = 'HTTP %d' % err.code
    except Exception as err:
        out['elevation'] = type(err).__name__
    return out

# ---------- Ethri multiplayer (Town Square rooms, 3 x 20 players by default) ----------
# Co-launched with the local editor: WebSocket /mp, GET /healthz, GET /api/mp/rooms.
# Set ETHRI_MP_ENABLED=0 to turn it off. Original MIT code.
if os.environ.get("ETHRI_MP_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
    _proto_root = str(Path(__file__).resolve().parent.parent)
    if _proto_root not in sys.path:
        sys.path.insert(0, _proto_root)
    try:
        from backend.multiplayer import install_multiplayer
        install_multiplayer(app)
    except Exception as _mp_err:  # never stop the editor from starting
        print(f"Multiplayer not started: {_mp_err.__class__.__name__}: {_mp_err}", flush=True)

# ---------- Ethri Hub (hive-mind management screen for multiple AI agents) ----------
# REST /api/hub/*, WebSocket /hub. Deterministic and local: no AI provider calls. Original MIT code.
if os.environ.get("ETHRI_HUB_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
    _hub_root = str(Path(__file__).resolve().parent.parent)
    if _hub_root not in sys.path:
        sys.path.insert(0, _hub_root)
    try:
        from backend.hub import install_hub
        install_hub(app)
    except Exception as _hub_err:  # never stop the editor from starting
        print(f"Hub not started: {_hub_err.__class__.__name__}: {_hub_err}", flush=True)

app.mount("/scenes", StaticFiles(directory=str(SCENES)), name="scenes")
app.mount("/", StaticFiles(directory=str(FRONTEND), html=True), name="frontend")

def _port_free(host: str, port: int) -> tuple[bool, str]:
    import socket
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        # No SO_REUSEADDR: on Windows it would let the probe succeed on a port another program holds.
        sock.bind((host, port))
        return True, ""
    except OSError as exc:
        return False, f"{exc.__class__.__name__}: {exc}"
    finally:
        sock.close()


def choose_port(host: str, start: int, span: int = 20, fallback: bool = True) -> int:
    """Return start if it can be bound, else the next free port up to start + span.

    Windows with Hyper-V / WSL / Docker can reserve port 8000 (WinError 13), and a second
    MeshForge window holds it too (WinError 10048 / EADDRINUSE). Both raise OSError.
    """
    last = ""
    for port in range(start, start + (span if fallback else 0) + 1):
        ok, why = _port_free(host, port)
        if ok:
            if port != start:
                print(f"Port {start} is not available ({last}). Using port {port} instead.", flush=True)
            return port
        last = why
    raise SystemExit(f"No free port between {start} and {start + span}. Last error: {last}")


def parse_args(argv=None):
    import argparse
    ap = argparse.ArgumentParser(prog="python -m meshforge.server", description="Run the MeshForge / Ethri server.")
    ap.add_argument("--port", type=int, default=None, help="first port to try (default: MESHFORGE_PORT or 8000)")
    ap.add_argument("--host", default=None, help="bind address (default: MESHFORGE_HOST or 127.0.0.1)")
    ap.add_argument("--project", default=None, help="a .mfproj file to list and open (any folder, e.g. Google Drive)")
    ap.add_argument("--no-fallback", action="store_true", help="fail instead of trying the next port")
    ap.add_argument("--open", action="store_true", help="open the browser on the live URL")
    ap.add_argument("--play", action="store_true", help="with --open / auto browser: add autoplay=1")
    return ap.parse_args(argv)


def boot_query(project: str | None, play: bool) -> str:
    from urllib.parse import quote
    parts = []
    if project:
        parts.append("project=" + quote(Path(project).name))
    if play:
        parts.append("autoplay=1")
    parts.append("agents=1")
    return "/?" + "&".join(parts)


if __name__ == "__main__":
    import uvicorn
    args = parse_args()
    host = args.host or os.environ.get("MESHFORGE_HOST", "127.0.0.1")
    wanted = args.port or int(os.environ.get("MESHFORGE_PORT", "8000"))
    if args.project:
        proj = Path(args.project).expanduser().resolve()
        if not proj.is_file() or proj.suffix.lower() != ".mfproj":
            raise SystemExit(f"--project must point to an existing .mfproj file: {args.project}")
        RUNTIME["cliProject"] = str(proj)
    port = choose_port(host, wanted, fallback=not args.no_fallback)
    RUNTIME.update(port=port, host=host)
    url = f"http://127.0.0.1:{port}"
    boot = url + boot_query(RUNTIME["cliProject"], args.play)
    runtime_file = Path(__file__).resolve().parent.parent / ".meshforge-runtime.json"
    try:
        runtime_file.write_text(json.dumps({"url": url, "port": port, "pid": os.getpid(),
                                            "project": RUNTIME["cliProject"], "open": boot}, indent=2))
    except OSError:
        runtime_file = None
    print("", flush=True)
    print(f"MeshForge / Ethri is running at {url}", flush=True)
    print(f"Open with Agent Link ready:        {boot}", flush=True)
    if RUNTIME["cliProject"]:
        print(f"Project from --project:            {RUNTIME['cliProject']}", flush=True)
    print("", flush=True)
    if args.open or os.environ.get("MESHFORGE_OPEN_BROWSER") == "1":  # set by run_windows.bat
        import threading, webbrowser
        target = boot if (RUNTIME["cliProject"] or args.play or os.environ.get("MESHFORGE_OPEN_AGENTS") == "1") else url
        threading.Timer(2.0, lambda: webbrowser.open(target)).start()
    try:
        uvicorn.run(app, host=host, port=port, log_config={"version": 1, "disable_existing_loggers": False, "filters": {"plugin_secrets": {"()": "meshforge.plugins.manager.SecretHeaderFilter"}}, "formatters": {"default": {"()": "uvicorn.logging.DefaultFormatter", "fmt": "%(levelprefix)s %(message)s"}, "access": {"()": "uvicorn.logging.AccessFormatter", "fmt": "%(levelprefix)s %(client_addr)s - \"%(request_line)s\" %(status_code)s"}}, "handlers": {"default": {"class": "logging.StreamHandler", "formatter": "default", "filters": ["plugin_secrets"]}, "access": {"class": "logging.StreamHandler", "formatter": "access", "filters": ["plugin_secrets"]}}, "loggers": {"uvicorn": {"handlers": ["default"], "level": "INFO"}, "uvicorn.error": {"level": "INFO"}, "uvicorn.access": {"handlers": ["access"], "level": "INFO", "propagate": False}}})
    finally:
        if runtime_file is not None:
            try:
                runtime_file.unlink()
            except OSError:
                pass
