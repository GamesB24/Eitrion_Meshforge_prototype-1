// Content browser: imported meshes, category guess, drag payload. Original MIT code.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { classifyAsset } from './catalog.js';
import { meshesFromOBJ } from './objmtl.js';

const assets = [];
const extras = [];
const extraBuckets = new Map();
const listeners = new Set();
const activators = new Set();
let seq = 1;
let onCommand = null;
const CATS = ['building', 'tree', 'prop', 'character'];
const EXTRA_LABELS = { program: 'Programmable', dynamic: 'Dynamic', blueprint: 'Blueprints', script: 'Scripts', level: 'Level' };

export function setBrowserExtras(list, source = 'default') {
  extraBuckets.set(source, Array.isArray(list) ? list.slice() : []);
  extras.splice(0, extras.length, ...[...extraBuckets.values()].flat());
  emit();
}
export function onAssetActivate(fn) { activators.add(fn); return () => activators.delete(fn); }
export function onAssetCommand(fn) { onCommand = fn; }

function emit() { for (const fn of listeners) fn(assets); }

export function onAssets(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function listAssets() { return assets.slice(); }
export function assetById(id) { return assets.find((a) => a.id === id) || extras.find((a) => a.id === id) || null; }

export function readDropId(dt) {
  if (!dt) return '';
  const custom = dt.getData('application/x-meshforge-asset');
  if (custom) return custom;
  const text = dt.getData('text/plain') || '';
  return text.startsWith('mf-asset:') ? text.slice('mf-asset:'.length) : '';
}

function boundsOf(parts) {
  const box = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  const s = box.getSize(new THREE.Vector3());
  return { x: s.x, y: s.y, z: s.z, rigged: false };
}

function remember(name, parts, rigged = false) {
  const size = boundsOf(parts); size.rigged = rigged;
  const category = classifyAsset(name, size);
  const rec = { id: 'asset_' + (seq++), name, category, parts, size };
  assets.push(rec); emit(); return rec;
}

function partsFromObject(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const geo = o.geometry.clone();
    geo.applyMatrix4(o.matrixWorld);
    const mat = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : (o.material ? o.material.clone() : new THREE.MeshStandardMaterial({ color: 0xcccccc }));
    parts.push({ geometry: geo, material: mat });
  });
  return parts;
}

export function normalizeParts(parts, target = 1) {
  const box = new THREE.Box3();
  parts.forEach((p) => { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); });
  const size = box.getSize(new THREE.Vector3());
  const s = target / Math.max(size.x, size.y, size.z, 1e-6);
  const c = box.getCenter(new THREE.Vector3());
  return parts.map((p) => {
    const g = p.geometry.clone();
    g.translate(-c.x, -box.min.y, -c.z).scale(s, s, s);
    return { geometry: g, material: p.material };
  });
}

export function objectFromAsset(asset) {
  const parts = asset.parts || [];
  if (parts.length === 1) {
    const mesh = new THREE.Mesh(parts[0].geometry.clone(), cloneMat(parts[0].material));
    mesh.name = asset.name;
    return mesh;
  }
  const g = new THREE.Group(); g.name = asset.name;
  for (const p of parts) {
    const mesh = new THREE.Mesh(p.geometry.clone(), cloneMat(p.material));
    mesh.name = asset.name;
    g.add(mesh);
  }
  return g;
}
function cloneMat(m) {
  if (Array.isArray(m)) return m.map((x) => x.clone());
  return m ? m.clone() : new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6 });
}

export function importObject(name, root, rigged = false, rigGlb = null) {
  const parts = partsFromObject(root);
  if (!parts.length) return null;
  const rec = remember(name, parts, rigged);
  // Rigged imports keep their source GLB so the skeleton, skin weights and morph targets survive
  // Content Browser placement and project save/reopen (parts alone are baked, unskinned meshes).
  if (rigged && rigGlb) rec.rigGlb = rigGlb;
  return rec;
}

// Content Browser hooks (v16). Records stay in the same `assets` list the landscape panel reads.
export function addAssetRecord(rec) { assets.push(rec); seq++; emit(); return rec; }
export function removeAssetRecord(id) { const i = assets.findIndex((a) => a.id === id); if (i >= 0) assets.splice(i, 1); emit(); return i >= 0; }
export function notifyAssets() { emit(); }
export function nextAssetId() { return 'asset_' + (seq++); }

