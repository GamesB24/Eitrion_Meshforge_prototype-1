"""Ethri Jolt Physics System (v32) — Python-first schema, validation, serialization and agent API.

Original MIT code. Pairs with the vendored JoltPhysics.js (v1.1.2, MIT) WASM runtime in
frontend/runtime/physics.js and the editor Physics panel in frontend/physics_ui.js.
"""
from __future__ import annotations

import copy
import math
import uuid
from typing import Any

from fastapi import APIRouter, Body, HTTPException

BODY_TYPES = ("static", "dynamic", "kinematic")
SHAPE_TYPES = ("box", "sphere", "capsule", "cylinder", "convex_hull", "trimesh", "heightfield")
CONSTRAINT_TYPES = ("fixed", "hinge", "slider", "point", "distance", "cone")

DEFAULT_OBJECT_LAYERS = [
    {"id": 0, "name": "static", "broadphase": "NON_MOVING"},
    {"id": 1, "name": "dynamic", "broadphase": "MOVING"},
    {"id": 2, "name": "kinematic", "broadphase": "MOVING"},
    {"id": 3, "name": "character", "broadphase": "MOVING"},
    {"id": 4, "name": "sensor", "broadphase": "MOVING"},
    {"id": 5, "name": "debris", "broadphase": "MOVING"},
]

DEFAULT_COLLISION_MATRIX = {
    "static": ["dynamic", "kinematic", "character", "sensor", "debris"],
    "dynamic": ["static", "dynamic", "kinematic", "character", "sensor", "debris"],
    "kinematic": ["static", "dynamic", "character", "sensor"],
    "character": ["static", "dynamic", "kinematic", "character", "sensor"],
    "sensor": ["static", "dynamic", "kinematic", "character"],
    "debris": ["static", "dynamic", "debris"],
}


def default_world_settings() -> dict[str, Any]:
    return {
        "engine": "jolt",
        "joltVersion": "1.1.2",
        "gravity": [0.0, -9.81, 0.0],
        "fixedTimestep": 1.0 / 60.0,
        "substeps": 1,
        "maxBodies": 2048,
        "broadphaseLayers": ["NON_MOVING", "MOVING"],
        "objectLayers": copy.deepcopy(DEFAULT_OBJECT_LAYERS),
        "collisionMatrix": copy.deepcopy(DEFAULT_COLLISION_MATRIX),
        "debugDraw": False,
        "allowSleeping": True,
    }


def _vec3(val: Any, fallback: list[float]) -> list[float]:
    if isinstance(val, (list, tuple)) and len(val) >= 3:
        out = []
        for i in range(3):
            try:
                f = float(val[i])
                out.append(f if math.isfinite(f) else fallback[i])
            except (TypeError, ValueError):
                out.append(fallback[i])
        return out
    if isinstance(val, dict):
        return _vec3([val.get("x", fallback[0]), val.get("y", fallback[1]), val.get("z", fallback[2])], fallback)
    return list(fallback)


def _clamp(val: Any, lo: float, hi: float, fallback: float) -> float:
    try:
        f = float(val)
        if not math.isfinite(f):
            return fallback
        return max(lo, min(hi, f))
    except (TypeError, ValueError):
        return fallback


def validate_world_settings(raw: dict[str, Any] | None, base: dict[str, Any] | None = None) -> dict[str, Any]:
    cur = copy.deepcopy(base if isinstance(base, dict) else default_world_settings())
    if not isinstance(raw, dict):
        return cur
    if "gravity" in raw:
        cur["gravity"] = _vec3(raw["gravity"], cur["gravity"])
    if "fixedTimestep" in raw:
        cur["fixedTimestep"] = _clamp(raw["fixedTimestep"], 1.0 / 240.0, 1.0 / 15.0, cur["fixedTimestep"])
    if "substeps" in raw:
        cur["substeps"] = int(_clamp(raw["substeps"], 1, 16, cur["substeps"]))
    if "maxBodies" in raw:
        cur["maxBodies"] = int(_clamp(raw["maxBodies"], 64, 65536, cur["maxBodies"]))
    if "debugDraw" in raw:
        cur["debugDraw"] = bool(raw["debugDraw"])
    if "allowSleeping" in raw:
        cur["allowSleeping"] = bool(raw["allowSleeping"])
    if isinstance(raw.get("collisionMatrix"), dict):
        valid_names = {l["name"] for l in cur["objectLayers"]}
        cleaned = {}
        for k, vals in raw["collisionMatrix"].items():
            if k in valid_names and isinstance(vals, list):
                cleaned[k] = [str(v) for v in vals if str(v) in valid_names]
        if cleaned:
            cur["collisionMatrix"].update(cleaned)
    return cur


