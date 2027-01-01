// Original MIT code. Zero external crates — pure Rust std.
// Native C-ABI kernels loaded by Python via ctypes (meshforge/native_bridge.py).

use std::collections::HashMap;
use std::slice;

// Deterministic SplitMix64 PRNG so Python fallback and Rust produce fast, reproducible layouts.
struct Rng {
    state: u64,
}
impl Rng {
    fn new(seed: u64) -> Self {
        Self { state: seed ^ 0x9E37_79B9_7F4A_7C15 }
    }
    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    #[inline]
    fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) / 16777216.0
    }
    #[inline]
    fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.next_f32()
    }
}

/// Generate deterministic crowd agent placements with spatial-grid minimum spacing.
///
/// shape: 0 = rect (half_x, half_z), 1 = circle (radius = half_x), 2 = spline/path (pts_ptr, pts_len, corridor_width = half_z)
/// out_buf: caller-allocated f32 array of length max_count * 7:
///   [x, z, yaw, scale, variant_idx_f32, speed, phase] per agent.
/// Returns actual number of placed agents.
#[no_mangle]
pub extern "C" fn ethri_crowd_generate(
    seed: u64,
    target_count: u32,
    shape: u32,
    center_x: f32,
    center_z: f32,
    half_x: f32,
    half_z: f32,
    spacing: f32,
    scale_min: f32,
    scale_max: f32,
    variant_count: u32,
    pts_ptr: *const f32,
    pts_len: u32,
    out_buf: *mut f32,
    max_count: u32,
) -> u32 {
    if out_buf.is_null() || target_count == 0 || max_count == 0 {
        return 0;
    }
    let want = target_count.min(max_count) as usize;
    let out = unsafe { slice::from_raw_parts_mut(out_buf, want * 7) };
    let spline: &[f32] = if !pts_ptr.is_null() && pts_len >= 4 {
        unsafe { slice::from_raw_parts(pts_ptr, pts_len as usize) }
    } else {
        &[]
    };

    let mut rng = Rng::new(seed);
    let sp = spacing.max(0.1);
    let sp2 = sp * sp;
    let cell = sp.max(0.5);
    let inv_cell = 1.0 / cell;
    let mut grid: HashMap<(i32, i32), Vec<(f32, f32)>> = HashMap::with_capacity(want);

    let variants = variant_count.max(1);
    let s_lo = scale_min.min(scale_max).max(0.1);
    let s_hi = scale_min.max(scale_max).max(s_lo);
    let max_attempts = (want * 12).max(200);
    let mut placed: usize = 0;

    for _ in 0..max_attempts {
        if placed >= want {
            break;
        }
        let (x, z) = if shape == 1 {
            // Circle
            let r = half_x.max(0.5) * rng.next_f32().sqrt();
            let a = rng.next_f32() * std::f32::consts::TAU;
            (center_x + r * a.cos(), center_z + r * a.sin())
        } else if shape == 2 && spline.len() >= 4 {
            // Polyline / spline corridor
            let segs = (spline.len() / 2) - 1;
            let seg = (rng.next_u64() as usize) % segs;
            let t = rng.next_f32();
            let x0 = spline[seg * 2];
            let z0 = spline[seg * 2 + 1];
            let x1 = spline[(seg + 1) * 2];
            let z1 = spline[(seg + 1) * 2 + 1];
            let dx = x1 - x0;
            let dz = z1 - z0;
            let len = (dx * dx + dz * dz).sqrt().max(1e-4);
            let nx = -dz / len;
            let nz = dx / len;
            let off = rng.range(-half_z.max(0.5), half_z.max(0.5));
            (x0 + dx * t + nx * off, z0 + dz * t + nz * off)
        } else {
            // Rectangle
            (
                center_x + rng.range(-half_x.max(0.5), half_x.max(0.5)),
                center_z + rng.range(-half_z.max(0.5), half_z.max(0.5)),
            )
        };

        let cx = (x * inv_cell).floor() as i32;
        let cz = (z * inv_cell).floor() as i32;
        let mut ok = true;
        'nbr: for ix in (cx - 1)..=(cx + 1) {
            for iz in (cz - 1)..=(cz + 1) {
                if let Some(bucket) = grid.get(&(ix, iz)) {
                    for &(ox, oz) in bucket {
                        let ddx = x - ox;
                        let ddz = z - oz;
                        if ddx * ddx + ddz * ddz < sp2 {
                            ok = false;
                            break 'nbr;
                        }
                    }
                }
            }
        }
        if !ok {
            continue;
        }
        grid.entry((cx, cz)).or_default().push((x, z));

        let yaw = rng.next_f32() * std::f32::consts::TAU;
        let scale = rng.range(s_lo, s_hi);
        let variant = ((rng.next_u64() as u32) % variants) as f32;
        let speed = rng.range(0.75, 1.55);
        let phase = rng.next_f32() * std::f32::consts::TAU;

        let base = placed * 7;
        out[base] = x;
        out[base + 1] = z;
        out[base + 2] = yaw;
        out[base + 3] = scale;
        out[base + 4] = variant;
        out[base + 5] = speed;
        out[base + 6] = phase;
        placed += 1;
    }

    placed as u32
}

