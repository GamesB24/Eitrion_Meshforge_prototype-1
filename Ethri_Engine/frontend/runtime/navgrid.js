// @ts-check
// Coarse walkability grid. WASM A* when ethri-kernels loads, otherwise astar_js.js.
// Original MIT code.

import { gridAstar, lineOfSight } from './astar_js.js';

const CELL = 0.5;

let kernels = null;
let kernelPromise = null;

export async function loadKernels() {
  if (!kernelPromise) {
    kernelPromise = (async () => {
      try {
        const mod = await import('../wasm/ethri_kernels/ethri_kernels.js');
        const url = new URL('../wasm/ethri_kernels/ethri_kernels_bg.wasm', import.meta.url);
        if (typeof process !== 'undefined' && process.versions?.node) {
          const { readFile } = await import('node:fs/promises');
          await mod.default({ module_or_path: await readFile(url) });
        } else {
          await mod.default({ module_or_path: url });
        }
        kernels = { gridAstar: mod.grid_astar, lineOfSight: mod.line_of_sight, backend: 'wasm' };
      } catch (err) {
        kernels = { gridAstar, lineOfSight, backend: 'js', error: String(err?.message || err) };
      }
      return kernels;
    })();
  }
  return kernelPromise;
}

export function kernelBackend() {
  return kernels?.backend || 'unloaded';
}

/**
 * Bake a 0.5 m grid around `center`. A cell is blocked when a Rapier overlap hits.
 * @param {{ overlapSphere?: Function, center?: number[], extent?: number }} opts
 */
export async function bakeNavGrid(opts = {}) {
  await loadKernels();
  const cell = CELL;
  const extent = opts.extent || 24;
  const center = opts.center || [0, 0, 0];
  const width = Math.max(2, Math.ceil((extent * 2) / cell));
  const height = width;
  const originX = center[0] - (width * cell) / 2;
  const originZ = center[2] - (height * cell) / 2;
  const cells = new Uint8Array(width * height);
  const overlap = opts.overlapSphere;
  if (overlap) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const wx = originX + (x + 0.5) * cell;
        const wz = originZ + (y + 0.5) * cell;
        if (overlap({ x: wx, y: (center[1] || 0) + 0.4, z: wz }, cell * 0.35)) cells[y * width + x] = 1;
      }
    }
  }
  function cellIndex(x, z) {
    const cx = Math.floor((x - originX) / cell);
    const cz = Math.floor((z - originZ) / cell);
    if (cx < 0 || cz < 0 || cx >= width || cz >= height) return -1;
    return cz * width + cx;
  }
  function cellCenter(index) {
    const x = index % width;
    const z = (index / width) | 0;
    return [originX + (x + 0.5) * cell, originZ + (z + 0.5) * cell];
  }
  return {
    width, height, cell, cells, backend: kernels.backend,
    blocked(x, z) {
      const i = cellIndex(x, z);
      return i < 0 || cells[i] !== 0;
    },
    lineOfSight(ax, az, bx, bz) {
      const a = cellIndex(ax, az);
      const b = cellIndex(bx, bz);
      if (a < 0 || b < 0) return false;
      return kernels.lineOfSight(width, height, cells, a, b);
    },
    findPath(ax, az, bx, bz) {
      const a = cellIndex(ax, az);
      const b = cellIndex(bx, bz);
      if (a < 0 || b < 0) return [];
      const raw = kernels.gridAstar(width, height, cells, a, b, true);
      const path = typeof raw === 'object' && raw.length != null ? [...raw] : [];
      return path.map((index) => cellCenter(index));
    },
  };
}
