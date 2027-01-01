// Procedural Content Generation (v27) — thin Three.js InstancedMesh frontend over Rust+Python /api/pcg/*.
// Original MIT code. Supports Forest, City Blocks, Scatter presets, plain-English describe, Landscape Mode terrain sampling,
// live parameter regeneration, GPU instancing, and Bake to Actors.

function mergeParts(THREE, parts) {
  const pos = [];
  const nrm = [];
  for (const p of parts) {
    const g = p.g.index ? p.g.toNonIndexed() : p.g;
    const pa = g.attributes.position;
    const na = g.attributes.normal;
    for (let i = 0; i < pa.count; i++) {
      pos.push(pa.getX(i) + (p.x || 0), pa.getY(i) + (p.y || 0), pa.getZ(i) + (p.z || 0));
      nrm.push(na.getX(i), na.getY(i), na.getZ(i));
    }
    p.g.dispose();
    if (g !== p.g) g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.computeBoundingSphere();
  return out;
}

function makeAssetVisual(THREE, assetId) {
  switch (assetId) {
    case 'tree_pine':
      return {
        geo: mergeParts(THREE, [
          { g: new THREE.CylinderGeometry(0.18, 0.28, 1.8, 7), y: 0.9 },
          { g: new THREE.ConeGeometry(1.35, 2.6, 7), y: 2.6 },
          { g: new THREE.ConeGeometry(1.0, 2.1, 7), y: 3.9 },
        ]),
        color: 0x2d6a4f,
      };
    case 'tree_oak':
      return {
        geo: mergeParts(THREE, [
          { g: new THREE.CylinderGeometry(0.22, 0.34, 2.0, 7), y: 1.0 },
          { g: new THREE.DodecahedronGeometry(1.45, 0), y: 2.9 },
        ]),
        color: 0x40916c,
      };
    case 'bush':
      return {
        geo: mergeParts(THREE, [{ g: new THREE.DodecahedronGeometry(0.65, 0), y: 0.45 }]),
        color: 0x52b788,
      };
    case 'rock':
      return {
        geo: mergeParts(THREE, [{ g: new THREE.DodecahedronGeometry(0.75, 0), y: 0.45 }]),
        color: 0x7c8594,
      };
    case 'bldg_tower':
      return {
        geo: mergeParts(THREE, [
          { g: new THREE.BoxGeometry(4.2, 11.0, 4.2), y: 5.5 },
          { g: new THREE.BoxGeometry(3.0, 2.2, 3.0), y: 12.1 },
        ]),
        color: 0x64748b,
      };
    case 'bldg_mid':
      return {
        geo: mergeParts(THREE, [{ g: new THREE.BoxGeometry(4.8, 6.2, 4.4), y: 3.1 }]),
        color: 0x94a3b8,
      };
    case 'bldg_shop':
      return {
        geo: mergeParts(THREE, [
          { g: new THREE.BoxGeometry(4.2, 3.2, 3.8), y: 1.6 },
          { g: new THREE.BoxGeometry(4.5, 0.35, 4.1), y: 3.35 },
        ]),
        color: 0xb45309,
      };
    case 'prop_lamp':
      return {
        geo: mergeParts(THREE, [
          { g: new THREE.CylinderGeometry(0.1, 0.14, 3.6, 6), y: 1.8 },
          { g: new THREE.SphereGeometry(0.28, 8, 6), y: 3.7 },
        ]),
        color: 0xfbbf24,
      };
    case 'prop_crate':
      return {
        geo: mergeParts(THREE, [{ g: new THREE.BoxGeometry(1.1, 1.1, 1.1), y: 0.55 }]),
        color: 0xa16207,
      };
    case 'prop_pillar':
      return {
        geo: mergeParts(THREE, [{ g: new THREE.CylinderGeometry(0.45, 0.52, 3.2, 8), y: 1.6 }]),
        color: 0x9ca3af,
      };
    default:
      return {
        geo: mergeParts(THREE, [{ g: new THREE.BoxGeometry(1.2, 1.2, 1.2), y: 0.6 }]),
        color: 0x60a5fa,
      };
  }
}

async function apiJson(path, body = null) {
  const res = await fetch('/api/pcg' + path, body === null ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('PCG API error ' + res.status);
  return res.json();
}

export function installPCG(ctx) {
  const { THREE, scene, getTerrainHeight, addBakedNode, status } = ctx;
  const rootGroup = new THREE.Group();
  rootGroup.name = '__ethri_pcg__';
  rootGroup.userData.isPcgRoot = true;
  scene.add(rootGroup);

  /** @type {Map<string, { spec: any, points: Float32Array, meshes: any[], group: any }>} */
  const layers = new Map();
  let nativeRust = true;
  let activeLayerId = null;

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  function sampleTerrainGrid(center, halfExtents, gridN = 24) {
    if (typeof getTerrainHeight !== 'function') return null;
    const cx = center[0], cz = center[1], hx = halfExtents[0], hz = halfExtents[1];
    const minX = cx - hx, maxX = cx + hx, minZ = cz - hz, maxZ = cz + hz;
    const hm = new Array(gridN * gridN);
    let anyNonZero = false;
    for (let iz = 0; iz < gridN; iz++) {
      const wz = minZ + (iz / (gridN - 1)) * (maxZ - minZ);
      for (let ix = 0; ix < gridN; ix++) {
        const wx = minX + (ix / (gridN - 1)) * (maxX - minX);
        let h = 0;
        try { h = Number(getTerrainHeight(wx, wz)) || 0; } catch { h = 0; }
        if (Math.abs(h) > 1e-4) anyNonZero = true;
        hm[iz * gridN + ix] = h;
      }
    }
    return anyNonZero ? { heightmap: hm, gridN, hmBounds: [minX, maxX, minZ, maxZ] } : null;
  }

  function disposeLayer(rec) {
    if (!rec) return;
    if (rec.group && rec.group.parent) rec.group.parent.remove(rec.group);
    for (const m of rec.meshes || []) {
      m.geometry?.dispose?.();
      m.material?.dispose?.();
    }
  }

  function rebuildLayer(layer) {
    const prev = layers.get(layer.id);
    if (prev) disposeLayer(prev);
    const pts = new Float32Array(layer.points || []);
    const n = Math.floor(pts.length / 6);
    const assets = (layer.assets && layer.assets.length) ? layer.assets : [{ id: 'tree_pine', label: 'Pine Tree', weight: 1 }];
    const buckets = assets.map(() => []);
    for (let i = 0; i < n; i++) {
      const ai = Math.max(0, Math.min(assets.length - 1, Math.round(pts[i * 6 + 5])));
      buckets[ai].push(i);
    }
    const group = new THREE.Group();
    group.name = 'PCG_' + layer.name;
    const meshes = [];

    for (let ai = 0; ai < assets.length; ai++) {
      const idxs = buckets[ai];
      if (!idxs.length) continue;
      const vis = makeAssetVisual(THREE, assets[ai].id);
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.05 });
      const im = new THREE.InstancedMesh(vis.geo, mat, idxs.length);
      im.receiveShadow = true;
      im.userData.pcgLayerId = layer.id;
      im.userData.assetId = assets[ai].id;

      for (let k = 0; k < idxs.length; k++) {
        const i = idxs[k];
        const b = i * 6;
        const x = pts[b], y = pts[b + 1], z = pts[b + 2], yaw = pts[b + 3], sc = pts[b + 4];
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        im.setMatrixAt(k, dummy.matrix);
        col.setHex(vis.color);
        const shade = 0.88 + ((i * 2654435761 >>> 0) % 24) / 100;
        col.multiplyScalar(shade);
        im.setColorAt(k, col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      group.add(im);
      meshes.push(im);
    }
    rootGroup.add(group);
    layers.set(layer.id, { spec: { ...layer, points: undefined }, points: pts, meshes, group });
    activeLayerId = layer.id;
  }

  async function generate(spec = {}) {
    const center = spec.center || [0, 0];
    const halfExtents = spec.halfExtents || (spec.preset === 'city' ? [42, 42] : [36, 36]);
    const terrain = sampleTerrainGrid(center, halfExtents);
    const payload = terrain ? { ...spec, ...terrain } : spec;
    const res = await apiJson('/generate', payload);
    nativeRust = !!res.nativeRust;
    rebuildLayer(res.layer);
    drawPanel();
    status?.(`PCG "${res.layer.name}": ${res.layer.count} instances (${res.layer.engine}, ${res.layer.genMs}ms)`);
    return { ok: true, layer: { ...res.layer, points: undefined }, count: res.layer.count, engine: res.layer.engine, genMs: res.layer.genMs };
  }

  async function describe(prompt, opts = {}) {
    const center = opts.center || [0, 0];
    const halfExtents = opts.halfExtents || [38, 38];
    const terrain = sampleTerrainGrid(center, halfExtents);
    const payload = { prompt, ...opts, ...(terrain || {}) };
    const res = await apiJson('/describe', payload);
    nativeRust = !!res.nativeRust;
    rebuildLayer(res.layer);
    drawPanel();
    status?.(`PCG "${res.layer.name}": ${res.layer.count} instances (${res.layer.engine}, ${res.layer.genMs}ms)`);
    return { ok: true, layer: { ...res.layer, points: undefined }, count: res.layer.count, engine: res.layer.engine, genMs: res.layer.genMs };
  }

  function bakeToActors(layerId = activeLayerId, limit = 60) {
    const rec = layers.get(layerId || activeLayerId);
    if (!rec) return { ok: false, error: 'No PCG layer to bake' };
    const pts = rec.points;
    const total = Math.floor(pts.length / 6);
    const n = Math.min(total, Math.max(1, Number(limit) || 60));
    const assets = rec.spec.assets || [{ id: 'tree_pine', label: 'Pine' }];
    const bakedGroup = new THREE.Group();
    bakedGroup.name = 'Baked_' + rec.spec.name;
    let baked = 0;
    for (let i = 0; i < n; i++) {
      const b = i * 6;
      const ai = Math.max(0, Math.min(assets.length - 1, Math.round(pts[b + 5])));
      const vis = makeAssetVisual(THREE, assets[ai].id);
      const mesh = new THREE.Mesh(vis.geo, new THREE.MeshStandardMaterial({ color: vis.color, roughness: 0.78 }));
      mesh.name = `${assets[ai].id}_${i + 1}`;
      mesh.position.set(pts[b], pts[b + 1], pts[b + 2]);
      mesh.rotation.y = pts[b + 3];
      mesh.scale.setScalar(pts[b + 4]);
      bakedGroup.add(mesh);
      baked++;
    }
    if (typeof addBakedNode === 'function') addBakedNode(bakedGroup);
    else scene.add(bakedGroup);
    status?.(`Baked ${baked} PCG actors from "${rec.spec.name}"`);
    return { ok: true, baked, total, groupName: bakedGroup.name };
  }

  async function remove(layerId) {
    const rec = layers.get(layerId);
    if (rec) { disposeLayer(rec); layers.delete(layerId); }
    if (activeLayerId === layerId) activeLayerId = layers.keys().next().value || null;
    try { await apiJson('/delete', { id: layerId }); } catch { /* ignore */ }
    drawPanel();
    return state();
  }

  async function clear() {
    for (const rec of layers.values()) disposeLayer(rec);
    layers.clear();
    activeLayerId = null;
    try { await apiJson('/clear', {}); } catch { /* ignore */ }
    drawPanel();
    return state();
  }

  function state() {
    const list = [...layers.values()].map((r) => ({ ...r.spec }));
    return {
      ok: true,
      version: 1,
      nativeRust,
      totalInstances: list.reduce((s, l) => s + (l.count || 0), 0),
      layers: list,
    };
  }

  async function presets() {
    return apiJson('/presets', null);
  }

  // ---- PCG Panel UI ----
  const panel = document.createElement('aside');
  panel.id = 'pcgPanel';
  panel.className = 'controls-panel';
  panel.hidden = true;
  document.body.appendChild(panel);

  let form = {
    preset: 'forest',
    spacing: 3.4,
    jitter: 0.78,
    noiseThreshold: 0.28,
    maxSlopeDeg: 32,
    halfX: 36,
    halfZ: 36,
    seed: 101,
    clearingRadius: 4.5,
    prompt: '',
  };

  function drawPanel() {
    if (panel.hidden) return;
    const rows = [...layers.values()].map((r) => `
      <div class="ctrl-inline" style="justify-content:space-between;border-bottom:1px solid #2b2f38;padding:4px 0;">
        <span><strong>${r.spec.name}</strong> · ${r.spec.count} (${r.spec.engine}, seed ${r.spec.seed})</span>
        <span>
          <button type="button" class="pcg-bake-btn" data-id="${r.spec.id}">Bake</button>
          <button type="button" class="pcg-del-btn" data-id="${r.spec.id}">Delete</button>
        </span>
      </div>
    `).join('') || '<div style="color:#9ca3af;">No PCG layers generated yet.</div>';

    panel.innerHTML = `
      <div class="ctrl-head">
        <img class="ethri-logo ethri-logo-btn" data-ethri-logo="pcg" src="assets/ethri-logos/ui/systems-logo.png" alt="" aria-hidden="true">
        <strong>PCG Generator</strong>
        <span class="ctrl-badge">${nativeRust ? 'Rust Native' : 'Python'} · ${state().totalInstances} instances</span>
        <button type="button" class="ctrl-close" id="pcgCloseBtn" aria-label="Close">×</button>
      </div>
      <div class="ctrl-body">
        <div class="ctrl-sec">
          <div class="ctrl-sub">Describe to Generate (AI-Ready)</div>
          <div class="ctrl-inline">
            <input type="text" id="pcgPrompt" placeholder="e.g. dense pine forest with central clearing" value="${form.prompt.replace(/"/g, '&quot;')}">
            <button type="button" id="pcgDescBtn">Build</button>
          </div>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Preset &amp; Sampling Rules</div>
          <div class="ctrl-quick" style="grid-template-columns:repeat(3,1fr);">
            <button type="button" data-preset="forest" class="${form.preset === 'forest' ? 'on' : ''}">Forest</button>
            <button type="button" data-preset="city" class="${form.preset === 'city' ? 'on' : ''}">City Blocks</button>
            <button type="button" data-preset="scatter" class="${form.preset === 'scatter' ? 'on' : ''}">Rocks &amp; Props</button>
          </div>
          <div class="ctrl-inline">
            <label>Spacing</label><input type="number" id="pcgSpacing" value="${form.spacing}" step="0.2" min="0.8" max="20">
            <label>Seed</label><input type="number" id="pcgSeed" value="${form.seed}">
          </div>
          <div class="ctrl-inline">
            <label>Half X</label><input type="number" id="pcgHx" value="${form.halfX}" min="5" max="200">
            <label>Half Z</label><input type="number" id="pcgHz" value="${form.halfZ}" min="5" max="200">
          </div>
          <div class="ctrl-inline">
            <label>Max Slope°</label><input type="number" id="pcgSlope" value="${form.maxSlopeDeg}" min="1" max="85">
            <label>Clearing R</label><input type="number" id="pcgClearR" value="${form.clearingRadius}" step="0.5" min="0" max="40">
          </div>
          <div class="ctrl-actions-row">
            <button type="button" id="pcgGenBtn" style="background:#2563eb;border-color:#60a5fa;color:#fff;">Generate Layer</button>
            <button type="button" id="pcgClearBtn">Clear All</button>
          </div>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Active PCG Layers</div>
          ${rows}
        </div>
      </div>
    `;

    panel.querySelector('#pcgCloseBtn').onclick = () => togglePanel(false);
    panel.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = () => {
        form.preset = b.dataset.preset;
        if (form.preset === 'city') { form.spacing = 8.0; form.jitter = 0.08; form.maxSlopeDeg = 18; form.halfX = 42; form.halfZ = 42; form.clearingRadius = 7.0; }
        else if (form.preset === 'scatter') { form.spacing = 2.8; form.jitter = 0.88; form.maxSlopeDeg = 45; form.halfX = 32; form.halfZ = 32; form.clearingRadius = 0; }
        else { form.spacing = 3.4; form.jitter = 0.78; form.maxSlopeDeg = 32; form.halfX = 36; form.halfZ = 36; form.clearingRadius = 4.5; }
        drawPanel();
      };
    });
    panel.querySelector('#pcgDescBtn').onclick = async () => {
      form.prompt = panel.querySelector('#pcgPrompt').value.trim();
      if (form.prompt) await describe(form.prompt);
    };
    panel.querySelector('#pcgGenBtn').onclick = async () => {
      form.spacing = parseFloat(panel.querySelector('#pcgSpacing').value) || 3.4;
      form.seed = parseInt(panel.querySelector('#pcgSeed').value, 10) || 101;
      form.halfX = parseFloat(panel.querySelector('#pcgHx').value) || 36;
      form.halfZ = parseFloat(panel.querySelector('#pcgHz').value) || 36;
      form.maxSlopeDeg = parseFloat(panel.querySelector('#pcgSlope').value) || 32;
      form.clearingRadius = parseFloat(panel.querySelector('#pcgClearR').value) || 0;
      await generate({
        preset: form.preset,
        spacing: form.spacing,
        jitter: form.jitter,
        maxSlopeDeg: form.maxSlopeDeg,
        halfExtents: [form.halfX, form.halfZ],
        seed: form.seed,
        exclusions: form.clearingRadius > 0 ? [[0, 0, form.clearingRadius]] : [],
      });
    };
    panel.querySelector('#pcgClearBtn').onclick = () => void clear();
    panel.querySelectorAll('.pcg-bake-btn').forEach((b) => { b.onclick = () => bakeToActors(b.dataset.id, 40); });
    panel.querySelectorAll('.pcg-del-btn').forEach((b) => { b.onclick = () => void remove(b.dataset.id); });
  }

  function togglePanel(on) {
    panel.hidden = on == null ? !panel.hidden : !on;
    document.getElementById('pcgBtn')?.classList.toggle('on', !panel.hidden);
    drawPanel();
    return { ok: true, open: !panel.hidden };
  }

  function mountButton() {
    const head = document.querySelector('#contentDock .cb-head');
    if (!head || document.getElementById('pcgBtn')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'pcgBtn'; b.className = 'cb-ctrlbtn';
    b.title = 'PCG: Procedural Forests, City Blocks and Prop Scatter';
    b.innerHTML = '<img class="ethri-logo ethri-logo-btn" data-ethri-logo="pcg" src="assets/ethri-logos/ui/systems-logo.png" alt="" aria-hidden="true"><span>PCG</span>';
    b.onclick = () => togglePanel();
    const save = head.querySelector('.cb-savelevel');
    if (save) head.insertBefore(b, save);
    else head.appendChild(b);
  }
  mountButton();
  setTimeout(mountButton, 300);

  function projectFiles() {
    const list = [...layers.values()].map((r) => ({ ...r.spec }));
    if (!list.length) return [];
    return [{ name: 'pcg.json', data: new TextEncoder().encode(JSON.stringify({ version: 1, layers: list }, null, 2)) }];
  }

  async function loadProjectFiles(files) {
    for (const rec of layers.values()) disposeLayer(rec);
    layers.clear();
    if (!files || !files['pcg.json']) {
      try { await apiJson('/clear', {}); } catch { /* ignore */ }
      drawPanel();
      return;
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(files['pcg.json']));
      const res = await apiJson('/load', parsed);
      for (const spec of (res.layers || [])) {
        await generate(spec);
      }
      drawPanel();
    } catch (err) {
      console.warn('Could not load pcg.json:', err);
    }
  }

  const api = { state, presets, generate, describe, bakeToActors, delete: remove, clear, togglePanel, projectFiles, loadProjectFiles };
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.pcg = api;
  return api;
}
