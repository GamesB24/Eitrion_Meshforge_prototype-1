// MeshForge / Ethri Topography-inspired Reactive Landscape Kernel (Milestone 1).
// Original MIT-compatible code.
//
// JS-FIRST / WASM-READY ARCHITECTURE:
// The terrain heightfield, terracing, live sculpting, and reactive modular structure solver
// operate on flat typed arrays (Float32Array heightfield -> packed Float32Array transforms +
// Uint8Array slot IDs) with zero Three.js dependency inside the solver kernel, cleanly modeled
// to port straight into rust/ethri-kernels (WASM) in a later step without changing the UI or
// renderer integration. (This file is pure JS; it is not compiled WASM.)

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';


// ---------- Optional Rust/WASM backend loader (matches rust/ethri-kernels/src/topo.rs ABI) ----------
let _wasmTopo = null;
let _wasmTried = false;
export function getTopoBackend() { return _wasmTopo ? 'wasm' : 'js'; }
export async function initTopoWasm() {
  if (_wasmTried) return _wasmTopo;
  _wasmTried = true;
  try {
    const mod = await import('../wasm/ethri_kernels/ethri_kernels.js');
    if (typeof mod.default === 'function') {
      const url = new URL('../wasm/ethri_kernels/ethri_kernels_bg.wasm', import.meta.url);
      await mod.default(url);
    }
    if (typeof mod.topo_solve_structures === 'function' && typeof mod.topo_terrace_height === 'function') {
      _wasmTopo = mod;
    }
  } catch {
    _wasmTopo = null;
  }
  return _wasmTopo;
}
if (typeof window !== 'undefined') initTopoWasm();

// ---------- defaults & biome definitions ----------
export function TOPO_DEFAULTS() {
  return {
    enabled: false,
    biomeX: 0.85,          // 0 = west (Canyon / Dunes), 1 = east (Alpine / Delta)
    biomeY: 0.12,          // 0 = north (Canyon / Alpine), 1 = south (Dunes / Delta)
    seaLevel: 0.35,        // live water plane height (metres)
    blockHeight: 0.45,     // 0 = smooth terrain, >0 = terraced elevation steps (metres)
    lifeMode: 'villages',  // 'forests' | 'villages' | 'both'
    brushSize: 2.2,        // sculpt radius in metres
    buildStrength: 0.65,   // sculpt raise strength
    cutStrength: 0.65,     // sculpt cut/carve strength
    softness: 0.55,        // 0 = hard flat-top brush, 1 = soft bell falloff
    sculptMode: 'off',     // 'off' | 'build' | 'cut' | 'smooth' | 'flatten' | 'island'
    preset: 'archipelago',
    showStructures: true,
  };
}

// 4 corner biomes for the 2D blend pad:
//   (0,0) Canyon  ----  Alpine (1,0)
//     |                    |
//   (0,1) Dunes   ----  Delta  (1,1)
export const BIOMES = {
  canyon: {
    key: 'canyon', name: 'Canyon',
    seabed:  [0.42, 0.30, 0.23],
    shore:   [0.84, 0.64, 0.43],
    lowland: [0.80, 0.46, 0.27],
    upland:  [0.86, 0.60, 0.35],
    cliff:   [0.54, 0.23, 0.14],
    peak:    [0.91, 0.74, 0.54],
    water:   [0.18, 0.49, 0.50], waterOpacity: 0.62,
    wall:    [0.89, 0.77, 0.63],
    roof:    [0.72, 0.29, 0.17],
    timber:  [0.49, 0.30, 0.17],
    stone:   [0.64, 0.40, 0.28],
    foliage: [0.43, 0.49, 0.23],
    rockSlopeDeg: 32,
    strataAmp: 0.15,
    coniferRatio: 0.15,
    heightBias: 1.18,
  },
  alpine: {
    key: 'alpine', name: 'Alpine',
    seabed:  [0.21, 0.31, 0.35],
    shore:   [0.73, 0.67, 0.54],
    lowland: [0.35, 0.61, 0.27],
    upland:  [0.26, 0.48, 0.22],
    cliff:   [0.36, 0.38, 0.42],
    peak:    [0.92, 0.94, 0.97],
    water:   [0.18, 0.45, 0.74], waterOpacity: 0.62,
    wall:    [0.87, 0.84, 0.78],
    roof:    [0.52, 0.22, 0.18],
    timber:  [0.42, 0.28, 0.17],
    stone:   [0.50, 0.52, 0.55],
    foliage: [0.15, 0.39, 0.20],
    rockSlopeDeg: 34,
    strataAmp: 0.05,
    coniferRatio: 0.90,
    heightBias: 1.12,
  },
  dunes: {
    key: 'dunes', name: 'Dunes',
    seabed:  [0.55, 0.45, 0.29],
    shore:   [0.91, 0.79, 0.51],
    lowland: [0.87, 0.71, 0.39],
    upland:  [0.82, 0.62, 0.31],
    cliff:   [0.64, 0.46, 0.27],
    peak:    [0.94, 0.84, 0.60],
    water:   [0.17, 0.59, 0.63], waterOpacity: 0.58,
    wall:    [0.93, 0.86, 0.74],
    roof:    [0.77, 0.49, 0.23],
    timber:  [0.56, 0.38, 0.21],
    stone:   [0.74, 0.61, 0.42],
    foliage: [0.36, 0.53, 0.24],
    rockSlopeDeg: 38,
    strataAmp: 0.08,
    coniferRatio: 0.05,
    heightBias: 0.88,
  },
  delta: {
    key: 'delta', name: 'Delta',
    seabed:  [0.17, 0.30, 0.27],
    shore:   [0.62, 0.58, 0.41],
    lowland: [0.30, 0.50, 0.25],
    upland:  [0.23, 0.40, 0.21],
    cliff:   [0.31, 0.35, 0.30],
    peak:    [0.48, 0.60, 0.38],
    water:   [0.12, 0.56, 0.49], waterOpacity: 0.66,
    wall:    [0.81, 0.78, 0.69],
    roof:    [0.32, 0.40, 0.34],
    timber:  [0.36, 0.26, 0.17],
    stone:   [0.44, 0.47, 0.42],
    foliage: [0.19, 0.45, 0.25],
    rockSlopeDeg: 34,
    strataAmp: 0.04,
    coniferRatio: 0.22,
    heightBias: 0.82,
  },
};

export function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