def validate_body(raw: dict[str, Any], existing: dict[str, Any] | None = None) -> dict[str, Any]:
    base = copy.deepcopy(existing) if isinstance(existing, dict) else {
        "id": str(raw.get("id") or f"body_{uuid.uuid4().hex[:8]}"),
        "name": str(raw.get("name") or raw.get("id") or "PhysicsBody"),
        "enabled": True,
        "bodyType": "dynamic",
        "shape": "box",
        "size": [0.5, 0.5, 0.5],
        "offset": [0.0, 0.0, 0.0],
        "position": [0.0, 0.0, 0.0],
        "rotation": [0.0, 0.0, 0.0],
        "mass": 1.0,
        "friction": 0.5,
        "restitution": 0.2,
        "linearDamping": 0.05,
        "angularDamping": 0.05,
        "ccd": False,
        "isSensor": False,
        "layer": "dynamic",
        "lockRotation": [False, False, False],
        "gravityFactor": 1.0,
    }
    if "id" in raw and raw["id"]:
        base["id"] = str(raw["id"])
    if "name" in raw and raw["name"]:
        base["name"] = str(raw["name"])[:100]
    if "enabled" in raw:
        base["enabled"] = bool(raw["enabled"])
    bt = str(raw.get("bodyType") or raw.get("body_type") or base["bodyType"]).lower()
    if bt in BODY_TYPES:
        base["bodyType"] = bt
    sh = str(raw.get("shape") or base["shape"]).lower()
    if sh == "ball":
        sh = "sphere"
    elif sh == "complex":
        sh = "trimesh"
    if sh in SHAPE_TYPES:
        base["shape"] = sh
    if "size" in raw:
        s = _vec3(raw["size"], base["size"])
        base["size"] = [max(0.01, abs(v)) for v in s]
    if "offset" in raw:
        base["offset"] = _vec3(raw["offset"], base["offset"])
    if "position" in raw:
        base["position"] = _vec3(raw["position"], base["position"])
    if "rotation" in raw:
        base["rotation"] = _vec3(raw["rotation"], base["rotation"])
    if "mass" in raw:
        base["mass"] = _clamp(raw["mass"], 0.001, 100000.0, base["mass"])
    if "friction" in raw:
        base["friction"] = _clamp(raw["friction"], 0.0, 2.0, base["friction"])
    if "restitution" in raw:
        base["restitution"] = _clamp(raw["restitution"], 0.0, 1.0, base["restitution"])
    if "linearDamping" in raw or "linear_damping" in raw:
        v = raw.get("linearDamping", raw.get("linear_damping"))
        base["linearDamping"] = _clamp(v, 0.0, 10.0, base["linearDamping"])
    if "angularDamping" in raw or "angular_damping" in raw:
        v = raw.get("angularDamping", raw.get("angular_damping"))
        base["angularDamping"] = _clamp(v, 0.0, 10.0, base["angularDamping"])
    if "ccd" in raw:
        base["ccd"] = bool(raw["ccd"])
    if "isSensor" in raw or "sensor" in raw or "is_sensor" in raw:
        base["isSensor"] = bool(raw.get("isSensor", raw.get("sensor", raw.get("is_sensor"))))
    if "gravityFactor" in raw or "gravity_factor" in raw:
        v = raw.get("gravityFactor", raw.get("gravity_factor"))
        base["gravityFactor"] = _clamp(v, -10.0, 10.0, base["gravityFactor"])
    if "layer" in raw and str(raw["layer"]).lower() in {l["name"] for l in DEFAULT_OBJECT_LAYERS}:
        base["layer"] = str(raw["layer"]).lower()
    elif "bodyType" in raw or "isSensor" in raw or "sensor" in raw:
        if base["isSensor"]:
            base["layer"] = "sensor"
        elif base["bodyType"] == "static":
            base["layer"] = "static"
        elif base["bodyType"] == "kinematic":
            base["layer"] = "kinematic"
        else:
            base["layer"] = "dynamic"
    if isinstance(raw.get("lockRotation"), (list, tuple)) and len(raw["lockRotation"]) >= 3:
        base["lockRotation"] = [bool(raw["lockRotation"][i]) for i in range(3)]
    return base


