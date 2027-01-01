// @ts-check
// Grid A* in JavaScript. This is the benchmark baseline and the fallback when
// the ethri-kernels WASM module does not load. Keep the neighbour order, the
// 1000/1414 costs, and the octile heuristic in lockstep with rust/ethri-kernels.
// Original MIT code.

/** Cardinal cost 1.000 and diagonal cost 1.414, stored as integers. */
export const CARDINAL = 1000;
export const DIAGONAL = 1414;

/**
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 */
export function octile(x0, y0, x1, y1) {
  const dx = Math.abs(x0 - x1);
  const dy = Math.abs(y0 - y1);
  const mn = dx < dy ? dx : dy;
  const mx = dx < dy ? dy : dx;
  return mx * CARDINAL + mn * 414;
}

const DIRS = [
  [1, 0, CARDINAL],
  [-1, 0, CARDINAL],
  [0, 1, CARDINAL],
  [0, -1, CARDINAL],
  [1, 1, DIAGONAL],
  [1, -1, DIAGONAL],
  [-1, 1, DIAGONAL],
  [-1, -1, DIAGONAL],
];

function heapPush(heap, node) {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (better(heap[i], heap[parent])) break;
    const tmp = heap[parent];
    heap[parent] = heap[i];
    heap[i] = tmp;
    i = parent;
  }
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length && last) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      let best = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < heap.length && better(heap[best], heap[l])) best = l;
      if (r < heap.length && better(heap[best], heap[r])) best = r;
      if (best === i) break;
      const tmp = heap[i];
      heap[i] = heap[best];
      heap[best] = tmp;
      i = best;
    }
  }
  return top;
}

function better(a, b) {
  if (a.f !== b.f) return a.f > b.f;
  return a.seq > b.seq;
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|number[]} cells 0 walkable, nonzero blocked
 * @param {number} start
 * @param {number} goal
 * @param {boolean} allowDiagonal
 * @returns {number[]}
 */
export function gridAstar(width, height, cells, start, goal, allowDiagonal) {
  const w = width | 0;
  const h = height | 0;
  const n = w * h;
  if (w < 1 || h < 1 || start < 0 || goal < 0 || start >= n || goal >= n) return [];
  if (cells[start] || cells[goal]) return [];
  if (start === goal) return [start];
  const dirCount = allowDiagonal ? 8 : 4;
  const gScore = new Int32Array(n);
  gScore.fill(-1);
  const parent = new Int32Array(n);
  parent.fill(-1);
  gScore[start] = 0;
  const gx = goal % w;
  const gy = (goal / w) | 0;
  const heap = [];
  let seq = 1;
  heapPush(heap, { f: octile(start % w, (start / w) | 0, gx, gy), seq: seq++, i: start, g: 0 });
  while (heap.length) {
    const node = heapPop(heap);
    if (node.g !== gScore[node.i]) continue;
    if (node.i === goal) {
      const path = [];
      let cursor = goal;
      while (cursor !== -1) {
        path.push(cursor);
        if (cursor === start) break;
        cursor = parent[cursor];
      }
      path.reverse();
      return path;
    }
    const x = node.i % w;
    const y = (node.i / w) | 0;
    for (let d = 0; d < dirCount; d++) {
      const dx = DIRS[d][0];
      const dy = DIRS[d][1];
      const cost = DIRS[d][2];
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (cells[ni]) continue;
      if (dx !== 0 && dy !== 0) {
        if (cells[y * w + nx] || cells[ny * w + x]) continue;
      }
      const ng = gScore[node.i] + cost;
      if (gScore[ni] !== -1 && ng >= gScore[ni]) continue;
      gScore[ni] = ng;
      parent[ni] = node.i;
      heapPush(heap, { f: ng + octile(nx, ny, gx, gy), seq: seq++, i: ni, g: ng });
    }
  }
  return [];
}

/**
 * Bresenham line. A blocked cell, including either end, returns false.
 * Diagonal steps do not test the two side cells. The Rust kernel matches this.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|number[]} cells
 * @param {number} a
 * @param {number} b
 */
export function lineOfSight(width, height, cells, a, b) {
  const w = width | 0;
  const h = height | 0;
  const n = w * h;
  if (w < 1 || h < 1 || a < 0 || b < 0 || a >= n || b >= n) return false;
  let x0 = a % w;
  let y0 = (a / w) | 0;
  const x1 = b % w;
  const y1 = (b / w) | 0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    if (cells[y0 * w + x0]) return false;
    if (x0 === x1 && y0 === y1) return true;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}
