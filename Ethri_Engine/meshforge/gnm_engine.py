"""Google GNM v4 (Generative aNthropometric Model) demo engine for Ethri / MeshForge.

Pure-NumPy, CPU-only evaluation of GNM Body (preview) and GNM Head, plus a compact
binary glTF 2.0 (.glb) writer that emits a real skinned mesh: nodes bone hierarchy,
skins + inverseBindMatrices, JOINTS_0 / WEIGHTS_0 and named facial morph targets.

Attribution: the model mathematics implemented here follows Google's GNM reference
implementation (https://github.com/google/GNM, gnm/shape/gnm_common.py,
gnm_deformation_rig.py, gnm_xnp.py) and the released weights
(https://huggingface.co/google/gnm-v4, v4_0). GNM code and weights are
Copyright 2026 Google LLC, licensed under the Apache License, Version 2.0.
This file is an independent NumPy re-implementation written for Ethri (MIT);
no Google source code is copied verbatim. The .npz weights are downloaded on
demand into a local cache and are never committed to git.
"""
from __future__ import annotations

import hashlib
import json
import os
import struct
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np

LICENSE = "Apache-2.0"
ATTRIBUTION = "Google GNM v4 (Generative aNthropometric Model), Copyright 2026 Google LLC, Apache-2.0"

HF_BASE = "https://huggingface.co/google/gnm-v4/resolve/main/v4_0/"
GH_RAW = "https://raw.githubusercontent.com/google/GNM/main/gnm/shape/data/semantic_sampler/"

# sha256 from https://huggingface.co/google/gnm-v4/resolve/main/v4_0/checksums.sha256
FILES = {
    "gnm_body.npz": {"sha256": "262c7a3ff1a3b28926b3b251324a58c465eace7a8d1950c9da28f41db3556353", "urls": [HF_BASE + "gnm_body.npz"]},
    "gnm_head.npz": {"sha256": "89bfb586614cf9baf7afbbe552877d6e96ea9d1877117fb8d01ebca0b0a2fc44", "urls": [HF_BASE + "gnm_head.npz"]},
    # Semantic expression sampler (small MLP decoder) used to derive named expression presets.
    "expression_decoder_model.npz": {"sha256": None, "urls": [GH_RAW + "expression_decoder_model.npz"]},
}

EXPRESSION_LABELS = [
    "surprise", "disgust", "suck", "compress_face", "stretch_face", "happy", "squint", "platysma", "blow",
    "funneler", "smile_wide", "corners_down", "pucker", "wink_left", "wink_right", "mouth_left", "mouth_right",
    "lips_roll_in", "snarl", "tongue_center",
]

IDENTITY_PRESETS = ["neutral", "tall_athletic", "compact", "broad", "slender", "random"]
EXPRESSION_PRESETS = {
    "neutral": None,
    "smile": "smile_wide",
    "happy": "happy",
    "jaw_open": "stretch_face",
    "surprised": "surprise",
    "focused": "squint",
}
# Morph targets exported on every generated character (name -> semantic label).
MORPH_TARGETS = [
    ("Smile", "smile_wide"),
    ("Happy", "happy"),
    ("Jaw Open", "stretch_face"),
    ("Surprised", "surprise"),
    ("Squint", "squint"),
    ("Blink Left", "wink_left"),
    ("Blink Right", "wink_right"),
    ("Pucker", "pucker"),
    ("Frown", "corners_down"),
    ("Tongue Out", "tongue_center"),
]

_lock = threading.Lock()
_models: dict[str, dict] = {}
_semantic: dict | None = None


def cache_dir() -> Path:
    env = os.environ.get("GNM_CACHE_DIR")
    if env:
        return Path(env)
    return Path.home() / ".cache" / "gnm" / "models" / "v4_0"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_file(name: str, download: bool = True) -> Path:
    """Return the cached path, downloading atomically (temp file + rename) if missing."""
    info = FILES[name]
    path = cache_dir() / name
    if path.is_file() and path.stat().st_size > 0:
        return path
    if not download:
        raise FileNotFoundError(f"{name} is not cached")
    path.parent.mkdir(parents=True, exist_ok=True)
    last = None
    for url in info["urls"]:
        tmp = path.with_suffix(path.suffix + f".{os.getpid()}.part")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Ethri-GNM-demo/1.0"})
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            if info["sha256"] and _sha256(tmp) != info["sha256"]:
                raise ValueError(f"checksum mismatch for {name}")
            os.replace(tmp, path)
            return path
        except Exception as e:  # try next mirror
            last = e
            try:
                tmp.unlink()
            except OSError:
                pass
    raise RuntimeError(f"Could not download {name}: {last}")


