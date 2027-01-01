// Whitelisted agent tools. No eval. Each name maps to one MeshForge action.
// Original MIT code.

const obj = { type: 'object', properties: {}, additionalProperties: false };

export const TOOLS = [
  { name: 'list_objects', description: 'List objects in the open level.', parameters: obj },
  { name: 'select_object', description: 'Select one object by id or name.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'add_primitive', description: 'Add a cube, sphere, plane, sky, or water. One undo step.', parameters: { type: 'object', properties: { kind: { type: 'string' }, name: { type: 'string' } }, required: ['kind'] } },
  { name: 'transform_object', description: 'Move, rotate (degrees) or scale one object. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, position: { type: 'array' }, rotation: { type: 'array' }, scale: { type: 'array' } }, required: ['id'] } },
  { name: 'duplicate_object', description: 'Duplicate an object. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'delete_object', description: 'Delete an object after the user confirms. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'create_material', description: 'Create a material. colour is #rrggbb. Optional Chibili fields: bands, shade, rim.', parameters: { type: 'object', properties: { name: { type: 'string' }, color: { type: 'string' }, bands: { type: 'number' }, shade: { type: 'string' }, rim: { type: 'number' } }, required: ['name'] } },
  { name: 'duplicate_material', description: 'Duplicate a material by id.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'assign_material', description: 'Assign a material to an object.', parameters: { type: 'object', properties: { id: { type: 'string' }, material: { type: 'string' } }, required: ['material'] } },
  { name: 'edit_material', description: 'Change a material colour or Chibili fields.', parameters: { type: 'object', properties: { id: { type: 'string' }, color: { type: 'string' }, bands: { type: 'number' }, shade: { type: 'string' }, rim: { type: 'number' } }, required: ['id'] } },
  { name: 'set_mode', description: 'Object, edit, sculpt, or pose. Pose needs a rigged GLB.', parameters: { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] } },
  { name: 'set_camera', description: 'Set the camera position, target, and optional fov.', parameters: { type: 'object', properties: { position: { type: 'array' }, target: { type: 'array' }, fov: { type: 'number' } } } },
  { name: 'landscape_generate', description: 'Randomise the landscape. One undo step.', parameters: { type: 'object', properties: { seed: { type: 'number' } } } },
  { name: 'landscape_params', description: 'Change landscape numbers such as water level or tree count.', parameters: { type: 'object', properties: { patch: { type: 'object' } }, required: ['patch'] } },
  { name: 'send_landscape', description: 'Copy the landscape into the level at its world size. Optional scale or size in metres. One undo step.', parameters: { type: 'object', properties: { scale: { type: 'number' }, size: { type: 'number' }, position: { type: 'array' } } } },
  { name: 'decimate', description: 'Reduce triangles on one mesh. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, target: { type: 'number' } }, required: ['target'] } },
  { name: 'retopo', description: 'Retopologise one mesh. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, target: { type: 'number' } } } },
  { name: 'snap_to_floor', description: 'Drop objects onto a floor height. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, floorY: { type: 'number' } } } },
  { name: 'generate_from_image', description: 'Start a TripoSR job from an image the user dropped in the chat. The finished mesh is one undo step.', parameters: { type: 'object', properties: { index: { type: 'number' } } } },
  { name: 'text_to_image', description: 'PAID. Ask the connected provider for one image. OpenAI, xAI, or a compatible image endpoint. Spends API credit.', parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
  { name: 'make_views', description: 'OPTIONAL and PAID. Four Gemini image calls (front, back, left, right) using the separate Google key. Spends API credit four times.', parameters: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] } },
  { name: 'views_to_mesh', description: 'Turn the four views into a mesh with voxel carve, or the front view through TripoSR if carve is not asked.', parameters: { type: 'object', properties: { mode: { type: 'string' } } } },
  { name: 'export_scene', description: 'Download the level as glb or obj.', parameters: { type: 'object', properties: { format: { type: 'string' } } } },
  { name: 'edit_select_all', description: 'In Edit Mode, select all vertices, edges, or faces.', parameters: obj },
  { name: 'createProgrammableMaterial', description: 'Create a programmable material. Optional preset: screen, hologram, water, or panel. One undo step.', parameters: { type: 'object', properties: { name: { type: 'string' }, preset: { type: 'string' }, brief: { type: 'string' } } } },
  { name: 'editProgrammableMaterial', description: 'Edit a programmable material brief, GLSL snippet, parameters, states, PBR, or UV options. The snippet is GLSL, not JavaScript. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, brief: { type: 'string' }, glsl: { type: 'string' }, params: { type: 'array' }, states: { type: 'object' }, pbr: { type: 'object' }, uv: { type: 'object' } }, required: ['id'] } },
  { name: 'buildProgrammableMaterial', description: 'Build a programmable material from a text brief with the connected AI provider. Fails with a clear message if no provider is connected. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, brief: { type: 'string' }, images: { type: 'array' } }, required: ['brief'] } },
  { name: 'listMaterialParams', description: 'List declared parameters and live values for a programmable material or an object.', parameters: { type: 'object', properties: { target: { type: 'string' }, slot: { type: 'number' } }, required: ['target'] } },
  { name: 'setMaterialParam', description: 'Set one live parameter. blendMs eases to the new value. This does not create an undo step.', parameters: { type: 'object', properties: { target: { type: 'string' }, name: { type: 'string' }, value: {}, blendMs: { type: 'number' }, slot: { type: 'number' } }, required: ['target', 'name', 'value'] } },
  { name: 'listMaterialStates', description: 'List named states on a programmable material.', parameters: { type: 'object', properties: { target: { type: 'string' }, slot: { type: 'number' } }, required: ['target'] } },
  { name: 'setMaterialState', description: 'Blend a programmable material to a named state. This does not create an undo step.', parameters: { type: 'object', properties: { target: { type: 'string' }, name: { type: 'string' }, blendMs: { type: 'number' }, slot: { type: 'number' } }, required: ['target', 'name'] } },
  { name: 'saveMaterialState', description: 'Save the current parameter values as a named state. One undo step.', parameters: { type: 'object', properties: { target: { type: 'string' }, name: { type: 'string' }, slot: { type: 'number' } }, required: ['target', 'name'] } },
  { name: 'setDynamicMaterial', description: 'Set a dynamic material on an object or by material name. Params include expression, talking, speech, colours, and UV alignment. Emits ai:material. Live change, not an undo step.', parameters: { type: 'object', properties: { target: { type: 'string' }, params: { type: 'object' } }, required: ['target'] } },
  { name: 'setExpression', description: 'Set a dynamic material expression: blank, smile, confused, error, or oh. Emits ai:material.', parameters: { type: 'object', properties: { target: { type: 'string' }, name: { type: 'string' } }, required: ['target', 'name'] } },
  { name: 'listExpressions', description: 'List dynamic material expressions.', parameters: obj },
  { name: 'listScriptables', description: 'List actors, blueprints, and programmable materials that can hold a script.', parameters: obj },
  { name: 'getScript', description: 'Read one script or a programmable material GLSL snippet.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'setScript', description: 'Set a gameplay script on an actor. One undo step. The script is sandboxed and cannot touch the page.', parameters: { type: 'object', properties: { id: { type: 'string' }, source: { type: 'string' } }, required: ['id', 'source'] } },
  { name: 'validateScript', description: 'Check a script without saving it. Returns errors with line numbers.', parameters: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'] } },
  { name: 'attachScript', description: 'Attach an existing script record to an actor. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, scriptId: { type: 'string' } }, required: ['id', 'scriptId'] } },
  { name: 'detachScript', description: 'Remove the script from an actor. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'createBlueprint', description: 'Create a blueprint asset. actorType is static, character, npc, or level. One undo step.', parameters: { type: 'object', properties: { name: { type: 'string' }, actorType: { type: 'string' }, primitive: { type: 'string' }, script: { type: 'string' }, collision: { type: 'object' } }, required: ['name'] } },
  { name: 'spawnActor', description: 'Place an actor from a blueprint. One undo step.', parameters: { type: 'object', properties: { blueprint: { type: 'string' }, name: { type: 'string' }, position: { type: 'array' }, scale: { type: 'array' } }, required: ['blueprint'] } },
  { name: 'setActorType', description: 'Change an actor type: static, character, npc, or level. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, type: { type: 'string' } }, required: ['id', 'type'] } },
  { name: 'listActors', description: 'List actors with type, transform, collision, components, and spawn flag.', parameters: obj },
  { name: 'listComponents', description: 'List components on an actor or a blueprint.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'addComponent', description: 'Add a component to an actor or blueprint. type is mesh, collision, material, behaviour, brain, or voice. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, component: { type: 'object' } }, required: ['id', 'component'] } },
  { name: 'removeComponent', description: 'Remove one component by id. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, componentId: { type: 'string' } }, required: ['id', 'componentId'] } },
  { name: 'setComponent', description: 'Edit one component. Behaviour kinds are wander, patrol, follow, face, and idle. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, componentId: { type: 'string' }, patch: { type: 'object' } }, required: ['id', 'componentId', 'patch'] } },
  { name: 'runPlay', description: 'Start Play mode. Scripts run until stopPlay.', parameters: obj },
  { name: 'stopPlay', description: 'Stop Play mode and restore transforms.', parameters: obj },
  { name: 'newProject', description: 'Start a new empty project. Asks first. One undo step.', parameters: { type: 'object', properties: { name: { type: 'string' } } } },
  { name: 'setLandscapeSize', description: 'Set the landscape square size in metres and an optional height. Depth uses the same edge as width. One undo step.', parameters: { type: 'object', properties: { width: { type: 'number' }, depth: { type: 'number' }, height: { type: 'number' } } } },
  { name: 'placePrimitive', description: 'Place a cube, sphere, capsule, plane, building, or spawn. Sets actor type, scale, position, and collision. One undo step.', parameters: { type: 'object', properties: { kind: { type: 'string' }, name: { type: 'string' }, position: { type: 'array' }, scale: { type: 'array' }, rotation: { type: 'array' }, actorType: { type: 'string' }, collision: { type: 'object' } }, required: ['kind'] } },
  { name: 'setCollision', description: 'Set collision on an actor. preset is BlockAll, OverlapAll, NoCollision, Pawn, or Water. One undo step.', parameters: { type: 'object', properties: { id: { type: 'string' }, preset: { type: 'string' }, type: { type: 'string' }, enabled: { type: 'boolean' } }, required: ['id'] } },
  { name: 'addSpawn', description: 'Add a spawn point actor. Optional team is saved on the actor and listed. One undo step.', parameters: { type: 'object', properties: { name: { type: 'string' }, position: { type: 'array' }, team: { type: 'string' } } } },
  { name: 'openProject', description: 'Open a .mfproj from a url. Actors, scripts, collision and transforms are restored.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'setCameraClip', description: 'Set the camera near and far planes in metres.', parameters: { type: 'object', properties: { near: { type: 'number' }, far: { type: 'number' } } } },
  { name: 'getGroundHeight', description: 'Height of the terrain at x, z.', parameters: { type: 'object', properties: { x: { type: 'number' }, z: { type: 'number' } }, required: ['x', 'z'] } },
  { name: 'saveProject', description: 'Save the open level as a .mfproj file on this computer.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
];

const NAMES = new Set(TOOLS.map((t) => t.name));
const PAID = new Set(['text_to_image', 'make_views']);

function summary(text) { return 'Agent: ' + text; }

export function isTool(name) { return NAMES.has(name); }

export async function runTool(ctx, name, args = {}) {
  if (!NAMES.has(name)) return { ok: false, summary: summary('refused an unknown action'), text: 'unknown tool' };
  const api = ctx.api;
  const actions = api.actions;
  if (!actions) return { ok: false, summary: summary('the editor actions are not ready'), text: 'no actions' };
  if (ctx.ask && name !== 'delete_object' && name !== 'newProject') {
    const allowed = await ctx.confirm(`Run ${name}?`);
    if (!allowed) return { ok: false, summary: summary(`skipped ${name}`), text: 'skipped' };
  }
  try {
    if (name === 'list_objects') {
      const list = api.getObjects();
      return { ok: true, summary: summary(`listed ${list.length} object(s)`), text: JSON.stringify(list) };
    }
    if (name === 'select_object') {
      const ok = await api.selectObject(args.id);
      return { ok: !!ok, summary: summary(`selected ${args.id}`), text: String(!!ok) };
    }
    if (name === 'add_primitive') {
      const r = actions.addPrimitive(args.kind, args.name);
      return { ok: !!r.ok, summary: summary(`added ${r.name || args.kind}`), text: JSON.stringify(r) };
    }
    if (name === 'transform_object') {
      const r = actions.transform(args.id, args);
      return { ok: !!r.ok, summary: summary(`transformed ${r.name || args.id}`), text: JSON.stringify(r) };
    }
    if (name === 'duplicate_object') {
      if (args.id) await api.selectObject(args.id);
      const id = await api.duplicateSelected();
      return { ok: !!id, summary: summary(`duplicated ${args.id || 'the selection'}`), text: String(id) };
    }
    if (name === 'delete_object') {
      const ok = await ctx.confirm(`Delete ${args.id}? You can undo it.`);
      if (!ok) return { ok: false, summary: summary('delete cancelled'), text: 'cancelled' };
      await api.selectObject(args.id);
      const done = await api.deleteSelected();
      return { ok: !!done, summary: summary(`deleted ${args.id}`), text: String(!!done) };
    }
    if (name === 'create_material') {
      const r = actions.createMaterial(args);
      return { ok: !!r.ok, summary: summary(`created material ${r.name}`), text: JSON.stringify(r) };
    }
    if (name === 'duplicate_material') {
      const r = actions.duplicateMaterial(args.id);
      return { ok: !!r.ok, summary: summary(`duplicated material ${r.name || args.id}`), text: JSON.stringify(r) };
    }
    if (name === 'assign_material') {
      const r = actions.assignMaterial(args.id, args.material);
      return { ok: !!r.ok, summary: summary(`assigned ${args.material} to ${r.name || args.id || 'the selection'}`), text: JSON.stringify(r) };
    }
    if (name === 'edit_material') {
      const r = actions.editMaterial(args.id, args);
      return { ok: !!r.ok, summary: summary(`edited material ${args.id}`), text: JSON.stringify(r) };
    }
    if (name === 'set_mode') {
      const mode = await actions.setMode(args.mode);
      return { ok: true, summary: summary(`set mode to ${mode}`), text: String(mode) };
    }
    if (name === 'set_camera') {
      const cam = api.setCamera({ position: args.position, target: args.target, fov: args.fov });
      return { ok: true, summary: summary('moved the camera'), text: JSON.stringify(cam) };
    }
    if (name === 'landscape_generate') {
      const r = actions.generateLandscape(args.seed);
      return { ok: !!r.ok, summary: summary(`generated a landscape (seed ${r.seed})`), text: JSON.stringify(r) };
    }
    if (name === 'landscape_params') {
      const r = actions.setLandscape(args.patch || {});
      return { ok: !!r.ok, summary: summary('updated landscape settings'), text: JSON.stringify(r) };
    }
    if (name === 'send_landscape') {
      const r = await api.sendLandscapeToScene({ scale: args.scale, size: args.size, position: args.position });
      return { ok: !!r?.ok || !!r?.id, summary: summary(r?.id ? `sent the landscape (scale ${r.scale ?? 1})` : 'could not send the landscape'), text: JSON.stringify(r) };
    }
    if (name === 'decimate') {
      const r = await actions.decimate(args.id, args.target);
      return { ok: !!r.ok, summary: summary(`decimated ${args.id || 'the selection'} to ${args.target} triangles`), text: JSON.stringify(r) };
    }
    if (name === 'retopo') {
      const r = await actions.retopo(args.id, args.target);
      return { ok: !!r.ok, summary: summary(`retopologised ${args.id || 'the selection'}`), text: JSON.stringify(r) };
    }
    if (name === 'snap_to_floor') {
      const r = actions.snapToFloor(args.id, args.floorY);
      return { ok: !!r.ok, summary: summary('snapped to the floor'), text: JSON.stringify(r) };
    }
    if (name === 'generate_from_image') {
      const image = (ctx.images || [])[args.index || 0];
      if (!image) return { ok: false, summary: summary('no image was dropped in the chat'), text: 'no image' };
      const r = await actions.startGenerate(image);
      return { ok: !!r.ok, summary: summary('started an image-to-3D job. The mesh is added as one undo step when it finishes.'), text: JSON.stringify({ ok: r.ok, job: r.job }) };
    }
    if (name === 'text_to_image') {
      const paid = 'This step spends API credit on an image.';
      const res = await ctx.backend('image', { method: 'POST', headers: { ...ctx.secretHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: ctx.provider, base: ctx.base, prompt: args.prompt, imageModel: ctx.imageModel }) });
      const data = await res.json();
      if (data.image) ctx.rememberImage(data.image);
      return { ok: !!data.ok, summary: summary((data.ok ? 'made an image. ' : 'image failed. ') + paid), text: data.ok ? 'image stored in the chat' : (data.message || 'failed') };
    }
    if (name === 'make_views') {
      const paid = 'Optional multi-view: four paid Gemini image calls.';
      const res = await ctx.backend('views', { method: 'POST', headers: { ...ctx.googleHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: args.prompt, base: ctx.googleBase || '' }) });
      const data = await res.json();
      if (data.images) ctx.rememberViews(data.images);
      return { ok: !!data.ok, summary: summary((data.ok ? 'made front, back, left, and right views. ' : 'views failed. ') + paid), text: data.ok ? '4 views stored' : (data.message || 'failed') };
    }
    if (name === 'views_to_mesh') {
      const views = ctx.views || [];
      if (views.length < 4) return { ok: false, summary: summary('needs four views first. Multi-view is optional and paid.'), text: 'no views' };
      if ((args.mode || 'carve') === 'triposr') {
        const r = await actions.startGenerate(views[0].image);
        return { ok: !!r.ok, summary: summary('sent the front view to the single-image generator'), text: JSON.stringify({ ok: r.ok, job: r.job }) };
      }
      const r = await actions.carveFromImages(views.map((v) => v.image));
      return { ok: !!r.ok, summary: summary(r.ok ? 'carved a mesh from the four views' : (r.error || 'carve failed')), text: JSON.stringify(r) };
    }
    if (name === 'export_scene') {
      await actions.exportScene(args.format || 'glb');
      return { ok: true, summary: summary(`exported ${args.format || 'glb'}`), text: 'exported' };
    }
    if (name === 'edit_select_all') {
      const r = await actions.editSelectAll();
      return { ok: !!r.ok, summary: summary(r.ok ? 'selected everything in Edit Mode' : (r.error || 'could not select')), text: JSON.stringify(r) };
    }
    if (name === 'createProgrammableMaterial') {
      const r = await actions.createProgrammableMaterial(args);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `created programmable material ${r.name}` : (r?.error || 'could not create')), text: JSON.stringify(r) };
    }
    if (name === 'editProgrammableMaterial') {
      const r = await actions.editProgrammableMaterial(args.id, args);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `edited programmable material ${args.id}` : (r?.error || 'could not edit')), text: JSON.stringify(r) };
    }
    if (name === 'buildProgrammableMaterial') {
      const r = await actions.buildProgrammableMaterial(args);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `built programmable material ${r.name}` : (r?.error || 'could not build')), text: JSON.stringify(r) };
    }
    if (name === 'listMaterialParams') {
      const r = actions.listMaterialParams(args.target, args.slot);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `listed ${r.params.length} parameter(s)` : (r?.error || 'no parameters')), text: JSON.stringify(r) };
    }
    if (name === 'setMaterialParam') {
      const r = actions.setMaterialParam(args.target, args.name, args.value, { blendMs: args.blendMs, slot: args.slot });
      return { ok: !!r?.ok, summary: summary(r?.ok ? `set ${args.name}` : (r?.error || 'could not set')), text: JSON.stringify(r) };
    }
    if (name === 'listMaterialStates') {
      const r = actions.listMaterialStates(args.target, args.slot);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `listed states` : (r?.error || 'no states')), text: JSON.stringify(r) };
    }
    if (name === 'setMaterialState') {
      const r = actions.setMaterialState(args.target, args.name, { blendMs: args.blendMs, slot: args.slot });
      return { ok: !!r?.ok, summary: summary(r?.ok ? `set state ${args.name}` : (r?.error || 'no state')), text: JSON.stringify(r) };
    }
    if (name === 'saveMaterialState') {
      const r = actions.saveMaterialState(args.target, args.name, { slot: args.slot });
      return { ok: !!r?.ok, summary: summary(r?.ok ? `saved state ${r.state}` : (r?.error || 'could not save')), text: JSON.stringify(r) };
    }
    if (name === 'setDynamicMaterial') {
      const r = actions.setDynamicMaterial?.(args.target || args.objectId || args.materialName || args.id, args.params || args);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `set dynamic material ${r.name}` : (r?.error || 'could not set dynamic material')), text: JSON.stringify(r) };
    }
    if (name === 'setExpression') {
      const r = actions.setExpression?.(args.target || args.objectId || args.id, args.name || args.expression);
      return { ok: !!r?.ok, summary: summary(r?.ok ? `set expression ${r.expression}` : (r?.error || 'could not set expression')), text: JSON.stringify(r) };
    }
    if (name === 'listExpressions') {
      const r = actions.listExpressions?.() || { ok: false, error: 'No dynamic material API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `listed ${(r.expressions || []).length} expressions` : (r.error || 'no expressions')), text: JSON.stringify(r) };
    }
    if (name === 'listScriptables') {
      const list = actions.listScriptables?.() || [];
      return { ok: true, summary: summary(`listed ${list.length} scriptable(s)`), text: JSON.stringify(list) };
    }
    if (name === 'getScript') {
      const r = actions.getScript?.(args.id) || { ok: false, error: 'No script API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `read script ${args.id}` : (r.error || 'no script')), text: JSON.stringify(r) };
    }
    if (name === 'setScript') {
      const r = actions.setScript?.(args.id, args.source) || { ok: false, error: 'No script API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `set script on ${args.id}` : (r.error || 'could not set script')), text: JSON.stringify(r) };
    }
    if (name === 'validateScript') {
      const r = actions.validateScript?.(args.source) || { ok: false, error: 'No script API' };
      return { ok: !!r.ok, summary: summary(r.ok ? 'script is valid' : (r.error || r.errors?.[0]?.message || 'script has errors')), text: JSON.stringify(r) };
    }
    if (name === 'attachScript') {
      const r = actions.attachScript?.(args.id, args.scriptId) || { ok: false, error: 'No script API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `attached ${args.scriptId}` : (r.error || 'could not attach')), text: JSON.stringify(r) };
    }
    if (name === 'detachScript') {
      const r = actions.detachScript?.(args.id) || { ok: false, error: 'No script API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `detached script from ${args.id}` : (r.error || 'could not detach')), text: JSON.stringify(r) };
    }
    if (name === 'createBlueprint') {
      const r = actions.createBlueprint?.(args) || { ok: false, error: 'No blueprint API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `created blueprint ${r.name}` : (r.error || 'could not create blueprint')), text: JSON.stringify(r) };
    }
    if (name === 'spawnActor') {
      const r = actions.spawnActor?.(args) || { ok: false, error: 'No actor API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `spawned ${r.name}` : (r.error || 'could not spawn')), text: JSON.stringify(r) };
    }
    if (name === 'setActorType') {
      const r = actions.setActorType?.(args.id, args.type) || { ok: false, error: 'No actor API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `set ${args.id} to ${args.type}` : (r.error || 'could not set type')), text: JSON.stringify(r) };
    }
    if (name === 'listActors') {
      const list = actions.listActors?.() || [];
      return { ok: true, summary: summary(`listed ${list.length} actor(s)`), text: JSON.stringify(list) };
    }
    if (name === 'listComponents') {
      const r = actions.listComponents?.(args.id) || { ok: false, error: 'No component API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `listed ${(r.components || []).length} component(s)` : (r.error || 'no components')), text: JSON.stringify(r) };
    }
    if (name === 'addComponent') {
      const r = actions.addComponent?.(args.id, args.component || {}) || { ok: false, error: 'No component API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `added ${r.component?.type || 'component'}` : (r.error || 'could not add')), text: JSON.stringify(r) };
    }
    if (name === 'removeComponent') {
      const r = actions.removeComponent?.(args.id, args.componentId) || { ok: false, error: 'No component API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `removed ${args.componentId}` : (r.error || 'could not remove')), text: JSON.stringify(r) };
    }
    if (name === 'setComponent') {
      const r = actions.setComponent?.(args.id, args.componentId, args.patch || {}) || { ok: false, error: 'No component API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `edited ${args.componentId}` : (r.error || 'could not edit')), text: JSON.stringify(r) };
    }
    if (name === 'runPlay') {
      const r = await actions.runPlay?.() || { ok: false, error: 'Play is not ready' };
      return { ok: !!r.ok, summary: summary(r.playing ? 'playing' : (r.error || 'could not play')), text: JSON.stringify(r) };
    }
    if (name === 'stopPlay') {
      const r = await actions.stopPlay?.() || { ok: false, error: 'Play is not ready' };
      return { ok: !!r.ok, summary: summary('stopped play'), text: JSON.stringify(r) };
    }
    if (name === 'newProject') {
      const ok = await ctx.confirm('Start a new project? You can undo it.');
      if (!ok) return { ok: false, summary: summary('new project cancelled'), text: 'cancelled' };
      const r = actions.newProject?.(args) || { ok: false, error: 'No project API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `new project ${r.name || ''}`.trim() : (r.error || 'could not start')), text: JSON.stringify(r) };
    }
    if (name === 'setLandscapeSize') {
      const r = actions.setLandscapeSize?.(args) || { ok: false, error: 'No landscape API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `landscape size ${r.size}` : (r.error || 'could not resize')), text: JSON.stringify(r) };
    }
    if (name === 'placePrimitive') {
      const r = actions.placePrimitive?.(args) || { ok: false, error: 'No place API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `placed ${r.name}` : (r.error || 'could not place')), text: JSON.stringify(r) };
    }
    if (name === 'setCollision') {
      const r = actions.setCollision?.(args.id, args) || { ok: false, error: 'No collision API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `set collision on ${args.id}` : (r.error || 'could not set collision')), text: JSON.stringify(r) };
    }
    if (name === 'addSpawn') {
      const r = actions.addSpawn?.(args) || { ok: false, error: 'No spawn API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `added spawn ${r.name}` : (r.error || 'could not add spawn')), text: JSON.stringify(r) };
    }
    if (name === 'saveProject') {
      const r = await actions.saveProject?.(args.path) || { ok: false, error: 'No save API' };
      return { ok: !!r.ok, summary: summary(r.ok ? `saved ${r.path}` : (r.error || 'could not save')), text: JSON.stringify(r) };
    }
    if (name === 'openProject') {
      const r = await (api.openProject || actions.openProject)?.(args.url) || { ok: false, error: 'Open is not ready' };
      return { ok: !!r.ok, summary: summary(r.ok ? 'opened the project' : (r.error || 'could not open')), text: JSON.stringify(r) };
    }
    if (name === 'setCameraClip') {
      const r = (api.setCameraClip || actions.setCameraClip)?.({ near: args.near, far: args.far }) || { ok: false, error: 'Camera clip is not ready' };
      return { ok: r.far != null, summary: summary(r.far != null ? `camera far ${r.far}` : 'could not set the clip'), text: JSON.stringify(r) };
    }
    if (name === 'getGroundHeight') {
      const y = (api.getGroundHeight || actions.getGroundHeight)?.(args.x, args.z);
      return { ok: Number.isFinite(+y), summary: summary(Number.isFinite(+y) ? `ground height ${y}` : 'no ground'), text: JSON.stringify({ y }) };
    }
  } catch (err) {
    return { ok: false, summary: summary('action failed'), text: String(err.message || err).slice(0, 300) };
  }
  return { ok: false, summary: summary('refused an unknown action'), text: 'unknown tool' };
}

export const paidTools = PAID;
