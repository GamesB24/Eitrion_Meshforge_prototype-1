// External Agent Link client. Original MIT code.
// Usage: node scripts/agent_example.mjs --token <dev token>
// The MeshForge page must be open with Allow agents on, or pass --self-host
// to answer the socket with the headless runtime (no browser, no model calls).

import { createRuntime } from '../frontend/runtime/runtime.js';

const args = process.argv.slice(2);
function flag(name, fallback = '') {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

const token = flag('--token');
const http = flag('--http', 'http://127.0.0.1:8000');
const linkUrl = flag('--link', 'ws://127.0.0.1:8000/agent/link');
const hostUrl = flag('--host', 'ws://127.0.0.1:8000/agent/host');
const selfHost = args.includes('--self-host');

if (!token) {
  console.error('Pass --token from POST /api/agent/tokens on the local server.');
  process.exit(2);
}

const actors = [
  { id: 'player_1', name: 'Bhagath', type: 'character', position: [0, 0, 0], tags: ['player'], spawn: false, components: [{ type: 'movement' }] },
  { id: 'spawn_1', name: 'Spawn', type: 'static', position: [0, 0, 0], tags: ['spawn'], spawn: true, components: [] },
  { id: 'door_3', name: 'Shop door', type: 'static', position: [6, 0, 6], tags: ['interactable'], components: [{ type: 'collision', shape: 'box', size: [0.5, 1, 0.1], preset: 'BlockAll' }] },
];

if (selfHost) {
  const rt = createRuntime({ actors, navExtent: 4, WebSocketImpl: WebSocket, agentUrl: hostUrl });
  const cfg = {
    version: 1, mode: 'explore', view: 'third', allowViewSwitch: true,
    characterId: 'player_1', companionId: null, companionDriver: 'link',
    allowAgents: true, allowBuilderAgents: false, spawnId: 'spawn_1',
    spawn: { slot: 0, companionOffset: [1.2, 0, -1] },
  };
  await rt.configure(cfg);
  const started = await rt.start();
  if (!started.ok) {
    console.error(started);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 300));
  const timer = setInterval(() => rt.step(1 / 30), 1000 / 30);
  setTimeout(() => { clearInterval(timer); rt.stop(); process.exit(1); }, 20000);
}
const socket = new WebSocket(linkUrl);
const pending = new Map();
let bodyId = null;

function send(msg) { socket.send(JSON.stringify(msg)); }

socket.addEventListener('open', () => {
  send({ t: 'hello', token, agent: { name: 'Example Agent' }, proto: 1 });
});

socket.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.t === 'welcome') {
    console.log('welcome', msg.scopes.join(','));
    send({ t: 'call', id: 1, op: 'body.bind', args: { spawnCompanion: true, role: 'companion' } });
    return;
  }
  if (msg.t === 'result' && msg.id === 1) {
    if (!msg.ok) { console.error(msg); process.exit(1); }
    bodyId = msg.bodyId;
    console.log('bound', bodyId);
    send({ t: 'call', id: 2, op: 'subscribe', args: { events: ['owner.said', 'intent.done', 'intent.failed'], throttleMs: 0 } });
    send({ t: 'call', id: 3, op: 'perceive', args: { body: bodyId, format: 'text' } });
    return;
  }
  if (msg.t === 'result' && msg.id === 3) {
    console.log(msg.text || msg.self);
    send({ t: 'call', id: 4, op: 'act', args: { bodyId, intent: { kind: 'follow', target: 'player_1' } } });
    return;
  }
  if (msg.t === 'result' && msg.id === 4) {
    console.log('follow', msg.intentId);
    send({ t: 'call', id: 5, op: 'act', args: { bodyId, intent: { kind: 'say', text: 'I am here.' } } });
    return;
  }
  if (msg.t === 'event' && msg.name === 'intent.done') {
    console.log('intent.done', msg.data?.intentId, msg.data?.kind || '');
    if (msg.data?.kind === 'say' || msg.data?.text) {
      console.log('example finished');
      process.exit(0);
    }
  }
  if (msg.t === 'result' && msg.ok === false) {
    console.error(msg);
    process.exit(1);
  }
  pending.set(msg.id, msg);
});

socket.addEventListener('error', () => {
  console.error('Could not open ' + linkUrl + '. Is the server running? See ' + http + '/api/agent/tokens');
  process.exit(1);
});