def load_model(variant: str) -> dict:
    if variant not in ("body", "head"):
        raise ValueError("variant must be 'body' or 'head'")
    with _lock:
        if variant in _models:
            return _models[variant]
        z = np.load(ensure_file(f"gnm_{variant}.npz"), allow_pickle=False)
        m = {k: z[k] for k in z.files}
        m["group"] = {str(n): m["vertex_groups"][i] for i, n in enumerate(m["vertex_group_names"])}
        _models[variant] = m
        return m


def _decoder(path: Path):
    z = np.load(path, allow_pickle=False)
    layers, i = [], 0
    while f"kernel_{i}" in z.files:
        layers.append((z[f"kernel_{i}"].astype(np.float32), z[f"bias_{i}"].astype(np.float32), str(z["activations"][i])))
        i += 1
    return int(z["latent_dim"]), int(z["condition_dim"]), layers


def semantic_expressions() -> dict[str, np.ndarray]:
    """Named 383-d expression vectors: Google's semantic sampler decoded at latent z = 0 (the class centre)."""
    global _semantic
    with _lock:
        if _semantic is not None:
            return _semantic
    latent, cond, layers = _decoder(ensure_file("expression_decoder_model.npz"))
    out = {}
    for i, label in enumerate(EXPRESSION_LABELS[:cond]):
        x = np.zeros((1, latent + cond), np.float32)
        x[0, latent + i] = 1.0
        for k, b, act in layers:
            x = x @ k + b
            if act == "relu":
                x = np.maximum(x, 0.0)
        out[label] = x[0].astype(np.float32)
    with _lock:
        _semantic = out
    return out


# ----------------------------------------------------------------- evaluation
def identity_vector(variant: str, preset: str = "neutral", seed: int = 0, height: float = 0.0,
                    build: float = 0.0, face_variation: float = 0.0) -> np.ndarray:
    """Curated identity coefficients. Sliders are in [-1, 1] (height, build) and [0, 1] (face variation)."""
    m = load_model(variant)
    preset = (preset or "neutral").lower()
    if preset not in IDENTITY_PRESETS:
        raise ValueError(f"unknown identityPreset {preset!r}; choose from {IDENTITY_PRESETS}")
    rng = np.random.default_rng(int(seed) & 0xFFFFFFFF)
    height = float(np.clip(height or 0.0, -1.0, 1.0))
    build = float(np.clip(build or 0.0, -1.0, 1.0))
    face_variation = float(np.clip(face_variation or 0.0, 0.0, 1.0))
    if variant == "head":
        idn = np.zeros(253, np.float32)
        if preset == "random":
            idn[:170] = np.clip(rng.standard_normal(170), -2.5, 2.5)
        elif preset == "broad":
            idn[0] = 1.2
        elif preset == "slender":
            idn[0] = -1.2
        elif preset == "tall_athletic":
            idn[1] = 1.0
        elif preset == "compact":
            idn[1] = -1.0
        if face_variation > 0:
            idn[:170] += face_variation * np.clip(rng.standard_normal(170), -2.0, 2.0)
        idn[0] += 1.0 * build
        return np.clip(idn, -3.0, 3.0).astype(np.float32)

    idn = np.zeros(352, np.float32)
    mapping = m["skeletal_pca_mapping"].astype(np.float32)  # (61, 61): z @ mapping -> per-bone length deltas
    z = np.zeros(61, np.float32)
    if preset == "tall_athletic":
        z[0] = 1.3; z[1] = 0.8; idn[61] = -0.4
    elif preset == "compact":
        z[0] = -1.6
    elif preset == "broad":
        idn[61] = 1.6; z[1] = 0.6
    elif preset == "slender":
        idn[61] = -1.5
    elif preset == "random":
        z = np.clip(rng.standard_normal(61), -2.0, 2.0).astype(np.float32)
        idn[61:161] = np.clip(rng.standard_normal(100), -2.0, 2.0)
        idn[161:261] = np.clip(rng.standard_normal(100), -2.0, 2.0)
    z[0] += 1.6 * height
    idn[61] += 1.6 * build
    idn[:61] += z @ mapping
    if face_variation > 0:
        idn[161:261] += face_variation * np.clip(rng.standard_normal(100), -2.0, 2.0)
    # keep bone length deltas anatomically safe (scale = 1 + delta must stay positive)
    idn[:61] = np.clip(idn[:61], -0.35, 0.35)
    idn[61:] = np.clip(idn[61:], -3.0, 3.0)
    return idn.astype(np.float32)