export function weightsToPad(w = {}) {
  const c = Math.max(0, +w.canyon || 0);
  const a = Math.max(0, +w.alpine || 0);
  const d = Math.max(0, +w.dunes || 0);
  const l = Math.max(0, +w.delta || 0);
  const sum = c + a + d + l;
  if (sum <= 1e-6) return { x: 0.5, y: 0.5 };
  return { x: clamp01((a + l) / sum), y: clamp01((d + l) / sum) };
}

export function blendBiome(bx, by) {
  const x = clamp01(+bx || 0), y = clamp01(+by || 0);
  const wc = (1 - x) * (1 - y);
  const wa = x * (1 - y);
  const wd = (1 - x) * y;
  const wl = x * y;
  const C = BIOMES.canyon, A = BIOMES.alpine, D = BIOMES.dunes, L = BIOMES.delta;
  const mix1 = (k) => C[k] * wc + A[k] * wa + D[k] * wd + L[k] * wl;
  const mix3 = (k) => [
    C[k][0] * wc + A[k][0] * wa + D[k][0] * wd + L[k][0] * wl,
    C[k][1] * wc + A[k][1] * wa + D[k][1] * wd + L[k][1] * wl,
    C[k][2] * wc + A[k][2] * wa + D[k][2] * wd + L[k][2] * wl,
  ];
  return {
    x, y,
    weights: { canyon: wc, alpine: wa, dunes: wd, delta: wl },
    seabed: mix3('seabed'),
    shore: mix3('shore'),
    lowland: mix3('lowland'),
    upland: mix3('upland'),
    cliff: mix3('cliff'),
    peak: mix3('peak'),
    water: mix3('water'),
    waterOpacity: mix1('waterOpacity'),
    wall: mix3('wall'),
    roof: mix3('roof'),
    timber: mix3('timber'),
    stone: mix3('stone'),
    foliage: mix3('foliage'),
    rockSlopeDeg: mix1('rockSlopeDeg'),
    strataAmp: mix1('strataAmp'),
    coniferRatio: mix1('coniferRatio'),
    heightBias: mix1('heightBias'),
  };
}

// ---------- deterministic hash & noise (self-contained for WASM parity) ----------
function hash2(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}
function fbm2(x, y, seed, oct = 4) {
  let f = 1, amp = 1, sum = 0, norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += amp * vnoise(x * f, y * f, seed + o * 1013);
    norm += amp; f *= 2; amp *= 0.5;
  }
  return sum / norm;
}

// ---------- showcase archipelago generator ----------
// Produces a rich multi-island archipelago with shallow coastal shelves (for stilt houses & docks),
// multi-tiered cliffs/terraces (for retaining walls & staircases when sea level drops), and
// narrow water channels between opposing dry ledges (for auto-spanning bridges).
export function generateArchipelagoField(res, size, seed = 1) {
  const n = res + 1;
  const F = new Float32Array(n * n);
  const s = (seed | 0) || 1;
  const ang = ((s * 2654435761) >>> 0) / 4294967296 * Math.PI * 2;
  const ca = Math.cos(ang * 0.25), sa = Math.sin(ang * 0.25);

  const smoothGauss = (dx, dz, rx, rz) => Math.exp(-((dx * dx) / (rx * rx) + (dz * dz) / (rz * rz)));

  for (let j = 0; j < n; j++) {
    const vz = (j / (n - 1) - 0.5) * 2; // -1..+1
    for (let i = 0; i < n; i++) {
      const vx = (i / (n - 1) - 0.5) * 2; // -1..+1
      // Gentle seed rotation for variety while preserving showcase composition
      const rx = vx * ca - vz * sa;
      const rz = vx * sa + vz * ca;

      // 3 distinct land masses with terraced peaks + coastal shelves
      const mainWest = 3.55 * smoothGauss(rx + 0.34, rz + 0.14, 0.44, 0.48);
      const eastPeak = 2.75 * smoothGauss(rx - 0.42, rz + 0.08, 0.34, 0.40);
      const southIsle = 2.25 * smoothGauss(rx + 0.04, rz - 0.50, 0.36, 0.28);
      const northSpur = 1.65 * smoothGauss(rx - 0.16, rz + 0.54, 0.26, 0.24);
      // Coastal shoal shelf around bays so stilt houses & docks thrive
      const shelf = 0.85 * smoothGauss(rx + 0.05, rz + 0.02, 0.78, 0.72);

      let h = -1.35 + Math.max(mainWest, eastPeak, southIsle, northSpur) + shelf * 0.42;

      // Carve 2 clean narrow navigable channels between the islands so bridges auto-span!
      const ch1Dist = Math.abs((rx - 0.06) + 0.08 * Math.sin(rz * 4.2));
      const ch1Mask = Math.exp(-(ch1Dist * ch1Dist) / (0.11 * 0.11)) * Math.exp(-((rz + 0.06) * (rz + 0.06)) / (0.55 * 0.55));
      const ch2Dist = Math.abs((rz - 0.24) + 0.07 * Math.cos(rx * 4.5));
      const ch2Mask = Math.exp(-(ch2Dist * ch2Dist) / (0.105 * 0.105)) * Math.exp(-((rx + 0.12) * (rx + 0.12)) / (0.48 * 0.48));
      h -= Math.max(ch1Mask, ch2Mask) * 2.15;

      // Edge falloff into open sea
      const edge = Math.hypot(vx, vz);
      if (edge > 0.78) h -= (edge - 0.78) * 3.8;

      // Organic multi-octave noise
      const n1 = (fbm2(vx * 2.6 + 5.1, vz * 2.6 + 3.7, s * 31 + 7, 4) - 0.5) * 0.95;
      const n2 = (fbm2(vx * 6.2 + 11.3, vz * 6.2 + 9.4, s * 97 + 13, 3) - 0.5) * 0.25;
      F[j * n + i] = h + n1 + n2;
    }
  }
  return F;
}

