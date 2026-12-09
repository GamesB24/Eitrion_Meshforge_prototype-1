// Headless play-runtime checks. No browser. Original MIT test.
import { publicActor, blankActor, normaliseActor } from '../frontend/actors.js';
import { normaliseComponent } from '../frontend/components.js';
import { createWorldApi, humanPrincipal } from '../frontend/agent/api.js';
import { applyFirstPersonHides, createCameraRig, BLEND_SECONDS } from '../frontend/runtime/camera.js';
import { syncCharacters, stepCharacters } from '../frontend/runtime/character.js';
import { AgentDriver, PlayerDriver, createPossession } from '../frontend/runtime/controller.js';
import { focusAlong } from '../frontend/runtime/interaction.js';
import { initPhysics } from '../frontend/runtime/physics.js';
import { PLAY_MODES, attachPlayConfig, defaultPlayConfig, migrate, validatePlayConfig } from '../frontend/runtime/playconfig.js';
import { MAX_SESSION_BODIES, admitSessionBody, sessionBodyCount } from '../frontend/runtime/session.js';
import { readFileSync } from 'node:fs';
import { assignSpawn, respawn } from '../frontend/runtime/spawn.js';
import { createTicker, FIXED_DT, MAX_SUBSTEPS } from '../frontend/runtime/tick.js';
import { createWorld } from '../frontend/runtime/world.js';
import { gridAstar, lineOfSight } from '../frontend/runtime/astar_js.js';
import { createRuntime } from '../frontend/runtime/runtime.js';

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

const pub = publicActor(blankActor('ai_agent'));
check('ai_agent type is saved without a controller', pub.type === 'ai_agent' && !('controller' in pub));
check('camera type is kept for old projects alongside the originals', normaliseActor({ type: 'npc' }).type === 'npc' && normaliseActor({ type: 'camera' }).type === 'camera');
check('a saved controller is dropped on load', normaliseActor({ type: 'character', controller: { kind: 'player' } }).controller === null);
const move = normaliseComponent({ type: 'movement', walk: 3 });
const agent = normaliseComponent({ type: 'agent', defaultDriver: 'link', followDistance: 4 });
check('movement and agent components normalise', move?.walk === 3 && move.killY === -50 && agent?.defaultDriver === 'link' && agent.followDistance === 4);

check('play modes are only Explore and Build', PLAY_MODES.join(',') === 'explore,build');
check('missing playConfig stays missing', migrate(null) === null && migrate(undefined) === null);
const bodies = [];
for (let i = 0; i < MAX_SESSION_BODIES; i++) bodies.push({ type: i % 2 ? 'ai_agent' : 'character', alive: true });
const packed = admitSessionBody(bodies, 0);
const overflow = admitSessionBody(bodies, 1);
bodies.push({ type: 'static', alive: true });
const sessionTs = readFileSync(new URL('../session/capacity.ts', import.meta.url), 'utf8');
check('20 bodies is the hard cap', MAX_SESSION_BODIES === 20 && packed.ok && !overflow.ok && overflow.code === 'FULL');
check('a static mesh does not take a session slot', sessionBodyCount(bodies) === 20);
check('the session server re-exports that one constant', sessionTs.includes('MAX_SESSION_BODIES') && sessionTs.includes('frontend/runtime/session.js'));
const cfg = defaultPlayConfig();
cfg.characterId = 'player_1';
cfg.spawnId = 'spawn_1';
const index = {
  actors: [
    { id: 'player_1', type: 'character', name: 'Bhagath' },
    { id: 'spawn_1', type: 'static', name: 'Spawn', spawn: true, tags: ['spawn'] },
    { id: 'comp_1', type: 'ai_agent', name: 'Ethri' },
  ],
};
let checked = validatePlayConfig(cfg, index);
check('a complete explore setup passes', checked.ok, checked.errors);
cfg.mode = 'nope';
checked = validatePlayConfig(cfg, index);
check('mode error is step 1', !checked.ok && checked.errors.some((e) => e.step === 1));
cfg.mode = 'explore';
cfg.view = 'orbit';
checked = validatePlayConfig(cfg, index);
check('view error is step 2', checked.errors.some((e) => e.step === 2));
cfg.view = 'third';
cfg.characterId = 'spawn_1';
checked = validatePlayConfig(cfg, index);
check('character error is step 3', checked.errors.some((e) => e.step === 3));
cfg.characterId = 'player_1';
cfg.companionId = 'player_1';
checked = validatePlayConfig(cfg, index);
check('companion error is step 4', checked.errors.some((e) => e.step === 4));
cfg.companionId = null;
cfg.spawnId = null;
checked = validatePlayConfig(cfg, index);
check('spawn error is step 5', checked.errors.some((e) => e.step === 5));
cfg.spawnId = 'spawn_1';
const manifest = { version: 1, notes: { keep: true }, game: { other: 2 }, objects: [] };
attachPlayConfig(manifest, cfg);
check('unknown scene blocks survive playConfig', manifest.notes.keep === true && manifest.game.other === 2 && manifest.game.playConfig.characterId === 'player_1' && manifest.version === 1);

