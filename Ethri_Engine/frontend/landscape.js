// MeshForge Landscape mode (v4): original three.js (MIT) code, fully client-side.
// Paint a colour map -> height field (base heights + fractal noise + blend) -> region offsets (cliffs, hills,
// plateaus) -> grayscale terrain mesh, flat water plane and rule-based building scatter (InstancedMesh).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';
import { OBJExporter } from 'three/addons/OBJExporter.js';
import { STLExporter } from 'three/addons/STLExporter.js';
import { PLYExporter } from 'three/addons/PLYExporter.js';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import {
  TOPO_DEFAULTS, LANDSCAPE_SLOTS, blendBiome, generateArchipelagoField,
  applyTerracing, colorTopoTerrain, solveTopoStructures,
  createBiomeMaterials, updateBiomeMaterials, defaultTopoModules, normalizeSlotMesh,
} from './landscape_topo.js';
export { TOPO_DEFAULTS, LANDSCAPE_SLOTS } from './landscape_topo.js';

export const MAP = 256;                                   // paint canvas resolution
export const CLASSES = [                                  // index order is stored in project files
  { key: 'sand', name: 'Sand', rgb: [232, 205, 90] },
  { key: 'grass', name: 'Grass', rgb: [96, 176, 72] },
  { key: 'water', name: 'Water', rgb: [60, 120, 220] },
  { key: 'mountain', name: 'Mountain', rgb: [40, 40, 40] },
];
const GRASS = 1;
export const DEFAULTS = () => ({
  seed: 1, size: 20, res: 192,
  base: { sand: 0.25, grass: 0.8, water: -1.2, mountain: 4.5 },
  noiseAmp: 0.5, noiseScale: 4, octaves: 4, blend: 1.0, waterLevel: 0, showWater: true, debugColour: false,
  hmapMin: -1.2, hmapMax: 5,
  scatter: {
    on: true, density: 0.5, spacing: 1.2, maxSlope: 12, onGrass: true, onSand: false, avoidCliff: 0.8, waterMargin: 0.15, tall: 0.2, scaleMin: 0.8, scaleMax: 1.25, rotate: true,
    types: [
      { id: 'house', label: 'House', density: 0.55, count: 12, enabled: true },
      { id: 'tower', label: 'Tower', density: 0.22, count: 4, enabled: true },
      { id: 'cottage', label: 'Cottage', density: 0.35, count: 8, enabled: true },
      { id: 'shed', label: 'Shed', density: 0.2, count: 6, enabled: true },
    ],
  },
  trees: { on: true, count: 28, density: 0.65, scaleMin: 0.75, scaleMax: 1.45, rotJitter: 0.8, area: 0.92, spacing: 1.4 },
  topo: TOPO_DEFAULTS(),
});

// ---------- seeded random + noise ----------
export function rng(seed) { let a = (seed >>> 0) || 1; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function hash2(x, y, s) { let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}
export function fbm(x, y, seed, oct = 4) { let f = 1, amp = 1, sum = 0, norm = 0; for (let o = 0; o < oct; o++) { sum += amp * vnoise(x * f, y * f, seed + o * 1013); norm += amp; f *= 2; amp *= 0.5; } return sum / norm; }

// separable box blur, 3 passes ~ gaussian. r in cells.
function blur(a, n, r, tmp) {
  r = Math.round(r); if (r < 1) return a; tmp ||= new Float32Array(a.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < n; y++) { const o = y * n; let acc = 0; for (let k = -r; k <= r; k++) acc += a[o + Math.min(n - 1, Math.max(0, k))];
      for (let x = 0; x < n; x++) { tmp[o + x] = acc / (2 * r + 1); acc += a[o + Math.min(n - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; } }
    for (let x = 0; x < n; x++) { let acc = 0; for (let k = -r; k <= r; k++) acc += tmp[Math.min(n - 1, Math.max(0, k)) * n + x];
      for (let y = 0; y < n; y++) { a[y * n + x] = acc / (2 * r + 1); acc += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x]; } }
  }
  return a;
}

// rasterise a region (coords in 0..1 map space) into a mask of n*n
const maskCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
function regionMask(reg, n) {
  const c = maskCanvas; c.width = c.height = n; const g = c.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, n, n); g.fillStyle = '#fff'; g.beginPath(); const p = reg.pts;
  if (reg.type === 'rect') g.rect(Math.min(p[0][0], p[1][0]) * n, Math.min(p[0][1], p[1][1]) * n, Math.abs(p[1][0] - p[0][0]) * n, Math.abs(p[1][1] - p[0][1]) * n);
  else if (reg.type === 'circle') g.arc(p[0][0] * n, p[0][1] * n, Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) * n, 0, Math.PI * 2);
  else { p.forEach(([x, y], i) => i ? g.lineTo(x * n, y * n) : g.moveTo(x * n, y * n)); g.closePath(); }
  g.fill(); const d = g.getImageData(0, 0, n, n).data, m = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) m[i] = d[i * 4 + 3] / 255; return m;
}