export async function importFile(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  if (/\.obj$/i.test(file.name)) {
    const text = await file.text();
    const meshes = await meshesFromOBJ(text, '');
    if (!meshes.length) throw new Error('OBJ has no faces');
    const g = new THREE.Group(); meshes.forEach((m) => g.add(m));
    return importObject(name, g, false);
  }
  if (/\.fbx$/i.test(file.name)) {
    const { parseFBX, fbxToGLB } = await import('./fbx_import.js');
    const buf = await file.arrayBuffer();
    const { root } = await parseFBX(buf.slice(0), { name, maxTextureSize: 2048 });
    const rigged = hasSkin(root);
    let rigGlb = null;
    // Rigged FBX: keep the engine's GLB conversion (skeleton, weights, clips) so placement keeps the rig.
    if (rigged) { try { const out = await fbxToGLB(buf.slice(0), { name, maxTextureSize: 2048 }); rigGlb = out.glb instanceof ArrayBuffer ? out.glb : out.glb.buffer.slice(out.glb.byteOffset, out.glb.byteOffset + out.glb.byteLength); } catch (err) { console.warn('Rigged FBX: could not keep the skeleton', err); } }
    return importObject(name, root, rigged, rigGlb);
  }
  const buf = await file.arrayBuffer();
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf.slice(0), '', res, rej));
  const rigged = !!gltf.scene && hasSkin(gltf.scene);
  // Rigged GLB: keep the source bytes so the skeleton survives Content Browser placement and save/reopen.
  return importObject(name, gltf.scene, rigged, rigged ? buf.slice(0) : null);
}
function hasSkin(root) { let yes = false; root.traverse((o) => { if (o.isSkinnedMesh) yes = true; }); return yes; }

export function mountBrowser(host) {
  host.classList.add('content-browser');
  const draw = () => {
    host.replaceChildren();
    const title = document.createElement('div'); title.className = 'hint0'; title.textContent = 'Content — drag a mesh onto a slot. Double-click a mesh for collision, or a blueprint or shader to edit it.';
    host.appendChild(title);
    if (!assets.length) {
      const empty = document.createElement('div'); empty.className = 'hint0'; empty.textContent = 'No assets yet. Drop a GLB, glTF or OBJ here.';
      host.appendChild(empty);
    }
    const paint = (a, meshDrag) => {
      const row = document.createElement('div');
      row.className = 'asset-row'; row.draggable = true; row.dataset.id = a.id; row.textContent = a.name;
      row.title = a.title || a.category;
      row.addEventListener('dragstart', (e) => {
        if (a.materialId) {
          e.dataTransfer.setData('text/x-mf-material', a.materialId);
          e.dataTransfer.setData('text/plain', 'mf-material:' + a.materialId);
        }
        if (meshDrag) {
          e.dataTransfer.setData('application/x-meshforge-asset', a.id);
          e.dataTransfer.setData('text/plain', 'mf-asset:' + a.id);
        }
        e.dataTransfer.effectAllowed = 'copy';
      });
      row.addEventListener('dblclick', (e) => { e.preventDefault(); for (const fn of activators) fn(a); });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault(); e.stopPropagation();
        onCommand?.(a, e);
      });
      host.appendChild(row);
    };
    for (const cat of CATS) {
      const rows = assets.filter((a) => a.category === cat);
      if (!rows.length) continue;
      const h = document.createElement('b'); h.textContent = cat.charAt(0).toUpperCase() + cat.slice(1);
      host.appendChild(h);
      for (const a of rows) paint(a, true);
    }
    const groups = [...new Set(extras.map((a) => a.category))];
    for (const cat of groups) {
      const rows = extras.filter((a) => a.category === cat);
      const h = document.createElement('b'); h.textContent = EXTRA_LABELS[cat] || cat;
      host.appendChild(h);
      for (const a of rows) paint(a, !a.materialId);
    }
  };
  host.addEventListener('dragover', (e) => { e.preventDefault(); host.classList.add('over'); });
  host.addEventListener('dragleave', () => host.classList.remove('over'));
  host.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation(); host.classList.remove('over');
    const files = [...(e.dataTransfer.files || [])].filter((f) => /\.(glb|gltf|obj)$/i.test(f.name));
    for (const f of files) { try { await importFile(f); } catch (err) { console.warn(err); } }
  });
  onAssets(draw); draw();
  return { draw };
}
