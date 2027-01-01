// FBX import for Ethri / MeshForge. Original MIT code.
// Parsing is done by three.js FBXLoader (MIT, vendored in vendor/FBXLoader.js with fflate, MIT).
// This module turns the parsed file into an engine asset: metres, PBR materials, clean clip names,
// optional in-place root motion and smaller textures. fbxToGLB() converts to the engine's native GLB,
// so an imported FBX goes through the same rig, material and project-save paths as a GLB.
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/FBXLoader.js';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';

export function isFBXBuffer(buf) {
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(64, buf.byteLength)));
  return head.startsWith('Kaydara FBX Binary') || /;\s*FBX\s*\d/.test(head);
}

function texturesOf(root) {
  const set = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const k of ['map', 'normalMap', 'emissiveMap', 'alphaMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'specularMap', 'bumpMap']) if (m?.[k]) set.add(m[k]);
    }
  });
  return [...set];
}

/** FBXLoader starts embedded and external texture loads asynchronously; wait for them (or give up after timeoutMs). */
export async function texturesReady(root, timeoutMs = 15000) {
  const t0 = performance.now();
  const ready = (t) => { const im = t.image; return !!im && ((im.width > 0 && (im.complete !== false)) || im instanceof ImageBitmap); };
  while (performance.now() - t0 < timeoutMs) {
    if (texturesOf(root).every(ready)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

function shrinkTexture(tex, max, mime) {
  const im = tex.image;
  if (!im || !(im.width > 0)) return;
  const k = Math.min(1, max / Math.max(im.width, im.height));
  if (k < 1 || mime) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    tex.image = c; tex.needsUpdate = true;
  }
  if (mime) tex.userData.mimeType = mime;
}

function toStandard(m) {
  if (!m || m.isMeshStandardMaterial) return m;
  const shin = Number.isFinite(m.shininess) ? m.shininess : 30;
  const out = new THREE.MeshStandardMaterial({
    name: m.name, color: m.color ? m.color.clone() : 0xffffff, map: m.map || null, normalMap: m.normalMap || null,
    emissive: m.emissive ? m.emissive.clone() : 0x000000, emissiveMap: m.emissiveMap || null, alphaMap: m.alphaMap || null,
    transparent: !!m.transparent, opacity: m.opacity ?? 1, side: m.side, vertexColors: !!m.vertexColors,
    roughness: Math.min(1, Math.max(0.25, 1 - Math.sqrt(shin / 100) * 0.6)), metalness: 0,
  });
  if (m.normalScale) out.normalScale.copy(m.normalScale);
  if (out.map) out.map.colorSpace = THREE.SRGBColorSpace;
  return out;
}

/**
 * Parse an FBX file into an engine-ready object.
 * @param {ArrayBuffer} buf
 * @param {{ name?: string, path?: string, unitScale?: number|'auto', maxTextureSize?: number, textureMime?: string,
 *           inPlace?: boolean, clipName?: string, keepPhong?: boolean }} [opts]
 * @returns {Promise<{ root: any, animations: any[], stats: object }>}
 */
export async function parseFBX(buf, opts = {}) {
  const t0 = performance.now();
  const root = new FBXLoader().parse(buf, opts.path || '');
  root.name = opts.name || root.name || 'FBX';
  const texturesLoaded = await texturesReady(root);
  // Clips: drop empty takes (FBX files often carry a zero-length "Take 001"), name the rest.
  let clips = (root.animations || []).filter((c) => c.tracks.length && c.duration > 1e-3);
  const base = opts.clipName || opts.name || 'clip';
  clips.forEach((c, i) => { if (!c.name || c.name === 'mixamo.com' || /^Take \d+$/.test(c.name)) c.name = clips.length > 1 ? base + '_' + (i + 1) : base; });
  if (opts.inPlace) clips.forEach(makeInPlace);
  root.animations = clips;
  // Units: FBX from DCC tools is usually centimetres. 'auto' treats anything taller than 10 units as cm.
  const box = new THREE.Box3().setFromObject(root);
  const h = box.max.y - box.min.y;
  const scale = opts.unitScale === undefined || opts.unitScale === 'auto' ? (h > 10 ? 0.01 : 1) : +opts.unitScale;
  root.scale.multiplyScalar(scale);
  let tris = 0, skinned = 0, bones = 0, meshes = 0;
  const mats = new Map();
  root.traverse((o) => {
    if (o.isBone) bones++;
    if (!o.isMesh) return;
    meshes++; if (o.isSkinnedMesh) { skinned++; o.frustumCulled = false; }
    o.castShadow = true; o.receiveShadow = true;
    const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    if (!opts.keepPhong) {
      const conv = (m) => { if (!mats.has(m)) mats.set(m, toStandard(m)); return mats.get(m); };
      o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
    }
  });
  if (opts.maxTextureSize || opts.textureMime) for (const t of texturesOf(root)) shrinkTexture(t, opts.maxTextureSize || 8192, opts.textureMime);
  const stats = { ms: Math.round(performance.now() - t0), meshes, skinned, bones, triangles: tris, unitScale: scale, heightM: +(h * scale).toFixed(3),
    clips: clips.map((c) => ({ name: c.name, duration: +c.duration.toFixed(3), tracks: c.tracks.length })), materials: mats.size, texturesLoaded };
  return { root, animations: clips, stats };
}

/** Animation-only import: the clips of an FBX, for a rig that is already loaded (same bone names). */
export async function clipsFromFBX(buf, opts = {}) {
  const root = new FBXLoader().parse(buf, '');
  let clips = (root.animations || []).filter((c) => c.tracks.length && c.duration > 1e-3);
  clips.forEach((c, i) => { c.name = opts.name ? (clips.length > 1 ? opts.name + '_' + (i + 1) : opts.name) : c.name; });
  if (opts.inPlace) clips.forEach(makeInPlace);
  // Dispose the duplicate mesh data an animation FBX usually carries.
  root.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); } });
  return clips;
}

/** Keep vertical root motion, remove horizontal travel from the hips track (the character controller moves the actor). */
export function makeInPlace(clip) {
  for (const t of clip.tracks) {
    if (!/hips\.position$/i.test(t.name)) continue;
    const v = t.values, x0 = v[0], z0 = v[2];
    for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; }
  }
  return clip;
}

/** Convert an FBX buffer into the engine's native GLB (mesh, skeleton, weights, clips, materials, textures). */
export async function fbxToGLB(buf, opts = {}) {
  const { root, animations, stats } = await parseFBX(buf, opts);
  const extra = opts.extraClips || [];
  const glb = await new GLTFExporter().parseAsync(root, { binary: true, animations: [...animations, ...extra], onlyVisible: false });
  return { glb, stats };
}
