"""Procedural Crowd Generator (v26) — Python-first core + Rust native placement/avoidance + FastAPI router.

Original MIT code. Generates deterministic crowds from one or more selected pawn actors/blueprints
(Character, NPC, AI Agent, GNM Character, or built-in procedural humanoid) using Rust spatial hashing
for placement and wandering/avoidance simulation.
"""
from __future__ import annotations

import copy
import threading
import time
import uuid
from typing import Any
from fastapi import APIRouter, Body, HTTPException

from .native_bridge import crowd_generate_native, crowd_step_native, is_rust_available

SHAPE_MAP = {"rect": 0, "circle": 1, "spline": 2}


class CrowdManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._crowds: dict[str, dict[str, Any]] = {}

    def state(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "version": 1,
                "nativeRust": is_rust_available(),
                "totalAgents": sum(c.get("placed", 0) for c in self._crowds.values()),
                "crowds": [self._summary(c) for c in self._crowds.values()],
            }

    def _summary(self, c: dict[str, Any], include_agents: bool = True) -> dict[str, Any]:
        out = {
            "id": c["id"],
            "name": c["name"],
            "pawns": list(c["pawns"]),
            "count": c["count"],
            "placed": c["placed"],
            "shape": c["shape"],
            "center": list(c["center"]),
            "halfExtents": list(c["halfExtents"]),
            "splinePoints": copy.deepcopy(c.get("splinePoints") or []),
            "spacing": c["spacing"],
            "scaleMin": c["scaleMin"],
            "scaleMax": c["scaleMax"],
            "seed": c["seed"],
            "behavior": c["behavior"],
            "avoidRadius": c["avoidRadius"],
            "wanderStrength": c["wanderStrength"],
            "engine": c.get("engine", "rust"),
            "genMs": c.get("genMs", 0.0),
        }
        if include_agents:
            out["agents"] = c["agents"]  # flat [x, z, yaw, scale, variant, speed, phase, ...]
        return out

    def generate(self, spec: dict[str, Any]) -> dict[str, Any]:
        spec = spec or {}
        t0 = time.perf_counter()
        cid = str(spec.get("id") or f"crowd_{uuid.uuid4().hex[:8]}").strip()
        name = str(spec.get("name") or f"Crowd {len(self._crowds) + 1}").strip()
        raw_pawns = spec.get("pawns")
        if isinstance(raw_pawns, str):
            pawns = [raw_pawns]
        elif isinstance(raw_pawns, list) and raw_pawns:
            pawns = [str(p) for p in raw_pawns if str(p).strip()]
        else:
            pawns = ["builtin:humanoid"]
        count = max(1, min(int(spec.get("count", 150) or 150), 5000))
        shape = str(spec.get("shape") or "rect").lower()
        if shape not in SHAPE_MAP:
            shape = "rect"
        center = spec.get("center") or [0.0, 0.0]
        cx, cz = float(center[0]), float(center[1])
        ext = spec.get("halfExtents") or [20.0, 20.0]
        hx, hz = max(1.0, float(ext[0])), max(1.0, float(ext[1]))
        spline_pts = spec.get("splinePoints") or []
        spline_flat: list[float] = []
        for pt in spline_pts:
            if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                spline_flat.extend([float(pt[0]), float(pt[1])])
        spacing = max(0.3, float(spec.get("spacing", 1.4) or 1.4))
        scale_min = max(0.3, float(spec.get("scaleMin", 0.88) or 0.88))
        scale_max = max(scale_min, float(spec.get("scaleMax", 1.14) or 1.14))
        seed = int(spec.get("seed", 42) if spec.get("seed") is not None else 42)
        behavior = str(spec.get("behavior") or "wander").lower()
        if behavior not in ("wander", "idle"):
            behavior = "wander"
        avoid_radius = max(0.4, float(spec.get("avoidRadius", 1.25) or 1.25))
        wander_strength = max(0.0, float(spec.get("wanderStrength", 0.85) or 0.85))

        flat, engine = crowd_generate_native(
            seed=seed,
            target_count=count,
            shape=SHAPE_MAP[shape],
            center_x=cx, center_z=cz,
            half_x=hx, half_z=hz,
            spacing=spacing,
            scale_min=scale_min, scale_max=scale_max,
            variant_count=len(pawns),
            spline_flat=spline_flat,
        )
        gen_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        entry = {
            "id": cid,
            "name": name,
            "pawns": pawns,
            "count": count,
            "placed": len(flat) // 7,
            "shape": shape,
            "center": [cx, cz],
            "halfExtents": [hx, hz],
            "splinePoints": spline_pts,
            "spacing": spacing,
            "scaleMin": scale_min,
            "scaleMax": scale_max,
            "seed": seed,
            "behavior": behavior,
            "avoidRadius": avoid_radius,
            "wanderStrength": wander_strength,
            "engine": engine,
            "genMs": gen_ms,
            "agents": flat,
        }
        with self._lock:
            self._crowds[cid] = entry
            return {"ok": True, "crowd": self._summary(entry, include_agents=True), "nativeRust": is_rust_available()}

    def step(self, crowd_id: str | None = None, dt: float = 0.05) -> dict[str, Any]:
        dt = max(0.001, min(0.25, float(dt)))
        t0 = time.perf_counter()
        updated: dict[str, list[float]] = {}
        engine = "rust" if is_rust_available() else "python"
        with self._lock:
            targets = [self._crowds[crowd_id]] if (crowd_id and crowd_id in self._crowds) else list(self._crowds.values())
            for c in targets:
                if c["behavior"] == "idle" or not c["agents"]:
                    updated[c["id"]] = c["agents"]
                    continue
                nxt, engine = crowd_step_native(
                    c["agents"],
                    dt=dt,
                    center_x=c["center"][0], center_z=c["center"][1],
                    half_x=c["halfExtents"][0], half_z=c["halfExtents"][1],
                    avoid_radius=c["avoidRadius"],
                    wander_strength=c["wanderStrength"],
                )
                c["agents"] = nxt
                updated[c["id"]] = nxt
        return {"ok": True, "dt": dt, "engine": engine, "stepMs": round((time.perf_counter() - t0) * 1000.0, 3), "crowds": updated}

    def delete(self, crowd_id: str) -> dict[str, Any]:
        with self._lock:
            if crowd_id not in self._crowds:
                raise ValueError(f"Unknown crowd: {crowd_id}")
            del self._crowds[crowd_id]
            return self.state()

    def clear(self) -> dict[str, Any]:
        with self._lock:
            self._crowds.clear()
            return self.state()

    def export_dict(self) -> dict[str, Any]:
        with self._lock:
            # Save specs (without bulky agent arrays; deterministic seed regenerates identically on load!)
            return {
                "version": 1,
                "crowds": [self._summary(c, include_agents=False) for c in self._crowds.values()],
            }

    def load_dict(self, data: dict[str, Any] | None) -> dict[str, Any]:
        with self._lock:
            self._crowds.clear()
            if isinstance(data, dict) and isinstance(data.get("crowds"), list):
                for spec in data["crowds"]:
                    if isinstance(spec, dict):
                        self.generate(spec)
            return self.state()


manager = CrowdManager()

get_state = manager.state
generate_crowd = manager.generate
step_crowd = manager.step
delete_crowd = manager.delete
clear_crowds = manager.clear
export_dict = manager.export_dict
load_dict = manager.load_dict

router = APIRouter(prefix="/api/crowd", tags=["crowd"])


@router.get("/state")
def api_crowd_state():
    return manager.state()


@router.post("/generate")
def api_crowd_generate(body: dict = Body(default={})):
    try:
        return manager.generate(body or {})
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


@router.post("/step")
def api_crowd_step(body: dict = Body(default={})):
    body = body or {}
    return manager.step(body.get("id"), float(body.get("dt", 0.05) or 0.05))


@router.post("/delete")
def api_crowd_delete(body: dict = Body(default={})):
    try:
        return manager.delete(str((body or {}).get("id") or ""))
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.post("/clear")
def api_crowd_clear():
    return manager.clear()


@router.post("/load")
def api_crowd_load(body: dict = Body(default={})):
    return manager.load_dict(body)