/// Advance crowd agents in-place by dt seconds with wandering + spatial-hash neighbor avoidance.
/// state_buf: f32 array of length count * 7: [x, z, yaw, scale, variant, speed, phase]
#[no_mangle]
pub extern "C" fn ethri_crowd_step(
    state_buf: *mut f32,
    count: u32,
    dt: f32,
    center_x: f32,
    center_z: f32,
    half_x: f32,
    half_z: f32,
    avoid_radius: f32,
    wander_strength: f32,
) {
    if state_buf.is_null() || count == 0 || dt <= 0.0 {
        return;
    }
    let n = count as usize;
    let buf = unsafe { slice::from_raw_parts_mut(state_buf, n * 7) };
    let r = avoid_radius.max(0.25);
    let r2 = r * r;
    let inv_cell = 1.0 / r.max(0.5);

    let mut grid: HashMap<(i32, i32), Vec<usize>> = HashMap::with_capacity(n);
    for i in 0..n {
        let x = buf[i * 7];
        let z = buf[i * 7 + 1];
        grid.entry(((x * inv_cell).floor() as i32, (z * inv_cell).floor() as i32))
            .or_default()
            .push(i);
    }

    let mut next_xz = vec![0.0f32; n * 3]; // x, z, yaw
    let hx = half_x.max(1.0);
    let hz = half_z.max(1.0);

    for i in 0..n {
        let base = i * 7;
        let x = buf[base];
        let z = buf[base + 1];
        let mut yaw = buf[base + 2];
        let speed = buf[base + 5];
        let phase = buf[base + 6] + dt * 1.4;
        buf[base + 6] = phase;

        // Smooth deterministic wander steer
        yaw += (phase * 0.73 + (i as f32) * 0.37).sin() * wander_strength * dt;
        let mut vx = yaw.sin() * speed;
        let mut vz = yaw.cos() * speed;

        // Spatial-hash neighbor separation
        let cx = (x * inv_cell).floor() as i32;
        let cz = (z * inv_cell).floor() as i32;
        let mut rx = 0.0f32;
        let mut rz = 0.0f32;
        for ix in (cx - 1)..=(cx + 1) {
            for iz in (cz - 1)..=(cz + 1) {
                if let Some(bucket) = grid.get(&(ix, iz)) {
                    for &j in bucket {
                        if j == i {
                            continue;
                        }
                        let dx = x - buf[j * 7];
                        let dz = z - buf[j * 7 + 1];
                        let d2 = dx * dx + dz * dz;
                        if d2 > 1e-6 && d2 < r2 {
                            let d = d2.sqrt();
                            let push = (r - d) / r;
                            rx += (dx / d) * push * 2.4;
                            rz += (dz / d) * push * 2.4;
                        }
                    }
                }
            }
        }
        vx += rx;
        vz += rz;

        // Soft containment inside bounds
        let lx = x - center_x;
        let lz = z - center_z;
        if lx > hx { vx -= (lx - hx) * 2.0; }
        if lx < -hx { vx -= (lx + hx) * 2.0; }
        if lz > hz { vz -= (lz - hz) * 2.0; }
        if lz < -hz { vz -= (lz + hz) * 2.0; }

        let vlen = (vx * vx + vz * vz).sqrt();
        if vlen > 0.05 {
            yaw = vx.atan2(vz);
        }
        next_xz[i * 3] = x + vx * dt;
        next_xz[i * 3 + 1] = z + vz * dt;
        next_xz[i * 3 + 2] = yaw;
    }

    for i in 0..n {
        let base = i * 7;
        buf[base] = next_xz[i * 3];
        buf[base + 1] = next_xz[i * 3 + 1];
        buf[base + 2] = next_xz[i * 3 + 2];
    }
}