def expression_vector(preset: str = "neutral", strength: float = 1.0) -> np.ndarray:
    preset = (preset or "neutral").lower()
    if preset not in EXPRESSION_PRESETS:
        raise ValueError(f"unknown expressionPreset {preset!r}; choose from {list(EXPRESSION_PRESETS)}")
    label = EXPRESSION_PRESETS[preset]
    if label is None:
        return np.zeros(383, np.float32)
    strength = float(np.clip(strength if strength is not None else 1.0, 0.0, 1.5))
    return (semantic_expressions()[label] * strength).astype(np.float32)


def bind_pose(variant: str, identity: np.ndarray, expression: np.ndarray):
    """GNM bind pose: template + identity basis + expression basis (linear model, no pose)."""
    m = load_model(variant)
    v = m["template_vertex_positions"].astype(np.float32).copy()
    v += np.tensordot(identity.astype(np.float32), m["vertex_identity_basis"].astype(np.float32), axes=(0, 0))
    v += np.tensordot(expression.astype(np.float32), m["expression_basis"].astype(np.float32), axes=(0, 0))
    j = m["template_joint_positions"].astype(np.float32) + np.tensordot(
        identity.astype(np.float32), m["joint_identity_basis"].astype(np.float32), axes=(0, 0))
    return v, j.astype(np.float32)


def vertex_normals(vertices: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    fn = np.cross(vertices[triangles[:, 1]] - vertices[triangles[:, 0]], vertices[triangles[:, 2]] - vertices[triangles[:, 0]])
    n = np.zeros_like(vertices)
    for k in range(3):
        np.add.at(n, triangles[:, k], fn)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    return (n / np.maximum(ln, 1e-12)).astype(np.float32)


def rig_layout(variant: str):
    """Joint names, parents and skin weights of the exported skeleton.

    Body exports the 88-joint swing-twist deformation rig: the 64 control joints keep
    their hierarchy; each twist helper is parented to the control joint it follows
    (deformation_rig/control_joint_indices) and sits at that joint's bind position.
    """
    m = load_model(variant)
    names = [str(n) for n in m["joint_names"]]
    parents = [int(p) for p in m["joint_parent_indices"]]
    if variant == "body" and "deformation_rig/joint_names" in m:
        dnames = [str(n) for n in m["deformation_rig/joint_names"]]
        ctrl = [int(c) for c in m["deformation_rig/control_joint_indices"]]
        J = len(names)
        dparents = []
        for d in range(len(dnames)):
            if d < J:
                dparents.append(parents[d])
            else:
                dparents.append(ctrl[d])
        return dnames, dparents, ctrl, m["deformation_rig/skinning_weights"].astype(np.float32)
    J = len(names)
    return names, parents, list(range(J)), m["skinning_weights"].astype(np.float32)


def top4_weights(W: np.ndarray):
    """W (J, V) -> JOINTS_0 uint16 (V, 4), WEIGHTS_0 float32 (V, 4), normalised."""
    J, V = W.shape
    k = min(4, J)
    idx = np.argsort(-W, axis=0, kind="stable")[:k].T  # (V, k)
    w = np.take_along_axis(W.T, idx, axis=1)
    if k < 4:
        idx = np.concatenate([idx, np.zeros((V, 4 - k), idx.dtype)], 1)
        w = np.concatenate([w, np.zeros((V, 4 - k), w.dtype)], 1)
    w = np.maximum(w, 0.0)
    s = w.sum(1, keepdims=True)
    w = np.where(s > 0, w / np.maximum(s, 1e-12), w)
    idx = np.where(w > 0, idx, 0)
    return idx.astype(np.uint16), w.astype(np.float32)


# ----------------------------------------------------------------- GLB writer
_COMP = {"f32": (5126, 4, "<f4"), "u16": (5123, 2, "<u2"), "u32": (5125, 4, "<u4")}


class _GLB:
    def __init__(self):
        self.bin = bytearray()
        self.views: list[dict] = []
        self.accessors: list[dict] = []

    def add(self, arr: np.ndarray, kind: str, type_: str, target: int | None = None, minmax: bool = False) -> int:
        ct, size, dt = _COMP[kind]
        a = np.ascontiguousarray(arr.astype(dt))
        data = a.tobytes()
        while len(self.bin) % 4:
            self.bin.append(0)
        view = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target:
            view["target"] = target
        self.bin.extend(data)
        self.views.append(view)
        count = a.shape[0]
        acc = {"bufferView": len(self.views) - 1, "componentType": ct, "count": int(count), "type": type_}
        if minmax:
            flat = a.reshape(count, -1)
            acc["min"] = [float(x) for x in flat.min(0)]
            acc["max"] = [float(x) for x in flat.max(0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def finish(self, doc: dict) -> bytes:
        while len(self.bin) % 4:
            self.bin.append(0)
        doc["buffers"] = [{"byteLength": len(self.bin)}]
        doc["bufferViews"] = self.views
        doc["accessors"] = self.accessors
        js = json.dumps(doc, separators=(",", ":")).encode("utf-8")
        while len(js) % 4:
            js += b" "
        total = 12 + 8 + len(js) + 8 + len(self.bin)
        return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(js), 0x4E4F534A) + js
                + struct.pack("<II", len(self.bin), 0x004E4942) + bytes(self.bin))


def _pbr(name, color, rough=0.6, alpha=None, double=False):
    mat = {"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(color) + [1.0 if alpha is None else alpha],
                                                   "metallicFactor": 0.0, "roughnessFactor": rough}}
    if alpha is not None:
        mat["alphaMode"] = "BLEND"
    if double:
        mat["doubleSided"] = True
    return mat


