"""Ethri Particle System — Strand-Based Hair & Fur Engine.

Original MIT-compatible code. Supports:
- Deterministic guide hair generation with surface root attachment (tracks animated/deforming meshes)
- All 12 interactive grooming brushes (comb, cut, lengthen, shorten, add, remove, smooth, puff, pinch, twist, clump, relax)
  with radius, strength, falloff, pressure, symmetry, and undo/redo snapshots
- Non-destructive ordered styling modifier stack (clump, curl, wave, kink, spiral, frizz, roughness, flyaways, taper, etc.)
- Simple & Interpolated child strand generation (independent viewport vs render counts)
- Rust-accelerated Verlet/PBD hair dynamics with root pinning, wind/force fields, and mesh/self collisions
"""
from __future__ import annotations

import copy
import math
from typing import Any

from ..native_bridge import hair_step_dynamics_native, hair_self_collide_native
from .emitter import _DetRng, _hex_to_rgb


def _falloff_weight(dist: float, radius: float, mode: str) -> float:
    if dist >= radius or radius <= 1e-6:
        return 0.0
    u = 1.0 - (dist / radius)
    if mode == "linear":
        return u
    if mode == "sphere":
        return math.sqrt(max(0.0, 1.0 - (dist / radius) ** 2))
    if mode == "sharp":
        return u * u * u
    # smooth (cubic Hermite)
    return u * u * (3.0 - 2.0 * u)


def _normalize(v: list[float]) -> list[float]:
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if l < 1e-7:
        return [0.0, 1.0, 0.0]
    return [v[0] / l, v[1] / l, v[2] / l]


def _enforce_length(pts: list[list[float]], seg_len: float) -> None:
    for j in range(1, len(pts)):
        a, b = pts[j - 1], pts[j]
        dx, dy, dz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        d = math.sqrt(dx * dx + dy * dy + dz * dz)
        if d > 1e-6:
            s = seg_len / d
            pts[j] = [a[0] + dx * s, a[1] + dy * s, a[2] + dz * s]


class HairState:
    """Per-attachment editable guide strands, undo/redo history, and dynamics buffers."""

    def __init__(self) -> None:
        self.guides: list[dict[str, Any]] = []   # [{root_vi, root_offset, seg_len, pts: [[x,y,z],...], normal}]
        self.undo_stack: list[list[dict[str, Any]]] = []
        self.redo_stack: list[list[dict[str, Any]]] = []
        self.dyn_pos: list[float] = []
        self.dyn_prev: list[float] = []
        self.dyn_frame: int = 0
        self.gen_signature: str = ""