// ---- 2D value noise for PCG ----
#[inline]
fn hash2(ix: i32, iz: i32, seed: u64) -> f32 {
    let mut h = (ix as i64 as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (iz as i64 as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9)
        ^ seed;
    h = (h ^ (h >> 30)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((h >> 40) as f32) / 16777216.0
}

fn value_noise_2d(x: f32, z: f32, seed: u64) -> f32 {
    let ix = x.floor() as i32;
    let iz = z.floor() as i32;
    let fx = x - ix as f32;
    let fz = z - iz as f32;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uz = fz * fz * (3.0 - 2.0 * fz);
    let a = hash2(ix, iz, seed);
    let b = hash2(ix + 1, iz, seed);
    let c = hash2(ix, iz + 1, seed);
    let d = hash2(ix + 1, iz + 1, seed);
    a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz
}

/// Deterministic PCG point sampler + terrain height/slope + noise + exclusion zone filter.
///
/// height_ptr: optional flattened heightmap grid (grid_n * grid_n) covering [hm_min_x..hm_max_x, hm_min_z..hm_max_z].
/// excl_ptr: optional exclusion circles [cx, cz, radius] * excl_count.
/// weights_ptr: weighted asset pick table (length asset_count).
/// out_buf: f32 array of length max_points * 6: [x, y, z, yaw, scale, asset_idx_f32].
#[no_mangle]
pub extern "C" fn ethri_pcg_sample(
    seed: u64,
    center_x: f32,
    center_z: f32,
    half_x: f32,
    half_z: f32,
    spacing: f32,
    jitter: f32,
    noise_scale: f32,
    noise_threshold: f32,
    min_height: f32,
    max_height: f32,
    max_slope_deg: f32,
    scale_min: f32,
    scale_max: f32,
    height_ptr: *const f32,
    grid_n: u32,
    hm_min_x: f32,
    hm_max_x: f32,
    hm_min_z: f32,
    hm_max_z: f32,
    excl_ptr: *const f32,
    excl_count: u32,
    weights_ptr: *const f32,
    asset_count: u32,
    out_buf: *mut f32,
    max_points: u32,
) -> u32 {
    if out_buf.is_null() || max_points == 0 {
        return 0;
    }
    let out = unsafe { slice::from_raw_parts_mut(out_buf, max_points as usize * 6) };
    let hmap: &[f32] = if !height_ptr.is_null() && grid_n >= 2 {
        unsafe { slice::from_raw_parts(height_ptr, (grid_n * grid_n) as usize) }
    } else {
        &[]
    };
    let excl: &[f32] = if !excl_ptr.is_null() && excl_count > 0 {
        unsafe { slice::from_raw_parts(excl_ptr, excl_count as usize * 3) }
    } else {
        &[]
    };
    let weights: &[f32] = if !weights_ptr.is_null() && asset_count > 0 {
        unsafe { slice::from_raw_parts(weights_ptr, asset_count as usize) }
    } else {
        &[]
    };
    let total_w: f32 = weights.iter().map(|&w| w.max(0.0)).sum();

    let mut rng = Rng::new(seed);
    let step = spacing.max(0.5);
    let jit = jitter.clamp(0.0, 0.95) * step * 0.5;
    let nx_steps = ((half_x * 2.0) / step).ceil().max(1.0) as i32;
    let nz_steps = ((half_z * 2.0) / step).ceil().max(1.0) as i32;
    let x_start = center_x - half_x;
    let z_start = center_z - half_z;
    let nscale = noise_scale.max(0.001);
    let gn = grid_n as i32;
    let span_x = (hm_max_x - hm_min_x).max(1e-4);
    let span_z = (hm_max_z - hm_min_z).max(1e-4);

    let sample_h = |wx: f32, wz: f32| -> (f32, f32) {
        if hmap.is_empty() {
            return (0.0, 0.0);
        }
        let u = ((wx - hm_min_x) / span_x).clamp(0.0, 1.0) * (gn - 1) as f32;
        let v = ((wz - hm_min_z) / span_z).clamp(0.0, 1.0) * (gn - 1) as f32;
        let ix = (u.floor() as i32).clamp(0, gn - 2);
        let iz = (v.floor() as i32).clamp(0, gn - 2);
        let fx = u - ix as f32;
        let fz = v - iz as f32;
        let idx = |cx: i32, cz: i32| -> f32 { hmap[(cz * gn + cx) as usize] };
        let h00 = idx(ix, iz);
        let h10 = idx(ix + 1, iz);
        let h01 = idx(ix, iz + 1);
        let h11 = idx(ix + 1, iz + 1);
        let h = h00 + (h10 - h00) * fx + (h01 - h00) * fz + (h00 - h10 - h01 + h11) * fx * fz;
        let dx_world = span_x / (gn - 1) as f32;
        let dz_world = span_z / (gn - 1) as f32;
        let gx = ((h10 - h00) * (1.0 - fz) + (h11 - h01) * fz) / dx_world;
        let gz = ((h01 - h00) * (1.0 - fx) + (h11 - h10) * fx) / dz_world;
        let slope_deg = (gx * gx + gz * gz).sqrt().atan().to_degrees();
        (h, slope_deg)
    };

    let mut count: usize = 0;
    let max_n = max_points as usize;

    'outer: for ix in 0..nx_steps {
        for iz in 0..nz_steps {
            if count >= max_n {
                break 'outer;
            }
            let wx = x_start + (ix as f32 + 0.5) * step + rng.range(-jit, jit);
            let wz = z_start + (iz as f32 + 0.5) * step + rng.range(-jit, jit);

            if noise_threshold > 0.0 {
                let nv = value_noise_2d(wx * nscale, wz * nscale, seed);
                if nv < noise_threshold {
                    continue;
                }
            }

            let (wy, slope_deg) = sample_h(wx, wz);
            if wy < min_height || wy > max_height || slope_deg > max_slope_deg {
                continue;
            }

            let mut excluded = false;
            for k in 0..(excl_count as usize) {
                let ex = excl[k * 3];
                let ez = excl[k * 3 + 1];
                let er = excl[k * 3 + 2];
                let ddx = wx - ex;
                let ddz = wz - ez;
                if ddx * ddx + ddz * ddz < er * er {
                    excluded = true;
                    break;
                }
            }
            if excluded {
                continue;
            }

            let mut pick = 0u32;
            if total_w > 0.0 {
                let mut r = rng.next_f32() * total_w;
                for (ai, &w) in weights.iter().enumerate() {
                    r -= w.max(0.0);
                    if r <= 0.0 {
                        pick = ai as u32;
                        break;
                    }
                }
            }

            let base = count * 6;
            out[base] = wx;
            out[base + 1] = wy;
            out[base + 2] = wz;
            out[base + 3] = rng.next_f32() * std::f32::consts::TAU;
            out[base + 4] = rng.range(scale_min.min(scale_max).max(0.1), scale_min.max(scale_max).max(0.1));
            out[base + 5] = pick as f32;
            count += 1;
        }
    }

    count as u32
}


// ============================================================================
// Ethri Particle System (v31): Emitter + Hair native kernels (Original MIT)
// ============================================================================

/// Step Newtonian emitter particles with substeps, all 7 force field types,
/// Brownian motion, drag, damping, ground + sphere colliders, and collision event recording.
///
/// state_ptr: flat f32 array, stride 10 per particle:
///   [px, py, pz, vx, vy, vz, age, max_age, seed_f, alive_flag]
/// fields_ptr: flat f32 array, stride 12 per force field:
///   [type_id (0=wind,1=turb,2=vortex,3=attract,4=repulse,5=drag,6=vector),
///    fx, fy, fz, dx, dy, dz, strength, falloff, radius, noise_scale, weight]
/// colliders_ptr: flat f32 array, stride 4 per sphere collider: [cx, cy, cz, radius]
/// hits_out_ptr: u32 array receiving indices of particles that collided this step
/// Returns number of collision hits recorded (up to max_hits).
#[no_mangle]
pub extern "C" fn ethri_particles_step_emitter(
    state_ptr: *mut f32,
    count: u32,
    dt: f32,
    substeps: u32,
    gx: f32, gy: f32, gz: f32,
    mass: f32,
    drag: f32,
    damping: f32,
    brownian: f32,
    ground_enabled: u32,
    ground_y: f32,
    bounce: f32,
    friction: f32,
    stickiness: f32,
    coll_rand: f32,
    die_on_hit: u32,
    fields_ptr: *const f32,
    field_count: u32,
    colliders_ptr: *const f32,
    collider_count: u32,
    step_seed: u64,
    hits_out_ptr: *mut u32,
    max_hits: u32,
) -> u32 {
    if state_ptr.is_null() || count == 0 {
        return 0;
    }
    let n = count as usize;
    let state = unsafe { slice::from_raw_parts_mut(state_ptr, n * 10) };
    let fields: &[f32] = if !fields_ptr.is_null() && field_count > 0 {
        unsafe { slice::from_raw_parts(fields_ptr, field_count as usize * 12) }
    } else {
        &[]
    };
    let colliders: &[f32] = if !colliders_ptr.is_null() && collider_count > 0 {
        unsafe { slice::from_raw_parts(colliders_ptr, collider_count as usize * 4) }
    } else {
        &[]
    };
    let hits_out: &mut [u32] = if !hits_out_ptr.is_null() && max_hits > 0 {
        unsafe { slice::from_raw_parts_mut(hits_out_ptr, max_hits as usize) }
    } else {
        &mut []
    };

    let subs = substeps.clamp(1, 16);
    let sub_dt = dt / subs as f32;
    let inv_mass = 1.0 / mass.max(0.01);
    let damp_factor = (1.0 - damping.clamp(0.0, 0.99)).powf(1.0 / subs as f32);
    let mut hit_count: usize = 0;

    for i in 0..n {
        let base = i * 10;
        if state[base + 9] < 0.5 {
            continue;
        }
        let mut px = state[base];
        let mut py = state[base + 1];
        let mut pz = state[base + 2];
        let mut vx = state[base + 3];
        let mut vy = state[base + 4];
        let mut vz = state[base + 5];
        let mut age = state[base + 6];
        let max_age = state[base + 7];
        let pseed = (state[base + 8].to_bits() as u64) ^ step_seed ^ ((i as u64).wrapping_mul(0x9E3779B97F4A7C15));
        let mut rng = Rng::new(pseed);
        let mut collided = false;
        let mut alive = true;

        for _ in 0..subs {
            let mut ax = gx;
            let mut ay = gy;
            let mut az = gz;

            // Force fields
            for f in 0..(field_count as usize) {
                let fb = f * 12;
                let ftype = fields[fb] as i32;
                let fx = fields[fb + 1];
                let fy = fields[fb + 2];
                let fz = fields[fb + 3];
                let dx = fields[fb + 4];
                let dy = fields[fb + 5];
                let dz = fields[fb + 6];
                let strength = fields[fb + 7] * fields[fb + 11];
                let falloff = fields[fb + 8].max(0.0);
                let radius = fields[fb + 9].max(0.01);
                let nscale = fields[fb + 10].max(0.01);

                let rx = px - fx;
                let ry = py - fy;
                let rz = pz - fz;
                let dist = (rx * rx + ry * ry + rz * rz).sqrt();
                if dist > radius {
                    continue;
                }
                let atten = if falloff > 0.0 {
                    (1.0 - (dist / radius)).clamp(0.0, 1.0).powf(falloff)
                } else {
                    1.0
                };
                let s = strength * atten * inv_mass;

                match ftype {
                    0 => { // wind
                        ax += dx * s; ay += dy * s; az += dz * s;
                    }
                    1 => { // turbulence
                        let nx = value_noise_2d(px * nscale + age * 0.07, pz * nscale, step_seed ^ 11) * 2.0 - 1.0;
                        let ny = value_noise_2d(py * nscale, px * nscale + age * 0.07, step_seed ^ 29) * 2.0 - 1.0;
                        let nz = value_noise_2d(pz * nscale + age * 0.07, py * nscale, step_seed ^ 53) * 2.0 - 1.0;
                        ax += nx * s; ay += ny * s; az += nz * s;
                    }
                    2 => { // vortex around field direction (default Y)
                        let tx = -rz;
                        let tz = rx;
                        let tl = (tx * tx + tz * tz).sqrt().max(1e-4);
                        ax += (tx / tl) * s;
                        az += (tz / tl) * s;
                    }
                    3 => { // attraction
                        let il = 1.0 / dist.max(0.05);
                        ax -= rx * il * s; ay -= ry * il * s; az -= rz * il * s;
                    }
                    4 => { // repulsion
                        let il = 1.0 / dist.max(0.05);
                        ax += rx * il * s; ay += ry * il * s; az += rz * il * s;
                    }
                    5 => { // drag field
                        ax -= vx * s.abs(); ay -= vy * s.abs(); az -= vz * s.abs();
                    }
                    6 => { // vector field
                        ax += dx * s; ay += dy * s; az += dz * s;
                    }
                    _ => {}
                }
            }

            // Aerodynamic drag & Brownian jitter
            if drag > 0.0 {
                ax -= vx * drag * inv_mass;
                ay -= vy * drag * inv_mass;
                az -= vz * drag * inv_mass;
            }
            if brownian > 0.0 {
                let b = brownian * inv_mass;
                ax += rng.range(-b, b);
                ay += rng.range(-b, b);
                az += rng.range(-b, b);
            }

            vx = (vx + ax * sub_dt) * damp_factor;
            vy = (vy + ay * sub_dt) * damp_factor;
            vz = (vz + az * sub_dt) * damp_factor;
            px += vx * sub_dt;
            py += vy * sub_dt;
            pz += vz * sub_dt;

            // Ground plane collision
            if ground_enabled != 0 && py < ground_y {
                py = ground_y;
                if vy < 0.0 {
                    collided = true;
                    if die_on_hit != 0 {
                        alive = false;
                        break;
                    }
                    let keep_t = (1.0 - friction.clamp(0.0, 1.0)) * (1.0 - stickiness.clamp(0.0, 1.0));
                    vx *= keep_t;
                    vz *= keep_t;
                    vy = -vy * bounce.clamp(0.0, 1.0) * (1.0 - stickiness.clamp(0.0, 1.0));
                    if coll_rand > 0.0 {
                        vx += rng.range(-coll_rand, coll_rand);
                        vz += rng.range(-coll_rand, coll_rand);
                    }
                }
            }

            // Scene sphere colliders
            for c in 0..(collider_count as usize) {
                let cb = c * 4;
                let cx = colliders[cb];
                let cy = colliders[cb + 1];
                let cz = colliders[cb + 2];
                let cr = colliders[cb + 3].max(0.01);
                let dx = px - cx;
                let dy = py - cy;
                let dz = pz - cz;
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 < cr * cr && d2 > 1e-8 {
                    let d = d2.sqrt();
                    let nx = dx / d;
                    let ny = dy / d;
                    let nz = dz / d;
                    px = cx + nx * cr;
                    py = cy + ny * cr;
                    pz = cz + nz * cr;
                    let vn = vx * nx + vy * ny + vz * nz;
                    if vn < 0.0 {
                        collided = true;
                        if die_on_hit != 0 {
                            alive = false;
                            break;
                        }
                        let rest = bounce.clamp(0.0, 1.0) * (1.0 - stickiness.clamp(0.0, 1.0));
                        let keep_t = (1.0 - friction.clamp(0.0, 1.0)) * (1.0 - stickiness.clamp(0.0, 1.0));
                        let vtx = vx - vn * nx;
                        let vty = vy - vn * ny;
                        let vtz = vz - vn * nz;
                        vx = vtx * keep_t - nx * vn * rest;
                        vy = vty * keep_t - ny * vn * rest;
                        vz = vtz * keep_t - nz * vn * rest;
                    }
                }
            }
            if !alive {
                break;
            }
        }

        age += 1.0;
        if age >= max_age {
            alive = false;
        }
        state[base] = px;
        state[base + 1] = py;
        state[base + 2] = pz;
        state[base + 3] = vx;
        state[base + 4] = vy;
        state[base + 5] = vz;
        state[base + 6] = age;
        state[base + 9] = if alive { 1.0 } else { 0.0 };

        if collided && hit_count < hits_out.len() {
            hits_out[hit_count] = i as u32;
            hit_count += 1;
        }
    }

    hit_count as u32
}

/// Verlet / PBD hair strand dynamics step with root pinning, bending stiffness toward rest shape,
/// gravity, wind, damping, drag, and sphere + ground collisions.
/// pos_ptr, prev_ptr, rest_ptr: flat f32 [strand_count * pts_per_strand * 3]
#[no_mangle]
pub extern "C" fn ethri_hair_step_dynamics(
    pos_ptr: *mut f32,
    prev_ptr: *mut f32,
    rest_ptr: *const f32,
    strand_count: u32,
    pts_per_strand: u32,
    dt: f32,
    substeps: u32,
    gx: f32, gy: f32, gz: f32,
    wx: f32, wy: f32, wz: f32,
    stiffness: f32,
    damping: f32,
    drag: f32,
    root_pin: f32,
    colliders_ptr: *const f32,
    collider_count: u32,
    coll_thickness: f32,
) -> u32 {
    if pos_ptr.is_null() || prev_ptr.is_null() || rest_ptr.is_null() || strand_count == 0 || pts_per_strand < 2 {
        return 0;
    }
    let sc = strand_count as usize;
    let pps = pts_per_strand as usize;
    let total = sc * pps * 3;
    let pos = unsafe { slice::from_raw_parts_mut(pos_ptr, total) };
    let prev = unsafe { slice::from_raw_parts_mut(prev_ptr, total) };
    let rest = unsafe { slice::from_raw_parts(rest_ptr, total) };
    let colliders: &[f32] = if !colliders_ptr.is_null() && collider_count > 0 {
        unsafe { slice::from_raw_parts(colliders_ptr, collider_count as usize * 4) }
    } else {
        &[]
    };

    let subs = substeps.clamp(1, 12);
    let sub_dt = dt / subs as f32;
    let dt2 = sub_dt * sub_dt;
    let damp = (1.0 - (damping + drag * 0.5).clamp(0.0, 0.95)).max(0.05);
    let stiff = stiffness.clamp(0.0, 1.0);
    let rpin = root_pin.clamp(0.0, 1.0);
    let thick = coll_thickness.max(0.002);

    for s in 0..sc {
        let sbase = s * pps * 3;
        // Precompute rest segment lengths
        let mut seg_len = vec![0.05f32; pps];
        for j in 1..pps {
            let a = sbase + (j - 1) * 3;
            let b = sbase + j * 3;
            let dx = rest[b] - rest[a];
            let dy = rest[b + 1] - rest[a + 1];
            let dz = rest[b + 2] - rest[a + 2];
            seg_len[j] = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-4);
        }

        for _ in 0..subs {
            // Pin root strictly to rest root (tracks animated character!)
            pos[sbase] = rest[sbase];
            pos[sbase + 1] = rest[sbase + 1];
            pos[sbase + 2] = rest[sbase + 2];
            prev[sbase] = rest[sbase];
            prev[sbase + 1] = rest[sbase + 1];
            prev[sbase + 2] = rest[sbase + 2];

            // Verlet integrate non-root points
            for j in 1..pps {
                let idx = sbase + j * 3;
                let t = j as f32 / (pps - 1) as f32;
                let pin_w = rpin * (1.0 - t).powi(2);
                let cx = pos[idx];
                let cy = pos[idx + 1];
                let cz = pos[idx + 2];
                let vx = (cx - prev[idx]) * damp;
                let vy = (cy - prev[idx + 1]) * damp;
                let vz = (cz - prev[idx + 2]) * damp;
                prev[idx] = cx;
                prev[idx + 1] = cy;
                prev[idx + 2] = cz;

                let mut nx = cx + vx + (gx + wx) * dt2;
                let mut ny = cy + vy + (gy + wy) * dt2;
                let mut nz = cz + vz + (gz + wz) * dt2;

                // Pull toward rest shape by stiffness + root pin profile
                let pull = (stiff * 0.25 + pin_w * 0.5).clamp(0.0, 0.92);
                nx += (rest[idx] - nx) * pull;
                ny += (rest[idx + 1] - ny) * pull;
                nz += (rest[idx + 2] - nz) * pull;

                pos[idx] = nx;
                pos[idx + 1] = ny;
                pos[idx + 2] = nz;
            }

            // Distance constraints (preserve strand segment lengths)
            for _ in 0..2 {
                for j in 1..pps {
                    let a = sbase + (j - 1) * 3;
                    let b = sbase + j * 3;
                    let dx = pos[b] - pos[a];
                    let dy = pos[b + 1] - pos[a + 1];
                    let dz = pos[b + 2] - pos[a + 2];
                    let d = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-5);
                    let diff = (d - seg_len[j]) / d;
                    if j == 1 {
                        pos[b] -= dx * diff;
                        pos[b + 1] -= dy * diff;
                        pos[b + 2] -= dz * diff;
                    } else {
                        pos[a] += dx * diff * 0.25;
                        pos[a + 1] += dy * diff * 0.25;
                        pos[a + 2] += dz * diff * 0.25;
                        pos[b] -= dx * diff * 0.75;
                        pos[b + 1] -= dy * diff * 0.75;
                        pos[b + 2] -= dz * diff * 0.75;
                    }
                }
            }

            // Collisions against character/scene spheres
            for j in 1..pps {
                let idx = sbase + j * 3;
                for c in 0..(collider_count as usize) {
                    let cb = c * 4;
                    let cx = colliders[cb];
                    let cy = colliders[cb + 1];
                    let cz = colliders[cb + 2];
                    let cr = colliders[cb + 3] + thick;
                    let dx = pos[idx] - cx;
                    let dy = pos[idx + 1] - cy;
                    let dz = pos[idx + 2] - cz;
                    let d2 = dx * dx + dy * dy + dz * dz;
                    if d2 < cr * cr && d2 > 1e-8 {
                        let d = d2.sqrt();
                        pos[idx] = cx + (dx / d) * cr;
                        pos[idx + 1] = cy + (dy / d) * cr;
                        pos[idx + 2] = cz + (dz / d) * cr;
                    }
                }
            }
        }
    }

    strand_count
}

