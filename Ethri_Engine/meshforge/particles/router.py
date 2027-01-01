"""Ethri Particle System — FastAPI Router (/api/particles/*)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query

from .cache import CACHE
from .emitter import simulate_emitter_frame
from .hair import HAIR
from .pcg_bridge import particles_from_pcg, particles_to_pcg
from .models import (
    compute_hash,
    EMITTER_PRESETS,
    FORCE_FIELD_TYPES,
    GROOM_BRUSHES,
    HAIR_PRESETS,
    STORE,
    STYLING_MODIFIER_TYPES,
    SYSTEM_TYPES,
    default_emitter_settings,
    default_hair_settings,
)


def _maybe_pcg_export(attachment_id: str, eff: dict[str, Any], frame: int, mesh_geom: Any, data: dict[str, Any]) -> None:
    pcg = (eff or {}).get("pcg") or {}
    if not pcg.get("export_to_pcg"):
        data["pcg_export"] = None
        return
    mode = str(pcg.get("pcg_export_mode", "points") or "points")
    try:
        data["pcg_export"] = particles_to_pcg(
            attachment_id,
            frame=frame,
            mode=mode,
            mesh_geom=mesh_geom,
        )
    except Exception as exc:
        data["pcg_export"] = {"ok": False, "error": str(exc), "mode": mode}

router = APIRouter(prefix="/api/particles", tags=["particles"])


def _invalidate_for_asset(asset_id: str) -> None:
    for att in STORE.attachments.values():
        if att["asset_id"] == asset_id:
            info = CACHE.invalidate(att["id"])
            att["cache_status"] = info["status"]


def _invalidate_all_attachments() -> None:
    for att in STORE.attachments.values():
        info = CACHE.invalidate(att["id"])
        att["cache_status"] = info["status"]


@router.get("/schema")
def api_schema() -> dict[str, Any]:
    return {
        "ok": True,
        "system_types": list(SYSTEM_TYPES),
        "force_field_types": list(FORCE_FIELD_TYPES),
        "groom_brushes": list(GROOM_BRUSHES),
        "styling_modifier_types": list(STYLING_MODIFIER_TYPES),
        "presets": {
            "emitter": {k: {"label": v["label"]} for k, v in EMITTER_PRESETS.items()},
            "hair": {k: {"label": v["label"]} for k, v in HAIR_PRESETS.items()},
        },
        "defaults": {
            "emitter": default_emitter_settings(),
            "hair": default_hair_settings(),
        },
    }


@router.get("/state")
def api_state(mesh_id: str | None = Query(default=None)) -> dict[str, Any]:
    return {
        "ok": True,
        "assets": STORE.list_assets(),
        "attachments": [{**a, "cache_status": CACHE.status(a["id"])["status"], "cache_info": CACHE.status(a["id"])} for a in STORE.list_attachments(mesh_id=mesh_id)],
        "force_fields": STORE.list_force_fields(),
        "has_clipboard": STORE.clipboard is not None,
        "clipboard_type": STORE.clipboard["system_type"] if STORE.clipboard else None,
    }


# ---- Assets ----

@router.get("/assets")
def api_list_assets(folder: str | None = None, system_type: str | None = None) -> dict[str, Any]:
    return {"ok": True, "assets": STORE.list_assets(folder=folder, system_type=system_type)}


@router.post("/assets")
def api_create_asset(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        asset = STORE.create_asset(
            name=body.get("name", ""),
            system_type=body.get("system_type", "emitter"),
            folder=body.get("folder", "content"),
            preset=body.get("preset"),
            settings=body.get("settings"),
            modifiers=body.get("modifiers"),
            material_ref=body.get("material_ref", ""),
            object_refs=body.get("object_refs"),
            asset_id=body.get("id"),
        )
        attachment = None
        if body.get("attach_mesh_id"):
            attachment = STORE.attach(
                mesh_id=str(body["attach_mesh_id"]),
                mesh_name=str(body.get("attach_mesh_name", body["attach_mesh_id"])),
                asset_id=asset["id"],
                name=asset["name"],
            )
        return {"ok": True, "asset": asset, "attachment": attachment}
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/assets/{asset_id}")
def api_get_asset(asset_id: str) -> dict[str, Any]:
    a = STORE.get_asset(asset_id)
    if not a:
        raise HTTPException(status_code=404, detail=f"Asset not found: {asset_id}")
    return {"ok": True, "asset": a}


@router.patch("/assets/{asset_id}")
def api_update_asset(asset_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        asset, changed = STORE.update_asset(
            asset_id,
            name=body.get("name"),
            folder=body.get("folder"),
            settings_patch=body.get("settings"),
            modifiers=body.get("modifiers"),
            material_ref=body.get("material_ref"),
            object_refs=body.get("object_refs"),
        )
        if changed:
            _invalidate_for_asset(asset_id)
        return {"ok": True, "asset": asset, "cache_invalidated": changed}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/assets/{asset_id}/duplicate")
def api_duplicate_asset(asset_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        asset = STORE.duplicate_asset(asset_id, name=body.get("name"), folder=body.get("folder"))
        return {"ok": True, "asset": asset}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/assets/{asset_id}")
def api_delete_asset(asset_id: str) -> dict[str, Any]:
    ok = STORE.delete_asset(asset_id)
    if not ok:
        raise HTTPException(status_code=404, detail=f"Asset not found: {asset_id}")
    return {"ok": True, "deleted": asset_id}


@router.post("/assets/{asset_id}/reset")
def api_reset_asset(asset_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        asset, changed = STORE.reset_asset_section(asset_id, str(body.get("section", "")), body.get("property"))
        if changed:
            _invalidate_for_asset(asset_id)
        return {"ok": True, "asset": asset, "cache_invalidated": changed}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/assets/{asset_id}/preset")
def api_apply_preset(asset_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        asset, changed = STORE.apply_preset(asset_id, str(body.get("preset", "")))
        if changed:
            _invalidate_for_asset(asset_id)
        return {"ok": True, "asset": asset, "cache_invalidated": changed}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/assets/{asset_id}/copy")
def api_copy_settings(asset_id: str) -> dict[str, Any]:
    try:
        clip = STORE.copy_settings(asset_id)
        return {"ok": True, "system_type": clip["system_type"]}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/assets/{asset_id}/paste")
def api_paste_settings(asset_id: str) -> dict[str, Any]:
    try:
        asset, changed = STORE.paste_settings(asset_id)
        if changed:
            _invalidate_for_asset(asset_id)
        return {"ok": True, "asset": asset, "cache_invalidated": changed}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


# ---- Scene Attachments ----

@router.get("/attachments")
def api_list_attachments(mesh_id: str | None = None) -> dict[str, Any]:
    return {"ok": True, "attachments": STORE.list_attachments(mesh_id=mesh_id)}


@router.post("/attachments")
def api_attach(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        att = STORE.attach(
            mesh_id=str(body.get("mesh_id", "")),
            mesh_name=str(body.get("mesh_name", body.get("mesh_id", ""))),
            asset_id=str(body.get("asset_id", "")),
            name=body.get("name"),
            local_overrides=body.get("local_overrides"),
            attachment_id=body.get("id"),
        )
        return {"ok": True, "attachment": att}
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.patch("/attachments/{attachment_id}")
def api_update_attachment(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        att, inv = STORE.update_attachment(
            attachment_id,
            name=body.get("name"),
            enabled=body.get("enabled"),
            viewport_visible=body.get("viewport_visible"),
            render_visible=body.get("render_visible"),
            local_overrides=body.get("local_overrides"),
            asset_id=body.get("asset_id"),
            mesh_name=body.get("mesh_name"),
        )
        return {"ok": True, "attachment": att, "cache_invalidated": inv}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/attachments/{attachment_id}/duplicate")
def api_duplicate_attachment(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        att = STORE.duplicate_attachment(attachment_id, duplicate_asset=bool(body.get("duplicate_asset", False)))
        return {"ok": True, "attachment": att}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/attachments/{attachment_id}")
def api_detach(attachment_id: str) -> dict[str, Any]:
    ok = STORE.detach(attachment_id)
    if not ok:
        raise HTTPException(status_code=404, detail=f"Attachment not found: {attachment_id}")
    return {"ok": True, "detached": attachment_id}


@router.post("/attachments/reorder")
def api_reorder(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    mesh_id = str(body.get("mesh_id", ""))
    order = list(body.get("order") or [])
    atts = STORE.reorder_attachments(mesh_id, order)
    return {"ok": True, "attachments": atts}


# ---- Force Fields ----

@router.get("/force-fields")
def api_list_force_fields() -> dict[str, Any]:
    return {"ok": True, "force_fields": STORE.list_force_fields()}


@router.post("/force-fields")
def api_create_force_field(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        ff = STORE.create_force_field(
            name=body.get("name", "Wind Field"),
            field_type=body.get("field_type", "wind"),
            position=body.get("position"),
            direction=body.get("direction"),
            strength=body.get("strength", 5.0),
            falloff=body.get("falloff", 1.0),
            radius=body.get("radius", 10.0),
            noise_scale=body.get("noise_scale", 1.0),
            enabled=body.get("enabled", True),
            field_id=body.get("id"),
        )
        _invalidate_all_attachments()
        return {"ok": True, "force_field": ff}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.patch("/force-fields/{field_id}")
def api_update_force_field(field_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        ff = STORE.update_force_field(field_id, body)
        _invalidate_all_attachments()
        return {"ok": True, "force_field": ff}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/force-fields/{field_id}")
def api_delete_force_field(field_id: str) -> dict[str, Any]:
    ok = STORE.delete_force_field(field_id)
    if not ok:
        raise HTTPException(status_code=404, detail=f"Force field not found: {field_id}")
    return {"ok": True, "deleted": field_id}


# ---- Project Serialization ----

@router.get("/project")
def api_export_project() -> dict[str, Any]:
    return {"ok": True, "data": STORE.serialize()}


@router.post("/project")
def api_import_project(body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    counts = STORE.deserialize(body.get("data", body), clear=bool(body.get("clear", True)))
    return {"ok": True, "counts": counts}


# ---- Simulation, Timeline & Cache ----

def _geometry_hash(mesh_geom: dict[str, Any] | None) -> str:
    if not mesh_geom:
        return "default"
    return compute_hash({
        "center": mesh_geom.get("center"),
        "size": mesh_geom.get("size"),
        "vcount": len(mesh_geom.get("vertices") or []),
        "v0": (mesh_geom.get("vertices") or [None])[0],
    })


@router.post("/simulate/{attachment_id}")
def api_simulate(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    att = STORE.get_attachment(attachment_id)
    if not att:
        raise HTTPException(status_code=404, detail=f"Attachment not found: {attachment_id}")
    if att["missing_asset"]:
        raise HTTPException(status_code=400, detail=f"Missing asset {att['asset_id']}")
    eff, s_hash = STORE.effective_settings(attachment_id)
    mesh_geom = body.get("mesh_geom")
    g_hash = _geometry_hash(mesh_geom)
    frame = max(1, int(body.get("frame", 1)))
    quality = str(body.get("quality", "viewport"))
    cam_dist = float(body.get("camera_distance", 8.0))
    colliders = body.get("colliders") or []
    pcg_points = body.get("pcg_points")

    # Check baked cache first
    cached = CACHE.seek(attachment_id, frame, s_hash, g_hash)
    if cached is not None:
        if isinstance(cached, dict):
            cached = dict(cached)
            cached["render_visible"] = bool(att.get("render_visible", True))
            cached["viewport_visible"] = bool(att.get("viewport_visible", True))
        return {"ok": True, "cached": True, "cache": CACHE.status(attachment_id), "frame_data": cached}

    # Update attachment status if cache was invalidated by geometry change
    if attachment_id in STORE.attachments:
        STORE.attachments[attachment_id]["cache_status"] = CACHE.status(attachment_id)["status"]
        STORE.attachments[attachment_id]["geometry_hash"] = g_hash

    if att["system_type"] == "emitter":
        data = simulate_emitter_frame(
            eff,
            frame,
            mesh_geom=mesh_geom,
            force_fields=STORE.list_force_fields(),
            colliders=colliders,
            pcg_points=pcg_points,
            quality=quality,
            camera_distance=cam_dist,
        )
        data["render_visible"] = bool(att.get("render_visible", True))
        data["viewport_visible"] = bool(att.get("viewport_visible", True))
        data["asset_material_ref"] = str(((STORE.get_asset(att["asset_id"]) or {}).get("material_ref")) or "")
        _maybe_pcg_export(attachment_id, eff, frame, mesh_geom, data)
        return {"ok": True, "cached": False, "cache": CACHE.status(attachment_id), "frame_data": data}
    asset = STORE.get_asset(att["asset_id"])
    data = HAIR.evaluate_frame(
        attachment_id, eff, (asset or {}).get("modifiers") or [], frame,
        mesh_geom=mesh_geom, force_fields=STORE.list_force_fields(), colliders=colliders,
        quality=quality, camera_distance=cam_dist,
    )
    data["render_visible"] = bool(att.get("render_visible", True))
    data["viewport_visible"] = bool(att.get("viewport_visible", True))
    data["asset_material_ref"] = str(((STORE.get_asset(att["asset_id"]) or {}).get("material_ref")) or "")
    _maybe_pcg_export(attachment_id, eff, frame, mesh_geom, data)
    return {"ok": True, "cached": False, "cache": CACHE.status(attachment_id), "frame_data": data}


@router.post("/bake/{attachment_id}")
def api_bake(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    att = STORE.get_attachment(attachment_id)
    if not att or att["missing_asset"]:
        raise HTTPException(status_code=404, detail=f"Attachment or asset not found: {attachment_id}")
    eff, s_hash = STORE.effective_settings(attachment_id)
    cache_cfg = eff.get("cache", {})
    sf = int(body.get("start_frame", cache_cfg.get("start_frame", 1)))
    ef = int(body.get("end_frame", cache_cfg.get("end_frame", 120)))
    disk = bool(body.get("disk_cache", cache_cfg.get("disk_cache", False)))
    if "background" in body and body.get("background") is not None:
        background = bool(body.get("background"))
    else:
        background = bool(cache_cfg.get("background_bake", False))
    mesh_geom = body.get("mesh_geom")
    g_hash = _geometry_hash(mesh_geom)
    colliders = body.get("colliders") or []
    pcg_points = body.get("pcg_points")
    ffs = STORE.list_force_fields()

    def _frame_fn(f: int) -> dict[str, Any]:
        if att["system_type"] == "emitter":
            return simulate_emitter_frame(eff, f, mesh_geom=mesh_geom, force_fields=ffs, colliders=colliders, pcg_points=pcg_points)
        asset = STORE.get_asset(att["asset_id"])
        return HAIR.evaluate_frame(attachment_id, eff, (asset or {}).get("modifiers") or [], f, mesh_geom=mesh_geom, force_fields=ffs, colliders=colliders)

    def _on_done(st: str) -> None:
        if attachment_id in STORE.attachments:
            STORE.attachments[attachment_id]["cache_status"] = st

    info = CACHE.bake(
        attachment_id,
        start_frame=sf,
        end_frame=ef,
        settings_hash=s_hash,
        geometry_hash=g_hash,
        disk_cache=disk,
        background=background,
        frame_fn=_frame_fn,
        on_done=_on_done,
    )
    if attachment_id in STORE.attachments:
        STORE.attachments[attachment_id]["cache_status"] = info["status"]
    return {"ok": True, "cache": info}


@router.post("/unbake/{attachment_id}")
def api_unbake(attachment_id: str) -> dict[str, Any]:
    info = CACHE.unbake(attachment_id)
    if attachment_id in STORE.attachments:
        STORE.attachments[attachment_id]["cache_status"] = info["status"]
    return {"ok": True, "cache": info}


@router.post("/reset/{attachment_id}")
def api_reset_sim(attachment_id: str) -> dict[str, Any]:
    HAIR.reset_dynamics(attachment_id)
    info = CACHE.unbake(attachment_id)
    if attachment_id in STORE.attachments:
        STORE.attachments[attachment_id]["cache_status"] = info["status"]
    return {"ok": True, "reset": True, "cache": info}


@router.get("/cache/{attachment_id}")
def api_cache_status(attachment_id: str) -> dict[str, Any]:
    return {"ok": True, "cache": CACHE.status(attachment_id)}


# ---- Hair Grooming Endpoints ----

@router.post("/hair/{attachment_id}/groom")
def api_hair_groom(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    att = STORE.get_attachment(attachment_id)
    if not att or att["missing_asset"] or att["system_type"] != "hair":
        raise HTTPException(status_code=400, detail="Attachment is not a valid Hair system")
    eff, _ = STORE.effective_settings(attachment_id)
    groom_cfg = eff.get("grooming", {})
    res = HAIR.apply_groom(
        attachment_id,
        eff,
        body.get("mesh_geom"),
        brush=str(body.get("brush", groom_cfg.get("brush", "comb"))),
        center=body.get("center") or [0.0, 1.0, 0.0],
        delta=body.get("delta"),
        radius=float(body.get("radius", groom_cfg.get("radius", 0.25))),
        strength=float(body.get("strength", groom_cfg.get("strength", 0.6))),
        falloff=str(body.get("falloff", groom_cfg.get("falloff", "smooth"))),
        pressure=float(body.get("pressure", groom_cfg.get("pressure", 1.0))),
        symmetry=str(body.get("symmetry", groom_cfg.get("symmetry", "none"))),
        preserve_length=bool(body.get("preserve_length", groom_cfg.get("preserve_length", True))),
    )
    CACHE.invalidate(attachment_id)
    asset = STORE.get_asset(att["asset_id"])
    frame_data = HAIR.evaluate_frame(
        attachment_id, eff, (asset or {}).get("modifiers") or [], int(body.get("frame", 1)),
        mesh_geom=body.get("mesh_geom"), force_fields=STORE.list_force_fields(),
    )
    return {"ok": True, "groom": res, "frame_data": frame_data}


@router.post("/hair/{attachment_id}/groom/undo")
def api_hair_groom_undo(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    res = HAIR.undo_groom(attachment_id)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Cannot undo"))
    CACHE.invalidate(attachment_id)
    att = STORE.get_attachment(attachment_id)
    eff, _ = STORE.effective_settings(attachment_id)
    asset = STORE.get_asset(att["asset_id"])
    frame_data = HAIR.evaluate_frame(
        attachment_id, eff, (asset or {}).get("modifiers") or [], int(body.get("frame", 1)),
        mesh_geom=body.get("mesh_geom"), force_fields=STORE.list_force_fields(),
    )
    return {"ok": True, "groom": res, "frame_data": frame_data}


@router.post("/hair/{attachment_id}/groom/redo")
def api_hair_groom_redo(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    res = HAIR.redo_groom(attachment_id)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Cannot redo"))
    CACHE.invalidate(attachment_id)
    att = STORE.get_attachment(attachment_id)
    eff, _ = STORE.effective_settings(attachment_id)
    asset = STORE.get_asset(att["asset_id"])
    frame_data = HAIR.evaluate_frame(
        attachment_id, eff, (asset or {}).get("modifiers") or [], int(body.get("frame", 1)),
        mesh_geom=body.get("mesh_geom"), force_fields=STORE.list_force_fields(),
    )
    return {"ok": True, "groom": res, "frame_data": frame_data}


# ---- Bidirectional PCG Integration ----

@router.post("/pcg/from-pcg/{attachment_id}")
def api_particles_from_pcg(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        return particles_from_pcg(
            attachment_id,
            body,
            frame=int(body.get("frame", 20)),
            apply_density_mask=bool(body.get("apply_density_mask", True)),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/pcg/to-pcg/{attachment_id}")
def api_particles_to_pcg(attachment_id: str, body: dict[str, Any] = Body(default_factory=dict)) -> dict[str, Any]:
    try:
        return particles_to_pcg(
            attachment_id,
            frame=int(body.get("frame", 20)),
            mode=str(body.get("mode", "points")),
            exclusion_radius=float(body.get("exclusion_radius", 1.2)),
            mesh_geom=body.get("mesh_geom"),
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
