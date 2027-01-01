"""Generate the 4 Ethri Particle System example .mfproj scenes."""
import json
import zipfile
from pathlib import Path
from meshforge.particles.models import ParticleStore

OUT_DIR = Path(__file__).resolve().parent.parent / "data" / "examples" / "particles"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def write_mfproj(filename: str, scene_objects: list, store: ParticleStore, pcg_layers: list | None = None):
    path = OUT_DIR / filename
    scene_json = {
        "version": 1,
        "name": filename.replace(".mfproj", ""),
        "objects": scene_objects,
        "materials": [],
    }
    cb_index = {
        "version": 1,
        "folders": [{"id": "fld_particles_ex", "name": "Particles", "parent": "content"}],
        "meshes": [],
        "entries": [
            {
                "id": a["id"],
                "particleAssetId": a["id"],
                "name": a["name"],
                "folder": a["folder"],
                "type": "particle_system",
                "systemKind": "particles",
                "particleType": a["system_type"],
            }
            for a in store.list_assets()
        ],
    }
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("scene.json", json.dumps(scene_json, indent=2))
        zf.writestr("materials.json", "[]")
        zf.writestr("scripts.json", json.dumps({"version": 1, "scripts": [], "blueprints": []}, indent=2))
        zf.writestr("content/index.json", json.dumps(cb_index, indent=2))
        zf.writestr("particles/project.json", json.dumps(store.serialize(), indent=2))
        if pcg_layers is not None:
            zf.writestr("pcg/layers.json", json.dumps({"version": 1, "layers": pcg_layers}, indent=2))
    print(f"Wrote {path} ({path.stat().st_size} bytes)")


# 1. Emitter Demo: Sparks + Floating Dust + Wind Force Field
s1 = ParticleStore()
a_sparks = s1.create_asset(name="Sparks", system_type="emitter", folder="fld_particles_ex", preset="sparks")
a_dust = s1.create_asset(name="Floating Dust", system_type="emitter", folder="fld_particles_ex", preset="dust")
s1.attach(mesh_id="MIT test head", mesh_name="MIT test head", asset_id=a_sparks["id"])
s1.attach(mesh_id="MIT test head", mesh_name="MIT test head", asset_id=a_dust["id"])
s1.create_force_field(name="Cross Wind", field_type="wind", position=[-2.0, 1.5, 0.0], direction=[1.0, 0.15, 0.0], strength=7.5, radius=16.0)
write_mfproj("emitter_sparks_dust.mfproj", [{"name": "MIT test head", "type": "primitive", "position": [0, 0.8, 0]}], s1)

# 2. Character Hair Demo: Character Hair + Eyebrows on character actor
s2 = ParticleStore()
a_hair = s2.create_asset(name="Character Hair", system_type="hair", folder="fld_particles_ex", preset="character_hair")
a_brows = s2.create_asset(name="Eyebrows", system_type="hair", folder="fld_particles_ex", preset="eyebrows")
s2.attach(mesh_id="CharacterHead", mesh_name="CharacterHead", asset_id=a_hair["id"])
s2.attach(mesh_id="CharacterHead", mesh_name="CharacterHead", asset_id=a_brows["id"])
write_mfproj("character_hair_demo.mfproj", [{"name": "CharacterHead", "type": "character", "position": [0, 1.6, 0]}], s2)

# 3. Animal Fur Demo: Dense Animal Fur
s3 = ParticleStore()
a_fur = s3.create_asset(name="Animal Fur", system_type="hair", folder="fld_particles_ex", preset="animal_fur")
s3.attach(mesh_id="CreatureBody", mesh_name="CreatureBody", asset_id=a_fur["id"])
write_mfproj("animal_fur_demo.mfproj", [{"name": "CreatureBody", "type": "mesh", "position": [0, 0.8, 0]}], s3)

# 4. PCG + Particles Demo: Forest PCG layer driving Floating Dust / Fireflies Emitter
s4 = ParticleStore()
a_fireflies = s4.create_asset(
    name="Forest Fireflies",
    system_type="emitter",
    folder="fld_particles_ex",
    preset="dust",
    settings={"pcg": {"source_pcg_layer": "forest_trees", "use_pcg_points": True, "use_pcg_density_mask": True}},
)
s4.attach(mesh_id="Terrain", mesh_name="Terrain", asset_id=a_fireflies["id"])
s4.create_force_field(name="Forest Breeze", field_type="turbulence", position=[0, 2.0, 0], strength=3.5, radius=30.0)
write_mfproj(
    "pcg_particles_forest.mfproj",
    [{"name": "Terrain", "type": "landscape", "position": [0, 0, 0]}],
    s4,
    pcg_layers=[{"id": "forest_trees", "preset": "forest", "spacing": 4.0, "seed": 77}],
)
