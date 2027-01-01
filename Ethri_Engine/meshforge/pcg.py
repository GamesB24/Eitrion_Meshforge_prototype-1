"""Procedural Content Generation (v27) — Python-first rule/graph engine + Rust native sampler + FastAPI router.

Original MIT code. Generates procedural forests, city blocks, and rock/prop scatter layers
with noise clustering, terrain height/slope filtering, exclusion zones/roads, weighted assets,
deterministic seeds, and plain-English AI description parsing.
"""
from __future__ import annotations

import copy
import re
import threading
import time
import uuid
from typing import Any
from fastapi import APIRouter, Body, HTTPException

from .native_bridge import is_rust_available, pcg_sample_native

PRESETS: dict[str, dict[str, Any]] = {
    "forest": {
        "id": "forest",
        "name": "Procedural Forest",
        "description": "Clustered pine and broadleaf trees with undergrowth bushes and rocks, filtered by slope.",
        "center": [0.0, 0.0],
        "halfExtents": [36.0, 36.0],
        "spacing": 3.4,
        "jitter": 0.78,
        "noiseScale": 0.06,
        "noiseThreshold": 0.28,
        "minHeight": -5.0,
        "maxHeight": 60.0,
        "maxSlopeDeg": 32.0,
        "scaleMin": 0.75,
        "scaleMax": 1.45,
        "seed": 101,
        "exclusions": [[0.0, 0.0, 4.5]],  # central clearing
        "assets": [
            {"id": "tree_pine", "label": "Pine Tree", "weight": 0.45},
            {"id": "tree_oak", "label": "Broadleaf Tree", "weight": 0.30},
            {"id": "bush", "label": "Forest Bush", "weight": 0.15},
            {"id": "rock", "label": "Mossy Rock", "weight": 0.10},
        ],
    },
    "city": {
        "id": "city",
        "name": "City Blocks",
        "description": "Grid-aligned towers, midrise buildings, and shops with road corridors cleared through the center.",
        "center": [0.0, 0.0],
        "halfExtents": [42.0, 42.0],
        "spacing": 8.0,
        "jitter": 0.08,
        "noiseScale": 0.04,
        "noiseThreshold": 0.10,
        "minHeight": -2.0,
        "maxHeight": 30.0,
        "maxSlopeDeg": 18.0,
        "scaleMin": 0.85,
        "scaleMax": 1.35,
        "seed": 202,
        "exclusions": [
            [0.0, 0.0, 7.0],
            [-16.0, 0.0, 5.0],
            [16.0, 0.0, 5.0],
            [0.0, -16.0, 5.0],
            [0.0, 16.0, 5.0],
        ],
        "assets": [
            {"id": "bldg_tower", "label": "City Tower", "weight": 0.28},
            {"id": "bldg_mid", "label": "Midrise Block", "weight": 0.42},
            {"id": "bldg_shop", "label": "Corner Shop", "weight": 0.22},
            {"id": "prop_lamp", "label": "Street Pillar", "weight": 0.08},
        ],
    },
    "scatter": {
        "id": "scatter",
        "name": "Rocks & Props Scatter",
        "description": "Natural scatter of boulders, rocks, crates, and blockout pillars across terrain.",
        "center": [0.0, 0.0],
        "halfExtents": [32.0, 32.0],
        "spacing": 2.8,
        "jitter": 0.88,
        "noiseScale": 0.09,
        "noiseThreshold": 0.22,
        "minHeight": -10.0,
        "maxHeight": 80.0,
        "maxSlopeDeg": 45.0,
        "scaleMin": 0.55,
        "scaleMax": 1.50,
        "seed": 303,
        "exclusions": [],
        "assets": [
            {"id": "rock", "label": "Boulder", "weight": 0.48},
            {"id": "prop_crate", "label": "Starter Crate", "weight": 0.24},
            {"id": "prop_pillar", "label": "Blockout Pillar", "weight": 0.16},
            {"id": "bush", "label": "Shrub", "weight": 0.12},
        ],
    },
}


