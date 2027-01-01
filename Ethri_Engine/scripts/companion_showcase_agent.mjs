// Grok Bot drives its companion body over Agent Link: bind, emote, say, move, look. No model calls.
// Original MIT code.
//
// The MeshForge page must be open, Play running, and the play config set to allow agents
// (scripts/build_farm_arena.mjs sets companionDriver 'link'). Then:
//   node scripts/companion_showcase_agent.mjs --http http://127.0.0.1:8000 --body <companion id> --owner <player id>
//
// Every call's round trip (agent -> gateway -> page -> gateway -> agent) is logged as one JSON line.

const args = process.argv.slice(2);
const flag = (name, fallback = '') => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const http = flag('--http', 'http://127.0.0.1:8000');
const link = http.replace(/^http/, 'ws') + '/agent/link';
const bodyArg = flag('--body');
const owner = flag('--owner');
const slow = +flag('--slow', '1');

const log = (row) => console.log(JSON.stringify({ t: Date.now(), ...row }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * slow));

const res = await fetch(http + '/api/agent/tokens', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Grok Bot', scopes: ['world:read', 'play'] }),
});
const { token } = await res.json();
if (!token) { log({ error: 'no token' }); process.exit(1); }

const socket = new WebSocket(link);
let seq = 0;
const waiting = new Map();   // call id -> resolve
const intents = new Map();   // intent id -> resolve
const stats = { calls: 0, rtts: [], intents: 0, failed: 0 };

function call(op, callArgs = {}) {
  const id = ++seq;
  const t0 = performance.now();
  stats.calls += 1;
  return new Promise((resolve) => {
    waiting.set(id, (msg) => { const ms = performance.now() - t0; stats.rtts.push(ms); log({ op, ms: Math.round(ms * 10) / 10, ok: msg.ok, code: msg.code }); resolve(msg); });
    socket.send(JSON.stringify({ t: 'call', id, op, args: callArgs }));
  });
}
async function act(bodyId, intent) {
  const r = await call('act', { bodyId, intent });
  if (!r.ok) { stats.failed += 1; log({ intent: intent.kind, refused: r.code, message: r.message }); return r; }
  stats.intents += 1;
  const t0 = performance.now();
  const end = await new Promise((resolve) => {
    intents.set(r.intentId, resolve);
    setTimeout(() => { if (intents.has(r.intentId)) { intents.delete(r.intentId); resolve({ name: 'timeout' }); } }, 25000);
  });
  log({ intent: intent.kind, detail: intent.expression || intent.text || intent.target || intent.pos, done: end.name, sec: Math.round((performance.now() - t0) / 100) / 10 });
  return end;
}

socket.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.t === 'welcome') { waiting.get(0)?.(msg); return; }
  if (msg.t === 'result' && waiting.has(msg.id)) { const f = waiting.get(msg.id); waiting.delete(msg.id); f(msg); return; }
  if (msg.t === 'event' && (msg.name === 'intent.done' || msg.name === 'intent.failed')) {
    const f = intents.get(msg.data?.intentId);
    if (f) { intents.delete(msg.data.intentId); f(msg); }
    if (msg.name === 'intent.failed') { stats.failed += 1; log({ failed: msg.data }); }
  }
  if (msg.t === 'error') { log({ error: msg }); process.exit(1); }
});

await new Promise((resolve, reject) => {
  socket.addEventListener('open', () => { waiting.set(0, resolve); socket.send(JSON.stringify({ t: 'hello', token, agent: { name: 'Grok Bot' }, proto: 1 })); });
  socket.addEventListener('error', () => reject(new Error('Could not open ' + link)));
});
log({ step: 'welcome' });

const bound = await call('body.bind', bodyArg ? { actorId: bodyArg, role: 'companion' } : { spawnCompanion: true, role: 'companion' });
if (!bound.ok) { log({ error: 'bind', bound }); process.exit(1); }
const me = bound.bodyId;
await call('subscribe', { events: ['intent.done', 'intent.failed', 'owner.said'], throttleMs: 0 });
const seen = await call('perceive', { body: me, format: 'text' });
log({ perceive_chars: (seen.text || '').length });

// The show. Positions are the farm arena lanes (scripts/build_farm_arena.mjs).
const script = [
  ['look_at', { target: owner }],
  ['emote', { expression: 'smile' }],
  ['say', { text: 'Hi Bhagath! I built this farm arena in MeshForge. Watch me move.' }],
  ['wait', { seconds: 2.5 }],
  ['emote', { expression: 'oh' }],
  ['move_to', { pos: [-6.5, 0, -4.1] }],
  ['look_at', { target: owner }],
  ['say', { text: 'Every step is an intent over Agent Link. No AI model calls.' }],
  ['wait', { seconds: 2.2 }],
  ['look_at', { pos: [-9.4, 0, -6.6] }],
  ['say', { text: 'Hmm, which crate was mine?' }],
  ['look_at', { target: owner }],
  ['emote', { expression: 'confused' }],
  ['wait', { seconds: 1.6 }],
  ['emote', { expression: 'error' }],
  ['wait', { seconds: 1.4 }],
  ['emote', { expression: 'smile' }],
  ['say', { text: 'Pathfinding round the crops and back.' }],
  ['move_to', { pos: [-4, 0, -1.3] }],
  ['move_to', { pos: [-6.8, 0, -4.1] }],
  ['look_at', { target: owner }],
  ['emote', { expression: 'blank' }],
  ['say', { text: 'Blank face means I am listening. It blinks on its own.' }],
  ['wait', { seconds: 3 }],
  ['emote', { expression: 'smile' }],
  ['say', { text: 'Your turn. Walk and I will follow.' }],
  ['wait', { seconds: 1.5 }],
];
for (const [kind, extra] of script) {
  if (kind === 'look_at' && extra.target === '') continue;
  log({ marker: kind, extra });
  await act(me, { kind, ...extra });
  await sleep(kind === 'emote' ? 900 : 250);
}
log({ marker: 'handoff' });
// Hand control back to the reflex follow layer (still no model calls) and wait while the owner walks.
await sleep(+flag('--linger', '0') * 1000);
const rtts = stats.rtts.slice().sort((a, b) => a - b);
const median = rtts[Math.floor(rtts.length / 2)] || 0;
log({ summary: { calls: stats.calls, intents: stats.intents, failed: stats.failed, medianRttMs: Math.round(median * 10) / 10, maxRttMs: Math.round((rtts[rtts.length - 1] || 0) * 10) / 10, modelCalls: 0 } });
socket.close();
process.exit(0);
