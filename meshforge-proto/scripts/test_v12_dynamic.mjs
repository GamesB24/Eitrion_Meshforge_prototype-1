// Dynamic material: face program, UV alignment, import plan, save data, agent tools.
import { isTool, runTool, TOOLS } from '../plugins/ai-agent/tools.js';
import { createBus } from '../frontend/bus.js';
import {
  EXPRESSIONS, FACE_MATERIAL_NAME, alignUv, applyDynamicPatch, axisFromSize, boundsOfSlot,
  createDynamicActions, defaultDynamic, exportDynamic, expressionIndex, fragmentShader,
  importSlotPlan, listPrograms, projectObject, registerDynamicProgram, uvFromBounds,
} from '../frontend/dynmat.js';

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

check('five expressions', EXPRESSIONS.join() === 'blank,smile,confused,error,oh');
check('blank is zero', expressionIndex('blank') === 0 && expressionIndex('oh') === 4 && expressionIndex('nope') === -1);
const programs = listPrograms();
check('face program is built in', programs.some((p) => p.id === 'face' && p.builtin && p.expressions.length === 5));

const src = fragmentShader('face');
check('face shader has no texture', !/sampler2D|samplerCube|texture2D|texture\s*\(/.test(src));
check('face shader draws the procedural mask', src.includes('mfDrawFace') && src.includes('uExpression') && src.includes('uTalking') && src.includes('uSpeech'));
check('functions sit outside main', src.indexOf('float mfDrawFace') < src.indexOf('void main()'));
check('mask runs inside main', src.indexOf('mfMask = mfDrawFace') > src.indexOf('void main()'));
check('unknown program degrades to a flat colour', fragmentShader('missing').includes('mfMask = 0.0'));

const fresh = defaultDynamic();
check('new dynamic material is blank and procedural', fresh.kind === 'dynamic' && fresh.program === 'face' && fresh.expression === 'blank' && fresh.talking === false);
check('default flip V corrects this panel', fresh.uv.flipV === true && fresh.uv.source === 'uv');
const saved = JSON.stringify(exportDynamic({ ...fresh, id: 'dyn1', expression: 'smile', talking: true, speech: 0.7 }));
check('saved spec has no texture payload', saved.includes('"smile"') && !saved.includes('data:image') && !saved.includes('sampler') && !/localStorage|\/tmp\//.test(saved));
const round = applyDynamicPatch(defaultDynamic({ name: 'Reloaded' }), JSON.parse(saved));
check('a saved spec loads back', round.ok && round.material.expression === 'smile' && round.material.talking === true && Math.abs(round.material.speech - 0.7) < 1e-6);

const bad = applyDynamicPatch(defaultDynamic(), { expression: 'angry' });
check('unknown expression is refused', !bad.ok && /unknown expression/i.test(bad.error));
const badAxis = applyDynamicPatch(defaultDynamic(), { axis: 'w' });
check('axis is x y or z', !badAxis.ok);

const flipped = alignUv([0.2, 0.1], { flipV: true, flipU: false, scaleU: 1, scaleV: 1, rotation: 0 });
check('flip V mirrors around the centre', Math.abs(flipped[0] - 0.2) < 1e-6 && Math.abs(flipped[1] - 0.9) < 1e-6, flipped);
const turned = alignUv([0.75, 0.5], { flipV: false, rotation: 180 });
check('rotation 180 turns U around the centre', Math.abs(turned[0] - 0.25) < 1e-6 && Math.abs(turned[1] - 0.5) < 1e-6, turned);
const shifted = alignUv([0.5, 0.5], { flipV: false, offsetU: 0.1, offsetV: -0.2 });
check('positive offset moves the sample back so the drawing moves that way', Math.abs(shifted[0] - 0.4) < 1e-6 && Math.abs(shifted[1] - 0.7) < 1e-6, shifted);

const top = projectObject([0, 1, 0.2], { source: 'object', axis: 'z', center: [0, 0, 0], size: [2, 2], flipV: false, aspect: 1 });
const bottom = projectObject([0, -1, 0.2], { source: 'object', axis: 'z', center: [0, 0, 0], size: [2, 2], flipV: false });
check('object projection puts +Y at the top of the panel', top[1] > 0.9 && bottom[1] < 0.1 && Math.abs(top[0] - 0.5) < 1e-6, { top, bottom });

const positions = new Float32Array([
  -1, -0.5, 0.4, 1, -0.5, 0.4, 0, 0.5, 0.5,
]);
const slots = [0];
const bounds = boundsOfSlot(positions, null, slots, 0);
check('slot bounds find the thin axis', bounds && axisFromSize(bounds.size) === 'z', bounds && bounds.size);
const fitted = uvFromBounds(bounds);
check('fitted UVs keep mesh flip V and the panel aspect', fitted.flipV === true && fitted.axis === 'z' && fitted.aspect > 1 && fitted.size[0] === 2, fitted);

const plan = importSlotPlan([{ name: FACE_MATERIAL_NAME }, { name: 'bot bogy' }]);
check('only the named face material is replaced', plan[0].dynamic && plan[0].keep === false && plan[1].dynamic === false && plan[1].keep === true);
check('a saved dynamic spec is still dynamic', importSlotPlan([{ name: 'Other', saved: { kind: 'dynamic' } }])[0].dynamic);

const rejected = registerDynamicProgram({ id: 'photo', mask: 'mfMask = texture2D(uMap, mfP).r;' });
check('a texture program is refused', !rejected.ok);
const added = registerDynamicProgram({ id: 'glow', name: 'Glow', expressions: ['off', 'on'], mask: 'mfMask = mfP.x > 0.0 ? uExpression : 0.0;\n' });
check('another program can be registered', added.ok && listPrograms().some((p) => p.id === 'glow'));
check('face program stays built in', !registerDynamicProgram({ id: 'face', mask: 'mfMask = 1.0;\n' }).ok);

function memoryMats() {
  const lib = [];
  return {
    lib,
    byId: (id) => lib.find((m) => m.id === id),
    create(def) {
      const row = { ...JSON.parse(JSON.stringify(def)), id: def.id || ('id' + (lib.length + 1)) };
      lib.push(row);
      return row;
    },
  };
}
const mats = memoryMats();
mats.create({ ...defaultDynamic({ name: 'Bot-face_Dynamic_Mat' }), id: 'face1' });
const mesh = {
  isMesh: true,
  name: 'Head',
  userData: { sceneId: 'avatar', mf: { slots: ['face1'], active: 0 } },
  traverse(fn) { fn(mesh); },
};
const bus = createBus();
const heard = [];
bus.on('ai:material', (body) => { heard.push(body); return { ok: true, dynamic: true }; });
const actions = createDynamicActions({
  mats,
  bus,
  findMesh: (id) => (id === 'avatar' || id === 'Head' ? mesh : null),
  selected: () => mesh,
});
check('list expressions', actions.listExpressions().expressions.join() === EXPRESSIONS.join());
const set = actions.setExpression('avatar', 'confused');
check('setExpression by object id', set.ok && mats.byId('face1').expression === 'confused' && mats.byId('face1').talking === false);
check('expression emits ai:material', heard.length === 1 && heard[0].kind === 'dynamic' && heard[0].expression === 'confused' && !JSON.stringify(heard[0]).includes('/api/'));
const params = actions.setDynamicMaterial('Bot-face_Dynamic_Mat', { talking: true, speech: 0.8, faceColor: '#ffffff', background: '#101010', offsetU: 0.05, flipV: true });
check('setDynamicMaterial by name', params.ok && mats.byId('face1').talking === true && Math.abs(mats.byId('face1').speech - 0.8) < 1e-6 && mats.byId('face1').uv.offsetU === 0.05);
check('update emits ai:material', heard.length === 2 && heard[1].action === 'update' && heard[1].talking === true);
const missing = actions.setExpression('nope', 'smile');
check('a missing target is an error', !missing.ok);
const implied = actions.setExpression(null, 'oh');
check('one dynamic material is the default target', implied.ok && mats.byId('face1').expression === 'oh');
const project = JSON.parse(JSON.stringify(mats.lib));
check('project json keeps the dynamic material', project[0].kind === 'dynamic' && project[0].expression === 'oh' && project[0].uv.flipV === true);

const names = ['setDynamicMaterial', 'setExpression', 'listExpressions'];
check('agent tools are whitelisted', names.every((name) => isTool(name) && TOOLS.some((tool) => tool.name === name)));
const calls = [];
const api = { actions: {
  setDynamicMaterial: (target, params) => { calls.push(['mat', target, params.expression]); return { ok: true, name: 'Face', expression: params.expression }; },
  setExpression: (target, name) => { calls.push(['expr', target, name]); return { ok: true, expression: name, name: 'Face' }; },
  listExpressions: () => ({ ok: true, expressions: EXPRESSIONS }),
} };
const listed = await runTool({ api, confirm: async () => true }, 'listExpressions', {});
check('listExpressions tool', listed.ok && listed.text.includes('smile'));
await runTool({ api, confirm: async () => true }, 'setExpression', { target: 'avatar', name: 'error' });
await runTool({ api, confirm: async () => true }, 'setDynamicMaterial', { target: 'avatar', params: { expression: 'oh', talking: false } });
check('tools call the actions', calls.some((c) => c[0] === 'expr' && c[2] === 'error') && calls.some((c) => c[0] === 'mat' && c[2] === 'oh'));

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('dynamic material tests ok');
