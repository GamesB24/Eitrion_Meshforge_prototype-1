# Procedural Content Generation — PCG (v27)

Ethri's PCG System generates procedural forests, city blocks, and rock/prop scatter layers on flat ground or **Landscape Mode** terrain. Heavy sampling, 2D value-noise clustering, bilinear terrain height & slope filtering, exclusion zone checks, and weighted asset picks run in **Rust** (`rust/ethri-native`, `ethri_pcg_sample`) with a Python rule/preset/description engine (`meshforge/pcg.py`) and pure-Python fallback. Output renders as GPU **Three.js `InstancedMesh`** with an optional **Bake to Actors** step. Original MIT code.

## Presets & Describe-to-Generate

- **Forest**: pine + broadleaf trees + bushes + mossy rocks with central clearing & 32° slope filter.
- **City Blocks**: grid-aligned towers, midrise blocks, corner shops, and street pillars with road corridors cleared.
- **Rocks & Props Scatter**: boulders, starter crates, blockout pillars, and shrubs.
- **Plain-English Describe**: type e.g. *"dense pine forest with central clearing"* or *"sparse city blocks with wide plaza"* — parsed locally in Python with zero paid API calls.

## Python API & HTTP Endpoints

Python module: `meshforge.pcg` (`get_state`, `list_presets`, `generate_pcg`, `describe_pcg`, `delete_pcg`, `clear_pcg`, `export_dict`, `load_dict`).

- `GET /api/pcg/state`, `GET /api/pcg/presets`
- `POST /api/pcg/generate`, `POST /api/pcg/describe`
- `POST /api/pcg/delete`, `POST /api/pcg/clear`, `POST /api/pcg/load`

## Agent Actions

`pcgState`, `pcgPresets`, `pcgGenerate`, `pcgDescribe`, `pcgBake`, `pcgDelete`, `pcgClear`.

## Save / Load & Logo

Saved as `pcg.json` in `.mfproj` (deterministic regeneration from seed; backward compatible). Uses `Systems logo.svg` (recorded in `frontend/assets/ethri-logos/manifest.json`).
