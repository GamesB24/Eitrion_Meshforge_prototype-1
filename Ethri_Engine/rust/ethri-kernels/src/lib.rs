//! Grid A* and line of sight. Original MIT code.
//! Neighbour order, integer costs, and the octile heuristic match
//! `frontend/runtime/astar_js.js`.

use std::cmp::Ordering;
use std::collections::BinaryHeap;
use wasm_bindgen::prelude::*;

const CARDINAL: i32 = 1000;
const DIAGONAL: i32 = 1414;

#[derive(Copy, Clone, Eq, PartialEq)]
struct Node {
    f: i32,
    seq: u32,
    index: u32,
    g: i32,
}

impl Ord for Node {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .f
            .cmp(&self.f)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

impl PartialOrd for Node {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn octile(x0: i32, y0: i32, x1: i32, y1: i32) -> i32 {
    let dx = (x0 - x1).abs();
    let dy = (y0 - y1).abs();
    let (mn, mx) = if dx < dy { (dx, dy) } else { (dy, dx) };
    mx * CARDINAL + mn * 414
}

#[wasm_bindgen]
pub fn grid_astar(
    width: u32,
    height: u32,
    cells: &[u8],
    start: u32,
    goal: u32,
    allow_diagonal: bool,
) -> Vec<u32> {
    let w = width as i32;
    let h = height as i32;
    let n = (width as usize).saturating_mul(height as usize);
    if w < 1 || h < 1 || cells.len() < n {
        return Vec::new();
    }
    if start as usize >= n || goal as usize >= n {
        return Vec::new();
    }
    if cells[start as usize] != 0 || cells[goal as usize] != 0 {
        return Vec::new();
    }
    if start == goal {
        return vec![start];
    }
    let dirs: [(i32, i32, i32); 8] = [
        (1, 0, CARDINAL),
        (-1, 0, CARDINAL),
        (0, 1, CARDINAL),
        (0, -1, CARDINAL),
        (1, 1, DIAGONAL),
        (1, -1, DIAGONAL),
        (-1, 1, DIAGONAL),
        (-1, -1, DIAGONAL),
    ];
    let dir_count = if allow_diagonal { 8 } else { 4 };
    let mut g_score = vec![-1i32; n];
    let mut parent = vec![-1i32; n];
    g_score[start as usize] = 0;
    let gx = (goal as i32) % w;
    let gy = (goal as i32) / w;
    let mut heap = BinaryHeap::new();
    let mut seq = 1u32;
    heap.push(Node {
        f: octile((start as i32) % w, (start as i32) / w, gx, gy),
        seq,
        index: start,
        g: 0,
    });
    seq += 1;
    while let Some(node) = heap.pop() {
        if node.g != g_score[node.index as usize] {
            continue;
        }
        if node.index == goal {
            let mut path = Vec::new();
            let mut cursor = goal as i32;
            while cursor != -1 {
                path.push(cursor as u32);
                if cursor as u32 == start {
                    break;
                }
                cursor = parent[cursor as usize];
            }
            path.reverse();
            return path;
        }
        let x = (node.index as i32) % w;
        let y = (node.index as i32) / w;
        for (dx, dy, cost) in dirs.iter().take(dir_count) {
            let nx = x + dx;
            let ny = y + dy;
            if nx < 0 || ny < 0 || nx >= w || ny >= h {
                continue;
            }
            let ni = (ny * w + nx) as usize;
            if cells[ni] != 0 {
                continue;
            }
            if *dx != 0 && *dy != 0 {
                let side_a = (y * w + nx) as usize;
                let side_b = (ny * w + x) as usize;
                if cells[side_a] != 0 || cells[side_b] != 0 {
                    continue;
                }
            }
            let ng = g_score[node.index as usize] + cost;
            if g_score[ni] != -1 && ng >= g_score[ni] {
                continue;
            }
            g_score[ni] = ng;
            parent[ni] = node.index as i32;
            heap.push(Node {
                f: ng + octile(nx, ny, gx, gy),
                seq,
                index: ni as u32,
                g: ng,
            });
            seq += 1;
        }
    }
    Vec::new()
}

#[wasm_bindgen]
pub fn line_of_sight(width: u32, height: u32, cells: &[u8], a: u32, b: u32) -> bool {
    let w = width as i32;
    let h = height as i32;
    let n = (width as usize).saturating_mul(height as usize);
    if w < 1 || h < 1 || cells.len() < n {
        return false;
    }
    if (a as usize) >= n || (b as usize) >= n {
        return false;
    }
    let mut x0 = (a as i32) % w;
    let mut y0 = (a as i32) / w;
    let x1 = (b as i32) % w;
    let y1 = (b as i32) / w;
    let dx = (x1 - x0).abs();
    let dy = (y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx - dy;
    loop {
        let index = (y0 * w + x0) as usize;
        if cells[index] != 0 {
            return false;
        }
        if x0 == x1 && y0 == y1 {
            return true;
        }
        let e2 = 2 * err;
        if e2 > -dy {
            err -= dy;
            x0 += sx;
        }
        if e2 < dx {
            err += dx;
            y0 += sy;
        }
    }
}

pub mod topo;