// ---------- terracing (Block height) ----------
// Smoothly quantizes elevation into crisp flat-topped terraces with steep cliff risers.
export function applyTerracing(rawF, outF, blockHeight, heightBias = 1.0) {
  const len = rawF.length;
  const bh = Math.max(0, +blockHeight || 0);
  if (bh <= 0.015) {
    for (let i = 0; i < len; i++) outF[i] = rawF[i] * heightBias;
    return outF;
  }
  const inv = 1 / bh;
  for (let i = 0; i < len; i++) {
    const h = rawF[i] * heightBias;
    const u = h * inv;
    const fl = Math.floor(u);
    const f = u - fl;
    // Crisp flat terrace top (f in [0..0.32] & [0.68..1]), steep riser in [0.32..0.68]
    let t;
    if (f < 0.32) t = 0;
    else if (f > 0.68) t = 1;
    else {
      const s = (f - 0.32) / 0.36;
      t = s * s * (3 - 2 * s);
    }
    outF[i] = (fl + t) * bh;
  }
  return outF;
}

// ---------- live sculpt kernel (operates directly on Float32Array topoOffset) ----------
export function sculptHeightOffset(offsetArr, baseArr, n, size, wx, wz, opts = {}) {
  const mode = opts.mode || 'build';
  if (mode === 'off') return false;
  const radius = Math.max(0.25, +opts.radius || 2.2);
  const strength = Math.max(0.02, +opts.strength || 0.65);
  const softness = clamp01(opts.softness ?? 0.55);
  const half = size * 0.5;
  const cell = size / (n - 1);

  const cx = (wx + half) / cell;
  const cz = (wz + half) / cell;
  const rCells = radius / cell;
  const i0 = Math.max(0, Math.floor(cx - rCells - 1));
  const i1 = Math.min(n - 1, Math.ceil(cx + rCells + 1));
  const j0 = Math.max(0, Math.floor(cz - rCells - 1));
  const j1 = Math.min(n - 1, Math.ceil(cz + rCells + 1));
  if (i0 > i1 || j0 > j1) return false;

  // Target height for flatten / island modes
  const ci = Math.min(n - 1, Math.max(0, Math.round(cx)));
  const cj = Math.min(n - 1, Math.max(0, Math.round(cz)));
  const centerIdx = cj * n + ci;
  const centerH = (baseArr ? baseArr[centerIdx] : 0) + offsetArr[centerIdx];

  let snap = null;
  if (mode === 'smooth') snap = Float32Array.from(offsetArr);

  const inner = 1 - softness * 0.85; // flat core ratio
  for (let j = j0; j <= j1; j++) {
    const dz = (j - cz) * cell;
    for (let i = i0; i <= i1; i++) {
      const dx = (i - cx) * cell;
      const d = Math.hypot(dx, dz) / radius;
      if (d >= 1) continue;
      let w;
      if (d <= inner) w = 1;
      else {
        const t = (d - inner) / Math.max(1e-4, 1 - inner);
        w = 0.5 * (1 + Math.cos(t * Math.PI));
      }
      const idx = j * n + i;
      if (mode === 'build') {
        offsetArr[idx] += w * strength * 0.35;
      } else if (mode === 'cut') {
        offsetArr[idx] -= w * strength * 0.35;
      } else if (mode === 'island') {
        // Broad flat-topped island raise to break above sea level cleanly
        const target = Math.max(centerH + 0.35 * strength, 0.9);
        const cur = (baseArr ? baseArr[idx] : 0) + offsetArr[idx];
        if (cur < target) offsetArr[idx] += (target - cur) * w * Math.min(1, 0.55 * strength);
      } else if (mode === 'flatten') {
        const cur = (baseArr ? baseArr[idx] : 0) + offsetArr[idx];
        offsetArr[idx] += (centerH - cur) * w * Math.min(1, 0.55 * strength);
      } else if (mode === 'smooth') {
        let acc = 0, cnt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const yy = Math.min(n - 1, Math.max(0, j + oy));
          for (let ox = -1; ox <= 1; ox++) {
            const xx = Math.min(n - 1, Math.max(0, i + ox));
            const k = yy * n + xx;
            acc += (baseArr ? baseArr[k] : 0) + snap[k];
            cnt++;
          }
        }
        const avg = acc / cnt;
        const cur = (baseArr ? baseArr[idx] : 0) + snap[idx];
        offsetArr[idx] += (avg - cur) * w * Math.min(1, 0.65 * strength);
      }
    }
  }
  return true;
}

// ---------- terrain vertex colouring (biome ramps + live bare rock on steep cliffs + seabed depth) ----------
export function colorTopoTerrain(geo, field, topo, biome) {
  const F = field.F, n = field.n;
  const col = geo.attributes.color.array;
  const nor = geo.attributes.normal.array;
  const sea = +topo.seaLevel || 0;
  const rockCos = Math.cos((biome.rockSlopeDeg || 25) * Math.PI / 180);
  const strataAmp = biome.strataAmp || 0.06;

  const mixC = (a, b, t, out) => {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
  };
  const tmp = [0, 0, 0];

  for (let i = 0; i < n * n; i++) {
    const h = F[i];
    const rel = h - sea;
    const ny = nor[i * 3 + 1];

    // Base elevation colour ramp
    if (rel < -0.55) {
      const t = clamp01((rel + 2.2) / 1.65);
      mixC(biome.seabed, biome.shore, t * 0.35, tmp);
    } else if (rel < 0.08) {
      const t = clamp01((rel + 0.55) / 0.63);
      mixC(biome.seabed, biome.shore, 0.35 + t * 0.65, tmp);
    } else if (rel < 0.45) {
      const t = clamp01((rel - 0.08) / 0.37);
      mixC(biome.shore, biome.lowland, t, tmp);
    } else if (rel < 1.65) {
      const t = clamp01((rel - 0.45) / 1.20);
      mixC(biome.lowland, biome.upland, t, tmp);
    } else {
      const t = clamp01((rel - 1.65) / 1.45);
      mixC(biome.upland, biome.peak, t, tmp);
    }

    // Steep cliffs stay bare rock until carved gentler!
    if (ny < rockCos) {
      const rockT = clamp01((rockCos - ny) / 0.22);
      const strata = 1 + Math.sin(h * 9.5) * strataAmp;
      const cr = biome.cliff[0] * strata, cg = biome.cliff[1] * strata, cb = biome.cliff[2] * strata;
      tmp[0] = tmp[0] + (cr - tmp[0]) * rockT;
      tmp[1] = tmp[1] + (cg - tmp[1]) * rockT;
      tmp[2] = tmp[2] + (cb - tmp[2]) * rockT;
    }

    // Subtle elevation ambient-occlusion lift
    const ao = 0.90 + 0.14 * clamp01((rel + 1.5) / 4.5);
    col[i * 3]     = Math.min(1, Math.max(0, tmp[0] * ao));
    col[i * 3 + 1] = Math.min(1, Math.max(0, tmp[1] * ao));
    col[i * 3 + 2] = Math.min(1, Math.max(0, tmp[2] * ao));
  }
  geo.attributes.color.needsUpdate = true;
}

