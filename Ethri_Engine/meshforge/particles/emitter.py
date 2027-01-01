"""Ethri Particle System — Deterministic Emitter Simulation Engine.

Original MIT-compatible code. Uses Rust native hot loops via native_bridge.particles_step_emitter_native
with pure-Python fallback. Supports all Section 3 settings:
- Continuous, burst, scheduled emission from vertices, edges, faces, volume (random, uniform, grid, weighted + masks)
- Velocity (normal, tangential, directional, object motion inheritance, local/world, random, angular, spin, lifetime curve)
- Physics (Newtonian with substeps, gravity, mass, drag, damping, Brownian, particle interaction, collisions + secondary emission, keyframed, path)
- All 7 scene Force Fields (wind, turbulence, vortex, attraction, repulsion, drag, vector)
- Rendering payloads (color/opacity/scale over lifetime, trails, motion blur, viewport vs render limits & LOD)
"""
from __future__ import annotations

import math
from typing import Any

from ..native_bridge import particles_step_emitter_native, particles_interact_native

FIELD_TYPE_ID = {
    "wind": 0,
    "turbulence": 1,
    "vortex": 2,
    "attraction": 3,
    "repulsion": 4,
    "drag": 5,
    "vector": 6,
}

FIELD_WEIGHT_KEY = {
    "wind": "wind_weight",
    "turbulence": "turbulence_weight",
    "vortex": "vortex_weight",
    "attraction": "attraction_weight",
    "repulsion": "repulsion_weight",
    "drag": "drag_weight",
    "vector": "vector_weight",
}


class _DetRng:
    """Deterministic SplitMix64 PRNG so identical seeds always yield identical simulations."""

    def __init__(self, seed: int) -> None:
        self.s = (int(seed) & 0xFFFFFFFFFFFFFFFF) or 0x9E3779B97F4A7C15

    def next_u64(self) -> int:
        self.s = (self.s + 0x9E3779B97F4A7C15) & 0xFFFFFFFFFFFFFFFF
        z = self.s
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & 0xFFFFFFFFFFFFFFFF
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & 0xFFFFFFFFFFFFFFFF
        return (z ^ (z >> 31)) & 0xFFFFFFFFFFFFFFFF

    def f01(self) -> float:
        return (self.next_u64() >> 40) / 16777216.0

    def range(self, lo: float, hi: float) -> float:
        return lo + (hi - lo) * self.f01()


def _hex_to_rgb(h: str) -> tuple[float, float, float]:
    s = str(h or "#ffffff").lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return (1.0, 1.0, 1.0)
    return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)


def _eval_color_ramp(ramp: list[dict[str, Any]], t: float) -> tuple[float, float, float, float]:
    if not ramp:
        return (1.0, 0.85, 0.4, 1.0)
    pts = sorted(ramp, key=lambda x: float(x.get("t", 0.0)))
    if t <= float(pts[0].get("t", 0.0)):
        r, g, b = _hex_to_rgb(pts[0].get("color", "#ffffff"))
        return (r, g, b, float(pts[0].get("opacity", 1.0)))
    if t >= float(pts[-1].get("t", 1.0)):
        r, g, b = _hex_to_rgb(pts[-1].get("color", "#ffffff"))
        return (r, g, b, float(pts[-1].get("opacity", 1.0)))
    for i in range(len(pts) - 1):
        t0, t1 = float(pts[i].get("t", 0.0)), float(pts[i + 1].get("t", 1.0))
        if t0 <= t <= t1:
            u = (t - t0) / max(1e-5, t1 - t0)
            c0 = _hex_to_rgb(pts[i].get("color", "#ffffff"))
            c1 = _hex_to_rgb(pts[i + 1].get("color", "#ffffff"))
            o0 = float(pts[i].get("opacity", 1.0))
            o1 = float(pts[i + 1].get("opacity", 1.0))
            return (
                c0[0] + (c1[0] - c0[0]) * u,
                c0[1] + (c1[1] - c0[1]) * u,
                c0[2] + (c1[2] - c0[2]) * u,
                o0 + (o1 - o0) * u,
            )
    return (1.0, 1.0, 1.0, 1.0)


