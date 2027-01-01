//! Topography-inspired deterministic reactive landscape kernels.
//! Original MIT code. ABI and rules match `frontend/landscape_topo.js` so JS and WASM
//! backends are interchangeable.

use wasm_bindgen::prelude::*;

pub const SLOT_RETAINING_WALL: u8 = 0;
pub const SLOT_DOCK: u8 = 1;
pub const SLOT_WATERFRONT_HOUSE: u8 = 2;
pub const SLOT_STILT_HOUSE: u8 = 3;
pub const SLOT_STAIRS: u8 = 4;
pub const SLOT_BRIDGE_SPAN: u8 = 5;
pub const SLOT_HOUSE: u8 = 6;
pub const SLOT_COTTAGE: u8 = 7;
pub const SLOT_TOWER: u8 = 8;
pub const SLOT_SHED: u8 = 9;
pub const SLOT_TREE: u8 = 10;
pub const SLOT_COUNT: usize = 11;

pub const HEADER_FLOATS: usize = 16;

// Sculpt modes: 0=off, 1=build, 2=cut, 3=smooth, 4=flatten, 5=island
pub const SCULPT_OFF: u8 = 0;
pub const SCULPT_BUILD: u8 = 1;
pub const SCULPT_CUT: u8 = 2;
pub const SCULPT_SMOOTH: u8 = 3;
pub const SCULPT_FLATTEN: u8 = 4;
pub const SCULPT_ISLAND: u8 = 5;

// Life modes: 0=forests, 1=villages, 2=both
pub const LIFE_FORESTS: u8 = 0;
pub const LIFE_VILLAGES: u8 = 1;
pub const LIFE_BOTH: u8 = 2;

#[inline]
fn hash2(x: i32, y: i32, s: i32) -> f32 {
    let mut h = x
        .wrapping_mul(374761393)
        .wrapping_add(y.wrapping_mul(668265263))
        .wrapping_add(s.wrapping_mul(2147483647));
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(1274126177);
    let u = (h as u32) ^ ((h as u32) >> 16);
    (u as f32) / 4294967296.0
}

#[inline]
fn clamp01(v: f32) -> f32 {
    if v < 0.0 { 0.0 } else if v > 1.0 { 1.0 } else { v }
}

/// Apply crisp flat-topped elevation terracing (block_height) with height_bias scaling.
/// When block_height <= 0.015, returns smooth scaled heights.
#[wasm_bindgen]
pub fn topo_terrace_height(raw: &[f32], block_height: f32, height_bias: f32) -> Vec<f32> {
    let mut out = vec![0.0f32; raw.len()];
    let bh = if block_height > 0.0 { block_height } else { 0.0 };
    if bh <= 0.015 {
        for (o, &r) in out.iter_mut().zip(raw.iter()) {
            *o = r * height_bias;
        }
        return out;
    }
    let inv = 1.0 / bh;
    for (o, &r) in out.iter_mut().zip(raw.iter()) {
        let h = r * height_bias;
        let u = h * inv;
        let fl = u.floor();
        let f = u - fl;
        let t = if f < 0.32 {
            0.0
        } else if f > 0.68 {
            1.0
        } else {
            let s = (f - 0.32) / 0.36;
            s * s * (3.0 - 2.0 * s)
        };
        *o = (fl + t) * bh;
    }
    out
}