// v31 follow-up kernels: pairwise particle interaction + hair self-collision.
// Spatial hash grids, Jacobi updates, deterministic. Original MIT code.

#[inline]
fn ethri_cell(v: f32, inv: f32) -> i32 {
    (v * inv).floor() as i32
}

/// Pairwise particle interaction via spatial hash (cell size = radius).
/// state stride 10. strength > 0 repels, < 0 attracts. Linear falloff to 0 at radius.
/// Returns interacting pair count.
#[no_mangle]
pub extern "C" fn ethri_particles_interact(
    state_ptr: *mut f32,
    count: u32,
    dt: f32,
    radius: f32,
    strength: f32,
    mass: f32,
) -> u32 {
    if state_ptr.is_null() || count < 2 || radius <= 0.0 || strength == 0.0 {
        return 0;
    }
    let n = count as usize;
    let st = unsafe { slice::from_raw_parts_mut(state_ptr, n * 10) };
    let r = radius.max(1e-4);
    let inv = 1.0 / r;
    let r2 = r * r;
    let inv_mass = 1.0 / mass.max(0.01);

    let mut grid: HashMap<(i32, i32, i32), Vec<u32>> = HashMap::new();
    for i in 0..n {
        let b = i * 10;
        if st[b + 9] < 0.5 {
            continue;
        }
        let key = (ethri_cell(st[b], inv), ethri_cell(st[b + 1], inv), ethri_cell(st[b + 2], inv));
        grid.entry(key).or_default().push(i as u32);
    }

    let mut dv = vec![0.0f32; n * 3];
    let mut pairs: u32 = 0;
    let mut neigh: Vec<u32> = Vec::with_capacity(64);
    for i in 0..n {
        let b = i * 10;
        if st[b + 9] < 0.5 {
            continue;
        }
        let (px, py, pz) = (st[b], st[b + 1], st[b + 2]);
        let (cx, cy, cz) = (ethri_cell(px, inv), ethri_cell(py, inv), ethri_cell(pz, inv));
        neigh.clear();
        for ox in -1..=1 {
            for oy in -1..=1 {
                for oz in -1..=1 {
                    if let Some(v) = grid.get(&(cx + ox, cy + oy, cz + oz)) {
                        neigh.extend_from_slice(v);
                    }
                }
            }
        }
        neigh.sort_unstable();
        let mut ax = 0.0f32;
        let mut ay = 0.0f32;
        let mut az = 0.0f32;
        for &ju in &neigh {
            let j = ju as usize;
            if j == i {
                continue;
            }
            let jb = j * 10;
            let mut dx = px - st[jb];
            let mut dy = py - st[jb + 1];
            let mut dz = pz - st[jb + 2];
            let mut d2 = dx * dx + dy * dy + dz * dz;
            if d2 >= r2 {
                continue;
            }
            if d2 < 1e-10 {
                let s = if i < j { 1.0 } else { -1.0 };
                dx = 0.013 * s;
                dy = 0.007 * s;
                dz = 0.011 * s;
                d2 = dx * dx + dy * dy + dz * dz;
            }
            let d = d2.sqrt();
            let w = strength * (1.0 - d / r) * inv_mass;
            ax += dx / d * w;
            ay += dy / d * w;
            az += dz / d * w;
            if j > i {
                pairs += 1;
            }
        }
        dv[i * 3] = ax * dt;
        dv[i * 3 + 1] = ay * dt;
        dv[i * 3 + 2] = az * dt;
    }
    for i in 0..n {
        let b = i * 10;
        if st[b + 9] < 0.5 {
            continue;
        }
        st[b + 3] += dv[i * 3];
        st[b + 4] += dv[i * 3 + 1];
        st[b + 5] += dv[i * 3 + 2];
    }
    pairs
}