const world = createWorld();
world.add({ id: 'spawn_1', type: 'static', name: 'Spawn', spawn: true, position: [2, 0, 3], companionOffset: [1.2, 0, -1] });
world.add({ id: 'player_1', type: 'character', name: 'Bhagath', position: [9, 0, 9] });
world.add({ id: 'comp_1', type: 'ai_agent', name: 'Ethri', position: [0, 0, 0] });
const places = assignSpawn({ ...cfg, spawnId: 'spawn_1', spawn: { slot: 0, companionOffset: [1.2, 0, -1] } }, world.entities());
check('player spawn uses the spawn point', places.player.position[0] === 2 && places.player.position[2] === 3);
check('companion offset is applied', places.companion.position[0] === 3.2 && places.companion.position[2] === 2);
const before = world.version;
world.touch('player_1');
const delta = world.changesSince(before);
check('version bumps and changesSince returns the row', world.version === before + 1 && delta.length === 1 && delta[0].id === 'player_1');
const snap = world.snapshot();
world.get('player_1').transform.position[0] = 50;
world.restore(snap);
check('snapshot restore puts the player back', world.get('player_1').transform.position[0] === 9);

const possession = createPossession(world);
const first = possession.possess('player_1', PlayerDriver(() => ({})));
const taken = possession.possess('player_1', AgentDriver());
check('a second driver is TAKEN', first.ok && !taken.ok && taken.code === 'TAKEN');
const reflex = possession.possess('comp_1', AgentDriver());
check('a free companion can be possessed', reflex.ok === true);
respawn(world.get('player_1'), { position: [1, 2, 3], yaw: 10 });
check('respawn writes the transform', world.get('player_1').transform.position[1] === 2 && world.get('player_1').yaw === 10);

let n = 0;
const ticker = createTicker({ input() { n += 1; } });
const once = ticker.step(FIXED_DT);
const burst = ticker.step(1);
check('fixed step is 30 Hz and bursts cap at 5', once.substeps === 1 && burst.substeps === MAX_SUBSTEPS && n === 6);

const cam = { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, lookAt() {} };
const rig = createCameraRig({ camera: cam, getPlayer: () => ({ transform: { position: [0, 0, 0] }, yaw: 0 }) });
rig.begin('third', true);
const beforeToggle = rig.mode;
rig.toggle();
rig.update(BLEND_SECONDS);
check('view blend finishes within 0.3 s', beforeToggle === 'third' && rig.mode === 'first' && rig.blend === 1 && BLEND_SECONDS <= 0.3);
const head = { name: 'head', hideInFirstPerson: true, visible: true, wasVisible: true };
applyFirstPersonHides([head], 'first');
check('first person hides the head mesh', head.visible === false);

const door = world.add({ id: 'door_3', type: 'static', name: 'Shop door', position: [0, 0, 2], tags: ['interactable'] });
const player = world.get('player_1');
player.transform.position = [0, 0, 0];
player.yaw = 0;
const focus = focusAlong(world.entities(), { x: 0, y: 1.2, z: 0 }, { x: 0, y: 0, z: 1 }, 2.5, player.id);
check('interaction ray finds the door', focus?.id === 'door_3');
void door;

const physics = await initPhysics();
physics.addCollider({ id: 'floor', shape: 'box', position: [0, -0.05, 0], size: [20, 0.05, 20] });
physics.addCollider({ id: 'wall', shape: 'box', position: [1.2, 1, 0], size: [0.15, 1, 2] });
physics.addCharacter({ id: 'hero', position: [0, 0, 0], radius: 0.3, halfHeight: 0.5, stepHeight: 0.35 });
const sim = createWorld();
const hero = sim.add({ id: 'hero', type: 'character', name: 'Hero', position: [0, 0, 0], components: [{ type: 'movement', killY: -2 }] });
hero.respawnAt = [0, 0, 0];
hero.intent = { moveX: 1, moveZ: 0, yaw: 90, jump: false, sprint: false, interact: false };
for (let i = 0; i < 40; i++) {
  stepCharacters(sim, physics, FIXED_DT, { onEvent(name, data) { sim.emit(name, data); } });
  physics.step();
  syncCharacters(sim, physics, { onEvent(name, data) { sim.emit(name, data); } });
}
check('the character walks and slides along the wall', hero.transform.position[0] > 0.2 && hero.transform.position[0] < 1.05, hero.transform.position);

