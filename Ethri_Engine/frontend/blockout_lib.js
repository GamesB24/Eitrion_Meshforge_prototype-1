// Ethri Blockout library: reusable low-poly blockout shapes and modular geo / infrastructure pieces.
// Single source of truth for the Beginner content "Blockout" assets and the Real-World Geo Blockout builders.
// All geometry is procedural, deterministic and original MIT code. Units are metres, +Y up.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';

// ---------- helpers ----------
function clean(g) {
  g = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}
function box(w, h, d, x = 0, y = 0, z = 0) { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return clean(g); }
function merge(list) {
  const parts = list.filter(Boolean).map(clean);
  const m = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  m.computeBoundingBox(); m.computeBoundingSphere();
  return m;
}
// Put the footprint centre at x=z=0 and the lowest point at y=0 (matches Beginner content placement).
export function groundPivot(g) {
  g.computeBoundingBox();
  const bb = g.boundingBox;
  g.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- basic blockout shapes ----------
export function blockoutBox(w = 2, h = 2, d = 2) { return groundPivot(box(w, h, d)); }
export function blockoutCylinder(r = 1, h = 2, seg = 16) { return groundPivot(clean(new THREE.CylinderGeometry(r, r, h, seg))); }

// Ramp / wedge: rises along +X from y=0 to y=h.
export function wedgeGeometry(w = 3, h = 1.5, d = 2) {
  const x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2;
  const v = [
    // bottom
    x0, 0, z0, x1, 0, z1, x1, 0, z0, x0, 0, z0, x0, 0, z1, x1, 0, z1,
    // slope
    x0, 0, z0, x1, h, z0, x1, h, z1, x0, 0, z0, x1, h, z1, x0, 0, z1,
    // back (high end)
    x1, 0, z0, x1, 0, z1, x1, h, z1, x1, 0, z0, x1, h, z1, x1, h, z0,
    // side z0
    x0, 0, z0, x1, 0, z0, x1, h, z0,
    // side z1
    x0, 0, z1, x1, h, z1, x1, 0, z1,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return groundPivot(g);
}

export function stairsGeometry(steps = 8, w = 2, h = 2, d = 4) {
  steps = Math.max(1, Math.round(steps));
  const list = [], sd = d / steps, sh = h / steps;
  for (let i = 0; i < steps; i++) list.push(box(w, sh * (i + 1), sd, 0, sh * (i + 1) / 2, -d / 2 + sd * (i + 0.5)));
  return groundPivot(merge(list));
}

// Wall with an open arched doorway cut through it (Shape + hole, extruded).
export function archwayGeometry({ w = 4, h = 4, d = 0.8, openW = 2.2, spring = 1.8 } = {}) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, h); s.lineTo(-w / 2, h); s.closePath();
  const r = Math.min(openW / 2, w / 2 - 0.2), sp = Math.min(spring, h - r - 0.2);
  const hole = new THREE.Path();
  hole.moveTo(-r, 0); hole.lineTo(-r, sp); hole.absarc(0, sp, r, Math.PI, 0, true); hole.lineTo(r, 0); hole.closePath();
  s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: 12 });
  g.translate(0, 0, -d / 2);
  return groundPivot(clean(g));
}

// ---------- modular geo / infrastructure pieces ----------
// One open-arch bridge span: two spandrel walls with a real arched opening cut through (boolean-style hole),
// a curved vault soffit lining the opening, a deck slab and two parapets. Local span runs along X.
// The opening is genuinely open underneath: you can see through the arch from either side.
export function archSpanParts({ span = 12, width = 8, clearance = 4, rise = 3, deck = 0.9, wall = 0.7, pierW = 2.2, parapet = 1.0 } = {}) {
  const half = span / 2, a = Math.max(0.5, half - pierW / 2);
  const top = clearance + rise;              // underside of deck at the crown
  const deckTop = top + deck;
  const parts = [];
  for (const side of [-1, 1]) {
    const s = new THREE.Shape();
    s.moveTo(-half, 0); s.lineTo(half, 0); s.lineTo(half, top); s.lineTo(-half, top); s.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-a, 0); hole.lineTo(-a, clearance);
    hole.absellipse(0, clearance, a, rise, Math.PI, 0, true, 0);
    hole.lineTo(a, 0); hole.closePath();
    s.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(s, { depth: wall, bevelEnabled: false, curveSegments: 14 });
    // extrude goes +Z; move wall to the side face
    g.translate(0, 0, side < 0 ? -width / 2 : width / 2 - wall);
    parts.push(clean(g));
  }
  // vault soffit: elliptical arc strip across the inner width
  const seg = 18, inner = width - 2 * wall, pos = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const t = Math.PI - (i / seg) * Math.PI;
    const x = Math.cos(t) * a, y = clearance + Math.sin(t) * rise;
    pos.push(x, y, -inner / 2, x, y, inner / 2);
  }
  for (let i = 0; i < seg; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  const soffit = new THREE.BufferGeometry();
  soffit.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  soffit.setIndex(idx); soffit.computeVertexNormals();
  parts.push(clean(soffit));
  parts.push(box(span, deck, width, 0, top + deck / 2, 0));
  for (const side of [-1, 1]) parts.push(box(span, parapet, 0.35, 0, deckTop + parapet / 2, side * (width / 2 - 0.175)));
  return { parts, deckTop, archTop: top, halfOpen: a };
}
export function archSpanGeometry(opts = {}) { return groundPivot(merge(archSpanParts(opts).parts)); }

