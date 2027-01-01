"""Ethri Particle System — Bidirectional PCG Integration Bridge.

Allows PCG-generated points, masks, attributes, and meshes to drive Particle Systems
(e.g. fireflies/pollen/sparks spawned across a PCG forest), and allows Particle System
outputs (particle positions / collision hits) to be consumed by PCG as exclusion zones
or scatter seed points.
"""
from __future__ import annotations

from typing import Any

from .emitter import simulate_emitter_frame
from .hair import HAIR
from .models import STORE


def extract_pcg_points(pcg_payload: dict[str, Any]) -> tuple[list[list[float]], list[float]]:
    """Extract ([[x,y,z], ...], [weight, ...]) from a PCG layer or /api/pcg/generate response."""
    pts: list[list[float]] = []
    weights: list[float] = []

    raw_pts = pcg_payload.get("points") or pcg_payload.get("instances") or []
    if isinstance(raw_pts, list) and raw_pts:
        if isinstance(raw_pts[0], (int, float)):
            # Flat [x, y, z, yaw, scale, asset_idx, ...]
            stride = int(pcg_payload.get("stride", 6))
            for i in range(0, len(raw_pts) - 2, max(3, stride)):
                pts.append([float(raw_pts[i]), float(raw_pts[i + 1]), float(raw_pts[i + 2])])
                w = float(raw_pts[i + 4]) if (stride >= 5 and i + 4 < len(raw_pts)) else 1.0
                weights.append(max(0.05, w))
        elif isinstance(raw_pts[0], dict):
            for row in raw_pts:
                if "x" in row and "z" in row:
                    pts.append([float(row["x"]), float(row.get("y", 0.0)), float(row["z"])])
                    weights.append(max(0.05, float(row.get("weight", row.get("scale", 1.0)))))
                elif "pos" in row and len(row["pos"]) >= 3:
                    p = row["pos"]
                    pts.append([float(p[0]), float(p[1]), float(p[2])])
                    weights.append(max(0.05, float(row.get("weight", 1.0))))
        elif isinstance(raw_pts[0], (list, tuple)):
            for p in raw_pts:
                if len(p) >= 3:
                    pts.append([float(p[0]), float(p[1]), float(p[2])])
                    weights.append(max(0.05, float(p[3]) if len(p) >= 4 else 1.0))
    return pts, weights


def particles_from_pcg(
    attachment_id: str,
    pcg_payload: dict[str, Any],
    *,
    frame: int = 20,
    apply_density_mask: bool = True,
) -> dict[str, Any]:
    """Drive a Particle System attachment using PCG-generated points and density weights."""
    att = STORE.get_attachment(attachment_id)
    if not att or att["missing_asset"]:
        raise KeyError(f"Attachment or asset not found: {attachment_id}")
    pts, weights = extract_pcg_points(pcg_payload)
    if not pts:
        raise ValueError("No valid PCG points provided")

    if apply_density_mask:
        STORE.update_asset(
            att["asset_id"],
            settings_patch={
                "emission": {"density_mask_type": "attribute", "density_mask_name": pcg_payload.get("layer", "pcg_layer"), "density_mask_weights": weights[:512]},
                "pcg": {"source_pcg_layer": str(pcg_payload.get("layer", "pcg_layer")), "use_pcg_points": True, "use_pcg_density_mask": True},
            } if att["system_type"] == "emitter" else {
                "pcg": {"source_pcg_layer": str(pcg_payload.get("layer", "pcg_layer")), "use_pcg_density_mask": True},
            },
        )

    eff, _ = STORE.effective_settings(attachment_id)
    if att["system_type"] == "emitter":
        frame_data = simulate_emitter_frame(
            eff, frame,
            force_fields=STORE.list_force_fields(),
            pcg_points=pts,
        )
    else:
        asset = STORE.get_asset(att["asset_id"])
        xs = [p[0] for p in pts]; ys = [p[1] for p in pts]; zs = [p[2] for p in pts]
        geom = {
            "vertices": pts[:1000],
            "center": [(min(xs) + max(xs)) * 0.5, (min(ys) + max(ys)) * 0.5, (min(zs) + max(zs)) * 0.5],
            "size": [max(0.2, max(xs) - min(xs)), max(0.2, max(ys) - min(ys)), max(0.2, max(zs) - min(zs))],
        }
        frame_data = HAIR.evaluate_frame(attachment_id, eff, (asset or {}).get("modifiers") or [], frame, mesh_geom=geom)

    return {
        "ok": True,
        "pcg_point_count": len(pts),
        "frame_data": frame_data,
    }


def particles_to_pcg(
    attachment_id: str,
    *,
    frame: int = 20,
    mode: str = "points",
    exclusion_radius: float = 1.2,
    mesh_geom: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Export particle positions from an attachment as PCG scatter seeds or exclusion circles."""
    att = STORE.get_attachment(attachment_id)
    if not att or att["missing_asset"]:
        raise KeyError(f"Attachment or asset not found: {attachment_id}")
    eff, _ = STORE.effective_settings(attachment_id)
    if att["system_type"] == "emitter":
        fd = simulate_emitter_frame(eff, frame, mesh_geom=mesh_geom, force_fields=STORE.list_force_fields())
        pos = fd.get("positions") or []
        sizes = fd.get("sizes") or []
        pts = [{"x": pos[i * 3], "y": pos[i * 3 + 1], "z": pos[i * 3 + 2], "scale": sizes[i] if i < len(sizes) else 1.0} for i in range(len(pos) // 3)]
    else:
        asset = STORE.get_asset(att["asset_id"])
        fd = HAIR.evaluate_frame(attachment_id, eff, (asset or {}).get("modifiers") or [], frame, mesh_geom=mesh_geom)
        segs = fd.get("segments") or []
        pts = [{"x": segs[i], "y": segs[i + 1], "z": segs[i + 2], "scale": 1.0} for i in range(0, min(len(segs), 6000), 6)]

    exclusions = [[p["x"], p["z"], float(exclusion_radius)] for p in pts[:256]]
    return {
        "ok": True,
        "attachment_id": attachment_id,
        "mode": mode,
        "count": len(pts),
        "pcg_points": pts,
        "pcg_exclusions": exclusions,
    }
