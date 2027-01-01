// Procedural Crowd Generator (v26) — thin Three.js InstancedMesh frontend over Rust+Python /api/crowd/*.
// Original MIT code. Renders hundreds to thousands of crowd agents in 1 InstancedMesh draw call per pawn variant.

function makeHumanoidGeometry(THREE) {
  // Stylized low-poly humanoid (feet at y=0, height ~1.72m) built with pure Three.js primitives merged into one BufferGeometry.
  const parts = [
    { g: new THREE.BoxGeometry(0.16, 0.72, 0.18), y: 0.36, x: -0.11 }, // left leg
    { g: new THREE.BoxGeometry(0.16, 0.72, 0.18), y: 0.36, x: 0.11 },  // right leg
    { g: new THREE.BoxGeometry(0.42, 0.62, 0.24), y: 1.03, x: 0 },     // torso
    { g: new THREE.BoxGeometry(0.13, 0.56, 0.14), y: 1.0, x: -0.30 },  // left arm
    { g: new THREE.BoxGeometry(0.13, 0.56, 0.14), y: 1.0, x: 0.30 },   // right arm
    { g: new THREE.SphereGeometry(0.16, 10, 8), y: 1.52, x: 0 },       // head
  ];
  const positions = [];
  const normals = [];
  for (const p of parts) {
    const nonIdx = p.g.index ? p.g.toNonIndexed() : p.g;
    const pos = nonIdx.attributes.position;
    const nrm = nonIdx.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i) + (p.x || 0), pos.getY(i) + (p.y || 0), pos.getZ(i));
      normals.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
    p.g.dispose();
    if (nonIdx !== p.g) nonIdx.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

function extractPawnGeometry(THREE, pawnId, scene) {
  // Try to extract a static LOD geometry from a matching scene actor (including GNM characters) if present.
  if (scene && pawnId && !pawnId.startsWith('builtin:')) {
    let found = null;
    scene.traverse((o) => {
      if (found) return;
      if (o.name === pawnId || o.userData?.id === pawnId || o.userData?.actor?.blueprintId === pawnId) {
        o.traverse((ch) => {
          if (!found && ch.isMesh && ch.geometry && ch.geometry.attributes?.position) found = ch;
        });
      }
    });
    if (found) {
      const g = found.geometry.clone();
      g.computeBoundingBox();
      if (g.boundingBox) {
        const h = Math.max(0.1, g.boundingBox.max.y - g.boundingBox.min.y);
        const s = 1.7 / h;
        g.translate(0, -g.boundingBox.min.y, 0);
        g.scale(s, s, s);
      }
      if (!g.attributes.normal) g.computeVertexNormals();
      return g;
    }
  }
  return makeHumanoidGeometry(THREE);
}

const PALETTE = [0x60a5fa, 0x34d399, 0xfbbf24, 0xf87171, 0xa78bfa, 0x38bdf8, 0xfb923c, 0x94a3b8];

async function apiPost(path, body) {
  const res = await fetch('/api/crowd' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) throw new Error('Crowd API error ' + res.status);
  return res.json();
}