// ---------- Plug-in Mesh Slot Registry ----------
// Conventions for custom .glb / .fbx asset swaps:
//   - +Y up, bottom-center pivot at y = 0 (docks, stilt_house, bridge_span have deck at y = 0 with pilings below),
//   - Front / outward direction facing +Z,
//   - Nominal ~1.0 x 1.0 tile footprint (solver scales by tileSize & drop height).
export const LANDSCAPE_SLOTS = [
  { id: 'retaining_wall',   label: 'Retaining Wall',   pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '1.0x0.28 m (scaled Y to drop)' },
  { id: 'dock',             label: 'Wooden Dock',      pivot: 'deck-level (y=0, pilings <0)', forward: '+Z (into water)', footprint: '0.72x1.15 m' },
  { id: 'waterfront_house', label: 'Waterfront House', pivot: 'bottom-center (y=0)', forward: '+Z (toward water)', footprint: '0.84x0.86 m' },
  { id: 'stilt_house',      label: 'Stilt House',      pivot: 'deck-level (y=0, stilts <0)', forward: '+Z', footprint: '0.82x0.86 m' },
  { id: 'stairs',           label: 'Staircase',        pivot: 'bottom-center (y=0)', forward: '+Z (up-slope)', footprint: '0.64x1.0 m (scaled Y to step)' },
  { id: 'bridge_span',      label: 'Bridge Span',      pivot: 'deck-center (y=0, piers <0)', forward: '+Z (bank-to-bank)', footprint: '0.76x1.0 m (scaled Z to gap)' },
  { id: 'house',            label: 'Village House',    pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '0.78x0.88 m' },
  { id: 'cottage',          label: 'Cottage',          pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '0.92x0.74 m' },
  { id: 'tower',            label: 'Watchtower',       pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '0.62x0.62 m' },
  { id: 'shed',             label: 'Timber Shed',      pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '0.88x0.64 m' },
  { id: 'tree',             label: 'Biome Tree',       pivot: 'bottom-center (y=0)', forward: '+Z', footprint: '0.70x0.70 m' },
];

export const SLOT_INDEX = Object.fromEntries(LANDSCAPE_SLOTS.map((s, i) => [s.id, i]));