// Bridge pier: tapered shaft with a rounded cutwater nose feel (octagonal column) and a cap.
export function bridgePierGeometry({ width = 8, height = 6, pierW = 2.2 } = {}) {
  const shaft = new THREE.CylinderGeometry(pierW * 0.62, pierW * 0.72, height, 8); shaft.rotateY(Math.PI / 8); shaft.scale(1, 1, (width + 1.2) / (pierW * 1.3));
  shaft.translate(0, height / 2, 0);
  return groundPivot(merge([clean(shaft), box(pierW * 1.25, 0.5, width + 1.6, 0, height + 0.25, 0)]));
}

// Hollow underground tunnel section: outer horseshoe/circular lining with an open bore, extruded along Z.
export function tunnelSegmentGeometry({ diameter = 4.2, length = 12, lining = 0.35, seg = 20 } = {}) {
  const ro = diameter / 2 + lining, ri = diameter / 2;
  const s = new THREE.Shape(); s.absarc(0, ro, ro, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, ro, ri, 0, Math.PI * 2, true); s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth: length, bevelEnabled: false, curveSegments: seg });
  g.translate(0, 0, -length / 2);
  return groundPivot(clean(g));
}

// Vertical station shaft from street level down to the tunnel, hollow.
export function stationShaftGeometry({ diameter = 7, depth = 20, lining = 0.5, seg = 18 } = {}) {
  const ro = diameter / 2 + lining, ri = diameter / 2;
  const s = new THREE.Shape(); s.absarc(0, 0, ro, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, ri, 0, Math.PI * 2, true); s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: seg });
  g.rotateX(-Math.PI / 2); // extrude +Z -> +Y
  const collar = new THREE.CylinderGeometry(ro + 0.6, ro + 0.6, 0.6, seg);
  collar.translate(0, depth + 0.3, 0);
  return groundPivot(merge([clean(g), clean(collar)]));
}