// ---------- core: height field ----------
// state = { params, paint: Uint8Array(MAP*MAP), hmap: Float32Array(MAP*MAP)|null, regions: [] }
export function computeField(state) {
  const P = state.params, n = P.res + 1, cell = P.size / P.res, F = new Float32Array(n * n), cls = new Uint8Array(n * n);
  const baseOf = CLASSES.map((c) => P.base[c.key]);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const mi = Math.min(MAP - 1, Math.floor(i / (n - 1) * MAP)), mj = Math.min(MAP - 1, Math.floor(j / (n - 1) * MAP)), k = mj * MAP + mi;
    if (state.hmap) { const v = state.hmap[k]; F[j * n + i] = P.hmapMin + v * (P.hmapMax - P.hmapMin); }
    else F[j * n + i] = baseOf[state.paint[k]];
    cls[j * n + i] = state.paint[k];
  }
  const tmp = new Float32Array(n * n);
  blur(F, n, P.blend / cell / 1.7, tmp);
  if (P.noiseAmp > 0) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    // mountains get more noise, water less: keeps beaches calm and peaks rugged
    const c = cls[j * n + i], w = c === 3 ? 2.2 : c === 2 ? 0.4 : 1;
    F[j * n + i] += (fbm(i / (n - 1) * P.noiseScale, j / (n - 1) * P.noiseScale, P.seed, P.octaves) - 0.5) * 2 * P.noiseAmp * w;
  }
  for (const reg of state.regions || []) {
    if (reg.hidden) continue;
    const hard = regionMask(reg, n), m = Float32Array.from(hard);
    if (reg.blend > cell * 0.5) blur(m, n, reg.blend / cell / 1.7, tmp);
    if (reg.plateau) {
      let s = 0, c = 0; for (let i = 0; i < n * n; i++) if (hard[i] > 0.5) { s += F[i]; c++; }
      const top = (c ? s / c : 0) + reg.offset;
      for (let i = 0; i < n * n; i++) F[i] += (top - F[i]) * m[i];
    } else for (let i = 0; i < n * n; i++) F[i] += reg.offset * m[i];
  }
  return { F, cls, n, cell, size: P.size };
}

// ---------- Topography heightfield (base + live sculpt offset + blockHeight terracing) ----------
export function computeTopoField(state) {
  const P = state.params, T = P.topo || TOPO_DEFAULTS();
  const n = P.res + 1, cell = P.size / P.res;
  const biome = blendBiome(T.biomeX, T.biomeY);

  // Ensure base field & sculpt offset arrays match (n * n)
  if (!state.topoBase || state.topoBase.length !== n * n || state._topoSeed !== P.seed || state._topoPreset !== T.preset) {
    state.topoBase = generateArchipelagoField(P.res, P.size, P.seed);
    if (!state.topoOffset || state.topoOffset.length !== n * n) state.topoOffset = new Float32Array(n * n);
    state._topoSeed = P.seed;
    state._topoPreset = T.preset;
  }
  if (!state.topoOffset || state.topoOffset.length !== n * n) {
    state.topoOffset = new Float32Array(n * n);
  }

  const raw = new Float32Array(n * n);
  const base = state.topoBase, off = state.topoOffset;
  for (let i = 0; i < n * n; i++) raw[i] = base[i] + off[i];

  const F = new Float32Array(n * n);
  applyTerracing(raw, F, T.blockHeight, biome.heightBias);
  const cls = new Uint8Array(n * n);
  const sea = +T.seaLevel || 0;
  for (let i = 0; i < n * n; i++) cls[i] = F[i] < sea ? 2 : F[i] < sea + 0.25 ? 0 : F[i] > sea + 2.0 ? 3 : 1;
  return { F, raw, cls, n, cell, size: P.size, biome };
}

export function makeSampler(field) {
  const { F, n, size } = field;
  return (x, z) => {
    const u = Math.min(n - 1.0001, Math.max(0, (x / size + 0.5) * (n - 1))), v = Math.min(n - 1.0001, Math.max(0, (z / size + 0.5) * (n - 1)));
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, a = F[j * n + i], b = F[j * n + i + 1], c = F[(j + 1) * n + i], d = F[(j + 1) * n + i + 1];
    return a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv;
  };
}
function slopeDeg(field, x, z, h) { const s = makeSamplerCached(field); const dx = (s(x + h, z) - s(x - h, z)) / (2 * h), dz = (s(x, z + h) - s(x, z - h)) / (2 * h); return Math.atan(Math.hypot(dx, dz)) * 180 / Math.PI; }
const samplerCache = new WeakMap(); function makeSamplerCached(f) { let s = samplerCache.get(f); if (!s) { s = makeSampler(f); samplerCache.set(f, s); } return s; }

