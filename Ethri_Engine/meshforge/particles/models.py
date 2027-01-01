"""Ethri Particle System (Emitter + Hair) — Core Data Models & Asset Store.

Original MIT-compatible code. Separates reusable Content Browser ParticleSystemAsset
definitions from scene-specific SceneAttachment records and simulation caches.
"""
from __future__ import annotations

import copy
import hashlib
import json
import time
import uuid
from typing import Any

SCHEMA_VERSION = 1

SYSTEM_TYPES = ("emitter", "hair")

FORCE_FIELD_TYPES = (
    "wind",
    "turbulence",
    "vortex",
    "attraction",
    "repulsion",
    "drag",
    "vector",
)

GROOM_BRUSHES = (
    "comb",
    "cut",
    "lengthen",
    "shorten",
    "add",
    "remove",
    "smooth",
    "puff",
    "pinch",
    "twist",
    "clump",
    "relax",
)

STYLING_MODIFIER_TYPES = (
    "clump",
    "curl",
    "wave",
    "kink",
    "spiral",
    "frizz",
    "roughness",
    "flyaways",
    "length_variation",
    "direction_variation",
    "taper",
)


def default_emitter_settings() -> dict[str, Any]:
    return {
        "emission": {
            "count": 200,
            "start_frame": 1,
            "end_frame": 120,
            "lifetime": 60,
            "lifetime_randomness": 0.2,
            "mode": "continuous",          # continuous | burst | scheduled
            "burst_frame": 1,
            "burst_count": 100,
            "schedule": [                  # used when mode == "scheduled"
                {"frame": 1, "count": 40},
                {"frame": 30, "count": 60},
                {"frame": 60, "count": 80},
            ],
            "seed": 42,
            "source": "faces",             # vertices | edges | faces | volume
            "distribution": "random",      # random | uniform | grid | weighted
            "grid_resolution": 8,
            "density_mask_type": "none",   # none | attribute | texture | vertex_group
            "density_mask_name": "",
            "density_mask_weights": [],
            "emit_from_deforming": True,
        },
        "velocity": {
            "normal": 2.5,
            "tangential": 0.2,
            "directional": [0.0, 1.0, 0.0],
            "object_motion_inherit": 0.25,
            "space": "world",              # local | world
            "random": 0.8,
            "angular_velocity": 0.5,
            "spin": 0.0,
            "over_lifetime_curve": [
                {"t": 0.0, "v": 1.0},
                {"t": 1.0, "v": 0.85},
            ],
        },
        "physics": {
            "type": "newtonian",           # newtonian | keyframed | path
            "gravity": [0.0, -9.81, 0.0],
            "gravity_weight": 1.0,
            "mass": 1.0,
            "drag": 0.05,
            "damping": 0.02,
            "brownian": 0.0,
            "substeps": 2,
            "quality": "medium",           # low | medium | high
            "particle_interaction": False,
            "interaction_radius": 0.25,
            "interaction_strength": 0.5,
            "keyframes": [
                {"frame": 1, "pos": [0.0, 0.0, 0.0]},
                {"frame": 60, "pos": [0.0, 3.0, 0.0]},
                {"frame": 120, "pos": [2.0, 1.0, 0.0]},
            ],
            "path_points": [
                [0.0, 0.0, 0.0],
                [1.0, 2.0, 0.0],
                [2.5, 1.5, 1.0],
                [4.0, 0.5, 0.0],
            ],
            "path_follow_strength": 1.0,
        },
        "collisions": {
            "enabled": True,
            "ground_plane": True,
            "ground_y": 0.0,
            "scene_colliders": True,
            "bounce": 0.45,
            "friction": 0.35,
            "stickiness": 0.0,
            "randomness": 0.1,
            "die_on_hit": False,
            "secondary_emission": False,
            "secondary_count": 3,
            "secondary_speed": 1.5,
            "secondary_lifetime": 20,
        },
        "forces": {
            "global_influence": 1.0,
            "wind_weight": 1.0,
            "turbulence_weight": 1.0,
            "vortex_weight": 1.0,
            "attraction_weight": 1.0,
            "repulsion_weight": 1.0,
            "drag_weight": 1.0,
            "vector_weight": 1.0,
        },
        "rendering": {
            "mode": "points",              # points | sprites | mesh_instance | collection_instance
            "instance_mesh_ref": "",
            "instance_collection_refs": [],
            "material_ref": "",
            "size": 0.08,
            "size_randomness": 0.25,
            "rotation": [0.0, 0.0, 0.0],
            "orientation": "velocity",     # none | velocity | random | normal
            "velocity_align": True,
            "color_over_lifetime": [
                {"t": 0.0, "color": "#ffdd66", "opacity": 1.0},
                {"t": 0.5, "color": "#ff7722", "opacity": 0.85},
                {"t": 1.0, "color": "#aa2211", "opacity": 0.0},
            ],
            "scale_over_lifetime": [
                {"t": 0.0, "scale": 1.0},
                {"t": 0.7, "scale": 0.8},
                {"t": 1.0, "scale": 0.1},
            ],
            "trails": False,
            "trail_length": 6,
            "motion_blur": False,
            "motion_blur_scale": 0.5,
            "viewport_limit": 2000,
            "render_limit": 20000,
            "lod_enabled": True,
            "lod_distance": 25.0,
        },
        "cache": {
            "start_frame": 1,
            "end_frame": 120,
            "fps": 24,
            "disk_cache": False,
            "background_bake": False,
        },
        "pcg": {
            "source_pcg_layer": "",
            "use_pcg_points": False,
            "use_pcg_density_mask": False,
            "export_to_pcg": False,
            "pcg_export_mode": "points",   # points | exclusion | hit_points
        },
    }


