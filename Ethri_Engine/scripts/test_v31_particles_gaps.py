"""v31 follow-up: hair thickness ribbons, particle interaction, hair self-collision, settings audit."""
import copy
import math
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ENGINE_DIR))

from meshforge.particles.models import default_emitter_settings, default_hair_settings
from meshforge.particles.emitter import simulate_emitter_frame
from meshforge.particles.hair import HAIR
from meshforge import native_bridge as nb

results = []

def check(name, ok, detail=None):
    results.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" :: {detail}" if detail is not None else ""))

def min_spacing(pos):
    n = len(pos) // 3
    best = 1e9
    for i in range(n):
        for j in range(i + 1, n):
            d = math.dist(pos[i*3:i*3+3], pos[j*3:j*3+3])
            if d < best:
                best = d
    return best

def min_strand_dist(points, offsets):
    best = 1e9
    strands = []
    for s in range(len(offsets) - 1):
        strands.append(list(range(offsets[s], offsets[s + 1])))
    for a in range(len(strands)):
        for b in range(a + 1, len(strands)):
            for ia in strands[a][1:]:
                for ib in strands[b][1:]:
                    d = math.dist(points[ia*3:ia*3+3], points[ib*3:ib*3+3])
                    if d < best:
                        best = d
    return best

mesh = {
    "vertices": [[0, 1, 0], [0.25, 1.05, 0], [-0.25, 1.02, 0.05], [0.05, 1.1, 0.22], [-0.04, 1.08, -0.2], [0.18, 1.0, -0.16]],
    "faces": [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5], [0, 5, 1]],
    "center": [0, 1, 0],
    "size": [1, 1, 1],
    "quaternion": [0, 0, 0, 1],
}

# --- particle interaction ---
base = default_emitter_settings()
base["emission"]["count"] = 90
base["emission"]["lifetime"] = 50
base["velocity"]["normal"] = 0.15
base["velocity"]["random"] = 0.02
base["physics"]["gravity_weight"] = 0.0
base["collisions"]["enabled"] = False
off = copy.deepcopy(base)
on = copy.deepcopy(base)
on["physics"]["particle_interaction"] = True
on["physics"]["interaction_radius"] = 0.45
on["physics"]["interaction_strength"] = 2.5
a = simulate_emitter_frame(off, 14, mesh_geom=mesh)
b = simulate_emitter_frame(on, 14, mesh_geom=mesh)
b2 = simulate_emitter_frame(copy.deepcopy(on), 14, mesh_geom=mesh)
sp_off = min_spacing(a["positions"])
sp_on = min_spacing(b["positions"])
check("interaction on increases minimum particle spacing", sp_on > sp_off * 1.15, f"off={sp_off:.5f} on={sp_on:.5f} pairs={b.get('interaction_pairs')}")
check("interaction is deterministic", b["positions"] == b2["positions"])
check("interaction reports rust or python backend", b["backend"] in ("rust", "python"), b["backend"])

# attraction reduces spacing relative to repulsion
att = copy.deepcopy(on)
att["physics"]["interaction_strength"] = -2.5
c = simulate_emitter_frame(att, 14, mesh_geom=mesh)
check("negative interaction strength attracts (smaller spacing than repulsion)", min_spacing(c["positions"]) < sp_on, f"attract={min_spacing(c['positions']):.5f} repel={sp_on:.5f}")