def _parts(m: dict, vertices: np.ndarray):
    """Split triangles into material primitives using GNM vertex groups."""
    T = m["triangles"].astype(np.int64)
    g = m["group"]
    tri_group = {}
    for n in ("skin", "left_eye", "right_eye", "upper_teeth_and_gums", "lower_teeth_and_gums", "tongue"):
        tri_group[n] = (g[n][T] > 0.5).all(1)
    eyes = tri_group["left_eye"] | tri_group["right_eye"]
    ext = (g["eye_exteriors"][T] > 0.5).all(1)
    interior = eyes & ~ext
    cornea = eyes & ext
    teeth = tri_group["upper_teeth_and_gums"] | tri_group["lower_teeth_and_gums"]
    tongue = tri_group["tongue"]
    skin = ~(eyes | teeth | tongue)
    # vertex colours for the eye interior: sclera / iris / pupil
    V = len(vertices)
    cols = np.tile(np.array([0.93, 0.93, 0.92], np.float32), (V, 1))
    cols[g["irises"] > 0.5] = (0.24, 0.36, 0.42)
    cols[g["pupils"] > 0.5] = (0.02, 0.02, 0.02)
    parts = [
        ("GNM_Skin", skin, 0, None),
        ("GNM_Eyes", interior, 1, cols),
        ("GNM_Cornea", cornea, 2, None),
        ("GNM_TeethGums", teeth, 3, None),
        ("GNM_Tongue", tongue, 4, None),
    ]
    return T, [(n, mask, mat, c) for n, mask, mat, c in parts if mask.any()]


