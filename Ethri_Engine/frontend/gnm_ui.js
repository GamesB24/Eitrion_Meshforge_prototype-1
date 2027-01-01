// GNM Character (Demo): Google GNM v4 Body (88-joint rig) and Head (4-joint rig) in the Generate tab.
// Original MIT code. Model weights: Google GNM v4, Copyright 2026 Google LLC, Apache-2.0.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { cloneRig } from './rig.js';
import { assetById } from './content.js';

const $ = (id) => document.getElementById(id);
const status = (m) => { const el = $('progMsg'); if (el) el.textContent = m; };

const panel = document.createElement('details');
panel.id = 'gnmPanel'; panel.open = true; panel.hidden = true;
panel.innerHTML = `<summary>GNM Character (Demo) · Google GNM v4</summary>
  <div class="hint0">Parametric human, CPU-only NumPy. Weights: Google GNM v4 (Apache-2.0). Demo phase: generate a rigged character, save it to the Content Browser, add it to the level.</div>
  <div class="row"><span>Variant</span><select id="gnmVariant"><option value="body">GNM Body (88 joints)</option><option value="head">GNM Head (4 joints)</option></select></div>
  <div class="row"><span>Identity</span><select id="gnmIdentity"><option value="neutral">Neutral</option><option value="tall_athletic">Athletic</option><option value="compact">Compact</option><option value="broad">Broad</option><option value="slender">Slender</option><option value="random">Randomize</option></select></div>
  <div class="row"><span>Seed</span><input id="gnmSeed" type="number" min="0" step="1" value="0" style="width:70px"><button class="btn" id="gnmDice" title="New random seed">🎲</button></div>
  <div class="row"><span>Height</span><input id="gnmHeight" type="range" min="-1" max="1" step="0.05" value="0"><b id="gnmHeightV">0.00</b></div>
  <div class="row"><span>Build</span><input id="gnmBuild" type="range" min="-1" max="1" step="0.05" value="0"><b id="gnmBuildV">0.00</b></div>
  <div class="row"><span>Face variation</span><input id="gnmFace" type="range" min="0" max="1" step="0.05" value="0"><b id="gnmFaceV">0.00</b></div>
  <div class="row"><span>Expression</span><select id="gnmExpression"><option value="neutral">Neutral</option><option value="smile">Smile</option><option value="jaw_open">Jaw Open</option><option value="surprised">Surprised</option><option value="happy">Happy</option><option value="focused">Focused</option></select></div>
  <div class="row"><span>Intensity</span><input id="gnmIntensity" type="range" min="0" max="1.5" step="0.05" value="1"><b id="gnmIntensityV">1.00</b></div>
  <label class="row chk"><input id="gnmMorphs" type="checkbox" checked> Include facial morph targets</label>
  <button id="gnmGenerate" class="primary">Generate Character</button>
  <div class="hint0" id="gnmStats">No GNM character generated yet.</div>
  <div class="row" id="gnmActions" hidden><button class="btn" id="gnmSave">Save to Content Browser</button><button class="btn" id="gnmLevel">Add Rigged to Level</button><button class="btn" id="gnmRig">Open in Rig Panel</button></div>
  <div class="row" id="gnmMorphRow" hidden><span>Morph</span><select id="gnmMorphSel"></select><input id="gnmMorphW" type="range" min="0" max="1.5" step="0.05" value="0"></div>
  <div class="hint0" id="gnmSaved"></div>`;
const props = document.querySelector('.props');
const genBtn = $('go');
props.insertBefore(panel, genBtn);

for (const [id, out] of [['gnmHeight', 'gnmHeightV'], ['gnmBuild', 'gnmBuildV'], ['gnmFace', 'gnmFaceV'], ['gnmIntensity', 'gnmIntensityV']]) {
  $(id).oninput = () => { $(out).textContent = (+$(id).value).toFixed(2); };
}
$('gnmDice').onclick = () => { $('gnmSeed').value = String(Math.floor(Math.random() * 100000)); };

// Engine selector: add the GNM entries next to TripoSR (the list is filled from /api/config).
const engineSel = $('engine');
function ensureEngineOptions() {
  if (!engineSel) return;
  if (!engineSel.querySelector('option[value="gnm_body"]')) {
    engineSel.insertAdjacentHTML('beforeend', '<option value="gnm_body">GNM Body (88-joint rig) · Demo</option><option value="gnm_head">GNM Head (4-joint rig) · Demo</option>');
  }
  syncEngine();
}
function isGnmEngine() { return !!engineSel && /^gnm_/.test(engineSel.value); }
function syncEngine() {
  const on = isGnmEngine();
  panel.hidden = !on;
  if (on) $('gnmVariant').value = engineSel.value === 'gnm_head' ? 'head' : 'body';
  if (genBtn) genBtn.hidden = on;
}
engineSel?.addEventListener('change', syncEngine);
if (engineSel) new MutationObserver(() => ensureEngineOptions()).observe(engineSel, { childList: true });
ensureEngineOptions();
$('gnmVariant').onchange = () => { if (engineSel && isGnmEngine()) engineSel.value = 'gnm_' + $('gnmVariant').value; };