// ---------- building scatter (jittered grid, seeded) ----------
function typeList(S) {
  if (Array.isArray(S.types) && S.types.length) return S.types.filter((t) => t && t.enabled !== false && t.id);
  return [
    { id: 'house', label: 'House', density: Math.max(0, S.density * (1 - (S.tall || 0))), count: 0 },
    { id: 'tower', label: 'Tower', density: Math.max(0, S.density * (S.tall || 0)), count: 0 },
  ];
}
function spotOk(state, field, sh, x, z, S) {
  const P = state.params;
  const u = Math.min(MAP - 1, Math.floor((x / P.size + 0.5) * MAP)), v = Math.min(MAP - 1, Math.floor((z / P.size + 0.5) * MAP)), c = state.paint[v * MAP + u];
  if (!((c === GRASS && S.onGrass) || (c === 0 && S.onSand))) return false;
  const h = sh(x, z); if (h < P.waterLevel + S.waterMargin) return false;
  if (slopeDeg(field, x, z, 0.25) > S.maxSlope) return false;
  if (S.avoidCliff > 0) for (let a = 0; a < 6; a++) { const ax = x + Math.cos(a) * S.avoidCliff, az = z + Math.sin(a) * S.avoidCliff; if (Math.abs(sh(ax, az) - h) > S.avoidCliff * 0.9) return false; }
  return true;
}
export function scatter(state, field) {
  const P = state.params, S = P.scatter, out = []; if (!S.on) return out;
  const sh = makeSamplerCached(field), half = P.size / 2, sp = Math.max(0.3, S.spacing), cells = Math.floor(P.size / sp);
  const types = typeList(S);
  types.forEach((t, ti) => {
    const density = Math.max(0, Math.min(1, t.density ?? S.density ?? 0));
    const cap = t.count > 0 ? t.count : Infinity;
    if (density <= 0 || cap <= 0) return;
    const r = rng(P.seed * 7919 + 17 + ti * 997);
    let placed = 0;
    for (let gy = 0; gy < cells && placed < cap; gy++) for (let gx = 0; gx < cells && placed < cap; gx++) {
      const roll = r(), jx = r(), jz = r(), rot = r(), sc = r();
      if (roll > density) continue;
      const x = -half + (gx + 0.15 + jx * 0.7) * sp, z = -half + (gy + 0.15 + jz * 0.7) * sp;
      if (!spotOk(state, field, sh, x, z, S)) continue;
      const s = S.scaleMin + sc * (S.scaleMax - S.scaleMin), fp = 0.35 * s;
      const h = sh(x, z);
      const y = Math.min(h, sh(x - fp, z - fp), sh(x + fp, z - fp), sh(x - fp, z + fp), sh(x + fp, z + fp));
      out.push({ type: t.id, label: t.label || t.id, x, y, z, rot: S.rotate ? rot * Math.PI * 2 : 0, scale: s });
      placed++;
    }
  });
  return out;
}
export function scatterTrees(state, field) {
  const P = state.params, T = P.trees || {}, out = []; if (!T.on) return out;
  const sh = makeSamplerCached(field), half = P.size / 2, sp = Math.max(0.4, T.spacing || 1.4), cells = Math.floor(P.size / sp);
  const area = Math.min(1, Math.max(0.05, T.area ?? 0.92));
  const cap = T.count > 0 ? T.count : Infinity;
  const density = Math.max(0, Math.min(1, T.density ?? 0.6));
  const r = rng(P.seed * 104729 + 91);
  const S = P.scatter;
  let placed = 0;
  for (let gy = 0; gy < cells && placed < cap; gy++) for (let gx = 0; gx < cells && placed < cap; gx++) {
    const roll = r(), jx = r(), jz = r(), rot = r(), sc = r();
    if (roll > density) continue;
    const x = -half + (gx + 0.15 + jx * 0.7) * sp, z = -half + (gy + 0.15 + jz * 0.7) * sp;
    if (Math.hypot(x, z) > half * area) continue;
    if (!spotOk(state, field, sh, x, z, { ...S, avoidCliff: Math.max(S.avoidCliff || 0, 0.4) })) continue;
    const smin = T.scaleMin ?? 0.75, smax = T.scaleMax ?? 1.45;
    const h = sh(x, z);
    out.push({ type: 'tree', x, y: h, z, rot: (T.rotJitter ?? 1) * rot * Math.PI * 2, scale: smin + sc * (smax - smin) });
    placed++;
  }
  return out;
}

// ---------- module geometry ----------
function roofGeo() { const g = (function () { const x = 0.38, z = 0.48, h = 0.32, p = [-x, 0, z, x, 0, z, 0, h, z, x, 0, -z, -x, 0, -z, 0, h, -z, -x, 0, -z, -x, 0, z, 0, h, z, -x, 0, -z, 0, h, z, 0, h, -z, x, 0, z, x, 0, -z, 0, h, -z, x, 0, z, 0, h, -z, 0, h, z];
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); geo.computeVertexNormals(); return geo; })(); g.translate(0, 0.5, 0); return g; }
function stripGeo(g) { g = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k); if (!g.attributes.normal) g.computeVertexNormals(); return g; }
function part(geometry, material) { return { geometry, material: material || null }; }
export function defaultModules() {
  const body = new THREE.BoxGeometry(0.7, 0.5, 0.9); body.translate(0, 0.25, 0);
  const tower = new THREE.BoxGeometry(0.6, 2.2, 0.6); tower.translate(0, 1.1, 0);
  const cottage = new THREE.BoxGeometry(0.95, 0.38, 0.72); cottage.translate(0, 0.19, 0);
  const shed = new THREE.BoxGeometry(1.15, 0.32, 0.62); shed.translate(0, 0.16, 0);
  const trunk = new THREE.CylinderGeometry(0.05, 0.08, 0.45, 6); trunk.translate(0, 0.22, 0);
  const crown = new THREE.ConeGeometry(0.32, 0.72, 7); crown.translate(0, 0.78, 0);
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.9 });
  const leaf = new THREE.MeshStandardMaterial({ color: 0x2f7d3a, roughness: 0.85 });
  return {
    house: [part(stripGeo(body)), part(stripGeo(roofGeo()))],
    tower: [part(stripGeo(tower))],
    cottage: [part(stripGeo(cottage)), part(stripGeo(roofGeo()))],
    shed: [part(stripGeo(shed))],
    tree: [part(stripGeo(trunk), wood), part(stripGeo(crown), leaf)],
  };
}
function asParts(list) {
  return (list || []).map((item) => (item && item.isBufferGeometry ? part(item) : item)).filter((item) => item && item.geometry);
}
const BUILD_MAT = new THREE.MeshStandardMaterial({ color: 0xb4b4b4, roughness: 0.85, flatShading: true, side: THREE.DoubleSide });
const TERRAIN_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
const TERRAIN_FLAT_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, flatShading: true, side: THREE.DoubleSide });
const WATER_MAT = new THREE.MeshStandardMaterial({ color: 0x3a78d0, transparent: true, opacity: 0.55, roughness: 0.2, depthWrite: false, side: THREE.DoubleSide });