class HairManager:
    def __init__(self) -> None:
        self._states: dict[str, HairState] = {}

    def get(self, attachment_id: str) -> HairState:
        st = self._states.get(attachment_id)
        if st is None:
            st = HairState()
            self._states[attachment_id] = st
        return st

    def reset_dynamics(self, attachment_id: str) -> None:
        st = self.get(attachment_id)
        st.dyn_pos = []
        st.dyn_prev = []
        st.dyn_frame = 0

    def ensure_guides(
        self,
        attachment_id: str,
        settings: dict[str, Any],
        mesh_geom: dict[str, Any] | None,
        *,
        force_regen: bool = False,
    ) -> HairState:
        st = self.get(attachment_id)
        gen = settings.get("generation", {})
        count = max(1, min(4000, int(gen.get("count", 120) * float(gen.get("density", 1.0)))))
        length = max(0.01, float(gen.get("length", 0.45)))
        segments = max(2, min(32, int(gen.get("segments", 8))))
        seed = int(gen.get("seed", 101))
        region = str(gen.get("region", "scalp"))
        dist_mode = str(gen.get("root_distribution", "uniform"))
        sig = f"{count}:{length:.3f}:{segments}:{seed}:{region}:{dist_mode}:{gen.get('density_mask_name','')}:{gen.get('length_mask_name','')}:{len(((mesh_geom or {}).get('masks') or {}))}"

        verts = (mesh_geom or {}).get("vertices") or []
        center = (mesh_geom or {}).get("center") or [0.0, 1.0, 0.0]
        size = (mesh_geom or {}).get("size") or [1.0, 1.0, 1.0]

        if not force_regen and st.gen_signature == sig:
            # Update roots to follow animated/deforming mesh!
            if gen.get("attach_to_deforming", True) and verts:
                for g in st.guides:
                    vi = g.get("root_vi", -1)
                    if 0 <= vi < len(verts):
                        new_root = verts[vi]
                        old_root = g["pts"][0]
                        dx = new_root[0] - old_root[0]
                        dy = new_root[1] - old_root[1]
                        dz = new_root[2] - old_root[2]
                        if abs(dx) + abs(dy) + abs(dz) > 1e-6:
                            for p in g["pts"]:
                                p[0] += dx; p[1] += dy; p[2] += dz
            return st

        rng = _DetRng(seed)
        styling = settings.get("styling", {})
        len_var = max(0.0, min(0.8, float(styling.get("length_variation", 0.12))))
        dir_var = max(0.0, min(0.8, float(styling.get("direction_variation", 0.06))))

        # Filter candidate vertices by region
        candidates: list[int] = []
        if verts:
            y_min = min(v[1] for v in verts)
            y_max = max(v[1] for v in verts)
            y_span = max(1e-4, y_max - y_min)
            for idx, v in enumerate(verts):
                yn = (v[1] - y_min) / y_span
                if region == "scalp" and yn < 0.45:
                    continue
                if region == "top" and yn < 0.65:
                    continue
                candidates.append(idx)
            if not candidates:
                candidates = list(range(len(verts)))

        guides: list[dict[str, Any]] = []
        for i in range(count):
            if candidates:
                if dist_mode == "uniform":
                    vi = candidates[int(i * len(candidates) / max(1, count)) % len(candidates)]
                else:
                    vi = candidates[int(rng.f01() * len(candidates)) % len(candidates)]
                root = [float(verts[vi][0]), float(verts[vi][1]), float(verts[vi][2])]
                nrm = _normalize([root[0] - center[0], root[1] - center[1], root[2] - center[2]])
            else:
                vi = -1
                theta = rng.f01() * math.tau
                phi = rng.range(0.15, 1.15 if region == "scalp" else math.pi - 0.15)
                rx = size[0] * 0.5 * math.sin(phi) * math.cos(theta)
                ry = size[1] * 0.5 * math.cos(phi)
                rz = size[2] * 0.5 * math.sin(phi) * math.sin(theta)
                root = [center[0] + rx, center[1] + ry, center[2] + rz]
                nrm = _normalize([rx, ry, rz])

            # Slight natural drape + direction variation
            d = _normalize([
                nrm[0] + rng.range(-dir_var, dir_var),
                nrm[1] - 0.15 + rng.range(-dir_var, dir_var),
                nrm[2] + rng.range(-dir_var, dir_var),
            ])
            s_len = length * (1.0 + rng.range(-len_var, len_var))
            seg_len = s_len / segments
            pts = [list(root)]
            cur = list(root)
            for s in range(1, segments + 1):
                t = s / segments
                # Gentle gravity droop along rest strand
                step_dir = _normalize([d[0], d[1] - 0.45 * t, d[2]])
                cur = [cur[0] + step_dir[0] * seg_len, cur[1] + step_dir[1] * seg_len, cur[2] + step_dir[2] * seg_len]
                pts.append(cur)
            guides.append({"root_vi": vi, "seg_len": seg_len, "normal": nrm, "pts": pts})

        masks = (mesh_geom or {}).get("masks") or {}
        def _mask(name_key: str) -> list[float]:
            nm = str(gen.get(name_key, "") or "")
            if nm and isinstance(masks, dict) and nm in masks:
                return [float(x) for x in (masks.get(nm) or [])]
            return []
        dens_m = _mask("density_mask_name")
        len_m = _mask("length_mask_name")
        if dens_m or len_m:
            kept = []
            for gi, g in enumerate(guides):
                vi = g.get("root_vi", -1)
                if dens_m:
                    w = dens_m[(vi if vi >= 0 else gi) % len(dens_m)]
                    if rng.f01() > max(0.0, min(1.0, w)):
                        continue
                if len_m:
                    lw = max(0.0, len_m[(vi if vi >= 0 else gi) % len(len_m)])
                    root = g["pts"][0]
                    for pnt in g["pts"][1:]:
                        for k in range(3):
                            pnt[k] = root[k] + (pnt[k] - root[k]) * lw
                    g["seg_len"] = g["seg_len"] * lw
                kept.append(g)
            guides = kept

        st.guides = guides
        st.gen_signature = sig
        st.undo_stack.clear()
        st.redo_stack.clear()
        st.dyn_pos = []
        st.dyn_prev = []
        st.dyn_frame = 0
        return st

    # ---- Grooming Brushes (all 12 brushes + undo/redo) ----

    def apply_groom(
        self,
        attachment_id: str,
        settings: dict[str, Any],
        mesh_geom: dict[str, Any] | None,
        *,
        brush: str,
        center: list[float],
        delta: list[float] | None = None,
        radius: float = 0.25,
        strength: float = 0.6,
        falloff: str = "smooth",
        pressure: float = 1.0,
        symmetry: str = "none",
        preserve_length: bool = True,
    ) -> dict[str, Any]:
        st = self.ensure_guides(attachment_id, settings, mesh_geom)
        # Save undo snapshot
        st.undo_stack.append(copy.deepcopy(st.guides))
        if len(st.undo_stack) > 40:
            st.undo_stack.pop(0)
        st.redo_stack.clear()

        b = str(brush or "comb").lower()
        rad = max(0.01, float(radius))
        eff_str = max(0.01, min(1.0, float(strength) * float(pressure)))
        dvec = [float(x) for x in (delta or [0.0, -0.05, 0.0])[:3]]
        mesh_center = (mesh_geom or {}).get("center") or [0.0, 1.0, 0.0]

        strokes = [(list(center[:3]), list(dvec))]
        if symmetry in ("x", "y", "z"):
            axis = {"x": 0, "y": 1, "z": 2}[symmetry]
            mc = list(center[:3])
            md = list(dvec)
            mc[axis] = 2.0 * mesh_center[axis] - mc[axis]
            md[axis] = -md[axis]
            strokes.append((mc, md))

        affected = 0
        for sc, sd in strokes:
            if b == "add":
                gen = settings.get("generation", {})
                segs = max(2, int(gen.get("segments", 8)))
                seg_len = max(0.01, float(gen.get("length", 0.45))) / segs
                nrm = _normalize([sc[0] - mesh_center[0], sc[1] - mesh_center[1], sc[2] - mesh_center[2]])
                pts = [[sc[0] + nrm[0] * seg_len * k, sc[1] + nrm[1] * seg_len * k, sc[2] + nrm[2] * seg_len * k] for k in range(segs + 1)]
                st.guides.append({"root_vi": -1, "seg_len": seg_len, "normal": nrm, "pts": pts})
                affected += 1
                continue

            if b == "remove":
                kept = []
                for g in st.guides:
                    tip = g["pts"][-1]
                    rt = g["pts"][0]
                    d_tip = math.dist(tip, sc)
                    d_rt = math.dist(rt, sc)
                    if min(d_tip, d_rt) < rad * 0.85:
                        affected += 1
                    else:
                        kept.append(g)
                st.guides = kept
                continue

            # Compute clump centroid if brush == clump
            clump_target = list(sc)
            if b == "clump":
                near_tips = [g["pts"][-1] for g in st.guides if math.dist(g["pts"][-1], sc) < rad]
                if near_tips:
                    clump_target = [
                        sum(p[0] for p in near_tips) / len(near_tips),
                        sum(p[1] for p in near_tips) / len(near_tips),
                        sum(p[2] for p in near_tips) / len(near_tips),
                    ]

            for g in st.guides:
                pts = g["pts"]
                if len(pts) < 2:
                    continue
                hit_any = False
                for j in range(1, len(pts)):
                    p = pts[j]
                    dist = math.dist(p, sc)
                    w = _falloff_weight(dist, rad, falloff) * eff_str
                    if w <= 1e-5:
                        continue
                    hit_any = True
                    t = j / max(1, len(pts) - 1)
                    if b == "comb":
                        p[0] += sd[0] * w
                        p[1] += sd[1] * w
                        p[2] += sd[2] * w
                    elif b == "cut":
                        g["seg_len"] = max(0.005, g["seg_len"] * (1.0 - 0.35 * w))
                    elif b == "lengthen":
                        g["seg_len"] = min(0.6, g["seg_len"] * (1.0 + 0.25 * w))
                    elif b == "shorten":
                        g["seg_len"] = max(0.005, g["seg_len"] * (1.0 - 0.25 * w))
                    elif b == "smooth":
                        if j + 1 < len(pts):
                            avg = [(pts[j - 1][k] + pts[j + 1][k]) * 0.5 for k in range(3)]
                            for k in range(3):
                                p[k] += (avg[k] - p[k]) * w
                    elif b == "puff":
                        nrm = g.get("normal") or [0.0, 1.0, 0.0]
                        for k in range(3):
                            p[k] += nrm[k] * w * 0.12 * t
                    elif b == "pinch":
                        for k in range(3):
                            p[k] += (sc[k] - p[k]) * w * 0.35
                    elif b == "twist":
                        ang = w * 0.65 * t
                        rx, rz = p[0] - sc[0], p[2] - sc[2]
                        ca, sa = math.cos(ang), math.sin(ang)
                        p[0] = sc[0] + rx * ca - rz * sa
                        p[2] = sc[2] + rx * sa + rz * ca
                    elif b == "clump":
                        for k in range(3):
                            p[k] += (clump_target[k] - p[k]) * w * t * 0.5
                    elif b == "relax":
                        nrm = g.get("normal") or [0.0, 1.0, 0.0]
                        target = [pts[0][k] + nrm[k] * g["seg_len"] * j for k in range(3)]
                        for k in range(3):
                            p[k] += (target[k] - p[k]) * w * 0.45

                if hit_any:
                    affected += 1
                    if preserve_length or b in ("cut", "lengthen", "shorten"):
                        _enforce_length(pts, g["seg_len"])

        st.dyn_pos = []
        st.dyn_prev = []
        return {
            "brush": b,
            "affected_strands": affected,
            "guide_count": len(st.guides),
            "undo_depth": len(st.undo_stack),
        }

    def undo_groom(self, attachment_id: str) -> dict[str, Any]:
        st = self.get(attachment_id)
        if not st.undo_stack:
            return {"ok": False, "error": "Nothing to undo"}
        st.redo_stack.append(copy.deepcopy(st.guides))
        st.guides = st.undo_stack.pop()
        st.dyn_pos = []
        st.dyn_prev = []
        return {"ok": True, "guide_count": len(st.guides), "undo_depth": len(st.undo_stack), "redo_depth": len(st.redo_stack)}

    def redo_groom(self, attachment_id: str) -> dict[str, Any]:
        st = self.get(attachment_id)
        if not st.redo_stack:
            return {"ok": False, "error": "Nothing to redo"}
        st.undo_stack.append(copy.deepcopy(st.guides))
        st.guides = st.redo_stack.pop()
        st.dyn_pos = []
        st.dyn_prev = []
        return {"ok": True, "guide_count": len(st.guides), "undo_depth": len(st.undo_stack), "redo_depth": len(st.redo_stack)}

    # ---- Styling + Children + Dynamics Evaluation ----

    def evaluate_frame(
        self,
        attachment_id: str,
        settings: dict[str, Any],
        modifiers: list[dict[str, Any]],
        target_frame: int,
        *,
        mesh_geom: dict[str, Any] | None = None,
        force_fields: list[dict[str, Any]] | None = None,
        colliders: list[list[float]] | None = None,
        quality: str = "viewport",
        camera_distance: float = 8.0,
    ) -> dict[str, Any]:
        st = self.ensure_guides(attachment_id, settings, mesh_geom)
        if not st.guides:
            return {"frame": target_frame, "system_type": "hair", "backend": "python", "strand_count": 0, "segments": [], "colors": []}

        dyn = settings.get("dynamics", {})
        styling = settings.get("styling", {})
        ch_cfg = settings.get("children", {})
        rend = settings.get("rendering", {})
        cache_cfg = settings.get("cache", {})

        # 1. Start from guide rest points
        guide_pts = [copy.deepcopy(g["pts"]) for g in st.guides]
        backend_used = "python"
        self_collision_stats = (None, None)

        # 2. Hair Dynamics (Rust Verlet/PBD solver!)
        if dyn.get("enabled", False):
            sc = len(guide_pts)
            pps = len(guide_pts[0])
            # Pad/trim uniformly if needed
            rest_flat: list[float] = []
            for pts in guide_pts:
                for j in range(pps):
                    p = pts[min(j, len(pts) - 1)]
                    rest_flat.extend([float(p[0]), float(p[1]), float(p[2])])

            if len(st.dyn_pos) != len(rest_flat) or target_frame <= 1 or target_frame < st.dyn_frame:
                st.dyn_pos = list(rest_flat)
                st.dyn_prev = list(rest_flat)
                st.dyn_frame = 1

            # Aggregate scene wind/force fields
            wx, wy, wz = 0.0, 0.0, 0.0
            w_inf = float(dyn.get("wind_influence", 1.0))
            f_inf = float(dyn.get("force_influence", 1.0))
            for ff in (force_fields or []):
                if not ff.get("enabled", True):
                    continue
                d = ff.get("direction") or [1.0, 0.0, 0.0]
                is_wind = ff.get("field_type") in ("wind", "vector")
                s = float(ff.get("strength", 5.0)) * (w_inf if ff.get("field_type") == "wind" else f_inf)
                if is_wind:
                    wx += float(d[0]) * s; wy += float(d[1]) * s; wz += float(d[2]) * s
                elif ff.get("field_type") == "turbulence":
                    wx += math.sin(target_frame * 0.35) * s * 0.6
                    wz += math.cos(target_frame * 0.27) * s * 0.6

            grav = dyn.get("gravity") or [0.0, -9.81, 0.0]
            gw = float(dyn.get("gravity_weight", 1.0))
            dt = 1.0 / max(12, int(cache_cfg.get("fps", 24)))
            coll_flat: list[float] = []
            coll_cnt = 0
            if dyn.get("collision_enabled", True):
                # Include source mesh bounding sphere as primary character collider
                if mesh_geom and mesh_geom.get("center") and mesh_geom.get("size"):
                    mc = mesh_geom["center"]
                    ms = mesh_geom["size"]
                    mr = min(ms[0], ms[1], ms[2]) * 0.45
                    if mr > 0.02:
                        coll_flat.extend([float(mc[0]), float(mc[1]), float(mc[2]), float(mr)])
                        coll_cnt += 1
                for c in (colliders or []):
                    if len(c) >= 4:
                        coll_flat.extend([float(c[0]), float(c[1]), float(c[2]), float(c[3])])
                        coll_cnt += 1

            steps_to_run = max(1, min(20, target_frame - st.dyn_frame if target_frame > st.dyn_frame else 1))
            for _ in range(steps_to_run):
                st.dyn_pos, st.dyn_prev, backend_used = hair_step_dynamics_native(
                    st.dyn_pos, st.dyn_prev, rest_flat, sc, pps,
                    dt=dt,
                    substeps=int(dyn.get("substeps", 3)),
                    gravity=(float(grav[0]) * gw, float(grav[1]) * gw, float(grav[2]) * gw),
                    wind=(wx, wy, wz),
                    stiffness=float(dyn.get("bending_stiffness", 0.65)),
                    damping=float(dyn.get("damping", 0.12)),
                    drag=float(dyn.get("drag", 0.08)),
                    root_pin=max(0.0, float(dyn.get("root_pinning", 1.0)) * (float(dyn.get("pin_profile", 0.35)) / 0.35)),
                    colliders_flat=coll_flat,
                    collider_count=coll_cnt,
                    coll_thickness=float(dyn.get("collision_thickness", 0.03)),
                )
                if dyn.get("self_collision", False):
                    st.dyn_pos, _applied, self_stats, sback = hair_self_collide_native(
                        st.dyn_pos, sc, pps,
                        thickness=float(dyn.get("collision_thickness", 0.03)),
                        iterations=max(2, int(dyn.get("substeps", 3))),
                    )
                    if sback == "rust":
                        backend_used = "rust"
                    self_collision_stats = self_stats
            st.dyn_frame = target_frame

            # Unpack dynamic guide positions
            for s in range(sc):
                sb = s * pps * 3
                guide_pts[s] = [[st.dyn_pos[sb + j * 3], st.dyn_pos[sb + j * 3 + 1], st.dyn_pos[sb + j * 3 + 2]] for j in range(pps)]

        # 3. Generate Child Strands (none | simple | interpolated)
        ch_mode = str(ch_cfg.get("mode", "interpolated"))
        ch_per_guide = int(ch_cfg.get("render_count", 16) if quality == "render" else ch_cfg.get("viewport_count", 4))
        strand_limit = int(rend.get("render_strand_limit", 25000) if quality == "render" else rend.get("viewport_strand_limit", 2500))
        if quality == "viewport" and rend.get("lod_enabled", True) and camera_distance > float(rend.get("lod_distance", 20.0)):
            strand_limit = max(120, strand_limit // 3)
            ch_per_guide = max(1, ch_per_guide // 2)

        all_strands: list[list[list[float]]] = []
        rng = _DetRng(int(settings.get("generation", {}).get("seed", 101)) + 7919)

        if ch_mode == "none" or ch_per_guide <= 0:
            all_strands = guide_pts[:strand_limit]
        else:
            ch_rad = max(0.002, float(ch_cfg.get("radius", 0.06)))
            ch_clump = max(0.0, min(1.0, float(ch_cfg.get("clumping", 0.35))))
            ch_rough = max(0.0, float(ch_cfg.get("roughness", 0.04)))
            ch_len_var = max(0.0, min(0.5, float(ch_cfg.get("length_variation", 0.1))))
            kink_amp = float(ch_cfg.get("kink_amplitude", 0.0))
            kink_freq = float(ch_cfg.get("kink_frequency", 2.0))
            clump_shape = float(ch_cfg.get("clump_shape", 0.0))
            ch_var = max(0.0, float(ch_cfg.get("variation", 0.15)))
            iq = str(settings.get("generation", {}).get("interpolation_quality", "medium"))
            # Interpolation quality controls how many neighbour guides a child blends between.
            nb_limit = {"low": 8, "medium": 24, "high": 64}.get(iq, 24)

            for gi, gpts in enumerate(guide_pts):
                if len(all_strands) >= strand_limit:
                    break
                all_strands.append(gpts)
                # Find nearest neighbor guide for interpolated mode
                nb_pts = None
                if ch_mode == "interpolated" and len(guide_pts) > 1:
                    best_d = 1e9
                    gr = gpts[0]
                    # Sample subset for speed on large guide sets
                    step_n = max(1, len(guide_pts) // max(1, nb_limit))
                    for oi in range(0, len(guide_pts), step_n):
                        if oi == gi:
                            continue
                        d = math.dist(gr, guide_pts[oi][0])
                        if d < best_d:
                            best_d, nb_pts = d, guide_pts[oi]

                for ci in range(ch_per_guide):
                    if len(all_strands) >= strand_limit:
                        break
                    ang = rng.f01() * math.tau
                    rr = ch_rad * math.sqrt(rng.f01()) * (1.0 + rng.range(-ch_var, ch_var))
                    ox, oy, oz = math.cos(ang) * rr, rng.range(-0.3, 0.3) * rr, math.sin(ang) * rr
                    blend = rng.range(0.15, 0.55) if (ch_mode == "interpolated" and nb_pts is not None) else 0.0
                    l_scale = 1.0 + rng.range(-ch_len_var, ch_len_var)
                    cpts: list[list[float]] = []
                    n_pts = len(gpts)
                    for j in range(n_pts):
                        t = j / max(1, n_pts - 1)
                        gp = gpts[j]
                        if blend > 0.0 and nb_pts is not None:
                            np_j = nb_pts[min(j, len(nb_pts) - 1)]
                            bx = gp[0] * (1.0 - blend) + np_j[0] * blend
                            by = gp[1] * (1.0 - blend) + np_j[1] * blend
                            bz = gp[2] * (1.0 - blend) + np_j[2] * blend
                        else:
                            bx, by, bz = gp[0], gp[1], gp[2]
                        # Clump child offset toward parent tip
                        clump_f = 1.0 - ch_clump * (t ** max(0.2, 1.3 + clump_shape))
                        px = bx + ox * clump_f
                        py = by + oy * clump_f
                        pz = bz + oz * clump_f
                        if j > 0:
                            # Apply length variation relative to root
                            px = cpts[0][0] + (px - cpts[0][0]) * l_scale
                            py = cpts[0][1] + (py - cpts[0][1]) * l_scale
                            pz = cpts[0][2] + (pz - cpts[0][2]) * l_scale
                            if ch_rough > 0.0:
                                px += rng.range(-ch_rough, ch_rough) * t * 0.15
                                py += rng.range(-ch_rough, ch_rough) * t * 0.15
                                pz += rng.range(-ch_rough, ch_rough) * t * 0.15
                            if kink_amp > 0.0:
                                ph = t * kink_freq * math.tau + ci
                                px += math.sin(ph) * kink_amp * t
                                pz += math.cos(ph) * kink_amp * t
                        cpts.append([px, py, pz])
                    all_strands.append(cpts)

        # Styling clump: pull strands toward their nearest guide, stronger toward the tip.
        style_clump = max(0.0, min(1.0, float(styling.get("clumping", 0.0))))
        clump_var = max(0.0, float(styling.get("clump_variation", 0.0)))
        if style_clump > 0.0 and guide_pts:
            for si, spts in enumerate(all_strands):
                if not spts:
                    continue
                root = spts[0]
                best = None
                best_d = 1e18
                for gpts in guide_pts:
                    d = math.dist(root, gpts[0])
                    if d < best_d:
                        best_d, best = d, gpts
                if best is None or best_d < 1e-8:
                    continue
                var = 1.0 + ((((si * 2246822519) & 0xFF) / 255.0) - 0.5) * 2.0 * clump_var
                amt = max(0.0, min(1.0, style_clump * var))
                n_pts = len(spts)
                for j in range(1, n_pts):
                    t = j / max(1, n_pts - 1)
                    gp = best[min(j, len(best) - 1)]
                    w = amt * t
                    spts[j][0] += (gp[0] - spts[j][0]) * w
                    spts[j][1] += (gp[1] - spts[j][1]) * w
                    spts[j][2] += (gp[2] - spts[j][2]) * w

        # 4. Non-destructive Styling & Ordered Modifier Stack
        curl_s = float(styling.get("curl", 0.0))
        wave_s = float(styling.get("wave", 0.0))
        kink_s = float(styling.get("kink", 0.0))
        spiral_s = float(styling.get("spiral", 0.0))
        frizz_s = float(styling.get("frizz", 0.0))
        rough_s = float(styling.get("roughness", 0.0))
        fly_s = float(styling.get("flyaways", 0.0))

        # Fold enabled ordered modifiers on top
        active_mods = [m for m in (modifiers or []) if m.get("enabled", True)]
        for si, spts in enumerate(all_strands):
            n_pts = len(spts)
            if n_pts < 2:
                continue
            is_flyaway = fly_s > 0.0 and ((si * 2654435761) & 0xFF) / 255.0 < fly_s * 0.25
            for j in range(1, n_pts):
                t = j / max(1, n_pts - 1)
                p = spts[j]
                if curl_s > 0.0:
                    ph = t * 10.0 + si * 0.7
                    p[0] += math.cos(ph) * curl_s * 0.04 * t
                    p[2] += math.sin(ph) * curl_s * 0.04 * t
                if wave_s > 0.0:
                    p[0] += math.sin(t * 7.5 + si * 0.2) * wave_s * 0.05 * t
                if kink_s > 0.0:
                    p[2] += (1.0 if (j % 2 == 0) else -1.0) * kink_s * 0.03 * t
                if spiral_s > 0.0:
                    ph = t * 16.0 + si
                    p[0] += math.cos(ph) * spiral_s * 0.03 * (t * t)
                    p[2] += math.sin(ph) * spiral_s * 0.03 * (t * t)
                if rough_s > 0.0:
                    p[0] += math.sin(si * 5.3 + j * 2.7) * rough_s * 0.02 * t
                    p[1] += math.cos(si * 3.9 + j * 3.3) * rough_s * 0.02 * t
                    p[2] += math.sin(si * 8.1 + j * 1.9) * rough_s * 0.02 * t
                if frizz_s > 0.0:
                    p[0] += math.sin(si * 13.7 + j * 4.1) * frizz_s * 0.025 * t
                    p[1] += math.cos(si * 7.3 + j * 5.9) * frizz_s * 0.025 * t
                    p[2] += math.sin(si * 19.1 + j * 3.7) * frizz_s * 0.025 * t
                if is_flyaway:
                    p[0] += math.sin(si * 3.1) * 0.06 * t
                    p[2] += math.cos(si * 2.7) * 0.06 * t
                for mod in active_mods:
                    ms = float(mod.get("strength", 0.1))
                    mf = float(mod.get("frequency", 2.0))
                    mt = mod.get("type", "")
                    if mt == "curl":
                        ph = t * mf * 4.0 + si
                        p[0] += math.cos(ph) * ms * 0.03 * t
                        p[2] += math.sin(ph) * ms * 0.03 * t
                    elif mt == "wave":
                        p[0] += math.sin(t * mf * 3.0 + si * 0.3) * ms * 0.04 * t
                    elif mt == "frizz":
                        p[0] += math.sin(si * 11.3 + j * mf * 2.0) * ms * 0.02 * t
                        p[2] += math.cos(si * 17.9 + j * mf * 2.0) * ms * 0.02 * t
                    elif mt == "kink":
                        p[2] += (1.0 if (j % 2 == 0) else -1.0) * ms * 0.03 * t
                    elif mt == "spiral":
                        ph = t * mf * 8.0 + si
                        p[0] += math.cos(ph) * ms * 0.03 * (t * t)
                        p[2] += math.sin(ph) * ms * 0.03 * (t * t)
                    elif mt == "roughness":
                        p[0] += math.sin(si * 5.3 + j * mf) * ms * 0.02 * t
                        p[2] += math.cos(si * 8.1 + j * mf) * ms * 0.02 * t
                    elif mt == "flyaways":
                        if ((si * 2654435761) & 0xFF) / 255.0 < min(1.0, ms):
                            p[0] += math.sin(si * 3.1) * 0.06 * t
                            p[2] += math.cos(si * 2.7) * 0.06 * t
                    elif mt == "length_variation":
                        root = spts[0]
                        scale = 1.0 + ((((si * 1103515245) & 0xFF) / 255.0) - 0.5) * 2.0 * ms
                        p[0] = root[0] + (p[0] - root[0]) * scale
                        p[1] = root[1] + (p[1] - root[1]) * scale
                        p[2] = root[2] + (p[2] - root[2]) * scale
                    elif mt == "direction_variation":
                        p[0] += math.sin(si * 1.7) * ms * 0.08 * t
                        p[2] += math.cos(si * 2.3) * ms * 0.08 * t
                    elif mt == "clump":
                        if guide_pts:
                            gp = guide_pts[si % len(guide_pts)]
                            tgt = gp[min(j, len(gp) - 1)]
                            p[0] += (tgt[0] - p[0]) * ms * t
                            p[1] += (tgt[1] - p[1]) * ms * t
                            p[2] += (tgt[2] - p[2]) * ms * t

        # 5. Pack flat LineSegments + Root-to-Tip vertex colors for fast Three.js rendering
        rc = _hex_to_rgb(rend.get("root_color", "#2a1b12"))
        tc = _hex_to_rgb(rend.get("tip_color", "#6b4428"))
        cvar = max(0.0, min(0.6, float(rend.get("color_variation", 0.12))))
        seg_positions: list[float] = []
        seg_colors: list[float] = []
        strand_points: list[float] = []
        strand_offsets: list[int] = [0]
        strand_widths: list[float] = []
        root_th = max(0.0001, float(styling.get("root_thickness", 0.012)))
        tip_th = max(0.00005, float(styling.get("tip_thickness", 0.002)))
        thick_scale = max(0.0, float(rend.get("thickness_scale", 1.0)))
        taper = styling.get("taper_curve") or []
        gen_cfg = settings.get("generation", {})
        thick_mask_name = str(gen_cfg.get("thickness_mask_name", "") or "")
        masks = (mesh_geom or {}).get("masks") or {}
        thick_mask = list(masks.get(thick_mask_name) or []) if thick_mask_name and isinstance(masks, dict) else []

        def _taper_at(t: float) -> float:
            if not taper:
                return 1.0
            pts = sorted(taper, key=lambda x: float(x.get("t", 0.0)))
            if t <= float(pts[0].get("t", 0.0)):
                return float(pts[0].get("v", 1.0))
            if t >= float(pts[-1].get("t", 1.0)):
                return float(pts[-1].get("v", 1.0))
            for i in range(len(pts) - 1):
                t0, t1 = float(pts[i].get("t", 0.0)), float(pts[i + 1].get("t", 1.0))
                if t0 <= t <= t1:
                    u = (t - t0) / max(1e-5, t1 - t0)
                    return float(pts[i].get("v", 1.0)) + (float(pts[i + 1].get("v", 1.0)) - float(pts[i].get("v", 1.0))) * u
            return 1.0

        taper0 = _taper_at(0.0) or 1.0

        for si, spts in enumerate(all_strands):
            n_pts = len(spts)
            jitter = (((si * 1103515245 + 12345) & 0xFF) / 255.0 - 0.5) * 2.0 * cvar
            mask_mul = 1.0
            if thick_mask:
                mask_mul = max(0.0, float(thick_mask[si % len(thick_mask)]))
            for j in range(n_pts):
                t = j / max(1, n_pts - 1)
                width = (root_th + (tip_th - root_th) * t) * (_taper_at(t) / taper0) * thick_scale * mask_mul
                for mod in active_mods:
                    if mod.get("type") == "taper":
                        width *= max(0.0, 1.0 - float(mod.get("strength", 0.5)) * t)
                p = spts[j]
                strand_points.extend([round(p[0], 4), round(p[1], 4), round(p[2], 4)])
                strand_widths.append(round(max(0.0, width), 5))
            strand_offsets.append(len(strand_points) // 3)
            for j in range(n_pts - 1):
                a, b = spts[j], spts[j + 1]
                t0 = j / max(1, n_pts - 1)
                t1 = (j + 1) / max(1, n_pts - 1)
                seg_positions.extend([
                    round(a[0], 4), round(a[1], 4), round(a[2], 4),
                    round(b[0], 4), round(b[1], 4), round(b[2], 4),
                ])
                c0 = [min(1.0, max(0.0, rc[k] + (tc[k] - rc[k]) * t0 + jitter)) for k in range(3)]
                c1 = [min(1.0, max(0.0, rc[k] + (tc[k] - rc[k]) * t1 + jitter)) for k in range(3)]
                seg_colors.extend([
                    round(c0[0], 3), round(c0[1], 3), round(c0[2], 3),
                    round(c1[0], 3), round(c1[1], 3), round(c1[2], 3),
                ])

        return {
            "frame": target_frame,
            "system_type": "hair",
            "backend": backend_used,
            "guide_count": len(st.guides),
            "strand_count": len(all_strands),
            "segments": seg_positions,
            "colors": seg_colors,
            "root_thickness": root_th,
            "tip_thickness": tip_th,
            "thickness_scale": thick_scale,
            "strand_points": strand_points,
            "strand_offsets": strand_offsets,
            "strand_widths": strand_widths,
            "viewport_quality": str(rend.get("viewport_quality", "medium")),
            "render_quality": str(rend.get("render_quality", "high")),
            "quality": quality,
            "material_ref": str(rend.get("material_ref", "") or ""),
            "self_collision": bool(dyn.get("self_collision", False)),
            "self_collision_min_before": self_collision_stats[0],
            "self_collision_min_after": self_collision_stats[1],
            "roughness": float(rend.get("roughness", 0.45)),
            "scattering": float(rend.get("scattering", 0.35)),
            "undo_depth": len(st.undo_stack),
        }


HAIR = HairManager()
