# Dynamic material

A dynamic material is a procedural material. The colour at each point is calculated by a program. It does not use a texture, an image, or a painted map.

The first built-in program is **Face**. It draws a companion face: eyes, a mouth, a blink on the blank face, and five expressions.

| Expression | What it draws |
| --- | --- |
| blank | Open eyes that blink, and a straight mouth. This is the default. |
| smile | A welcoming curve. |
| confused | A raised brow and an uneven mouth. |
| error | Crossed eyes and a frown. |
| oh | A round open mouth. |

Talking replaces the mouth with a moving opening. Speech level, from 0 to 1, changes how wide that opening gets. Face colour and background colour are the ink and the panel.

## Add and assign

**＋ Dynamic** in the material library creates one. It is also listed under **Dynamic** in the content browser. Drag it onto an object, or assign it to selected faces in Edit Mode, the same way as any other material.

Double-click any of these to open the options window:

- the material’s row in the material slot list
- the material name in the Material panel, when that material is dynamic
- the swatch in the library, or the row in the content browser
- the material on the object in the viewport (a double-click on a face that uses it)

The window stays open while you orbit. Expression buttons, the talking switch, the speech slider, the colours, and the UV controls all update the viewport as you edit them.

## UV alignment

Mesh UVs are the default. The controls are offset U, offset V, scale U, scale V, rotation, flip U, and flip V.

Flip V starts on. The companion face panel stores V from the top of the screen, and the face program treats high V as up. Flip V turns that panel upright. Turn it off if a different mesh is already right-side up.

Positive offset moves the drawing right and up. Scale 1 fits the panel. A scale below 1 zooms in.

**Align by object coordinates** ignores the mesh UVs and projects the surface in object space. Pick the axis that faces the panel (Z for the companion screen), then a centre and a size. +Y is up in that projection, so Flip V is usually off in this mode. The projection follows a skinned mesh, because it uses the position after the bones.

On import of the named face panel, MeshForge fills the axis, centre, size, and aspect from that panel so both modes start centred. Aspect keeps the eyes round on a panel that is wider than it is tall.

## Import

A material named `Bot-face_Dynamic_Mat` is replaced by a Dynamic Material when the file is imported. The expression starts at blank, talking is off, and Flip V is on. Any other material on that mesh, including `bot bogy`, stays a normal material with its name and colour.

The replacement runs for a rigged GLB (the skin is kept) and for a scene import. Scene import still bakes a rig into ordinary meshes. That limit is older than dynamic materials.

## Shading and skinning

The face program is unlit, so the expression stays readable in every shading mode.

- Solid and vertex colour: the face program on the dynamic slot, and a normal surface on the other slots.
- Matcap and wire: the face program stays on the dynamic slot. The other slots use that mode.
- Chibili: the face program stays on the dynamic slot. The other slots use the toon look. An outline is drawn when another slot wants one.

A skinned mesh keeps its skeleton. The vertex shader uses the same skinning path as the other MeshForge materials. Edit Mode and Sculpt Mode stay off for a skinned mesh.

## More programs

Face is the built-in program. `registerDynamicProgram({ id, name, expressions, mask })` adds another. The mask is GLSL that sets `mfMask` from `mfP`. It cannot declare `main`, and it cannot sample a texture. A program id that is not registered draws the background colour only.

## Agent API

These three are on the `MeshForge.actions` whitelist:

- `setDynamicMaterial(objectId or materialName, params)`
- `setExpression(target, name)`
- `listExpressions()`

`target` is an object id, an object name, or a material id or name. `setExpression` also turns talking off, so the chosen mouth is the one you see. Both calls emit `ai:material` with `kind: 'dynamic'`. The AI Agent plugin does not send that notice to a provider. Live expression changes are not undo steps. Assigning a new dynamic material onto an object that did not have one is one undo step.

## Projects

A dynamic material is stored in the project’s `materials.json` and in `scene.json`, with the expression, colours, and UV block. The mesh GLB keeps a copy of that spec on the material so opening the file again restores it. Nothing in the spec is a texture or a file path.