// Stylised palette: one colour per painted class, a cliff colour on steep faces, and a light height tint.
// params.palette = { sand: '#d9925a', grass: '#7fbf4d', water: '#3a78d0', mountain: '#e8c48c', cliff: '#9a5a36', tint: 0.12 }
const _pc = { r: 0, g: 0, b: 0 };
function hexRgb(h, out) { const n = typeof h === 'number' ? h : parseInt(String(h || '#888888').replace('#', ''), 16); out.r = ((n >> 16) & 255) / 255; out.g = ((n >> 8) & 255) / 255; out.b = (n & 255) / 255; return out; }
function paletteColours(P, field, geo, lo, span) {
  const pal = P.palette, col = geo.attributes.color.array, nor = geo.attributes.normal.array, n = field.n;
  const cols = CLASSES.map((c) => { const o = { r: 0, g: 0, b: 0 }; return pal[c.key] != null ? hexRgb(pal[c.key], o) : (o.r = c.rgb[0] / 255, o.g = c.rgb[1] / 255, o.b = c.rgb[2] / 255, o); });
  const cliff = pal.cliff != null ? hexRgb(pal.cliff, { r: 0, g: 0, b: 0 }) : null;
  const steep = Number.isFinite(+pal.cliffNormalY) ? +pal.cliffNormalY : 0.72, tint = Number.isFinite(+pal.tint) ? +pal.tint : 0.12;
  for (let i = 0; i < n * n; i++) {
    const c = cliff && nor[i * 3 + 1] < steep ? cliff : cols[field.cls[i]] || _pc;
    const k = 1 - tint + 2 * tint * (field.F[i] - lo) / span;
    col[i * 3] = Math.min(1, c.r * k); col[i * 3 + 1] = Math.min(1, c.g * k); col[i * 3 + 2] = Math.min(1, c.b * k);
  }
  geo.attributes.color.needsUpdate = true;
}

// Paint class shapes straight into the 256x256 class map (no canvas, so it also runs headless).
// shapes: [{ cls: 'grass'|0..3, type: 'rect'|'circle'|'poly', pts: [[u,v],...] }] in 0..1 map space (u = x, v = z).
export function paintShapes(paint, shapes = [], fill) {
  const idx = (c) => (Number.isInteger(c) ? c : CLASSES.findIndex((k) => k.key === c));
  if (fill != null) { const f = idx(fill); if (f < 0) return { ok: false, error: 'Unknown class ' + fill }; paint.fill(f); }
  let painted = 0;
  for (const sh of shapes) {
    const c = idx(sh.cls); if (c < 0) return { ok: false, error: 'Unknown class ' + sh.cls };
    const p = sh.pts || []; if (!p.length) continue;
    let inside;
    if (sh.type === 'circle') { const r = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]); inside = (u, v) => Math.hypot(u - p[0][0], v - p[0][1]) <= r; }
    else if (sh.type === 'poly') inside = (u, v) => { let a = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { if ((p[i][1] > v) !== (p[j][1] > v) && u < (p[j][0] - p[i][0]) * (v - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) a = !a; } return a; };
    else { const x0 = Math.min(p[0][0], p[1][0]), x1 = Math.max(p[0][0], p[1][0]), y0 = Math.min(p[0][1], p[1][1]), y1 = Math.max(p[0][1], p[1][1]); inside = (u, v) => u >= x0 && u <= x1 && v >= y0 && v <= y1; }
    for (let j = 0; j < MAP; j++) for (let i = 0; i < MAP; i++) if (inside((i + 0.5) / MAP, (j + 0.5) / MAP)) { paint[j * MAP + i] = c; painted++; }
  }
  return { ok: true, painted };
}