# python fallback matches native closely
st = []
for i in range(16):
    st.extend([(i % 4) * 0.03, (i // 4) * 0.03, 0.01 * (i % 3), 0, 0, 0, 1, 20, 0.2, 1])
native, pn, bn = nb.particles_interact_native(list(st), 16, dt=1/24, radius=0.2, strength=1.2, mass=1.0)
# force python by temporarily hiding lib symbol
lib = nb._load_lib()
had = hasattr(lib, "ethri_particles_interact") if lib is not None else False
real_load = nb._load_lib
nb._load_lib = lambda: None
py, pp, bp = nb.particles_interact_native(list(st), 16, dt=1/24, radius=0.2, strength=1.2, mass=1.0)
nb._load_lib = real_load
maxdiff = max(abs(x - y) for x, y in zip(native, py)) if native and py else 99
check("particle interaction python fallback matches Rust", bp == "python" and maxdiff < 1e-4, f"native={bn} py={bp} maxdiff={maxdiff:.6g}")

# --- hair thickness payload ---
hs = default_hair_settings()
hs["children"]["mode"] = "none"
hs["generation"]["count"] = 24
hs["styling"]["root_thickness"] = 0.02
hs["styling"]["tip_thickness"] = 0.004
h = HAIR.evaluate_frame("thickA", hs, [], 1, mesh_geom=mesh)
w0 = h["strand_widths"][0]
tip_i = h["strand_offsets"][1] - 1
wt = h["strand_widths"][tip_i]
check("strand widths are exported per point", len(h["strand_widths"]) == len(h["strand_points"]) // 3 and len(h["strand_offsets"]) == h["strand_count"] + 1)
check("root width follows root_thickness", abs(w0 - 0.02) < 1e-4, f"root={w0}")
check("tip is thinner than root (taper)", wt < w0 * 0.5, f"root={w0} tip={wt}")
hsb = copy.deepcopy(hs)
hsb["styling"]["root_thickness"] = 0.045
hb = HAIR.evaluate_frame("thickB", hsb, [], 1, mesh_geom=mesh)
check("increasing root_thickness increases root width", hb["strand_widths"][0] > w0 * 1.8, f"{w0} -> {hb['strand_widths'][0]}")
hsc = copy.deepcopy(hs)
hsc["rendering"]["thickness_scale"] = 2.0
hc = HAIR.evaluate_frame("thickC", hsc, [], 1, mesh_geom=mesh)
check("thickness_scale multiplies strand width", abs(hc["strand_widths"][0] - w0 * 2) < 1e-4, hc["strand_widths"][0])
hsd = copy.deepcopy(hs)
hsd["styling"]["taper_curve"] = [{"t": 0.0, "v": 1.0}, {"t": 1.0, "v": 1.0}]
hd = HAIR.evaluate_frame("thickD", hsd, [], 1, mesh_geom=mesh)
check("taper curve changes tip width", hd["strand_widths"][tip_i] > wt * 2, f"default tip={wt} flat tip={hd['strand_widths'][tip_i]}")

# --- self collision ---
dyn = default_hair_settings()
dyn["children"]["mode"] = "none"
dyn["generation"]["count"] = 36
dyn["dynamics"]["enabled"] = True
dyn["dynamics"]["collision_thickness"] = 0.06
dyn["dynamics"]["self_collision"] = False
d0 = HAIR.evaluate_frame("scOff", dyn, [], 10, mesh_geom=mesh)
dyn_on = copy.deepcopy(dyn)
dyn_on["dynamics"]["self_collision"] = True
d1 = HAIR.evaluate_frame("scOn", dyn_on, [], 10, mesh_geom=mesh)
d1b = HAIR.evaluate_frame("scOn2", copy.deepcopy(dyn_on), [], 10, mesh_geom=mesh)
md0 = min_strand_dist(d0["strand_points"], d0["strand_offsets"])
md1 = min_strand_dist(d1["strand_points"], d1["strand_offsets"])
check("self-collision increases minimum strand distance", md1 > md0 * 1.2, f"off={md0:.5f} on={md1:.5f} before={d1.get('self_collision_min_before')} after={d1.get('self_collision_min_after')}")
check("self-collision is deterministic", d1["strand_points"] == d1b["strand_points"])

# python fallback self collision
pos = []
sc, pps = 4, 5
for sidx in range(sc):
    for j in range(pps):
        pos.extend([sidx * 0.004, j * 0.05, 0.0])
lib = nb._load_lib()
had_sc = hasattr(lib, "ethri_hair_self_collide") if lib is not None else False
nat, _, stats_n, bn2 = nb.hair_self_collide_native(list(pos), sc, pps, thickness=0.03, iterations=3)
real_load2 = nb._load_lib
nb._load_lib = lambda: None
pyp, _, stats_p, bp2 = nb.hair_self_collide_native(list(pos), sc, pps, thickness=0.03, iterations=3)
nb._load_lib = real_load2
mdiff = max(abs(x - y) for x, y in zip(nat, pyp))
check("hair self-collision python fallback matches Rust", bp2 == "python" and mdiff < 1e-4, f"native={bn2} py={bp2} maxdiff={mdiff:.6g} stats={stats_n}")

# --- other previously stored settings ---
vworld = copy.deepcopy(base)
vworld["velocity"]["space"] = "world"
vworld["velocity"]["directional"] = [1.0, 0.0, 0.0]
vworld["velocity"]["normal"] = 0.0
vworld["velocity"]["tangential"] = 0.0
vworld["velocity"]["random"] = 0.0
vlocal = copy.deepcopy(vworld)
vlocal["velocity"]["space"] = "local"
mesh_rot = dict(mesh)
# 90 deg about Y: local +X becomes world -Z? quaternion for +90 Y is (0, sin(45), 0, cos(45))
mesh_rot["quaternion"] = [0.0, math.sin(math.pi / 4), 0.0, math.cos(math.pi / 4)]
pw = simulate_emitter_frame(vworld, 6, mesh_geom=mesh_rot)
pl = simulate_emitter_frame(vlocal, 6, mesh_geom=mesh_rot)
check("velocity space local differs from world when the emitter is rotated", pw["positions"] != pl["positions"])

curve_flat = copy.deepcopy(base)
curve_flat["velocity"]["over_lifetime_curve"] = [{"t": 0.0, "v": 1.0}, {"t": 1.0, "v": 1.0}]
curve_slow = copy.deepcopy(base)
curve_slow["velocity"]["over_lifetime_curve"] = [{"t": 0.0, "v": 1.0}, {"t": 1.0, "v": 0.05}]
cf = simulate_emitter_frame(curve_flat, 10, mesh_geom=mesh)
cs = simulate_emitter_frame(curve_slow, 10, mesh_geom=mesh)
check("velocity over lifetime curve changes motion", cf["positions"] != cs["positions"])

sec = copy.deepcopy(base)
sec["collisions"]["enabled"] = True
sec["collisions"]["ground_plane"] = True
sec["collisions"]["secondary_emission"] = True
sec["physics"]["gravity_weight"] = 1.0
sec["velocity"]["normal"] = -1.0
sec1 = copy.deepcopy(sec)
sec1["collisions"]["secondary_speed"] = 0.2
sec2 = copy.deepcopy(sec)
sec2["collisions"]["secondary_speed"] = 4.0
s1 = simulate_emitter_frame(sec1, 20, mesh_geom=mesh)
s2 = simulate_emitter_frame(sec2, 20, mesh_geom=mesh)
check("secondary_speed changes secondary particle motion", s1["positions"] != s2["positions"] or s1["count"] != s2["count"], f"counts {s1['count']} {s2['count']}")

rot_a = copy.deepcopy(base)
rot_a["rendering"]["rotation"] = [0.0, 0.0, 0.0]
rot_b = copy.deepcopy(base)
rot_b["rendering"]["rotation"] = [1.2, 0.0, 0.0]
ra = simulate_emitter_frame(rot_a, 4, mesh_geom=mesh)
rb = simulate_emitter_frame(rot_b, 4, mesh_geom=mesh)
check("rendering rotation offsets particle spin", ra["rotations"] != rb["rotations"])
check("orientation and motion blur scale are included in the frame payload", "orientation" in ra and "motion_blur_scale" in ra)

cl0 = default_hair_settings()
cl0["children"]["mode"] = "interpolated"
cl0["styling"]["clumping"] = 0.0
cl1 = copy.deepcopy(cl0)
cl1["styling"]["clumping"] = 0.9
c0 = HAIR.evaluate_frame("cl0", cl0, [], 1, mesh_geom=mesh)
c1 = HAIR.evaluate_frame("cl1", cl1, [], 1, mesh_geom=mesh)
check("styling clumping changes strand positions", c0["strand_points"] != c1["strand_points"])

shape0 = copy.deepcopy(cl0)
shape0["children"]["clump_shape"] = 0.0
shape0["children"]["clumping"] = 0.8
shape1 = copy.deepcopy(shape0)
shape1["children"]["clump_shape"] = 2.5
sh0 = HAIR.evaluate_frame("sh0", shape0, [], 1, mesh_geom=mesh)
sh1 = HAIR.evaluate_frame("sh1", shape1, [], 1, mesh_geom=mesh)
check("children clump_shape changes strand positions", sh0["strand_points"] != sh1["strand_points"])

var0 = copy.deepcopy(cl0)
var0["children"]["variation"] = 0.0
var1 = copy.deepcopy(cl0)
var1["children"]["variation"] = 0.8
v0 = HAIR.evaluate_frame("var0", var0, [], 1, mesh_geom=mesh)
v1 = HAIR.evaluate_frame("var1", var1, [], 1, mesh_geom=mesh)
check("children variation changes strand positions", v0["strand_points"] != v1["strand_points"])

pin0 = default_hair_settings()
pin0["children"]["mode"] = "none"
pin0["dynamics"]["enabled"] = True
pin0["dynamics"]["pin_profile"] = 0.35
pin1 = copy.deepcopy(pin0)
pin1["dynamics"]["pin_profile"] = 0.05
p0 = HAIR.evaluate_frame("pin0", pin0, [], 8, mesh_geom=mesh)
p1 = HAIR.evaluate_frame("pin1", pin1, [], 8, mesh_geom=mesh)
check("pin_profile changes hair dynamics", p0["strand_points"] != p1["strand_points"])

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