/// Deterministic heightfield sculpt brush kernel.
/// Operates on an n x n offset grid and returns the updated offset buffer.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn topo_sculpt_brush(
    offset: &[f32],
    base: &[f32],
    n: u32,
    size: f32,
    wx: f32,
    wz: f32,
    mode: u8,
    radius: f32,
    strength: f32,
    softness: f32,
) -> Vec<f32> {
    let mut out = offset.to_vec();
    let nu = n as usize;
    if mode == SCULPT_OFF || nu < 2 || out.len() != nu * nu {
        return out;
    }
    let has_base = base.len() == nu * nu;
    let rad = radius.max(0.25);
    let strn = strength.max(0.02);
    let soft = clamp01(softness);
    let half = size * 0.5;
    let cell = size / ((nu - 1) as f32);

    let cx = (wx + half) / cell;
    let cz = (wz + half) / cell;
    let r_cells = rad / cell;
    let i0 = ((cx - r_cells - 1.0).floor().max(0.0) as usize).min(nu - 1);
    let i1 = ((cx + r_cells + 1.0).ceil().max(0.0) as usize).min(nu - 1);
    let j0 = ((cz - r_cells - 1.0).floor().max(0.0) as usize).min(nu - 1);
    let j1 = ((cz + r_cells + 1.0).ceil().max(0.0) as usize).min(nu - 1);
    if i0 > i1 || j0 > j1 {
        return out;
    }

    let ci = (cx.round().max(0.0) as usize).min(nu - 1);
    let cj = (cz.round().max(0.0) as usize).min(nu - 1);
    let cidx = cj * nu + ci;
    let center_h = (if has_base { base[cidx] } else { 0.0 }) + offset[cidx];
    let inner = 1.0 - soft * 0.85;

    for j in j0..=j1 {
        let dz = (j as f32 - cz) * cell;
        for i in i0..=i1 {
            let dx = (i as f32 - cx) * cell;
            let d = dx.hypot(dz) / rad;
            if d >= 1.0 {
                continue;
            }
            let w = if d <= inner {
                1.0
            } else {
                let t = (d - inner) / (1.0 - inner).max(1e-4);
                0.5 * (1.0 + (t * std::f32::consts::PI).cos())
            };
            let idx = j * nu + i;
            let bval = if has_base { base[idx] } else { 0.0 };
            match mode {
                SCULPT_BUILD => out[idx] += w * strn * 0.35,
                SCULPT_CUT => out[idx] -= w * strn * 0.35,
                SCULPT_ISLAND => {
                    let target = (center_h + 0.35 * strn).max(0.9);
                    let cur = bval + out[idx];
                    if cur < target {
                        out[idx] += (target - cur) * w * (0.55 * strn).min(1.0);
                    }
                }
                SCULPT_FLATTEN => {
                    let cur = bval + out[idx];
                    out[idx] += (center_h - cur) * w * (0.55 * strn).min(1.0);
                }
                SCULPT_SMOOTH => {
                    let mut acc = 0.0f32;
                    let mut cnt = 0.0f32;
                    for oy in -1i32..=1 {
                        let yy = (j as i32 + oy).clamp(0, (nu - 1) as i32) as usize;
                        for ox in -1i32..=1 {
                            let xx = (i as i32 + ox).clamp(0, (nu - 1) as i32) as usize;
                            let k = yy * nu + xx;
                            acc += (if has_base { base[k] } else { 0.0 }) + offset[k];
                            cnt += 1.0;
                        }
                    }
                    let avg = acc / cnt;
                    let cur = bval + offset[idx];
                    out[idx] += (avg - cur) * w * (0.65 * strn).min(1.0);
                }
                _ => {}
            }
        }
    }
    out
}

