"""Python ctypes bridge to rust/ethri-native (libethri_native.{so,dylib,dll}) with pure-Python fallback.

Original MIT code. Keeps heavy spatial loops (crowd placement/avoidance, PCG sampling/filtering)
in native Rust when compiled, while staying 100% functional on platforms without a built binary.
"""
from __future__ import annotations

import ctypes
import math
import platform
from pathlib import Path
from typing import Sequence

_LIB = None
_TRIED = False


def _load_lib():
    global _LIB, _TRIED
    if _TRIED:
        return _LIB
    _TRIED = True
    base = Path(__file__).resolve().parent / "native"
    sys_name = platform.system().lower()
    candidates = []
    if sys_name == "windows":
        candidates = ["ethri_native.dll", "libethri_native.dll"]
    elif sys_name == "darwin":
        candidates = ["libethri_native.dylib"]
    else:
        candidates = ["libethri_native.so"]
    for name in candidates:
        p = base / name
        if p.is_file():
            try:
                lib = ctypes.CDLL(str(p))
                lib.ethri_crowd_generate.argtypes = [
                    ctypes.c_uint64, ctypes.c_uint32, ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                ]
                lib.ethri_crowd_generate.restype = ctypes.c_uint32

                lib.ethri_crowd_step.argtypes = [
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                ]
                lib.ethri_crowd_step.restype = None

                lib.ethri_pcg_sample.argtypes = [
                    ctypes.c_uint64,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                ]
                lib.ethri_pcg_sample.restype = ctypes.c_uint32
                lib.ethri_particles_step_emitter.argtypes = [
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_uint32, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                    ctypes.c_uint64,
                    ctypes.POINTER(ctypes.c_uint32), ctypes.c_uint32,
                ]
                lib.ethri_particles_step_emitter.restype = ctypes.c_uint32
                lib.ethri_hair_step_dynamics.argtypes = [
                    ctypes.POINTER(ctypes.c_float), ctypes.POINTER(ctypes.c_float), ctypes.POINTER(ctypes.c_float),
                    ctypes.c_uint32, ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_uint32,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ctypes.POINTER(ctypes.c_float), ctypes.c_uint32, ctypes.c_float,
                ]
                lib.ethri_hair_step_dynamics.restype = ctypes.c_uint32
                if hasattr(lib, "ethri_particles_interact"):
                    lib.ethri_particles_interact.argtypes = [
                        ctypes.POINTER(ctypes.c_float), ctypes.c_uint32,
                        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
                    ]
                    lib.ethri_particles_interact.restype = ctypes.c_uint32
                if hasattr(lib, "ethri_hair_self_collide"):
                    lib.ethri_hair_self_collide.argtypes = [
                        ctypes.POINTER(ctypes.c_float), ctypes.c_uint32, ctypes.c_uint32,
                        ctypes.c_float, ctypes.c_uint32, ctypes.POINTER(ctypes.c_float),
                    ]
                    lib.ethri_hair_self_collide.restype = ctypes.c_uint32
                _LIB = lib
                return _LIB
            except OSError:
                continue
    return None


def is_rust_available() -> bool:
    return _load_lib() is not None


class _SplitMix64:
    def __init__(self, seed: int) -> None:
        self.state = (int(seed) ^ 0x9E3779B97F4A7C15) & 0xFFFFFFFFFFFFFFFF

    def next_u64(self) -> int:
        self.state = (self.state + 0x9E3779B97F4A7C15) & 0xFFFFFFFFFFFFFFFF
        z = self.state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & 0xFFFFFFFFFFFFFFFF
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & 0xFFFFFFFFFFFFFFFF
        return z ^ (z >> 31)

    def next_f32(self) -> float:
        return (self.next_u64() >> 40) / 16777216.0

    def rng(self, lo: float, hi: float) -> float:
        return lo + (hi - lo) * self.next_f32()


