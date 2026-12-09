// Headless step timing: 1 character, 1 companion, 200 static colliders.
// Also records Rapier init time and the vendored module size. Measured, not estimated.
import { statSync } from 'node:fs';
import { createRuntime } from '../frontend/runtime/runtime.js';
import { initPhysics } from '../frontend/runtime/physics.js';

const actors = [
  { id: 'player_1', name: 'Player', type: 'character', position: [0, 1, 0], tags: [], components: [{ type: 'movement' }] },
  { id: 'comp_1', name: 'Companion', type: 'ai_agent', position: [1.2, 1, -1], tags: [], components: [{ type: 'agent' }, { type: 'movement' }] },
  { id: 'spawn_1', name: 'Spawn', type: 'static', position: [0, 0, 0], spawn: true, tags: ['spawn'], components: [] },
];
for (let i = 0; i < 200; i++) {
  const x = (i % 20) * 1.5 - 15;
  const z = ((i / 20) | 0) * 1.5 - 8;
  actors.push({
    id: 'box_' + i,
    name: 'Box ' + i,
    type: 'static',
    position: [x, 0.5, z],
    tags: [],
    components: [{ type: 'collision', shape: 'box', size: [0.4, 0.5, 0.4], preset: 'BlockAll' }],
  });
}
const file = new URL('../frontend/vendor/rapier/rapier.mjs', import.meta.url);
const bytes = statSync(file).size;
const t0 = performance.now();
await initPhysics();
const initMs = performance.now() - t0;
const rt = createRuntime({
  actors,
  navExtent: 4,
  sceneIndex: () => ({
    actors: actors.map((a) => ({ id: a.id, type: a.type, name: a.name, spawn: !!a.spawn, tags: a.tags || [] })),
    blueprints: [],
  }),
});
const cfg = {
  version: 1, mode: 'explore', view: 'third', allowViewSwitch: true,
  characterId: 'player_1', companionId: 'comp_1', companionDriver: 'reflex',
  allowAgents: false, allowBuilderAgents: false, spawnId: 'spawn_1',
  spawn: { slot: 0, companionOffset: [1.2, 0, -1] },
};
await rt.configure(cfg);
const started = await rt.start();
if (!started.ok) {
  console.error(started);
  process.exit(1);
}
const samples = [];
for (let i = 0; i < 20; i++) rt.step(1 / 30);
for (let i = 0; i < 120; i++) {
  const a = performance.now();
  rt.step(1 / 30);
  samples.push(performance.now() - a);
}
samples.sort((a, b) => a - b);
const mid = samples.length >> 1;
const median = samples.length % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2;
console.log(JSON.stringify({
  rapierInitMs: initMs,
  rapierModuleBytes: bytes,
  stepMedianMs: median,
  samples: samples.length,
  note: 'Headless Node. Browser timing was not measured in this run unless a later line says so.',
}, null, 2));