/// Pure deterministic terrain-reactive modular structure solver.
///
/// Output layout (flat `Vec<f32>`):
///   [0..11]  : counts per slot (retaining_wall, dock, waterfront_house, stilt_house,
///              stairs, bridge_span, house, cottage, tower, shed, tree)
///   [11..15] : dry_cells, shallow_cells, deep_cells, steep_cliff_cells
///   [15]     : total_instances
///   [16..]   : total_instances * 8 floats: (x, y, z, yaw, sx, sy, sz, slot_id)
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn topo_solve_structures(
    heights: &[f32],
    grid_w: u32,
    grid_h: u32,
    world_size: f32,
    sea_level: f32,
    block_height: f32,
    life_mode: u8,
    seed: u32,
    rock_slope_deg: f32,
    conifer_ratio: f32,
) -> Vec<f32> {
    let gw = grid_w as usize;
    let gh = grid_h as usize;
    if gw < 2 || gh < 2 || heights.len() < gw * gh || world_size <= 0.0 {
        return vec![0.0f32; HEADER_FLOATS];
    }

    let g = (world_size.round() as i32).clamp(12, 36) as usize;
    let tile = world_size / (g as f32);
    let half = world_size * 0.5;
    let seed_i = seed as i32;
    let bh = block_height.max(0.0);
    let rock_slope = if rock_slope_deg > 1.0 { rock_slope_deg } else { 34.0 };

    let sample_h = |wx: f32, wz: f32| -> f32 {
        let u = ((wx / world_size + 0.5) * ((gw - 1) as f32)).clamp(0.0, (gw - 1) as f32 - 1e-4);
        let v = ((wz / world_size + 0.5) * ((gh - 1) as f32)).clamp(0.0, (gh - 1) as f32 - 1e-4);
        let i = u.floor() as usize;
        let j = v.floor() as usize;
        let fu = u - (i as f32);
        let fv = v - (j as f32);
        let o = j * gw + i;
        let a = heights[o];
        let b = heights[o + 1];
        let c = heights[o + gw];
        let d = heights[o + gw + 1];
        a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv
    };

    const BIT_DRY: u8 = 1;
    const BIT_SHALLOW: u8 = 2;
    const BIT_STEEP: u8 = 4;
    const BIT_OCC: u8 = 8;

    let mut h_arr = vec![0.0f32; g * g];
    let mut min_h = vec![0.0f32; g * g];
    let mut slope_arr = vec![0.0f32; g * g];
    let mut flags = vec![0u8; g * g];
    let eps = tile * 0.32;

    let mut dry_cells = 0u32;
    let mut shallow_cells = 0u32;
    let mut deep_cells = 0u32;
    let mut steep_cells = 0u32;

    for gz in 0..g {
        let wz = -half + (gz as f32 + 0.5) * tile;
        for gx in 0..g {
            let wx = -half + (gx as f32 + 0.5) * tile;
            let k = gz * g + gx;
            let h = sample_h(wx, wz);
            let hl = sample_h(wx - eps, wz);
            let hr = sample_h(wx + eps, wz);
            let hu = sample_h(wx, wz - eps);
            let hd = sample_h(wx, wz + eps);
            let dx = (hr - hl) / (2.0 * eps);
            let dz = (hd - hu) / (2.0 * eps);
            let deg = dx.hypot(dz).atan() * (180.0 / std::f32::consts::PI);
            h_arr[k] = h;
            min_h[k] = h.min(hl).min(hr).min(hu).min(hd);
            slope_arr[k] = deg;
            let mut fl = 0u8;
            let depth = sea_level - h;
            if h >= sea_level - 0.02 {
                fl |= BIT_DRY;
                dry_cells += 1;
            } else if (0.02..=0.72).contains(&depth) {
                fl |= BIT_SHALLOW;
                shallow_cells += 1;
            } else {
                deep_cells += 1;
            }
            if deg > rock_slope {
                fl |= BIT_STEEP;
                steep_cells += 1;
            }
            flags[k] = fl;
        }
    }

    let mut counts = [0u32; SLOT_COUNT];
    let mut out = vec![0.0f32; HEADER_FLOATS];

    let mut push = |slot: u8, x: f32, y: f32, z: f32, yaw: f32, sx: f32, sy: f32, sz: f32| {
        out.push(x);
        out.push(y);
        out.push(z);
        out.push(yaw);
        out.push(sx);
        out.push(sy);
        out.push(sz);
        out.push(slot as f32);
        counts[slot as usize] += 1;
    };

    let cell_x = |gx: usize| -half + (gx as f32 + 0.5) * tile;
    let cell_z = |gz: usize| -half + (gz as f32 + 0.5) * tile;
    let has_villages = life_mode == LIFE_VILLAGES || life_mode == LIFE_BOTH;
    let dirs: [(i32, i32, f32); 4] = [
        (1, 0, std::f32::consts::FRAC_PI_2),
        (-1, 0, -std::f32::consts::FRAC_PI_2),
        (0, 1, 0.0),
        (0, -1, std::f32::consts::PI),
    ];

    let mut stair_edge = vec![0u8; g * g];

    if has_villages {
        // 1. Auto-spanning bridges across narrow water channels (2..=6 tiles)
        let mut bridge_spots: Vec<(f32, f32)> = Vec::new();
        for horiz in [true, false] {
            for row in 2..g.saturating_sub(2) {
                let mut col = 1usize;
                while col < g.saturating_sub(3) {
                    let (gxa, gza) = if horiz { (col, row) } else { (row, col) };
                    let ka = gza * g + gxa;
                    if (flags[ka] & BIT_DRY) != 0 && slope_arr[ka] <= 55.0 && h_arr[ka] >= sea_level + 0.04 {
                        let mut span = 0usize;
                        let mut seabed = sea_level;
                        while col + 1 + span < g - 1 && span <= 6 {
                            let (gxw, gzw) = if horiz { (col + 1 + span, row) } else { (row, col + 1 + span) };
                            let kw = gzw * g + gxw;
                            if (flags[kw] & BIT_DRY) != 0 {
                                break;
                            }
                            if h_arr[kw] < seabed {
                                seabed = h_arr[kw];
                            }
                            span += 1;
                        }
                        if (2..=6).contains(&span) && col + 1 + span < g - 1 {
                            let (gxb, gzb) = if horiz { (col + 1 + span, row) } else { (row, col + 1 + span) };
                            let kb = gzb * g + gxb;
                            if (flags[kb] & BIT_DRY) != 0
                                && slope_arr[kb] <= 55.0
                                && h_arr[kb] >= sea_level + 0.04
                                && (h_arr[ka] - h_arr[kb]).abs() <= 1.25
                            {
                                let mx = (cell_x(gxa) + cell_x(gxb)) * 0.5;
                                let mz = (cell_z(gza) + cell_z(gzb)) * 0.5;
                                let too_close = bridge_spots.iter().any(|&(bx, bz)| (bx - mx).hypot(bz - mz) < tile * 4.2);
                                if !too_close {
                                    let deck_y = (h_arr[ka].min(h_arr[kb]) + 0.05).max(sea_level + 0.22);
                                    let pier_depth = (deck_y - seabed + 0.15).max(0.7);
                                    let gap_len = (span as f32 + 0.95) * tile;
                                    let yaw = if horiz { std::f32::consts::FRAC_PI_2 } else { 0.0 };
                                    push(SLOT_BRIDGE_SPAN, mx, deck_y, mz, yaw, tile * 0.85, pier_depth, gap_len);
                                    bridge_spots.push((mx, mz));
                                    flags[ka] |= BIT_OCC;
                                    flags[kb] |= BIT_OCC;
                                    for s in 1..=span {
                                        let (gxw, gzw) = if horiz { (col + s, row) } else { (row, col + s) };
                                        flags[gzw * g + gxw] |= BIT_OCC;
                                    }
                                }
                                col += span + 1;
                                continue;
                            }
                        }
                    }
                    col += 1;
                }
            }
        }

        // 2. Staircases linking adjacent habitable terraces
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_DRY) == 0 || (flags[k] & BIT_OCC) != 0 {
                    continue;
                }
                if slope_arr[k] > rock_slope * 1.15 {
                    continue;
                }
                if hash2(gx as i32, gz as i32, seed_i.wrapping_mul(41).wrapping_add(19)) > 0.34 {
                    continue;
                }
                let mut best_dir: i32 = -1;
                let mut best_rise = 0.0f32;
                for (di, &(dx, dz, _)) in dirs.iter().enumerate() {
                    let nx = (gx as i32 + dx) as usize;
                    let nz = (gz as i32 + dz) as usize;
                    let nk = nz * g + nx;
                    if (flags[nk] & BIT_DRY) == 0 || (flags[nk] & BIT_OCC) != 0 {
                        continue;
                    }
                    let rise = h_arr[nk] - h_arr[k];
                    if (0.28..=1.35).contains(&rise) && rise > best_rise {
                        best_rise = rise;
                        best_dir = di as i32;
                    }
                }
                if best_dir >= 0 {
                    let di = best_dir as usize;
                    let (dx, dz, yaw) = dirs[di];
                    let nx = (gx as i32 + dx) as usize;
                    let nz = (gz as i32 + dz) as usize;
                    let nk = nz * g + nx;
                    let sx = (cell_x(gx) + cell_x(nx)) * 0.5;
                    let sz = (cell_z(gz) + cell_z(nz)) * 0.5;
                    push(SLOT_STAIRS, sx, h_arr[k] - 0.03, sz, yaw, tile * 0.68, best_rise + 0.08, tile * 1.04);
                    flags[k] |= BIT_OCC;
                    stair_edge[k] |= 1 << di;
                    stair_edge[nk] |= 1 << (di ^ 1);
                }
            }
        }

        // 3. Retaining walls along steep terrace drops
        let wall_thresh = (bh * 0.62).max(0.42);
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_DRY) == 0 || slope_arr[k] > rock_slope * 1.35 {
                    continue;
                }
                for (di, &(dx, dz, yaw)) in dirs.iter().enumerate() {
                    if (stair_edge[k] & (1 << di)) != 0 {
                        continue;
                    }
                    let nx = gx as i32 + dx;
                    let nz = gz as i32 + dz;
                    if nx < 0 || nx >= g as i32 || nz < 0 || nz >= g as i32 {
                        continue;
                    }
                    let nk = (nz as usize) * g + (nx as usize);
                    let drop = h_arr[k] - h_arr[nk];
                    if (wall_thresh..=3.6).contains(&drop) {
                        let ex = cell_x(gx) + (dx as f32) * tile * 0.48;
                        let ez = cell_z(gz) + (dz as f32) * tile * 0.48;
                        let base_y = h_arr[nk] - 0.12;
                        let wall_h = (h_arr[k] - base_y) + 0.10;
                        push(SLOT_RETAINING_WALL, ex, base_y, ez, yaw, tile * 1.02, wall_h, tile * 0.28);
                    }
                }
            }
        }

        // 4. Wooden docks jutting off low shoreline tiles into adjacent water
        let mut dock_spots: Vec<(f32, f32)> = Vec::new();
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_DRY) == 0 || (flags[k] & BIT_STEEP) != 0 || (flags[k] & BIT_OCC) != 0 {
                    continue;
                }
                if h_arr[k] > sea_level + 0.90 {
                    continue;
                }
                for &(dx, dz, yaw) in &dirs {
                    let nx = (gx as i32 + dx) as usize;
                    let nz = (gz as i32 + dz) as usize;
                    let nk = nz * g + nx;
                    if (flags[nk] & BIT_DRY) != 0 || (flags[nk] & BIT_OCC) != 0 {
                        continue;
                    }
                    if sea_level - h_arr[nk] < 0.12 {
                        continue;
                    }
                    let wx = cell_x(gx) + (dx as f32) * tile * 0.62;
                    let wz = cell_z(gz) + (dz as f32) * tile * 0.62;
                    if dock_spots.iter().any(|&(px, pz)| (px - wx).hypot(pz - wz) < tile * 2.5) {
                        continue;
                    }
                    let roll = hash2(gx as i32, gz as i32, seed_i.wrapping_mul(73).wrapping_add(5));
                    if roll < 0.48 || dock_spots.is_empty() {
                        push(SLOT_DOCK, wx, sea_level + 0.12, wz, yaw, tile * 0.72, tile * 0.95, tile * 1.15);
                        dock_spots.push((wx, wz));
                        flags[nk] |= BIT_OCC;
                        break;
                    }
                }
            }
        }

        // 5. Waterfront houses on low dry shoreline tiles
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_DRY) == 0 || (flags[k] & BIT_STEEP) != 0 || (flags[k] & BIT_OCC) != 0 {
                    continue;
                }
                if h_arr[k] > sea_level + 1.15 {
                    continue;
                }
                let mut water_yaw: Option<f32> = None;
                for &(dx, dz, yaw) in &dirs {
                    let nk = ((gz as i32 + dz) as usize) * g + ((gx as i32 + dx) as usize);
                    if (flags[nk] & BIT_DRY) == 0 {
                        water_yaw = Some(yaw);
                        break;
                    }
                }
                if let Some(yaw) = water_yaw {
                    if hash2(gx as i32, gz as i32, seed_i.wrapping_mul(131).wrapping_add(11)) > 0.68 {
                        continue;
                    }
                    let sc = 0.86 + hash2(gx as i32, gz as i32, seed_i.wrapping_mul(17).wrapping_add(3)) * 0.24;
                    push(SLOT_WATERFRONT_HOUSE, cell_x(gx), min_h[k], cell_z(gz), yaw, tile * sc, tile * sc, tile * sc);
                    flags[k] |= BIT_OCC;
                }
            }
        }

        // 6. Stilt houses on shallow submerged shelves adjacent to dry land
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_SHALLOW) == 0 || (flags[k] & BIT_OCC) != 0 {
                    continue;
                }
                let mut face_yaw: Option<f32> = None;
                for &(dx, dz, yaw) in &dirs {
                    let nk = ((gz as i32 + dz) as usize) * g + ((gx as i32 + dx) as usize);
                    if (flags[nk] & BIT_DRY) != 0 {
                        face_yaw = Some(yaw + std::f32::consts::PI);
                        break;
                    }
                }
                if let Some(yaw) = face_yaw {
                    if hash2(gx as i32, gz as i32, seed_i.wrapping_mul(193).wrapping_add(29)) > 0.58 {
                        continue;
                    }
                    let sc = 0.84 + hash2(gx as i32, gz as i32, seed_i.wrapping_mul(29).wrapping_add(7)) * 0.22;
                    push(SLOT_STILT_HOUSE, cell_x(gx), sea_level + 0.22, cell_z(gz), yaw, tile * sc, tile * sc, tile * sc);
                    flags[k] |= BIT_OCC;
                }
            }
        }

        // 7. Inland village buildings (house, cottage, tower, shed)
        for gz in 1..g - 1 {
            for gx in 1..g - 1 {
                let k = gz * g + gx;
                if (flags[k] & BIT_DRY) == 0 || (flags[k] & BIT_STEEP) != 0 || (flags[k] & BIT_OCC) != 0 {
                    continue;
                }
                if slope_arr[k] > rock_slope * 0.86 {
                    continue;
                }
                if hash2(gx as i32, gz as i32, seed_i.wrapping_mul(257).wrapping_add(41)) > 0.58 {
                    continue;
                }
                let r2 = hash2(gx as i32, gz as i32, seed_i.wrapping_mul(313).wrapping_add(7));
                let yaw = (hash2(gx as i32, gz as i32, seed_i.wrapping_mul(89).wrapping_add(13)) * 4.0).floor()
                    * std::f32::consts::FRAC_PI_2;
                let sc = 0.82 + hash2(gx as i32, gz as i32, seed_i.wrapping_mul(53).wrapping_add(23)) * 0.28;
                let slot = if h_arr[k] > sea_level + 1.85 && r2 < 0.26 {
                    SLOT_TOWER
                } else if r2 < 0.52 {
                    SLOT_HOUSE
                } else if r2 < 0.82 {
                    SLOT_COTTAGE
                } else {
                    SLOT_SHED
                };
                push(slot, cell_x(gx), min_h[k], cell_z(gz), yaw, tile * sc, tile * sc, tile * sc);
                flags[k] |= BIT_OCC;
            }
        }
    }

    // 8. Forests (trees on remaining dry habitable tiles)
    let tree_density = match life_mode {
        LIFE_FORESTS => 0.78,
        LIFE_BOTH => 0.62,
        _ => 0.16,
    };
    let con = clamp01(conifer_ratio);
    for gz in 1..g - 1 {
        for gx in 1..g - 1 {
            let k = gz * g + gx;
            if (flags[k] & BIT_DRY) == 0 || slope_arr[k] > rock_slope * 1.35 || (flags[k] & BIT_OCC) != 0 {
                continue;
            }
            if h_arr[k] < sea_level + 0.08 {
                continue;
            }
            if hash2(gx as i32, gz as i32, seed_i.wrapping_mul(401).wrapping_add(61)) > tree_density {
                continue;
            }
            let jx = (hash2(gx as i32, gz as i32, seed_i.wrapping_mul(431).wrapping_add(3)) - 0.5) * tile * 0.48;
            let jz = (hash2(gx as i32, gz as i32, seed_i.wrapping_mul(461).wrapping_add(9)) - 0.5) * tile * 0.48;
            let wx = cell_x(gx) + jx;
            let wz = cell_z(gz) + jz;
            let y = sample_h(wx, wz);
            if y < sea_level + 0.06 {
                continue;
            }
            let sc = 0.72 + hash2(gx as i32, gz as i32, seed_i.wrapping_mul(503).wrapping_add(17)) * 0.62;
            let yaw = hash2(gx as i32, gz as i32, seed_i.wrapping_mul(521).wrapping_add(31)) * std::f32::consts::TAU;
            let sx = tile * sc * (1.12 - con * 0.24);
            let sy = tile * sc * (0.88 + con * 0.42);
            push(SLOT_TREE, wx, y, wz, yaw, sx, sy, sx);
            flags[k] |= BIT_OCC;
        }
    }

    // Write compact 16-float summary header
    for (i, &c) in counts.iter().enumerate() {
        out[i] = c as f32;
    }
    out[11] = dry_cells as f32;
    out[12] = shallow_cells as f32;
    out[13] = deep_cells as f32;
    out[14] = steep_cells as f32;
    out[15] = ((out.len() - HEADER_FLOATS) / 8) as f32;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a synthetic two-island + coastal-shelf + terraced-cliff heightfield for unit tests.
    fn synthetic_archipelago(n: usize) -> Vec<f32> {
        let mut h = vec![-1.2f32; n * n];
        for j in 0..n {
            let vz = (j as f32 / (n - 1) as f32 - 0.5) * 2.0;
            for i in 0..n {
                let vx = (i as f32 / (n - 1) as f32 - 0.5) * 2.0;
                // West island and East island with gentle coastal shelves & terraced peaks, separated by a 3-tile channel
                let west = 2.4 * (-(((vx + 0.48) / 0.46).powi(2) + (vz / 0.56).powi(2))).exp();
                let east = 2.0 * (-(((vx - 0.48) / 0.42).powi(2) + (vz / 0.52).powi(2))).exp();
                let shelf = 0.90 * (-((vx / 0.85).powi(2) + (vz / 0.80).powi(2))).exp();
                let mut v = -1.15 + west.max(east) + shelf * 0.55;
                // Carve crisp channel at vx = 0.0
                let ch = (-((vx / 0.12).powi(2))).exp();
                v -= ch * 2.1;
                h[j * n + i] = v;
            }
        }
        h
    }

    #[test]
    fn test_js_parity_fixture() {
        let h = synthetic_archipelago(65);
        let out = topo_solve_structures(&h, 65, 65, 20.0, 0.35, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        let counts: Vec<u32> = out[0..11].iter().map(|&v| v as u32).collect();
        println!(
            "RUST_PARITY: counts={:?} dry={} shallow={} deep={} steep={} total={}",
            counts, out[11] as u32, out[12] as u32, out[13] as u32, out[14] as u32, out[15] as u32
        );
        assert!(out[15] > 20.0);
    }

    #[test]
    fn test_determinism() {
        let h = synthetic_archipelago(65);
        let a = topo_solve_structures(&h, 65, 65, 20.0, 0.35, 0.45, LIFE_VILLAGES, 7, 34.0, 0.8);
        let b = topo_solve_structures(&h, 65, 65, 20.0, 0.35, 0.45, LIFE_VILLAGES, 7, 34.0, 0.8);
        assert_eq!(a, b);
        assert!(a[15] > 15.0, "expected reactive structures, got {}", a[15]);
    }

    #[test]
    fn test_terracing_smooth_vs_stepped() {
        let raw = vec![0.0, 0.2, 0.49, 0.51, 0.8, 1.1];
        let smooth = topo_terrace_height(&raw, 0.0, 1.0);
        assert_eq!(smooth, raw);
        let stepped = topo_terrace_height(&raw, 0.5, 1.0);
        // 0.0 and 0.15 both snap to terrace 0.0; 0.8 -> 1.0
        assert!((stepped[0] - 0.0).abs() < 1e-5);
        assert!((stepped[5] - 1.0).abs() < 1e-5);
    }

    #[test]
    fn test_sculpt_brush_build_cut_island() {
        let n = 33usize;
        let base = vec![0.0f32; n * n];
        let off = vec![0.0f32; n * n];
        let built = topo_sculpt_brush(&off, &base, n as u32, 20.0, 0.0, 0.0, SCULPT_BUILD, 2.5, 1.0, 0.5);
        let center = (n / 2) * n + (n / 2);
        assert!(built[center] > 0.25, "build should raise center: {}", built[center]);

        let cut = topo_sculpt_brush(&built, &base, n as u32, 20.0, 0.0, 0.0, SCULPT_CUT, 2.5, 2.0, 0.5);
        assert!(cut[center] < 0.0, "cut should carve below zero: {}", cut[center]);

        let isl = topo_sculpt_brush(&off, &base, n as u32, 20.0, 0.0, 0.0, SCULPT_ISLAND, 2.5, 1.2, 0.5);
        assert!(isl[center] > 0.4, "island should raise plateau: {}", isl[center]);
    }

    #[test]
    fn test_high_sea_spawns_docks_and_stilt_houses() {
        let h = synthetic_archipelago(65);
        let out = topo_solve_structures(&h, 65, 65, 20.0, 0.45, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        assert!(out[SLOT_DOCK as usize] >= 1.0, "expected docks, got {}", out[SLOT_DOCK as usize]);
        assert!(out[SLOT_STILT_HOUSE as usize] >= 1.0, "expected stilt houses, got {}", out[SLOT_STILT_HOUSE as usize]);
        assert!(out[SLOT_WATERFRONT_HOUSE as usize] >= 1.0, "expected waterfront houses, got {}", out[SLOT_WATERFRONT_HOUSE as usize]);
    }

    #[test]
    fn test_low_sea_spawns_more_retaining_walls_and_stairs() {
        let h = topo_terrace_height(&synthetic_archipelago(65), 0.45, 1.0);
        let high = topo_solve_structures(&h, 65, 65, 20.0, 0.55, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        let low = topo_solve_structures(&h, 65, 65, 20.0, -0.55, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        assert!(
            low[SLOT_RETAINING_WALL as usize] > high[SLOT_RETAINING_WALL as usize],
            "expected more retaining walls at low sea ({}) than high sea ({})",
            low[SLOT_RETAINING_WALL as usize],
            high[SLOT_RETAINING_WALL as usize]
        );
        assert!(low[SLOT_STAIRS as usize] >= 2.0, "expected staircases at low sea, got {}", low[SLOT_STAIRS as usize]);
        assert!(low[14] > 0.0, "expected steep cliff cells detected");
    }

    #[test]
    fn test_narrow_channel_bridge_detection() {
        let h = synthetic_archipelago(65);
        let out = topo_solve_structures(&h, 65, 65, 20.0, 0.30, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        assert!(
            out[SLOT_BRIDGE_SPAN as usize] >= 1.0,
            "expected auto-spanning bridge across narrow channel, got {}",
            out[SLOT_BRIDGE_SPAN as usize]
        );
    }

    #[test]
    fn test_life_mode_forests_vs_villages() {
        let h = synthetic_archipelago(65);
        let forests = topo_solve_structures(&h, 65, 65, 20.0, 0.30, 0.45, LIFE_FORESTS, 1, 34.0, 0.8);
        let villages = topo_solve_structures(&h, 65, 65, 20.0, 0.30, 0.45, LIFE_VILLAGES, 1, 34.0, 0.8);
        let forest_buildings: f32 = forests[0..10].iter().sum();
        assert_eq!(forest_buildings, 0.0, "forests mode must have zero village structures");
        assert!(forests[SLOT_TREE as usize] > 20.0, "forests mode must spawn trees");
        let village_buildings: f32 = villages[0..10].iter().sum();
        assert!(village_buildings > 15.0, "villages mode must spawn settlement structures");
    }
}