export function installCrowd(ctx) {
  const { THREE, scene, getTerrainHeight, status } = ctx;
  const rootGroup = new THREE.Group();
  rootGroup.name = '__ethri_crowds__';
  rootGroup.userData.isCrowdRoot = true;
  scene.add(rootGroup);

  /** @type {Map<string, { spec: any, agents: Float32Array, meshes: any[], group: any }>} */
  const crowds = new Map();
  let nativeRust = true;
  let previewWander = false;
  let stepInFlight = false;
  let lastStepMs = 0;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  function groundY(x, z) {
    try {
      if (typeof getTerrainHeight === 'function') {
        const h = getTerrainHeight(x, z);
        if (Number.isFinite(h)) return h;
      }
    } catch { /* fallback */ }
    return 0;
  }

  function listAvailablePawns() {
    const out = [
      { id: 'builtin:humanoid', label: 'Built-in Humanoid Pawn' },
      { id: 'builtin:gnm_proxy', label: 'GNM Crowd Proxy (Stylized)' },
    ];
    const seen = new Set(out.map((p) => p.id));
    // Add Character / NPC / AI Agent blueprints from Content Browser
    const cb = window.MeshForge?.contentBrowser;
    const actors = window.MeshForge?.gameplay?.listActors?.() || [];
    for (const a of actors) {
      if (['character', 'npc', 'ai_agent'].includes(a.type) || /gnm/i.test(a.name || '')) {
        const id = a.name || a.id;
        if (id && !seen.has(id)) {
          seen.add(id);
          out.push({ id, label: `${a.name || a.id} (${a.type || 'actor'})` });
        }
      }
    }
    if (cb && typeof cb.listBlueprints === 'function') {
      for (const bp of cb.listBlueprints()) {
        if (!seen.has(bp.id)) { seen.add(bp.id); out.push({ id: bp.id, label: bp.name }); }
      }
    }
    return out;
  }

  function disposeCrowdVisuals(rec) {
    if (!rec) return;
    if (rec.group && rec.group.parent) rec.group.parent.remove(rec.group);
    for (const m of rec.meshes || []) {
      m.geometry?.dispose?.();
      m.material?.dispose?.();
    }
  }

  function rebuildVisuals(spec, flatAgents) {
    const prev = crowds.get(spec.id);
    if (prev) disposeCrowdVisuals(prev);

    const n = Math.floor((flatAgents?.length || 0) / 7);
    const arr = new Float32Array(flatAgents || []);
    const pawns = (spec.pawns && spec.pawns.length) ? spec.pawns : ['builtin:humanoid'];
    const buckets = pawns.map(() => []);
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(pawns.length - 1, Math.round(arr[i * 7 + 4])));
      buckets[v].push(i);
    }

    const group = new THREE.Group();
    group.name = 'Crowd_' + spec.name;
    const meshes = [];

    for (let v = 0; v < pawns.length; v++) {
      const indices = buckets[v];
      if (!indices.length) continue;
      const geo = extractPawnGeometry(THREE, pawns[v], scene);
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.08 });
      const im = new THREE.InstancedMesh(geo, mat, indices.length);
      im.castShadow = false;
      im.receiveShadow = true;
      im.userData.crowdId = spec.id;
      im.userData.agentIndices = indices;

      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const b = idx * 7;
        const x = arr[b], z = arr[b + 1], yaw = arr[b + 2], sc = arr[b + 3];
        dummy.position.set(x, groundY(x, z), z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        im.setMatrixAt(k, dummy.matrix);
        color.setHex(PALETTE[(idx + v * 3) % PALETTE.length]);
        im.setColorAt(k, color);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      group.add(im);
      meshes.push(im);
    }

    rootGroup.add(group);
    crowds.set(spec.id, { spec, agents: arr, meshes, group });
  }

  function updateMatricesFromFlat(cid, flatAgents) {
    const rec = crowds.get(cid);
    if (!rec || !flatAgents) return;
    rec.agents = new Float32Array(flatAgents);
    const arr = rec.agents;
    for (const im of rec.meshes) {
      const indices = im.userData.agentIndices || [];
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const b = idx * 7;
        const x = arr[b], z = arr[b + 1], yaw = arr[b + 2], sc = arr[b + 3], phase = arr[b + 6];
        const bob = rec.spec.behavior === 'wander' ? Math.abs(Math.sin(phase * 3.0)) * 0.06 : 0;
        dummy.position.set(x, groundY(x, z) + bob, z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        im.setMatrixAt(k, dummy.matrix);
      }
      im.instanceMatrix.needsUpdate = true;
    }
  }

  async function generate(spec) {
    const res = await apiPost('/generate', spec || {});
    nativeRust = !!res.nativeRust;
    const c = res.crowd;
    rebuildVisuals(c, c.agents);
    drawPanel();
    status?.(`Crowd "${c.name}": ${c.placed} agents (${c.engine}, ${c.genMs}ms)`);
    return { ok: true, crowd: { ...c, agents: undefined }, placed: c.placed, engine: c.engine, genMs: c.genMs };
  }

  async function step(dt = 0.05, crowdId = null) {
    if (!crowds.size) return { ok: true, stepped: 0 };
    const res = await apiPost('/step', { id: crowdId, dt });
    for (const [cid, flat] of Object.entries(res.crowds || {})) {
      updateMatricesFromFlat(cid, flat);
    }
    return { ok: true, engine: res.engine, stepMs: res.stepMs, count: Object.keys(res.crowds || {}).length };
  }

  async function remove(crowdId) {
    const rec = crowds.get(crowdId);
    if (rec) { disposeCrowdVisuals(rec); crowds.delete(crowdId); }
    try { await apiPost('/delete', { id: crowdId }); } catch { /* ignore */ }
    drawPanel();
    return state();
  }

  async function clear() {
    for (const rec of crowds.values()) disposeCrowdVisuals(rec);
    crowds.clear();
    try { await apiPost('/clear', {}); } catch { /* ignore */ }
    drawPanel();
    return state();
  }

  function state() {
    const list = [];
    let totalAgents = 0;
    for (const rec of crowds.values()) {
      totalAgents += rec.spec.placed || 0;
      list.push({ ...rec.spec, agents: undefined });
    }
    return { ok: true, version: 1, nativeRust, totalAgents, previewWander, crowds: list, availablePawns: listAvailablePawns() };
  }

  // Play Mode / Preview Wander loop (throttled to ~20Hz backend Rust step)
  function isPlaying() {
    return document.body?.dataset?.meshforgePlaying === '1' || !!document.getElementById('playBtn')?.classList.contains('on');
  }
  function tickLoop(now) {
    requestAnimationFrame(tickLoop);
    if (!crowds.size || stepInFlight) return;
    if (!isPlaying() && !previewWander) return;
    if (now - lastStepMs < 50) return;
    const dt = Math.min(0.1, (now - (lastStepMs || now)) / 1000 || 0.05);
    lastStepMs = now;
    stepInFlight = true;
    step(dt).catch(() => {}).finally(() => { stepInFlight = false; });
  }
  requestAnimationFrame(tickLoop);

  // ---- Crowd Panel UI ----
  const panel = document.createElement('aside');
  panel.id = 'crowdPanel';
  panel.className = 'controls-panel';
  panel.hidden = true;
  document.body.appendChild(panel);

  let form = {
    name: 'Town Crowd',
    count: 250,
    shape: 'rect',
    halfX: 20,
    halfZ: 20,
    spacing: 1.4,
    scaleMin: 0.88,
    scaleMax: 1.14,
    seed: 42,
    behavior: 'wander',
    selectedPawns: new Set(['builtin:humanoid']),
  };

  function drawPanel() {
    if (panel.hidden) return;
    const pawns = listAvailablePawns();
    const pawnChecks = pawns.map((p) =>
      `<label class="ctrl-chk"><input type="checkbox" class="crowd-pawn-chk" value="${p.id}"${form.selectedPawns.has(p.id) ? ' checked' : ''}> ${p.label}</label>`
    ).join('');
    const crowdRows = [...crowds.values()].map((rec) => `
      <div class="ctrl-inline" style="justify-content:space-between;border-bottom:1px solid #2b2f38;padding:4px 0;">
        <span><strong>${rec.spec.name}</strong> · ${rec.spec.placed} agents (${rec.spec.engine}, seed ${rec.spec.seed})</span>
        <button type="button" class="crowd-del-btn" data-id="${rec.spec.id}">Delete</button>
      </div>
    `).join('') || '<div style="color:#9ca3af;">No crowds generated yet.</div>';

    panel.innerHTML = `
      <div class="ctrl-head">
        <img class="ethri-logo ethri-logo-btn" data-ethri-logo="crowd" src="assets/ethri-logos/ui/crowd-systems-or-crowd-ai-logo.png" alt="" aria-hidden="true">
        <strong>Crowd Generator</strong>
        <span class="ctrl-badge">${nativeRust ? 'Rust Native' : 'Python'} · ${state().totalAgents} agents</span>
        <button type="button" class="ctrl-close" id="crowdCloseBtn" aria-label="Close">×</button>
      </div>
      <div class="ctrl-body">
        <div class="ctrl-sec">
          <div class="ctrl-sub">Pawn Actors / Collection</div>
          ${pawnChecks}
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Region &amp; Density</div>
          <label class="ctrl-row"><span>Name</span><input type="text" id="crName" value="${form.name}"></label>
          <label class="ctrl-row"><span>Count (up to 5000)</span><input type="number" id="crCount" min="1" max="5000" value="${form.count}"></label>
          <label class="ctrl-row"><span>Shape</span>
            <select id="crShape">
              <option value="rect"${form.shape === 'rect' ? ' selected' : ''}>Rectangle Area</option>
              <option value="circle"${form.shape === 'circle' ? ' selected' : ''}>Circle Radius</option>
              <option value="spline"${form.shape === 'spline' ? ' selected' : ''}>Path / Spline Corridor</option>
            </select>
          </label>
          <div class="ctrl-inline">
            <label>Half X</label><input type="number" id="crHx" value="${form.halfX}" min="2" max="200">
            <label>Half Z</label><input type="number" id="crHz" value="${form.halfZ}" min="2" max="200">
          </div>
          <div class="ctrl-inline">
            <label>Spacing</label><input type="number" id="crSpacing" value="${form.spacing}" step="0.1" min="0.3" max="10">
            <label>Seed</label><input type="number" id="crSeed" value="${form.seed}">
          </div>
          <label class="ctrl-row"><span>Play Mode Behavior</span>
            <select id="crBehavior">
              <option value="wander"${form.behavior === 'wander' ? ' selected' : ''}>Wander + Avoidance</option>
              <option value="idle"${form.behavior === 'idle' ? ' selected' : ''}>Idle</option>
            </select>
          </label>
          <div class="ctrl-actions-row">
            <button type="button" id="crGenBtn" style="background:#2563eb;border-color:#60a5fa;color:#fff;">Generate Crowd</button>
            <button type="button" id="crWanderBtn">${previewWander ? 'Stop Wander Preview' : 'Preview Wander'}</button>
            <button type="button" id="crClearBtn">Clear All</button>
          </div>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Active Crowds</div>
          ${crowdRows}
        </div>
      </div>
    `;

    panel.querySelector('#crowdCloseBtn').onclick = () => togglePanel(false);
    panel.querySelectorAll('.crowd-pawn-chk').forEach((chk) => {
      chk.onchange = () => {
        if (chk.checked) form.selectedPawns.add(chk.value);
        else form.selectedPawns.delete(chk.value);
      };
    });
    panel.querySelector('#crGenBtn').onclick = async () => {
      form.name = panel.querySelector('#crName').value.trim() || 'Crowd';
      form.count = parseInt(panel.querySelector('#crCount').value, 10) || 150;
      form.shape = panel.querySelector('#crShape').value;
      form.halfX = parseFloat(panel.querySelector('#crHx').value) || 20;
      form.halfZ = parseFloat(panel.querySelector('#crHz').value) || 20;
      form.spacing = parseFloat(panel.querySelector('#crSpacing').value) || 1.4;
      form.seed = parseInt(panel.querySelector('#crSeed').value, 10) || 42;
      form.behavior = panel.querySelector('#crBehavior').value;
      const pawnsSel = [...form.selectedPawns];
      await generate({
        name: form.name,
        pawns: pawnsSel.length ? pawnsSel : ['builtin:humanoid'],
        count: form.count,
        shape: form.shape,
        center: [0, 0],
        halfExtents: [form.halfX, form.halfZ],
        splinePoints: form.shape === 'spline' ? [[-form.halfX, 0], [0, form.halfZ * 0.4], [form.halfX, 0]] : [],
        spacing: form.spacing,
        scaleMin: form.scaleMin,
        scaleMax: form.scaleMax,
        seed: form.seed,
        behavior: form.behavior,
      });
    };
    panel.querySelector('#crWanderBtn').onclick = () => { previewWander = !previewWander; drawPanel(); };
    panel.querySelector('#crClearBtn').onclick = () => void clear();
    panel.querySelectorAll('.crowd-del-btn').forEach((b) => {
      b.onclick = () => void remove(b.dataset.id);
    });
  }

  function togglePanel(on) {
    panel.hidden = on == null ? !panel.hidden : !on;
    document.getElementById('crowdBtn')?.classList.toggle('on', !panel.hidden);
    drawPanel();
    return { ok: true, open: !panel.hidden };
  }

  function mountButton() {
    const head = document.querySelector('#contentDock .cb-head');
    if (!head || document.getElementById('crowdBtn')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'crowdBtn'; b.className = 'cb-ctrlbtn';
    b.title = 'Procedural Crowd Generator (Rust + GPU Instancing)';
    b.innerHTML = '<img class="ethri-logo ethri-logo-btn" data-ethri-logo="crowd" src="assets/ethri-logos/ui/crowd-systems-or-crowd-ai-logo.png" alt="" aria-hidden="true"><span>Crowd</span>';
    b.onclick = () => togglePanel();
    const save = head.querySelector('.cb-savelevel');
    if (save) head.insertBefore(b, save);
    else head.appendChild(b);
  }
  mountButton();
  setTimeout(mountButton, 300);

  // ---- Project Save / Load (.mfproj) ----
  function projectFiles() {
    const list = [...crowds.values()].map((r) => ({ ...r.spec, agents: undefined }));
    if (!list.length) return [];
    return [{ name: 'crowd.json', data: new TextEncoder().encode(JSON.stringify({ version: 1, crowds: list }, null, 2)) }];
  }

  async function loadProjectFiles(files) {
    for (const rec of crowds.values()) disposeCrowdVisuals(rec);
    crowds.clear();
    if (!files || !files['crowd.json']) {
      try { await apiPost('/clear', {}); } catch { /* ignore */ }
      drawPanel();
      return;
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(files['crowd.json']));
      const res = await apiPost('/load', parsed);
      for (const c of (res.crowds || [])) {
        rebuildVisuals(c, c.agents);
      }
      drawPanel();
    } catch (err) {
      console.warn('Could not load crowd.json:', err);
    }
  }

  const api = {
    state,
    generate,
    step,
    delete: remove,
    clear,
    togglePanel,
    setPreviewWander(on) { previewWander = !!on; drawPanel(); return state(); },
    projectFiles,
    loadProjectFiles,
  };
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.crowd = api;
  return api;
}
