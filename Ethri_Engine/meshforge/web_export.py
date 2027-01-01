"""Ethri Three.js Web Game Exporter (v30) — Python-first static web game packager.

Exports any Ethri project (.mfproj or live editor bundle) into a self-contained static
Three.js web game .zip ready for itch.io, Netlify, GitHub Pages, or local playback via
play.sh / play.bat.

Security / IP: Strictly excludes the Agent Hub, editor UI, and plugin sources. Original MIT code.
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import time
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import FileResponse, Response

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
DEFAULT_EXPORTS_DIR = Path(os.environ.get("ETHRI_EXPORTS_DIR", str(ROOT / "exports")))

# Strict denylist: editor/agent files must NEVER enter an exported game.
EXCLUDED_PATTERNS = (
    "code" + "_mode",
    "code" + "_graph_3d",
    "code" + "_runner",
    "hub.js",
    "editor.js",
    "sculpt.js",
    "uvedit.js",
    "asset_editor.js",
    "multiplayer.js",
    "agent/",
    "plugins/",
)

LOGO_MIME_TO_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/svg+xml": "svg",
    "image/webp": "webp",
    "image/x-icon": "ico",
}

router = APIRouter(prefix="/api/export", tags=["web-export"])


def _slugify(name: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9_-]+", "-", (name or "ethri-game").strip()).strip("-").lower()
    return s or "ethri-game"


def _is_excluded(filename: str) -> bool:
    low = filename.replace("\\", "/").lower()
    return any(pat in low for pat in EXCLUDED_PATTERNS)


def _minify_js(src: str) -> str:
    """Safe JS minifier: strips // and /* */ comments outside strings/templates and blank lines."""
    out: list[str] = []
    i = 0
    n = len(src)
    in_str: str | None = None
    while i < n:
        ch = src[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        if ch in ('"', "'", "`"):
            in_str = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            while i < n and src[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                i += 1
            i += 2
            continue
        out.append(ch)
        i += 1
    lines = [ln.strip() for ln in "".join(out).splitlines() if ln.strip()]
    return "\n".join(lines) + "\n"


def _bake_pcg_if_needed(pcg_raw: dict | None, baked_pcg: dict | None) -> dict | None:
    if baked_pcg and isinstance(baked_pcg.get("layers"), list) and baked_pcg["layers"]:
        return baked_pcg
    if not pcg_raw or not isinstance(pcg_raw.get("layers"), list) or not pcg_raw["layers"]:
        return None
    layers_out = []
    try:
        from .pcg import generate_layer
    except Exception:
        generate_layer = None
    for layer in pcg_raw["layers"]:
        if isinstance(layer, dict) and isinstance(layer.get("points"), list) and layer["points"]:
            layers_out.append(layer)
        elif isinstance(layer, dict) and generate_layer is not None:
            try:
                res = generate_layer(layer)
                if res and res.get("layer"):
                    layers_out.append(res["layer"])
            except Exception:
                layers_out.append(layer)
        elif isinstance(layer, dict):
            layers_out.append(layer)
    return {"version": 1, "layers": layers_out} if layers_out else None


def _bake_crowds_if_needed(crowd_raw: dict | None, baked_crowds: dict | None) -> dict | None:
    if baked_crowds and isinstance(baked_crowds.get("crowds"), list) and baked_crowds["crowds"]:
        return baked_crowds
    if not crowd_raw or not isinstance(crowd_raw.get("crowds"), list) or not crowd_raw["crowds"]:
        return None
    crowds_out = []
    try:
        from .crowd import generate_crowd
    except Exception:
        generate_crowd = None
    for cr in crowd_raw["crowds"]:
        if isinstance(cr, dict) and isinstance(cr.get("agents"), list) and cr["agents"]:
            crowds_out.append(cr)
        elif isinstance(cr, dict) and generate_crowd is not None:
            try:
                res = generate_crowd(cr)
                if res and res.get("crowd"):
                    c = dict(res["crowd"])
                    c["agents"] = res.get("agents", [])
                    crowds_out.append(c)
            except Exception:
                crowds_out.append(cr)
        elif isinstance(cr, dict):
            crowds_out.append(cr)
    return {"version": 1, "crowds": crowds_out} if crowds_out else None


def _build_index_html(game_name: str, logo_rel: str, logo_mime: str, single_player_note: bool, include_jolt: bool = False) -> str:
    jolt_entry = ",\"jolt-physics\":\"./vendor/jolt/jolt-physics.wasm.js\"" if include_jolt else ""
    safe_name = (
        game_name.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )
    sp_badge = (
        '<div class="sp-note">Single-player static web build (multiplayer disabled in static export)</div>'
        if single_player_note
        else ""
    )
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>{safe_name}</title>
<link rel="icon" type="{logo_mime}" href="{logo_rel}">
<script type="importmap">{{"imports":{{"three":"./runtime/three.module.js"{jolt_entry}}}}}</script>
<style>
*{{box-sizing:border-box;margin:0;padding:0}}
html,body{{width:100%;height:100%;overflow:hidden;background:#0e1117;color:#f3f4f6;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;user-select:none;-webkit-user-select:none}}
#ethri-canvas{{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none}}
.overlay{{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:radial-gradient(circle at 50% 35%,rgba(19,25,38,.86),rgba(10,13,20,.94));backdrop-filter:blur(8px);z-index:20;transition:opacity .28s ease}}
.overlay.hidden{{opacity:0;pointer-events:none}}
.game-logo{{width:96px;height:96px;object-fit:contain;border-radius:18px;box-shadow:0 12px 32px rgba(0,0,0,.45);background:rgba(255,255,255,.06);padding:8px}}
.game-title{{font-size:clamp(1.6rem,3.6vw,2.6rem);font-weight:800;letter-spacing:-.02em;text-align:center;text-shadow:0 2px 16px rgba(0,0,0,.5)}}
.bar-wrap{{width:min(320px,78vw);height:8px;background:rgba(255,255,255,.14);border-radius:99px;overflow:hidden}}
#load-bar{{height:100%;width:0%;background:linear-gradient(90deg,#38bdf8,#6366f1);transition:width .18s ease}}
#load-status{{font-size:.9rem;color:#cbd5e1}}
.btn-primary{{padding:13px 40px;font-size:1.05rem;font-weight:700;color:#fff;background:linear-gradient(135deg,#3b82f6,#6366f1);border:0;border-radius:12px;cursor:pointer;box-shadow:0 8px 24px rgba(59,130,246,.38);transition:transform .12s ease,filter .12s ease}}
.btn-primary:hover{{transform:translateY(-1px);filter:brightness(1.08)}}
.btn-sec{{padding:9px 18px;font-size:.9rem;font-weight:600;color:#e2e8f0;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.16);border-radius:9px;cursor:pointer}}
.btn-sec:hover{{background:rgba(255,255,255,.18)}}
.hints{{font-size:.82rem;color:#94a3b8;text-align:center;max-width:440px;line-height:1.5}}
.sp-note{{font-size:.75rem;color:#fbbf24;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.3);padding:4px 10px;border-radius:99px}}
.hud-badge{{position:fixed;top:12px;left:12px;z-index:10;display:flex;align-items:center;gap:8px;padding:6px 12px 6px 8px;border-radius:99px;background:rgba(15,23,42,.62);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(6px);pointer-events:none}}
.hud-badge img{{width:24px;height:24px;object-fit:contain;border-radius:6px}}
.hud-badge span{{font-size:.82rem;font-weight:700;color:#f8fafc}}
#ethri-hud{{position:fixed;inset:0;z-index:12;pointer-events:none;display:none}}
#ethri-hud button,#ethri-hud [data-ethri-action]{{pointer-events:auto}}
#ethri-touch{{position:fixed;inset:0;z-index:14;pointer-events:none;display:none}}
#touch-stick{{position:absolute;left:24px;bottom:24px;width:112px;height:112px;border-radius:50%;background:rgba(255,255,255,.12);border:2px solid rgba(255,255,255,.28);pointer-events:auto;touch-action:none;display:flex;align-items:center;justify-content:center}}
#touch-knob{{width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.65)}}
.touch-btns{{position:absolute;right:20px;bottom:24px;display:grid;grid-template-columns:repeat(2,56px);gap:10px;pointer-events:auto}}
.touch-btns button{{width:56px;height:56px;border-radius:50%;border:1px solid rgba(255,255,255,.3);background:rgba(15,23,42,.68);color:#fff;font-size:.75rem;font-weight:700;touch-action:none}}
.pause-card{{background:rgba(15,23,42,.92);border:1px solid rgba(255,255,255,.14);border-radius:16px;padding:24px 28px;display:flex;flex-direction:column;gap:12px;min-width:260px;align-items:stretch}}
.pause-card label{{font-size:.82rem;color:#cbd5e1;display:flex;justify-content:space-between;align-items:center;gap:10px}}
.pause-card select{{background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:5px 8px}}
</style>
</head>
<body>
<canvas id="ethri-canvas"></canvas>
<div class="hud-badge"><img class="game-logo" src="{logo_rel}" alt="{safe_name}"><span class="game-title">{safe_name}</span></div>
<div id="ethri-hud"></div>
<div id="ethri-touch">
  <div id="touch-stick"><div id="touch-knob"></div></div>
  <div class="touch-btns">
    <button data-touch-act="jump">Jump</button><button data-touch-act="sprint">Sprint</button>
    <button data-touch-act="interact">Use</button><button data-touch-act="toggle_view">View</button>
  </div>
</div>
<div id="loading-screen" class="overlay" style="z-index:30">
  <img class="game-logo" src="{logo_rel}" alt="{safe_name}">
  <h1 class="game-title">{safe_name}</h1>
  <div class="bar-wrap"><div id="load-bar"></div></div>
  <div id="load-status">Starting engine…</div>
</div>
<div id="title-screen" class="overlay">
  <img class="game-logo" src="{logo_rel}" alt="{safe_name}">
  <h1 class="game-title">{safe_name}</h1>
  {sp_badge}
  <button id="btn-play" class="btn-primary">Play</button>
  <div class="hints">WASD / Arrows to move · Drag mouse to look · Shift Sprint · Space Jump · V Camera · Esc Pause<br>Phone touch controls &amp; Gamepad supported automatically.</div>
</div>
<div id="pause-screen" class="overlay hidden">
  <div class="pause-card">
    <h2 style="text-align:center;margin-bottom:4px">Paused</h2>
    <button id="btn-resume" class="btn-primary">Resume</button>
    <button id="btn-restart" class="btn-sec">Restart</button>
    <button id="btn-view" class="btn-sec">Toggle 3rd / 1st Person</button>
    <label>Controls <select id="sel-profile"><option value="auto">Auto-detect</option><option value="pc">PC (Keyboard + Mouse)</option><option value="phone">Phone (Touch)</option><option value="gamepad">Gamepad</option></select></label>
  </div>
</div>
<script type="module" src="./runtime/ethri-player.min.js"></script>
</body>
</html>
"""


PLAY_SH = """#!/usr/bin/env bash
set -e
PORT="${1:-8080}"
echo "Serving Ethri Web Game at http://127.0.0.1:${PORT}/ (Ctrl+C to stop)"
if command -v python3 >/dev/null 2>&1; then
  (sleep 1 && (xdg-open "http://127.0.0.1:${PORT}/" 2>/dev/null || open "http://127.0.0.1:${PORT}/" 2>/dev/null || true)) &
  exec python3 -m http.server "$PORT" --bind 127.0.0.1
elif command -v python >/dev/null 2>&1; then
  exec python -m http.server "$PORT" --bind 127.0.0.1
else
  echo "Python is not installed. Upload this folder or .zip to any static host (e.g. itch.io, Netlify, GitHub Pages)."
  exit 1
fi
"""

PLAY_BAT = """@echo off
set PORT=8080
echo Serving Ethri Web Game at http://127.0.0.1:%PORT%/
start "" http://127.0.0.1:%PORT%/
py -m http.server %PORT% --bind 127.0.0.1
"""


def _build_readme(game_name: str, systems: list[str]) -> str:
    return f"""{game_name} — Ethri Three.js Web Game Export
================================================

How to play online (recommended):
- Upload this .zip directly to itch.io (select "HTML" project and tick "This file will be played in the browser").
- Or unzip and upload the folder to Netlify, Vercel, Cloudflare Pages, GitHub Pages, or your own web server.

How to play locally on your computer:
- Browsers block ES module & 3D .glb loading over file:// URLs for security.
- Run ./play.sh (macOS / Linux) or double-click play.bat (Windows) to launch a tiny local server at http://127.0.0.1:8080/.

Included systems: {", ".join(systems) if systems else "Scene + Play Mode"}
Note: Static web exports run in single-player mode (multiplayer is not included in static builds).
"""


def export_web_game(
    *,
    game_name: str | None = None,
    mfproj_path: str | Path | None = None,
    mfproj_bytes: bytes | None = None,
    raw_files: dict[str, bytes] | None = None,
    logo_bytes: bytes | None = None,
    logo_mime: str | None = None,
    logo_filename: str | None = None,
    baked_pcg: dict | None = None,
    baked_crowds: dict | None = None,
    save_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Package an Ethri project into a self-contained static Three.js web game .zip."""
    project_files: dict[str, bytes] = {}

    if mfproj_path:
        p = Path(mfproj_path)
        if not p.is_absolute():
            p = (ROOT / p).resolve()
        if not p.is_file():
            raise FileNotFoundError(f"Project file not found: {mfproj_path}")
        mfproj_bytes = p.read_bytes()

    if mfproj_bytes:
        with zipfile.ZipFile(io.BytesIO(mfproj_bytes), "r") as zf:
            for info in zf.infolist():
                if info.is_dir() or _is_excluded(info.filename):
                    continue
                project_files[info.filename] = zf.read(info.filename)

    if raw_files:
        for k, v in raw_files.items():
            if not _is_excluded(k):
                project_files[k] = v

    if "scene.json" not in project_files and "scene.glb" not in project_files:
        raise ValueError("Project bundle must contain scene.json or scene.glb")

    scene_json: dict[str, Any] = {}
    if "scene.json" in project_files:
        try:
            scene_json = json.loads(project_files["scene.json"].decode("utf-8"))
        except Exception:
            scene_json = {}

    resolved_name = (
        (game_name or "").strip()
        or str(scene_json.get("level", {}).get("name") or "").strip()
        or str(scene_json.get("name") or "").strip()
        or (Path(mfproj_path).stem if mfproj_path else "")
        or "Ethri Game"
    )
    slug = _slugify(resolved_name)

    if logo_bytes:
        mime = (logo_mime or "image/png").lower()
        ext = LOGO_MIME_TO_EXT.get(mime)
        if not ext and logo_filename and "." in logo_filename:
            ext = logo_filename.rsplit(".", 1)[-1].lower()
        ext = ext if ext in ("png", "jpg", "jpeg", "svg", "webp", "ico") else "png"
        if ext == "jpeg":
            ext = "jpg"
        logo_rel = f"./assets/logo.{ext}"
        logo_zip_path = f"assets/logo.{ext}"
    else:
        default_icon = FRONTEND / "icon.png"
        logo_bytes = default_icon.read_bytes() if default_icon.is_file() else b""
        mime = "image/png"
        logo_rel = "./assets/logo.png"
        logo_zip_path = "assets/logo.png"

    def _load_json(key: str) -> dict | None:
        raw = project_files.get(key)
        if not raw:
            return None
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    pcg_baked = _bake_pcg_if_needed(_load_json("pcg.json"), baked_pcg)
    crowd_baked = _bake_crowds_if_needed(_load_json("crowd.json"), baked_crowds)
    audio_json = _load_json("audio.json")
    controls_json = _load_json("controls.json")
    smart_ui_json = _load_json("smart_ui.json")
    landscape_json = _load_json("landscape.json")
    scripts_json = _load_json("scripts.json")
    physics_json = _load_json("physics.json")
    particles_baked = None
    particles_blob = b""
    if project_files.get("particles/project.json"):
        try:
            from .web_export_particles import bake_particles
            baked = bake_particles(
                project_files.get("particles/project.json"),
                project_files.get("scene.glb"),
                scene_json,
            )
            if baked:
                particles_baked, particles_blob = baked
        except Exception:
            particles_baked = None
    has_physics = bool(physics_json) and bool(physics_json.get("bodies") or physics_json.get("constraints"))

    play_cfg = (scene_json.get("game") or {}).get("playConfig") or {}
    objects = scene_json.get("objects") or []
    has_character = bool(play_cfg.get("characterId")) or any(
        (o.get("actor") or {}).get("type") == "character" for o in objects if isinstance(o, dict)
    )
    has_companion = bool(play_cfg.get("companionId")) or any(
        (o.get("actor") or {}).get("type") in ("ai_agent", "companion") for o in objects if isinstance(o, dict)
    )
    single_player_note = bool((scene_json.get("game") or {}).get("multiplayer"))

    content_assets: dict[str, str] = {}
    content_zip_entries: list[tuple[str, bytes]] = []
    for fname, data in project_files.items():
        norm = fname.replace("\\", "/")
        if norm.startswith("content/") and not _is_excluded(norm):
            zpath = f"assets/{norm}"
            content_zip_entries.append((zpath, data))
            stem = Path(norm).name
            content_assets[stem] = f"./{zpath}"
            content_assets[norm] = f"./{zpath}"

    included_systems = ["Three.js r170 Runtime", "Controls (PC / Phone Touch / Gamepad)", "Web Audio"]
    if has_character:
        included_systems.append("Character Actor + Animations")
    if has_companion:
        included_systems.append("Companion Actor")
    if crowd_baked:
        included_systems.append("Baked Crowds")
    if pcg_baked:
        included_systems.append("Baked PCG")
    if smart_ui_json:
        included_systems.append("Smart UI HUD")
    if scripts_json and (scripts_json.get("scripts") or any(o.get("script") for o in objects if isinstance(o, dict))):
        included_systems.append("Actor Scripts")
    if landscape_json or any("landscape" in str(o.get("id", "")).lower() for o in objects if isinstance(o, dict)):
        included_systems.append("Landscape")
    if has_physics:
        included_systems.append("Jolt Physics")
    if particles_baked:
        included_systems.append("Particle Systems (baked Emitter & Hair)")

    assets_manifest: dict[str, str] = {}
    char_glb = FRONTEND / "assets" / "character" / "ethri_ch46.glb"
    comp_glb = FRONTEND / "assets" / "companion" / "grok_companion.glb"
    if has_character and char_glb.is_file():
        assets_manifest["characterGlb"] = "./assets/character/ethri_ch46.glb"
    if has_companion and comp_glb.is_file():
        assets_manifest["companionGlb"] = "./assets/companion/grok_companion.glb"

    game_manifest = {
        "version": 1,
        "exporter": "Ethri Three.js Web Game Exporter",
        "exportedAt": int(time.time()),
        "name": resolved_name,
        "slug": slug,
        "logo": logo_rel,
        "playConfig": play_cfg,
        "assets": assets_manifest,
        "files": {
            "scene": "scene.json" in project_files,
            "sceneGlb": "scene.glb" in project_files,
            "scripts": scripts_json is not None,
            "audio": audio_json is not None,
            "controls": controls_json is not None,
            "crowd": crowd_baked is not None,
            "pcg": pcg_baked is not None,
            "smartUi": smart_ui_json is not None,
            "landscape": landscape_json is not None,
            "physics": has_physics,
            "particles": particles_baked is not None,
        },
        "contentAssets": content_assets,
        "systems": included_systems,
        "multiplayer": False,
        "note": "Single-player static web export. Editor UI excluded.",
    }

    runtime_src = (FRONTEND / "web_export_runtime.js").read_text(encoding="utf-8")
    runtime_min = _minify_js(runtime_src).encode("utf-8")
    three_js = (FRONTEND / "vendor" / "three.module.js").read_bytes()
    gltf_loader_js = (FRONTEND / "vendor" / "GLTFLoader.js").read_bytes()
    buf_geo_utils_js = (FRONTEND / "vendor" / "BufferGeometryUtils.js").read_bytes()

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr("index.html", _build_index_html(resolved_name, logo_rel, mime, single_player_note, include_jolt=has_physics))
        if has_physics:
            jolt_dir = FRONTEND / "vendor" / "jolt"
            for jname in ("jolt-physics.wasm.js", "jolt-physics.wasm.wasm", "LICENSE", "LICENSE-JoltPhysics", "VERSION"):
                jp = jolt_dir / jname
                if jp.is_file():
                    zf.writestr(f"vendor/jolt/{jname}", jp.read_bytes())
            zf.writestr("runtime/physics.js", (FRONTEND / "runtime" / "physics.js").read_bytes())
            zf.writestr("game/physics.json", json.dumps(physics_json, indent=2))
        if particles_baked is not None:
            zf.writestr("game/particles.json", json.dumps(particles_baked, separators=(",", ":")))
            if particles_blob:
                zf.writestr("game/particles.bin", particles_blob)
        zf.writestr("runtime/three.module.js", three_js)
        zf.writestr("runtime/GLTFLoader.js", gltf_loader_js)
        zf.writestr("runtime/BufferGeometryUtils.js", buf_geo_utils_js)
        zf.writestr("runtime/ethri-player.min.js", runtime_min)
        zf.writestr("game/manifest.json", json.dumps(game_manifest, indent=2))

        if "scene.json" in project_files:
            zf.writestr("game/scene.json", project_files["scene.json"])
        if "scene.glb" in project_files:
            zf.writestr("game/scene.glb", project_files["scene.glb"])
        if "materials.json" in project_files:
            zf.writestr("game/materials.json", project_files["materials.json"])
        if scripts_json is not None:
            zf.writestr("game/scripts.json", json.dumps(scripts_json, indent=2))
        if audio_json is not None:
            zf.writestr("game/audio.json", json.dumps(audio_json, indent=2))
        if controls_json is not None:
            zf.writestr("game/controls.json", json.dumps(controls_json, indent=2))
        if crowd_baked is not None:
            zf.writestr("game/crowd.json", json.dumps(crowd_baked))
        if pcg_baked is not None:
            zf.writestr("game/pcg.json", json.dumps(pcg_baked))
        if smart_ui_json is not None:
            zf.writestr("game/smart_ui.json", json.dumps(smart_ui_json, indent=2))
        if landscape_json is not None:
            zf.writestr("game/landscape.json", json.dumps(landscape_json))

        if logo_bytes:
            zf.writestr(logo_zip_path, logo_bytes)
        if "characterGlb" in assets_manifest:
            zf.writestr("assets/character/ethri_ch46.glb", char_glb.read_bytes())
        if "companionGlb" in assets_manifest:
            zf.writestr("assets/companion/grok_companion.glb", comp_glb.read_bytes())
        for zpath, data in content_zip_entries:
            zf.writestr(zpath, data)

        sh_info = zipfile.ZipInfo("play.sh")
        sh_info.external_attr = 0o755 << 16
        zf.writestr(sh_info, PLAY_SH)
        zf.writestr("play.bat", PLAY_BAT)
        zf.writestr("README.txt", _build_readme(resolved_name, included_systems))

        for name in zf.namelist():
            if _is_excluded(name):
                raise RuntimeError(f"Blocked proprietary/editor file from export: {name}")

    zip_bytes = buf.getvalue()
    out_dir = Path(save_dir) if save_dir else DEFAULT_EXPORTS_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{slug}-web.zip"
    saved_path = out_dir / filename
    saved_path.write_bytes(zip_bytes)

    return {
        "ok": True,
        "game_name": resolved_name,
        "slug": slug,
        "filename": filename,
        "saved_path": str(saved_path),
        "size_bytes": len(zip_bytes),
        "systems": included_systems,
        "zip_bytes": zip_bytes,
    }


@router.post("/web-game")
def api_export_web_game(payload: dict = Body(default_factory=dict)):
    """Export an Ethri project to a self-contained Three.js web game .zip."""
    try:
        mfproj_bytes = None
        if payload.get("mfproj_base64"):
            mfproj_bytes = base64.b64decode(payload["mfproj_base64"])

        raw_files: dict[str, bytes] = {}
        if isinstance(payload.get("files"), dict):
            for k, v in payload["files"].items():
                if isinstance(v, str):
                    raw_files[k] = base64.b64decode(v)

        logo_bytes = None
        if payload.get("logo_base64"):
            b64 = str(payload["logo_base64"])
            if "," in b64 and b64.startswith("data:"):
                b64 = b64.split(",", 1)[1]
            logo_bytes = base64.b64decode(b64)

        result = export_web_game(
            game_name=payload.get("game_name"),
            mfproj_path=payload.get("mfproj_path"),
            mfproj_bytes=mfproj_bytes,
            raw_files=raw_files or None,
            logo_bytes=logo_bytes,
            logo_mime=payload.get("logo_mime"),
            logo_filename=payload.get("logo_filename"),
            baked_pcg=payload.get("baked_pcg"),
            baked_crowds=payload.get("baked_crowds"),
            save_dir=payload.get("save_dir"),
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Web export failed: {exc}")

    if payload.get("return_zip") is False:
        return {k: v for k, v in result.items() if k != "zip_bytes"}

    headers = {
        "Content-Disposition": f'attachment; filename="{result["filename"]}"',
        "X-Ethri-Export-Path": result["saved_path"],
        "X-Ethri-Export-Filename": result["filename"],
        "X-Ethri-Export-Size": str(result["size_bytes"]),
        "X-Ethri-Export-Systems": ", ".join(result["systems"]),
    }
    return Response(content=result["zip_bytes"], media_type="application/zip", headers=headers)


@router.get("/web-game/list")
def api_list_web_exports():
    DEFAULT_EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    items = []
    for p in sorted(DEFAULT_EXPORTS_DIR.glob("*.zip"), key=lambda x: x.stat().st_mtime, reverse=True):
        st = p.stat()
        items.append({"filename": p.name, "path": str(p), "size_bytes": st.st_size, "mtime": int(st.st_mtime)})
    return {"ok": True, "exports_dir": str(DEFAULT_EXPORTS_DIR), "exports": items}


@router.get("/web-game/download/{filename}")
def api_download_web_export(filename: str):
    safe = Path(filename).name
    p = (DEFAULT_EXPORTS_DIR / safe).resolve()
    if not p.is_file() or p.parent != DEFAULT_EXPORTS_DIR.resolve():
        raise HTTPException(status_code=404, detail="Export not found")
    return FileResponse(path=str(p), media_type="application/zip", filename=safe)
