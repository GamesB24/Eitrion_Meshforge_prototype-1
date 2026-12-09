// Headless World API checks. No browser and no provider credit. Original MIT test.
import { createRuntime } from '../frontend/runtime/runtime.js';
import { MAX_SESSION_BODIES } from '../frontend/runtime/session.js';
import { createWorldApi } from '../frontend/agent/api.js';
import { createWorld } from '../frontend/runtime/world.js';
import { createPossession } from '../frontend/runtime/controller.js';
import { createCompanion } from '../frontend/runtime/companion.js';
import { estimateTokens } from '../frontend/agent/perception.js';
import {
  COMPANION_TOOLS, companionSystemPrompt, runScriptedWalk, toolCallsFrom, createPanelDriver,
} from '../plugins/ai-agent/companion_driver.js';

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

const actors = [
  { id: 'player_1', name: 'Bhagath', type: 'character', position: [0, 0, 0], tags: ['owner'], components: [{ type: 'movement' }] },
  { id: 'spawn_1', name: 'Spawn', type: 'static', position: [0, 0, 0], spawn: true, tags: ['spawn'], components: [] },
  { id: 'door_3', name: 'Shop door', type: 'static', position: [4, 0, 4], tags: ['interactable'], components: [{ type: 'collision', shape: 'box', size: [0.4, 1, 0.1], preset: 'BlockAll' }] },
];
for (let i = 0; i < 12; i++) {
  actors.push({
    id: 'npc_' + i, name: 'Extra ' + i, type: 'npc', position: [1 + i * 0.4, 0, 2], tags: [],
    components: [],
  });
}
const rt = createRuntime({ actors, navExtent: 4 });
const cfg = {
  version: 1, mode: 'explore', view: 'third', allowViewSwitch: true,
  characterId: 'player_1', companionId: null, companionDriver: 'reflex',
  allowAgents: false, allowBuilderAgents: false, spawnId: 'spawn_1',
  spawn: { slot: 0, companionOffset: [1.2, 0, -1] },
};
const scene = {
  actors: actors.map((a) => ({ id: a.id, type: a.type, name: a.name, spawn: !!a.spawn, tags: a.tags || [] })),
  blueprints: [],
};
const configured = await rt.configure(cfg);
check('configure accepts explore', configured.ok === true, configured);
const started = await rt.start();
check('play starts headless', started.ok === true, started.message);

const play = { id: 'bot', kind: 'agent', scopes: ['world:read', 'play'] };
const builder = { id: 'builder', kind: 'agent', scopes: ['world:read', 'play', 'build'] };
const owner = { id: 'owner', kind: 'human', role: 'owner', scopes: ['world:read', 'play', 'build', 'admin'] };
const central = { id: 'grok', kind: 'agent', role: 'central', name: 'Grok Bot', scopes: ['world:read', 'play', 'build', 'admin'] };
const refused = rt.api.call(play, 'build.batch', { ops: [{ op: 'place', name: 'Box', position: [1, 0, 1] }] });
check('a play token cannot build', refused.ok === false && refused.code === 'SCOPE' && typeof refused.hint === 'string', refused);
const exploreBuild = rt.api.call(builder, 'build.batch', { ops: [{ op: 'place', name: 'Box', position: [3, 0, 0] }] });
check('a stranger cannot hold build', exploreBuild.ok === false && exploreBuild.code === 'SCOPE');
const allowed = rt.api.call(owner, 'build.batch', { ops: [{ op: 'place', id: 'crate', name: 'Crate', position: [3, 0, 0], type: 'static' }] });
check('the world owner may place one undo step', allowed.ok === true && allowed.ids?.length === 1, allowed);
const centralPlace = rt.api.call(central, 'build.batch', { ops: [{ op: 'place', id: 'crate2', name: 'Crate 2', position: [4, 0, 0], type: 'static' }] });
check('the central agent may place', centralPlace.ok === true, centralPlace);
const undone = rt.api.undoLastBuild();
check('undo restores the last batch', undone.ok === true && !rt.world.get('crate2') && !!rt.world.get('crate'));