def describe_to_spec(prompt: str, seed: int | None = None) -> dict[str, Any]:
    """Convert a plain-English description into a structured PCG graph spec (zero external AI calls)."""
    text = (prompt or "").strip()
    low = text.lower()
    if any(w in low for w in ("city", "town", "urban", "building", "tower", "street", "downtown", "block")):
        base = copy.deepcopy(PRESETS["city"])
        base["preset"] = "city"
    elif any(w in low for w in ("rock", "boulder", "prop", "crate", "ruin", "scatter", "debris", "desert")):
        base = copy.deepcopy(PRESETS["scatter"])
        base["preset"] = "scatter"
    else:
        base = copy.deepcopy(PRESETS["forest"])
        base["preset"] = "forest"

    base["name"] = text[:42].strip() or base["name"]
    if any(w in low for w in ("dense", "thick", "packed", "heavy", "crowded")):
        base["spacing"] = max(1.4, round(base["spacing"] * 0.72, 2))
        base["noiseThreshold"] = max(0.05, round(base["noiseThreshold"] * 0.6, 2))
    elif any(w in low for w in ("sparse", "light", "open", "few")):
        base["spacing"] = round(base["spacing"] * 1.4, 2)
        base["noiseThreshold"] = min(0.65, round(base["noiseThreshold"] + 0.15, 2))

    if any(w in low for w in ("large", "huge", "wide", "big")):
        base["halfExtents"] = [round(base["halfExtents"][0] * 1.4, 1), round(base["halfExtents"][1] * 1.4, 1)]
    elif any(w in low for w in ("small", "tiny", "compact")):
        base["halfExtents"] = [round(base["halfExtents"][0] * 0.6, 1), round(base["halfExtents"][1] * 0.6, 1)]

    if any(w in low for w in ("clearing", "plaza", "square", "road", "path")):
        if not base["exclusions"]:
            base["exclusions"] = [[0.0, 0.0, 8.0]]
        else:
            base["exclusions"][0] = [0.0, 0.0, max(7.5, base["exclusions"][0][2])]

    m_seed = re.search(r"seed\s*[:=]?\s*(\d+)", low)
    if seed is not None:
        base["seed"] = int(seed)
    elif m_seed:
        base["seed"] = int(m_seed.group(1))
    return base


class PCGManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._layers: dict[str, dict[str, Any]] = {}

    def list_presets(self) -> dict[str, Any]:
        return {"ok": True, "presets": copy.deepcopy(list(PRESETS.values()))}

    def state(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "version": 1,
                "nativeRust": is_rust_available(),
                "totalInstances": sum(l.get("count", 0) for l in self._layers.values()),
                "layers": [self._summary(l, include_points=False) for l in self._layers.values()],
            }

    def _summary(self, layer: dict[str, Any], include_points: bool = True) -> dict[str, Any]:
        out = {
            "id": layer["id"],
            "name": layer["name"],
            "preset": layer.get("preset", "custom"),
            "center": list(layer["center"]),
            "halfExtents": list(layer["halfExtents"]),
            "spacing": layer["spacing"],
            "jitter": layer["jitter"],
            "noiseScale": layer["noiseScale"],
            "noiseThreshold": layer["noiseThreshold"],
            "minHeight": layer["minHeight"],
            "maxHeight": layer["maxHeight"],
            "maxSlopeDeg": layer["maxSlopeDeg"],
            "scaleMin": layer["scaleMin"],
            "scaleMax": layer["scaleMax"],
            "seed": layer["seed"],
            "exclusions": copy.deepcopy(layer["exclusions"]),
            "assets": copy.deepcopy(layer["assets"]),
            "count": layer["count"],
            "engine": layer["engine"],
            "genMs": layer["genMs"],
        }
        if include_points:
            out["points"] = layer["points"]  # flat [x, y, z, yaw, scale, asset_idx, ...]
        return out

    def generate(self, spec: dict[str, Any]) -> dict[str, Any]:
        spec = spec or {}
        t0 = time.perf_counter()
        preset_key = str(spec.get("preset") or "").lower()
        base = copy.deepcopy(PRESETS[preset_key]) if preset_key in PRESETS else copy.deepcopy(PRESETS["forest"])
        merged = {**base, **{k: v for k, v in spec.items() if v is not None}}

        lid = str(spec.get("id") or f"pcg_{uuid.uuid4().hex[:8]}").strip()
        name = str(merged.get("name") or base["name"]).strip()
        center = merged.get("center") or [0.0, 0.0]
        cx, cz = float(center[0]), float(center[1])
        ext = merged.get("halfExtents") or [30.0, 30.0]
        hx, hz = max(2.0, float(ext[0])), max(2.0, float(ext[1]))
        spacing = max(0.8, float(merged.get("spacing", 3.4)))
        jitter = max(0.0, min(0.95, float(merged.get("jitter", 0.75))))
        noise_scale = max(0.002, float(merged.get("noiseScale", 0.06)))
        noise_threshold = max(0.0, min(0.95, float(merged.get("noiseThreshold", 0.25))))
        min_h = float(merged.get("minHeight", -10.0))
        max_h = float(merged.get("maxHeight", 100.0))
        max_slope = max(1.0, min(89.0, float(merged.get("maxSlopeDeg", 35.0))))
        s_min = max(0.15, float(merged.get("scaleMin", 0.75)))
        s_max = max(s_min, float(merged.get("scaleMax", 1.35)))
        seed = int(merged.get("seed", 101))

        assets = merged.get("assets") or base["assets"]
        if not isinstance(assets, list) or not assets:
            assets = base["assets"]
        weights = [max(0.01, float(a.get("weight", 1.0))) for a in assets]

        exclusions: list[tuple[float, float, float]] = []
        for ex in (merged.get("exclusions") or []):
            if isinstance(ex, (list, tuple)) and len(ex) >= 3:
                exclusions.append((float(ex[0]), float(ex[1]), max(0.5, float(ex[2]))))

        hm = merged.get("heightmap") or []
        grid_n = int(merged.get("gridN", 0) or 0)
        hm_bounds_raw = merged.get("hmBounds") or [cx - hx, cx + hx, cz - hz, cz + hz]
        hm_bounds = (float(hm_bounds_raw[0]), float(hm_bounds_raw[1]), float(hm_bounds_raw[2]), float(hm_bounds_raw[3]))

        max_points = max(10, min(int(merged.get("maxPoints", 4000) or 4000), 12000))
        flat, engine = pcg_sample_native(
            seed=seed,
            center_x=cx, center_z=cz, half_x=hx, half_z=hz,
            spacing=spacing, jitter=jitter,
            noise_scale=noise_scale, noise_threshold=noise_threshold,
            min_height=min_h, max_height=max_h, max_slope_deg=max_slope,
            scale_min=s_min, scale_max=s_max,
            heightmap=hm, grid_n=grid_n, hm_bounds=hm_bounds,
            exclusions=exclusions, weights=weights, max_points=max_points,
        )
        gen_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        layer = {
            "id": lid,
            "name": name,
            "preset": preset_key or merged.get("preset", "custom"),
            "center": [cx, cz],
            "halfExtents": [hx, hz],
            "spacing": spacing,
            "jitter": jitter,
            "noiseScale": noise_scale,
            "noiseThreshold": noise_threshold,
            "minHeight": min_h,
            "maxHeight": max_h,
            "maxSlopeDeg": max_slope,
            "scaleMin": s_min,
            "scaleMax": s_max,
            "seed": seed,
            "exclusions": [list(e) for e in exclusions],
            "assets": assets,
            "count": len(flat) // 6,
            "engine": engine,
            "genMs": gen_ms,
            "points": flat,
        }
        with self._lock:
            self._layers[lid] = layer
            return {"ok": True, "layer": self._summary(layer, include_points=True), "nativeRust": is_rust_available()}

    def describe(self, prompt: str, **extra: Any) -> dict[str, Any]:
        spec = describe_to_spec(prompt, seed=extra.get("seed"))
        for k in ("heightmap", "gridN", "hmBounds", "center", "id"):
            if k in extra and extra[k] is not None:
                spec[k] = extra[k]
        return self.generate(spec)

    def delete(self, layer_id: str) -> dict[str, Any]:
        with self._lock:
            if layer_id not in self._layers:
                raise ValueError(f"Unknown PCG layer: {layer_id}")
            del self._layers[layer_id]
            return self.state()

    def clear(self) -> dict[str, Any]:
        with self._lock:
            self._layers.clear()
            return self.state()

    def export_dict(self) -> dict[str, Any]:
        with self._lock:
            return {"version": 1, "layers": [self._summary(l, include_points=False) for l in self._layers.values()]}

    def load_dict(self, data: dict[str, Any] | None) -> dict[str, Any]:
        with self._lock:
            self._layers.clear()
            if isinstance(data, dict) and isinstance(data.get("layers"), list):
                for spec in data["layers"]:
                    if isinstance(spec, dict):
                        self.generate(spec)
            return self.state()


manager = PCGManager()

get_state = manager.state
list_presets = manager.list_presets
generate_pcg = manager.generate
describe_pcg = manager.describe
delete_pcg = manager.delete
clear_pcg = manager.clear
export_dict = manager.export_dict
load_dict = manager.load_dict

router = APIRouter(prefix="/api/pcg", tags=["pcg"])


@router.get("/state")
def api_pcg_state():
    return manager.state()


@router.get("/presets")
def api_pcg_presets():
    return manager.list_presets()


@router.post("/generate")
def api_pcg_generate(body: dict = Body(default={})):
    try:
        return manager.generate(body or {})
    except (ValueError, TypeError) as e:
        raise HTTPException(400, str(e))


@router.post("/describe")
def api_pcg_describe(body: dict = Body(default={})):
    body = body or {}
    extra = {k: v for k, v in body.items() if k != "prompt"}
    return manager.describe(str(body.get("prompt") or ""), **extra)


@router.post("/delete")
def api_pcg_delete(body: dict = Body(default={})):
    try:
        return manager.delete(str((body or {}).get("id") or ""))
    except ValueError as e:
        raise HTTPException(404, str(e))


@router.post("/clear")
def api_pcg_clear():
    return manager.clear()


@router.post("/load")
def api_pcg_load(body: dict = Body(default={})):
    return manager.load_dict(body)