fn ethri_min_cross_dist(pos: &[f32], sc: usize, pps: usize, inv: f32) -> f32 {
    let total_pts = sc * pps;
    let mut best = f32::INFINITY;
    for a in 0..total_pts {
        if a % pps == 0 {
            continue;
        }
        for b in (a + 1)..total_pts {
            if b % pps == 0 || a / pps == b / pps {
                continue;
            }
            let dx = pos[a * 3] - pos[b * 3];
            let dy = pos[a * 3 + 1] - pos[b * 3 + 1];
            let dz = pos[a * 3 + 2] - pos[b * 3 + 2];
            let d = (dx * dx + dy * dy + dz * dz).sqrt();
            if d < best {
                best = d;
            }
        }
    }
    let _ = inv;
    best
}

/// Strand-strand self-collision via spatial hash grid.
/// pos: strand_count * pts_per_strand * 3. Non-root points of different strands closer
/// than 2*thickness are pushed apart. Roots stay pinned.
/// stats_out (len >= 2): min cross-strand distance before and after.
#[no_mangle]
pub extern "C" fn ethri_hair_self_collide(
    pos_ptr: *mut f32,
    strand_count: u32,
    pts_per_strand: u32,
    thickness: f32,
    iterations: u32,
    stats_out: *mut f32,
) -> u32 {
    if pos_ptr.is_null() || strand_count < 2 || pts_per_strand < 2 {
        return 0;
    }
    let sc = strand_count as usize;
    let pps = pts_per_strand as usize;
    let total_pts = sc * pps;
    let pos = unsafe { slice::from_raw_parts_mut(pos_ptr, total_pts * 3) };
    let sep = (2.0 * thickness.max(0.0005)).max(1e-4);
    let inv = 1.0 / sep;
    let sep2 = sep * sep;
    let iters = iterations.clamp(1, 8);

    let before = ethri_min_cross_dist(pos, sc, pps, inv);
    let mut applied: u32 = 0;
    let mut delta = vec![0.0f32; total_pts * 3];
    let mut neigh: Vec<u32> = Vec::with_capacity(32);
    for _ in 0..iters {
        let mut grid: HashMap<(i32, i32, i32), Vec<u32>> = HashMap::new();
        for s in 0..sc {
            for j in 1..pps {
                let k = s * pps + j;
                let key = (ethri_cell(pos[k * 3], inv), ethri_cell(pos[k * 3 + 1], inv), ethri_cell(pos[k * 3 + 2], inv));
                grid.entry(key).or_default().push(k as u32);
            }
        }
        for d in delta.iter_mut() {
            *d = 0.0;
        }
        for s in 0..sc {
            for j in 1..pps {
                let k = s * pps + j;
                let (px, py, pz) = (pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
                let (cx, cy, cz) = (ethri_cell(px, inv), ethri_cell(py, inv), ethri_cell(pz, inv));
                neigh.clear();
                for ox in -1..=1 {
                    for oy in -1..=1 {
                        for oz in -1..=1 {
                            if let Some(v) = grid.get(&(cx + ox, cy + oy, cz + oz)) {
                                neigh.extend_from_slice(v);
                            }
                        }
                    }
                }
                neigh.sort_unstable();
                let t = j as f32 / (pps - 1) as f32;
                for &mu in &neigh {
                    let m = mu as usize;
                    if m == k || m / pps == s {
                        continue;
                    }
                    let mut dx = px - pos[m * 3];
                    let mut dy = py - pos[m * 3 + 1];
                    let mut dz = pz - pos[m * 3 + 2];
                    let mut d2 = dx * dx + dy * dy + dz * dz;
                    if d2 >= sep2 {
                        continue;
                    }
                    if d2 < 1e-12 {
                        let sg = if k < m { 1.0 } else { -1.0 };
                        dx = 0.013 * sg;
                        dy = 0.007 * sg;
                        dz = 0.011 * sg;
                        d2 = dx * dx + dy * dy + dz * dz;
                    }
                    let d = d2.sqrt();
                    let push = 0.5 * (sep - d) * (0.35 + 0.65 * t);
                    delta[k * 3] += dx / d * push;
                    delta[k * 3 + 1] += dy / d * push;
                    delta[k * 3 + 2] += dz / d * push;
                    applied += 1;
                }
            }
        }
        for s in 0..sc {
            for j in 1..pps {
                let k = s * pps + j;
                let (dx, dy, dz) = (delta[k * 3], delta[k * 3 + 1], delta[k * 3 + 2]);
                let l = (dx * dx + dy * dy + dz * dz).sqrt();
                let scale = if l > sep { sep / l } else { 1.0 };
                pos[k * 3] += dx * scale;
                pos[k * 3 + 1] += dy * scale;
                pos[k * 3 + 2] += dz * scale;
            }
        }
    }
    let after = ethri_min_cross_dist(pos, sc, pps, inv);
    if !stats_out.is_null() {
        let out = unsafe { slice::from_raw_parts_mut(stats_out, 2) };
        out[0] = before;
        out[1] = after;
    }
    applied
}
