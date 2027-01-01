# Procedural Crowd Generator (v26)

Ethri's Crowd System generates hundreds to thousands of crowd agents from one or more selected pawn actors (Character, Normal NPC, AI Agent, GNM characters, or built-in humanoid pawns). Core spatial placement and neighbor-avoidance simulation run in **Rust** (`rust/ethri-native`, compiled to `meshforge/native/libethri_native.so`) with a Python API (`meshforge/crowd.py`) and pure-Python fallback. The browser renders crowds via GPU **Three.js `InstancedMesh`** (one draw call per pawn variant). Original MIT code.

## Where it lives

- **Crowd button**: in the Content Browser header (`#crowdBtn`). Opens the **Crowd Generator** panel.
- Select one or more pawns, pick region shape (`rect`, `circle`, or `spline`), count (up to 5,000), spacing, scale variation, seed, and Play Mode behavior (`wander` or `idle`).

## Python API & HTTP Endpoints

Python module: `meshforge.crowd` (`get_state`, `generate_crowd`, `step_crowd`, `delete_crowd`, `clear_crowds`, `export_dict`, `load_dict`).

- `GET /api/crowd/state`
- `POST /api/crowd/generate`
- `POST /api/crowd/step`
- `POST /api/crowd/delete`
- `POST /api/crowd/clear`
- `POST /api/crowd/load`

## Agent Actions

`crowdState`, `crowdGenerate`, `crowdStep`, `crowdDelete`, `crowdClear`.

## Save / Load

Saved as `crowd.json` inside `.mfproj` (parameters + seed; deterministic regeneration on load). Backward compatible with older projects.
