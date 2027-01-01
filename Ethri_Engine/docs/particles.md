# Ethri Particle System (Emitter + Hair)

Original MIT-compatible Particle & Hair system for Ethri, built with a Python + Rust backend (`meshforge/particles/` + `rust/ethri-native`) and Three.js viewport rendering & grooming (`frontend/particles.js`).

## 1. Architecture: Reusable Assets vs Scene Attachments

- **ParticleSystemAsset** (saved in the Content Browser): stores `id`, `name`, `system_type` (`emitter` or `hair`), `folder`, `version`, `settings`, `modifiers`, `material_ref`, and `object_refs`.
- **SceneAttachment** (attached to a scene mesh): stores `mesh_id`, `asset_id`, `name`, `enabled`, `viewport_visible`, `render_visible`, `order`, `local_overrides`, and independent `cache_id` / simulation state.
- The same asset can be attached to multiple meshes with independent simulation states and caches. Removing an entry from a mesh leaves the Content Browser asset intact.

## 2. Creating Particle Systems (Three Workflows)

1. **Right-Side Toolbar**: Select a mesh → click the Particle Settings icon on the right-side vertical rail → click `+` → choose **Emitter** or **Hair** → select or create a destination folder in the Content Browser → Save.
2. **Topbar Add Menu**: Select a mesh → `Add → Systems → Particle System` → choose **Emitter** or **Hair** → pick save location → Save.
3. **Content Browser**: Navigate to a folder → right-click → `Add → Systems → Particle System` → choose **Emitter** or **Hair** → Save directly into the current folder. Drag onto a mesh or use **Attach existing asset** in Particle Settings.

## 3. Emitter Particle System

- **Emission**: count, start/end frames, lifetime & randomness, continuous/burst/scheduled modes, deterministic seed, vertices/edges/faces/volume sources, random/uniform/grid/weighted distributions, density masks, animated/deforming mesh support.
- **Velocity**: normal, tangential, directional, object motion inheritance, local/world space, random, angular velocity, spin, lifetime curve.
- **Physics**: Rust-accelerated Newtonian solver (`ethri_particles_step_emitter`) with substeps, gravity, mass, drag, damping, Brownian motion, ground & scene mesh collisions (bounce, friction, stickiness, randomness, die-on-hit, secondary emission), plus Keyframed and Path-based physics.
- **Force Fields**: Wind, Turbulence, Vortex, Attraction, Repulsion, Drag, and Vector fields with strength, falloff, radius, per-system influence weights, and 3D viewport gizmos.
- **Rendering**: Points, Sprites, GPU Mesh Instancing (`InstancedMesh`), Collection Instancing, color/opacity/scale over lifetime, velocity alignment, trails, motion blur streaks, viewport vs render limits, and distance LOD.

## 4. Hair Particle System

- **Generation**: guide count, length, root distribution, density, seed, segments, interpolation quality, region masks, and surface root attachment that tracks animated/deforming character meshes.
- **Interactive Viewport Grooming**: all 12 brushes (`comb`, `cut`, `lengthen`, `shorten`, `add`, `remove`, `smooth`, `puff`, `pinch`, `twist`, `clump`, `relax`) with radius, strength, falloff, pressure, X/Y/Z symmetry, and full undo/redo.
- **Non-Destructive Styling Modifier Stack**: ordered, toggleable, reorderable modifiers (`clump`, `curl`, `wave`, `kink`, `spiral`, `frizz`, `roughness`, `flyaways`, `taper`).
- **Guide & Child Strands**: `none`, `simple`, and `interpolated` children with independent viewport and final-render counts.
- **Hair Dynamics**: Rust-accelerated Verlet/PBD solver (`ethri_hair_step_dynamics`) with gravity, wind/force fields, bending stiffness, damping, drag, root pinning, character/scene collisions, substeps, bake & replay.
- **Rendering**: root-to-tip vertex color shading, color variation, roughness & scattering controls, viewport vs render strand caps & LOD.

## 5. Timeline, Cache & PCG Integration

- Deterministic simulation with per-attachment memory & optional gzipped disk caching (`session/particle_cache/`).
- Automatic cache invalidation whenever asset settings, modifiers, force fields, or source geometry change.
- **PCG Bridge**:
  - `POST /api/particles/pcg/from-pcg/{attachment_id}`: drive particle emission or density masks from PCG-generated points/attributes.
  - `POST /api/particles/pcg/to-pcg/{attachment_id}`: export particle positions as PCG scatter seeds or exclusion circles.

## 6. Agent Actions

Available on `window.MeshForge.actions` and `/api/particles/*`:
- `particles.create`, `particles.attach`, `particles.detach`, `particles.list`, `particles.set`
- `particles.simulate`, `particles.bake`, `particles.unbake`, `particles.add_force_field`
- `hair.groom`, `hair.undo_groom`, `hair.redo_groom`

## 7. Example Scenes

Located in `Ethri_Engine/data/examples/particles/`:
1. `emitter_sparks_dust.mfproj` — Dual Emitter (Sparks + Floating Dust) with Wind Force Field.
2. `character_hair_demo.mfproj` — Character Hair + Eyebrows with styling modifiers & dynamics.
3. `animal_fur_demo.mfproj` — Dense Animal Fur with interpolated children & root-to-tip shading.
4. `pcg_particles_forest.mfproj` — PCG Forest scattering paired with a PCG-driven Dust/Fireflies Emitter.


## 8. Thickness, Interaction, Self-Collision and Settings Behaviour

- **Hair thickness**: viewport strands are camera-facing ribbon meshes by default, so `styling.root_thickness`, `styling.tip_thickness`, `styling.taper_curve` and `rendering.thickness_scale` change the rendered width. Root-to-tip vertex colours are preserved. `rendering.viewport_quality = low` switches to fast `LineSegments` for dense counts. `rendering.render_quality = high` with render quality builds 4-sided tubes. A `taper` styling modifier further narrows strands toward the tip.
- **Particle interaction**: when `physics.particle_interaction` is on, each frame applies pairwise forces through a spatial hash grid (`ethri_particles_interact`, Python fallback). `interaction_radius` is the neighbour radius. `interaction_strength` > 0 repels and < 0 attracts, with linear falloff to zero at the radius. The update is Jacobi, so it is deterministic.
- **Hair self-collision**: when `dynamics.self_collision` is on, non-root points of different guide strands closer than `2 * dynamics.collision_thickness` are pushed apart through a spatial hash grid (`ethri_hair_self_collide`, Python fallback). Roots stay pinned.
- **Other settings now driving behaviour**: `velocity.space` (local rotates directional velocity by the emitter quaternion), `velocity.over_lifetime_curve`, `collisions.secondary_speed`, `rendering.rotation`, `rendering.orientation`, `rendering.motion_blur_scale`, `rendering.material_ref` and instance mesh/collection refs, `emission.density_mask_type` / `density_mask_name`, `emission.emit_from_deforming`, `cache.background_bake` (used when the bake request does not override `background`; default is off so bakes stay synchronous unless enabled), `pcg.export_to_pcg` / `pcg_export_mode`, styling clumping and clump variation, styling roughness, children clump shape and variation, `generation.interpolation_quality`, hair density/length/thickness mask names when the mesh payload includes `masks`, `dynamics.force_influence`, `dynamics.pin_profile`, and attachment `render_visible` during render-quality evaluation.
- Tests: `scripts/test_v31_particles_gaps.py`.