def _eval_curve(curve: list[dict[str, Any]], t: float, key: str = "v", default: float = 1.0) -> float:
    if not curve:
        return default
    pts = sorted(curve, key=lambda x: float(x.get("t", 0.0)))
    if t <= float(pts[0].get("t", 0.0)):
        return float(pts[0].get(key, pts[0].get("scale", default)))
    if t >= float(pts[-1].get("t", 1.0)):
        return float(pts[-1].get(key, pts[-1].get("scale", default)))
    for i in range(len(pts) - 1):
        t0, t1 = float(pts[i].get("t", 0.0)), float(pts[i + 1].get("t", 1.0))
        if t0 <= t <= t1:
            u = (t - t0) / max(1e-5, t1 - t0)
            v0 = float(pts[i].get(key, pts[i].get("scale", default)))
            v1 = float(pts[i + 1].get(key, pts[i + 1].get("scale", default)))
            return v0 + (v1 - v0) * u
    return default


def _sample_emitter_point(
    rng: _DetRng,
    em: dict[str, Any],
    mesh_geom: dict[str, Any] | None,
    idx: int,
    total: int,
    pcg_points: list[list[float]] | None = None,
) -> tuple[list[float], list[float]]:
    """Sample (position, normal) from mesh vertices/edges/faces/volume or PCG points."""
    if pcg_points:
        p = pcg_points[idx % len(pcg_points)]
        return [float(p[0]), float(p[1]), float(p[2])], [0.0, 1.0, 0.0]

    verts = (mesh_geom or {}).get("vertices") or []
    faces = (mesh_geom or {}).get("faces") or []
    center = (mesh_geom or {}).get("center") or [0.0, 1.0, 0.0]
    size = (mesh_geom or {}).get("size") or [1.0, 1.0, 1.0]
    source = em.get("source", "faces")
    dist_mode = em.get("distribution", "random")
    weights = em.get("density_mask_weights") or []
    mask_type = str(em.get("density_mask_type", "none"))
    if mask_type == "none":
        weights = []
    elif not weights:
        # Named masks supplied by the mesh payload (attribute / texture / vertex group).
        masks = (mesh_geom or {}).get("masks") or {}
        name = str(em.get("density_mask_name", "") or "")
        if name and isinstance(masks, dict) and name in masks:
            weights = list(masks.get(name) or [])
        elif mask_type == "attribute":
            weights = list((mesh_geom or {}).get("attribute_weights") or [])

    if dist_mode == "grid":
        g = max(2, int(em.get("grid_resolution", 8)))
        gx = (idx % g) / max(1, g - 1) - 0.5
        gy = ((idx // g) % g) / max(1, g - 1) - 0.5
        gz = ((idx // (g * g)) % g) / max(1, g - 1) - 0.5
        pos = [center[0] + gx * size[0], center[1] + gy * size[1], center[2] + gz * size[2]]
        nrm = [gx, gy, gz]
        nl = math.sqrt(nrm[0] ** 2 + nrm[1] ** 2 + nrm[2] ** 2) or 1.0
        return pos, [nrm[0] / nl, nrm[1] / nl, nrm[2] / nl]

    if source == "volume" or not verts:
        pos = [
            center[0] + rng.range(-0.5, 0.5) * size[0],
            center[1] + rng.range(-0.5, 0.5) * size[1],
            center[2] + rng.range(-0.5, 0.5) * size[2],
        ]
        dx, dy, dz = pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]
        nl = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
        return pos, [dx / nl, dy / nl, dz / nl]

    if source == "faces" and faces:
        fi = (idx % len(faces)) if dist_mode == "uniform" else int(rng.f01() * len(faces)) % len(faces)
        if weights:
            for _try in range(8):
                ftry = faces[fi]
                ww = 0.0
                cnt = 0
                for viw in ftry[:3]:
                    if 0 <= viw < len(weights) or weights:
                        ww += float(weights[viw % len(weights)])
                        cnt += 1
                ww = ww / max(1, cnt)
                if rng.f01() <= max(0.0, min(1.0, ww)):
                    break
                fi = int(rng.f01() * len(faces)) % len(faces)
        f = faces[fi]
        if f[0] < len(verts) and f[1] < len(verts) and f[2] < len(verts):
            a, b, c = verts[f[0]], verts[f[1]], verts[f[2]]
            r1 = math.sqrt(rng.f01())
            r2 = rng.f01()
            u, v, w = 1.0 - r1, r1 * (1.0 - r2), r1 * r2
            pos = [a[0] * u + b[0] * v + c[0] * w, a[1] * u + b[1] * v + c[1] * w, a[2] * u + b[2] * v + c[2] * w]
            ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
            ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
            nx = ab[1] * ac[2] - ab[2] * ac[1]
            ny = ab[2] * ac[0] - ab[0] * ac[2]
            nz = ab[0] * ac[1] - ab[1] * ac[0]
            nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
            return pos, [nx / nl, ny / nl, nz / nl]

    if source == "edges" and len(verts) >= 2:
        i0 = (idx % len(verts)) if dist_mode == "uniform" else int(rng.f01() * len(verts)) % len(verts)
        i1 = (i0 + 1) % len(verts)
        t = rng.f01()
        a, b = verts[i0], verts[i1]
        pos = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
        dx, dy, dz = pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]
        nl = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
        return pos, [dx / nl, dy / nl, dz / nl]

    # vertices (with optional weighted mask)
    if dist_mode == "weighted" and weights:
        vi = int(rng.f01() * len(verts)) % len(verts)
        best = vi
        best_w = -1.0
        for _ in range(3):
            cand = int(rng.f01() * len(verts)) % len(verts)
            w = float(weights[cand % len(weights)])
            if w > best_w:
                best_w, best = w, cand
        vi = best
    elif dist_mode == "uniform":
        vi = idx % len(verts)
    else:
        vi = int(rng.f01() * len(verts)) % len(verts)
    v = verts[vi]
    pos = [float(v[0]), float(v[1]), float(v[2])]
    dx, dy, dz = pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]
    nl = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
    return pos, [dx / nl, dy / nl, dz / nl]


_REST_GEOM: dict[int, dict[str, Any]] = {}


def _quat_rotate(q: list[float], v: list[float]) -> list[float]:
    x, y, z, w = q
    tx = 2.0 * (y * v[2] - z * v[1])
    ty = 2.0 * (z * v[0] - x * v[2])
    tz = 2.0 * (x * v[1] - y * v[0])
    return [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ]


def vel_rotation_offset(rot: Any) -> float:
    """Initial spin angle from the rendering rotation vector (radians, summed axes)."""
    if isinstance(rot, (list, tuple)) and rot:
        try:
            return float(sum(float(x) for x in rot[:3]))
        except (TypeError, ValueError):
            return 0.0
    return 0.0


def simulate_emitter_frame(
    settings: dict[str, Any],
    target_frame: int,
    *,
    mesh_geom: dict[str, Any] | None = None,
    force_fields: list[dict[str, Any]] | None = None,
    colliders: list[list[float]] | None = None,
    pcg_points: list[list[float]] | None = None,
    quality: str = "viewport",
    camera_distance: float = 8.0,
) -> dict[str, Any]:
    """Deterministically simulate an Emitter system from start_frame up to target_frame.

    Returns a compact render-ready frame payload.
    """
    em = settings.get("emission", {})
    vel = settings.get("velocity", {})
    # When emission from deforming meshes is disabled, keep sampling the mesh as it
    # was on the first evaluated frame instead of following the live surface.
    if mesh_geom is not None and not bool(em.get("emit_from_deforming", True)):
        key = id(settings)
        if key not in _REST_GEOM or int(target_frame) <= int(em.get("start_frame", 1)):
            if len(_REST_GEOM) > 256:
                _REST_GEOM.clear()
            _REST_GEOM[key] = {
                "vertices": [list(v) for v in (mesh_geom.get("vertices") or [])],
                "faces": [list(f) for f in (mesh_geom.get("faces") or [])],
                "center": list(mesh_geom.get("center") or [0.0, 1.0, 0.0]),
                "size": list(mesh_geom.get("size") or [1.0, 1.0, 1.0]),
                "quaternion": list(mesh_geom.get("quaternion") or [0.0, 0.0, 0.0, 1.0]),
            }
        frozen = dict(mesh_geom)
        frozen.update(_REST_GEOM[key])
        mesh_geom = frozen
    phys = settings.get("physics", {})
    coll = settings.get("collisions", {})
    fset = settings.get("forces", {})
    rend = settings.get("rendering", {})
    cache_cfg = settings.get("cache", {})

    start_f = max(1, int(em.get("start_frame", 1)))
    end_f = max(start_f, int(em.get("end_frame", 120)))
    fps = max(12, int(cache_cfg.get("fps", 24)))
    dt = 1.0 / fps
    seed = int(em.get("seed", 42))
    total_count = max(1, min(50000, int(em.get("count", 200))))
    lifetime = max(1, int(em.get("lifetime", 60)))
    life_rand = max(0.0, min(0.95, float(em.get("lifetime_randomness", 0.2))))
    mode = str(em.get("mode", "continuous"))

    # Pack force fields
    g_inf = float(fset.get("global_influence", 1.0))
    fields_flat: list[float] = []
    field_count = 0
    for ff in (force_fields or []):
        if not ff.get("enabled", True):
            continue
        ft = ff.get("field_type", "wind")
        tid = FIELD_TYPE_ID.get(ft, 0)
        w = g_inf * float(fset.get(FIELD_WEIGHT_KEY.get(ft, "wind_weight"), 1.0))
        if abs(w) < 1e-5:
            continue
        p = ff.get("position") or [0.0, 0.0, 0.0]
        d = ff.get("direction") or [1.0, 0.0, 0.0]
        dl = math.sqrt(d[0] ** 2 + d[1] ** 2 + d[2] ** 2) or 1.0
        fields_flat.extend([
            float(tid), float(p[0]), float(p[1]), float(p[2]),
            float(d[0]) / dl, float(d[1]) / dl, float(d[2]) / dl,
            float(ff.get("strength", 5.0)), float(ff.get("falloff", 1.0)),
            float(ff.get("radius", 10.0)), float(ff.get("noise_scale", 1.0)), w,
        ])
        field_count += 1

    colliders_flat: list[float] = []
    collider_count = 0
    if coll.get("enabled", True) and coll.get("scene_colliders", True):
        for c in (colliders or []):
            if len(c) >= 4:
                colliders_flat.extend([float(c[0]), float(c[1]), float(c[2]), float(c[3])])
                collider_count += 1

    # Particle pool: state_flat stride 10: [px,py,pz, vx,vy,vz, age, max_age, seed_f, alive]
    state_flat: list[float] = []
    base_sizes: list[float] = []
    angles: list[float] = []
    trails_hist: list[list[list[float]]] = []
    trails_on = bool(rend.get("trails", False))
    trail_len = max(2, min(32, int(rend.get("trail_length", 6))))
    base_size = float(rend.get("size", 0.08))
    size_rand = max(0.0, min(0.95, float(rend.get("size_randomness", 0.25))))
    ang_vel = float(vel.get("angular_velocity", 0.5))
    spin = float(vel.get("spin", 0.0))

    grav_vec = phys.get("gravity") or [0.0, -9.81, 0.0]
    gw = float(phys.get("gravity_weight", 1.0))
    gravity = (float(grav_vec[0]) * gw, float(grav_vec[1]) * gw, float(grav_vec[2]) * gw)
    phys_type = str(phys.get("type", "newtonian"))
    substeps = max(1, min(16, int(phys.get("substeps", 2))))
    if phys.get("quality") == "high":
        substeps = max(substeps, 4)

    backend_used = "python"
    rng = _DetRng(seed)
    spawned_total = 0
    span = max(1, end_f - start_f + 1)
    obj_vel = (mesh_geom or {}).get("velocity") or [0.0, 0.0, 0.0]
    inherit = float(vel.get("object_motion_inherit", 0.25))
    n_vel = float(vel.get("normal", 2.5))
    t_vel = float(vel.get("tangential", 0.2))
    d_vel = list(vel.get("directional") or [0.0, 1.0, 0.0])
    r_vel = float(vel.get("random", 0.8))
    # Velocity space: "local" rotates the directional velocity by the emitter object's rotation.
    if str(vel.get("space", "world")) == "local":
        q = (mesh_geom or {}).get("quaternion")
        if q and len(q) >= 4:
            d_vel = _quat_rotate([float(q[0]), float(q[1]), float(q[2]), float(q[3])], [float(d_vel[0]), float(d_vel[1]), float(d_vel[2])])
    life_curve = vel.get("over_lifetime_curve") or []
    interact_on = bool(phys.get("particle_interaction", False))
    interact_radius = max(0.0, float(phys.get("interaction_radius", 0.25)))
    interact_strength = float(phys.get("interaction_strength", 0.5))
    interact_pairs = 0
    rot_base = vel_rotation_offset(rend.get("rotation"))

    def spawn_one(pos: list[float], nrm: list[float], speed_scale: float = 1.0, custom_life: int | None = None) -> None:
        nonlocal spawned_total
        # Tangent perpendicular to normal
        tx, ty, tz = -nrm[2], 0.0, nrm[0]
        tl = math.hypot(tx, tz) or 1.0
        tx, tz = tx / tl, tz / tl
        vx = (nrm[0] * n_vel + tx * t_vel + float(d_vel[0]) + rng.range(-r_vel, r_vel)) * speed_scale + obj_vel[0] * inherit
        vy = (nrm[1] * n_vel + ty * t_vel + float(d_vel[1]) + rng.range(-r_vel, r_vel)) * speed_scale + obj_vel[1] * inherit
        vz = (nrm[2] * n_vel + tz * t_vel + float(d_vel[2]) + rng.range(-r_vel, r_vel)) * speed_scale + obj_vel[2] * inherit
        lf = custom_life if custom_life is not None else max(1, int(lifetime * (1.0 - rng.f01() * life_rand)))
        state_flat.extend([pos[0], pos[1], pos[2], vx, vy, vz, 0.0, float(lf), rng.f01(), 1.0])
        base_sizes.append(base_size * (1.0 + rng.range(-size_rand, size_rand)))
        angles.append(rng.f01() * math.tau + rot_base)
        if trails_on:
            trails_hist.append([[pos[0], pos[1], pos[2]]])
        spawned_total += 1

    # Step frame by frame from start_f to target_frame
    for f in range(start_f, max(start_f, target_frame) + 1):
        # 1. Emit new particles for frame f
        to_spawn = 0
        if mode == "burst":
            if f == int(em.get("burst_frame", start_f)):
                to_spawn = min(total_count, max(1, int(em.get("burst_count", total_count))))
        elif mode == "scheduled":
            for entry in (em.get("schedule") or []):
                if int(entry.get("frame", -1)) == f:
                    to_spawn += max(0, int(entry.get("count", 0)))
        else:
            if start_f <= f <= end_f:
                target_by_f = int(round(total_count * (f - start_f + 1) / span))
                to_spawn = max(0, target_by_f - spawned_total)

        for k in range(to_spawn):
            pos, nrm = _sample_emitter_point(rng, em, mesh_geom, spawned_total, total_count, pcg_points=pcg_points)
            spawn_one(pos, nrm)

        n_cur = len(state_flat) // 10
        if n_cur == 0:
            continue

        # 2. Physics step
        if phys_type == "keyframed":
            kfs = sorted(phys.get("keyframes") or [{"frame": 1, "pos": [0, 0, 0]}], key=lambda x: float(x.get("frame", 1)))
            for i in range(n_cur):
                b = i * 10
                if state_flat[b + 9] < 0.5:
                    continue
                age = state_flat[b + 6] + 1.0
                if age >= state_flat[b + 7]:
                    state_flat[b + 9] = 0.0
                    continue
                # Interpolate keyframe position
                kp = kfs[-1]["pos"]
                for ki in range(len(kfs) - 1):
                    f0, f1 = float(kfs[ki]["frame"]), float(kfs[ki + 1]["frame"])
                    if f0 <= f <= f1:
                        u = (f - f0) / max(1e-5, f1 - f0)
                        p0, p1 = kfs[ki]["pos"], kfs[ki + 1]["pos"]
                        kp = [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u, p0[2] + (p1[2] - p0[2]) * u]
                        break
                state_flat[b] += (kp[0] - state_flat[b]) * 0.25
                state_flat[b + 1] += (kp[1] - state_flat[b + 1]) * 0.25
                state_flat[b + 2] += (kp[2] - state_flat[b + 2]) * 0.25
                state_flat[b + 6] = age
        elif phys_type == "path":
            pts = phys.get("path_points") or [[0, 0, 0], [0, 2, 0]]
            follow = max(0.05, min(1.0, float(phys.get("path_follow_strength", 1.0))))
            for i in range(n_cur):
                b = i * 10
                if state_flat[b + 9] < 0.5:
                    continue
                age = state_flat[b + 6] + 1.0
                if age >= state_flat[b + 7]:
                    state_flat[b + 9] = 0.0
                    continue
                u = min(0.9999, age / max(1.0, state_flat[b + 7])) * max(1, len(pts) - 1)
                seg = min(len(pts) - 2, int(u))
                frac = u - seg
                p0, p1 = pts[seg], pts[seg + 1]
                tx = p0[0] + (p1[0] - p0[0]) * frac
                ty = p0[1] + (p1[1] - p0[1]) * frac
                tz = p0[2] + (p1[2] - p0[2]) * frac
                state_flat[b] += (tx - state_flat[b]) * follow * 0.4
                state_flat[b + 1] += (ty - state_flat[b + 1]) * follow * 0.4
                state_flat[b + 2] += (tz - state_flat[b + 2]) * follow * 0.4
                state_flat[b + 6] = age
        else:
            state_flat, hits, backend_used = particles_step_emitter_native(
                state_flat, n_cur,
                dt=dt, substeps=substeps,
                gravity=gravity,
                mass=float(phys.get("mass", 1.0)),
                drag=float(phys.get("drag", 0.05)),
                damping=float(phys.get("damping", 0.02)),
                brownian=float(phys.get("brownian", 0.0)),
                ground_enabled=bool(coll.get("enabled", True) and coll.get("ground_plane", True)),
                ground_y=float(coll.get("ground_y", 0.0)),
                bounce=float(coll.get("bounce", 0.45)),
                friction=float(coll.get("friction", 0.35)),
                stickiness=float(coll.get("stickiness", 0.0)),
                coll_rand=float(coll.get("randomness", 0.1)),
                die_on_hit=bool(coll.get("die_on_hit", False)),
                fields_flat=fields_flat, field_count=field_count,
                colliders_flat=colliders_flat, collider_count=collider_count,
                step_seed=(seed * 2654435761 + f * 97) & 0xFFFFFFFFFFFFFFFF,
            )

            # Secondary emission on collision events
            if coll.get("enabled", True) and coll.get("secondary_emission", False) and hits and len(state_flat) // 10 < 12000:
                sec_cnt = max(1, min(8, int(coll.get("secondary_count", 3))))
                sec_life = max(4, int(coll.get("secondary_lifetime", 20)))
                for hi in hits[:64]:
                    hb = hi * 10
                    hp = [state_flat[hb], state_flat[hb + 1] + 0.02, state_flat[hb + 2]]
                    for _ in range(sec_cnt):
                        spawn_one(hp, [rng.range(-0.6, 0.6), 1.0, rng.range(-0.6, 0.6)], speed_scale=max(0.0, float(coll.get("secondary_speed", 1.5))) * 0.5, custom_life=sec_life)

        # Pairwise particle interaction (spatial hash grid; Rust with Python fallback)
        if interact_on and interact_radius > 0.0 and interact_strength != 0.0:
            n_int = len(state_flat) // 10
            if n_int >= 2:
                state_flat, interact_pairs, iback = particles_interact_native(
                    state_flat, n_int,
                    dt=dt,
                    radius=interact_radius,
                    strength=interact_strength,
                    mass=float(phys.get("mass", 1.0)),
                )
                if iback == "rust":
                    backend_used = "rust"

        # Velocity variation over lifetime: rescale speed by the curve ratio between ages.
        if life_curve:
            for i in range(len(state_flat) // 10):
                b = i * 10
                if state_flat[b + 9] < 0.5:
                    continue
                t_age = min(1.0, max(0.0, state_flat[b + 6] / max(1.0, state_flat[b + 7])))
                t_prev = min(1.0, max(0.0, (state_flat[b + 6] - 1.0) / max(1.0, state_flat[b + 7])))
                c_now = _eval_curve(life_curve, t_age, key="v", default=1.0)
                c_prev = _eval_curve(life_curve, t_prev, key="v", default=1.0)
                if abs(c_prev) > 1e-5:
                    ratio = c_now / c_prev
                    state_flat[b + 3] *= ratio
                    state_flat[b + 4] *= ratio
                    state_flat[b + 5] *= ratio

        # Update spin & trails
        for i in range(len(state_flat) // 10):
            b = i * 10
            if state_flat[b + 9] < 0.5:
                continue
            angles[i] += (ang_vel + spin * dt) * dt
            if trails_on and i < len(trails_hist):
                trails_hist[i].append([state_flat[b], state_flat[b + 1], state_flat[b + 2]])
                if len(trails_hist[i]) > trail_len:
                    trails_hist[i] = trails_hist[i][-trail_len:]

    # 3. Build render-ready frame payload respecting viewport/render limits & LOD
    limit = int(rend.get("render_limit", 20000)) if quality == "render" else int(rend.get("viewport_limit", 2000))
    if quality == "viewport" and rend.get("lod_enabled", True) and camera_distance > float(rend.get("lod_distance", 25.0)):
        limit = max(64, limit // 3)

    color_ramp = rend.get("color_over_lifetime") or []
    scale_curve = rend.get("scale_over_lifetime") or []
    positions: list[float] = []
    velocities: list[float] = []
    colors: list[float] = []
    sizes: list[float] = []
    rotations: list[float] = []
    trails_out: list[list[list[float]]] = []
    alive_count = 0

    n_total = len(state_flat) // 10
    stride = max(1, (n_total + limit - 1) // max(1, limit))
    for i in range(0, n_total, stride):
        b = i * 10
        if state_flat[b + 9] < 0.5:
            continue
        t = min(1.0, max(0.0, state_flat[b + 6] / max(1.0, state_flat[b + 7])))
        r, g, bl, op = _eval_color_ramp(color_ramp, t)
        sc = _eval_curve(scale_curve, t, key="scale", default=1.0)
        positions.extend([round(state_flat[b], 4), round(state_flat[b + 1], 4), round(state_flat[b + 2], 4)])
        velocities.extend([round(state_flat[b + 3], 4), round(state_flat[b + 4], 4), round(state_flat[b + 5], 4)])
        colors.extend([round(r, 3), round(g, 3), round(bl, 3), round(op, 3)])
        sizes.append(round(base_sizes[i] * sc, 4))
        rotations.append(round(angles[i], 3))
        if trails_on and i < len(trails_hist) and len(trails_hist[i]) >= 2:
            trails_out.append([[round(p[0], 3), round(p[1], 3), round(p[2], 3)] for p in trails_hist[i]])
        alive_count += 1
        if alive_count >= limit:
            break

    return {
        "frame": target_frame,
        "system_type": "emitter",
        "backend": backend_used,
        "count": alive_count,
        "render_mode": rend.get("mode", "points"),
        "velocity_align": bool(rend.get("velocity_align", True)),
        "motion_blur": bool(rend.get("motion_blur", False)),
        "motion_blur_scale": float(rend.get("motion_blur_scale", 0.5)),
        "orientation": str(rend.get("orientation", "velocity")),
        "rotation": list(rend.get("rotation") or [0.0, 0.0, 0.0]),
        "material_ref": str(rend.get("material_ref", "") or ""),
        "instance_mesh_ref": str(rend.get("instance_mesh_ref", "") or ""),
        "instance_collection_refs": list(rend.get("instance_collection_refs") or []),
        "interaction_pairs": interact_pairs,
        "interaction_enabled": interact_on,
        "positions": positions,
        "velocities": velocities,
        "colors": colors,
        "sizes": sizes,
        "rotations": rotations,
        "trails": trails_out,
    }
