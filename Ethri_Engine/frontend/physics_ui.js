// @ts-check
// Ethri Jolt Physics Editor UI, Debug Draw, Editor Simulate, Landscape Heightfield & .mfproj I/O (v32).
// Original MIT code.

import { initPhysics } from './runtime/physics.js';

const BODY_TYPES = ['static', 'dynamic', 'kinematic'];
const SHAPE_TYPES = ['box', 'sphere', 'capsule', 'cylinder', 'convex_hull', 'trimesh', 'heightfield'];
const CONSTRAINT_TYPES = ['fixed', 'hinge', 'slider', 'point', 'distance', 'cone'];
const LAYERS = ['static', 'dynamic', 'kinematic', 'character', 'sensor', 'debris'];

const DEFAULT_WORLD = {
  engine: 'jolt',
  joltVersion: '1.1.2',
  gravity: [0, -9.81, 0],
  fixedTimestep: 1 / 60,
  substeps: 1,
  maxBodies: 2048,
  debugDraw: false,
  allowSleeping: true,
  collisionMatrix: {
    static: ['dynamic', 'kinematic', 'character', 'sensor', 'debris'],
    dynamic: ['static', 'dynamic', 'kinematic', 'character', 'sensor', 'debris'],
    kinematic: ['static', 'dynamic', 'character', 'sensor'],
    character: ['static', 'dynamic', 'kinematic', 'character', 'sensor'],
    sensor: ['static', 'dynamic', 'kinematic', 'character'],
    debris: ['static', 'dynamic', 'debris'],
  },
};