// ---------- Terrain-Reactive Modular Structure Solver (pure deterministic typed-array kernel) ----------
// ABI output:
//   descriptors: [{ slot, slotId, x, y, z, yaw, sx, sy, sz }]
//   transforms:  Float32Array (stride 8: x, y, z, yaw, sx, sy, sz, slotId)
//   slotIds:     Uint8Array
//   counts:      Record<slotName, number>
export function solveTopoStructures(field, topo, biome, seed = 1) {
  const { F, n, size } = field;
  const sea = +topo.seaLevel || 0;
  const bh = Math.max(0, +topo.blockHeight || 0);
  const lifeMode = topo.lifeMode || 'villages';
  const show = topo.showStructures !== false;
  const descriptors = [];
  const counts = {};
  for (const s of LANDSCAPE_SLOTS) counts[s.id] = 0;

  if (!show) {
    return { descriptors, transforms: new Float32Array(0), slotIds: new Uint8Array(0), counts, coverage: { dryPct: 0, shallowPct: 0, deepPct: 0, steepCliffPct: 0, dryCells: 0, shallowCells: 0, deepCells: 0, steepCliffCells: 0 }, backend: getTopoBackend(), gridSize: 0 };
  }

  if (_wasmTopo && typeof _wasmTopo.topo_solve_structures === 'function') {
    const lm = lifeMode === 'forests' ? 0 : lifeMode === 'both' ? 2 : 1;
    const buf = _wasmTopo.topo_solve_structures(F, n, n, size, sea, bh, lm, seed >>> 0, biome.rockSlopeDeg || 34, biome.coniferRatio ?? 0.5);
    const total = Math.round(buf[15] || 0);
    for (let i = 0; i < LANDSCAPE_SLOTS.length; i++) counts[LANDSCAPE_SLOTS[i].id] = Math.round(buf[i] || 0);
    const dryCells = Math.round(buf[11] || 0), shallowCells = Math.round(buf[12] || 0), deepCells = Math.round(buf[13] || 0), steepCliffCells = Math.round(buf[14] || 0);
    const totCells = Math.max(1, dryCells + shallowCells + deepCells);
    const transforms = new Float32Array(total * 8);
    const slotIds = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const o = 16 + i * 8, sid = Math.round(buf[o + 7]);
      const slot = LANDSCAPE_SLOTS[sid]?.id || 'house';
      descriptors.push({ slot, slotId: sid, x: buf[o], y: buf[o + 1], z: buf[o + 2], yaw: buf[o + 3], sx: buf[o + 4], sy: buf[o + 5], sz: buf[o + 6] });
      transforms.set(buf.subarray(o, o + 8), i * 8);
      slotIds[i] = sid;
    }
    return {
      descriptors, transforms, slotIds, counts, backend: 'wasm', gridSize: Math.max(12, Math.min(36, Math.round(size))),
      coverage: {
        dryPct: +(dryCells * 100 / totCells).toFixed(1),
        shallowPct: +(shallowCells * 100 / totCells).toFixed(1),
        deepPct: +(deepCells * 100 / totCells).toFixed(1),
        steepCliffPct: +(steepCliffCells * 100 / totCells).toFixed(1),
        dryCells, shallowCells, deepCells, steepCliffCells,
      },
    };
  }

  // Coarse solver grid (~0.95m..1.05m per tile on a 20m map -> G = 20)
  const G = Math.max(12, Math.min(36, Math.round(size / 1.0)));
  const tile = size / G;
  const half = size * 0.5;

  // Fast bilinear height sampler on Float32Array F
  const sampleH = (wx, wz) => {
    const u = Math.min(n - 1.0001, Math.max(0, (wx / size + 0.5) * (n - 1)));
    const v = Math.min(n - 1.0001, Math.max(0, (wz / size + 0.5) * (n - 1)));
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
    const o = j * n + i;
    const a = F[o], b = F[o + 1], c = F[o + n], d = F[o + n + 1];
    return a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv;
  };

  // Precompute tile metrics in flat typed arrays (WASM-friendly layout)
  const H = new Float32Array(G * G);
  const MINH = new Float32Array(G * G);
  const SLOPE = new Float32Array(G * G);
  const FLAGS = new Uint8Array(G * G); // bit 0: dry, bit 1: shallow, bit 2: steep, bit 3: occupied
  const BIT_DRY = 1, BIT_SHALLOW = 2, BIT_STEEP = 4, BIT_OCC = 8;
  const rockSlope = biome.rockSlopeDeg || 34;
  const eps = tile * 0.32;
  let dryCells = 0, shallowCells = 0, deepCells = 0, steepCliffCells = 0;

  for (let gz = 0; gz < G; gz++) {
    const wz = -half + (gz + 0.5) * tile;
    for (let gx = 0; gx < G; gx++) {
      const wx = -half + (gx + 0.5) * tile;
      const k = gz * G + gx;
      const h = sampleH(wx, wz);
      const hL = sampleH(wx - eps, wz), hR = sampleH(wx + eps, wz);
      const hU = sampleH(wx, wz - eps), hD = sampleH(wx, wz + eps);
      const dx = (hR - hL) / (2 * eps), dz = (hD - hU) / (2 * eps);
      const deg = Math.atan(Math.hypot(dx, dz)) * (180 / Math.PI);
      H[k] = h;
      MINH[k] = Math.min(h, hL, hR, hU, hD);
      SLOPE[k] = deg;
      let fl = 0;
      const depth = sea - h;
      if (h >= sea - 0.02) { fl |= BIT_DRY; dryCells++; }
      else if (depth >= 0.02 && depth <= 0.72) { fl |= BIT_SHALLOW; shallowCells++; }
      else { deepCells++; }
      if (deg > rockSlope) { fl |= BIT_STEEP; steepCliffCells++; }
      FLAGS[k] = fl;
    }
  }

  const push = (slot, x, y, z, yaw, sx = tile, sy = tile, sz = tile) => {
    descriptors.push({ slot, slotId: SLOT_INDEX[slot], x, y, z, yaw, sx, sy, sz });
    counts[slot]++;
  };
  const cellX = (gx) => -half + (gx + 0.5) * tile;
  const cellZ = (gz) => -half + (gz + 0.5) * tile;
  const inBounds = (gx, gz) => gx >= 0 && gx < G && gz >= 0 && gz < G;
  const hasVillages = lifeMode === 'villages' || lifeMode === 'both';
  const hasForests = lifeMode === 'forests' || lifeMode === 'both';
  const DIRS = [[1, 0, Math.PI * 0.5], [-1, 0, -Math.PI * 0.5], [0, 1, 0], [0, -1, Math.PI]];

  // Edge bitmask for stairs so retaining walls leave clean openings where staircases descend!
  const STAIR_EDGE = new Uint8Array(G * G);

  if (hasVillages) {
    // 1. AUTO-SPANNING BRIDGES across narrow water channels (2..6 tiles wide)
    const bridgeSpots = [];
    const scanBridges = (horiz) => {
      for (let row = 2; row < G - 2; row++) {
        let col = 1;
        while (col < G - 3) {
          const gxA = horiz ? col : row, gzA = horiz ? row : col;
          const kA = gzA * G + gxA;
          if ((FLAGS[kA] & BIT_DRY) && SLOPE[kA] <= 55 && H[kA] >= sea + 0.04) {
            // Check if next cell is water
            let span = 0;
            let seabed = sea;
            while (col + 1 + span < G - 1 && span <= 6) {
              const gxW = horiz ? col + 1 + span : row, gzW = horiz ? row : col + 1 + span;
              const kW = gzW * G + gxW;
              if (FLAGS[kW] & BIT_DRY) break;
              seabed = Math.min(seabed, H[kW]);
              span++;
            }
            if (span >= 2 && span <= 6 && col + 1 + span < G - 1) {
              const gxB = horiz ? col + 1 + span : row, gzB = horiz ? row : col + 1 + span;
              const kB = gzB * G + gxB;
              if ((FLAGS[kB] & BIT_DRY) && SLOPE[kB] <= 55 && H[kB] >= sea + 0.04 && Math.abs(H[kA] - H[kB]) <= 1.25) {
                const mx = (cellX(gxA) + cellX(gxB)) * 0.5;
                const mz = (cellZ(gzA) + cellZ(gzB)) * 0.5;
                const tooClose = bridgeSpots.some((b) => Math.hypot(b.mx - mx, b.mz - mz) < tile * 4.2);
                if (!tooClose) {
                  const deckY = Math.max(sea + 0.22, Math.min(H[kA], H[kB]) + 0.05);
                  const pierDepth = Math.max(0.7, deckY - seabed + 0.15);
                  const gapLen = (span + 0.95) * tile;
                  push('bridge_span', mx, deckY, mz, horiz ? Math.PI * 0.5 : 0, tile * 0.85, pierDepth, gapLen);
                  bridgeSpots.push({ mx, mz });
                  FLAGS[kA] |= BIT_OCC;
                  FLAGS[kB] |= BIT_OCC;
                  for (let s = 1; s <= span; s++) {
                    const gxW = horiz ? col + s : row, gzW = horiz ? row : col + s;
                    FLAGS[gzW * G + gxW] |= BIT_OCC;
                  }
                }
                col += span + 1;
                continue;
              }
            }
          }
          col++;
        }
      }
    };
    scanBridges(true);
    scanBridges(false);

    // 2. STAIRCASES linking adjacent habitable terraces with moderate elevation steps
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_DRY) || (FLAGS[k] & BIT_OCC)) continue;
        if (SLOPE[k] > rockSlope * 1.15) continue;
        const roll = hash2(gx, gz, seed * 41 + 19);
        if (roll > 0.34) continue;
        let bestDir = -1, bestRise = 0;
        for (let di = 0; di < 4; di++) {
          const [dx, dz] = DIRS[di];
          const nx = gx + dx, nz = gz + dz, nk = nz * G + nx;
          if (!(FLAGS[nk] & BIT_DRY) || (FLAGS[nk] & BIT_OCC)) continue;
          const rise = H[nk] - H[k];
          if (rise >= 0.28 && rise <= 1.35 && rise > bestRise) {
            bestRise = rise; bestDir = di;
          }
        }
        if (bestDir >= 0) {
          const [dx, dz, yaw] = DIRS[bestDir];
          const nx = gx + dx, nz = gz + dz, nk = nz * G + nx;
          const sx = (cellX(gx) + cellX(nx)) * 0.5;
          const sz = (cellZ(gz) + cellZ(nz)) * 0.5;
          push('stairs', sx, H[k] - 0.03, sz, yaw, tile * 0.68, bestRise + 0.08, tile * 1.04);
          FLAGS[k] |= BIT_OCC;
          const opp = bestDir ^ 1;
          STAIR_EDGE[k] |= (1 << bestDir);
          STAIR_EDGE[nk] |= (1 << opp);
        }
      }
    }

    // 3. RETAINING WALLS along steep terrace/cliff drops (skipping edges that have staircases)
    const wallThresh = Math.max(0.42, bh * 0.62);
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_DRY)) continue;
        if (SLOPE[k] > rockSlope * 1.35) continue;
        for (let di = 0; di < 4; di++) {
          if (STAIR_EDGE[k] & (1 << di)) continue;
          const [dx, dz, yaw] = DIRS[di];
          const nx = gx + dx, nz = gz + dz;
          if (!inBounds(nx, nz)) continue;
          const nk = nz * G + nx;
          const drop = H[k] - H[nk];
          if (drop >= wallThresh && drop <= 3.6) {
            // Place flush on shared cell edge, bottom anchored at lower height
            const ex = cellX(gx) + dx * tile * 0.48;
            const ez = cellZ(gz) + dz * tile * 0.48;
            const baseY = Math.min(H[nk], sea + 0.02) < H[nk] ? H[nk] - 0.12 : H[nk] - 0.12;
            const wallH = (H[k] - baseY) + 0.10;
            push('retaining_wall', ex, baseY, ez, yaw, tile * 1.02, wallH, tile * 0.28);
          }
        }
      }
    }

    // 4. WOODEN DOCKS jutting perpendicular off low shoreline land tiles into adjacent water
    const dockSpots = [];
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_DRY) || (FLAGS[k] & BIT_STEEP) || (FLAGS[k] & BIT_OCC)) continue;
        if (H[k] > sea + 0.90) continue;
        for (let di = 0; di < 4; di++) {
          const [dx, dz, yaw] = DIRS[di];
          const nx = gx + dx, nz = gz + dz, nk = nz * G + nx;
          if (!inBounds(nx, nz) || (FLAGS[nk] & BIT_DRY) || (FLAGS[nk] & BIT_OCC)) continue;
          if (sea - H[nk] < 0.12) continue;
          const wx = cellX(gx) + dx * tile * 0.62;
          const wz = cellZ(gz) + dz * tile * 0.62;
          const tooClose = dockSpots.some((d) => Math.hypot(d.x - wx, d.z - wz) < tile * 2.5);
          if (tooClose) continue;
          const roll = hash2(gx, gz, seed * 73 + 5);
          // Always allow a dock if none nearby on this island/shore!
          if (roll < 0.48 || dockSpots.length === 0) {
            push('dock', wx, sea + 0.12, wz, yaw, tile * 0.72, tile * 0.95, tile * 1.15);
            dockSpots.push({ x: wx, z: wz });
            FLAGS[nk] |= BIT_OCC;
            break;
          }
        }
      }
    }

    // 5. WATERFRONT HOUSES on low dry tiles bordering water (oriented toward water)
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_DRY) || (FLAGS[k] & BIT_STEEP) || (FLAGS[k] & BIT_OCC)) continue;
        if (H[k] > sea + 1.15) continue;
        let waterDir = -1;
        for (let di = 0; di < 4; di++) {
          const [dx, dz] = DIRS[di];
          const nk = (gz + dz) * G + (gx + dx);
          if (!(FLAGS[nk] & BIT_DRY)) { waterDir = di; break; }
        }
        if (waterDir < 0) continue;
        const roll = hash2(gx, gz, seed * 131 + 11);
        if (roll > 0.68) continue;
        const sc = 0.86 + hash2(gx, gz, seed * 17 + 3) * 0.24;
        push('waterfront_house', cellX(gx), MINH[k], cellZ(gz), DIRS[waterDir][2], tile * sc, tile * sc, tile * sc);
        FLAGS[k] |= BIT_OCC;
      }
    }

    // 6. STILT HOUSES on shallow submerged shelves near shore
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_SHALLOW) || (FLAGS[k] & BIT_OCC)) continue;
        let nearDry = false, faceYaw = 0;
        for (let di = 0; di < 4; di++) {
          const [dx, dz, yaw] = DIRS[di];
          const nk = (gz + dz) * G + (gx + dx);
          if (FLAGS[nk] & BIT_DRY) { nearDry = true; faceYaw = yaw + Math.PI; break; }
        }
        if (!nearDry) continue;
        const roll = hash2(gx, gz, seed * 193 + 29);
        if (roll > 0.58) continue;
        const sc = 0.84 + hash2(gx, gz, seed * 29 + 7) * 0.22;
        push('stilt_house', cellX(gx), sea + 0.22, cellZ(gz), faceYaw, tile * sc, tile * sc, tile * sc);
        FLAGS[k] |= BIT_OCC;
      }
    }

    // 7. INLAND VILLAGE BUILDINGS (house, cottage, tower, shed) on dry habitable tiles
    for (let gz = 1; gz < G - 1; gz++) {
      for (let gx = 1; gx < G - 1; gx++) {
        const k = gz * G + gx;
        if (!(FLAGS[k] & BIT_DRY) || (FLAGS[k] & BIT_STEEP) || (FLAGS[k] & BIT_OCC)) continue;
        if (SLOPE[k] > rockSlope * 0.86) continue;
        const roll = hash2(gx, gz, seed * 257 + 41);
        if (roll > 0.58) continue;
        const r2 = hash2(gx, gz, seed * 313 + 7);
        const yaw = Math.floor(hash2(gx, gz, seed * 89 + 13) * 4) * (Math.PI * 0.5);
        const sc = 0.82 + hash2(gx, gz, seed * 53 + 23) * 0.28;
        let slot = 'house';
        if (H[k] > sea + 1.85 && r2 < 0.26) slot = 'tower';
        else if (r2 < 0.52) slot = 'house';
        else if (r2 < 0.82) slot = 'cottage';
        else slot = 'shed';
        push(slot, cellX(gx), MINH[k], cellZ(gz), yaw, tile * sc, tile * sc, tile * sc);
        FLAGS[k] |= BIT_OCC;
      }
    }
  }

  // 8. FORESTS (trees on habitable unoccupied tiles; dense in 'forests' & 'both', subtle ridge accents in 'villages')
  for (let gz = 1; gz < G - 1; gz++) {
    for (let gx = 1; gx < G - 1; gx++) {
      const k = gz * G + gx;
      if (!(FLAGS[k] & BIT_DRY) || SLOPE[k] > rockSlope * 1.35 || (FLAGS[k] & BIT_OCC)) continue;
      if (H[k] < sea + 0.08) continue;
      const roll = hash2(gx, gz, seed * 401 + 61);
      const density = lifeMode === 'forests' ? 0.78 : lifeMode === 'both' ? 0.62 : 0.16;
      if (roll > density) continue;
      const jx = (hash2(gx, gz, seed * 431 + 3) - 0.5) * tile * 0.48;
      const jz = (hash2(gx, gz, seed * 461 + 9) - 0.5) * tile * 0.48;
      const wx = cellX(gx) + jx, wz = cellZ(gz) + jz;
      const y = sampleH(wx, wz);
      if (y < sea + 0.06) continue;
      const sc = 0.72 + hash2(gx, gz, seed * 503 + 17) * 0.62;
      const yaw = hash2(gx, gz, seed * 521 + 31) * Math.PI * 2;
      // Modulate silhouette by biome coniferRatio (narrow/tall in Alpine, broader in Delta/Dunes)
      const con = biome.coniferRatio ?? 0.5;
      const sx = tile * sc * (1.12 - con * 0.24);
      const sy = tile * sc * (0.88 + con * 0.42);
      push('tree', wx, y, wz, yaw, sx, sy, sx);
      FLAGS[k] |= BIT_OCC;
    }
  }

  // Pack flat typed-array buffers (WASM ABI parity)
  const count = descriptors.length;
  const transforms = new Float32Array(count * 8);
  const slotIds = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const d = descriptors[i], o = i * 8;
    transforms[o]     = d.x;
    transforms[o + 1] = d.y;
    transforms[o + 2] = d.z;
    transforms[o + 3] = d.yaw;
    transforms[o + 4] = d.sx;
    transforms[o + 5] = d.sy;
    transforms[o + 6] = d.sz;
    transforms[o + 7] = d.slotId;
    slotIds[i] = d.slotId;
  }

  const totCells = Math.max(1, dryCells + shallowCells + deepCells);
  const coverage = {
    dryPct: +(dryCells * 100 / totCells).toFixed(1),
    shallowPct: +(shallowCells * 100 / totCells).toFixed(1),
    deepPct: +(deepCells * 100 / totCells).toFixed(1),
    steepCliffPct: +(steepCliffCells * 100 / totCells).toFixed(1),
    dryCells, shallowCells, deepCells, steepCliffCells,
  };
  return { descriptors, transforms, slotIds, counts, coverage, backend: 'js', gridSize: G };
}

