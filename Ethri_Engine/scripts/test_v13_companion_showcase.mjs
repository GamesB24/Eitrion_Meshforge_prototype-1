// Headless checks for the companion showcase changes. No browser, no model calls. Original MIT test.
import { createRuntime } from '../frontend/runtime/runtime.js';
import { createWorld } from '../frontend/runtime/world.js';
import { createCompanion, EMOTES } from '../frontend/runtime/companion.js';
import { EXPRESSIONS } from '../frontend/dynmat.js';

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

// 1. emote intent: same names as the Face program, emits a world event, refuses unknown names.
check('emote names match the Face program', JSON.stringify(EMOTES) === JSON.stringify(EXPRESSIONS), EMOTES);
const world = createWorld();
world.add({ id: 'comp', type: 'ai_agent', name: 'Grok Bot', position: [0, 0, 0], components: [{ type: 'agent' }] });
const comp = createCompanion(world);
const seen = [];
world.onEvent((ev) => { if (ev.name === 'emote' || ev.name === 'intent.done') seen.push(ev); });
const ok = comp.enqueue('comp', { kind: 'emote', expression: 'smile' });
comp.tick();
check('emote is accepted', ok.ok, ok);
check('emote emits world event with the expression', seen.some((e) => e.name === 'emote' && e.data.expression === 'smile' && e.data.id === 'comp'));
check('emote completes with intent.done', seen.some((e) => e.name === 'intent.done' && e.data.kind === 'emote'));
const bad = comp.enqueue('comp', { kind: 'emote', expression: 'angry' });
check('unknown expression is INVALID', !bad.ok && bad.code === 'INVALID', bad);

// 2. Box colliders use the node scale and the collision centre (they used to sit at the node origin, unscaled).
const actors = [
  { id: 'p', name: 'P', type: 'character', position: [0, 0, 0], components: [{ type: 'movement' }] },
  { id: 's', name: 'S', type: 'static', position: [0, 0, 0], spawn: true, tags: ['spawn'], components: [] },
  // a unit cube whose geometry sits on y = 0 (centre 0.5), scaled 4 x 2 x 4, placed at x = 6
  { id: 'crate', name: 'Crate', type: 'static', position: [6, 0, 0], scale: [4, 2, 4], components: [],
    collision: { enabled: true, type: 'box', preset: 'BlockAll', center: [0, 0.5, 0], size: [0.5, 0.5, 0.5] } },
];
const rt = createRuntime({ actors, navExtent: 4 });
await rt.configure({ version: 1, mode: 'explore', view: 'third', allowViewSwitch: true, characterId: 'p', companionId: null,
  companionDriver: 'reflex', allowAgents: false, allowBuilderAgents: false, spawnId: 's', spawn: { slot: 0, companionOffset: [1.2, 0, -1] } });
const started = await rt.start();
check('runtime starts', started.ok, started.message);
rt.step(1 / 30);
const hit = rt.physics.castRay({ x: 6, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 20, ['p']);
const top = hit ? 10 - hit.toi : null;
check('scaled crate top is at y = 2', top != null && Math.abs(top - 2) < 0.05, top);
const edge = rt.physics.castRay({ x: 7.8, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }, 20, ['p']);
check('scaled crate reaches x = 7.8 (half width 2)', !!edge && Math.abs((10 - edge.toi) - 2) < 0.05, edge && 10 - edge.toi);
check('start-up timings are reported', Number.isFinite(rt.play.state().timings.navBake), rt.play.state().timings);
rt.stop();

if (failed) { console.error(failed + ' check(s) failed'); process.exit(1); }
console.log('companion showcase tests passed');