def default_hair_settings() -> dict[str, Any]:
    return {
        "generation": {
            "count": 120,
            "length": 0.45,
            "root_distribution": "uniform",  # random | uniform | weighted
            "density": 1.0,
            "seed": 101,
            "segments": 8,
            "interpolation_quality": "medium",  # low | medium | high
            "attach_to_deforming": True,
            "density_mask_name": "",
            "length_mask_name": "",
            "thickness_mask_name": "",
            "region": "scalp",               # full | scalp | top | custom
        },
        "grooming": {
            "active": False,
            "brush": "comb",
            "radius": 0.25,
            "strength": 0.6,
            "falloff": "smooth",             # smooth | linear | sphere | sharp
            "pressure": 1.0,
            "symmetry": "none",              # none | x | y | z
            "preserve_length": True,
        },
        "styling": {
            "root_thickness": 0.012,
            "tip_thickness": 0.002,
            "taper_curve": [
                {"t": 0.0, "v": 1.0},
                {"t": 0.6, "v": 0.65},
                {"t": 1.0, "v": 0.15},
            ],
            "clumping": 0.25,
            "clump_variation": 0.15,
            "curl": 0.0,
            "wave": 0.0,
            "kink": 0.0,
            "spiral": 0.0,
            "frizz": 0.05,
            "roughness": 0.04,
            "flyaways": 0.03,
            "length_variation": 0.12,
            "direction_variation": 0.06,
        },
        "children": {
            "mode": "interpolated",          # none | simple | interpolated
            "viewport_count": 4,
            "render_count": 16,
            "radius": 0.06,
            "clumping": 0.35,
            "clump_shape": 0.0,
            "variation": 0.15,
            "roughness": 0.04,
            "kink_amplitude": 0.0,
            "kink_frequency": 2.0,
            "length_variation": 0.1,
        },
        "dynamics": {
            "enabled": False,
            "gravity": [0.0, -9.81, 0.0],
            "gravity_weight": 1.0,
            "wind_influence": 1.0,
            "force_influence": 1.0,
            "bending_stiffness": 0.65,
            "damping": 0.12,
            "drag": 0.08,
            "root_pinning": 1.0,
            "pin_profile": 0.35,
            "collision_enabled": True,
            "collision_thickness": 0.03,
            "self_collision": False,
            "substeps": 3,
        },
        "rendering": {
            "root_color": "#2a1b12",
            "tip_color": "#6b4428",
            "color_variation": 0.12,
            "thickness_scale": 1.0,
            "material_ref": "",
            "roughness": 0.45,
            "scattering": 0.35,
            "viewport_strand_limit": 2500,
            "render_strand_limit": 25000,
            "viewport_quality": "medium",    # low | medium | high
            "render_quality": "high",
            "lod_enabled": True,
            "lod_distance": 20.0,
        },
        "cache": {
            "start_frame": 1,
            "end_frame": 120,
            "fps": 24,
            "disk_cache": False,
            "background_bake": False,
        },
        "pcg": {
            "source_pcg_layer": "",
            "use_pcg_density_mask": False,
            "export_to_pcg": False,
        },
    }