// ---------- Default Procedural MIT Three.js Geometries per Slot ----------
function stripGeo(g) {
  const out = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(out.attributes)) {
    if (k !== 'position' && k !== 'normal') out.deleteAttribute(k);
  }
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}

function mergeList(geos) {
  const stripped = geos.map(stripGeo);
  const merged = mergeGeometries(stripped, false);
  stripped.forEach((g) => g.dispose());
  return merged;
}

function boxAt(w, h, d, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function pitchedRoof(w, h, d, yBase) {
  const x = w * 0.5, z = d * 0.5;
  const p = [
    -x, 0, z,   x, 0, z,   0, h, z,
     x, 0, -z, -x, 0, -z,  0, h, -z,
    -x, 0, -z, -x, 0, z,   0, h, z,
    -x, 0, -z,  0, h, z,   0, h, -z,
     x, 0, z,   x, 0, -z,  0, h, -z,
     x, 0, z,   0, h, -z,  0, h, z,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geo.computeVertexNormals();
  geo.translate(0, yBase, 0);
  return geo;
}

export function createBiomeMaterials() {
  return {
    wall:    new THREE.MeshStandardMaterial({ color: 0xded8cc, roughness: 0.88, flatShading: true }),
    roof:    new THREE.MeshStandardMaterial({ color: 0x8a3a2a, roughness: 0.82, flatShading: true }),
    timber:  new THREE.MeshStandardMaterial({ color: 0x6b472b, roughness: 0.90, flatShading: true }),
    stone:   new THREE.MeshStandardMaterial({ color: 0x7c8085, roughness: 0.92, flatShading: true }),
    foliage: new THREE.MeshStandardMaterial({ color: 0x2a6633, roughness: 0.86, flatShading: true }),
  };
}

export function updateBiomeMaterials(mats, biome) {
  if (!mats || !biome) return;
  for (const k of ['wall', 'roof', 'timber', 'stone', 'foliage']) {
    if (mats[k] && biome[k]) mats[k].color.setRGB(biome[k][0], biome[k][1], biome[k][2]);
  }
}

export function defaultTopoModules(mats) {
  const M = mats || createBiomeMaterials();
  const part = (geometry, material, role) => ({ geometry: stripGeo(geometry), material, role });

  // 1. retaining_wall: coursed stone wall + wider coping cap (unit height 0..1)
  const retaining_wall = [
    part(mergeList([boxAt(1.0, 0.92, 0.88, 0, 0.46, 0), boxAt(1.04, 0.10, 1.06, 0, 0.96, 0)]), M.stone, 'stone'),
  ];

  // 2. dock: planked pier deck + 4 deep pilings + 2 bollards
  const dock = [
    part(mergeList([
      boxAt(0.72, 0.08, 1.15, 0, 0.04, 0.10),
      boxAt(0.10, 1.45, 0.10, -0.28, -0.68, -0.34),
      boxAt(0.10, 1.45, 0.10,  0.28, -0.68, -0.34),
      boxAt(0.10, 1.45, 0.10, -0.28, -0.68,  0.52),
      boxAt(0.10, 1.45, 0.10,  0.28, -0.68,  0.52),
      boxAt(0.09, 0.22, 0.09, -0.28,  0.14,  0.52),
      boxAt(0.09, 0.22, 0.09,  0.28,  0.14,  0.52),
    ]), M.timber, 'timber'),
  ];

  // 3. waterfront_house: stone plinth + warm body + pitched roof + timber porch/door
  const waterfront_house = [
    part(mergeList([boxAt(0.84, 0.44, 0.86, 0, -0.16, 0), boxAt(0.14, 0.34, 0.14, 0.22, 0.72, -0.16)]), M.stone, 'stone'),
    part(boxAt(0.76, 0.48, 0.78, 0, 0.30, 0), M.wall, 'wall'),
    part(pitchedRoof(0.88, 0.36, 0.90, 0.54), M.roof, 'roof'),
    part(mergeList([boxAt(0.46, 0.07, 0.24, 0, 0.06, 0.48), boxAt(0.18, 0.28, 0.06, 0, 0.22, 0.39)]), M.timber, 'timber'),
  ];

  // 4. stilt_house: 4 long stilts + porch deck + cabin + pitched roof
  const stilt_house = [
    part(mergeList([
      boxAt(0.86, 0.08, 0.92, 0, 0.04, 0.04),
      boxAt(0.09, 1.25, 0.09, -0.34, -0.62, -0.34),
      boxAt(0.09, 1.25, 0.09,  0.34, -0.62, -0.34),
      boxAt(0.09, 1.25, 0.09, -0.34, -0.62,  0.38),
      boxAt(0.09, 1.25, 0.09,  0.34, -0.62,  0.38),
    ]), M.timber, 'timber'),
    part(boxAt(0.72, 0.44, 0.70, 0, 0.30, -0.04), M.wall, 'wall'),
    part(pitchedRoof(0.84, 0.32, 0.82, 0.52), M.roof, 'roof'),
  ];

  // 5. stairs: 5 stepped stone treads climbing from (y=0, z=-0.5) to (y=1, z=+0.5) + timber side curbs
  const stepGeos = [];
  for (let s = 0; s < 5; s++) {
    const h = (s + 1) * 0.20;
    const z = -0.40 + s * 0.20;
    stepGeos.push(boxAt(0.86, h + 0.16, 0.22, 0, h * 0.5 - 0.08, z));
  }
  const stairs = [
    part(mergeList(stepGeos), M.stone, 'stone'),
    part(mergeList([boxAt(0.10, 0.26, 1.04, -0.46, 0.52, 0), boxAt(0.10, 0.26, 1.04, 0.46, 0.52, 0)]), M.timber, 'timber'),
  ];

  // 6. bridge_span: plank deck + side rails + twin stone support piers (spans z = -0.5..+0.5)
  const bridge_span = [
    part(mergeList([
      boxAt(0.82, 0.10, 1.0, 0, 0.05, 0),
      boxAt(0.07, 0.22, 1.0, -0.38, 0.20, 0),
      boxAt(0.07, 0.22, 1.0,  0.38, 0.20, 0),
    ]), M.timber, 'timber'),
    part(mergeList([
      boxAt(0.76, 1.0, 0.14, 0, -0.50, -0.26),
      boxAt(0.76, 1.0, 0.14, 0, -0.50,  0.26),
    ]), M.stone, 'stone'),
  ];

  // 7. house
  const house = [
    part(mergeList([boxAt(0.80, 0.40, 0.88, 0, -0.15, 0), boxAt(0.13, 0.34, 0.13, -0.20, 0.72, -0.18)]), M.stone, 'stone'),
    part(boxAt(0.74, 0.50, 0.82, 0, 0.30, 0), M.wall, 'wall'),
    part(pitchedRoof(0.86, 0.38, 0.94, 0.55), M.roof, 'roof'),
  ];

  // 8. cottage
  const cottage = [
    part(boxAt(0.92, 0.38, 0.74, 0, -0.14, 0), M.stone, 'stone'),
    part(boxAt(0.86, 0.38, 0.68, 0, 0.24, 0), M.wall, 'wall'),
    part(pitchedRoof(0.98, 0.32, 0.80, 0.43), M.roof, 'roof'),
  ];

  // 9. tower
  const tower = [
    part(mergeList([
      boxAt(0.60, 1.80, 0.60, 0, 0.70, 0),
      boxAt(0.72, 0.18, 0.72, 0, 1.66, 0),
    ]), M.stone, 'stone'),
    part(pitchedRoof(0.68, 0.42, 0.68, 1.75), M.roof, 'roof'),
  ];

  // 10. shed
  const shed = [
    part(boxAt(0.88, 0.44, 0.62, 0, 0.16, 0), M.timber, 'timber'),
    part(boxAt(0.96, 0.10, 0.72, 0, 0.42, 0), M.roof, 'roof'),
  ];

  // 11. tree (stylized 2-tier crown + trunk)
  const trunk = new THREE.CylinderGeometry(0.055, 0.085, 0.50, 6); trunk.translate(0, 0.15, 0);
  const c1 = new THREE.ConeGeometry(0.36, 0.62, 7); c1.translate(0, 0.62, 0);
  const c2 = new THREE.ConeGeometry(0.26, 0.52, 7); c2.translate(0, 0.96, 0);
  const tree = [
    part(trunk, M.timber, 'timber'),
    part(mergeList([c1, c2]), M.foliage, 'foliage'),
  ];

  return { retaining_wall, dock, waterfront_house, stilt_house, stairs, bridge_span, house, cottage, tower, shed, tree };
}

// Normalize a user-provided BufferGeometry or Object3D into slot parts
export function normalizeSlotMesh(geometryOrObject, defaultMat) {
  if (!geometryOrObject) return null;
  if (Array.isArray(geometryOrObject)) {
    return geometryOrObject
      .map((p) => (p?.isBufferGeometry ? { geometry: stripGeo(p.clone()), material: defaultMat || null } : p?.geometry ? { geometry: stripGeo(p.geometry.clone()), material: p.material || defaultMat || null } : null))
      .filter(Boolean);
  }
  if (geometryOrObject.isBufferGeometry) {
    return [{ geometry: stripGeo(geometryOrObject.clone()), material: defaultMat || null }];
  }
  if (geometryOrObject.isObject3D) {
    const out = [];
    geometryOrObject.updateMatrixWorld(true);
    geometryOrObject.traverse((o) => {
      if (o.isMesh && o.geometry) {
        const g = o.geometry.clone();
        g.applyMatrix4(o.matrixWorld);
        out.push({ geometry: stripGeo(g), material: Array.isArray(o.material) ? o.material[0] : (o.material || defaultMat || null) });
      }
    });
    return out.length ? out : null;
  }
  return null;
}