// Building blocks. Footprint w x d, height h (wall height for gabled).
export function buildingFlatGeometry(w = 10, h = 12, d = 8) { return groundPivot(box(w, h, d)); }
export function gableRoofGeometry(w, d, rise, y0 = 0, overhang = 0.3) {
  const x0 = -w / 2 - overhang, x1 = w / 2 + overhang, z0 = -d / 2 - overhang, z1 = d / 2 + overhang;
  // ridge along the longer axis
  const alongX = w >= d;
  const v = [];
  const tri = (a, b, c) => v.push(...a, ...b, ...c);
  const quad = (a, b, c, e) => { tri(a, b, c); tri(a, c, e); };
  if (alongX) {
    const A = [x0, y0, z0], B = [x1, y0, z0], C = [x1, y0, z1], D = [x0, y0, z1], R0 = [x0, y0 + rise, 0], R1 = [x1, y0 + rise, 0];
    quad(A, B, R1, R0); quad(C, D, R0, R1); tri(B, C, R1); tri(D, A, R0); quad(A, D, C, B);
  } else {
    const A = [x0, y0, z0], B = [x1, y0, z0], C = [x1, y0, z1], D = [x0, y0, z1], R0 = [0, y0 + rise, z0], R1 = [0, y0 + rise, z1];
    quad(B, C, R1, R0); quad(D, A, R0, R1); tri(A, B, R0); tri(C, D, R1); quad(A, D, C, B);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}
export function buildingGabledGeometry(w = 10, h = 9, d = 8, rise = 3) {
  return groundPivot(merge([box(w, h, d, 0, h / 2, 0), gableRoofGeometry(w, d, rise, h)]));
}
export function roadSegmentGeometry(length = 12, width = 6, thick = 0.12) {
  return groundPivot(merge([box(length, thick, width, 0, thick / 2, 0), box(length, thick * 0.6, 0.18, 0, thick * 1.2, 0)]));
}

// ---------- Beginner content catalogue ----------
// colours are simple blockout greys / tints so pieces read as blockout.
export const BLOCKOUT_ASSETS = [
  { id: 'blk_box', name: 'Blockout Box', color: 0xb8b8b8, make: () => blockoutBox(2, 2, 2) },
  { id: 'blk_cylinder', name: 'Blockout Cylinder', color: 0xb8b8b8, make: () => blockoutCylinder(1, 2, 16) },
  { id: 'blk_ramp', name: 'Blockout Ramp / Wedge', color: 0xaeaeae, make: () => wedgeGeometry(3, 1.5, 2) },
  { id: 'blk_stairs', name: 'Blockout Stairs', color: 0xaeaeae, make: () => stairsGeometry(8, 2, 2, 4) },
  { id: 'blk_archway', name: 'Blockout Archway', color: 0xc0b8a8, make: () => archwayGeometry() },
  { id: 'blk_arch_bridge_span', name: 'Arch Bridge Span', color: 0xb9a58c, make: () => archSpanGeometry({ span: 12, width: 8, clearance: 3.5, rise: 3 }) },
  { id: 'blk_bridge_pier', name: 'Bridge Pier', color: 0xa89880, make: () => bridgePierGeometry({ width: 8, height: 6 }) },
  { id: 'blk_tube_tunnel_segment', name: 'Tube Tunnel Segment', color: 0x8d99a8, make: () => tunnelSegmentGeometry({ diameter: 4.2, length: 12 }) },
  { id: 'blk_tube_station_shaft', name: 'Tube Station Shaft', color: 0x8d99a8, make: () => stationShaftGeometry({ diameter: 7, depth: 18 }) },
  { id: 'blk_building_flat', name: 'Building Block (Flat)', color: 0xc9bfae, make: () => buildingFlatGeometry(10, 12, 8) },
  { id: 'blk_building_gabled', name: 'Building Block (Gabled)', color: 0xc4a98e, make: () => buildingGabledGeometry(10, 9, 8, 3) },
  { id: 'blk_road_segment', name: 'Road Segment', color: 0x6f7278, make: () => roadSegmentGeometry(12, 6) },
];

// Small isometric thumbnail (data URL) drawn from the geometry's projected triangles, so each tile shows its shape.
export function blockoutThumbnail(geo, color = 0xb8b8b8, px = 60, py = 52) {
  try {
    const c = document.createElement('canvas'); c.width = px * 2; c.height = py * 2;
    const g = c.getContext('2d');
    const p = geo.attributes.position;
    const yaw = Math.PI / 5, pitch = Math.PI / 7;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const proj = (x, y, z) => { const x1 = x * cy + z * sy, z1 = -x * sy + z * cy; return [x1, -(y * cp - z1 * sp), y * sp + z1 * cp]; };
    const tris = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < p.count; i += 3) {
      const pts = [0, 1, 2].map((k) => proj(p.getX(i + k), p.getY(i + k), p.getZ(i + k)));
      for (const q of pts) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
      const ux = pts[1][0] - pts[0][0], uy = pts[1][1] - pts[0][1], vx = pts[2][0] - pts[0][0], vy = pts[2][1] - pts[0][1];
      tris.push({ pts, depth: (pts[0][2] + pts[1][2] + pts[2][2]) / 3, facing: ux * vy - uy * vx });
    }
    const pad = 10, s = Math.min((c.width - pad * 2) / Math.max(1e-6, maxX - minX), (c.height - pad * 2) / Math.max(1e-6, maxY - minY));
    const ox = (c.width - (maxX - minX) * s) / 2 - minX * s, oy = (c.height - (maxY - minY) * s) / 2 - minY * s;
    const base = new THREE.Color(color);
    g.fillStyle = '#2b2e34'; g.fillRect(0, 0, c.width, c.height);
    tris.sort((a, b) => a.depth - b.depth);
    for (const t of tris) {
      const shade = clamp(0.62 + 0.38 * Math.min(1, Math.abs(t.facing) / 40), 0.45, 1);
      const col = base.clone().multiplyScalar(t.facing > 0 ? shade : shade * 0.8);
      g.beginPath();
      t.pts.forEach((q, k) => { const X = q[0] * s + ox, Y = q[1] * s + oy; if (k) g.lineTo(X, Y); else g.moveTo(X, Y); });
      g.closePath();
      g.fillStyle = '#' + col.getHexString(); g.fill();
      g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1; g.stroke();
    }
    return c.toDataURL('image/png');
  } catch { return null; }
}