physics.addCollider({ id: 'step', shape: 'box', position: [0, 0.15, 2], size: [1, 0.15, 0.4] });
const climber = sim.add({ id: 'climber', type: 'character', name: 'Climber', position: [0, 0, 0.2], components: [{ type: 'movement' }] });
physics.addCharacter({ id: 'climber', position: [0, 0, 0.2], radius: 0.3, halfHeight: 0.5, stepHeight: 0.35 });
climber.intent = { moveX: 0, moveZ: 1, yaw: 0, jump: false, sprint: false, interact: false };
let maxStepY = climber.transform.position[1];
for (let i = 0; i < 50; i++) {
  stepCharacters(sim, physics, FIXED_DT);
  physics.step();
  syncCharacters(sim, physics);
  if (climber.transform.position[1] > maxStepY) maxStepY = climber.transform.position[1];
}
check('the character climbs a step under stepHeight', maxStepY > 0.15, { maxStepY, end: climber.transform.position });

const jumper = sim.add({ id: 'jumper', type: 'character', name: 'Jumper', position: [0, 0, -4], components: [{ type: 'movement' }] });
physics.addCharacter({ id: 'jumper', position: [0, 0, -4], radius: 0.3, halfHeight: 0.5, stepHeight: 0.35 });
for (let i = 0; i < 5; i++) {
  jumper.intent = { moveX: 0, moveZ: 0, yaw: 0, jump: false, sprint: false, interact: false };
  stepCharacters(sim, physics, FIXED_DT);
  physics.step();
  syncCharacters(sim, physics);
}
const groundedY = jumper.transform.position[1];
jumper.intent = { moveX: 0, moveZ: 0, yaw: 0, jump: true, sprint: false, interact: false };
let leftGround = false;
for (let i = 0; i < 12; i++) {
  if (i > 0) jumper.intent = { ...jumper.intent, jump: false };
  stepCharacters(sim, physics, FIXED_DT, { onEvent(name) { if (name === 'jumped') leftGround = true; } });
  physics.step();
  syncCharacters(sim, physics);
}
check('jump leaves the ground', leftGround || jumper.transform.position[1] > groundedY + 0.15, { y: jumper.transform.position[1], groundedY, leftGround });

const faller = sim.add({ id: 'faller', type: 'character', name: 'Faller', position: [0, 5, 30], components: [{ type: 'movement', killY: -1 }] });
faller.respawnAt = [4, 0, 0];
physics.addCharacter({ id: 'faller', position: [0, 5, 30], radius: 0.3, halfHeight: 0.5, stepHeight: 0.35 });
let fell = false;
for (let i = 0; i < 90; i++) {
  faller.intent = { moveX: 0, moveZ: 0, yaw: 0, jump: false, sprint: false, interact: false };
  stepCharacters(sim, physics, FIXED_DT, { onEvent(name) { if (name === 'fell_out') fell = true; } });
  physics.step();
  syncCharacters(sim, physics, { onEvent(name) { if (name === 'fell_out') fell = true; } });
}
check('falling below killY respawns', fell && Math.abs(faller.transform.position[0] - 4) < 0.2, faller.transform.position);

const floorless = createRuntime({
  actors: [
    { id: 'player_1', name: 'Player', type: 'character', position: [0, 1, 0], components: [{ type: 'movement', killY: -20 }] },
    { id: 'spawn_1', name: 'Spawn', type: 'static', spawn: true, tags: ['spawn'], position: [0, 1, 0], components: [] },
  ],
  navExtent: 2,
});
await floorless.configure({
  version: 1, mode: 'explore', view: 'third', allowViewSwitch: true,
  characterId: 'player_1', companionId: null, companionDriver: 'reflex',
  allowAgents: false, allowBuilderAgents: false, spawnId: 'spawn_1',
  spawn: { slot: 0, companionOffset: [1.2, 0, -1] },
});
const stood = await floorless.start();
for (let i = 0; i < 45; i++) floorless.step(FIXED_DT);
const stoodY = floorless.world.get('player_1').transform.position[1];
check('an empty level gets a ground under the spawn', stood.ok && stoodY > 0.4, stoodY);

const open = new Uint8Array(9);
const path = gridAstar(3, 3, open, 0, 8, true);
check('js A* diagonal path', path.join(',') === '0,4,8', path);
check('line of sight across an open grid', lineOfSight(3, 3, open, 0, 8) === true);
open[4] = 1;
check('a blocked centre cell breaks that line', lineOfSight(3, 3, open, 0, 8) === false);

void humanPrincipal;
void createWorldApi;

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('runtime tests passed');
