# Ethri Jolt Physics System

Ethri's physics system is powered by **Jolt Physics** via the vendored **JoltPhysics.js v1.1.2** WebAssembly runtime (MIT license, zero CDN dependencies) paired with a Python-first schema, validation, serialization, and headless preview backend.

## Architecture

| Layer | File | Role |
|---|---|---|
| Vendored WASM | `frontend/vendor/jolt/jolt-physics.wasm.js` + `.wasm` | Single-threaded JoltPhysics.js v1.1.2 WASM (~2.95 MB total; no COOP/COEP headers required) |
| Runtime Engine | `frontend/runtime/physics.js` | Jolt `JoltInterface`, `PhysicsSystem`, rigid bodies, 7 shapes, 6 constraints, ragdolls, `CharacterVirtual`, `ContactListenerJS` triggers, raycasts & shape casts |
| Play Runtime | `frontend/runtime/runtime.js`, `view_three.js` | Runs Jolt in Play Mode, syncs dynamic rigid-body positions & quaternions to Three.js, fires trigger hooks, restores transforms on Stop |
| Editor UI & Debug | `frontend/physics_ui.js` | Right-side **Physics (`⚛`)** panel, World Settings, per-object Physics Component, Constraints, Ragdoll builder, Debug Draw wireframes, Editor **Simulate** button, Landscape heightfield bridge, `.mfproj` I/O |
| Python Backend | `meshforge/physics.py` | Authoritative schema, validation, `/api/physics/*` REST API, ragdoll generator, deterministic headless `simulate_preview` |
| Systems Menu | `meshforge/systems_menu.py` | `Physics System` entry for Content Browser `Right-click > Add > Systems` and topbar `Add > Systems` |

## Supported Features

### World Settings
- **Gravity** (`[x, y, z]`, default `[0, -9.81, 0]`)
- **Fixed Timestep** (`1/30`, `1/60`, `1/120` s) & **Substeps** (`1–16`)
- **Broadphase Layers**: `NON_MOVING`, `MOVING`
- **Object Collision Layers**: `static`, `dynamic`, `kinematic`, `character`, `sensor`, `debris` with configurable `collisionMatrix`

### Per-Object Physics Component
- **Body Types**: `static`, `dynamic`, `kinematic`
- **Shapes**: `box`, `sphere`, `capsule`, `cylinder`, `convex_hull`, `trimesh`, `heightfield`
- **Material & Dynamics**: `mass`, `friction`, `restitution` (bounce), `linearDamping`, `angularDamping`, `gravityFactor`
- **CCD**: Continuous Collision Detection via `EMotionQuality_LinearCast`
- **Sensors / Triggers**: `isSensor: true` fires `trigger.enter`, `trigger.stay`, `trigger.exit` world events and calls actor script hooks `onTriggerEnter(otherId, ev)` / `onTriggerExit(otherId, ev)`

### Constraints & Ragdolls
- **Constraints**: `fixed`, `hinge` (angle limits + optional velocity motor), `slider` (linear limits), `point`, `distance` (min/max distance), `cone` (half-cone angle)
- **Ragdoll**: 7-part humanoid ragdoll (pelvis, torso, head, left/right arms & legs) connected by 6 Jolt cone constraints, spawnable from the Physics panel or `physics.ragdoll`

### Character Controller (`CharacterVirtual`)
- Play Mode character actors use Jolt's `CharacterVirtual` with `ExtendedUpdate`:
  - Configurable max slope angle (default 45°), stair auto-stepping (`mWalkStairsStepUp`), ground sticking (`mStickToFloorStepDown`), accurate `GetGroundState()`, and dynamic body pushing.
  - Preserves existing Controls & Controllers system input (`frontend/runtime/input.js` and `character.js`).
  - *Vehicles*: Jolt's `VehicleConstraint` is present in the vendored WASM build and can be enabled in a future milestone; for now the character actor covers locomotion.

### Raycasts & Shape Casts
- `physics.raycast({ origin, direction, maxDist, ignoreIds })` — closest-hit ray query via Jolt `NarrowPhaseQuery.CastRay`
- `physics.shapecast({ shape, size, origin, direction, maxDist, ignoreIds })` — closest-hit swept shape query via Jolt `NarrowPhaseQuery.CastShape`

### Engine Integrations
- **Existing Collision System**: Objects without an explicit Physics Component continue to use their existing `collision` settings as static Jolt colliders, keeping full backward compatibility with Content Browser collision workflows.
- **Landscape Heightfield**: When a Landscape heightmap (`land.state.hmap`) is present, `physics_ui.js` automatically bridges it into Jolt as a `HeightFieldShape` (`__landscape_heightfield`).
- **Particles**: Particle emitters can query scene colliders and/or Jolt raycasts (`MeshForge.physics.raycast`) for world surface hits.
- **Crowds**: Crowd pawn actors remain lightweight kinematic movers by default; individual pawns can optionally be given `kinematic` or `dynamic` Physics components.

## Agent Actions

All actions are registered on `window.MeshForge.actions` and documented in `docs/agent-actions.json`:
- `physics.state` — return current world settings, bodies, constraints, ragdolls, and recent trigger events
- `physics.add_body` — attach or update a Physics Component on a scene object
- `physics.set` — update world settings (if no `id`) or a body's properties (if `id` is provided)
- `physics.add_constraint` — create or update a constraint (`fixed`, `hinge`, `slider`, `point`, `distance`, `cone`)
- `physics.raycast` — cast a ray through the Jolt world
- `physics.shapecast` — sweep a shape through the Jolt world
- `physics.simulate_preview` — run a deterministic Python-side headless rigid-body preview
- `physics.ragdoll` — generate a 7-part humanoid ragdoll with 6 cone joints
- `physics.debug_draw` — toggle viewport wireframe debug drawing
- `physics.simulate` — start or stop live Jolt simulation in the editor (restoring transforms on stop)

## Web Exporter Note (`feature/web-export`)
When merging or updating the Three.js Web Game Exporter (`feature/web-export`), include these files in the exported `.zip`:
1. `vendor/jolt/jolt-physics.wasm.js` (948 KB) and `vendor/jolt/jolt-physics.wasm.wasm` (2.0 MB)
2. `vendor/jolt/LICENSE` and `vendor/jolt/LICENSE-JoltPhysics`
3. `runtime/physics.js` and the project's `physics.json`
4. Add `"jolt-physics": "./vendor/jolt/jolt-physics.wasm.js"` to the exported `index.html` importmap.
5. Ensure the static host serves `.wasm` with `Content-Type: application/wasm` (already handled by Python's `http.server` in `play.sh` / `play.bat` and modern hosts like itch.io / Netlify / GitHub Pages).