def crowd_generate_native(
    *,
    seed: int,
    target_count: int,
    shape: int,
    center_x: float,
    center_z: float,
    half_x: float,
    half_z: float,
    spacing: float,
    scale_min: float,
    scale_max: float,
    variant_count: int,
    spline_flat: Sequence[float] = (),
) -> tuple[list[float], str]:
    """Return (flat [x,z,yaw,scale,variant,speed,phase,...], 'rust'|'python')."""
    want = max(0, min(int(target_count), 10000))
    if want == 0:
        return [], "rust" if is_rust_available() else "python"

    lib = _load_lib()
    if lib is not None:
        out_arr = (ctypes.c_float * (want * 7))()
        pts_len = len(spline_flat)
        pts_arr = (ctypes.c_float * pts_len)(*spline_flat) if pts_len >= 4 else None
        placed = lib.ethri_crowd_generate(
            ctypes.c_uint64(seed & 0xFFFFFFFFFFFFFFFF),
            ctypes.c_uint32(want),
            ctypes.c_uint32(shape),
            ctypes.c_float(center_x), ctypes.c_float(center_z),
            ctypes.c_float(half_x), ctypes.c_float(half_z),
            ctypes.c_float(spacing), ctypes.c_float(scale_min), ctypes.c_float(scale_max),
            ctypes.c_uint32(max(1, variant_count)),
            pts_arr, ctypes.c_uint32(pts_len),
            out_arr, ctypes.c_uint32(want),
        )
        return [float(out_arr[i]) for i in range(int(placed) * 7)], "rust"

    # Pure Python fallback
    rng = _SplitMix64(seed)
    sp = max(0.1, float(spacing))
    sp2 = sp * sp
    inv_cell = 1.0 / max(0.5, sp)
    grid: dict[tuple[int, int], list[tuple[float, float]]] = {}
    out: list[float] = []
    variants = max(1, int(variant_count))
    s_lo = max(0.1, min(scale_min, scale_max))
    s_hi = max(s_lo, max(scale_min, scale_max))
    for _ in range(max(200, want * 12)):
        if len(out) // 7 >= want:
            break
        if shape == 1:
            r = max(0.5, half_x) * math.sqrt(rng.next_f32())
            a = rng.next_f32() * math.tau
            x, z = center_x + r * math.cos(a), center_z + r * math.sin(a)
        elif shape == 2 and len(spline_flat) >= 4:
            segs = (len(spline_flat) // 2) - 1
            seg = rng.next_u64() % segs
            t = rng.next_f32()
            x0, z0 = spline_flat[seg * 2], spline_flat[seg * 2 + 1]
            x1, z1 = spline_flat[(seg + 1) * 2], spline_flat[(seg + 1) * 2 + 1]
            dx, dz = x1 - x0, z1 - z0
            ln = max(1e-4, math.hypot(dx, dz))
            off = rng.rng(-max(0.5, half_z), max(0.5, half_z))
            x, z = x0 + dx * t + (-dz / ln) * off, z0 + dz * t + (dx / ln) * off
        else:
            x = center_x + rng.rng(-max(0.5, half_x), max(0.5, half_x))
            z = center_z + rng.rng(-max(0.5, half_z), max(0.5, half_z))
        cx, cz = math.floor(x * inv_cell), math.floor(z * inv_cell)
        ok = True
        for ix in range(cx - 1, cx + 2):
            for iz in range(cz - 1, cz + 2):
                for ox, oz in grid.get((ix, iz), ()):
                    if (x - ox) ** 2 + (z - oz) ** 2 < sp2:
                        ok = False
                        break
                if not ok:
                    break
            if not ok:
                break
        if not ok:
            continue
        grid.setdefault((cx, cz), []).append((x, z))
        out.extend([
            x, z,
            rng.next_f32() * math.tau,
            rng.rng(s_lo, s_hi),
            float(rng.next_u64() % variants),
            rng.rng(0.75, 1.55),
            rng.next_f32() * math.tau,
        ])
    return out, "python"


def crowd_step_native(
    flat_state: list[float],
    *,
    dt: float,
    center_x: float,
    center_z: float,
    half_x: float,
    half_z: float,
    avoid_radius: float = 1.2,
    wander_strength: float = 0.85,
) -> tuple[list[float], str]:
    n = len(flat_state) // 7
    if n == 0 or dt <= 0:
        return list(flat_state), "rust" if is_rust_available() else "python"
    lib = _load_lib()
    if lib is not None:
        arr = (ctypes.c_float * (n * 7))(*flat_state[: n * 7])
        lib.ethri_crowd_step(
            arr, ctypes.c_uint32(n), ctypes.c_float(dt),
            ctypes.c_float(center_x), ctypes.c_float(center_z),
            ctypes.c_float(half_x), ctypes.c_float(half_z),
            ctypes.c_float(avoid_radius), ctypes.c_float(wander_strength),
        )
        return [float(arr[i]) for i in range(n * 7)], "rust"
    # Pure Python fallback
    buf = list(flat_state)
    r = max(0.25, avoid_radius)
    r2 = r * r
    inv_cell = 1.0 / max(0.5, r)
    grid: dict[tuple[int, int], list[int]] = {}
    for i in range(n):
        grid.setdefault((math.floor(buf[i * 7] * inv_cell), math.floor(buf[i * 7 + 1] * inv_cell)), []).append(i)
    nxt = [0.0] * (n * 3)
    hx, hz = max(1.0, half_x), max(1.0, half_z)
    for i in range(n):
        b = i * 7
        x, z, yaw, speed = buf[b], buf[b + 1], buf[b + 2], buf[b + 5]
        phase = buf[b + 6] + dt * 1.4
        buf[b + 6] = phase
        yaw += math.sin(phase * 0.73 + i * 0.37) * wander_strength * dt
        vx, vz = math.sin(yaw) * speed, math.cos(yaw) * speed
        cx, cz = math.floor(x * inv_cell), math.floor(z * inv_cell)
        for ix in range(cx - 1, cx + 2):
            for iz in range(cz - 1, cz + 2):
                for j in grid.get((ix, iz), ()):
                    if j == i:
                        continue
                    dx, dz = x - buf[j * 7], z - buf[j * 7 + 1]
                    d2 = dx * dx + dz * dz
                    if 1e-6 < d2 < r2:
                        d = math.sqrt(d2)
                        push = ((r - d) / r) * 2.4
                        vx += (dx / d) * push
                        vz += (dz / d) * push
        lx, lz = x - center_x, z - center_z
        if lx > hx: vx -= (lx - hx) * 2.0
        if lx < -hx: vx -= (lx + hx) * 2.0
        if lz > hz: vz -= (lz - hz) * 2.0
        if lz < -hz: vz -= (lz + hz) * 2.0
        if math.hypot(vx, vz) > 0.05:
            yaw = math.atan2(vx, vz)
        nxt[i * 3], nxt[i * 3 + 1], nxt[i * 3 + 2] = x + vx * dt, z + vz * dt, yaw
    for i in range(n):
        buf[i * 7], buf[i * 7 + 1], buf[i * 7 + 2] = nxt[i * 3], nxt[i * 3 + 1], nxt[i * 3 + 2]
    return buf, "python"


def pcg_sample_native(
    *,
    seed: int,
    center_x: float,
    center_z: float,
    half_x: float,
    half_z: float,
    spacing: float,
    jitter: float,
    noise_scale: float,
    noise_threshold: float,
    min_height: float,
    max_height: float,
    max_slope_deg: float,
    scale_min: float,
    scale_max: float,
    heightmap: Sequence[float] = (),
    grid_n: int = 0,
    hm_bounds: tuple[float, float, float, float] = (-50.0, 50.0, -50.0, 50.0),
    exclusions: Sequence[tuple[float, float, float]] = (),
    weights: Sequence[float] = (1.0,),
    max_points: int = 8000,
) -> tuple[list[float], str]:
    """Return (flat [x,y,z,yaw,scale,asset_idx,...], 'rust'|'python')."""
    max_n = max(1, min(int(max_points), 20000))
    lib = _load_lib()
    if lib is not None:
        out_arr = (ctypes.c_float * (max_n * 6))()
        hm_arr = (ctypes.c_float * len(heightmap))(*heightmap) if (grid_n >= 2 and len(heightmap) >= grid_n * grid_n) else None
        excl_flat = [v for e in exclusions for v in e]
        excl_arr = (ctypes.c_float * len(excl_flat))(*excl_flat) if excl_flat else None
        w_arr = (ctypes.c_float * len(weights))(*weights) if weights else None
        cnt = lib.ethri_pcg_sample(
            ctypes.c_uint64(seed & 0xFFFFFFFFFFFFFFFF),
            ctypes.c_float(center_x), ctypes.c_float(center_z),
            ctypes.c_float(half_x), ctypes.c_float(half_z),
            ctypes.c_float(spacing), ctypes.c_float(jitter),
            ctypes.c_float(noise_scale), ctypes.c_float(noise_threshold),
            ctypes.c_float(min_height), ctypes.c_float(max_height), ctypes.c_float(max_slope_deg),
            ctypes.c_float(scale_min), ctypes.c_float(scale_max),
            hm_arr, ctypes.c_uint32(grid_n if hm_arr is not None else 0),
            ctypes.c_float(hm_bounds[0]), ctypes.c_float(hm_bounds[1]),
            ctypes.c_float(hm_bounds[2]), ctypes.c_float(hm_bounds[3]),
            excl_arr, ctypes.c_uint32(len(exclusions)),
            w_arr, ctypes.c_uint32(len(weights)),
            out_arr, ctypes.c_uint32(max_n),
        )
        return [float(out_arr[i]) for i in range(int(cnt) * 6)], "rust"

    # Pure Python fallback
    rng = _SplitMix64(seed)
    step = max(0.5, float(spacing))
    jit = max(0.0, min(0.95, float(jitter))) * step * 0.5
    nx = max(1, math.ceil((half_x * 2.0) / step))
    nz = max(1, math.ceil((half_z * 2.0) / step))
    x0, z0 = center_x - half_x, center_z - half_z
    total_w = sum(max(0.0, float(w)) for w in weights)
    out: list[float] = []
    for ix in range(nx):
        for iz in range(nz):
            if len(out) // 6 >= max_n:
                return out, "python"
            wx = x0 + (ix + 0.5) * step + rng.rng(-jit, jit)
            wz = z0 + (iz + 0.5) * step + rng.rng(-jit, jit)
            wy = 0.0
            if wy < min_height or wy > max_height:
                continue
            if any((wx - ex) ** 2 + (wz - ez) ** 2 < er * er for ex, ez, er in exclusions):
                continue
            pick = 0
            if total_w > 0:
                r = rng.next_f32() * total_w
                for ai, w in enumerate(weights):
                    r -= max(0.0, float(w))
                    if r <= 0:
                        pick = ai
                        break
            out.extend([wx, wy, wz, rng.next_f32() * math.tau, rng.rng(min(scale_min, scale_max), max(scale_min, scale_max)), float(pick)])
    return out, "python"


def particles_step_emitter_native(
    state_flat: list[float],
    count: int,
    *,
    dt: float,
    substeps: int,
    gravity: tuple[float, float, float],
    mass: float,
    drag: float,
    damping: float,
    brownian: float,
    ground_enabled: bool,
    ground_y: float,
    bounce: float,
    friction: float,
    stickiness: float,
    coll_rand: float,
    die_on_hit: bool,
    fields_flat: Sequence[float] = (),
    field_count: int = 0,
    colliders_flat: Sequence[float] = (),
    collider_count: int = 0,
    step_seed: int = 1,
) -> tuple[list[float], list[int], str]:
    """Step Newtonian emitter particles in Rust (with pure-Python fallback)."""
    if count <= 0:
        return [], [], "rust" if is_rust_available() else "python"
    lib = _load_lib()
    if lib is not None and hasattr(lib, "ethri_particles_step_emitter"):
        st_arr = (ctypes.c_float * (count * 10))(*state_flat[: count * 10])
        f_arr = (ctypes.c_float * len(fields_flat))(*fields_flat) if (field_count > 0 and fields_flat) else None
        c_arr = (ctypes.c_float * len(colliders_flat))(*colliders_flat) if (collider_count > 0 and colliders_flat) else None
        max_hits = min(count, 2048)
        h_arr = (ctypes.c_uint32 * max_hits)()
        nhits = lib.ethri_particles_step_emitter(
            st_arr, ctypes.c_uint32(count),
            ctypes.c_float(dt), ctypes.c_uint32(max(1, min(16, substeps))),
            ctypes.c_float(gravity[0]), ctypes.c_float(gravity[1]), ctypes.c_float(gravity[2]),
            ctypes.c_float(mass), ctypes.c_float(drag), ctypes.c_float(damping), ctypes.c_float(brownian),
            ctypes.c_uint32(1 if ground_enabled else 0), ctypes.c_float(ground_y),
            ctypes.c_float(bounce), ctypes.c_float(friction), ctypes.c_float(stickiness),
            ctypes.c_float(coll_rand), ctypes.c_uint32(1 if die_on_hit else 0),
            f_arr, ctypes.c_uint32(field_count if f_arr is not None else 0),
            c_arr, ctypes.c_uint32(collider_count if c_arr is not None else 0),
            ctypes.c_uint64(step_seed & 0xFFFFFFFFFFFFFFFF),
            h_arr, ctypes.c_uint32(max_hits),
        )
        return [float(st_arr[i]) for i in range(count * 10)], [int(h_arr[i]) for i in range(int(nhits))], "rust"

    # Pure Python fallback
    buf = list(state_flat[: count * 10])
    subs = max(1, min(16, int(substeps)))
    sub_dt = dt / subs
    inv_mass = 1.0 / max(0.01, mass)
    damp_f = (1.0 - max(0.0, min(0.99, damping))) ** (1.0 / subs)
    hits: list[int] = []
    for i in range(count):
        b = i * 10
        if buf[b + 9] < 0.5:
            continue
        px, py, pz = buf[b], buf[b + 1], buf[b + 2]
        vx, vy, vz = buf[b + 3], buf[b + 4], buf[b + 5]
        age, max_age = buf[b + 6], buf[b + 7]
        rng = _SplitMix64((int(abs(buf[b + 8]) * 1e6) ^ step_seed ^ (i * 0x9E3779B97F4A7C15)) & 0xFFFFFFFFFFFFFFFF)
        collided = False
        alive = True
        for _ in range(subs):
            ax, ay, az = gravity[0], gravity[1], gravity[2]
            for f in range(field_count):
                fb = f * 12
                ft = int(fields_flat[fb])
                fx, fy, fz = fields_flat[fb + 1], fields_flat[fb + 2], fields_flat[fb + 3]
                dx, dy, dz = fields_flat[fb + 4], fields_flat[fb + 5], fields_flat[fb + 6]
                strength = fields_flat[fb + 7] * fields_flat[fb + 11]
                falloff = max(0.0, fields_flat[fb + 8])
                rad = max(0.01, fields_flat[fb + 9])
                rx, ry, rz = px - fx, py - fy, pz - fz
                dist = math.sqrt(rx * rx + ry * ry + rz * rz)
                if dist > rad:
                    continue
                atten = ((1.0 - dist / rad) ** falloff) if falloff > 0 else 1.0
                s = strength * atten * inv_mass
                if ft in (0, 6):
                    ax += dx * s; ay += dy * s; az += dz * s
                elif ft == 1:
                    ax += rng.rng(-1.0, 1.0) * s; ay += rng.rng(-1.0, 1.0) * s; az += rng.rng(-1.0, 1.0) * s
                elif ft == 2:
                    tl = max(1e-4, math.hypot(-rz, rx))
                    ax += (-rz / tl) * s; az += (rx / tl) * s
                elif ft == 3:
                    il = 1.0 / max(0.05, dist)
                    ax -= rx * il * s; ay -= ry * il * s; az -= rz * il * s
                elif ft == 4:
                    il = 1.0 / max(0.05, dist)
                    ax += rx * il * s; ay += ry * il * s; az += rz * il * s
                elif ft == 5:
                    ax -= vx * abs(s); ay -= vy * abs(s); az -= vz * abs(s)
            if drag > 0:
                ax -= vx * drag * inv_mass; ay -= vy * drag * inv_mass; az -= vz * drag * inv_mass
            if brownian > 0:
                br = brownian * inv_mass
                ax += rng.rng(-br, br); ay += rng.rng(-br, br); az += rng.rng(-br, br)
            vx = (vx + ax * sub_dt) * damp_f
            vy = (vy + ay * sub_dt) * damp_f
            vz = (vz + az * sub_dt) * damp_f
            px += vx * sub_dt; py += vy * sub_dt; pz += vz * sub_dt
            if ground_enabled and py < ground_y:
                py = ground_y
                if vy < 0:
                    collided = True
                    if die_on_hit:
                        alive = False; break
                    keep = (1.0 - max(0.0, min(1.0, friction))) * (1.0 - max(0.0, min(1.0, stickiness)))
                    vx *= keep; vz *= keep
                    vy = -vy * max(0.0, min(1.0, bounce)) * (1.0 - max(0.0, min(1.0, stickiness)))
            if not alive:
                break
        age += 1.0
        if age >= max_age:
            alive = False
        buf[b:b + 10] = [px, py, pz, vx, vy, vz, age, max_age, buf[b + 8], 1.0 if alive else 0.0]
        if collided:
            hits.append(i)
    return buf, hits, "python"


def hair_step_dynamics_native(
    pos_flat: list[float],
    prev_flat: list[float],
    rest_flat: list[float],
    strand_count: int,
    pts_per_strand: int,
    *,
    dt: float,
    substeps: int,
    gravity: tuple[float, float, float],
    wind: tuple[float, float, float],
    stiffness: float,
    damping: float,
    drag: float,
    root_pin: float,
    colliders_flat: Sequence[float] = (),
    collider_count: int = 0,
    coll_thickness: float = 0.03,
) -> tuple[list[float], list[float], str]:
    """Step Verlet/PBD hair dynamics in Rust (with pure-Python fallback)."""
    total = strand_count * pts_per_strand * 3
    if total <= 0:
        return [], [], "rust" if is_rust_available() else "python"
    lib = _load_lib()
    if lib is not None and hasattr(lib, "ethri_hair_step_dynamics"):
        p_arr = (ctypes.c_float * total)(*pos_flat[:total])
        pr_arr = (ctypes.c_float * total)(*prev_flat[:total])
        r_arr = (ctypes.c_float * total)(*rest_flat[:total])
        c_arr = (ctypes.c_float * len(colliders_flat))(*colliders_flat) if (collider_count > 0 and colliders_flat) else None
        lib.ethri_hair_step_dynamics(
            p_arr, pr_arr, r_arr,
            ctypes.c_uint32(strand_count), ctypes.c_uint32(pts_per_strand),
            ctypes.c_float(dt), ctypes.c_uint32(max(1, min(12, substeps))),
            ctypes.c_float(gravity[0]), ctypes.c_float(gravity[1]), ctypes.c_float(gravity[2]),
            ctypes.c_float(wind[0]), ctypes.c_float(wind[1]), ctypes.c_float(wind[2]),
            ctypes.c_float(stiffness), ctypes.c_float(damping), ctypes.c_float(drag), ctypes.c_float(root_pin),
            c_arr, ctypes.c_uint32(collider_count if c_arr is not None else 0),
            ctypes.c_float(coll_thickness),
        )
        return [float(p_arr[i]) for i in range(total)], [float(pr_arr[i]) for i in range(total)], "rust"

    # Pure Python fallback
    pos = list(pos_flat[:total])
    prev = list(prev_flat[:total])
    subs = max(1, min(12, int(substeps)))
    sub_dt = dt / subs
    dt2 = sub_dt * sub_dt
    damp = max(0.05, 1.0 - max(0.0, min(0.95, damping + drag * 0.5)))
    for s in range(strand_count):
        sb = s * pts_per_strand * 3
        for _ in range(subs):
            pos[sb:sb + 3] = rest_flat[sb:sb + 3]
            prev[sb:sb + 3] = rest_flat[sb:sb + 3]
            for j in range(1, pts_per_strand):
                idx = sb + j * 3
                t = j / max(1, pts_per_strand - 1)
                pull = min(0.92, stiffness * 0.25 + root_pin * ((1.0 - t) ** 2) * 0.5)
                cx, cy, cz = pos[idx], pos[idx + 1], pos[idx + 2]
                vx, vy, vz = (cx - prev[idx]) * damp, (cy - prev[idx + 1]) * damp, (cz - prev[idx + 2]) * damp
                prev[idx:idx + 3] = [cx, cy, cz]
                nx = cx + vx + (gravity[0] + wind[0]) * dt2
                ny = cy + vy + (gravity[1] + wind[1]) * dt2
                nz = cz + vz + (gravity[2] + wind[2]) * dt2
                pos[idx] = nx + (rest_flat[idx] - nx) * pull
                pos[idx + 1] = ny + (rest_flat[idx + 1] - ny) * pull
                pos[idx + 2] = nz + (rest_flat[idx + 2] - nz) * pull
    return pos, prev, "python"


def _cell(v: float, inv: float) -> int:
    return math.floor(v * inv)


def particles_interact_native(
    state_flat: list[float],
    count: int,
    *,
    dt: float,
    radius: float,
    strength: float,
    mass: float,
) -> tuple[list[float], int, str]:
    """Pairwise particle repulsion (strength > 0) / attraction (strength < 0) via spatial hash grid."""
    if count < 2 or radius <= 0.0 or strength == 0.0:
        return list(state_flat[: count * 10]), 0, "rust" if is_rust_available() else "python"
    lib = _load_lib()
    if lib is not None and hasattr(lib, "ethri_particles_interact"):
        st_arr = (ctypes.c_float * (count * 10))(*state_flat[: count * 10])
        pairs = lib.ethri_particles_interact(
            st_arr, ctypes.c_uint32(count),
            ctypes.c_float(dt), ctypes.c_float(radius), ctypes.c_float(strength), ctypes.c_float(mass),
        )
        return [float(st_arr[i]) for i in range(count * 10)], int(pairs), "rust"

    buf = list(state_flat[: count * 10])
    r = max(1e-4, radius)
    inv = 1.0 / r
    r2 = r * r
    inv_mass = 1.0 / max(0.01, mass)
    grid: dict[tuple[int, int, int], list[int]] = {}
    for i in range(count):
        b = i * 10
        if buf[b + 9] < 0.5:
            continue
        key = (_cell(buf[b], inv), _cell(buf[b + 1], inv), _cell(buf[b + 2], inv))
        grid.setdefault(key, []).append(i)
    dv = [0.0] * (count * 3)
    pairs = 0
    for i in range(count):
        b = i * 10
        if buf[b + 9] < 0.5:
            continue
        px, py, pz = buf[b], buf[b + 1], buf[b + 2]
        cx, cy, cz = _cell(px, inv), _cell(py, inv), _cell(pz, inv)
        neigh: list[int] = []
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                for oz in (-1, 0, 1):
                    neigh.extend(grid.get((cx + ox, cy + oy, cz + oz), ()))
        neigh.sort()
        ax = ay = az = 0.0
        for j in neigh:
            if j == i:
                continue
            jb = j * 10
            dx, dy, dz = px - buf[jb], py - buf[jb + 1], pz - buf[jb + 2]
            d2 = dx * dx + dy * dy + dz * dz
            if d2 >= r2:
                continue
            if d2 < 1e-10:
                sg = 1.0 if i < j else -1.0
                dx, dy, dz = 0.013 * sg, 0.007 * sg, 0.011 * sg
                d2 = dx * dx + dy * dy + dz * dz
            d = math.sqrt(d2)
            w = strength * (1.0 - d / r) * inv_mass
            ax += dx / d * w
            ay += dy / d * w
            az += dz / d * w
            if j > i:
                pairs += 1
        dv[i * 3] = ax * dt
        dv[i * 3 + 1] = ay * dt
        dv[i * 3 + 2] = az * dt
    for i in range(count):
        b = i * 10
        if buf[b + 9] < 0.5:
            continue
        buf[b + 3] += dv[i * 3]
        buf[b + 4] += dv[i * 3 + 1]
        buf[b + 5] += dv[i * 3 + 2]
    return buf, pairs, "python"


def _min_cross_strand_dist(pos: list[float], sc: int, pps: int) -> float:
    total = sc * pps
    best = float("inf")
    for a in range(total):
        if a % pps == 0:
            continue
        for b in range(a + 1, total):
            if b % pps == 0 or a // pps == b // pps:
                continue
            dx = pos[a * 3] - pos[b * 3]
            dy = pos[a * 3 + 1] - pos[b * 3 + 1]
            dz = pos[a * 3 + 2] - pos[b * 3 + 2]
            d = math.sqrt(dx * dx + dy * dy + dz * dz)
            if d < best:
                best = d
    return best


def hair_self_collide_native(
    pos_flat: list[float],
    strand_count: int,
    pts_per_strand: int,
    *,
    thickness: float,
    iterations: int = 3,
) -> tuple[list[float], int, tuple[float, float], str]:
    """Strand-strand repulsion via spatial hash. Returns (pos, applied, (min_before, min_after), backend)."""
    total = strand_count * pts_per_strand * 3
    if strand_count < 2 or pts_per_strand < 2:
        return list(pos_flat[:total]), 0, (float("inf"), float("inf")), "rust" if is_rust_available() else "python"
    lib = _load_lib()
    if lib is not None and hasattr(lib, "ethri_hair_self_collide"):
        p_arr = (ctypes.c_float * total)(*pos_flat[:total])
        stats = (ctypes.c_float * 2)()
        applied = lib.ethri_hair_self_collide(
            p_arr, ctypes.c_uint32(strand_count), ctypes.c_uint32(pts_per_strand),
            ctypes.c_float(thickness), ctypes.c_uint32(max(1, min(8, iterations))),
            stats,
        )
        return [float(p_arr[i]) for i in range(total)], int(applied), (float(stats[0]), float(stats[1])), "rust"

    pos = list(pos_flat[:total])
    sc, pps = strand_count, pts_per_strand
    sep = max(1e-4, 2.0 * max(0.0005, thickness))
    inv = 1.0 / sep
    sep2 = sep * sep
    iters = max(1, min(8, int(iterations)))
    before = _min_cross_strand_dist(pos, sc, pps)
    applied = 0
    for _ in range(iters):
        grid: dict[tuple[int, int, int], list[int]] = {}
        for sidx in range(sc):
            for j in range(1, pps):
                k = sidx * pps + j
                key = (_cell(pos[k * 3], inv), _cell(pos[k * 3 + 1], inv), _cell(pos[k * 3 + 2], inv))
                grid.setdefault(key, []).append(k)
        delta = [0.0] * total
        for sidx in range(sc):
            for j in range(1, pps):
                k = sidx * pps + j
                px, py, pz = pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]
                cx, cy, cz = _cell(px, inv), _cell(py, inv), _cell(pz, inv)
                neigh: list[int] = []
                for ox in (-1, 0, 1):
                    for oy in (-1, 0, 1):
                        for oz in (-1, 0, 1):
                            neigh.extend(grid.get((cx + ox, cy + oy, cz + oz), ()))
                neigh.sort()
                t = j / (pps - 1)
                for m in neigh:
                    if m == k or m // pps == sidx:
                        continue
                    dx, dy, dz = px - pos[m * 3], py - pos[m * 3 + 1], pz - pos[m * 3 + 2]
                    d2 = dx * dx + dy * dy + dz * dz
                    if d2 >= sep2:
                        continue
                    if d2 < 1e-12:
                        sg = 1.0 if k < m else -1.0
                        dx, dy, dz = 0.013 * sg, 0.007 * sg, 0.011 * sg
                        d2 = dx * dx + dy * dy + dz * dz
                    d = math.sqrt(d2)
                    push = 0.5 * (sep - d) * (0.35 + 0.65 * t)
                    delta[k * 3] += dx / d * push
                    delta[k * 3 + 1] += dy / d * push
                    delta[k * 3 + 2] += dz / d * push
                    applied += 1
        for sidx in range(sc):
            for j in range(1, pps):
                k = sidx * pps + j
                dx, dy, dz = delta[k * 3], delta[k * 3 + 1], delta[k * 3 + 2]
                ln = math.sqrt(dx * dx + dy * dy + dz * dz)
                scale = sep / ln if ln > sep else 1.0
                pos[k * 3] += dx * scale
                pos[k * 3 + 1] += dy * scale
                pos[k * 3 + 2] += dz * scale
    after = _min_cross_strand_dist(pos, sc, pps)
    return pos, applied, (before, after), "python"