// ---------- builder: owns meshes, reuses buffers ----------
export function createBuilder() {
  const group = new THREE.Group(); group.name = 'Landscape';
  let terrain = null, water = null, inst = [], treeInst = [], modules = defaultModules(), last = null;
  const topoMats = createBiomeMaterials();
  const topoDefaults = defaultTopoModules(topoMats);
  const slotOverrides = {}; // slotId -> { parts, name }
  const topoPool = new Map(); // slotId -> { partsRef, meshes: InstancedMesh[] }
  let topoActiveMeshes = [];
  let topoLast = null;
  // ---------- chunked terrain with distance LOD ----------
  // The terrain is a grid of chunks (2x2 small worlds, 4x4 = 16 chunks from 800 m up, 8x8 = 64 chunks from 3 km).
  // Each chunk owns 3 LOD levels (full, half, quarter grid step) and downward skirts on its border so neighbouring
  // chunks drawn at different LODs never show cracks. Chunk meshes are named 'Terrain' for ground-height lookups.
  let chunkInfo = { chunks: 0, grid: 0, lodLevels: 3, lodCounts: [0, 0, 0], triangles: 0 };
  function chunkGridFor(size) { return size >= 3000 ? 8 : size >= 800 ? 4 : 2; }
  function chunkGeometry(field, i0, i1, j0, j1, step, size, colourOf, skirt) {
    const n = field.n, cell = size / (n - 1);
    const is = []; for (let i = i0; i < i1; i += step) is.push(i); is.push(i1);
    const js = []; for (let j = j0; j < j1; j += step) js.push(j); js.push(j1);
    const W = is.length, Hh = js.length;
    const pos = [], col = [], idx = [], grid = [];
    const put = (i, j, dy) => {
      pos.push(-size / 2 + i * cell, field.F[j * n + i] - dy, -size / 2 + j * cell);
      const c = colourOf(i, j); col.push(c[0], c[1], c[2]); grid.push(j * n + i);
      return pos.length / 3 - 1;
    };
    for (const j of js) for (const i of is) put(i, j, 0);
    for (let b = 0; b < Hh - 1; b++) for (let a = 0; a < W - 1; a++) {
      const k = b * W + a;
      idx.push(k, k + W, k + 1, k + 1, k + W, k + W + 1);
    }
    const surfIdx = idx.length;
    const skirtEdge = (edge) => {
      const top = edge.map(([a, b]) => put(is[a], js[b], 0.6));   // start just below the surface so skirt tops never z-fight with the terrain edge
      const bot = edge.map(([a, b]) => put(is[a], js[b], skirt));
      for (let e = 0; e < edge.length - 1; e++) idx.push(top[e], bot[e], top[e + 1], top[e + 1], bot[e], bot[e + 1]);
    };
    if (skirt > 0.61) skirtEdge(is.map((_, a) => [a, 0]));
    if (skirt > 0.61) skirtEdge(is.map((_, a) => [a, Hh - 1]));
    if (skirt > 0.61) skirtEdge(js.map((_, b) => [0, b]));
    if (skirt > 0.61) skirtEdge(js.map((_, b) => [W - 1, b]));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    // normals from the surface triangles only, so skirt faces never darken chunk borders
    g.setIndex(idx.slice(0, surfIdx)); g.computeVertexNormals();
    g.setIndex(idx);
    { const na = g.attributes.normal.array; const surfVerts = pos.length / 3 - (grid.length - pos.length / 3);
      for (let v = surfIdx >= 0 ? (W * Hh) : 0; v < pos.length / 3; v++) { na[v * 3] = 0; na[v * 3 + 1] = 1; na[v * 3 + 2] = 0; } }
    g.userData.grid = grid;
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
  function disposeTerrain() {
    if (!terrain) return;
    group.remove(terrain);
    terrain.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    terrain = null;
  }
  function buildTerrain(state, field) {
    const P = state.params, n = field.n, res = n - 1;
    let G = chunkGridFor(P.size);
    while (G > 1 && res % G !== 0) G--;
    const key = `${res}|${P.size}|${G}`;
    if (!terrain || terrain.userData.key !== key) {
      disposeTerrain();
      terrain = new THREE.Group(); terrain.name = 'Terrain Chunks'; terrain.userData = { key, res: P.res, size: P.size, chunks: G };
      group.add(terrain);
    }
    const mat = P.palette?.flat ? TERRAIN_FLAT_MAT : TERRAIN_MAT;
    const F = field.F;
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < F.length; i++) { lo = Math.min(lo, F[i]); hi = Math.max(hi, F[i]); }
    const span = Math.max(1e-3, hi - lo);
    const colourOf = (i, j) => {
      const k = j * n + i;
      if (P.debugColour) { const c = CLASSES[field.cls[k]].rgb; return [c[0] / 255, c[1] / 255, c[2] / 255]; }
      const g = 0.32 + 0.38 * (F[k] - lo) / span; return [g, g, g];
    };
    const per = res / G, chunkSize = P.size / G, skirt = 0;
    // rebuild chunk contents (cheap compared with the field itself)
    for (const c of [...terrain.children]) { terrain.remove(c); c.traverse((o) => { if (o.isMesh) o.geometry.dispose(); }); }
    for (let cz = 0; cz < G; cz++) for (let cx = 0; cx < G; cx++) {
      const lod = new THREE.LOD(); lod.name = `Terrain Chunk ${cx},${cz}`;
      const i0 = cx * per, i1 = (cx + 1) * per, j0 = cz * per, j1 = (cz + 1) * per;
      // Keep chunk geometry in world coordinates (LOD stays at the origin) so shared edges match exactly.
      lod.userData.centre = [-P.size / 2 + (cx + 0.5) * chunkSize, -P.size / 2 + (cz + 0.5) * chunkSize];
      lod.autoUpdate = false;
      [1, 2, 4].forEach((step, level) => {
        const g = chunkGeometry(field, i0, i1, j0, j1, Math.max(1, Math.min(step, per)), P.size, colourOf, skirt);
        const m = new THREE.Mesh(g, mat); m.name = 'Terrain'; m.userData = { chunk: [cx, cz], lod: level };
        const dist = level === 0 ? 0 : level === 1 ? chunkSize * 6.0 : chunkSize * 14.0;
        lod.addLevel(m, dist);
      });
      terrain.add(lod);
    }
    terrain.userData.chunkSize = chunkSize;
    if (P.palette && !P.debugColour) forEachTerrainGeometry((geo) => paletteColoursMapped(P, field, geo, lo, span));
    updateChunkInfo();
  }
  function forEachTerrainGeometry(fn, level = null) {
    if (!terrain) return;
    terrain.traverse((o) => { if (o.isMesh && o.name === 'Terrain' && (level == null || o.userData.lod === level)) fn(o.geometry, o); });
  }
  // paletteColours indexes vertices by grid position; chunk vertices carry their grid index instead.
  function paletteColoursMapped(P, field, geo, lo, span) {
    const pal = P.palette, col = geo.attributes.color.array, nor = geo.attributes.normal.array, grid = geo.userData.grid;
    const cols = CLASSES.map((c) => { const o = { r: 0, g: 0, b: 0 }; return pal[c.key] != null ? hexRgb(pal[c.key], o) : (o.r = c.rgb[0] / 255, o.g = c.rgb[1] / 255, o.b = c.rgb[2] / 255, o); });
    const cliff = pal.cliff != null ? hexRgb(pal.cliff, { r: 0, g: 0, b: 0 }) : null;
    const steep = Number.isFinite(+pal.cliffNormalY) ? +pal.cliffNormalY : 0.72, tint = Number.isFinite(+pal.tint) ? +pal.tint : 0.12;
    for (let v = 0; v < grid.length; v++) {
      const i = grid[v];
      const c = cliff && nor[v * 3 + 1] < steep ? cliff : cols[field.cls[i]] || cols[0];
      const k = 1 - tint + 2 * tint * (field.F[i] - lo) / span;
      col[v * 3] = Math.min(1, c.r * k); col[v * 3 + 1] = Math.min(1, c.g * k); col[v * 3 + 2] = Math.min(1, c.b * k);
    }
    geo.attributes.color.needsUpdate = true;
  }
  function updateChunkInfo() {
    if (!terrain) return chunkInfo;
    const counts = [0, 0, 0]; let tris = 0;
    for (const lod of terrain.children) {
      const lvl = lod.isLOD ? lod.getCurrentLevel() : 0;
      counts[Math.min(2, Math.max(0, lvl))]++;
      const m = lod.isLOD ? lod.levels[lod.getCurrentLevel()]?.object : lod;
      if (m?.geometry?.index) tris += m.geometry.index.count / 3;
    }
    chunkInfo = { chunks: terrain.children.length, grid: terrain.userData.chunks, lodLevels: 3, lodCounts: counts, triangles: tris, chunkSizeM: terrain.userData.chunkSize };
    return chunkInfo;
  }
  // Export / send-to-scene: bake the highest LOD of every chunk into one Terrain mesh.
  function updateTerrainLOD(camera) {
    if (!terrain || !camera) return;
    const cp = camera.position;
    for (const lod of terrain.children) {
      if (!lod.isLOD || !lod.userData.centre) continue;
      const d = Math.hypot(cp.x - lod.userData.centre[0], cp.z - lod.userData.centre[1]);
      let lvl = 0;
      for (let i = 1; i < lod.levels.length; i++) if (d >= lod.levels[i].distance) lvl = i;
      lod.levels.forEach((l, i) => { l.object.visible = i === lvl; });
      lod._currentLevel = lvl;
    }
  }
  function bakedTerrain(material) {
    if (!terrain) return null;
    const geos = [];
    for (const lod of terrain.children) {
      const m = lod.levels ? lod.levels[0].object : lod;
      const g = m.geometry.clone(); g.applyMatrix4(new THREE.Matrix4().makeTranslation(lod.position.x, lod.position.y, lod.position.z));
      geos.push(g);
    }
    const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
    const t = new THREE.Mesh(merged, material); t.name = 'Terrain';
    return t;
  }

  function buildWater(state, biome) {
    const P = state.params, T = P.topo;
    if (!water) { water = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), WATER_MAT.clone()); water.name = 'Water'; water.renderOrder = 2; group.add(water); }
    water.scale.set(P.size, 1, P.size);
    if (T?.enabled && biome) {
      water.position.y = +T.seaLevel || 0;
      water.visible = P.showWater !== false;
      water.material.color.setRGB(biome.water[0], biome.water[1], biome.water[2]);
      water.material.opacity = biome.waterOpacity ?? 0.62;
    } else {
      water.position.y = P.waterLevel;
      water.visible = P.showWater;
      water.material.color.setHex(0x3a78d0);
      water.material.opacity = 0.55;
    }
  }
  function clearTopoPool() {
    for (const entry of topoPool.values()) {
      for (const m of entry.meshes) { m.visible = false; m.count = 0; }
    }
    topoActiveMeshes = [];
  }
  function disposeSlotPool(slotId) {
    const entry = topoPool.get(slotId);
    if (!entry) return;
    for (const m of entry.meshes) { group.remove(m); m.dispose(); }
    topoPool.delete(slotId);
  }
  const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0), _pos = new THREE.Vector3(), _scl = new THREE.Vector3();
  function buildTopoStructures(solved, biome) {
    updateBiomeMaterials(topoMats, biome);
    const bySlot = new Map();
    for (const d of solved.descriptors) {
      let arr = bySlot.get(d.slot);
      if (!arr) { arr = []; bySlot.set(d.slot, arr); }
      arr.push(d);
    }
    topoActiveMeshes = [];
    for (const slotDef of LANDSCAPE_SLOTS) {
      const slot = slotDef.id;
      const items = bySlot.get(slot) || [];
      const parts = slotOverrides[slot]?.parts || topoDefaults[slot] || [];
      let entry = topoPool.get(slot);
      const capNeeded = items.length;
      const needsAlloc = !entry || entry.partsRef !== parts || (capNeeded > 0 && entry.cap < capNeeded);
      if (needsAlloc) {
        if (entry) disposeSlotPool(slot);
        if (capNeeded > 0 && parts.length) {
          const cap = Math.max(capNeeded, Math.min(2048, Math.ceil(capNeeded * 1.4) + 16));
          const meshes = parts.map((p, pi) => {
            const im = new THREE.InstancedMesh(p.geometry, p.material || BUILD_MAT, cap);
            im.name = slot;
            im.userData.part = pi;
            im.userData.mfType = slot;
            im.userData.isTopo = true;
            im.frustumCulled = false;
            group.add(im);
            return im;
          });
          entry = { partsRef: parts, cap, meshes };
          topoPool.set(slot, entry);
        } else {
          entry = null;
        }
      }
      if (!entry) continue;
      if (items.length === 0) {
        for (const im of entry.meshes) { im.visible = false; im.count = 0; }
        continue;
      }
      for (const im of entry.meshes) {
        im.count = items.length;
        im.visible = true;
        for (let i = 0; i < items.length; i++) {
          const d = items[i];
          _pos.set(d.x, d.y, d.z);
          _q.setFromAxisAngle(_up, d.yaw);
          _scl.set(d.sx, d.sy, d.sz);
          _m4.compose(_pos, _q, _scl);
          im.setMatrixAt(i, _m4);
        }
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
        topoActiveMeshes.push(im);
      }
    }
  }
  function setSlotMesh(slotId, geometryOrObject, name = 'custom') {
    if (!LANDSCAPE_SLOTS.some((s) => s.id === slotId)) return { ok: false, error: 'Unknown slot: ' + slotId };
    if (!geometryOrObject) return clearSlotMesh(slotId);
    const parts = normalizeSlotMesh(geometryOrObject, BUILD_MAT);
    if (!parts || !parts.length) return { ok: false, error: 'No valid mesh geometry provided' };
    slotOverrides[slotId] = { parts, name: String(name || 'custom') };
    disposeSlotPool(slotId);
    return { ok: true, slot: slotId, name: slotOverrides[slotId].name, parts: parts.length };
  }
  function clearSlotMesh(slotId) {
    if (!LANDSCAPE_SLOTS.some((s) => s.id === slotId)) return { ok: false, error: 'Unknown slot: ' + slotId };
    delete slotOverrides[slotId];
    disposeSlotPool(slotId);
    return { ok: true, slot: slotId, cleared: true };
  }
  function listSlots() {
    return LANDSCAPE_SLOTS.map((s) => ({
      ...s,
      override: slotOverrides[s.id]?.name || null,
      count: topoLast?.counts?.[s.id] || 0,
    }));
  }
  function buildBucket(list, bucket) {
    for (const m of bucket) { group.remove(m); m.dispose(); } bucket.length = 0;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const types = [...new Set(list.map((b) => b.type))];
    for (const type of types) {
      const items = list.filter((b) => b.type === type); if (!items.length) continue;
      const parts = asParts(modules[type] || defaultModules()[type] || []);
      parts.forEach((part, pi) => {
        const mat = part.material ? part.material : BUILD_MAT;
        const im = new THREE.InstancedMesh(part.geometry, mat, items.length);
        im.name = type;
        im.userData.part = pi;
        im.userData.mfType = type;
        items.forEach((b, i) => { q.setFromAxisAngle(up, b.rot); m4.compose(new THREE.Vector3(b.x, b.y, b.z), q, new THREE.Vector3(b.scale, b.scale, b.scale)); im.setMatrixAt(i, m4); });
        im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); group.add(im); bucket.push(im);
      });
    }
  }
  function buildTopo(state, opts = {}) {
    const T = state.params.topo || TOPO_DEFAULTS();
    // Hide legacy paint-map buckets when Topography mode is active
    for (const m of inst) { group.remove(m); m.dispose(); } inst.length = 0;
    for (const m of treeInst) { group.remove(m); m.dispose(); } treeInst.length = 0;

    const field = (opts.reuseField && last?.field && last.field.n === state.params.res + 1) ? last.field : computeTopoField(state);
    const biome = blendBiome(T.biomeX, T.biomeY);
    field.biome = biome;
    if (!opts.structuresOnly) {
      buildTerrain(state, field);
      forEachTerrainGeometry((geo) => {
        const grid = geo.userData.grid, cnt = geo.attributes.position.count;
        const proxy = { attributes: { color: { array: new Float32Array(field.n * field.n * 3) }, normal: { array: new Float32Array(field.n * field.n * 3) } } };
        for (let v = 0; v < cnt; v++) { const gi = grid[v]; for (let k = 0; k < 3; k++) proxy.attributes.normal.array[gi * 3 + k] = geo.attributes.normal.array[v * 3 + k]; }
        colorTopoTerrain(proxy, field, T, biome);
        const col = geo.attributes.color.array;
        for (let v = 0; v < cnt; v++) { const gi = grid[v]; for (let k = 0; k < 3; k++) col[v * 3 + k] = proxy.attributes.color.array[gi * 3 + k]; }
        geo.attributes.color.needsUpdate = true;
      });
    }
    buildWater(state, biome);
    const solved = solveTopoStructures(field, T, biome, state.params.seed);
    buildTopoStructures(solved, biome);
    topoLast = solved;
    last = { field, buildings: solved.descriptors.filter((d) => d.slot !== 'tree'), trees: solved.descriptors.filter((d) => d.slot === 'tree'), topo: solved, biome, sampleHeight: makeSampler(field) };
    return last;
  }
  function build(state) {
    if (state.params.topo?.enabled) return buildTopo(state);
    clearTopoPool();
    topoLast = null;
    const field = computeField(state), buildings = scatter(state, field), trees = scatterTrees(state, field);
    buildTerrain(state, field); buildWater(state); buildBucket(buildings, inst); buildBucket(trees, treeInst);
    last = { field, buildings, trees, sampleHeight: makeSampler(field) }; return last;
  }
  function setModules(mods) {
    if (!mods || !Object.keys(mods).length) { modules = defaultModules(); return; }
    const next = { ...modules };
    for (const [k, v] of Object.entries(mods)) next[k] = v == null ? defaultModules()[k] : asParts(v);
    modules = next;
  }
  function setTypeMesh(type, parts) { setModules({ [type]: parts }); }
  // flatten everything into plain meshes for OBJ/STL/PLY/GLB export
  function exportGroup({ buildings = true, water: withWater = true } = {}) {
    const g = new THREE.Group(); g.name = 'MeshForgeLandscape';
    if (terrain) { const t = bakedTerrain(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })); if (t) g.add(t); }
    if (withWater && water?.visible) { const w = new THREE.Mesh(water.geometry.clone().scale(water.scale.x, 1, water.scale.z).translate(0, water.position.y, 0), WATER_MAT.clone()); w.name = 'Water'; g.add(w); }
    const bBucket = topoActiveMeshes.length ? topoActiveMeshes.filter((m) => m.userData.mfType !== 'tree') : inst;
    const tBucket = topoActiveMeshes.length ? topoActiveMeshes.filter((m) => m.userData.mfType === 'tree') : treeInst;
    if (buildings && bBucket.length) g.add(mergedByType(bBucket, 'Buildings'));
    if (tBucket.length) g.add(mergedByType(tBucket, 'Trees'));
    addGeoBlockout(g);
    return g;
  }
  function mergedByType(bucket, folderName) {
    const folder = new THREE.Group(); folder.name = folderName;
    const byType = new Map();
    for (const im of bucket) {
      const key = im.userData.mfType || im.name;
      if (!byType.has(key)) byType.set(key, []);
      byType.get(key).push(im);
    }
    const m4 = new THREE.Matrix4();
    for (const [type, meshes] of byType) {
      const geos = [], mats = [];
      meshes.forEach((im) => {
        for (let i = 0; i < im.count; i++) {
          im.getMatrixAt(i, m4);
          let g = im.geometry.clone().applyMatrix4(m4);
          if (g.index) g = g.toNonIndexed();
          geos.push(g); mats.push(im.material);
        }
      });
      const keys = geos.map((g) => new Set(Object.keys(g.attributes)));
      const common = [...keys[0]].filter((k) => keys.every((s) => s.has(k)));
      geos.forEach((g) => { for (const k of Object.keys(g.attributes)) if (!common.includes(k)) g.deleteAttribute(k); });
      const merged = mergeGeometries(geos, true);
      if (!merged) continue;
      const uniq = [];
      const matIndex = mats.map((m) => { let i = uniq.indexOf(m); if (i < 0) { i = uniq.length; uniq.push(m); } return i; });
      // mergeGeometries(useGroups) already groups by input mesh. Remap to unique materials.
      if (merged.groups && merged.groups.length === matIndex.length) merged.groups.forEach((gr, i) => { gr.materialIndex = matIndex[i]; });
      const mesh = new THREE.Mesh(merged, uniq.length > 1 ? uniq.map((m) => (m.clone ? m.clone() : m)) : (uniq[0]?.clone ? uniq[0].clone() : BUILD_MAT.clone()));
      mesh.name = type.charAt(0).toUpperCase() + type.slice(1);
      mesh.userData.source = 'landscape';
      mesh.userData.mfType = type;
      folder.add(mesh);
    }
    return folder;
  }
  // Landscape > Terrain, Water, Buildings (one mesh per type), Trees. Not one mesh per house.
  function addGeoBlockout(g) {
    const geo = group.getObjectByName('Geo Blockout');
    if (!geo) return;
    const c = geo.clone(true);
    c.traverse((o) => { if (o.isMesh && o.material) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
    g.add(c);
  }
  function hierarchy() {
    const g = new THREE.Group(); g.name = 'Landscape';
    if (terrain) { const mat = terrain.children[0]?.levels?.[0]?.object?.material || TERRAIN_MAT; const t = bakedTerrain(mat.clone()); if (t) g.add(t); }
    if (water?.visible) { const w = new THREE.Mesh(water.geometry.clone(), water.material.clone()); w.name = 'Water'; w.scale.copy(water.scale); w.position.copy(water.position); g.add(w); }
    const bBucket = topoActiveMeshes.length ? topoActiveMeshes.filter((m) => m.userData.mfType !== 'tree') : inst;
    const tBucket = topoActiveMeshes.length ? topoActiveMeshes.filter((m) => m.userData.mfType === 'tree') : treeInst;
    if (bBucket.length) g.add(mergedByType(bBucket, 'Buildings'));
    if (tBucket.length) g.add(mergedByType(tBucket, 'Trees'));
    addGeoBlockout(g);
    return g;
  }
  return { group, build, buildTopo, setModules, setTypeMesh, setSlotMesh, clearSlotMesh, listSlots, exportGroup, hierarchy, get terrain() { return terrain; }, chunkStats: () => updateChunkInfo(), updateTerrainLOD, get last() { return last; }, get topoLast() { return topoLast; }, get modules() { return modules; } };
}

// ---------- random painted map ----------
export function randomPaint(seed, opts = {}) {
  const paint = new Uint8Array(MAP * MAP), f = opts.scale ?? 3, water = opts.water ?? 0.36, sand = water + (opts.beach ?? 0.05), mount = opts.mountain ?? 0.66;
  for (let j = 0; j < MAP; j++) for (let i = 0; i < MAP; i++) {
    const e = fbm(i / MAP * f, j / MAP * f, seed * 31 + 5, 5);
    paint[j * MAP + i] = e < water ? 2 : e < sand ? 0 : e > mount ? 3 : 1;
  }
  return paint;
}
export function randomRegions(seed, count = 2) {
  const r = rng(seed * 104729 + 3), out = [];
  for (let k = 0; k < count; k++) {
    const cx = 0.2 + r() * 0.6, cy = 0.2 + r() * 0.6, rad = 0.06 + r() * 0.1, cliff = r() < 0.5;
    out.push({ name: cliff ? `Cliff ${k + 1}` : `Hill ${k + 1}`, type: r() < 0.5 ? 'circle' : 'rect', pts: [[cx, cy], [cx + rad, cy + rad * (0.6 + r() * 0.6)]], offset: +(1.5 + r() * 3).toFixed(1), blend: cliff ? 0.05 : +(1 + r() * 2).toFixed(1), plateau: cliff });
  }
  return out;
}