def validate_constraint(raw: dict[str, Any], existing: dict[str, Any] | None = None) -> dict[str, Any]:
    base = copy.deepcopy(existing) if isinstance(existing, dict) else {
        "id": str(raw.get("id") or f"cst_{uuid.uuid4().hex[:8]}"),
        "name": str(raw.get("name") or "Constraint"),
        "enabled": True,
        "type": "hinge",
        "bodyA": "",
        "bodyB": "",
        "anchor": [0.0, 0.0, 0.0],
        "anchorB": None,
        "axis": [0.0, 1.0, 0.0],
        "limitsEnabled": True,
        "minLimit": -1.5708,
        "maxLimit": 1.5708,
        "halfConeAngle": 0.7854,
        "motorEnabled": False,
        "motorVelocity": 0.0,
        "motorTorque": 50.0,
    }
    if "id" in raw and raw["id"]:
        base["id"] = str(raw["id"])
    if "name" in raw and raw["name"]:
        base["name"] = str(raw["name"])[:100]
    if "enabled" in raw:
        base["enabled"] = bool(raw["enabled"])
    ct = str(raw.get("type") or base["type"]).lower()
    if ct in CONSTRAINT_TYPES:
        base["type"] = ct
    if "bodyA" in raw or "body_a" in raw:
        base["bodyA"] = str(raw.get("bodyA", raw.get("body_a")) or "")
    if "bodyB" in raw or "body_b" in raw:
        base["bodyB"] = str(raw.get("bodyB", raw.get("body_b")) or "")
    if "anchor" in raw:
        base["anchor"] = _vec3(raw["anchor"], base["anchor"])
    if "anchorB" in raw:
        base["anchorB"] = _vec3(raw["anchorB"], base["anchor"]) if raw["anchorB"] is not None else None
    if "axis" in raw:
        ax = _vec3(raw["axis"], base["axis"])
        ln = math.sqrt(ax[0] ** 2 + ax[1] ** 2 + ax[2] ** 2)
        base["axis"] = [ax[0] / ln, ax[1] / ln, ax[2] / ln] if ln > 1e-6 else [0.0, 1.0, 0.0]
    if "limitsEnabled" in raw or "limits_enabled" in raw:
        base["limitsEnabled"] = bool(raw.get("limitsEnabled", raw.get("limits_enabled")))
    if "minLimit" in raw or "min_limit" in raw:
        base["minLimit"] = _clamp(raw.get("minLimit", raw.get("min_limit")), -1000.0, 1000.0, base["minLimit"])
    if "maxLimit" in raw or "max_limit" in raw:
        base["maxLimit"] = _clamp(raw.get("maxLimit", raw.get("max_limit")), -1000.0, 1000.0, base["maxLimit"])
    if "halfConeAngle" in raw or "half_cone_angle" in raw:
        base["halfConeAngle"] = _clamp(raw.get("halfConeAngle", raw.get("half_cone_angle")), 0.01, math.pi, base["halfConeAngle"])
    if "motorEnabled" in raw or "motor_enabled" in raw:
        base["motorEnabled"] = bool(raw.get("motorEnabled", raw.get("motor_enabled")))
    if "motorVelocity" in raw or "motor_velocity" in raw:
        base["motorVelocity"] = _clamp(raw.get("motorVelocity", raw.get("motor_velocity")), -100.0, 100.0, base["motorVelocity"])
    if "motorTorque" in raw or "motor_torque" in raw:
        base["motorTorque"] = _clamp(raw.get("motorTorque", raw.get("motor_torque")), 0.0, 100000.0, base["motorTorque"])
    return base


