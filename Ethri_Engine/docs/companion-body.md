# Companion body

The AI Agent Actor (the companion, Grok Bot's body in the viewport) now wears the owner's rigged bot by default instead of a grey capsule.

| File | What it is |
| --- | --- |
| `frontend/assets/companion/grok_companion.glb` | Default body. Mesh `Cube.003`, skin `Ai_Agent_Avatar_Rig` (7 joints), materials `Bot-face_Dynamic_Mat` and `bot bogy`, one clip `Ai_Agent_Avatar_RigAction` (2.08 s, 22 channels). 5,552 triangles. |
| `frontend/assets/companion/grok_companion_rest.glb` | The same mesh, rig and materials with no animation. Kept as the rest-pose variant. |

## How it works

- Every `agent` component has `body`, default `grok-companion`. `capsule` keeps the plain proxy.
- `createDefaultCompanion()` (Play Setup step 4) and `MeshForge.attachCompanionBody(actorId)` load the GLB once, parse a fresh copy per actor, scale it to 1 m and hover it 0.3 m above the feet.
- The face slot goes through the same import path as a dropped rigged GLB (`mats.claimImported`), so `Bot-face_Dynamic_Mat` becomes the Dynamic Material from 4 Dec. `setExpression(actorId, name)` and `setDynamicMaterial(actorId, {talking})` work on the actor id.
- The clip loops on its own `AnimationMixer`. It plays faster while the body moves, and the body tilts slightly into the move. A small sine bob makes the hover read as alive.
- The capsule stays the actor's mesh for collision, export and Play. It is moved to camera layer 31, so it is not drawn. A click on the body selects the actor.
- Saving does not write the body into `scene.glb`. Opening a project re-attaches the body from the `agent` component.
- No new renderer. The body is ordinary three.js meshes in the editor scene, shaded by the existing material system.

## Agent side

Over Agent Link, `act` with `{kind: 'emote', expression}` changes the face of the bound body. `say` turns the talking mouth on for `400 ms + 55 ms × characters` (capped at 6 s). `scripts/companion_showcase_agent.mjs` is a full example: bind, look, emote, say, move with pathfinding, then hand back to reflex follow. It makes no model calls.

## Farm arena

`scripts/build_farm_arena.mjs` builds a low-poly farm arena through `window.MeshForge` only:

1. Landscape mode: `setLandscapeSize`, then four `paintLandscape` calls (dirt fill, paths, grass corners, raised regions with a palette and flat shading), then `sendLandscapeToScene`.
2. Object tools: three `placePrimitives` batches (fence, crops/crates/barrels, houses/bushes/rocks/stars). 134 props.
3. Player, spawn, and the companion with its default body. Play config: Explore, third person, companion driven over Agent Link.

`data/scenes/farm-arena/farm-arena.mfproj` is the saved result.

## New World and editor calls

- `placePrimitives(list, {label})`: up to 500 `placePrimitive` specs, one undo step, one shading pass. `placePrimitive` gains `color`, `roofColor` (buildings), `flat`, and kinds `cylinder` and `cone`. Primitives with a `color` share one material per colour.
- `paintLandscape({fill, shapes, regions, params})`: paints class shapes (`rect`, `circle`, `poly` in 0..1 map space) into the 256×256 class map, sets regions, patches params, rebuilds once, one undo step.
- Landscape `params.palette`: `{sand, grass, water, mountain, cliff, tint, flat, cliffNormalY}`. One colour per painted class, a cliff colour on steep faces, a light height tint, optional flat shading.

## Fixes found while building the showcase

- Agent Link host socket used a fixed `ws://127.0.0.1:8000`. It now uses the page's own host and port.
- Box colliders in Play ignored the node scale and the collision centre. A crate scaled 4× had a 0.5 m collider at its base. They now use both. Rotation is still ignored (boxes are axis aligned).
- The terrain had no real collider in Play (a `complex` shape with no triangles fell back to a small box). It is now a trimesh baked in world space.
- The nav grid covered 12 m around the spawn, so `move_to` across the level failed with `BLOCKED`. It now covers the level (half the widest edge plus 2 m, 12 to 48 m) and samples at spawn height.
- Placing primitives did not hide the "Drop a reference image" hint.

## Known limits

- House groups (`kind: 'building'`) come back as loose `mesh_N` objects after a project is opened again. That is the older scene loader.
- The companion offset at spawn is in world space. It is not rotated with the spawn yaw.
- `look_at` turns the body only. The face does not track the target.
- The in-page AI panel tool list was not extended with `placePrimitives` or `paintLandscape`, to keep its token count down.
