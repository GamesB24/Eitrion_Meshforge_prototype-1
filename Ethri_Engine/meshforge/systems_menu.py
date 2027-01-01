"""Content Browser Systems (v29) - Python-first catalogue of engine systems that can be
added to the Content Browser through right-click > Add > Systems, the same way an
Actor Class Blueprint is added.

Original MIT code. The browser menu, the system asset tiles and the agent actions
(content.add_system / content.list_systems / content.open_system) all read this catalogue,
so agents and the editor agree on system ids, names and logos. No paid AI calls.
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Body

LOGO_DIR = "assets/ethri-logos/ui/"

# id, label, asset type in the Content Browser, default asset name, logo key + file, what opening does.
SYSTEMS: list[dict[str, Any]] = [
    {"id": "game", "label": "Game System", "assetType": "gamesystem", "defaultName": "GameSystem",
     "logo": "gameSystems", "logoFile": "game-systems-logo.png",
     "opens": "Game System script editor", "aliases": ["gamesystem", "game_system", "game system"]},
    {"id": "controls", "label": "Controls System", "assetType": "system", "defaultName": "ControlsSystem",
     "logo": "controls", "logoFile": "contol-systems-logo.png",
     "opens": "Controls & Controllers panel (Profiles tab)", "aliases": ["control", "controls_system", "input"]},
    {"id": "controllers", "label": "Controller System", "assetType": "system", "defaultName": "ControllerSystem",
     "logo": "controller", "logoFile": "contoler-systems-logo.png",
     "opens": "Controls & Controllers panel (Controller tab: Gamepad and Phone/Touch)",
     "aliases": ["controller", "gamepad", "touch"]},
    {"id": "audio", "label": "Audio System", "assetType": "system", "defaultName": "AudioSystem",
     "logo": "audio", "logoFile": "audio-systems-logo.png",
     "opens": "Audio panel (mixer, level tracks, sounds)", "aliases": ["sound", "audio_system"]},
    {"id": "crowd", "label": "Crowd System", "assetType": "system", "defaultName": "CrowdSystem",
     "logo": "crowd", "logoFile": "crowd-systems-or-crowd-ai-logo.png",
     "opens": "Crowd Generator panel", "aliases": ["crowds", "crowd_system"]},
    {"id": "pcg", "label": "Procedural Generation (PCG)", "assetType": "system", "defaultName": "PCGSystem",
     "logo": "pcg", "logoFile": "systems-logo.png",
     "opens": "PCG Generator panel", "aliases": ["procedural", "procedural_generation", "procedural generation", "pcg_system"]},
    {"id": "smart_ui", "label": "Smart UI System", "assetType": "system", "defaultName": "SmartUISystem",
     "logo": "smartUi", "logoFile": "smart-ui-systems-logo.png",
     "opens": "Smart UI panel (describe the game UI, link it to Controls)", "aliases": ["smartui", "smart ui", "ui", "game_ui", "game ui"]},
    {"id": "multiplayer", "label": "Multiplayer System", "assetType": "system", "defaultName": "MultiplayerSystem",
     "logo": "multiplayer", "logoFile": "multi-player-systems-logo.png",
     "opens": "Multiplayer panel (Town Square rooms)", "aliases": ["multi_player", "multiplayer_system", "network"]},
    {"id": "landscape", "label": "Landscape System", "assetType": "system", "defaultName": "LandscapeSystem",
     "logo": "landscape", "logoFile": "landscape-mode-settings-logo.png",
     "opens": "Landscape workspace", "aliases": ["terrain", "landscape_system"]},
    {"id": "physics", "label": "Physics System", "assetType": "system", "defaultName": "PhysicsSystem",
     "logo": "systems", "logoFile": "systems-logo.png",
     "opens": "Physics panel (Jolt world, rigid bodies, constraints, debug draw)", "aliases": ["jolt", "physics_system", "rigidbody", "rigid_body", "collisions"]},
    {"id": "particles", "label": "Particle System", "assetType": "particle_system", "defaultName": "ParticleSystem",
     "logo": "particles", "logoFile": "particle-systems-logo.png",
     "opens": "Particle Settings panel (Emitter & Hair)", "aliases": ["particle", "particle_system", "particle_systems", "emitter", "hair"]},
]

_SEP = re.compile(r"[\s\-]+")


def _norm(value: Any) -> str:
    return _SEP.sub("_", str(value or "").strip().lower())


_BY_KEY: dict[str, dict[str, Any]] = {}
for _s in SYSTEMS:
    for _k in [_s["id"], _s["label"], *_s["aliases"]]:
        _BY_KEY[_norm(_k)] = _s


def find_system(system: Any) -> dict[str, Any] | None:
    return _BY_KEY.get(_norm(system))


def catalog() -> dict[str, Any]:
    rows = []
    for s in SYSTEMS:
        row = {k: v for k, v in s.items() if k != "aliases"}
        row["logoUrl"] = LOGO_DIR + s["logoFile"]
        row["aliases"] = list(s["aliases"])
        rows.append(row)
    return {"ok": True, "menu": "Right-click Content Browser > Add > Systems", "systems": rows}


def plan_add(body: Any = None) -> dict[str, Any]:
    """Validate an add-system request and return the asset spec the Content Browser creates."""
    if isinstance(body, str):
        body = {"system": body}
    body = body if isinstance(body, dict) else {}
    want = body.get("system") or body.get("kind") or body.get("type") or body.get("id")
    s = find_system(want)
    if not s:
        return {"ok": False, "error": f"Unknown system: {want!r}", "systems": [x["id"] for x in SYSTEMS]}
    name = str(body.get("name") or "").strip() or s["defaultName"]
    name = re.sub(r'[\\/:*?"<>|]', "_", name)[:80]
    folder = str(body.get("folder") or "").strip() or None
    return {
        "ok": True,
        "system": s["id"],
        "label": s["label"],
        "assetType": s["assetType"],
        "name": name,
        "folder": folder,
        "logo": s["logo"],
        "logoUrl": LOGO_DIR + s["logoFile"],
        "opens": s["opens"],
        "open": bool(body.get("open", False)),
    }


router = APIRouter(prefix="/api/systems", tags=["systems"])


@router.get("/catalog")
def api_catalog() -> dict[str, Any]:
    return catalog()


@router.post("/plan")
def api_plan(body: Any = Body(default=None)) -> dict[str, Any]:
    return plan_add(body)