export function installPhysics(ctx) {
  const { THREE, scene, editor, getModel, getLandscape, playRuntime, status = () => {} } = ctx;
  const propsAside = document.querySelector('aside.props');
  const workspace = document.querySelector('.workspace');
  if (!propsAside || !workspace) return null;

  const state = {
    panelOpen: false,
    world: JSON.parse(JSON.stringify(DEFAULT_WORLD)),
    /** @type {Map<string, any>} */
    bodies: new Map(),
    /** @type {Map<string, any>} */
    constraints: new Map(),
    /** @type {Map<string, any>} */
    ragdolls: new Map(),
    selectedBodyId: null,
    simulating: false,
    triggerLog: [],
  };

  /** @type {any} */
  let livePhys = null;
  /** @type {Array<{ obj: any, p: any, q: any, s: any }>} */
  let simSnap = [];
  /** @type {Array<any>} */
  let simTempMeshes = [];
  let lastTickMs = 0;

  // Debug wireframe root (non-selectable)
  const debugGroup = new THREE.Group();
  debugGroup.name = '__ethri_physics_debug';
  debugGroup.userData.nonSelectable = true;
  debugGroup.userData.isCollisionDebug = true;
  debugGroup.visible = false;
  scene.add(debugGroup);

  async function api(path, opts = {}) {
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const r = await fetch('api/physics' + path, init);
    const j = await r.json().catch(() => ({ ok: false, error: 'Invalid JSON' }));
    if (!r.ok || j.ok === false) throw new Error(j.detail || j.error || ('HTTP ' + r.status));
    return j;
  }

  function idOfNode(obj) {
    if (!obj) return '';
    return obj.userData?.sceneId || obj.name || obj.uuid;
  }

  function listSceneNodes() {
    const out = [];
    const seen = new Set();
    const root = getModel?.() || scene;
    const walk = (o) => {
      if (!o || o.userData?.nonSelectable || o.userData?.isOverlay || o.userData?.isCollisionDebug || o.name?.startsWith('__ethri_')) return;
      if (o !== root && o !== scene && (o.isMesh || o.userData?.sceneId || o.userData?.actor)) {
        const id = idOfNode(o);
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({ id, name: o.name || id, obj: o });
        }
        // If it's a named actor group, don't duplicate every child mesh
        if (o.userData?.sceneId && !o.isMesh) return;
      }
      for (const ch of o.children || []) walk(ch);
    };
    walk(root);
    return out;
  }

  function findNode(idOrName) {
    if (!idOrName) return null;
    for (const row of listSceneNodes()) {
      if (row.id === idOrName || row.name === idOrName) return row.obj;
    }
    return null;
  }

  function selectedNode() {
    const s = editor?.selected;
    if (s && !s.userData?.nonSelectable && !s.name?.startsWith('__ethri_')) return s;
    if (state.selectedBodyId) return findNode(state.selectedBodyId);
    return null;
  }

  function computeHalfExtents(obj) {
    if (!obj) return [0.5, 0.5, 0.5];
    try {
      const box = new THREE.Box3().setFromObject(obj);
      if (!box.isEmpty()) {
        const sz = box.getSize(new THREE.Vector3());
        return [
          Math.max(0.05, +(sz.x * 0.5).toFixed(3)),
          Math.max(0.05, +(sz.y * 0.5).toFixed(3)),
          Math.max(0.05, +(sz.z * 0.5).toFixed(3)),
        ];
      }
    } catch {}
    return [0.5, 0.5, 0.5];
  }

  function extractWorldGeometry(obj) {
    if (!obj) return null;
    let mesh = obj.isMesh ? obj : null;
    if (!mesh) obj.traverse?.((ch) => { if (!mesh && ch.isMesh) mesh = ch; });
    const attr = mesh?.geometry?.attributes?.position;
    if (!attr) return null;
    mesh.updateWorldMatrix(true, false);
    const m = mesh.matrixWorld;
    const v = new THREE.Vector3();
    const verts = new Float32Array(attr.count * 3);
    for (let i = 0; i < attr.count; i++) {
      v.fromBufferAttribute(attr, i).applyMatrix4(m);
      verts[i * 3] = v.x;
      verts[i * 3 + 1] = v.y;
      verts[i * 3 + 2] = v.z;
    }
    let indices;
    if (mesh.geometry.index) {
      indices = Uint32Array.from(mesh.geometry.index.array);
    } else {
      indices = new Uint32Array(attr.count);
      for (let i = 0; i < attr.count; i++) indices[i] = i;
    }
    return { vertices: verts, indices };
  }

  // ---- Debug Wireframe Drawing ----
  function clearDebug() {
    while (debugGroup.children.length) {
      const ch = debugGroup.children.pop();
      ch.geometry?.dispose?.();
      ch.material?.dispose?.();
    }
  }

  function rebuildDebugDraw() {
    clearDebug();
    debugGroup.visible = !!state.world.debugDraw;
    if (!state.world.debugDraw) return;

    const colorFor = (b) => {
      if (b.isSensor) return 0xff44ee;
      if (b.bodyType === 'static') return 0x33ee77;
      if (b.bodyType === 'kinematic') return 0xffdd33;
      return 0x33ccff;
    };

    for (const b of state.bodies.values()) {
      if (b.enabled === false) continue;
      const node = findNode(b.id);
      const sz = b.size || [0.5, 0.5, 0.5];
      let geo;
      if (b.shape === 'sphere') {
        geo = new THREE.SphereGeometry(Math.max(0.05, sz[0]), 12, 8);
      } else if (b.shape === 'capsule') {
        geo = new THREE.CapsuleGeometry(Math.max(0.05, sz[0]), Math.max(0.1, sz[1] * 2), 4, 10);
      } else if (b.shape === 'cylinder') {
        geo = new THREE.CylinderGeometry(Math.max(0.05, sz[0]), Math.max(0.05, sz[0]), Math.max(0.1, sz[1] * 2), 12);
      } else {
        geo = new THREE.BoxGeometry(Math.max(0.02, sz[0] * 2), Math.max(0.02, sz[1] * 2), Math.max(0.02, sz[2] * 2));
      }
      const edges = new THREE.EdgesGeometry(geo);
      geo.dispose();
      const mat = new THREE.LineBasicMaterial({ color: colorFor(b), depthTest: true, transparent: true, opacity: 0.9 });
      const line = new THREE.LineSegments(edges, mat);
      line.userData.nonSelectable = true;
      line.userData.physDebugId = b.id;
      const off = b.offset || [0, 0, 0];
      if (node) {
        line.position.set(node.position.x + off[0], node.position.y + off[1], node.position.z + off[2]);
        line.quaternion.copy(node.quaternion);
      } else {
        const p = b.position || [0, 0, 0];
        line.position.set(p[0] + off[0], p[1] + off[1], p[2] + off[2]);
      }
      debugGroup.add(line);
    }

    // Constraints anchors & axes in orange
    for (const c of state.constraints.values()) {
      if (c.enabled === false) continue;
      const a = c.anchor || [0, 0, 0];
      const ax = c.axis || [0, 1, 0];
      const pts = [
        new THREE.Vector3(a[0] - ax[0] * 0.4, a[1] - ax[1] * 0.4, a[2] - ax[2] * 0.4),
        new THREE.Vector3(a[0] + ax[0] * 0.4, a[1] + ax[1] * 0.4, a[2] + ax[2] * 0.4),
      ];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({ color: 0xff8822 });
      const line = new THREE.Line(geo, mat);
      line.userData.nonSelectable = true;
      debugGroup.add(line);
    }
  }

  function syncDebugDrawTransforms() {
    if (!state.world.debugDraw || !debugGroup.visible) return;
    for (const ch of debugGroup.children) {
      const id = ch.userData?.physDebugId;
      if (!id) continue;
      const b = state.bodies.get(id);
      const node = findNode(id);
      if (b && node) {
        const off = b.offset || [0, 0, 0];
        ch.position.set(node.position.x + off[0], node.position.y + off[1], node.position.z + off[2]);
        ch.quaternion.copy(node.quaternion);
      }
    }
  }

  // ---- Landscape Heightfield Bridge ----
  function attachLandscapeHeightfield(phys) {
    const land = getLandscape?.();
    const hmap = land?.state?.hmap;
    if (!hmap || !hmap.length) return false;
    const rawN = Math.round(Math.sqrt(hmap.length));
    if (rawN < 2) return false;
    // Jolt HeightFieldShape prefers power-of-2 sample count; downsample cleanly to 64 or 32
    const targetN = rawN >= 64 ? 64 : (rawN >= 32 ? 32 : 16);
    const heights = new Float32Array(targetN * targetN);
    const params = land.state?.params || {};
    const span = +(params.size || 20);
    const heightScale = +(params.height || 4);
    for (let z = 0; z < targetN; z++) {
      const sz = Math.min(rawN - 1, Math.floor(z * (rawN - 1) / (targetN - 1)));
      for (let x = 0; x < targetN; x++) {
        const sx = Math.min(rawN - 1, Math.floor(x * (rawN - 1) / (targetN - 1)));
        heights[z * targetN + x] = (hmap[sz * rawN + sx] || 0) * heightScale;
      }
    }
    const step = span / (targetN - 1);
    phys.addBody({
      id: '__landscape_heightfield',
      bodyType: 'static',
      shape: 'heightfield',
      position: [0, 0, 0],
      sampleCount: targetN,
      heights,
      scale: [step, 1, step],
      offset: [-span * 0.5, 0, -span * 0.5],
      friction: 0.8,
      restitution: 0.05,
    });
    return true;
  }

  /**
   * Called by runtime.js right after entity bodies are added during Play Mode.
   * Adds any configured bodies not already in the runtime, plus constraints, ragdolls, and Landscape heightfield.
   */
  function attachExtrasToRuntime(phys, world) {
    if (!phys) return;
    attachLandscapeHeightfield(phys);
    for (const b of state.bodies.values()) {
      if (b.enabled === false) continue;
      if (!phys.bodies.has(b.id)) {
        const node = findNode(b.id);
        const pos = node ? [node.position.x, node.position.y, node.position.z] : (b.position || [0, 0, 0]);
        const rot = node ? [node.rotation.x, node.rotation.y, node.rotation.z] : (b.rotation || [0, 0, 0]);
        const geo = (b.shape === 'trimesh' || b.shape === 'convex_hull') ? extractWorldGeometry(node) : null;
        phys.addBody({
          ...b,
          position: b.shape === 'trimesh' && geo ? [0, 0, 0] : [pos[0] + (b.offset?.[0] || 0), pos[1] + (b.offset?.[1] || 0), pos[2] + (b.offset?.[2] || 0)],
          rotation: rot,
          vertices: geo?.vertices,
          indices: geo?.indices,
        });
      }
    }
    for (const c of state.constraints.values()) {
      if (c.enabled === false) continue;
      phys.addConstraint(c);
    }
  }

  // ---- Build a standalone Jolt world from current scene + physics specs ----
  async function buildSceneJoltWorld(opts = {}) {
    const phys = await initPhysics({
      gravity: state.world.gravity,
      fixedTimestep: state.world.fixedTimestep,
      substeps: state.world.substeps,
      maxBodies: state.world.maxBodies,
      collisionMatrix: state.world.collisionMatrix,
      onTrigger: (ev) => {
        state.triggerLog.push({ ...ev, at: Date.now() });
        if (state.triggerLog.length > 200) state.triggerLog.shift();
        window.MeshForge?.bus?.emit?.('physics:trigger', ev);
        opts.onTrigger?.(ev);
      },
    });
    attachLandscapeHeightfield(phys);

    const addedIds = new Set();
    for (const b of state.bodies.values()) {
      if (b.enabled === false) continue;
      const node = findNode(b.id);
      const pos = node ? [node.position.x, node.position.y, node.position.z] : (b.position || [0, 0, 0]);
      const rot = node ? [node.rotation.x, node.rotation.y, node.rotation.z] : (b.rotation || [0, 0, 0]);
      const geo = (b.shape === 'trimesh' || b.shape === 'convex_hull') ? extractWorldGeometry(node) : null;
      phys.addBody({
        ...b,
        position: b.shape === 'trimesh' && geo ? [0, 0, 0] : [pos[0] + (b.offset?.[0] || 0), pos[1] + (b.offset?.[1] || 0), pos[2] + (b.offset?.[2] || 0)],
        rotation: rot,
        vertices: geo?.vertices,
        indices: geo?.indices,
      });
      addedIds.add(b.id);
    }

    // Also include scene nodes with collision enabled that don't have an explicit physics component yet
    for (const row of listSceneNodes()) {
      if (addedIds.has(row.id)) continue;
      const col = row.obj.userData?.collision;
      if (!col || col.enabled === false || col.preset === 'NoCollision' || col.type === 'none') continue;
      const shape = col.type || col.shape || 'box';
      const sc = [row.obj.scale.x || 1, row.obj.scale.y || 1, row.obj.scale.z || 1];
      const sz = (col.size || [0.5, 0.5, 0.5]).map((v, i) => Math.max(0.02, Math.abs(v) * Math.abs(sc[i])));
      const geo = (shape === 'complex' || shape === 'trimesh') ? extractWorldGeometry(row.obj) : null;
      phys.addBody({
        id: row.id,
        bodyType: 'static',
        shape,
        position: geo ? [0, 0, 0] : [row.obj.position.x, row.obj.position.y, row.obj.position.z],
        rotation: [row.obj.rotation.x, row.obj.rotation.y, row.obj.rotation.z],
        size: sz,
        isSensor: col.preset === 'OverlapAll' || col.preset === 'Water',
        vertices: geo?.vertices,
        indices: geo?.indices,
      });
    }

    for (const c of state.constraints.values()) {
      if (c.enabled === false) continue;
      phys.addConstraint(c);
    }
    return phys;
  }

  // ---- Editor Simulate (and Legacy Play Mode) ----
  function snapshotScene() {
    simSnap = [];
    const root = getModel?.() || scene;
    root.traverse?.((obj) => {
      if (!obj.position || obj.userData?.nonSelectable) return;
      simSnap.push({
        obj,
        p: obj.position.clone(),
        q: obj.quaternion.clone(),
        s: obj.scale.clone(),
      });
    });
  }

  function restoreScene() {
    for (const row of simSnap) {
      if (!row.obj.parent && row.obj !== (getModel?.() || scene)) continue;
      row.obj.position.copy(row.p);
      row.obj.quaternion.copy(row.q);
      row.obj.scale.copy(row.s);
    }
    simSnap = [];
    for (const m of simTempMeshes) {
      m.parent?.remove(m);
      m.geometry?.dispose?.();
      m.material?.dispose?.();
    }
    simTempMeshes = [];
  }

  async function startLiveSim(opts = {}) {
    if (state.simulating && livePhys) return { ok: true, simulating: true };
    state.triggerLog = [];
    if (!opts.skipSnapshot) snapshotScene();
    livePhys = await buildSceneJoltWorld({
      onTrigger: (ev) => {
        const callHook = window.MeshForge?.callActorHook;
        if (callHook) {
          const hook = ev.type === 'enter' ? 'onTriggerEnter' : ev.type === 'exit' ? 'onTriggerExit' : null;
          if (hook) {
            callHook(ev.sensorId, hook, [ev.otherId, ev]);
            callHook(ev.otherId, hook, [ev.sensorId, ev]);
          }
        }
      },
    });
    state.simulating = true;
    lastTickMs = performance.now();
    if (state.panelOpen) renderPanel();
    status('Jolt Physics simulation running.');
    return { ok: true, simulating: true, bodies: livePhys.bodies.size, constraints: livePhys.constraints.size };
  }

  function stepLiveSim(dt) {
    if (!state.simulating || !livePhys) return;
    const stepDt = dt > 0 ? Math.min(dt, 0.05) : state.world.fixedTimestep;
    livePhys.step(stepDt, state.world.substeps);
    for (const id of livePhys.listDynamicIds()) {
      const node = findNode(id);
      const tr = livePhys.bodyTransform(id);
      if (node && tr) {
        node.position.set(tr.position[0], tr.position[1], tr.position[2]);
        node.quaternion.set(tr.quaternion[0], tr.quaternion[1], tr.quaternion[2], tr.quaternion[3]);
      }
    }
    syncDebugDrawTransforms();
  }

  function stopLiveSim(opts = {}) {
    if (!state.simulating && !livePhys) return { ok: true, simulating: false };
    state.simulating = false;
    try { livePhys?.destroy?.(); } catch {}
    livePhys = null;
    if (!opts.skipRestore) restoreScene();
    syncDebugDrawTransforms();
    if (state.panelOpen) renderPanel();
    status('Jolt Physics simulation stopped. Transforms restored.');
    return { ok: true, simulating: false };
  }

  function tick() {
    if (state.simulating && livePhys) {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTickMs) / 1000));
      lastTickMs = now;
      stepLiveSim(dt);
    } else if (state.world.debugDraw) {
      syncDebugDrawTransforms();
    }
  }

  // ---- CRUD helpers (synced with Python backend) ----
  async function setWorldSettings(patch) {
    const res = await api('/world', { method: 'POST', body: patch || {} });
    state.world = res.world;
    if (livePhys && patch?.gravity) livePhys.setGravity(state.world.gravity);
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return res;
  }

  async function addOrUpdateBody(spec) {
    const node = findNode(spec.id);
    const enriched = { ...spec };
    if (node) {
      if (!enriched.name) enriched.name = node.name || enriched.id;
      if (!enriched.position) enriched.position = [node.position.x, node.position.y, node.position.z];
      if (!enriched.rotation) enriched.rotation = [node.rotation.x, node.rotation.y, node.rotation.z];
      if (!enriched.size && !state.bodies.has(spec.id)) enriched.size = computeHalfExtents(node);
    }
    const res = await api('/bodies', { method: 'POST', body: enriched });
    state.bodies.set(res.body.id, res.body);
    state.selectedBodyId = res.body.id;
    if (node) node.userData.physics = { ...res.body };
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return res;
  }

  async function removeBodySpec(id) {
    const res = await api('/bodies/' + encodeURIComponent(id), { method: 'DELETE' });
    state.bodies.delete(id);
    const node = findNode(id);
    if (node) delete node.userData.physics;
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return res;
  }

  async function addOrUpdateConstraint(spec) {
    const res = await api('/constraints', { method: 'POST', body: spec || {} });
    state.constraints.set(res.constraint.id, res.constraint);
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return res;
  }

  async function removeConstraintSpec(id) {
    const res = await api('/constraints/' + encodeURIComponent(id), { method: 'DELETE' });
    state.constraints.delete(id);
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return res;
  }

  async function createRagdoll(spec = {}) {
    const node = spec.characterId ? findNode(spec.characterId) : selectedNode();
    const pos = spec.position || (node ? [node.position.x, node.position.y + 1.0, node.position.z] : [0, 1.5, 0]);
    const res = await api('/ragdoll', {
      method: 'POST',
      body: { id: spec.id, characterId: spec.characterId || (node ? idOfNode(node) : ''), position: pos, scale: spec.scale || 1.0 },
    });
    state.ragdolls.set(res.ragdoll.id, res.ragdoll);
    const root = getModel?.() || scene;
    for (const b of res.bodies || []) {
      state.bodies.set(b.id, b);
      if (spec.spawnMeshes !== false && !findNode(b.id)) {
        const sz = b.size || [0.1, 0.2, 0.1];
        const geo = b.shape === 'sphere'
          ? new THREE.SphereGeometry(sz[0], 12, 8)
          : new THREE.CapsuleGeometry(sz[0], Math.max(0.05, sz[1] * 2), 4, 8);
        const mat = new THREE.MeshStandardMaterial({ color: 0xe0a46e, roughness: 0.6 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = b.name;
        mesh.userData.sceneId = b.id;
        mesh.userData.physics = { ...b };
        mesh.position.set(b.position[0], b.position[1], b.position[2]);
        root.add(mesh);
      }
    }
    for (const c of res.constraints || []) {
      state.constraints.set(c.id, c);
    }
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    status('Created ragdoll ' + res.ragdoll.id + ' (' + (res.bodies?.length || 0) + ' bodies, ' + (res.constraints?.length || 0) + ' joints)');
    return res;
  }

  async function raycast(origin, dir, maxDist = 100, ignoreIds = null) {
    const active = playRuntime?.physics || livePhys;
    if (active) {
      const hit = active.castRay(origin, dir, maxDist, ignoreIds);
      return { ok: true, hit };
    }
    const temp = await buildSceneJoltWorld();
    const hit = temp.castRay(origin, dir, maxDist, ignoreIds);
    temp.destroy();
    return { ok: true, hit };
  }

  async function shapecast(shapeSpec, origin, dir, maxDist = 50, ignoreIds = null) {
    const active = playRuntime?.physics || livePhys;
    if (active) {
      const hit = active.castShape(shapeSpec, origin, dir, maxDist, ignoreIds);
      return { ok: true, hit };
    }
    const temp = await buildSceneJoltWorld();
    const hit = temp.castShape(shapeSpec, origin, dir, maxDist, ignoreIds);
    temp.destroy();
    return { ok: true, hit };
  }

  async function simulatePreview(opts = {}) {
    return api('/simulate_preview', { method: 'POST', body: opts || {} });
  }

  // ---- .mfproj Serialization ----
  function exportJSON() {
    return JSON.stringify({
      version: 1,
      world: state.world,
      bodies: [...state.bodies.values()],
      constraints: [...state.constraints.values()],
      ragdolls: [...state.ragdolls.values()],
    }, null, 2);
  }

  function projectFiles() {
    return [{ name: 'physics.json', data: new TextEncoder().encode(exportJSON()) }];
  }

  async function loadProjectFiles(files) {
    if (!files || !files['physics.json']) return { ok: true, loaded: false };
    const raw = JSON.parse(new TextDecoder().decode(files['physics.json']));
    const res = await api('/import', { method: 'POST', body: raw });
    state.world = res.world || JSON.parse(JSON.stringify(DEFAULT_WORLD));
    state.bodies.clear();
    for (const b of res.bodies || []) {
      state.bodies.set(b.id, b);
      const node = findNode(b.id);
      if (node) node.userData.physics = { ...b };
    }
    state.constraints.clear();
    for (const c of res.constraints || []) state.constraints.set(c.id, c);
    state.ragdolls.clear();
    for (const r of res.ragdolls || []) state.ragdolls.set(r.id, r);
    rebuildDebugDraw();
    if (state.panelOpen) renderPanel();
    return { ok: true, loaded: true, bodies: state.bodies.size, constraints: state.constraints.size };
  }

  // ---- Right-side Toolbar Rail & Panel ----
  let rail = document.getElementById('psysRightRail');
  if (!rail) {
    rail = document.createElement('aside');
    rail.id = 'psysRightRail';
    rail.className = 'psys-rail';
    workspace.insertBefore(rail, propsAside);
  }

  const railBtn = document.createElement('button');
  railBtn.type = 'button';
  railBtn.id = 'physRailBtn';
  railBtn.className = 'psys-rail-btn';
  railBtn.title = 'Physics Properties (Jolt)';
  railBtn.textContent = '⚛';
  rail.appendChild(railBtn);

  const panel = document.createElement('div');
  panel.id = 'physicsSettingsPanel';
  panel.className = 'psys-panel';
  panel.hidden = true;
  propsAside.appendChild(panel);

  function setPanelOpen(open) {
    const next = !!open;
    if (next) {
      // Close particle panel if open
      const pPanel = document.getElementById('particleSettingsPanel');
      if (pPanel && !pPanel.hidden) {
        document.getElementById('psysRailPropsBtn')?.click();
      }
    }
    state.panelOpen = next;
    for (const child of [...propsAside.children]) {
      if (child === panel || child.id === 'particleSettingsPanel') continue;
      if (state.panelOpen) {
        if (child.dataset.physPrevHidden === undefined) child.dataset.physPrevHidden = child.hidden ? '1' : '0';
        child.hidden = true;
      } else if (child.dataset.physPrevHidden !== undefined) {
        child.hidden = child.dataset.physPrevHidden === '1';
        delete child.dataset.physPrevHidden;
      }
    }
    panel.hidden = !state.panelOpen;
    railBtn.classList.toggle('on', state.panelOpen);
    if (state.panelOpen) {
      document.getElementById('psysRailPropsBtn')?.classList.remove('on');
      document.getElementById('psysRailBtn')?.classList.remove('on');
      renderPanel();
    } else {
      const pOpen = !document.getElementById('particleSettingsPanel')?.hidden;
      if (!pOpen) document.getElementById('psysRailPropsBtn')?.classList.add('on');
    }
  }

  railBtn.onclick = () => setPanelOpen(!state.panelOpen);
  document.getElementById('psysRailPropsBtn')?.addEventListener('click', () => {
    if (state.panelOpen) setPanelOpen(false);
  });
  document.getElementById('psysRailBtn')?.addEventListener('click', () => {
    if (state.panelOpen) setPanelOpen(false);
  });

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function renderPanel() {
    const nodes = listSceneNodes();
    const sel = selectedNode();
    const activeId = sel ? idOfNode(sel) : (state.selectedBodyId || nodes[0]?.id || '');
    const body = activeId ? state.bodies.get(activeId) : null;
    const w = state.world;

    panel.innerHTML = `
      <div class="psys-head" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #2b303b;">
        <strong style="font-size:12px;">⚛ Physics (Jolt 1.1.2)</strong>
        <button type="button" id="physSimBtn" class="btn" style="padding:3px 8px;font-size:11px;${state.simulating ? 'background:#d94a4a;color:#fff;' : 'background:#2b7a4b;color:#fff;'}">${state.simulating ? '■ Stop' : '▶ Simulate'}</button>
      </div>

      <div style="padding:8px 10px;display:flex;flex-direction:column;gap:8px;font-size:11px;overflow-y:auto;max-height:calc(100vh - 140px);">
        <details open>
          <summary style="cursor:pointer;font-weight:600;margin-bottom:4px;">World Settings</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-bottom:4px;">
            <label>Grav X<input id="physGravX" type="number" step="0.1" value="${w.gravity[0]}" style="width:100%"></label>
            <label>Grav Y<input id="physGravY" type="number" step="0.1" value="${w.gravity[1]}" style="width:100%"></label>
            <label>Grav Z<input id="physGravZ" type="number" step="0.1" value="${w.gravity[2]}" style="width:100%"></label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px;">
            <label>Fixed dt
              <select id="physDt" style="width:100%">
                <option value="0.033333" ${Math.abs(w.fixedTimestep - 1/30) < 0.002 ? 'selected' : ''}>1/30 s</option>
                <option value="0.016667" ${Math.abs(w.fixedTimestep - 1/60) < 0.002 ? 'selected' : ''}>1/60 s</option>
                <option value="0.008333" ${Math.abs(w.fixedTimestep - 1/120) < 0.002 ? 'selected' : ''}>1/120 s</option>
              </select>
            </label>
            <label>Substeps<input id="physSubsteps" type="number" min="1" max="16" value="${w.substeps}" style="width:100%"></label>
          </div>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input id="physDebugDraw" type="checkbox" ${w.debugDraw ? 'checked' : ''}> Debug Draw Shapes
          </label>
        </details>

        <hr style="border:none;border-top:1px solid #2b303b;margin:2px 0;">

        <details open>
          <summary style="cursor:pointer;font-weight:600;margin-bottom:4px;">Object Physics Component</summary>
          <label style="display:block;margin-bottom:4px;">Target Object
            <select id="physTargetObj" style="width:100%;margin-top:2px;">
              ${nodes.map((n) => `<option value="${esc(n.id)}" ${n.id === activeId ? 'selected' : ''}>${esc(n.name)}${state.bodies.has(n.id) ? ' [⚛]' : ''}</option>`).join('')}
            </select>
          </label>
          ${body ? `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px;">
              <label>Body Type
                <select id="physBodyType" style="width:100%">
                  ${BODY_TYPES.map((t) => `<option value="${t}" ${body.bodyType === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
              <label>Shape
                <select id="physShape" style="width:100%">
                  ${SHAPE_TYPES.map((t) => `<option value="${t}" ${body.shape === t ? 'selected' : ''}>${t}</option>`).join('')}
                </select>
              </label>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-bottom:4px;">
              <label>Size X<input id="physSizeX" type="number" step="0.05" min="0.01" value="${body.size[0]}" style="width:100%"></label>
              <label>Size Y<input id="physSizeY" type="number" step="0.05" min="0.01" value="${body.size[1]}" style="width:100%"></label>
              <label>Size Z<input id="physSizeZ" type="number" step="0.05" min="0.01" value="${body.size[2]}" style="width:100%"></label>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;margin-bottom:4px;">
              <label>Mass<input id="physMass" type="number" step="0.1" min="0.01" value="${body.mass}" style="width:100%"></label>
              <label>Friction<input id="physFriction" type="number" step="0.05" min="0" max="2" value="${body.friction}" style="width:100%"></label>
              <label>Bounce<input id="physRestitution" type="number" step="0.05" min="0" max="1" value="${body.restitution}" style="width:100%"></label>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px;">
              <label>Lin Damp<input id="physLinDamp" type="number" step="0.01" min="0" max="10" value="${body.linearDamping}" style="width:100%"></label>
              <label>Ang Damp<input id="physAngDamp" type="number" step="0.01" min="0" max="10" value="${body.angularDamping}" style="width:100%"></label>
            </div>
            <div style="display:flex;gap:10px;margin-bottom:4px;">
              <label style="display:flex;align-items:center;gap:4px;"><input id="physCcd" type="checkbox" ${body.ccd ? 'checked' : ''}> CCD</label>
              <label style="display:flex;align-items:center;gap:4px;"><input id="physSensor" type="checkbox" ${body.isSensor ? 'checked' : ''}> Sensor / Trigger</label>
            </div>
            <label style="display:block;margin-bottom:6px;">Collision Layer
              <select id="physLayer" style="width:100%">
                ${LAYERS.map((l) => `<option value="${l}" ${body.layer === l ? 'selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <div style="display:flex;gap:4px;">
              <button type="button" id="physFitBtn" class="btn" style="flex:1;font-size:11px;">Fit to Mesh</button>
              <button type="button" id="physRemoveBodyBtn" class="btn" style="flex:1;font-size:11px;">Remove</button>
            </div>
          ` : `
            <button type="button" id="physAddBodyBtn" class="btn" style="width:100%;font-size:11px;" ${!activeId ? 'disabled' : ''}>+ Add Physics Component</button>
          `}
        </details>

        <hr style="border:none;border-top:1px solid #2b303b;margin:2px 0;">

        <details open>
          <summary style="cursor:pointer;font-weight:600;margin-bottom:4px;">Constraints (${state.constraints.size})</summary>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:4px;">
            <select id="physCstType">
              ${CONSTRAINT_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('')}
            </select>
            <button type="button" id="physAddCstBtn" class="btn" style="font-size:11px;">+ Add Constraint</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px;">
            <select id="physCstA"><option value="">(World)</option>${[...state.bodies.values()].map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select>
            <select id="physCstB">${[...state.bodies.values()].map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select>
          </div>
          <div style="display:flex;flex-direction:column;gap:3px;">
            ${[...state.constraints.values()].map((c) => `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:3px 5px;background:#1c2028;border-radius:4px;">
                <span><b>${esc(c.type)}</b> ${esc(c.bodyA || 'World')} ↔ ${esc(c.bodyB)}</span>
                <button type="button" data-del-cst="${esc(c.id)}" style="background:none;border:none;color:#f66;cursor:pointer;">✕</button>
              </div>
            `).join('') || '<small style="opacity:0.6;">No constraints yet.</small>'}
          </div>
        </details>

        <hr style="border:none;border-top:1px solid #2b303b;margin:2px 0;">

        <div style="display:flex;gap:4px;">
          <button type="button" id="physRagdollBtn" class="btn" style="flex:1;font-size:11px;">+ Create Ragdoll</button>
        </div>
      </div>
    `;

    // Wire events
    panel.querySelector('#physSimBtn')?.addEventListener('click', () => {
      if (state.simulating) stopLiveSim();
      else void startLiveSim();
    });

    const saveWorld = () => {
      void setWorldSettings({
        gravity: [
          +panel.querySelector('#physGravX').value || 0,
          +panel.querySelector('#physGravY').value,
          +panel.querySelector('#physGravZ').value || 0,
        ],
        fixedTimestep: +panel.querySelector('#physDt').value || (1 / 60),
        substeps: +panel.querySelector('#physSubsteps').value || 1,
        debugDraw: !!panel.querySelector('#physDebugDraw').checked,
      });
    };
    for (const id of ['#physGravX', '#physGravY', '#physGravZ', '#physDt', '#physSubsteps', '#physDebugDraw']) {
      panel.querySelector(id)?.addEventListener('change', saveWorld);
    }

    panel.querySelector('#physTargetObj')?.addEventListener('change', (e) => {
      state.selectedBodyId = e.target.value;
      renderPanel();
    });

    panel.querySelector('#physAddBodyBtn')?.addEventListener('click', () => {
      if (activeId) void addOrUpdateBody({ id: activeId, bodyType: 'dynamic', shape: 'box' });
    });

    if (body) {
      const saveBody = () => {
        void addOrUpdateBody({
          id: body.id,
          bodyType: panel.querySelector('#physBodyType').value,
          shape: panel.querySelector('#physShape').value,
          size: [
            +panel.querySelector('#physSizeX').value || 0.5,
            +panel.querySelector('#physSizeY').value || 0.5,
            +panel.querySelector('#physSizeZ').value || 0.5,
          ],
          mass: +panel.querySelector('#physMass').value || 1,
          friction: +panel.querySelector('#physFriction').value || 0,
          restitution: +panel.querySelector('#physRestitution').value || 0,
          linearDamping: +panel.querySelector('#physLinDamp').value || 0,
          angularDamping: +panel.querySelector('#physAngDamp').value || 0,
          ccd: !!panel.querySelector('#physCcd').checked,
          isSensor: !!panel.querySelector('#physSensor').checked,
          layer: panel.querySelector('#physLayer').value,
        });
      };
      for (const id of ['#physBodyType', '#physShape', '#physSizeX', '#physSizeY', '#physSizeZ', '#physMass', '#physFriction', '#physRestitution', '#physLinDamp', '#physAngDamp', '#physCcd', '#physSensor', '#physLayer']) {
        panel.querySelector(id)?.addEventListener('change', saveBody);
      }
      panel.querySelector('#physFitBtn')?.addEventListener('click', () => {
        const node = findNode(body.id);
        if (node) void addOrUpdateBody({ id: body.id, size: computeHalfExtents(node) });
      });
      panel.querySelector('#physRemoveBodyBtn')?.addEventListener('click', () => {
        void removeBodySpec(body.id);
      });
    }

    panel.querySelector('#physAddCstBtn')?.addEventListener('click', () => {
      const type = panel.querySelector('#physCstType').value;
      const bodyA = panel.querySelector('#physCstA').value;
      const bodyB = panel.querySelector('#physCstB').value;
      if (!bodyB) { status('Select Body B for the constraint'); return; }
      const nB = findNode(bodyB);
      const anchor = nB ? [nB.position.x, nB.position.y, nB.position.z] : [0, 0, 0];
      void addOrUpdateConstraint({ type, bodyA, bodyB, anchor, axis: [0, 1, 0] });
    });

    panel.querySelectorAll('[data-del-cst]').forEach((btn) => {
      btn.addEventListener('click', () => void removeConstraintSpec(btn.dataset.delCst));
    });

    panel.querySelector('#physRagdollBtn')?.addEventListener('click', () => {
      void createRagdoll({});
    });
  }

  // Initial sync from backend
  api('/state').then((res) => {
    if (res?.world) state.world = res.world;
    for (const b of res?.bodies || []) state.bodies.set(b.id, b);
    for (const c of res?.constraints || []) state.constraints.set(c.id, c);
    for (const r of res?.ragdolls || []) state.ragdolls.set(r.id, r);
    rebuildDebugDraw();
  }).catch(() => {});

  const apiObj = {
    engine: 'jolt',
    version: '1.1.2',
    togglePanel: (on) => setPanelOpen(on === undefined ? !state.panelOpen : !!on),
    state: () => ({
      ok: true,
      engine: 'jolt',
      version: '1.1.2',
      simulating: state.simulating,
      world: state.world,
      bodies: [...state.bodies.values()],
      constraints: [...state.constraints.values()],
      ragdolls: [...state.ragdolls.values()],
      triggerLog: state.triggerLog.slice(-50),
    }),
    getWorldSettings: () => ({ ...state.world }),
    getBodySpec: (id) => state.bodies.get(id) || null,
    setWorld: setWorldSettings,
    addBody: addOrUpdateBody,
    setBody: addOrUpdateBody,
    removeBody: removeBodySpec,
    addConstraint: addOrUpdateConstraint,
    removeConstraint: removeConstraintSpec,
    createRagdoll,
    raycast,
    shapecast,
    simulatePreview,
    startSimulate: startLiveSim,
    stopSimulate: stopLiveSim,
    setDebugDraw: (on) => setWorldSettings({ debugDraw: !!on }),
    attachExtrasToRuntime,
    onLegacyPlayStart: () => startLiveSim({ skipSnapshot: true }),
    onLegacyPlayStep: (dt) => stepLiveSim(dt),
    onLegacyPlayStop: () => stopLiveSim({ skipRestore: true }),
    projectFiles,
    loadProjectFiles,
    tick,
    get livePhysics() { return playRuntime?.physics || livePhys; },
    async reset() {
      stopLiveSim();
      await api('/reset', { method: 'POST' });
      state.world = JSON.parse(JSON.stringify(DEFAULT_WORLD));
      state.bodies.clear();
      state.constraints.clear();
      state.ragdolls.clear();
      state.triggerLog = [];
      rebuildDebugDraw();
      if (state.panelOpen) renderPanel();
      return { ok: true };
    },
  };

  window.MeshForge = window.MeshForge || {};
  window.MeshForge.physics = apiObj;
  return apiObj;
}