const bound = rt.api.call(play, 'body.bind', { spawnCompanion: true, role: 'companion' });
check('bind spawns a companion', bound.ok === true && bound.bodyId, bound);
const again = rt.api.call({ id: 'other', kind: 'agent', scopes: ['play'] }, 'body.bind', { actorId: bound.bodyId, role: 'companion' });
check('a held companion is TAKEN', again.ok === false && again.code === 'TAKEN');
const seen = rt.api.call(play, 'perceive', { body: bound.bodyId, format: 'text', limit: 12 });
check('perception is text with a version', seen.ok && typeof seen.text === 'string' && seen.text.startsWith('v=') && seen.text.includes('self:'), seen.text?.slice?.(0, 80));
const tokens = estimateTokens(seen.text);
console.log('PERCEPTION_CHARS', tokens.chars, 'PERCEPTION_TOKENS_EST', tokens.tokensEstimate);
check('twelve nearby actors stay compact', tokens.chars < 2500 && seen.text.includes('kind'));
const follow = rt.api.call(play, 'act', { bodyId: bound.bodyId, intent: { kind: 'follow', target: 'player_1', distance: 3 } });
check('follow queues', follow.ok === true && follow.intentId, follow);
let done = null;
for (let i = 0; i < 10 && !done; i++) {
  rt.step(1 / 30);
  done = rt.world.eventsSince(0).find((ev) => ev.name === 'intent.done' && ev.data?.intentId === follow.intentId);
}
check('follow completes with intent.done', !!done, done);
const said = rt.api.call(play, 'act', { bodyId: bound.bodyId, intent: { kind: 'say', text: 'I am here.' } });
rt.step(1 / 30);
const saidDone = rt.world.eventsSince(0).find((ev) => ev.name === 'intent.done' && ev.data?.intentId === said.intentId);
check('say completes with intent.done', said.ok && saidDone?.data?.text === 'I am here.');
const far = rt.api.call(play, 'act', { bodyId: bound.bodyId, intent: { kind: 'interact', target: 'door_3' } });
rt.step(1 / 30);
const missed = rt.world.eventsSince(0).find((ev) => ev.name === 'intent.failed' && ev.data?.intentId === far.intentId);
check('interact out of range explains the next step', missed?.data?.code === 'BLOCKED' && /move_to/.test(missed.data.hint || ''), missed?.data);

check('the panel prompt names four tools', companionSystemPrompt().includes('perceive') && COMPANION_TOOLS.length === 4);
const parsed = toolCallsFrom({ text: 'act {"kind":"follow"}', tool_calls: [{ name: 'say', arguments: { text: 'hi' } }] });
check('provider tool calls win over message text', parsed.length === 1 && parsed[0].name === 'say' && parsed[0].arguments.text === 'hi');
const mock = createPanelDriver({
  bodyId: bound.bodyId,
  call: (op, args) => rt.api.call(play, op, args),
  request: async () => ({ tool_calls: [{ name: 'say', arguments: { text: 'mock' } }] }),
});
const script = [
  { t: 10, name: 'owner.said', data: { text: 'come here' } },
  { t: 40, name: 'near', data: { dist: 3 } },
  { t: 90, name: 'intent.failed', data: { code: 'BLOCKED' } },
  { t: 120, name: 'owner.said', data: { text: 'wait' } },
  { t: 180, name: 'near', data: { dist: 2 } },
  { t: 240, name: 'owner.said', data: { text: 'look' } },
];
const calls = await runScriptedWalk(mock, script);
console.log('PANEL_MOCK_CALLS', calls, 'over 300s scripted walk');
check('the panel driver calls once per event and not on a timer', calls === 6);

const idle = createWorld();
const api = createWorldApi({
  world: idle,
  possession: createPossession(idle),
  companion: createCompanion(idle),
  drivers: { AgentDriver() { return { id: 'x', kind: 'agent', read() { return {}; } }; } },
  getConfig: () => null,
  setConfig() {},
  start: () => ({ ok: true }),
  stop: () => ({ ok: true }),
  sceneIndex: () => ({ actors: [], blueprints: [] }),
});
const early = api.call(play, 'act', { bodyId: 'missing', intent: { kind: 'wait', seconds: 1 } });
check('acting before play is NOT_PLAYING', early.ok === false && early.code === 'NOT_PLAYING');

const crowd = [];
for (let i = 0; i < MAX_SESSION_BODIES; i++) {
  crowd.push({ id: 'c' + i, name: 'C' + i, type: 'character', position: [i, 0, 8], components: [{ type: 'movement' }] });
}
crowd.push({ id: 'spawn_full', name: 'Spawn', type: 'static', spawn: true, tags: ['spawn'], position: [0, 0, 8], components: [] });
const fullRt = createRuntime({
  actors: crowd,
  navExtent: 2,
  sceneIndex: () => ({
    actors: crowd.map((a) => ({ id: a.id, type: a.type, name: a.name, spawn: !!a.spawn, tags: a.tags || [] })),
    blueprints: [],
  }),
});
const fullCfg = { ...cfg, characterId: 'c0', companionId: null, spawnId: 'spawn_full' };
await fullRt.configure(fullCfg);
const fullStart = await fullRt.start();
check('a full session of 20 still starts', fullStart.ok === true, fullStart.message);
const overflow = fullRt.api.call(play, 'body.bind', { spawnCompanion: true, role: 'companion' });
check('the 21st body is refused', overflow.ok === false && overflow.code === 'FULL' && /20/.test(overflow.message), overflow);

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('agent api tests passed');