def default_hair_modifiers() -> list[dict[str, Any]]:
    return [
        {"id": "mod_clump", "type": "clump", "name": "Clump", "enabled": True, "strength": 0.25, "variation": 0.15, "frequency": 1.0},
        {"id": "mod_frizz", "type": "frizz", "name": "Frizz", "enabled": True, "strength": 0.05, "variation": 0.1, "frequency": 3.0},
    ]


def default_settings_for(system_type: str) -> dict[str, Any]:
    return default_hair_settings() if system_type == "hair" else default_emitter_settings()


EMITTER_PRESETS: dict[str, dict[str, Any]] = {
    "sparks": {
        "label": "Sparks",
        "patch": {
            "emission": {"count": 260, "start_frame": 1, "end_frame": 120, "lifetime": 38, "lifetime_randomness": 0.35, "mode": "continuous", "source": "faces"},
            "velocity": {"normal": 4.2, "tangential": 0.6, "random": 1.8, "directional": [0.0, 2.5, 0.0]},
            "physics": {"gravity": [0.0, -9.81, 0.0], "drag": 0.04, "brownian": 0.15, "substeps": 2},
            "collisions": {"enabled": True, "ground_plane": True, "bounce": 0.65, "friction": 0.2, "secondary_emission": True, "secondary_count": 2},
            "rendering": {
                "mode": "sprites", "size": 0.06, "velocity_align": True, "trails": True, "trail_length": 5,
                "color_over_lifetime": [
                    {"t": 0.0, "color": "#fff5aa", "opacity": 1.0},
                    {"t": 0.45, "color": "#ff8822", "opacity": 0.9},
                    {"t": 1.0, "color": "#aa1800", "opacity": 0.0},
                ],
            },
        },
    },
    "dust": {
        "label": "Floating Dust",
        "patch": {
            "emission": {"count": 180, "start_frame": 1, "end_frame": 120, "lifetime": 90, "lifetime_randomness": 0.3, "mode": "continuous", "source": "volume"},
            "velocity": {"normal": 0.2, "random": 0.35, "directional": [0.0, 0.15, 0.0]},
            "physics": {"gravity": [0.0, -0.25, 0.0], "drag": 0.25, "brownian": 0.45, "substeps": 1},
            "collisions": {"enabled": False},
            "rendering": {
                "mode": "points", "size": 0.05, "trails": False,
                "color_over_lifetime": [
                    {"t": 0.0, "color": "#e8e0cf", "opacity": 0.0},
                    {"t": 0.25, "color": "#dfd4bd", "opacity": 0.55},
                    {"t": 1.0, "color": "#c9bca0", "opacity": 0.0},
                ],
            },
        },
    },
    "smoke": {
        "label": "Smoke Plume",
        "patch": {
            "emission": {"count": 160, "start_frame": 1, "end_frame": 120, "lifetime": 80, "lifetime_randomness": 0.25, "mode": "continuous", "source": "faces"},
            "velocity": {"normal": 1.2, "random": 0.4, "directional": [0.0, 1.4, 0.0]},
            "physics": {"gravity": [0.0, 0.6, 0.0], "drag": 0.18, "brownian": 0.3, "substeps": 1},
            "rendering": {
                "mode": "sprites", "size": 0.22, "size_randomness": 0.35,
                "color_over_lifetime": [
                    {"t": 0.0, "color": "#999999", "opacity": 0.5},
                    {"t": 0.5, "color": "#666666", "opacity": 0.35},
                    {"t": 1.0, "color": "#444444", "opacity": 0.0},
                ],
                "scale_over_lifetime": [
                    {"t": 0.0, "scale": 0.6},
                    {"t": 0.6, "scale": 1.6},
                    {"t": 1.0, "scale": 2.4},
                ],
            },
        },
    },
    "debris": {
        "label": "Burst Debris",
        "patch": {
            "emission": {"count": 120, "start_frame": 1, "end_frame": 120, "lifetime": 90, "mode": "burst", "burst_frame": 1, "burst_count": 120, "source": "faces"},
            "velocity": {"normal": 5.0, "random": 2.2, "angular_velocity": 3.5},
            "physics": {"gravity": [0.0, -9.81, 0.0], "mass": 2.0, "drag": 0.02, "substeps": 2},
            "collisions": {"enabled": True, "ground_plane": True, "bounce": 0.35, "friction": 0.6},
            "rendering": {"mode": "mesh_instance", "size": 0.12, "size_randomness": 0.45, "orientation": "random"},
        },
    },
}

