// Median of the JS grid A* and the WASM grid A* on one 256×256 grid.
// Original MIT benchmark. Prints measured milliseconds. It does not invent a speedup.
import { readFile } from 'node:fs/promises';
import { gridAstar as jsAstar } from '../frontend/runtime/astar_js.js';

const WIDTH = 256;
const HEIGHT = 256;
const RUNS = 200;
const cells = new Uint8Array(WIDTH * HEIGHT);
let seed = 0xC0FFEE;
function rnd() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
for (let i = 0; i < cells.length; i++) cells[i] = rnd() < 0.22 ? 1 : 0;
function walkable() {
  for (;;) {
    const i = (rnd() * cells.length) | 0;
    if (!cells[i]) return i;
  }
}
const start = walkable();
const goal = walkable();

function median(samples) {
  const copy = [...samples].sort((a, b) => a - b);
  const mid = copy.length >> 1;
  return copy.length % 2 ? copy[mid] : (copy[mid - 1] + copy[mid]) / 2;
}

function time(fn) {
  const samples = [];
  for (let i = 0; i < 5; i++) fn();
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

const jsPath = jsAstar(WIDTH, HEIGHT, cells, start, goal, true);
const jsMs = time(() => jsAstar(WIDTH, HEIGHT, cells, start, goal, true));

let wasmMs = null;
let wasmPath = [];
let backend = 'js-only';
try {
  const mod = await import('../frontend/wasm/ethri_kernels/ethri_kernels.js');
  const url = new URL('../frontend/wasm/ethri_kernels/ethri_kernels_bg.wasm', import.meta.url);
  await mod.default({ module_or_path: await readFile(url) });
  const raw = mod.grid_astar(WIDTH, HEIGHT, cells, start, goal, true);
  wasmPath = [...raw];
  wasmMs = time(() => mod.grid_astar(WIDTH, HEIGHT, cells, start, goal, true));
  backend = 'wasm';
} catch (err) {
  console.error('WASM kernel did not load:', err?.message || err);
  process.exit(1);
}

const same = jsPath.length === wasmPath.length && jsPath.every((cell, i) => cell === wasmPath[i]);
console.log(JSON.stringify({
  grid: '256x256',
  runs: RUNS,
  blockedFraction: 0.22,
  pathLength: jsPath.length,
  pathsMatch: same,
  jsMedianMs: jsMs,
  wasmMedianMs: wasmMs,
  backend,
}, null, 2));
if (!same) process.exit(1);