// Base-position bounds in world space (Box3.setFromObject also expands by morph-target deltas, which would lift the feet).
function baseBounds(node) {
  node.updateMatrixWorld(true);
  const box = new THREE.Box3(), v = new THREE.Vector3();
  node.traverse((o) => {
    if (!o.isMesh || o.userData.isOverlay) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); if (o.isSkinnedMesh && o.applyBoneTransform) o.applyBoneTransform(i, v); o.localToWorld(v); box.expandByPoint(v); }
  });
  return box;
}

const state = { last: null, node: null, savedAssetId: null, buffer: null };

function uiOptions() {
  return {
    variant: $('gnmVariant').value,
    identityPreset: $('gnmIdentity').value,
    expressionPreset: $('gnmExpression').value,
    seed: +$('gnmSeed').value || 0,
    height: +$('gnmHeight').value || 0,
    build: +$('gnmBuild').value || 0,
    faceVariation: +$('gnmFace').value || 0,
    expressionStrength: +$('gnmIntensity').value,
    includeRig: true,
    includeMorphs: $('gnmMorphs').checked,
  };
}

async function requestGenerate(opts) {
  const r = await fetch('/api/gnm/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.detail || ('GNM generation failed (HTTP ' + r.status + ')'));
  return j;
}

function skinnedMeshes(root) { const out = []; root?.traverse((o) => { if (o.isSkinnedMesh) out.push(o); }); return out; }

function keepRealScale(node) {
  // Generated meshes are normalised to 1.4 units; a GNM character keeps its real metre scale, feet on y = 0.
  node.scale.set(1, 1, 1); node.updateMatrixWorld(true);
  const box = baseBounds(node);
  node.position.y -= box.min.y;
  node.updateMatrixWorld(true);
}

function frameNode(node, close) {
  const cam = window.__meshforge?.camera, controls = window.__meshforge?.controls;
  if (!cam || !controls) return;
  const s = new THREE.Box3().setFromObject(node).getBoundingSphere(new THREE.Sphere());
  const dir = new THREE.Vector3(0.25, 0.08, 1).normalize();
  controls.target.copy(s.center);
  if (close) controls.target.set(s.center.x, s.center.y + s.radius * 0.15, s.center.z);
  cam.position.copy(controls.target).addScaledVector(dir, s.radius * (close ? 2.2 : 3.2));
  controls.update();
}

function describeNode(node) {
  const sk = skinnedMeshes(node);
  const bones = new Set(); sk.forEach((m) => m.skeleton.bones.forEach((b) => bones.add(b)));
  const box = new THREE.Box3().setFromObject(node); const size = box.getSize(new THREE.Vector3());
  let nan = false, verts = 0;
  for (const m of sk) { const p = m.geometry.attributes.position; verts += p.count; for (let i = 0; i < p.array.length; i++) if (!Number.isFinite(p.array[i])) { nan = true; break; } }
  const morphs = sk[0]?.morphTargetDictionary ? Object.keys(sk[0].morphTargetDictionary) : [];
  return { skinnedMeshes: sk.length, bones: bones.size, boneNames: [...bones].map((b) => b.name), morphTargets: morphs, vertices: verts,
    height: +size.y.toFixed(4), minY: +box.min.y.toFixed(4), worldScale: +node.getWorldScale(new THREE.Vector3()).y.toFixed(4), hasNaN: nan,
    morphInfluences: sk[0]?.morphTargetInfluences ? [...sk[0].morphTargetInfluences] : [] };
}

async function generateGnmCharacter(opts = {}) {
  const o = { ...uiOptions(), ...opts };
  status('Generating GNM ' + o.variant + ' character…');
  const t0 = performance.now();
  const j = await requestGenerate(o);
  const buf = await (await fetch(j.glb_url)).arrayBuffer();
  state.last = j; state.buffer = buf; state.savedAssetId = null;
  let node = null;
  if (o.loadIntoViewport !== false) {
    node = await window.MeshForge.loadGLB(buf);
    node.userData.gnmVariant = j.variant; node.userData.gnmJob = j.job_id;
    node.traverse((c) => { c.userData.gnmVariant = j.variant; });
    keepRealScale(node);
    state.node = node;
    frameNode(node, j.variant === 'head');
  }
  const info = node ? describeNode(node) : null;
  const st = j.stats;
  $('gnmStats').textContent = `GNM ${j.variant === 'body' ? 'Body' : 'Head'}: ${st.vertices.toLocaleString()} verts · ${st.triangles.toLocaleString()} tris · ${st.joints} joints · ${st.morphTargets} morphs · ${st.heightMetres} m · ${st.genMs} ms`;
  $('gnmActions').hidden = false;
  fillMorphSelect(node);
  $('gnmSaved').textContent = '';
  status(`GNM ${j.variant} character generated in ${st.genMs} ms (${Math.round(performance.now() - t0)} ms including load).`);
  return { ok: true, variant: j.variant, glbUrl: j.glb_url, jobId: j.job_id, filename: j.filename, stats: st, viewport: info, savedAssetId: null, license: j.license };
}

function fillMorphSelect(node) {
  const sk = node ? skinnedMeshes(node)[0] : null;
  const names = sk?.morphTargetDictionary ? Object.keys(sk.morphTargetDictionary) : [];
  $('gnmMorphRow').hidden = !names.length;
  $('gnmMorphSel').innerHTML = names.map((n) => `<option>${n}</option>`).join('');
  $('gnmMorphW').value = '0';
}
function setMorph(name, w) {
  const node = state.node; if (!node) return null;
  for (const m of skinnedMeshes(node)) { const i = m.morphTargetDictionary?.[name]; if (i !== undefined) m.morphTargetInfluences[i] = w; }
  return describeNode(node).morphInfluences;
}
$('gnmMorphSel').onchange = () => { const m = skinnedMeshes(state.node || new THREE.Group())[0]; const i = m?.morphTargetDictionary?.[$('gnmMorphSel').value]; $('gnmMorphW').value = String(i !== undefined ? m.morphTargetInfluences[i] : 0); };
$('gnmMorphW').oninput = () => setMorph($('gnmMorphSel').value, +$('gnmMorphW').value);

async function saveToContentBrowser(name) {
  if (!state.buffer || !state.last) throw new Error('Generate a GNM character first');
  const cb = window.MeshForge.contentBrowser;
  const base = name || `GNM_${state.last.variant === 'body' ? 'Body' : 'Head'}_${state.last.job_id.slice(0, 6)}`;
  const rec = await cb.registerRiggedGlb(base, state.buffer, 'content');
  if (!rec) throw new Error('Could not register the GNM character');
  state.savedAssetId = rec.id;
  cb.openFolder('content');
  $('gnmSaved').textContent = `Saved Content/${rec.name} (rigged: ${rec.rigGlb ? 'skeleton preserved' : 'no rig'})`;
  return { ok: true, assetId: rec.id, name: rec.name, folder: rec.folder, rigged: !!rec.rigGlb };
}

async function addRiggedToLevel() {
  if (!state.buffer || !state.last) throw new Error('Generate a GNM character first');
  if (!state.savedAssetId) await saveToContentBrowser();
  const asset = assetById(state.savedAssetId);
  // placeAsset keeps the skeleton for rigged records (asset.rigGlb).
  const node = await window.__meshforge.placeAsset(asset);
  if (node) {
    node.scale.set(1, 1, 1); node.updateMatrixWorld(true);
    node.position.y -= baseBounds(node).min.y; node.updateMatrixWorld(true);
    window.__mfAfterGLB?.(window.__meshforge.model);
  }
  const info = node ? describeNode(node) : null;
  status(`Added rigged GNM character to the level (${info?.bones ?? 0} bones).`);
  return { ok: !!node, assetId: state.savedAssetId, node: node?.name || null, info };
}

function openRigPanel() {
  const model = window.__meshforge?.model;
  const rig = window.__meshforge?.rig;
  if (model && rig) rig.attach(model);
  const p = $('rigPanel');
  if (p) { p.hidden = false; p.open = true; p.scrollIntoView({ block: 'nearest' }); }
  return window.MeshForge.rig?.info?.() || null;
}

$('gnmGenerate').onclick = () => generateGnmCharacter({}).catch((e) => { status(e.message); $('gnmStats').textContent = e.message; });
$('gnmSave').onclick = () => saveToContentBrowser().catch((e) => status(e.message));
$('gnmLevel').onclick = () => addRiggedToLevel().catch((e) => status(e.message));
$('gnmRig').onclick = () => openRigPanel();

window.MeshForge = window.MeshForge || {};
Object.assign(window.MeshForge, {
  async getGnmStatus() { const r = await fetch('/api/gnm/status'); return r.json(); },
  async generateGnmCharacter(opts = {}) {
    if (opts.variant && engineSel) { engineSel.value = 'gnm_' + (opts.variant === 'head' ? 'head' : 'body'); ensureEngineOptions(); syncEngine(); }
    const res = await generateGnmCharacter(opts);
    if (opts.saveToContentBrowser) { const s = await saveToContentBrowser(opts.name); res.savedAssetId = s.assetId; }
    if (opts.addToLevel) res.level = await addRiggedToLevel();
    return res;
  },
  saveGnmToContentBrowser: (name) => saveToContentBrowser(name),
  addGnmRiggedToLevel: () => addRiggedToLevel(),
  openGnmRigPanel: () => openRigPanel(),
  setGnmMorph: (name, w) => setMorph(name, w),
  gnmState: () => ({ last: state.last, savedAssetId: state.savedAssetId, node: state.node ? describeNode(state.node) : null }),
});