HAIR_PRESETS: dict[str, dict[str, Any]] = {
    "character_hair": {
        "label": "Character Hair",
        "patch": {
            "generation": {"count": 140, "length": 0.42, "segments": 9, "region": "scalp", "root_distribution": "uniform"},
            "styling": {"root_thickness": 0.012, "tip_thickness": 0.002, "clumping": 0.35, "wave": 0.08, "frizz": 0.04, "length_variation": 0.15},
            "children": {"mode": "interpolated", "viewport_count": 6, "render_count": 20, "radius": 0.05, "clumping": 0.4},
            "dynamics": {"enabled": True, "bending_stiffness": 0.65, "damping": 0.14, "root_pinning": 1.0, "collision_enabled": True},
            "rendering": {"root_color": "#24160e", "tip_color": "#5e3c24", "color_variation": 0.12, "roughness": 0.4, "scattering": 0.35},
        },
    },
    "eyebrows": {
        "label": "Eyebrows",
        "patch": {
            "generation": {"count": 48, "length": 0.045, "segments": 4, "region": "custom", "root_distribution": "uniform"},
            "styling": {"root_thickness": 0.005, "tip_thickness": 0.001, "clumping": 0.15, "frizz": 0.02, "length_variation": 0.1},
            "children": {"mode": "simple", "viewport_count": 3, "render_count": 8, "radius": 0.012},
            "dynamics": {"enabled": False},
            "rendering": {"root_color": "#1e140e", "tip_color": "#2b1d14", "color_variation": 0.08},
        },
    },
    "animal_fur": {
        "label": "Animal Fur",
        "patch": {
            "generation": {"count": 220, "length": 0.14, "segments": 5, "region": "full", "root_distribution": "uniform"},
            "styling": {"root_thickness": 0.01, "tip_thickness": 0.0015, "clumping": 0.42, "frizz": 0.14, "roughness": 0.1, "flyaways": 0.08, "length_variation": 0.22},
            "children": {"mode": "interpolated", "viewport_count": 8, "render_count": 28, "radius": 0.055, "clumping": 0.45, "roughness": 0.08},
            "dynamics": {"enabled": True, "bending_stiffness": 0.85, "damping": 0.2, "root_pinning": 1.0, "collision_enabled": True},
            "rendering": {"root_color": "#5c3b20", "tip_color": "#c99a64", "color_variation": 0.22, "roughness": 0.55, "scattering": 0.45},
        },
    },
    "curly_hair": {
        "label": "Curly Hair",
        "patch": {
            "generation": {"count": 110, "length": 0.36, "segments": 12, "region": "scalp"},
            "styling": {"root_thickness": 0.011, "tip_thickness": 0.003, "clumping": 0.5, "curl": 0.35, "spiral": 0.25, "frizz": 0.12},
            "children": {"mode": "interpolated", "viewport_count": 5, "render_count": 18, "radius": 0.045, "clumping": 0.55, "kink_amplitude": 0.04, "kink_frequency": 4.0},
            "dynamics": {"enabled": True, "bending_stiffness": 0.55, "damping": 0.16, "root_pinning": 1.0},
            "rendering": {"root_color": "#1a110c", "tip_color": "#3d2618", "color_variation": 0.15},
        },
    },
}