class PhysicsStore:
    """In-memory project physics state synchronized with the browser editor and .mfproj files."""

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.world: dict[str, Any] = default_world_settings()
        self.bodies: dict[str, dict[str, Any]] = {}
        self.constraints: dict[str, dict[str, Any]] = {}
        self.ragdolls: dict[str, dict[str, Any]] = {}

    def state(self) -> dict[str, Any]:
        return {
            "ok": True,
            "version": 1,
            "world": copy.deepcopy(self.world),
            "bodies": copy.deepcopy(list(self.bodies.values())),
            "constraints": copy.deepcopy(list(self.constraints.values())),
            "ragdolls": copy.deepcopy(list(self.ragdolls.values())),
        }

    def set_world(self, patch: dict[str, Any]) -> dict[str, Any]:
        self.world = validate_world_settings(patch, self.world)
        return {"ok": True, "world": copy.deepcopy(self.world)}

    def upsert_body(self, spec: dict[str, Any]) -> dict[str, Any]:
        bid = str(spec.get("id") or "")
        existing = self.bodies.get(bid) if bid else None
        body = validate_body(spec, existing)
        self.bodies[body["id"]] = body
        return {"ok": True, "body": copy.deepcopy(body)}

    def delete_body(self, body_id: str) -> dict[str, Any]:
        removed = self.bodies.pop(body_id, None)
        return {"ok": removed is not None, "id": body_id}

    def upsert_constraint(self, spec: dict[str, Any]) -> dict[str, Any]:
        cid = str(spec.get("id") or "")
        existing = self.constraints.get(cid) if cid else None
        cst = validate_constraint(spec, existing)
        self.constraints[cst["id"]] = cst
        return {"ok": True, "constraint": copy.deepcopy(cst)}

    def delete_constraint(self, cst_id: str) -> dict[str, Any]:
        removed = self.constraints.pop(cst_id, None)
        return {"ok": removed is not None, "id": cst_id}

    def create_ragdoll(self, spec: dict[str, Any]) -> dict[str, Any]:
        rid = str(spec.get("id") or f"ragdoll_{uuid.uuid4().hex[:6]}")
        root_pos = _vec3(spec.get("position"), [0.0, 1.0, 0.0])
        scale = _clamp(spec.get("scale", 1.0), 0.25, 4.0, 1.0)
        parts_def = [
            ("pelvis", "capsule", [0.14, 0.12, 0.14], [0.0, 0.0, 0.0], 14.0),
            ("torso", "capsule", [0.16, 0.22, 0.16], [0.0, 0.36, 0.0], 20.0),
            ("head", "sphere", [0.13, 0.13, 0.13], [0.0, 0.72, 0.0], 5.0),
            ("arm_l", "capsule", [0.06, 0.24, 0.06], [-0.28, 0.42, 0.0], 4.0),
            ("arm_r", "capsule", [0.06, 0.24, 0.06], [0.28, 0.42, 0.0], 4.0),
            ("leg_l", "capsule", [0.08, 0.34, 0.08], [-0.11, -0.42, 0.0], 8.0),
            ("leg_r", "capsule", [0.08, 0.34, 0.08], [0.11, -0.42, 0.0], 8.0),
        ]
        joints_def = [
            ("pelvis", "torso", "cone", [0.0, 0.16, 0.0], [0.0, 1.0, 0.0], 0.55),
            ("torso", "head", "cone", [0.0, 0.58, 0.0], [0.0, 1.0, 0.0], 0.65),
            ("torso", "arm_l", "cone", [-0.20, 0.50, 0.0], [-1.0, 0.0, 0.0], 1.1),
            ("torso", "arm_r", "cone", [0.20, 0.50, 0.0], [1.0, 0.0, 0.0], 1.1),
            ("pelvis", "leg_l", "cone", [-0.11, -0.10, 0.0], [0.0, -1.0, 0.0], 0.85),
            ("pelvis", "leg_r", "cone", [0.11, -0.10, 0.0], [0.0, -1.0, 0.0], 0.85),
        ]
        made_bodies = []
        made_constraints = []
        for pname, shape, sz, off, mass in parts_def:
            bid = f"{rid}_{pname}"
            b = validate_body({
                "id": bid,
                "name": f"{rid}_{pname}",
                "bodyType": "dynamic",
                "shape": shape,
                "size": [v * scale for v in sz],
                "position": [root_pos[i] + off[i] * scale for i in range(3)],
                "mass": mass * (scale ** 3),
                "friction": 0.6,
                "restitution": 0.1,
                "linearDamping": 0.15,
                "angularDamping": 0.25,
            })
            self.bodies[bid] = b
            made_bodies.append(b)
        for a, b, ctype, off, axis, angle in joints_def:
            cid = f"{rid}_j_{a}_{b}"
            c = validate_constraint({
                "id": cid,
                "name": cid,
                "type": ctype,
                "bodyA": f"{rid}_{a}",
                "bodyB": f"{rid}_{b}",
                "anchor": [root_pos[i] + off[i] * scale for i in range(3)],
                "axis": axis,
                "halfConeAngle": angle,
            })
            self.constraints[cid] = c
            made_constraints.append(c)
        rec = {
            "id": rid,
            "characterId": str(spec.get("characterId") or ""),
            "position": root_pos,
            "scale": scale,
            "bodyIds": [b["id"] for b in made_bodies],
            "constraintIds": [c["id"] for c in made_constraints],
        }
        self.ragdolls[rid] = rec
        return {"ok": True, "ragdoll": rec, "bodies": made_bodies, "constraints": made_constraints}

    def import_state(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.reset()
        if not isinstance(payload, dict):
            return self.state()
        if isinstance(payload.get("world"), dict):
            self.world = validate_world_settings(payload["world"], self.world)
        for b in payload.get("bodies") or []:
            if isinstance(b, dict):
                self.upsert_body(b)
        for c in payload.get("constraints") or []:
            if isinstance(c, dict):
                self.upsert_constraint(c)
        for r in payload.get("ragdolls") or []:
            if isinstance(r, dict) and r.get("id"):
                self.ragdolls[str(r["id"])] = copy.deepcopy(r)
        return self.state()

    def simulate_preview(self, steps: int = 60, dt: float | None = None, floor_y: float = 0.0) -> dict[str, Any]:
        """Deterministic Python-side rigid-body preview for headless agent verification."""
        n = int(_clamp(steps, 1, 600, 60))
        step_dt = _clamp(dt if dt is not None else self.world["fixedTimestep"], 1.0 / 240.0, 0.1, 1.0 / 60.0)
        gx, gy, gz = self.world["gravity"]
        sim: dict[str, dict[str, Any]] = {}
        statics: list[dict[str, Any]] = []
        for b in self.bodies.values():
            if not b.get("enabled", True):
                continue
            p = list(b["position"])
            s = list(b["size"])
            rec = {
                "id": b["id"],
                "bodyType": b["bodyType"],
                "shape": b["shape"],
                "isSensor": bool(b.get("isSensor", False)),
                "pos": p,
                "vel": [0.0, 0.0, 0.0],
                "half": s,
                "restitution": float(b.get("restitution", 0.2)),
                "friction": float(b.get("friction", 0.5)),
                "damping": float(b.get("linearDamping", 0.05)),
                "gravityFactor": float(b.get("gravityFactor", 1.0)),
            }
            sim[b["id"]] = rec
            if b["bodyType"] == "static" and not rec["isSensor"]:
                statics.append(rec)

        for _ in range(n):
            for rec in sim.values():
                if rec["bodyType"] != "dynamic":
                    continue
                damp = max(0.0, 1.0 - rec["damping"] * step_dt)
                gf = rec["gravityFactor"]
                rec["vel"][0] = (rec["vel"][0] + gx * gf * step_dt) * damp
                rec["vel"][1] = (rec["vel"][1] + gy * gf * step_dt) * damp
                rec["vel"][2] = (rec["vel"][2] + gz * gf * step_dt) * damp
                rec["pos"][0] += rec["vel"][0] * step_dt
                rec["pos"][1] += rec["vel"][1] * step_dt
                rec["pos"][2] += rec["vel"][2] * step_dt

                hy = rec["half"][1] if rec["shape"] != "sphere" else rec["half"][0]
                # Static AABB floor/platform collisions
                for st in statics:
                    sx, sy, sz = st["half"]
                    dx = abs(rec["pos"][0] - st["pos"][0])
                    dz = abs(rec["pos"][2] - st["pos"][2])
                    if dx <= (rec["half"][0] + sx) and dz <= (rec["half"][2] + sz):
                        top_y = st["pos"][1] + sy
                        if rec["pos"][1] - hy < top_y and rec["pos"][1] >= st["pos"][1] - sy:
                            rec["pos"][1] = top_y + hy
                            if rec["vel"][1] < 0:
                                rec["vel"][1] = -rec["vel"][1] * rec["restitution"]
                                if abs(rec["vel"][1]) < 0.05:
                                    rec["vel"][1] = 0.0
                # Default floor clamp if no static floor below
                if not statics and rec["pos"][1] - hy < floor_y:
                    rec["pos"][1] = floor_y + hy
                    if rec["vel"][1] < 0:
                        rec["vel"][1] = -rec["vel"][1] * rec["restitution"]
                        if abs(rec["vel"][1]) < 0.05:
                            rec["vel"][1] = 0.0

        return {
            "ok": True,
            "steps": n,
            "dt": step_dt,
            "elapsed": round(n * step_dt, 4),
            "bodies": {
                bid: {
                    "position": [round(v, 4) for v in r["pos"]],
                    "velocity": [round(v, 4) for v in r["vel"]],
                    "bodyType": r["bodyType"],
                }
                for bid, r in sim.items()
            },
        }


STORE = PhysicsStore()

router = APIRouter(prefix="/api/physics", tags=["physics"])


@router.get("/state")
def api_state() -> dict[str, Any]:
    return STORE.state()


@router.post("/world")
def api_set_world(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    return STORE.set_world(body)


@router.post("/bodies")
def api_upsert_body(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Body specification must be an object")
    return STORE.upsert_body(body)


@router.delete("/bodies/{body_id}")
def api_delete_body(body_id: str) -> dict[str, Any]:
    return STORE.delete_body(body_id)


@router.post("/constraints")
def api_upsert_constraint(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Constraint specification must be an object")
    return STORE.upsert_constraint(body)


@router.delete("/constraints/{cst_id}")
def api_delete_constraint(cst_id: str) -> dict[str, Any]:
    return STORE.delete_constraint(cst_id)


@router.post("/ragdoll")
def api_create_ragdoll(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    return STORE.create_ragdoll(body or {})


@router.post("/simulate_preview")
def api_simulate_preview(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    body = body or {}
    return STORE.simulate_preview(
        steps=int(body.get("steps", 60)),
        dt=body.get("dt"),
        floor_y=float(body.get("floorY", 0.0)),
    )


@router.post("/import")
def api_import(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    return STORE.import_state(body or {})


@router.post("/reset")
def api_reset() -> dict[str, Any]:
    STORE.reset()
    return STORE.state()
