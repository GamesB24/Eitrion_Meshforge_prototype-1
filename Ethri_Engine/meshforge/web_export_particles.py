"""Bake Ethri Particle Systems (Emitter + Hair) for static Three.js web game exports.

The editor simulates particles through the Python/Rust backend (/api/particles/*), which a
static web host cannot run. At export time this module replays each enabled attachment with
the same deterministic simulator and stores compact, quantised frame data that the exported
player plays back on a loop. Original MIT code.
"""
from __future__ import annotations

import io
import json
import threading
from typing import Any

_LOCK = threading.Lock()
MAX_FRAMES_PER_SYSTEM = 240
MAX_TOTAL_BYTES = 48 * 1024 * 1024


def _num(v: Any, digits: int) -> Any:
    try:
        r = round(float(v), digits)
    except Exception:
        return 0
    return int(r) if r == int(r) else r


def _round_list(values: Any, digits: int = 4) -> list:
    return [_num(v, digits) for v in (values or [])]


def _mesh_geometry_from_glb(glb: bytes | None, scene_json: dict | None) -> dict[str, dict]:
    """Return {name: mesh_geom payload} similar to the editor's extractMeshGeometryPayload."""
    geoms: dict[str, dict] = {}
    if glb:
        try:
            import trimesh

            scene = trimesh.load(io.BytesIO(glb), file_type="glb", process=False)
            if isinstance(scene, trimesh.Trimesh):
                scene = trimesh.Scene(scene)
            for node in scene.graph.nodes_geometry:
                transform, gname = scene.graph[node]
                mesh = scene.geometry.get(gname)
                if mesh is None or not len(mesh.vertices):
                    continue
                verts = trimesh.transform_points(mesh.vertices, transform)
                faces = mesh.faces
                step = max(1, len(verts) // 1200)
                sampled = verts[::step]
                face_list: list[list[int]] = []
                if step == 1 and len(faces):
                    fstep = max(1, len(faces) // 800)
                    face_list = [[int(a), int(b), int(c)] for a, b, c in faces[::fstep]]
                lo = verts.min(axis=0)
                hi = verts.max(axis=0)
                payload = {
                    "vertices": [[round(float(x), 4) for x in v] for v in sampled],
                    "faces": face_list,
                    "center": [round(float(x), 4) for x in ((lo + hi) / 2.0)],
                    "size": [round(float(x), 4) for x in (hi - lo)],
                }
                for key in (str(node), str(gname)):
                    geoms.setdefault(key, payload)
                    geoms.setdefault(key.lower(), payload)
        except Exception:
            pass
    # Fallback for projects saved without scene.glb: emit from the object's position.
    for obj in (scene_json or {}).get("objects") or []:
        if not isinstance(obj, dict):
            continue
        pos = obj.get("position") or [0.0, 1.0, 0.0]
        payload = {"vertices": [], "faces": [], "center": [float(x) for x in pos[:3]], "size": [1.0, 1.0, 1.0]}
        for key in (obj.get("id"), obj.get("name"), obj.get("label"), obj.get("node")):
            if key:
                geoms.setdefault(str(key), payload)
                geoms.setdefault(str(key).lower(), payload)
    return geoms


def _lookup_geom(geoms: dict[str, dict], att: dict) -> dict | None:
    for key in (att.get("mesh_id"), att.get("mesh_name")):
        if not key:
            continue
        if str(key) in geoms:
            return geoms[str(key)]
        if str(key).lower() in geoms:
            return geoms[str(key).lower()]
    return None


def _compact_emitter(fd: dict) -> dict:
    return {
        "count": int(fd.get("count") or 0),
        "render_mode": fd.get("render_mode") or "points",
        "positions": _round_list(fd.get("positions")),
        "colors": _round_list(fd.get("colors"), 3),
        "sizes": _round_list(fd.get("sizes")),
    }


def _compact_hair(fd: dict) -> dict:
    cols = fd.get("colors") or []
    return {
        "strand_count": int(fd.get("strand_count") or 0),
        "points": [float(v) for v in (fd.get("strand_points") or [])],
        "offsets": [int(v) for v in (fd.get("strand_offsets") or [])],
        "color": [round(float(c), 3) for c in cols[:3]] if len(cols) >= 3 else [0.36, 0.23, 0.13],
    }


def _encode_hair_binary(systems: list[dict]) -> bytes:
    """Pack hair strand points as uint16 per system bounding box (6 bytes per point)."""
    import struct

    blob = bytearray()
    for sysd in systems:
        if sysd["type"] != "hair":
            continue
        pts_all = [v for fr in sysd["data"] for v in fr["points"]]
        if pts_all:
            lo = [min(pts_all[i::3]) for i in range(3)]
            hi = [max(pts_all[i::3]) for i in range(3)]
        else:
            lo, hi = [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]
        span = [max(1e-6, hi[i] - lo[i]) for i in range(3)]
        sysd["quant"] = {"min": [round(x, 5) for x in lo], "span": [round(x, 6) for x in span]}
        sysd["color"] = (sysd["data"][0].get("color") if sysd["data"] else None) or [0.36, 0.23, 0.13]
        sysd["frames_bin"] = []
        for fr in sysd["data"]:
            pts = fr.pop("points")
            offsets = fr.pop("offsets")
            start = len(blob)
            n = len(pts) // 3
            buf = bytearray(n * 6)
            for i in range(n):
                for k in range(3):
                    q = int(round((pts[i * 3 + k] - lo[k]) / span[k] * 65535.0))
                    q = 0 if q < 0 else (65535 if q > 65535 else q)
                    struct.pack_into("<H", buf, (i * 3 + k) * 2, q)
            blob.extend(buf)
            off_bytes = struct.pack("<%dI" % len(offsets), *offsets) if offsets else b""
            sysd["frames_bin"].append({
                "points_offset": start,
                "point_count": n,
                "offsets_offset": len(blob),
                "offsets_count": len(offsets),
            })
            blob.extend(off_bytes)
        sysd.pop("data", None)
    return bytes(blob)


def bake_particles(project_raw: bytes | None, glb: bytes | None, scene_json: dict | None) -> tuple[dict, bytes] | None:
    if not project_raw:
        return None
    try:
        data = json.loads(project_raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict) or not data.get("attachments"):
        return None

    from .particles.models import ParticleStore
    from .particles.emitter import simulate_emitter_frame
    from .particles.hair import HairManager

    store = ParticleStore()
    store.deserialize(data, clear=True)
    hair = HairManager()  # isolated from the editor's live grooming state
    geoms = _mesh_geometry_from_glb(glb, scene_json)
    force_fields = store.list_force_fields()

    systems: list[dict] = []
    notes: list[str] = []
    fps_out = 24
    with _LOCK:
        for att in sorted(store.attachments.values(), key=lambda a: int(a.get("order", 0))):
            if not att.get("enabled", True) or att.get("missing_asset"):
                continue
            if att.get("render_visible", True) is False:
                continue
            asset = store.get_asset(att["asset_id"])
            if not asset:
                continue
            try:
                eff, _ = store.effective_settings(att["id"])
            except Exception:
                continue
            stype = asset.get("system_type", "emitter")
            cache = eff.get("cache") or {}
            start = max(1, int(cache.get("start_frame", 1) or 1))
            end = max(start, int(cache.get("end_frame", 120) or 120))
            fps_out = max(1, int(cache.get("fps", 24) or 24))
            stride = 1 if stype != "hair" else 2
            while (end - start) // stride + 1 > MAX_FRAMES_PER_SYSTEM:
                stride += 1
            geom = _lookup_geom(geoms, att)
            frames: list[dict] = []
            frame_ids: list[int] = []
            try:
                for f in range(start, end + 1, stride):
                    if stype == "hair":
                        fd = hair.evaluate_frame(
                            "webexport_" + att["id"], eff, asset.get("modifiers") or [], f,
                            mesh_geom=geom, force_fields=force_fields, colliders=[],
                        )
                        frames.append(_compact_hair(fd))
                    else:
                        fd = simulate_emitter_frame(
                            eff, f, mesh_geom=geom, force_fields=force_fields, colliders=[],
                        )
                        frames.append(_compact_emitter(fd))
                    frame_ids.append(f)
            except Exception as exc:  # keep the export working even if one system fails
                notes.append(f"{att.get('name')}: {exc}")
                continue
            if stype == "hair" and len(frames) > 1:
                base = frames[0]["points"]
                moved = 0.0
                for fr in frames[1:]:
                    pts = fr["points"]
                    if len(pts) != len(base):
                        moved = 1e9
                        break
                    for a, b in zip(pts, base):
                        d = abs(a - b)
                        if d > moved:
                            moved = d
                if moved < 0.01:
                    frames = frames[:1]
                    frame_ids = frame_ids[:1]
            systems.append({
                "id": att["id"],
                "name": att.get("name") or asset.get("name"),
                "type": stype,
                "mesh": att.get("mesh_name") or att.get("mesh_id"),
                "frames": frame_ids,
                "stride": stride,
                "data": frames,
            })
    if not systems:
        return None
    blob = _encode_hair_binary(systems)
    meta = {
        "version": 1,
        "fps": fps_out,
        "systems": systems,
        "baked": True,
        "binary": "game/particles.bin" if blob else None,
        "notes": notes,
        "note": "Particle Systems baked at export with the Ethri deterministic simulator and played back on a loop.",
    }
    return meta, blob