def deep_merge(target: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(target)
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def compute_hash(payload: Any) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


class ParticleStore:
    """In-memory authoritative store for ParticleSystemAssets, SceneAttachments, and ForceFields."""

    def __init__(self) -> None:
        self.assets: dict[str, dict[str, Any]] = {}
        self.attachments: dict[str, dict[str, Any]] = {}
        self.force_fields: dict[str, dict[str, Any]] = {}
        self.clipboard: dict[str, Any] | None = None

    # ---- Asset CRUD ----

    def create_asset(
        self,
        *,
        name: str,
        system_type: str,
        folder: str = "content",
        preset: str | None = None,
        settings: dict[str, Any] | None = None,
        modifiers: list[dict[str, Any]] | None = None,
        material_ref: str = "",
        object_refs: list[str] | None = None,
        asset_id: str | None = None,
    ) -> dict[str, Any]:
        st = str(system_type or "emitter").strip().lower()
        if st not in SYSTEM_TYPES:
            raise ValueError(f"Invalid system_type {system_type!r}; expected 'emitter' or 'hair'")
        clean_name = str(name or "").strip() or ("HairSystem" if st == "hair" else "EmitterSystem")
        base_settings = default_settings_for(st)
        if preset:
            pmap = HAIR_PRESETS if st == "hair" else EMITTER_PRESETS
            if preset in pmap:
                base_settings = deep_merge(base_settings, pmap[preset]["patch"])
        if settings:
            base_settings = deep_merge(base_settings, settings)
        mods = copy.deepcopy(modifiers) if modifiers is not None else (default_hair_modifiers() if st == "hair" else [])
        now = time.time()
        aid = asset_id or _uid("psys")
        asset = {
            "id": aid,
            "name": clean_name,
            "system_type": st,
            "folder": str(folder or "content"),
            "version": SCHEMA_VERSION,
            "settings": base_settings,
            "modifiers": mods,
            "material_ref": str(material_ref or ""),
            "object_refs": list(object_refs or []),
            "created_at": now,
            "updated_at": now,
        }
        asset["settings_hash"] = self._asset_hash(asset)
        self.assets[aid] = asset
        return copy.deepcopy(asset)

    def _asset_hash(self, asset: dict[str, Any]) -> str:
        return compute_hash({
            "system_type": asset["system_type"],
            "settings": asset["settings"],
            "modifiers": asset.get("modifiers", []),
            "material_ref": asset.get("material_ref", ""),
            "object_refs": asset.get("object_refs", []),
        })

    def get_asset(self, asset_id: str) -> dict[str, Any] | None:
        a = self.assets.get(asset_id)
        return copy.deepcopy(a) if a else None

    def list_assets(self, folder: str | None = None, system_type: str | None = None) -> list[dict[str, Any]]:
        out = []
        for a in self.assets.values():
            if folder and a["folder"] != folder:
                continue
            if system_type and a["system_type"] != system_type:
                continue
            out.append(copy.deepcopy(a))
        out.sort(key=lambda x: (x["folder"], x["name"].lower(), x["id"]))
        return out

    def update_asset(
        self,
        asset_id: str,
        *,
        name: str | None = None,
        folder: str | None = None,
        settings_patch: dict[str, Any] | None = None,
        modifiers: list[dict[str, Any]] | None = None,
        material_ref: str | None = None,
        object_refs: list[str] | None = None,
    ) -> tuple[dict[str, Any], bool]:
        """Update asset and return (updated_asset, settings_changed)."""
        a = self.assets.get(asset_id)
        if not a:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        old_hash = a["settings_hash"]
        if name is not None and str(name).strip():
            a["name"] = str(name).strip()
        if folder is not None and str(folder).strip():
            a["folder"] = str(folder).strip()
        if settings_patch:
            a["settings"] = deep_merge(a["settings"], settings_patch)
        if modifiers is not None:
            a["modifiers"] = copy.deepcopy(modifiers)
        if material_ref is not None:
            a["material_ref"] = str(material_ref)
        if object_refs is not None:
            a["object_refs"] = list(object_refs)
        a["updated_at"] = time.time()
        a["settings_hash"] = self._asset_hash(a)
        changed = a["settings_hash"] != old_hash
        return copy.deepcopy(a), changed

    def reset_asset_section(self, asset_id: str, section: str, prop: str | None = None) -> tuple[dict[str, Any], bool]:
        a = self.assets.get(asset_id)
        if not a:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        defaults = default_settings_for(a["system_type"])
        if section not in defaults:
            raise ValueError(f"Unknown section {section!r} for {a['system_type']}")
        old_hash = a["settings_hash"]
        if prop is not None:
            if prop not in defaults[section]:
                raise ValueError(f"Unknown property {prop!r} in section {section!r}")
            a["settings"].setdefault(section, {})[prop] = copy.deepcopy(defaults[section][prop])
        else:
            a["settings"][section] = copy.deepcopy(defaults[section])
        a["updated_at"] = time.time()
        a["settings_hash"] = self._asset_hash(a)
        return copy.deepcopy(a), (a["settings_hash"] != old_hash)

    def apply_preset(self, asset_id: str, preset_id: str) -> tuple[dict[str, Any], bool]:
        a = self.assets.get(asset_id)
        if not a:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        pmap = HAIR_PRESETS if a["system_type"] == "hair" else EMITTER_PRESETS
        if preset_id not in pmap:
            raise ValueError(f"Unknown preset {preset_id!r} for {a['system_type']}")
        return self.update_asset(asset_id, settings_patch=pmap[preset_id]["patch"])

    def duplicate_asset(self, asset_id: str, *, name: str | None = None, folder: str | None = None) -> dict[str, Any]:
        src = self.assets.get(asset_id)
        if not src:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        return self.create_asset(
            name=name or f"{src['name']} Copy",
            system_type=src["system_type"],
            folder=folder or src["folder"],
            settings=src["settings"],
            modifiers=src.get("modifiers", []),
            material_ref=src.get("material_ref", ""),
            object_refs=src.get("object_refs", []),
        )

    def delete_asset(self, asset_id: str) -> bool:
        if asset_id not in self.assets:
            return False
        del self.assets[asset_id]
        # Attachments pointing to this asset stay in the scene with missing-asset indicator.
        return True

    def copy_settings(self, asset_id: str) -> dict[str, Any]:
        a = self.assets.get(asset_id)
        if not a:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        self.clipboard = {
            "system_type": a["system_type"],
            "settings": copy.deepcopy(a["settings"]),
            "modifiers": copy.deepcopy(a.get("modifiers", [])),
        }
        return copy.deepcopy(self.clipboard)

    def paste_settings(self, asset_id: str) -> tuple[dict[str, Any], bool]:
        if not self.clipboard:
            raise ValueError("Clipboard is empty")
        a = self.assets.get(asset_id)
        if not a:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        if self.clipboard["system_type"] != a["system_type"]:
            raise ValueError(f"Cannot paste {self.clipboard['system_type']} settings onto {a['system_type']} system")
        return self.update_asset(
            asset_id,
            settings_patch=self.clipboard["settings"],
            modifiers=self.clipboard["modifiers"],
        )

    # ---- Scene Attachment CRUD ----

    def attach(
        self,
        *,
        mesh_id: str,
        mesh_name: str,
        asset_id: str,
        name: str | None = None,
        local_overrides: dict[str, Any] | None = None,
        attachment_id: str | None = None,
    ) -> dict[str, Any]:
        asset = self.assets.get(asset_id)
        if not asset:
            raise KeyError(f"Particle system asset not found: {asset_id}")
        existing = self.list_attachments(mesh_id=mesh_id)
        order = max((e["order"] for e in existing), default=-1) + 1
        att_id = attachment_id or _uid("patt")
        att = {
            "id": att_id,
            "mesh_id": str(mesh_id),
            "mesh_name": str(mesh_name or mesh_id),
            "asset_id": asset_id,
            "name": str(name or asset["name"]).strip() or asset["name"],
            "enabled": True,
            "viewport_visible": True,
            "render_visible": True,
            "order": order,
            "local_overrides": copy.deepcopy(local_overrides or {}),
            "cache_id": att_id,
            "cache_status": "unbaked",
            "geometry_hash": "",
            "created_at": time.time(),
        }
        self.attachments[att_id] = att
        return self._hydrate_attachment(att)

    def _hydrate_attachment(self, att: dict[str, Any]) -> dict[str, Any]:
        row = copy.deepcopy(att)
        asset = self.assets.get(att["asset_id"])
        row["missing_asset"] = asset is None
        row["system_type"] = asset["system_type"] if asset else "emitter"
        row["asset_name"] = asset["name"] if asset else None
        row["asset_folder"] = asset["folder"] if asset else None
        return row

    def get_attachment(self, attachment_id: str) -> dict[str, Any] | None:
        att = self.attachments.get(attachment_id)
        return self._hydrate_attachment(att) if att else None

    def list_attachments(self, mesh_id: str | None = None) -> list[dict[str, Any]]:
        out = []
        for att in self.attachments.values():
            if mesh_id is not None and att["mesh_id"] != mesh_id:
                continue
            out.append(self._hydrate_attachment(att))
        out.sort(key=lambda x: (x["mesh_id"], x["order"], x["id"]))
        return out

    def effective_settings(self, attachment_id: str) -> tuple[dict[str, Any], str]:
        """Return (effective_settings, combined_hash) for an attachment."""
        att = self.attachments.get(attachment_id)
        if not att:
            raise KeyError(f"Attachment not found: {attachment_id}")
        asset = self.assets.get(att["asset_id"])
        if not asset:
            raise KeyError(f"Missing asset {att['asset_id']} for attachment {attachment_id}")
        eff = deep_merge(asset["settings"], att.get("local_overrides") or {})
        h = compute_hash({
            "asset_hash": asset["settings_hash"],
            "overrides": att.get("local_overrides") or {},
        })
        return eff, h

    def update_attachment(
        self,
        attachment_id: str,
        *,
        name: str | None = None,
        enabled: bool | None = None,
        viewport_visible: bool | None = None,
        render_visible: bool | None = None,
        local_overrides: dict[str, Any] | None = None,
        asset_id: str | None = None,
        mesh_name: str | None = None,
    ) -> tuple[dict[str, Any], bool]:
        att = self.attachments.get(attachment_id)
        if not att:
            raise KeyError(f"Attachment not found: {attachment_id}")
        invalidated = False
        if name is not None and str(name).strip():
            att["name"] = str(name).strip()
        if enabled is not None:
            att["enabled"] = bool(enabled)
        if viewport_visible is not None:
            att["viewport_visible"] = bool(viewport_visible)
        if render_visible is not None:
            att["render_visible"] = bool(render_visible)
        if mesh_name is not None:
            att["mesh_name"] = str(mesh_name)
        if asset_id is not None:
            if asset_id not in self.assets:
                raise KeyError(f"Asset not found: {asset_id}")
            if att["asset_id"] != asset_id:
                att["asset_id"] = asset_id
                invalidated = True
        if local_overrides is not None:
            att["local_overrides"] = deep_merge(att.get("local_overrides") or {}, local_overrides)
            invalidated = True
        return self._hydrate_attachment(att), invalidated

    def duplicate_attachment(self, attachment_id: str, *, duplicate_asset: bool = False) -> dict[str, Any]:
        src = self.attachments.get(attachment_id)
        if not src:
            raise KeyError(f"Attachment not found: {attachment_id}")
        target_asset_id = src["asset_id"]
        if duplicate_asset and target_asset_id in self.assets:
            new_asset = self.duplicate_asset(target_asset_id)
            target_asset_id = new_asset["id"]
        return self.attach(
            mesh_id=src["mesh_id"],
            mesh_name=src["mesh_name"],
            asset_id=target_asset_id,
            name=f"{src['name']} Copy",
            local_overrides=src.get("local_overrides") or {},
        )

    def detach(self, attachment_id: str) -> bool:
        """Remove attachment from mesh while leaving the Content Browser asset intact."""
        att = self.attachments.pop(attachment_id, None)
        if not att:
            return False
        # Re-pack orders for that mesh
        siblings = sorted(
            (a for a in self.attachments.values() if a["mesh_id"] == att["mesh_id"]),
            key=lambda x: x["order"],
        )
        for idx, s in enumerate(siblings):
            s["order"] = idx
        return True

    def reorder_attachments(self, mesh_id: str, ordered_ids: list[str]) -> list[dict[str, Any]]:
        siblings = {a["id"]: a for a in self.attachments.values() if a["mesh_id"] == mesh_id}
        rank = 0
        for aid in ordered_ids:
            if aid in siblings:
                siblings[aid]["order"] = rank
                rank += 1
        for aid, a in siblings.items():
            if aid not in ordered_ids:
                a["order"] = rank
                rank += 1
        return self.list_attachments(mesh_id=mesh_id)

    # ---- Force Fields CRUD ----

    def create_force_field(
        self,
        *,
        name: str = "Wind Field",
        field_type: str = "wind",
        position: list[float] | None = None,
        direction: list[float] | None = None,
        strength: float = 5.0,
        falloff: float = 1.0,
        radius: float = 10.0,
        noise_scale: float = 1.0,
        enabled: bool = True,
        field_id: str | None = None,
    ) -> dict[str, Any]:
        ft = str(field_type or "wind").strip().lower()
        if ft not in FORCE_FIELD_TYPES:
            raise ValueError(f"Invalid force field type {field_type!r}")
        fid = field_id or _uid("ff")
        ff = {
            "id": fid,
            "name": str(name or f"{ft.title()} Field").strip(),
            "field_type": ft,
            "position": [float(x) for x in (position or [0.0, 1.0, 0.0])[:3]],
            "direction": [float(x) for x in (direction or [1.0, 0.0, 0.0])[:3]],
            "strength": float(strength),
            "falloff": float(falloff),
            "radius": max(0.01, float(radius)),
            "noise_scale": max(0.01, float(noise_scale)),
            "enabled": bool(enabled),
        }
        self.force_fields[fid] = ff
        return copy.deepcopy(ff)

    def update_force_field(self, field_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        ff = self.force_fields.get(field_id)
        if not ff:
            raise KeyError(f"Force field not found: {field_id}")
        for k in ("name", "field_type", "strength", "falloff", "radius", "noise_scale", "enabled"):
            if k in patch:
                if k == "field_type" and patch[k] not in FORCE_FIELD_TYPES:
                    raise ValueError(f"Invalid force field type {patch[k]!r}")
                ff[k] = patch[k]
        for k in ("position", "direction"):
            if k in patch and isinstance(patch[k], (list, tuple)) and len(patch[k]) >= 3:
                ff[k] = [float(patch[k][0]), float(patch[k][1]), float(patch[k][2])]
        return copy.deepcopy(ff)

    def delete_force_field(self, field_id: str) -> bool:
        return self.force_fields.pop(field_id, None) is not None

    def list_force_fields(self) -> list[dict[str, Any]]:
        return [copy.deepcopy(f) for f in self.force_fields.values()]

    # ---- Project Serialization ----

    def serialize(self) -> dict[str, Any]:
        return {
            "version": SCHEMA_VERSION,
            "assets": list(copy.deepcopy(self.assets).values()),
            "attachments": list(copy.deepcopy(self.attachments).values()),
            "force_fields": list(copy.deepcopy(self.force_fields).values()),
        }

    def deserialize(self, data: dict[str, Any], *, clear: bool = True) -> dict[str, Any]:
        if clear:
            self.assets.clear()
            self.attachments.clear()
            self.force_fields.clear()
        for a in data.get("assets") or []:
            st = a.get("system_type", "emitter")
            merged = deep_merge(default_settings_for(st), a.get("settings") or {})
            row = {
                "id": a["id"],
                "name": a.get("name", "ParticleSystem"),
                "system_type": st,
                "folder": a.get("folder", "content"),
                "version": int(a.get("version", SCHEMA_VERSION)),
                "settings": merged,
                "modifiers": copy.deepcopy(a.get("modifiers") or (default_hair_modifiers() if st == "hair" else [])),
                "material_ref": a.get("material_ref", ""),
                "object_refs": list(a.get("object_refs") or []),
                "created_at": float(a.get("created_at", time.time())),
                "updated_at": float(a.get("updated_at", time.time())),
            }
            row["settings_hash"] = self._asset_hash(row)
            self.assets[row["id"]] = row
        for att in data.get("attachments") or []:
            row = {
                "id": att["id"],
                "mesh_id": str(att["mesh_id"]),
                "mesh_name": str(att.get("mesh_name", att["mesh_id"])),
                "asset_id": str(att["asset_id"]),
                "name": str(att.get("name", "ParticleSystem")),
                "enabled": bool(att.get("enabled", True)),
                "viewport_visible": bool(att.get("viewport_visible", True)),
                "render_visible": bool(att.get("render_visible", True)),
                "order": int(att.get("order", 0)),
                "local_overrides": copy.deepcopy(att.get("local_overrides") or {}),
                "cache_id": att.get("cache_id", att["id"]),
                "cache_status": "unbaked",
                "geometry_hash": str(att.get("geometry_hash", "")),
                "created_at": float(att.get("created_at", time.time())),
            }
            self.attachments[row["id"]] = row
        for ff in data.get("force_fields") or []:
            self.create_force_field(
                field_id=ff.get("id"),
                name=ff.get("name", "Force Field"),
                field_type=ff.get("field_type", "wind"),
                position=ff.get("position"),
                direction=ff.get("direction"),
                strength=ff.get("strength", 5.0),
                falloff=ff.get("falloff", 1.0),
                radius=ff.get("radius", 10.0),
                noise_scale=ff.get("noise_scale", 1.0),
                enabled=ff.get("enabled", True),
            )
        return {
            "assets": len(self.assets),
            "attachments": len(self.attachments),
            "force_fields": len(self.force_fields),
        }


STORE = ParticleStore()
