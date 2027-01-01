// Rigged body and animation state machine for the Character actor. Original MIT code.
//
// The body is a skinned GLB built from FBX by the engine's FBX importer (see fbx_import.js and
// scripts/character_asset/). The capsule stays the actor's collision / selection proxy, hidden from the
// camera, exactly like the AI Agent Actor's companion body.
//
// States:  idle  -- moving -->  walk  -- still --> idle
//          any   -- pickup(hand) --> pickup_right / pickup_left (one shot) --> idle or walk
// Idle: the files have no idle clip, so idle holds the first frame of the pickup clip (a relaxed stand).

export const CHARACTER_BODIES = {
  'ethri-ch46': {
    id: 'ethri-ch46',
    name: 'Ch46 (Mixamo rig)',
    url: '/assets/character/ethri_ch46.glb',
    clips: { idle: 'idle', walk: 'walk', pickupRight: 'pickup_right', pickupLeft: 'pickup_left' },
    walkClipSpeed: 1.45,  // m/s the walk cycle was authored at (in-place clip, estimated from stride)
    fade: 0.2,
  },
};
export const DEFAULT_CHARACTER_BODY = 'ethri-ch46';

/** Pure transition function, exported for headless tests. */
export function nextState(cur, { speed = 0, pickup = null, pickupDone = false } = {}) {
  if (pickup) return pickup === 'left' ? 'pickup_left' : 'pickup_right';
  if (cur.startsWith('pickup') && !pickupDone) return cur;
  if (speed > 0.25) return 'walk';
  if (speed < 0.12 && (cur === 'walk' || cur.startsWith('pickup'))) return 'idle';
  return cur.startsWith('pickup') ? 'idle' : cur;
}

