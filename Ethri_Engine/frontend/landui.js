// MeshForge Landscape mode UI (v4): paint canvas, regions, sliders, randomize, export. Original MIT code.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';
import { OBJExporter } from 'three/addons/OBJExporter.js';
import { STLExporter } from 'three/addons/STLExporter.js';
import { PLYExporter } from 'three/addons/PLYExporter.js';
import { MAP, CLASSES, DEFAULTS, createBuilder, randomPaint, randomRegions } from './landscape.js';
import { TOPO_DEFAULTS, LANDSCAPE_SLOTS, blendBiome, weightsToPad, sculptHeightOffset, getTopoBackend } from './landscape_topo.js';
import { mountBrowser, readDropId, assetById, normalizeParts } from './content.js';
import { installGeoBlockout } from './geoblockout.js';

export function initLandscape(ctx) {
  const { scene, controls } = ctx;
  const state = { params: DEFAULTS(), paint: new Uint8Array(MAP * MAP).fill(1), hmap: null, regions: [] };
  const builder = createBuilder(); builder.group.visible = false; scene.add(builder.group);
  const UI = { tool: 'brush', colour: 1, size: 12, sel: -1, draft: null, active: false };
  let result = null, timer = 0, saved = null;
  const status = (m) => ctx.status(m);

  // ---------- panel ----------
  const panel = document.createElement('div'); panel.id = 'landPanel'; panel.hidden = true;
  const sw = CLASSES.map((c, i) => `<button class="swatch" data-c="${i}" title="${c.name}" style="background:rgb(${c.rgb})"></button>`).join('');
  panel.innerHTML = `
  <details open id="lTopoSec"><summary>Topography (Reactive)</summary>
    <div class="row topo-head">
      <label class="chk"><input id="lTopoOn" type="checkbox"> <b>Topography mode</b></label>
      <button class="btn" id="lTopoPreset" title="Load showcase Archipelago preset">Archipelago</button>
    </div>
    <div class="topo-pad-wrap">
      <canvas id="lBiomePad" width="196" height="112" title="Drag to blend Canyon / Alpine / Dunes / Delta"></canvas>
      <div class="topo-pad-readout" id="lBiomeReadout">Alpine 75%</div>
    </div>
    <div class="row"><span>Sea level</span><input id="lTopoSea" type="range" min="-2.5" max="4.0" step="0.05"><b id="lTopoSeaV">0.35 m</b></div>
    <div class="row"><span>Block height</span><input id="lTopoBlock" type="range" min="0" max="1.4" step="0.05"><b id="lTopoBlockV">0.45 m</b></div>
    <div class="row"><span>Life</span>
      <div class="seg sm" id="lLifeMode"><button data-life="forests">Forests</button><button data-life="villages" class="on">Villages</button><button data-life="both">Both</button></div>
    </div>
    <div class="row"><span>Sculpt</span>
      <div class="seg sm" id="lSculptMode"><button data-sm="off" class="on">Off</button><button data-sm="build" title="Raise terrain (Shift to cut)">Build</button><button data-sm="cut" title="Carve channels">Cut</button><button data-sm="smooth">Smooth</button><button data-sm="island" title="Raise flat island">Island</button></div>
    </div>
    <div class="row"><span>Brush</span><input id="lTopoBrush" type="range" min="0.5" max="6.0" step="0.1"><b id="lTopoBrushV">2.2 m</b></div>
    <div class="row"><span>Build</span><input id="lTopoBuild" type="range" min="0.1" max="2.0" step="0.05"><b id="lTopoBuildV">0.65</b></div>
    <div class="row"><span>Cut</span><input id="lTopoCut" type="range" min="0.1" max="2.0" step="0.05"><b id="lTopoCutV">0.65</b></div>
    <div class="row"><span>Softness</span><input id="lTopoSoft" type="range" min="0" max="1" step="0.05"><b id="lTopoSoftV">0.55</b></div>
    <div class="row"><button class="btn" id="lTopoResetSculpt">Reset sculpt</button><span class="topo-stat" id="lTopoStat">0 structs</span></div>
    <details id="lTopoSlotsDet"><summary>Custom Mesh Slots (11)</summary><div class="topo-slots" id="lTopoSlots"></div></details>
  </details>
  <details><summary>Paint map</summary>
    <div class="seg sm" id="lTools"><button data-t="brush" class="on" title="Paint (B)">Brush</button><button data-t="erase" title="Erase to grass (E)">Erase</button><button data-t="lasso" title="Lasso region: click points, double-click / Enter to close">Lasso</button><button data-t="rect" title="Rectangle region (drag)">Rect</button><button data-t="circle" title="Circle region (drag from centre)">Circle</button></div>
    <div class="palette">${sw}<span id="lColName">Grass</span></div>
    <div class="row"><span>Brush size</span><input id="lBrush" type="range" min="1" max="60" value="12"><b id="lBrushV">12</b></div>
    <div class="paintwrap" id="lWrap"><canvas id="lPaint" width="${MAP}" height="${MAP}"></canvas><canvas id="lOver" width="${MAP}" height="${MAP}"></canvas></div>
    <div class="hint0" id="lHint">Drop a painted map or a black-and-white height map on the canvas.</div>
    <div class="row"><button class="btn" id="lFill">Fill colour</button><button class="btn" id="lClear">Clear</button></div>
    <div class="row"><button class="btn" id="lLoadPaint">Load painted…</button><button class="btn" id="lLoadH">Load height map…</button></div>
    <div class="row"><button class="btn" id="lClearH" disabled>Stop using height map</button></div>
    <input type="file" id="lFile" accept="image/*" hidden>
  </details>
  <details open><summary>Regions (cliffs, hills, plateaus)</summary>
    <ul id="lRegions"></ul>
    <div id="lRegEdit" hidden>
      <div class="row"><span>Name</span><input id="rName" class="txt"></div>
      <div class="row"><span>Height (m)</span><input id="rOff" type="range" min="-10" max="20" step="0.1"><b id="rOffV"></b></div>
      <div class="row"><span>Blend (m)</span><input id="rBlend" type="range" min="0" max="6" step="0.05"><b id="rBlendV"></b></div>
      <label class="row chk"><input id="rPlat" type="checkbox"> Plateau (flatten the top)</label>
      <div class="row"><button class="btn" id="rUp">▲ Up</button><button class="btn" id="rDown">▼ Down</button><button class="btn" id="rDel">Delete</button></div>
    </div>
    <div class="hint0">Height is relative to the ground around it. Blend 0 = sharp cliff; larger = gentle hill. Regions apply top to bottom, so stacking makes terraces.</div>
  </details>
  <details open><summary>Terrain</summary><div id="lTerrain"></div></details>
  <details open><summary>Water</summary><div id="lWater"></div></details>
  <details open><summary>Buildings</summary><div id="lBuild"></div>
    <div id="lTypes"></div>
    <div class="row"><button class="btn" id="lGlb">Load mesh into selected type…</button><button class="btn" id="lGlbReset">Defaults</button></div><input type="file" id="lGlbFile" accept=".glb,.gltf,.obj" hidden>
    <div class="hint0">Drop a content-browser asset on a type to replace that mesh. Count caps how many are placed. Density is the chance per cell.</div></details>
  <details open><summary>Trees</summary><div id="lTrees"></div>
    <div class="mesh-slot" data-slot="tree">Drop a tree mesh here</div></details>
  <details open><summary>Content</summary><div id="lContent"></div></details>
  <details open><summary>Randomize</summary>
    <div class="row"><span>Seed</span><input id="lSeed" class="txt" type="number" value="1"><button class="btn" id="lDice" title="New random seed">🎲</button></div>
    <label class="row chk"><input id="lRandReg" type="checkbox" checked> Add random cliffs / hills</label>
    <button class="primary" id="lRandom">Randomize map</button>
  </details>
  <details open><summary>Export</summary>
    <label class="row chk"><input id="lExB" type="checkbox" checked> Buildings <input id="lExW" type="checkbox" checked> Water</label>
    <div class="row"><button class="btn" data-lx="glb">GLB</button><button class="btn" data-lx="obj">OBJ</button><button class="btn" data-lx="stl">STL</button><button class="btn" data-lx="ply">PLY</button></div>
    <div class="row"><button class="btn" id="lHpng">Height map PNG</button><button class="btn" id="lPpng">Painted map PNG</button></div>
    <div class="row"><button class="btn" id="lSave">Save project (.json)</button><button class="btn" id="lLoad">Open project…</button></div>
    <input type="file" id="lJson" accept=".json,application/json" hidden>
  </details>`;
  document.querySelector('.props').appendChild(panel);
  const $ = (id) => panel.querySelector('#' + id);

  // sliders bound to state.params paths
  const get = (p) => p.split('.').reduce((o, k) => o[k], state.params);
  const set = (p, v) => { const ks = p.split('.'), last = ks.pop(); ks.reduce((o, k) => o[k], state.params)[last] = v; };
  const binders = [];
  function slider(host, label, path, min, max, step, fmt = (v) => (+v).toFixed(step < 1 ? (step < 0.1 ? 2 : 1) : 0), heavy = false) {
    const row = document.createElement('div'); row.className = 'row'; row.innerHTML = `<span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}"><b></b>`;
    const inp = row.querySelector('input'), out = row.querySelector('b');
    const sync = () => { inp.value = get(path); out.textContent = fmt(get(path)); }; sync(); binders.push(sync);
    inp.oninput = () => { set(path, +inp.value); out.textContent = fmt(inp.value); schedule(heavy ? 250 : 120); };
    $(host).appendChild(row);
  }
  function check(host, label, path) {
    const row = document.createElement('label'); row.className = 'row chk'; row.innerHTML = `<input type="checkbox"> ${label}`;
    const inp = row.querySelector('input'), sync = () => { inp.checked = !!get(path); }; sync(); binders.push(sync);
    inp.onchange = () => { set(path, inp.checked); schedule(30); }; $(host).appendChild(row);
  }
  slider('lTerrain', 'Grid', 'res', 64, 256, 32, (v) => `${v}²`, true);
  slider('lTerrain', 'World size', 'size', 10, 4000, 1, (v) => `${v} m`, true);
  {
    const row = document.createElement('div'); row.className = 'row land-presets'; row.id = 'lSizePresets';
    row.innerHTML = '<span>Game scale</span>' + [[256, 'Arena'], [1000, 'District'], [2000, 'Town'], [4000, 'Open World']].map(([m, n]) => `<button class="btn" data-size="${m}" title="${m} m x ${m} m world">${m >= 1000 ? (m / 1000) + ' km' : m + ' m'} (${n})</button>`).join('');
    $('lTerrain').appendChild(row);
    row.querySelectorAll('button[data-size]').forEach((b) => { b.onclick = () => { state.params.size = +b.dataset.size; syncAll(); rebuild(); frame(); }; });
  }
  slider('lTerrain', 'Sand height', 'base.sand', -3, 6, 0.05);
  slider('lTerrain', 'Grass height', 'base.grass', -3, 8, 0.05);
  slider('lTerrain', 'Water bed', 'base.water', -6, 2, 0.05);
  slider('lTerrain', 'Mountain', 'base.mountain', 0, 20, 0.1);
  slider('lTerrain', 'Noise amount', 'noiseAmp', 0, 3, 0.05);
  slider('lTerrain', 'Noise scale', 'noiseScale', 0.5, 16, 0.5);
  slider('lTerrain', 'Octaves', 'octaves', 1, 6, 1);
  slider('lTerrain', 'Edge blend', 'blend', 0, 5, 0.05, (v) => `${(+v).toFixed(2)} m`);
  slider('lTerrain', 'H-map low', 'hmapMin', -6, 5, 0.1);
  slider('lTerrain', 'H-map high', 'hmapMax', 0, 25, 0.1);
  check('lTerrain', 'Debug colour view (palette colours)', 'debugColour');
  check('lWater', 'Show water plane', 'showWater');
  slider('lWater', 'Water level', 'waterLevel', -4, 6, 0.05, (v) => `${(+v).toFixed(2)} m`);
  check('lBuild', 'Scatter buildings', 'scatter.on');
  slider('lBuild', 'Density', 'scatter.density', 0, 1, 0.05);
  slider('lBuild', 'Min spacing', 'scatter.spacing', 0.6, 5, 0.1, (v) => `${(+v).toFixed(1)} m`);
  slider('lBuild', 'Max slope', 'scatter.maxSlope', 1, 45, 1, (v) => `${v}°`);
  slider('lBuild', 'Cliff clearance', 'scatter.avoidCliff', 0, 3, 0.1, (v) => `${(+v).toFixed(1)} m`);
  slider('lBuild', 'Tall buildings', 'scatter.tall', 0, 1, 0.05);
  slider('lBuild', 'Scale min', 'scatter.scaleMin', 0.3, 2, 0.05);
  slider('lBuild', 'Scale max', 'scatter.scaleMax', 0.3, 3, 0.05);
  check('lBuild', 'On grass', 'scatter.onGrass'); check('lBuild', 'On sand', 'scatter.onSand'); check('lBuild', 'Random rotation', 'scatter.rotate');
  let slotType = 'house';
  function renderTypes() {
    const host = $('lTypes'); if (!host) return;
    const types = state.params.scatter.types || [];
    host.innerHTML = types.map((t, i) => `<div class="type-card ${t.id === slotType ? 'on' : ''}" data-i="${i}">
      <div class="row"><b class="type-name">${t.label || t.id}</b><label class="chk"><input type="checkbox" data-k="enabled" ${t.enabled === false ? '' : 'checked'}> On</label></div>
      <div class="row"><span>Count</span><input data-k="count" type="number" min="0" max="500" value="${t.count || 0}"><b></b></div>
      <div class="row"><span>Density</span><input data-k="density" type="range" min="0" max="1" step="0.05" value="${t.density ?? 0.3}"><b>${(t.density ?? 0).toFixed(2)}</b></div>
      <div class="mesh-slot" data-slot="${t.id}">Drop ${t.label || t.id} mesh</div>
    </div>`).join('');
    host.querySelectorAll('.type-card').forEach((card) => {
      card.onclick = (e) => { if (e.target.closest('.mesh-slot') || e.target.tagName === 'INPUT') return; slotType = types[+card.dataset.i].id; renderTypes(); };
      card.querySelectorAll('input').forEach((inp) => {
        const apply = () => {
          const t = types[+card.dataset.i];
          t[inp.dataset.k] = inp.type === 'checkbox' ? inp.checked : +inp.value;
          const b = inp.parentElement.querySelector('b'); if (b && inp.dataset.k === 'density') b.textContent = (+inp.value).toFixed(2);
          schedule(40);
        };
        inp.oninput = apply; inp.onchange = apply;
      });
    });
    host.querySelectorAll('.mesh-slot').forEach((slot) => bindSlot(slot, slot.dataset.slot));
  }
  function bindSlot(slot, type) {
    slot.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); slot.classList.add('over'); });
    slot.addEventListener('dragleave', () => slot.classList.remove('over'));
    slot.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); slot.classList.remove('over');
      const id = readDropId(e.dataTransfer);
      const asset = assetById(id);
      if (!asset) { status('Drop an asset from the content browser'); return; }
      builder.setTypeMesh(type, normalizeParts(asset.parts, type === 'tree' ? 1.2 : 0.9));
      rebuild(); status(`Using ${asset.name} for ${type}`);
    });
  }
  function renderTrees() {
    const host = $('lTrees'); const T = state.params.trees; if (!host || !T) return;
    const rows = [['count', 'Count', 0, 400, 1], ['density', 'Density', 0, 1, 0.05], ['scaleMin', 'Scale min', 0.2, 3, 0.05], ['scaleMax', 'Scale max', 0.2, 4, 0.05], ['rotJitter', 'Rotation', 0, 1, 0.05], ['area', 'Area', 0.2, 1, 0.05]];
    host.innerHTML = `<label class="row chk"><input id="lTreeOn" type="checkbox" ${T.on ? 'checked' : ''}> Scatter trees</label>` + rows.map(([k, label, min, max, step]) => `<div class="row"><span>${label}</span><input data-k="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${T[k]}"><b>${Number(T[k]).toFixed(step < 1 ? 2 : 0)}</b></div>`).join('');
    host.querySelector('#lTreeOn').onchange = (e) => { T.on = e.target.checked; schedule(30); };
    host.querySelectorAll('input[data-k]').forEach((inp) => inp.oninput = () => {
      T[inp.dataset.k] = +inp.value;
      const b = inp.parentElement.querySelector('b'); if (b) b.textContent = (+inp.value).toFixed(+inp.step < 1 ? 2 : 0);
      schedule(40);
    });
  }
  renderTypes(); renderTrees();
  const treeSlot = panel.querySelector('[data-slot="tree"]'); if (treeSlot) bindSlot(treeSlot, 'tree');
  mountBrowser($('lContent'));
  const syncAll = () => { binders.forEach((f) => f()); $('lSeed').value = state.params.seed; $('lClearH').disabled = !state.hmap; renderRegions(); drawPaint(); syncTopoUI(); };

  // ---------- Topography (Reactive) UI, 2D Biome Pad & Live Viewport Sculpting ----------
  const ensureTopo = () => { if (!state.params.topo) state.params.topo = TOPO_DEFAULTS(); return state.params.topo; };
  let topoRaf = 0, topoRafOpts = null;
  function rebuildTopoFast(opts = {}) {
    if (!state.params.topo?.enabled) return rebuild();
    const t0 = performance.now();
    result = builder.buildTopo(state, opts);
    const ms = performance.now() - t0;
    const total = result.topo ? result.topo.descriptors.length : 0;
    const stat = $('lTopoStat');
    if (stat) stat.textContent = `${total} items · ${ms.toFixed(1)} ms`;
    renderTopoSlots();
    if (UI.active) {
      const n = state.params.res;
      status(`Topography · ${total} reactive items · rebuilt in ${ms.toFixed(1)} ms`);
      ctx.setInfo(`Topography<br><small>${landscapeStatsText(n, total)}</small>`);
    }
    return result;
  }
  function queueTopo(opts = {}) {
    topoRafOpts = topoRafOpts ? { reuseField: topoRafOpts.reuseField && opts.reuseField } : opts;
    if (topoRaf) return;
    topoRaf = requestAnimationFrame(() => {
      const o = topoRafOpts || {}; topoRaf = 0; topoRafOpts = null;
      rebuildTopoFast(o);
    });
  }

  // 2D Biome Blend Pad canvas
  const padCanvas = $('lBiomePad');
  const padCtx = padCanvas.getContext('2d');
  let padBg = null;
  function renderPadBg() {
    const w = padCanvas.width, h = padCanvas.height;
    const im = padCtx.createImageData(w, h);
    for (let py = 0; py < h; py++) {
      const by = py / (h - 1);
      for (let px = 0; px < w; px++) {
        const bx = px / (w - 1);
        const b = blendBiome(bx, by);
        const idx = (py * w + px) * 4;
        im.data[idx]     = Math.round((b.lowland[0] * 0.72 + b.upland[0] * 0.28) * 255);
        im.data[idx + 1] = Math.round((b.lowland[1] * 0.72 + b.upland[1] * 0.28) * 255);
        im.data[idx + 2] = Math.round((b.lowland[2] * 0.72 + b.upland[2] * 0.28) * 255);
        im.data[idx + 3] = 255;
      }
    }
    padBg = im;
  }
  function drawBiomePad() {
    const T = ensureTopo();
    if (!padBg) renderPadBg();
    const w = padCanvas.width, h = padCanvas.height;
    padCtx.putImageData(padBg, 0, 0);
    // Subtle crosshair grid
    padCtx.strokeStyle = 'rgba(255,255,255,0.20)';
    padCtx.lineWidth = 1;
    padCtx.beginPath(); padCtx.moveTo(w / 2, 0); padCtx.lineTo(w / 2, h); padCtx.moveTo(0, h / 2); padCtx.lineTo(w, h / 2); padCtx.stroke();
    // Corner labels
    padCtx.font = '600 10px system-ui, sans-serif';
    padCtx.fillStyle = 'rgba(0,0,0,0.55)';
    const lbl = (txt, x, y, align) => { padCtx.textAlign = align; padCtx.fillStyle = 'rgba(0,0,0,0.65)'; padCtx.fillText(txt, x + 1, y + 1); padCtx.fillStyle = '#fff'; padCtx.fillText(txt, x, y); };
    lbl('Canyon', 6, 13, 'left');
    lbl('Alpine', w - 6, 13, 'right');
    lbl('Dunes',  6, h - 6, 'left');
    lbl('Delta',  w - 6, h - 6, 'right');
    // Draggable puck
    const px = Math.max(6, Math.min(w - 6, T.biomeX * w));
    const py = Math.max(6, Math.min(h - 6, T.biomeY * h));
    padCtx.beginPath(); padCtx.arc(px, py, 7, 0, Math.PI * 2);
    padCtx.fillStyle = '#1b1b1b'; padCtx.fill();
    padCtx.lineWidth = 2.5; padCtx.strokeStyle = '#e8963a'; padCtx.stroke();
    const b = blendBiome(T.biomeX, T.biomeY);
    const parts = Object.entries(b.weights).filter(([, v]) => v >= 0.08).sort((a, c) => c[1] - a[1]).map(([k, v]) => `${k[0].toUpperCase() + k.slice(1)} ${Math.round(v * 100)}%`);
    $('lBiomeReadout').textContent = parts.join(' · ') || 'Blend';
  }
  let padDrag = false;
  function updatePadFromEvent(e) {
    const r = padCanvas.getBoundingClientRect();
    const T = ensureTopo();
    T.biomeX = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    T.biomeY = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    if (!T.enabled) { T.enabled = true; $('lTopoOn').checked = true; }
    drawBiomePad();
    queueTopo({ reuseField: false });
  }
  padCanvas.addEventListener('pointerdown', (e) => { padDrag = true; padCanvas.setPointerCapture(e.pointerId); updatePadFromEvent(e); });
  padCanvas.addEventListener('pointermove', (e) => { if (padDrag) updatePadFromEvent(e); });
  padCanvas.addEventListener('pointerup', () => { padDrag = false; });

  function renderTopoSlots() {
    const host = $('lTopoSlots'); if (!host) return;
    const slots = builder.listSlots();
    host.innerHTML = slots.map((s) => `<div class="topo-slot-row" data-tslot="${s.id}">
      <span class="ts-name" title="${s.pivot} · ${s.forward} · ${s.footprint}">${s.label}</span>
      <span class="ts-cnt">${s.count}</span>
      <span class="ts-src ${s.override ? 'custom' : ''}">${s.override || 'default'}</span>
      ${s.override ? `<button class="ts-clr" data-clr="${s.id}" title="Reset to procedural default">×</button>` : ''}
    </div>`).join('');
    host.querySelectorAll('.ts-clr').forEach((btn) => {
      btn.onclick = () => { builder.clearSlotMesh(btn.dataset.clr); rebuildTopoFast({ reuseField: true }); };
    });
  }

  function syncTopoUI() {
    const T = ensureTopo();
    $('lTopoOn').checked = !!T.enabled;
    $('lTopoSea').value = T.seaLevel; $('lTopoSeaV').textContent = `${(+T.seaLevel).toFixed(2)} m`;
    $('lTopoBlock').value = T.blockHeight; $('lTopoBlockV').textContent = `${(+T.blockHeight).toFixed(2)} m`;
    $('lTopoBrush').value = T.brushSize; $('lTopoBrushV').textContent = `${(+T.brushSize).toFixed(1)} m`;
    $('lTopoBuild').value = T.buildStrength; $('lTopoBuildV').textContent = (+T.buildStrength).toFixed(2);
    $('lTopoCut').value = T.cutStrength; $('lTopoCutV').textContent = (+T.cutStrength).toFixed(2);
    $('lTopoSoft').value = T.softness; $('lTopoSoftV').textContent = (+T.softness).toFixed(2);
    panel.querySelectorAll('#lLifeMode button').forEach((b) => b.classList.toggle('on', b.dataset.life === T.lifeMode));
    panel.querySelectorAll('#lSculptMode button').forEach((b) => b.classList.toggle('on', b.dataset.sm === T.sculptMode));
    drawBiomePad();
    renderTopoSlots();
  }

  $('lTopoOn').onchange = (e) => { ensureTopo().enabled = e.target.checked; syncTopoUI(); rebuild(); };
  $('lTopoPreset').onclick = () => loadTopoPreset('archipelago');
  $('lTopoResetSculpt').onclick = () => { if (state.topoOffset) state.topoOffset.fill(0); ensureTopo().enabled = true; syncTopoUI(); rebuildTopoFast(); };
  $('lTopoSea').oninput = (e) => { const T = ensureTopo(); T.seaLevel = +e.target.value; $('lTopoSeaV').textContent = `${T.seaLevel.toFixed(2)} m`; if (!T.enabled) { T.enabled = true; $('lTopoOn').checked = true; } queueTopo({ reuseField: true }); };
  $('lTopoBlock').oninput = (e) => { const T = ensureTopo(); T.blockHeight = +e.target.value; $('lTopoBlockV').textContent = `${T.blockHeight.toFixed(2)} m`; if (!T.enabled) { T.enabled = true; $('lTopoOn').checked = true; } queueTopo({ reuseField: false }); };
  $('lTopoBrush').oninput = (e) => { const T = ensureTopo(); T.brushSize = +e.target.value; $('lTopoBrushV').textContent = `${T.brushSize.toFixed(1)} m`; };
  $('lTopoBuild').oninput = (e) => { const T = ensureTopo(); T.buildStrength = +e.target.value; $('lTopoBuildV').textContent = T.buildStrength.toFixed(2); };
  $('lTopoCut').oninput = (e) => { const T = ensureTopo(); T.cutStrength = +e.target.value; $('lTopoCutV').textContent = T.cutStrength.toFixed(2); };
  $('lTopoSoft').oninput = (e) => { const T = ensureTopo(); T.softness = +e.target.value; $('lTopoSoftV').textContent = T.softness.toFixed(2); };
  panel.querySelectorAll('#lLifeMode button').forEach((b) => {
    b.onclick = () => { const T = ensureTopo(); T.lifeMode = b.dataset.life; if (!T.enabled) { T.enabled = true; } syncTopoUI(); rebuildTopoFast({ reuseField: true }); };
  });
  panel.querySelectorAll('#lSculptMode button').forEach((b) => {
    b.onclick = () => { const T = ensureTopo(); T.sculptMode = b.dataset.sm; if (T.sculptMode !== 'off' && !T.enabled) { T.enabled = true; rebuildTopoFast(); } syncTopoUI(); };
  });

  function loadTopoPreset(preset = 'archipelago', opts = {}) {
    const T = ensureTopo();
    T.enabled = true;
    T.preset = preset;
    if (opts.seed != null) state.params.seed = opts.seed | 0;
    if (opts.biomeX != null) T.biomeX = opts.biomeX;
    if (opts.biomeY != null) T.biomeY = opts.biomeY;
    if (opts.seaLevel != null) T.seaLevel = opts.seaLevel;
    if (opts.blockHeight != null) T.blockHeight = opts.blockHeight;
    if (opts.lifeMode != null) T.lifeMode = opts.lifeMode;
    state.topoBase = null;
    state.topoOffset = null;
    syncAll();
    return rebuildTopoFast();
  }

  // ---------- Viewport Live Sculpting ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const brushRing = new THREE.Mesh(
    new THREE.RingGeometry(0.92, 1.0, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xe8963a, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthTest: false })
  );
  brushRing.visible = false;
  brushRing.renderOrder = 10;
  builder.group.add(brushRing);

  let sculpting = false;
  function raycastTerrain(e) {
    if (!builder.terrain || !ctx.renderer?.domElement) return null;
    const rect = ctx.renderer.domElement.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, ctx.camera());
    const hits = raycaster.intersectObject(builder.terrain, true);
    return hits.length ? hits[0].point : null;
  }
  function applyViewportSculpt(pt, shiftKey) {
    const T = ensureTopo();
    let mode = T.sculptMode;
    if (shiftKey && mode === 'build') mode = 'cut';
    else if (shiftKey && mode === 'cut') mode = 'build';
    const strength = mode === 'cut' ? T.cutStrength : T.buildStrength;
    const n = state.params.res + 1;
    if (!state.topoOffset || state.topoOffset.length !== n * n) state.topoOffset = new Float32Array(n * n);
    sculptHeightOffset(state.topoOffset, state.topoBase, n, state.params.size, pt.x, pt.z, {
      mode, radius: T.brushSize, strength, softness: T.softness,
    });
    queueTopo({ reuseField: false });
  }
  const dom = ctx.renderer?.domElement;
  if (dom) {
    dom.addEventListener('pointerdown', (e) => {
      const T = ensureTopo();
      if (!UI.active || !T.enabled || T.sculptMode === 'off') return;
      if (e.button !== 0 || e.altKey) return; // Right/Alt/middle drag keeps orbiting
      const pt = raycastTerrain(e);
      if (!pt) return;
      sculpting = true;
      controls.enabled = false;
      applyViewportSculpt(pt, e.shiftKey);
    }, true);
    dom.addEventListener('pointermove', (e) => {
      const T = ensureTopo();
      if (!UI.active || !T.enabled || T.sculptMode === 'off') { brushRing.visible = false; return; }
      const pt = raycastTerrain(e);
      if (pt) {
        brushRing.visible = true;
        brushRing.position.set(pt.x, pt.y + 0.06, pt.z);
        brushRing.scale.set(T.brushSize, 1, T.brushSize);
        if (sculpting) applyViewportSculpt(pt, e.shiftKey);
      } else {
        brushRing.visible = false;
      }
    });
    const endSculpt = () => { if (sculpting) { sculpting = false; controls.enabled = true; } };
    addEventListener('pointerup', endSculpt);
    addEventListener('pointercancel', endSculpt);
  }


  // ---------- rebuild (debounced) ----------
  function schedule(ms = 120) { clearTimeout(timer); timer = setTimeout(rebuild, ms); }
  function rebuild() {
    clearTimeout(timer); const t0 = performance.now(); result = builder.build(state);
    const ms = performance.now() - t0, n = state.params.res;
    if (UI.active) { status(`Landscape · ${n}×${n} grid · ${(2 * n * n).toLocaleString()} tris · ${result.buildings.length} buildings · rebuilt in ${ms.toFixed(0)} ms`); ctx.setInfo(`Landscape<br><small>${landscapeStatsText(n)}</small>`); }
    return result;
  }

  // ---------- paint canvas ----------
  const pc = $('lPaint'), pg = pc.getContext('2d'), oc = $('lOver'), og = oc.getContext('2d'), img = pg.createImageData(MAP, MAP);
  let drawQueued = false;
  function drawPaint() {
    drawQueued = false; const d = img.data;
    for (let i = 0; i < MAP * MAP; i++) {
      let c = CLASSES[state.paint[i]].rgb;
      if (state.hmap) { const g = state.hmap[i] * 255; c = [g * 0.7 + c[0] * 0.3, g * 0.7 + c[1] * 0.3, g * 0.7 + c[2] * 0.3]; }
      d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
    }
    pg.putImageData(img, 0, 0); drawOverlay();
  }
  const queueDraw = () => { if (!drawQueued) { drawQueued = true; requestAnimationFrame(drawPaint); } };
  function shapePath(g, r) {
    const p = r.pts, M = MAP; g.beginPath();
    if (r.type === 'rect') g.rect(Math.min(p[0][0], p[1][0]) * M, Math.min(p[0][1], p[1][1]) * M, Math.abs(p[1][0] - p[0][0]) * M, Math.abs(p[1][1] - p[0][1]) * M);
    else if (r.type === 'circle') g.arc(p[0][0] * M, p[0][1] * M, Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) * M, 0, 7);
    else { p.forEach(([x, y], i) => i ? g.lineTo(x * M, y * M) : g.moveTo(x * M, y * M)); if (r !== UI.draft) g.closePath(); }
  }
  function drawOverlay() {
    og.clearRect(0, 0, MAP, MAP); og.lineWidth = 1.5;
    state.regions.forEach((r, i) => { shapePath(og, r); og.setLineDash(r.blend < 0.2 ? [] : [4, 3]); og.strokeStyle = i === UI.sel ? '#e8963a' : '#ffffffcc'; og.fillStyle = i === UI.sel ? '#e8963a33' : '#ffffff18'; og.fill(); og.stroke(); });
    if (UI.draft) { og.setLineDash([3, 3]); og.strokeStyle = '#fff'; shapePath(og, UI.draft); og.stroke(); }
    og.setLineDash([]);
  }
  const uv = (e) => { const r = pc.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
  function dab(u, v, c) {
    const R = UI.size / 2, cx = u * MAP, cy = v * MAP;
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(MAP - 1, Math.ceil(cy + R)); y++)
      for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(MAP - 1, Math.ceil(cx + R)); x++)
        if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= R * R) state.paint[y * MAP + x] = c;
  }
  function stroke(a, b, c) { const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * MAP / Math.max(1, UI.size / 4))); for (let s = 1; s <= steps; s++) dab(a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps, c); }
  let drag = null;
  oc.addEventListener('pointerdown', (e) => {
    oc.setPointerCapture(e.pointerId); const p = uv(e);
    if (UI.tool === 'brush' || UI.tool === 'erase') { const c = UI.tool === 'erase' ? 1 : UI.colour; drag = { last: p, c }; dab(p[0], p[1], c); queueDraw(); schedule(150); }
    else if (UI.tool === 'rect' || UI.tool === 'circle') { UI.draft = { type: UI.tool, pts: [p, p] }; drag = { shape: true }; }
    else if (UI.tool === 'lasso') { if (!UI.draft) UI.draft = { type: 'poly', pts: [p] }; else UI.draft.pts.push(p); drag = { lasso: true }; drawOverlay(); }
  });
  oc.addEventListener('pointermove', (e) => {
    if (!drag) { if (UI.draft?.type === 'poly') { const p = uv(e); const pts = UI.draft.pts; UI.draft = { ...UI.draft, pts: [...pts] }; UI.draft.pts.push(p); drawOverlay(); UI.draft.pts.pop(); } return; }
    const p = uv(e);
    if (drag.c !== undefined) { stroke(drag.last, p, drag.c); drag.last = p; queueDraw(); schedule(150); }
    else if (drag.shape) { UI.draft.pts[1] = p; drawOverlay(); }
    else if (drag.lasso && e.buttons) { const l = UI.draft.pts.at(-1); if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.012) UI.draft.pts.push(p); drawOverlay(); } // freehand lasso while held
  });
  oc.addEventListener('pointerup', () => {
    if (drag?.shape) { const p = UI.draft.pts; if (Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) > 0.01) addRegion(UI.draft); UI.draft = null; drawOverlay(); }
    else if (drag?.lasso && UI.draft.pts.length > 8) closeLasso();   // freehand drag closes automatically
    drag = null;
  });
  oc.addEventListener('dblclick', closeLasso);
  function closeLasso() { if (UI.draft?.type === 'poly' && UI.draft.pts.length >= 3) addRegion(UI.draft); UI.draft = null; drawOverlay(); }
  function addRegion(d) {
    const r = { name: `${{ poly: 'Lasso', rect: 'Rect', circle: 'Circle' }[d.type]} ${state.regions.length + 1}`, type: d.type, pts: d.pts.map((p) => [+p[0].toFixed(4), +p[1].toFixed(4)]), offset: 3, blend: 0.05, plateau: true };
    state.regions.push(r); UI.sel = state.regions.length - 1; renderRegions(); schedule(30); return r;
  }
  function renderRegions() {
    const ul = $('lRegions');
    ul.innerHTML = state.regions.map((r, i) => `<li data-i="${i}" class="${i === UI.sel ? 'sel' : ''}"><b>${r.name}</b><span>${r.offset > 0 ? '+' : ''}${r.offset} m · ${r.blend < 0.2 ? 'cliff' : 'blend ' + r.blend + ' m'}${r.plateau ? ' · plateau' : ''}</span><input type="checkbox" title="Enabled" ${r.hidden ? '' : 'checked'}></li>`).join('') || '<li class="empty">No regions. Pick Lasso, Rect or Circle and draw on the map.</li>';
    ul.querySelectorAll('li[data-i]').forEach((li) => {
      li.onclick = (e) => { if (e.target.type === 'checkbox') return; UI.sel = +li.dataset.i; renderRegions(); drawOverlay(); };
      li.querySelector('input').onchange = (e) => { state.regions[+li.dataset.i].hidden = !e.target.checked; schedule(30); };
    });
    const r = state.regions[UI.sel]; $('lRegEdit').hidden = !r; if (!r) return;
    $('rName').value = r.name; $('rOff').value = r.offset; $('rOffV').textContent = `${r.offset} m`; $('rBlend').value = r.blend; $('rBlendV').textContent = r.blend < 0.2 ? 'cliff' : `${r.blend} m`; $('rPlat').checked = r.plateau;
    drawOverlay();
  }
  const cur = () => state.regions[UI.sel];
  $('rName').oninput = (e) => { cur().name = e.target.value; renderRegionsLite(); };
  const renderRegionsLite = () => { const li = $('lRegions').querySelector(`li[data-i="${UI.sel}"] b`); if (li) li.textContent = cur().name; };
  $('rOff').oninput = (e) => { cur().offset = +e.target.value; renderRegions(); schedule(120); };
  $('rBlend').oninput = (e) => { cur().blend = +e.target.value; renderRegions(); schedule(120); };
  $('rPlat').onchange = (e) => { cur().plateau = e.target.checked; renderRegions(); schedule(30); };
  const move = (d) => { const i = UI.sel, j = i + d; if (j < 0 || j >= state.regions.length) return; [state.regions[i], state.regions[j]] = [state.regions[j], state.regions[i]]; UI.sel = j; renderRegions(); schedule(30); };
  $('rUp').onclick = () => move(-1); $('rDown').onclick = () => move(1);
  $('rDel').onclick = () => { state.regions.splice(UI.sel, 1); UI.sel = Math.min(UI.sel, state.regions.length - 1); renderRegions(); schedule(30); };

  function setTool(t) { UI.tool = t; UI.draft = null; panel.querySelectorAll('#lTools button').forEach((b) => b.classList.toggle('on', b.dataset.t === t)); drawOverlay(); $('lHint').textContent = { brush: 'Paint with the selected colour. Drop an image here to load it.', erase: 'Erase back to grass.', lasso: 'Drag to draw freehand, or click points and double-click (Enter) to close.', rect: 'Drag a rectangle to add a region.', circle: 'Drag from the centre to add a circular region.' }[t]; }
  function setColour(i) { UI.colour = i; panel.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', +b.dataset.c === i)); $('lColName').textContent = CLASSES[i].name; if (UI.tool === 'erase' || UI.tool !== 'brush') setTool('brush'); }
  panel.querySelectorAll('#lTools button').forEach((b) => b.onclick = () => setTool(b.dataset.t));
  panel.querySelectorAll('.swatch').forEach((b) => b.onclick = () => setColour(+b.dataset.c)); setColour(1); setTool('brush');
  $('lBrush').oninput = (e) => { UI.size = +e.target.value; $('lBrushV').textContent = UI.size; };
  $('lFill').onclick = () => { state.paint.fill(UI.colour); drawPaint(); schedule(30); };
  $('lClear').onclick = () => { state.paint.fill(1); state.hmap = null; state.regions = []; UI.sel = -1; syncAll(); schedule(30); };
  $('lClearH').onclick = () => { state.hmap = null; syncAll(); schedule(30); };

  // ---------- image import ----------
  async function imageToData(src) {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const c = document.createElement('canvas'); c.width = c.height = MAP; const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.drawImage(im, 0, 0, MAP, MAP); return g.getImageData(0, 0, MAP, MAP).data;
  }
  function paintFromRGBA(d) { for (let i = 0; i < MAP * MAP; i++) { let best = 0, bd = 1e9; CLASSES.forEach((c, k) => { const dd = (d[i * 4] - c.rgb[0]) ** 2 + (d[i * 4 + 1] - c.rgb[1]) ** 2 + (d[i * 4 + 2] - c.rgb[2]) ** 2; if (dd < bd) { bd = dd; best = k; } }); state.paint[i] = best; } }
  function hmapFromRGBA(d) {
    const h = new Float32Array(MAP * MAP); for (let i = 0; i < MAP * MAP; i++) h[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    state.hmap = h; const P = state.params, wl = (P.waterLevel - P.hmapMin) / (P.hmapMax - P.hmapMin);
    // classify for building rules: below water = water, just above = sand, high = mountain
    for (let i = 0; i < MAP * MAP; i++) state.paint[i] = h[i] < wl ? 2 : h[i] < wl + 0.04 ? 0 : h[i] > 0.7 ? 3 : 1;
  }
  async function loadImage(file, kind) {
    const url = URL.createObjectURL(file); try { const d = await imageToData(url); if (kind === 'height') hmapFromRGBA(d); else { state.hmap = null; paintFromRGBA(d); } syncAll(); rebuild(); status(`Loaded ${kind === 'height' ? 'height map' : 'painted map'} ${file.name}`); } finally { URL.revokeObjectURL(url); }
  }
  function looksGrey(d) { let s = 0; for (let i = 0; i < d.length; i += 64) s += Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2]); return s / (d.length / 64) < 6; }
  let fileKind = 'paint';
  $('lLoadPaint').onclick = () => { fileKind = 'paint'; $('lFile').click(); };
  $('lLoadH').onclick = () => { fileKind = 'height'; $('lFile').click(); };
  $('lFile').onchange = (e) => { const f = e.target.files[0]; if (f) loadImage(f, fileKind); e.target.value = ''; };
  const wrap = $('lWrap');
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); wrap.classList.add('over'); });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('over'));
  wrap.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation(); wrap.classList.remove('over'); const f = e.dataTransfer.files[0]; if (!f) return;
    if (/json$/i.test(f.name)) return loadProject(await f.text());
    const url = URL.createObjectURL(f); const d = await imageToData(url); URL.revokeObjectURL(url); loadImage(f, looksGrey(d) ? 'height' : 'paint');
  });

  // ---------- custom building module ----------
  $('lGlb').onclick = () => $('lGlbFile').click();
  $('lGlbReset').onclick = () => { builder.setModules({}); rebuild(); status('Building and tree meshes reset'); };
  $('lGlbFile').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const { importFile, normalizeParts: norm } = await import('./content.js');
      const asset = await importFile(f);
      const type = slotType || 'house';
      builder.setTypeMesh(type, norm(asset.parts, type === 'tree' ? 1.2 : 0.9));
      rebuild(); status(`Using ${f.name} for ${type}. Materials and UVs are kept.`);
    } catch (err) { status('Could not load module: ' + err.message); }
  };

  // ---------- randomize ----------
  function randomize(seed = state.params.seed, withRegions = $('lRandReg').checked) {
    state.params.seed = seed | 0; state.hmap = null; state.paint = randomPaint(state.params.seed);
    state.regions = withRegions ? randomRegions(state.params.seed, 2) : []; UI.sel = -1; syncAll(); return rebuild();
  }
  $('lRandom').onclick = () => randomize(+$('lSeed').value || 1);
  $('lDice').onclick = () => { $('lSeed').value = Math.floor(Math.random() * 1e6); randomize(+$('lSeed').value); };
  $('lSeed').onchange = (e) => { state.params.seed = +e.target.value | 0; schedule(30); };

  // ---------- export / save ----------
  function save(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
  async function encode(fmt) {
    const g = builder.exportGroup({ buildings: $('lExB').checked, water: $('lExW').checked }); ctx.decorateExport?.(g);
    if (fmt === 'obj' && ctx.objBundle) return ctx.objBundle(g, `landscape_${state.params.seed}`);
    if (fmt === 'glb') return new Blob([await new GLTFExporter().parseAsync(g, { binary: true })], { type: 'model/gltf-binary' });
    if (fmt === 'obj') return new Blob([new OBJExporter().parse(g)], { type: 'text/plain' });
    if (fmt === 'stl') return new Blob([new STLExporter().parse(g, { binary: true })], { type: 'model/stl' });
    if (fmt === 'ply') return new Blob([await new Promise((res) => new PLYExporter().parse(g, res, { binary: true }))], { type: 'application/octet-stream' });
  }
  async function exportAs(fmt) { try { const blob = await encode(fmt); const zip = fmt === 'obj' && ctx.objBundle; save(blob, `landscape_${state.params.seed}${zip ? '_obj.zip' : '.' + fmt}`); status(`Exported landscape ${fmt.toUpperCase()}${zip ? ' + MTL (zip)' : ''} (${(blob.size / 1024).toFixed(0)} KB)`); return blob; } catch (err) { status('Export failed: ' + err.message); console.error(err); return null; } }
  panel.querySelectorAll('[data-lx]').forEach((b) => b.onclick = async () => { if (ctx.objBundle) return exportAs(b.dataset.lx); try { const blob = await encode(b.dataset.lx); save(blob, `landscape_${state.params.seed}.${b.dataset.lx}`); status(`Exported landscape ${b.dataset.lx.toUpperCase()} (${(blob.size / 1024).toFixed(0)} KB)`); } catch (err) { status('Export failed: ' + err.message); console.error(err); } });
  function heightPNG() {
    const { F, n } = result.field; let lo = Infinity, hi = -Infinity; for (const v of F) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), im = g.createImageData(n, n);
    for (let i = 0; i < n * n; i++) { const v = Math.round((F[i] - lo) / Math.max(1e-6, hi - lo) * 255); im.data.set([v, v, v, 255], i * 4); }
    g.putImageData(im, 0, 0); return { canvas: c, lo, hi };
  }
  $('lHpng').onclick = () => { const { canvas, lo, hi } = heightPNG(); canvas.toBlob((b) => save(b, `landscape_${state.params.seed}_height.png`)); status(`Height map PNG: black = ${lo.toFixed(2)} m, white = ${hi.toFixed(2)} m`); };
  function paintCanvas() { const c = document.createElement('canvas'); c.width = c.height = MAP; const g = c.getContext('2d'), im = g.createImageData(MAP, MAP); for (let i = 0; i < MAP * MAP; i++) im.data.set([...CLASSES[state.paint[i]].rgb, 255], i * 4); g.putImageData(im, 0, 0); return c; }
  $('lPpng').onclick = () => paintCanvas().toBlob((b) => save(b, `landscape_${state.params.seed}_paint.png`));
  function hmapDataURL() { if (!state.hmap) return null; const c = document.createElement('canvas'); c.width = c.height = MAP; const g = c.getContext('2d'), im = g.createImageData(MAP, MAP); for (let i = 0; i < MAP * MAP; i++) { const v = Math.round(state.hmap[i] * 255); im.data.set([v, v, v, 255], i * 4); } g.putImageData(im, 0, 0); return c.toDataURL('image/png'); }
  function encodeOffsetB64(arr) {
    if (!arr || !arr.length) return null;
    let any = false; for (let i = 0; i < arr.length; i++) if (Math.abs(arr[i]) > 1e-5) { any = true; break; }
    if (!any) return null;
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function decodeOffsetB64(b64) {
    if (!b64) return null;
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  }
  function projectJSON() {
    return JSON.stringify({
      format: 'meshforge-landscape', version: 2,
      params: state.params, regions: state.regions,
      paint: paintCanvas().toDataURL('image/png'), heightmap: hmapDataURL(),
      topoOffset: encodeOffsetB64(state.topoOffset),
    }, null, 1);
  }
  async function loadProject(text) {
    const j = typeof text === 'string' ? JSON.parse(text) : text; if (j.format !== 'meshforge-landscape') throw new Error('Not a MeshForge landscape file');
    const d = DEFAULTS();
    state.params = {
      ...d, ...j.params,
      base: { ...d.base, ...j.params?.base },
      scatter: { ...d.scatter, ...j.params?.scatter },
      trees: { ...d.trees, ...j.params?.trees },
      topo: { ...TOPO_DEFAULTS(), ...(j.params?.topo || j.topo || {}) },
    };
    state.regions = j.regions || []; UI.sel = -1;
    state.topoBase = null;
    state.topoOffset = decodeOffsetB64(j.topoOffset);
    if (j.paint) paintFromRGBA(await imageToData(j.paint));
    if (j.heightmap) { const hd = await imageToData(j.heightmap); state.hmap = new Float32Array(MAP * MAP); for (let i = 0; i < MAP * MAP; i++) state.hmap[i] = hd[i * 4] / 255; } else state.hmap = null;
    syncAll(); rebuild(); status('Opened landscape project');
  }
  $('lSave').onclick = () => save(new Blob([projectJSON()], { type: 'application/json' }), `landscape_${state.params.seed}.json`);
  $('lLoad').onclick = () => $('lJson').click();
  $('lJson').onchange = async (e) => { const f = e.target.files[0]; if (f) try { await loadProject(await f.text()); } catch (err) { status('Open failed: ' + err.message); } e.target.value = ''; };

  // ---------- mode switching ----------
  function landscapeStatsText(n, items = null) {
    const cs = builder.chunkStats ? builder.chunkStats() : null;
    const size = state.params.size;
    const geoB = builder.group.getObjectByName('Geo Blockout')?.userData?.geo?.counts?.buildings;
    const buildings = geoB != null ? geoB : (items != null ? items : (result?.buildings?.length || 0));
    const chunks = cs ? `${cs.grid}×${cs.grid} chunks (LOD)` : `${n}×${n}`;
    return `${size} m · ${chunks} · ${buildings} ${items != null ? 'items' : 'buildings'}`;
  }
  // Game-scale camera: far plane, orbit speed and horizon fog follow the world size.
  let savedFog = null, savedSpeeds = null;
  function applyGameScaleCamera() {
    const s = state.params.size, cam = ctx.camera();
    const far = Math.max(12000, s * 4);
    if (cam.far < far) { cam.far = far; cam.updateProjectionMatrix(); }
    if (!savedSpeeds) savedSpeeds = { zoom: controls.zoomSpeed, pan: controls.panSpeed };
    const k = Math.max(1, Math.min(6, s / 250));
    controls.zoomSpeed = savedSpeeds.zoom * k; controls.panSpeed = savedSpeeds.pan * k;
    if (s >= 800) {
      if (savedFog === null) savedFog = scene.fog || false;
      const col = scene.background && scene.background.isColor ? scene.background : new THREE.Color(0x3a3a3a);
      if (!scene.fog || !scene.fog.isFog) scene.fog = new THREE.Fog(col.clone(), s * 1.6, s * 5.5);
      else { scene.fog.near = s * 1.6; scene.fog.far = s * 5.5; }
    } else if (savedFog !== null) { scene.fog = savedFog || null; }
  }
  function frame() { const s = state.params.size, cam = ctx.camera(); applyGameScaleCamera(); if (s * 2.5 > cam.far) { cam.far = s * 2.5; cam.updateProjectionMatrix(); } controls.target.set(0, 0, 0); cam.position.set(s * 0.75, s * 0.7, s * 0.9); if (cam.isOrthographicCamera) ctx.setOrthoSize(s * 0.6); controls.update(); }
  function enter() {
    if (UI.active) return; UI.active = true; saved = { pos: ctx.camera().position.clone(), tgt: controls.target.clone(), far: ctx.camera().far };
    document.body.classList.add('land'); panel.hidden = false; builder.group.visible = true;
    const cam = ctx.camera(); cam.far = Math.max(1000, state.params.size * 4); cam.updateProjectionMatrix(); applyGameScaleCamera();
    if (!result) rebuild(); frame(); rebuild();
  }
  function exit() {
    if (!UI.active) return; UI.active = false; sculpting = false; controls.enabled = true; brushRing.visible = false; document.body.classList.remove('land'); panel.hidden = true; builder.group.visible = false;
    const cam = ctx.camera(); cam.position.copy(saved.pos); controls.target.copy(saved.tgt); cam.far = saved.far; cam.updateProjectionMatrix(); if (savedFog !== null) { scene.fog = savedFog || null; savedFog = null; } if (savedSpeeds) { controls.zoomSpeed = savedSpeeds.zoom; controls.panSpeed = savedSpeeds.pan; savedSpeeds = null; } controls.update(); status('Generate workspace');
  }
  addEventListener('keydown', (e) => {
    if (!UI.active || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'Enter' && UI.draft) { closeLasso(); e.stopImmediatePropagation(); }
    else if (e.key === 'Escape' && UI.draft) { UI.draft = null; drawOverlay(); e.stopImmediatePropagation(); }
  }, true);

  { const prevTick = window.__mfTick; window.__mfTick = () => { prevTick?.(); if (UI.active && builder.updateTerrainLOD) builder.updateTerrainLOD(ctx.camera()); }; }
  drawPaint(); renderRegions(); syncTopoUI();
  // Real-World Geo Blockout (deterministic geo data -> Landscape Mode terrain + blockout layers)
  const geo = installGeoBlockout({
    panel, state, builder, MAP,
    rebuild: () => rebuild(), syncAll: () => syncAll(), status, frame: () => frame(),
    active: () => UI.active, enter: () => enter(), sendToScene: () => window.MeshForge?.sendLandscape?.(),
  });
  // ---------- public API for the future game / Play button ----------
  const api = {
    // generate({seed, randomize:true, regions:true, params:{...}}) -> { group, terrain, sampleHeight(x,z), buildings, field, state }
    generate(opts = {}) {
      if (opts.params) Object.assign(state.params, opts.params);
      if (opts.randomize !== false) randomize(opts.seed ?? Math.floor(Math.random() * 1e6), opts.regions ?? true);
      else { if (opts.seed != null) state.params.seed = opts.seed; syncAll(); rebuild(); }
      return { group: builder.group, terrain: builder.terrain, sampleHeight: result.sampleHeight, buildings: result.buildings, field: result.field, state };
    },
    rebuild, randomize, enter, exit, frame, sync: () => syncAll(), get active() { return UI.active; }, get terrain() { return builder.terrain; }, get state() { return state; }, get result() { return result; },
    sampleHeight: (x, z) => result?.sampleHeight(x, z) ?? 0,
    addRegion: (r) => { const reg = addRegion({ type: r.type || 'poly', pts: r.pts }); Object.assign(reg, r); renderRegions(); rebuild(); return reg; },
    paintCircle: (u, v, size, c) => { const s = UI.size; UI.size = size; dab(u, v, c); UI.size = s; drawPaint(); schedule(10); },
    loadProject, projectJSON, encode, exportAs, get group() { return builder.group; }, hierarchy: () => builder.hierarchy(), heightPNG, paintCanvas, setTool, setColour,
    // Milestone 1 Topography reactive API
    setTopoEnabled(on = true) { ensureTopo().enabled = !!on; syncTopoUI(); return rebuild(); },
    loadTopoPreset,
    getTopoState() {
      const T = ensureTopo();
      const b = blendBiome(T.biomeX, T.biomeY);
      return {
        ...T,
        backend: builder.topoLast?.backend || getTopoBackend(),
        biome: b,
        biomeWeights: b.weights,
        counts: builder.topoLast?.counts || {},
        coverage: builder.topoLast?.coverage || { dryPct: 0, shallowPct: 0, deepPct: 0, steepCliffPct: 0 },
      };
    },
    _topoSummary(rebuildMs, extra = {}) {
      const T = ensureTopo();
      const w = blendBiome(T.biomeX, T.biomeY).weights;
      return {
        ok: true,
        backend: builder.topoLast?.backend || getTopoBackend(),
        seaLevel: T.seaLevel,
        blockHeight: T.blockHeight,
        lifeMode: T.lifeMode,
        biomeWeights: { canyon: +w.canyon.toFixed(3), alpine: +w.alpine.toFixed(3), dunes: +w.dunes.toFixed(3), delta: +w.delta.toFixed(3) },
        counts: { ...(builder.topoLast?.counts || {}) },
        coverage: { ...(builder.topoLast?.coverage || { dryPct: 0, shallowPct: 0, deepPct: 0, steepCliffPct: 0 }) },
        rebuildMs: +rebuildMs.toFixed(2),
        ms: +rebuildMs.toFixed(2),
        ...extra,
      };
    },
    setBiome(spec = {}) {
      const T = ensureTopo();
      T.enabled = true;
      if (spec.x != null || spec.y != null) {
        if (spec.x != null) T.biomeX = Math.max(0, Math.min(1, +spec.x));
        if (spec.y != null) T.biomeY = Math.max(0, Math.min(1, +spec.y));
      } else {
        const p = weightsToPad(spec);
        T.biomeX = p.x; T.biomeY = p.y;
      }
      syncTopoUI();
      const t0 = performance.now();
      rebuildTopoFast({ reuseField: false });
      return api._topoSummary(performance.now() - t0, { x: T.biomeX, y: T.biomeY });
    },
    setSeaLevel(arg) {
      const T = ensureTopo();
      const v = typeof arg === 'object' && arg !== null ? +arg.seaLevel : +arg;
      if (!Number.isFinite(v)) return { ok: false, error: 'Invalid seaLevel' };
      T.enabled = true; T.seaLevel = v;
      syncTopoUI();
      const t0 = performance.now();
      rebuildTopoFast({ reuseField: true });
      return api._topoSummary(performance.now() - t0);
    },
    setBlockHeight(arg) {
      const T = ensureTopo();
      const v = typeof arg === 'object' && arg !== null ? +arg.blockHeight : +arg;
      if (!Number.isFinite(v)) return { ok: false, error: 'Invalid blockHeight' };
      T.enabled = true; T.blockHeight = Math.max(0, v);
      syncTopoUI();
      const t0 = performance.now();
      rebuildTopoFast({ reuseField: false });
      return api._topoSummary(performance.now() - t0);
    },
    setLifeMode(arg) {
      const T = ensureTopo();
      const m = typeof arg === 'object' && arg !== null ? arg.mode : arg;
      if (!['forests', 'villages', 'both'].includes(m)) return { ok: false, error: 'Mode must be forests, villages, or both' };
      T.enabled = true; T.lifeMode = m;
      syncTopoUI();
      const t0 = performance.now();
      rebuildTopoFast({ reuseField: true });
      return api._topoSummary(performance.now() - t0, { mode: T.lifeMode });
    },
    sculpt(spec = {}) {
      const T = ensureTopo();
      T.enabled = true;
      if (!state.topoBase) rebuildTopoFast();
      const n = state.params.res + 1;
      if (!state.topoOffset || state.topoOffset.length !== n * n) state.topoOffset = new Float32Array(n * n);
      const mode = spec.mode || (T.sculptMode !== 'off' ? T.sculptMode : 'build');
      const radius = spec.radius ?? T.brushSize;
      const strength = spec.strength ?? (mode === 'cut' ? T.cutStrength : T.buildStrength);
      const softness = spec.softness ?? T.softness;
      const t0 = performance.now();
      const ok = sculptHeightOffset(state.topoOffset, state.topoBase, n, state.params.size, +spec.x || 0, +spec.z || 0, { mode, radius, strength, softness });
      rebuildTopoFast({ reuseField: false });
      return api._topoSummary(performance.now() - t0, { ok, x: +spec.x || 0, z: +spec.z || 0, mode, radius, heightAtPoint: +(result?.sampleHeight(+spec.x || 0, +spec.z || 0) ?? 0).toFixed(3) });
    },
    rebuildStructures() {
      const T = ensureTopo();
      if (!T.enabled) return { ok: false, error: 'Topography mode is not enabled' };
      const t0 = performance.now();
      rebuildTopoFast({ reuseField: true });
      return api._topoSummary(performance.now() - t0);
    },
    listSlots: () => builder.listSlots(),
    setSlotMesh(slot, geometryOrObject, name) {
      const r = builder.setSlotMesh(slot, geometryOrObject, name);
      if (r.ok && state.params.topo?.enabled) rebuildTopoFast({ reuseField: true });
      else renderTopoSlots();
      return r;
    },
    geo,
    clearSlotMesh(slot) {
      const r = builder.clearSlotMesh(slot);
      if (r.ok && state.params.topo?.enabled) rebuildTopoFast({ reuseField: true });
      else renderTopoSlots();
      return r;
    },
  };
  return api;
}
