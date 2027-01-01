// Default physical body for the AI Agent Actor (the companion). Original MIT code.
//
// The body is the owner's rigged bot GLB. Its face material, `Bot-face_Dynamic_Mat`, is claimed by the
// existing Dynamic Material system on import, so expressions (blank, smile, confused, error, oh) and the
// talking mouth work through setExpression / setDynamicMaterial. The idle clip in the GLB loops on its own
// mixer, and plays faster while the body moves. No new renderer: these are ordinary three.js meshes in the
// editor scene, shaded by the same material system as everything else.

export const BODY_LIBRARY = {
  'grok-companion': {
    id: 'grok-companion',
    name: 'Grok companion bot',
    url: '/assets/companion/grok_companion.glb',     // carries the animation clip
    restUrl: '/assets/companion/grok_companion_rest.glb', // same mesh and rig, no clip
    height: 1.0,                                        // metres: the bot is a floating head
    hover: 0.3,                                         // gap under it, so it reads as hovering
  },
};
export const DEFAULT_BODY = 'grok-companion';

/**
 * @param {{ THREE: any, GLTFLoader: any, mats?: any, applyShading?: Function, status?: Function }} ctx
 */
export function createCompanionBodies(ctx) {
  const THREE = ctx.THREE;
  const buffers = new Map();   // url -> Promise<ArrayBuffer>, fetched once
  const live = new Set();      // { node, body, mixer, action, last, speed }
  const stats = { loads: 0, lastLoadMs: 0, triangles: 0, clips: [] };

  function fetchOnce(url) {
    if (!buffers.has(url)) buffers.set(url, fetch(url).then((r) => {
      if (!r.ok) throw new Error('Body file missing: ' + url);
      return r.arrayBuffer();
    }));
    return buffers.get(url);
  }

  async function parse(url) {
    const buf = await fetchOnce(url);
    return new Promise((resolve, reject) => new ctx.GLTFLoader().parse(buf.slice(0), '', resolve, reject));
  }

  // The capsule stays the actor's mesh (collision, export, selection outline), but the camera stops drawing it:
  // layer 31 is never enabled on the editor camera. Children (the body) stay on layer 0.
  function hideProxy(node) {
    if (!node.isMesh) return;
    node.userData.proxyHidden = true;
    node.layers.set(31);
  }

  function showProxy(node) {
    if (!node.userData.proxyHidden) return;
    delete node.userData.proxyHidden;
    node.layers.set(0);
  }

  function existing(node) {
    return node?.children?.find((c) => c.userData?.companionBody) || null;
  }

  /** Attach the body to an AI Agent Actor node. Returns { ok, id, ms, triangles, clips }. */
  async function attach(node, bodyId = DEFAULT_BODY) {
    if (!node) return { ok: false, error: 'No actor node' };
    const spec = BODY_LIBRARY[bodyId];
    if (!spec) { detach(node); return { ok: true, id: 'capsule', note: 'Plain capsule proxy' }; }
    const old = existing(node);
    if (old?.userData.companionBody === bodyId) return { ok: true, id: bodyId, reused: true };
    if (old) detach(node);
    const t0 = performance.now();
    const gltf = await parse(spec.url);
    const body = gltf.scene;
    body.name = spec.name;
    body.userData.companionBody = bodyId;
    body.userData.hideInOutliner = true;
    // Fit to the capsule: feet on y = 0, height = spec.height.
    const box = new THREE.Box3().setFromObject(body);
    const size = box.getSize(new THREE.Vector3());
    const k = size.y > 1e-4 ? spec.height / size.y : 1;
    body.scale.setScalar(k);
    body.position.y = -box.min.y * k + (spec.hover || 0);
    body.userData.baseY = body.position.y;
    let tris = 0;
    body.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false; // skinned bounds do not follow the clip
      o.castShadow = true;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
      o.userData.companionPart = true;
    });
    // Keep the editor selection on the actor: clicking the body selects its parent.
    node.add(body);
    hideProxy(node);
    // Dynamic Material: same import path as a dropped rigged GLB.
    const claimed = ctx.mats?.claimImported?.(body) || 0;
    const mixer = new THREE.AnimationMixer(body);
    const clip = gltf.animations?.[0] || null;
    const action = clip ? mixer.clipAction(clip) : null;
    action?.setLoop(THREE.LoopRepeat, Infinity).play();
    const row = { node, body, mixer, action, last: node.getWorldPosition(new THREE.Vector3()), speed: 0 };
    live.add(row);
    ctx.applyShading?.();
    const ms = performance.now() - t0;
    stats.loads += 1; stats.lastLoadMs = ms; stats.triangles = tris; stats.clips = (gltf.animations || []).map((a) => ({ name: a.name, duration: a.duration }));
    return { ok: true, id: bodyId, ms: Math.round(ms * 10) / 10, triangles: tris, clips: stats.clips, dynamicSlots: claimed };
  }

  function detach(node) {
    const body = existing(node);
    for (const row of [...live]) if (row.node === node) { row.mixer.stopAllAction(); live.delete(row); }
    if (body) node.remove(body);
    showProxy(node);
    return { ok: true };
  }

  const tmp = new THREE.Vector3();
  /** Advance every body clip. Moving bodies play the clip faster and lean into the move. */
  function tick(dt) {
    if (!(dt > 0)) return;
    for (const row of live) {
      if (!row.node.parent) { live.delete(row); continue; }
      row.node.getWorldPosition(tmp);
      const v = tmp.distanceTo(row.last) / dt;
      row.last.copy(tmp);
      row.speed += (Math.min(v, 8) - row.speed) * Math.min(1, dt * 8);
      if (row.action) row.action.timeScale = 1 + Math.min(1.5, row.speed * 0.35);
      row.body.rotation.x = Math.min(0.18, row.speed * 0.04);
      row.t = (row.t || 0) + dt;
      row.body.position.y = (row.body.userData.baseY || 0) + Math.sin(row.t * 2.2) * 0.04; // idle hover bob
      row.mixer.update(dt);
    }
  }

  function bodyOf(node) { return existing(node)?.userData.companionBody || null; }

  return { attach, detach, tick, bodyOf, stats, get count() { return live.size; }, library: BODY_LIBRARY };
}