export function createCharacterBodies(ctx) {
  const THREE = ctx.THREE;
  const cache = new Map();
  const live = new Set();
  const stats = { loads: 0, lastLoadMs: 0, triangles: 0, clips: [], transitions: [] };

  function load(url) {
    if (!cache.has(url)) cache.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error('Character body missing: ' + url); return r.arrayBuffer(); }));
    return cache.get(url).then((buf) => new Promise((res, rej) => new ctx.GLTFLoader().parse(buf.slice(0), '', res, rej)));
  }
  const existing = (node) => node?.children?.find((c) => c.userData?.characterBody) || null;
  function hideProxy(node) {
    node.traverse((o) => { if (o.isMesh && !o.userData.characterPart) { o.userData.proxyHidden = true; o.layers.set(31); } });
  }
  function showProxy(node) {
    node.traverse((o) => { if (o.userData?.proxyHidden) { delete o.userData.proxyHidden; o.layers.set(0); } });
  }

  async function attach(node, bodyId = DEFAULT_CHARACTER_BODY) {
    if (!node) return { ok: false, error: 'No actor node' };
    const spec = CHARACTER_BODIES[bodyId];
    if (!spec) { detach(node); return { ok: true, id: 'capsule', note: 'Plain capsule proxy' }; }
    const old = existing(node);
    if (old?.userData.characterBody === bodyId) return { ok: true, id: bodyId, reused: true };
    if (old) detach(node);
    const t0 = performance.now();
    const gltf = await load(spec.url);
    const body = gltf.scene;
    body.name = spec.name;
    body.userData.characterBody = bodyId;
    body.userData.hideInOutliner = true;
    body.userData.hideInFirstPerson = true;
    let tris = 0;
    body.traverse((o) => {
      o.userData.characterPart = true;
      if (!o.isMesh) return;
      o.frustumCulled = false; o.castShadow = true;
      const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    // Undo the node's own scale so the body keeps its authored size (metres) on any capsule.
    const s = node.getWorldScale(new THREE.Vector3());
    body.scale.set(1 / (s.x || 1), 1 / (s.y || 1), 1 / (s.z || 1));
    node.add(body);
    hideProxy(node);
    const mixer = new THREE.AnimationMixer(body);
    const actions = {};
    for (const [key, name] of Object.entries(spec.clips)) {
      const clip = gltf.animations.find((c) => c.name === name);
      if (!clip) continue;
      const a = mixer.clipAction(clip);
      if (key.startsWith('pickup')) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      actions[name] = a;
    }
    const row = { node, body, spec, mixer, actions, clips: gltf.animations, state: 'idle', speed: 0, last: node.getWorldPosition(new THREE.Vector3()), pending: null, pickupEnds: 0, t: 0 };
    actions.idle?.play();
    mixer.addEventListener('finished', (e) => { if (e.action === actions[row.state]) row.pickupDone = true; });
    live.add(row);
    ctx.applyShading?.();
    const ms = performance.now() - t0;
    stats.loads++; stats.lastLoadMs = Math.round(ms); stats.triangles = tris;
    stats.clips = gltf.animations.map((c) => ({ name: c.name, duration: +c.duration.toFixed(3) }));
    return { ok: true, id: bodyId, ms: Math.round(ms), triangles: tris, clips: stats.clips };
  }

  function detach(node) {
    for (const row of [...live]) if (row.node === node) { row.mixer.stopAllAction(); live.delete(row); }
    const body = existing(node);
    if (body) node.remove(body);
    showProxy(node);
    return { ok: true };
  }

  function rowOf(node) { for (const row of live) if (row.node === node) return row; return null; }

  /** Ask for the pickup clip. hand: 'right' | 'left' | a world position to pick the nearer hand. */
  function pickup(node, hand = 'right') {
    const row = rowOf(node);
    if (!row) return { ok: false, error: 'No character body' };
    if (Array.isArray(hand)) {
      // Target left of the facing direction -> left hand.
      const p = node.getWorldPosition(new THREE.Vector3()), yaw = node.rotation.y;
      const fx = Math.sin(yaw), fz = Math.cos(yaw), dx = hand[0] - p.x, dz = hand[2] - p.z;
      hand = fz * dx - fx * dz > 0 ? 'left' : 'right';
    }
    row.pending = hand === 'left' ? 'left' : 'right';
    return { ok: true, hand: row.pending };
  }

  function go(row, next) {
    if (next === row.state) return;
    const from = row.actions[row.state], to = row.actions[next];
    if (!to) return;
    to.reset(); to.setEffectiveWeight(1); to.play();
    if (from) from.crossFadeTo(to, row.spec.fade, false);
    stats.transitions.push({ from: row.state, to: next, t: +row.t.toFixed(2) });
    if (stats.transitions.length > 50) stats.transitions.shift();
    row.state = next;
    row.pickupDone = false;
  }

  const tmp = new THREE.Vector3();
  function tick(dt) {
    if (!(dt > 0)) return;
    for (const row of live) {
      if (!row.node.parent) { live.delete(row); continue; }
      row.t += dt;
      row.node.getWorldPosition(tmp);
      const v = Math.hypot(tmp.x - row.last.x, tmp.z - row.last.z) / dt;
      row.last.copy(tmp);
      row.speed += (Math.min(v, 12) - row.speed) * Math.min(1, dt * 10);
      const pickupReq = row.pending; row.pending = null;
      const next = nextState(row.state, { speed: row.speed, pickup: pickupReq, pickupDone: !!row.pickupDone });
      if (pickupReq && row.state === next) { const a = row.actions[next]; a?.reset().play(); row.pickupDone = false; }
      go(row, next);
      const walk = row.actions.walk;
      if (walk && row.state === 'walk') walk.timeScale = Math.min(2.4, Math.max(0.6, row.speed / row.spec.walkClipSpeed));
      row.mixer.update(dt);
    }
  }

  const info = () => [...live].map((r) => ({ id: r.node.userData.sceneId, state: r.state, speed: +r.speed.toFixed(2), body: r.body.userData.characterBody }));
  const positions = () => [...live].map((r) => r.node.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)));
  const nodes = () => [...live].map((r) => r.node);
  const clipsOf = (node) => rowOf(node)?.clips || [];
  const bodyOf = (node) => existing(node)?.userData.characterBody || null;
  return { attach, detach, pickup, tick, info, positions, nodes, clipsOf, bodyOf, stats, library: CHARACTER_BODIES, get count() { return live.size; } };
}
