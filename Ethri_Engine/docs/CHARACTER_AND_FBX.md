# Character actor body and FBX import / export

## Character actor
- Every `character` actor gets a rigged body from `frontend/character_body.js` (default `ethri-ch46`, set on the
  movement component as `body`; `"capsule"` keeps the plain proxy). The capsule stays as the collision and selection proxy,
  hidden from the camera.
- Animation state machine: idle -> walk when the actor moves (walk speed scales the clip, 0.6x to 2.4x), back to idle when it
  stops; E (interact) plays a one-shot pickup clip (left or right hand, picked by which side the focused target is on), then
  returns to idle or walk.
- Idle: the source files have no idle clip, so idle holds the first frame of the pickup clip (a relaxed stand).
- There is no run clip yet: sprint plays the walk clip faster.
- Body asset: `frontend/assets/character/ethri_ch46.glb` (4.7 MB), built from the owner's Mixamo FBX files by the engine's
  own FBX importer: `scripts/character_asset/` (see its README).
- Level: `data/scenes/farm-arena/farm-arena-character.mfproj` is the farm arena with the player using this body
  (walk 1.6 m/s, run 3.4 m/s so the walk cycle matches the ground speed).

## FBX import (`frontend/fbx_import.js`)
Parsing uses three.js FBXLoader (MIT, vendored with fflate, MIT). Binary and ASCII FBX 6/7. Imports meshes, skeleton,
skin weights (up to 4 per vertex; extra weights are dropped by the loader), animation clips, materials and embedded or
side-by-side textures. Phong materials become PBR (MeshStandardMaterial). Centimetre files are scaled to metres.
Entry points: File > Import rigged character, File > Import scene, Open project, drag and drop, and the content browser all
take .fbx. FBX goes to the engine as GLB in memory, so rig view, Dynamic Material and project save work as for GLB.

## FBX export (`frontend/fbx_export.js`, original code)
Binary FBX 7.4. Export panel "FBX" button, and `MeshForge.exportFBX(objectOrId, { animations })`.
Writes: hierarchy (Null / Mesh / LimbNode) with local TRS, triangle meshes with normals, UV set 0 and material slots, Phong
materials with embedded PNG diffuse / normal / emissive textures, skins (Skin + Cluster per bone, bind matrices, BindPose),
and animation clips as AnimStacks with linear T / R (Euler XYZ) / S curves.
Not written yet: blend shapes, vertex colours, second UV set, cameras, lights, PBR roughness / metalness maps, constraints,
custom properties, ASCII output.
Checked: re-import with FBXLoader (bone positions match to < 1e-7 m) and Blender 5.3 import as a test-only tool
(65-bone armature, skinned mesh, action, textures; posed bone positions match the engine to 4 decimals).

## Test
`python3 scripts/test_v14_character_e2e.py <base url> <out dir> [folder with Walking.fbx]` drives the editor in headless
Chrome: body attach, idle / walk / pickup states, keyboard movement, FBX export + re-import, FBX import through the rig and
content-browser paths, and records a video.