def build_glb(variant: str, identity: np.ndarray, expression: np.ndarray, include_rig: bool = True,
              include_morphs: bool = True, bake_expression: bool = False, meta: dict | None = None,
              expression_label: str | None = None, expression_strength: float = 1.0):
    m = load_model(variant)
    zero = np.zeros(383, np.float32)
    label_has_target = any(label == expression_label for _, label in MORPH_TARGETS)
    base_expr = expression if (bake_expression or not include_morphs or not label_has_target) else zero
    verts, joints = bind_pose(variant, identity, base_expr)
    names, parents, ctrl, W = rig_layout(variant)
    # deformation joint bind positions = followed control joint positions
    jpos = joints[np.asarray(ctrl, dtype=np.int64)] if variant == "body" else joints.copy()

    # Ethri coordinates: metres, +Y up, facing +Z (GNM already uses this frame).
    offset = np.zeros(3, np.float32)
    if variant == "body":
        offset[1] = -float(verts[:, 1].min())  # plant feet at y = 0
    else:
        offset[0] = -float((verts[:, 0].min() + verts[:, 0].max()) * 0.5)
        offset[2] = -float((verts[:, 2].min() + verts[:, 2].max()) * 0.5)
        offset[1] = -float(verts[:, 1].min()) + 0.05  # centred, sitting just above y = 0
    verts = verts + offset
    jpos = jpos + offset

    T, parts = _parts(m, verts)
    normals = vertex_normals(verts, T)
    glb = _GLB()
    pos_acc = glb.add(verts, "f32", "VEC3", 34962, minmax=True)
    nrm_acc = glb.add(normals, "f32", "VEC3", 34962)

    morphs = []
    target_names = []
    if include_morphs:
        sem = semantic_expressions()
        EB = m["expression_basis"].astype(np.float32)
        for tname, label in MORPH_TARGETS:
            d = np.tensordot(sem[label], EB, axes=(0, 0)).astype(np.float32)
            if not bake_expression:
                pass
            morphs.append(d)
            target_names.append(tname)

    prims = []
    weights = [0.0] * len(morphs)
    if morphs and not bake_expression and np.any(expression) and label_has_target:
        weights[[i for i, (tname, label) in enumerate(MORPH_TARGETS) if label == expression_label][0]] = float(expression_strength)
    for pname, mask, mat, cols in parts:
        tris = T[mask]
        attrs = {"POSITION": pos_acc, "NORMAL": nrm_acc}
        if cols is not None:
            attrs["COLOR_0"] = glb.add(cols, "f32", "VEC3", 34962)
        if include_rig:
            ji, jw = top4_weights(W)
            attrs["JOINTS_0"] = glb.add(ji, "u16", "VEC4", 34962)
            attrs["WEIGHTS_0"] = glb.add(jw, "f32", "VEC4", 34962)
        idx = glb.add(tris.reshape(-1, 1), "u32", "SCALAR", 34963)
        prim = {"attributes": attrs, "indices": idx, "material": mat, "mode": 4}
        if morphs:
            prim["targets"] = [{"POSITION": glb.add(d, "f32", "VEC3", 34962, minmax=True)} for d in morphs]
        prims.append(prim)

    mesh = {"name": f"GNM_{variant.capitalize()}", "primitives": prims}
    if morphs:
        mesh["weights"] = weights
        mesh["extras"] = {"targetNames": target_names}

    nodes: list[dict] = []
    skin_index = None
    if include_rig:
        # bone nodes: local translation = bind offset from parent (bind rotations are identity, world-aligned)
        bone_node = []
        for i, n in enumerate(names):
            p = parents[i]
            local = jpos[i] - (jpos[p] if p >= 0 else 0.0)
            nodes.append({"name": n, "translation": [float(x) for x in local]})
            bone_node.append(len(nodes) - 1)
        for i, p in enumerate(parents):
            if p >= 0:
                nodes[bone_node[p]].setdefault("children", []).append(bone_node[i])
        ibm = np.tile(np.eye(4, dtype=np.float32), (len(names), 1, 1))
        ibm[:, :3, 3] = -jpos  # bind world transform is a pure translation (world-aligned frames)
        ibm_acc = glb.add(ibm.transpose(0, 2, 1).reshape(-1, 16), "f32", "MAT4")  # column-major
        roots = [bone_node[i] for i, p in enumerate(parents) if p < 0]
    mesh_node = {"name": f"GNM_{variant.capitalize()}_Mesh", "mesh": 0}
    nodes.append(mesh_node)
    mesh_node_index = len(nodes) - 1
    if include_rig:
        mesh_node["skin"] = 0
        skin_index = 0
    root_children = ([bone_node[i] for i, p in enumerate(parents) if p < 0] if include_rig else []) + [mesh_node_index]
    nodes.append({"name": f"GNM_{variant.capitalize()}_Armature", "children": root_children,
                  "extras": {"gnm": meta or {}}})
    root_index = len(nodes) - 1

    doc = {
        "asset": {"version": "2.0", "generator": "Ethri GNM demo (pure NumPy glTF writer)",
                  "extras": {"license": LICENSE, "attribution": ATTRIBUTION}},
        "scene": 0,
        "scenes": [{"nodes": [root_index]}],
        "nodes": nodes,
        "meshes": [mesh],
        "materials": [
            _pbr("GNM Skin", (0.76, 0.57, 0.47), 0.62),
            _pbr("GNM Eyes", (1.0, 1.0, 1.0), 0.25),
            _pbr("GNM Cornea", (0.85, 0.9, 0.95), 0.05, alpha=0.12),
            _pbr("GNM Teeth and Gums", (0.86, 0.80, 0.74), 0.4),
            _pbr("GNM Tongue", (0.62, 0.28, 0.28), 0.5),
        ],
    }
    if include_rig:
        doc["skins"] = [{"name": f"GNM_{variant.capitalize()}_Rig", "joints": bone_node, "inverseBindMatrices": ibm_acc,
                         "skeleton": roots[0]}]
    data = glb.finish(doc)
    stats = {
        "vertices": int(len(verts)),
        "triangles": int(len(T)),
        "joints": int(len(names)) if include_rig else 0,
        "morphTargets": len(morphs),
        "morphTargetNames": target_names,
        "heightMetres": round(float(verts[:, 1].max() - verts[:, 1].min()), 4),
        "minY": round(float(verts[:, 1].min()), 4),
        "primitives": [p[0] for p in parts],
        "bytes": len(data),
    }
    return data, stats, {"jointNames": names, "jointParents": parents}


def generate(variant: str = "body", identity_preset: str = "neutral", expression_preset: str = "neutral",
             seed: int = 0, height: float = 0.0, build: float = 0.0, face_variation: float = 0.0,
             expression_strength: float = 1.0, include_rig: bool = True, include_morphs: bool = True):
    t0 = time.perf_counter()
    variant = (variant or "body").lower()
    if variant in ("gnm_body", "gnm-body"):
        variant = "body"
    if variant in ("gnm_head", "gnm-head"):
        variant = "head"
    if variant not in ("body", "head"):
        raise ValueError("variant must be 'body' or 'head'")
    idn = identity_vector(variant, identity_preset, seed, height, build, face_variation)
    expr = expression_vector(expression_preset, expression_strength)
    meta = {"variant": variant, "identityPreset": identity_preset, "expressionPreset": expression_preset,
            "seed": int(seed), "license": LICENSE}
    data, stats, rig = build_glb(variant, idn, expr, include_rig, include_morphs, meta=meta,
                                 expression_label=EXPRESSION_PRESETS[(expression_preset or "neutral").lower()],
                                 expression_strength=float(np.clip(expression_strength if expression_strength is not None else 1.0, 0.0, 1.5)))
    stats["genMs"] = round((time.perf_counter() - t0) * 1000, 1)
    return data, stats, rig


def status() -> dict:
    out = {"ok": True, "license": LICENSE, "attribution": ATTRIBUTION, "cacheDir": str(cache_dir()),
           "identityPresets": IDENTITY_PRESETS, "expressionPresets": list(EXPRESSION_PRESETS), "variants": {}}
    for variant in ("body", "head"):
        p = cache_dir() / f"gnm_{variant}.npz"
        info = {"cached": p.is_file(), "bytes": p.stat().st_size if p.is_file() else 0, "path": str(p)}
        try:
            m = load_model(variant)
            names, parents, ctrl, W = rig_layout(variant)
            info.update({
                "ready": True,
                "vertices": int(m["template_vertex_positions"].shape[0]),
                "triangles": int(m["triangles"].shape[0]),
                "controlJoints": int(len(m["joint_names"])),
                "joints": len(names),
                "identityDims": int(m["vertex_identity_basis"].shape[0]),
                "expressionDims": int(m["expression_basis"].shape[0]),
            })
            if variant == "body":
                info["skeletalScaleModes"] = int(m["skeletal_pca_mapping"].shape[0])
        except Exception as e:
            info.update({"ready": False, "error": str(e)})
        out["variants"][variant] = info
    try:
        semantic_expressions()
        out["semanticExpressions"] = True
    except Exception as e:
        out["semanticExpressions"] = False
        out["semanticError"] = str(e)
    out["ready"] = all(v.get("ready") for v in out["variants"].values())
    return out
