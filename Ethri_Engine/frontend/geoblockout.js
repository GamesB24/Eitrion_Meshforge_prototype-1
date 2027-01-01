// Ethri Real-World Geo Blockout: deterministic real-world city blockouts for Landscape Mode.
// Sources: built-in offline London preset, OpenStreetMap via Overpass (+ open elevation), optional Google geo APIs.
// No AI / LLM calls anywhere in this pipeline. Original MIT code. Units are metres.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { archSpanParts, gableRoofGeometry } from './blockout_lib.js';

export const GEO_KEY_STORAGE = 'ethri_google_geo_api_key';

export const GEO_PRESETS = [
  { id: 'london-westminster', name: 'London — Westminster & Thames', lat: 51.5033, lon: -0.1195, size: 900 },
  { id: 'london-canary-wharf', name: 'London — Canary Wharf', lat: 51.5054, lon: -0.0235, size: 900 },
  { id: 'guildford-farnham', name: 'Guildford / Farnham', lat: 51.2362, lon: -0.5704, size: 800 },
  { id: 'manhattan-midtown', name: 'Manhattan — Midtown', lat: 40.7549, lon: -73.9840, size: 800 },
];

export const GEO_DEFAULTS = () => ({
  preset: 'london-westminster',
  lat: 51.5033, lon: -0.1195, sizeM: 900,
  source: 'auto',                 // auto | offline | osm | google
  layers: { terrain: true, buildings: true, roads: true, water: true, bridges: true, tunnels: true, parks: true },
  bridge: { archSpans: 5, clearanceM: 5.5, archRiseM: 3.2, deckWidthM: 14 },
  tunnel: { depthM: 18, diameterM: 4.2, stationShafts: true },
  cutaway: false,
  verticalScale: 1,
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, d) => (Number.isFinite(+v) ? +v : d);

export function normalizeGeoConfig(c) {
  const d = GEO_DEFAULTS();
  const out = { ...d, ...(c || {}) };
  out.layers = { ...d.layers, ...((c && c.layers) || {}) };
  out.bridge = { ...d.bridge, ...((c && c.bridge) || {}) };
  out.tunnel = { ...d.tunnel, ...((c && c.tunnel) || {}) };
  out.lat = clamp(num(out.lat, d.lat), -85, 85);
  out.lon = clamp(num(out.lon, d.lon), -180, 180);
  out.sizeM = clamp(num(out.sizeM, d.sizeM), 200, 1200);
  out.bridge.archSpans = Math.round(clamp(num(out.bridge.archSpans, 5), 1, 8));
  out.bridge.clearanceM = clamp(num(out.bridge.clearanceM, 5.5), 2, 20);
  out.bridge.archRiseM = clamp(num(out.bridge.archRiseM, 3.2), 0.8, 10);
  out.bridge.deckWidthM = clamp(num(out.bridge.deckWidthM, 14), 4, 40);
  out.tunnel.depthM = clamp(num(out.tunnel.depthM, 18), 4, 60);
  out.tunnel.diameterM = clamp(num(out.tunnel.diameterM, 4.2), 2, 12);
  out.verticalScale = clamp(num(out.verticalScale, 1), 0.25, 4);
  if (!['auto', 'offline', 'osm', 'google'].includes(out.source)) out.source = 'auto';
  // never carry secrets inside the config
  delete out.apiKey; delete out.key; delete out.googleApiKey;
  return out;
}

// ---------- projection (local tangent plane, metres; +X east, -Z north) ----------
export function projector(lat0, lon0) {
  const k = Math.PI / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * lat0 * k);
  const mLon = 111412.84 * Math.cos(lat0 * k) - 93.5 * Math.cos(3 * lat0 * k);
  return {
    lat0, lon0,
    toLocal: (lat, lon) => [(lon - lon0) * mLon, -(lat - lat0) * mLat],
    toGeo: (x, z) => [lat0 - z / mLat, lon0 + x / mLon],
  };
}
export function boundsOf(lat, lon, sizeM) {
  const p = projector(lat, lon), h = sizeM / 2;
  const [north, west] = p.toGeo(-h, -h), [south, east] = p.toGeo(h, h);
  return { south, west, north, east };
}

// ---------- offline London preset (Westminster & Thames) ----------
// Hand-authored deterministic blockout approximating the real layout (approximate coordinates, [lat, lon]).
function rectLL(lat, lon, wM, dM, rotDeg = 0) {
  const p = projector(lat, lon), r = rotDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [[-wM / 2, -dM / 2], [wM / 2, -dM / 2], [wM / 2, dM / 2], [-wM / 2, dM / 2]].map(([x, z]) => p.toGeo(x * c - z * s, x * s + z * c));
}
export function londonWestminsterPreset() {
  const B = (name, lat, lon, w, d, h, roof = 'flat', rot = 0) => ({ name, ring: rectLL(lat, lon, w, d, rot), height: h, roof });
  const buildings = [
    B('Palace of Westminster', 51.4995, -0.1248, 80, 265, 22, 'gabled', 28),
    B('Westminster Hall', 51.4997, -0.1256, 30, 75, 28, 'gabled', 28),
    B('Elizabeth Tower (Big Ben)', 51.5007, -0.1246, 12, 12, 96, 'gabled', 28),
    B('Portcullis House', 51.5006, -0.1259, 60, 55, 34, 'flat', 28),
    B('HM Treasury', 51.5015, -0.1270, 50, 110, 24, 'flat', 25),
    B('Foreign Office block', 51.5024, -0.1266, 90, 60, 26, 'flat', 25),
    B('Cabinet Office', 51.5030, -0.1268, 40, 70, 22, 'flat', 25),
    B('Downing Street block', 51.5034, -0.1276, 70, 40, 16, 'gabled', 25),
    B('Ministry of Defence', 51.5044, -0.1257, 120, 80, 32, 'flat', 20),
    B('Banqueting House', 51.5045, -0.1262, 34, 22, 18, 'flat', 20),
    B('Horse Guards', 51.5048, -0.1277, 50, 60, 18, 'gabled', 20),
    B('Old Admiralty', 51.5056, -0.1274, 70, 50, 22, 'flat', 20),
    B('Whitehall Court', 51.5058, -0.1240, 45, 90, 40, 'gabled', 20),
    B('National Liberal Club', 51.5063, -0.1233, 35, 40, 30, 'gabled', 20),
    B('Scotland Yard (Norman Shaw)', 51.5021, -0.1243, 40, 70, 30, 'gabled', 25),
    B('Richmond House', 51.5022, -0.1256, 40, 50, 22, 'flat', 25),
    B('Westminster Abbey', 51.4994, -0.1273, 40, 110, 31, 'gabled', 28),
    B('Abbey cloister block', 51.4989, -0.1282, 45, 40, 14, 'gabled', 28),
    B('Church House', 51.4979, -0.1288, 50, 45, 24, 'flat', 28),
    B('Middlesex Guildhall', 51.5000, -0.1282, 45, 50, 24, 'gabled', 28),
    B('Queen Elizabeth II Centre', 51.4999, -0.1294, 70, 60, 30, 'flat', 28),
    B('Institution of Civil Engineers', 51.4992, -0.1262, 25, 40, 18, 'flat', 28),
    B('County Hall', 51.5016, -0.1190, 70, 170, 30, 'gabled', 25),
    B('London Marriott County Hall', 51.5026, -0.1196, 40, 50, 26, 'flat', 25),
    B('South Bank block A', 51.5035, -0.1180, 55, 60, 28, 'flat', 25),
    B('South Bank block B', 51.5043, -0.1172, 50, 55, 34, 'flat', 25),
    B('London Eye ticket block', 51.5032, -0.1190, 30, 25, 10, 'flat', 25),
    B('St Thomas Hospital', 51.4989, -0.1186, 90, 200, 26, 'flat', 28),
    B('Lambeth Palace block', 51.4957, -0.1198, 60, 70, 16, 'gabled', 20),
    B('Waterloo station west', 51.5031, -0.1132, 120, 200, 20, 'flat', 30),
    B('Waterloo east offices', 51.5045, -0.1115, 60, 80, 45, 'flat', 30),
    B('Shell Centre', 51.5038, -0.1155, 60, 90, 58, 'flat', 30),
    B('Southbank Place A', 51.5044, -0.1148, 40, 50, 48, 'flat', 30),
    B('Royal Festival Hall', 51.5057, -0.1166, 80, 90, 24, 'flat', 30),
    B('Queen Elizabeth Hall', 51.5065, -0.1162, 60, 50, 16, 'flat', 30),
    B('National Theatre', 51.5070, -0.1142, 80, 70, 22, 'flat', 30),
    B('BFI Southbank', 51.5067, -0.1152, 30, 40, 12, 'flat', 30),
    B('Savoy / Strand block', 51.5098, -0.1205, 90, 70, 30, 'flat', 40),
    B('Somerset House', 51.5109, -0.1173, 120, 90, 22, 'flat', 40),
    B('Embankment block A', 51.5084, -0.1226, 60, 50, 28, 'flat', 35),
    B('Embankment block B', 51.5076, -0.1236, 50, 60, 26, 'flat', 30),
    B('Northumberland Ave block', 51.5072, -0.1250, 50, 70, 30, 'gabled', 30),
    B('Charing Cross station', 51.5074, -0.1247, 60, 40, 20, 'gabled', 30),
    B('Victoria Embankment Gardens block', 51.5092, -0.1218, 40, 40, 34, 'flat', 40),
    B('Temple block', 51.5122, -0.1110, 90, 70, 20, 'gabled', 40),
    B("King's College London", 51.5115, -0.1160, 60, 50, 24, 'flat', 40),
    B('Lambeth North block', 51.4990, -0.1120, 60, 60, 18, 'gabled', 10),
    B('Lower Marsh block', 51.5000, -0.1135, 50, 70, 16, 'gabled', 10),
    B('Westminster Bridge Rd block', 51.5005, -0.1150, 40, 60, 22, 'flat', 20),
    B('York Road block', 51.5022, -0.1130, 50, 60, 26, 'flat', 20),
    B('Belvedere Road block', 51.5048, -0.1150, 40, 50, 30, 'flat', 30),
    B('Millbank block', 51.4950, -0.1255, 50, 90, 24, 'flat', 20),
    B('Thames House', 51.4938, -0.1252, 60, 80, 26, 'flat', 20),
    B('Smith Square block', 51.4960, -0.1270, 50, 50, 18, 'gabled', 20),
    B('Great Smith Street block', 51.4972, -0.1288, 45, 60, 18, 'gabled', 20),
    B('Victoria Street block', 51.4982, -0.1310, 80, 45, 26, 'flat', 10),
    B('Broadway block', 51.4990, -0.1330, 60, 50, 30, 'flat', 10),
  ];
  const river = {
    name: 'River Thames',
    left: [[51.4930, -0.1245], [51.4960, -0.1230], [51.4990, -0.1222], [51.5015, -0.1218], [51.5035, -0.1212], [51.5055, -0.1200], [51.5075, -0.1180], [51.5090, -0.1150], [51.5100, -0.1110], [51.5108, -0.1060], [51.5115, -0.1010]],
    right: [[51.4930, -0.1215], [51.4958, -0.1200], [51.4985, -0.1192], [51.5010, -0.1186], [51.5030, -0.1178], [51.5048, -0.1162], [51.5062, -0.1135], [51.5072, -0.1100], [51.5080, -0.1060], [51.5088, -0.1010], [51.5096, -0.0965]],
  };
  const parks = [
    { name: "St James's Park", ring: [[51.5030, -0.1360], [51.5045, -0.1360], [51.5048, -0.1290], [51.5035, -0.1285], [51.5018, -0.1300], [51.5015, -0.1340]] },
    { name: 'Jubilee Gardens', ring: rectLL(51.5045, -0.1188, 90, 110, 25) },
    { name: 'Victoria Tower Gardens', ring: rectLL(51.4978, -0.1240, 60, 230, 25) },
    { name: 'Parliament Square', ring: rectLL(51.5007, -0.1263, 70, 70, 28) },
    { name: "Archbishop's Park", ring: rectLL(51.4950, -0.1175, 110, 130, 10) },
  ];
  const roads = [
    { name: 'Whitehall', width: 22, line: [[51.5065, -0.1262], [51.5045, -0.1262], [51.5025, -0.1260], [51.5010, -0.1262]] },
    { name: 'Parliament Street', width: 24, line: [[51.5010, -0.1262], [51.4998, -0.1265]] },
    { name: 'Bridge Street', width: 18, line: [[51.5009, -0.1262], [51.5010, -0.1240], [51.5009, -0.1222]] },
    { name: 'Victoria Embankment', width: 20, line: [[51.5018, -0.1228], [51.5038, -0.1222], [51.5058, -0.1210], [51.5078, -0.1190], [51.5093, -0.1160], [51.5104, -0.1118], [51.5112, -0.1065]] },
    { name: 'Albert Embankment', width: 18, line: [[51.4940, -0.1225], [51.4965, -0.1210], [51.4990, -0.1200], [51.5012, -0.1194]] },
    { name: 'Westminster Bridge Road', width: 18, line: [[51.5006, -0.1190], [51.4995, -0.1160], [51.4985, -0.1130]] },
    { name: 'York Road', width: 16, line: [[51.5008, -0.1178], [51.5020, -0.1150], [51.5032, -0.1120]] },
    { name: 'Belvedere Road', width: 12, line: [[51.5025, -0.1180], [51.5045, -0.1165], [51.5060, -0.1150]] },
    { name: 'Strand', width: 18, line: [[51.5078, -0.1265], [51.5090, -0.1230], [51.5105, -0.1190], [51.5118, -0.1140]] },
    { name: 'Birdcage Walk', width: 16, line: [[51.4995, -0.1290], [51.4990, -0.1330], [51.4988, -0.1370]] },
    { name: 'Millbank', width: 18, line: [[51.4990, -0.1255], [51.4960, -0.1248], [51.4935, -0.1240]] },
    { name: 'Great George Street', width: 16, line: [[51.5005, -0.1275], [51.5002, -0.1300]] },
    { name: 'The Mall', width: 20, line: [[51.5055, -0.1290], [51.5045, -0.1330], [51.5035, -0.1370]] },
    { name: 'Waterloo Road', width: 18, line: [[51.5030, -0.1130], [51.5010, -0.1100], [51.4990, -0.1080]] },
    { name: 'Stamford Street', width: 14, line: [[51.5055, -0.1120], [51.5065, -0.1080], [51.5072, -0.1040]] },
    { name: 'Lambeth Palace Road', width: 14, line: [[51.4980, -0.1195], [51.4960, -0.1190], [51.4940, -0.1185]] },
  ];
  const bridges = [
    { name: 'Westminster Bridge', width: 26, line: [[51.5011, -0.1236], [51.5008, -0.1211], [51.5004, -0.1184]] },
    { name: 'Waterloo Bridge', width: 24, line: [[51.5094, -0.1178], [51.5081, -0.1167], [51.5066, -0.1154]] },
    { name: 'Lambeth Bridge', width: 18, line: [[51.4947, -0.1244], [51.4944, -0.1223], [51.4940, -0.1200]] },
    { name: 'Hungerford Bridge', width: 12, line: [[51.5068, -0.1212], [51.5059, -0.1197], [51.5049, -0.1180]] },
  ];
  const rails = [
    { name: 'Jubilee line', colour: '#8f9aa3', line: [[51.5030, -0.1132], [51.5015, -0.1145], [51.5000, -0.1160], [51.4990, -0.1185], [51.4988, -0.1215], [51.4995, -0.1245], [51.5010, -0.1270]], stations: [[51.5030, -0.1132, 'Waterloo'], [51.4995, -0.1245, 'Westminster']] },
    { name: 'Bakerloo line', colour: '#b36305', line: [[51.4945, -0.1175], [51.4970, -0.1185], [51.4995, -0.1195], [51.5015, -0.1215], [51.5035, -0.1235], [51.5055, -0.1250], [51.5075, -0.1265]], stations: [[51.5035, -0.1235, 'Embankment']] },
    { name: 'District & Circle lines', colour: '#1f9a45', line: [[51.4990, -0.1300], [51.5005, -0.1265], [51.5020, -0.1240], [51.5040, -0.1230], [51.5060, -0.1225], [51.5080, -0.1220], [51.5100, -0.1200]], stations: [[51.5005, -0.1265, 'Westminster (District)']] },
    { name: 'Northern line', colour: '#3a3a3a', line: [[51.5030, -0.1132], [51.5050, -0.1120], [51.5070, -0.1100], [51.5090, -0.1080]], stations: [] },
  ];
  return { name: 'London — Westminster & Thames', buildings, river, water: [], parks, roads, bridges, rails };
}

// ---------- 2D helpers ----------
function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0; t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}
function distToPolyline(px, pz, pts) {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distToSeg(px, pz, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
  return d;
}
function pointInPoly(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function polyArea(ring) { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]); return a / 2; }
function centroid(ring) { let x = 0, z = 0; for (const p of ring) { x += p[0]; z += p[1]; } return [x / ring.length, z / ring.length]; }
function cleanRing(ring) {
  const out = [];
  for (const p of ring) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 0.05) out.push(p);
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 0.05) out.pop();
  return out;
}
function resample(pts, step) {
  if (pts.length < 2) return pts.slice();
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / step));
    for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
  }
  return out;
}
function polyLength(pts) { let L = 0; for (let i = 0; i < pts.length - 1; i++) L += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); return L; }
function pointAt(pts, s) {
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (acc + L >= s || i === pts.length - 2) {
      const t = L > 0 ? clamp((s - acc) / L, 0, 1) : 0;
      return { p: [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t], dir: [L > 0 ? (pts[i + 1][0] - pts[i][0]) / L : 1, L > 0 ? (pts[i + 1][1] - pts[i][1]) / L : 0] };
    }
    acc += L;
  }
  return { p: pts[0], dir: [1, 0] };
}
function clipSeg(a, b, h) {
  let t0 = 0, t1 = 1; const dx = b[0] - a[0], dz = b[1] - a[1];
  const checks = [[-dx, a[0] + h], [dx, h - a[0]], [-dz, a[1] + h], [dz, h - a[1]]];
  for (const [p, q] of checks) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [[a[0] + dx * t0, a[1] + dz * t0], [a[0] + dx * t1, a[1] + dz * t1]];
}
function clipPolyline(pts, h) {
  const lines = []; let cur = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const c = clipSeg(pts[i], pts[i + 1], h);
    if (!c) { if (cur.length > 1) lines.push(cur); cur = []; continue; }
    if (cur.length && Math.hypot(cur[cur.length - 1][0] - c[0][0], cur[cur.length - 1][1] - c[0][1]) > 0.01) { if (cur.length > 1) lines.push(cur); cur = []; }
    if (!cur.length) cur.push(c[0]);
    cur.push(c[1]);
  }
  if (cur.length > 1) lines.push(cur);
  return lines;
}
function clipPolygon(ring, h) {
  let out = ring;
  const edges = [
    [(p) => p[0] >= -h, (a, b) => [-h, a[1] + (b[1] - a[1]) * (-h - a[0]) / (b[0] - a[0])]],
    [(p) => p[0] <= h, (a, b) => [h, a[1] + (b[1] - a[1]) * (h - a[0]) / (b[0] - a[0])]],
    [(p) => p[1] >= -h, (a, b) => [a[0] + (b[0] - a[0]) * (-h - a[1]) / (b[1] - a[1]), -h]],
    [(p) => p[1] <= h, (a, b) => [a[0] + (b[0] - a[0]) * (h - a[1]) / (b[1] - a[1]), h]],
  ];
  for (const [inside, isect] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      if (inside(cur)) { if (!inside(prev)) out.push(isect(prev, cur)); out.push(cur); }
      else if (inside(prev)) out.push(isect(prev, cur));
    }
    if (!out.length) return [];
  }
  return cleanRing(out);
}

// ---------- mesh helpers ----------
function cleanGeo(g) {
  g = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}
function mergedMesh(geos, material, name) {
  const parts = geos.filter(Boolean).map(cleanGeo);
  if (!parts.length) return null;
  const m = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!m) return null;
  m.computeBoundingBox(); m.computeBoundingSphere();
  const mesh = new THREE.Mesh(m, material);
  mesh.name = name;
  return mesh;
}
// Merge geometries into one vertex-coloured mesh (one draw call for many buildings).
function colouredMesh(items, material, name) {
  const parts = [];
  const c = new THREE.Color();
  for (const it of items) {
    if (!it || !it.geo) continue;
    const g = cleanGeo(it.geo);
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    c.set(it.color);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }
  if (!parts.length) return null;
  const m = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!m) return null;
  m.computeBoundingBox(); m.computeBoundingSphere();
  const mesh = new THREE.Mesh(m, material);
  mesh.name = name;
  return mesh;
}
function hash01(x, z, k = 0) { const v = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return v - Math.floor(v); }

const MAJOR = new Set(['motorway', 'trunk', 'primary', 'primary_link', 'secondary', 'secondary_link']);
const ROAD_COL = { motorway: 0x55585f, trunk: 0x55585f, primary: 0x50535a, primary_link: 0x50535a, secondary: 0x4c4f56, tertiary: 0x4a4d53, residential: 0x565960, unclassified: 0x565960, service: 0x62656b, pedestrian: 0x7a7468, living_street: 0x5c5f65, footway: 0x8a8478, path: 0x8a8478, cycleway: 0x7d7466, steps: 0x8a8478 };
const WALL_PALETTE = [0xcfc3ae, 0xc4b49a, 0xd6cbb8, 0xb9a68e, 0xc9b8a4, 0xd1c2a6, 0xbcae9c, 0xc6b7a0];
const ROOF_PALETTE = [0x8e5f4a, 0x7d5644, 0x9a6a52, 0x6f6a66, 0x86594a];

const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, flatShading: true, ...opts });

function ringShape(ring, holes) {
  const s = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, -z)));
  for (const h of holes || []) if (h && h.length >= 3) s.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))));
  return s;
}
function extrudeRing(ring, y0, height, holes) {
  const s = ringShape(ring, holes);
  const g = new THREE.ExtrudeGeometry(s, { depth: height, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0, 0);
  return g;
}
function flatRing(ring, holes) {
  const s = ringShape(ring, holes);
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2);
  return g;
}
function ribbon(pts, width, yFn) {
  const P = resample(pts, 6);
  if (P.length < 2) return null;
  const pos = [], idx = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const nx = -dz, nz = dx, hw = width / 2;
    const lx = P[i][0] + nx * hw, lz = P[i][1] + nz * hw, rx = P[i][0] - nx * hw, rz = P[i][1] - nz * hw;
    pos.push(lx, yFn(lx, lz), lz, rx, yFn(rx, rz), rz);
  }
  for (let i = 0; i < P.length - 1; i++) { const k = i * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// ---------- data acquisition ----------
async function postJSON(url, body, timeoutMs = 30000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || j.error || ('HTTP ' + r.status));
    return j;
  } finally { clearTimeout(t); }
}

export function overpassQuery(b) {
  const bb = `(${b.south.toFixed(6)},${b.west.toFixed(6)},${b.north.toFixed(6)},${b.east.toFixed(6)})`;
  return `[out:json][timeout:25];(` +
    `way["building"]${bb};relation["building"]${bb};` +
    `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|service|pedestrian|living_street|footway|cycleway|path|steps|primary_link|secondary_link|tertiary_link)$"]${bb};` +
    `way["natural"="water"]${bb};relation["natural"="water"]${bb};way["waterway"~"^(riverbank|river|canal)$"]${bb};` +
    `way["leisure"~"^(park|garden|recreation_ground)$"]${bb};way["landuse"~"^(grass|recreation_ground|village_green)$"]${bb};` +
    `way["bridge"]["highway"]${bb};` +
    `way["railway"="subway"]${bb};way["railway"="rail"]["tunnel"="yes"]${bb};` +
    `node["railway"="station"]["station"="subway"]${bb};` +
    `);out geom;`;
}

const memberPts = (m) => (m.geometry || []).filter((g) => g && Number.isFinite(g.lat)).map((g) => [g.lat, g.lon]);
// Join multipolygon member ways into closed rings (lat/lon space).
function stitchRings(lines) {
  const pool = lines.filter((l) => l.length >= 2).map((l) => l.slice());
  const rings = [];
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  while (pool.length) {
    let cur = pool.shift();
    let guard = 0;
    while (!same(cur[0], cur[cur.length - 1]) && guard++ < 5000) {
      const end = cur[cur.length - 1];
      let found = -1, rev = false;
      for (let i = 0; i < pool.length; i++) {
        if (same(pool[i][0], end)) { found = i; break; }
        if (same(pool[i][pool[i].length - 1], end)) { found = i; rev = true; break; }
      }
      if (found < 0) break;
      const nxt = pool.splice(found, 1)[0];
      if (rev) nxt.reverse();
      cur = cur.concat(nxt.slice(1));
    }
    if (cur.length >= 4 && same(cur[0], cur[cur.length - 1])) rings.push(cur.slice(0, -1));
  }
  return rings;
}
function pointInLL(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i], [yj, xj] = ring[j];
    if ((yi > p[0]) !== (yj > p[0]) && p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const wayPts = (w) => (w.geometry || []).filter((g) => g && Number.isFinite(g.lat)).map((g) => [g.lat, g.lon]);
const isClosed = (pts) => pts.length > 3 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-9 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-9;
const ROAD_W = { motorway: 24, trunk: 20, primary: 18, secondary: 15, tertiary: 12, residential: 9, unclassified: 8, service: 5, pedestrian: 7, living_street: 7 };

export function parseOverpass(json) {
  const els = json.elements || [];
  const out = { buildings: [], roads: [], water: [], riverLines: [], parks: [], bridges: [], rails: [], stations: [] };
  for (const el of els) {
    const t = el.tags || {};
    if (el.type === 'way') {
      const pts = wayPts(el); if (pts.length < 2) continue;
      if (t.railway === 'subway' || (t.railway === 'rail' && t.tunnel === 'yes')) { out.rails.push({ name: t.name || 'Underground line', colour: t.colour || '#9aa0a6', line: pts, stations: [] }); continue; }
      if (t.building && isClosed(pts)) {
        const levels = parseFloat(t['building:levels']);
        const h = parseFloat(t.height) || (Number.isFinite(levels) ? levels * 3.2 : 0) || ({ church: 20, cathedral: 30, apartments: 18, commercial: 20, office: 24, retail: 10, house: 8, terrace: 9 }[t.building] ?? 12);
        out.buildings.push({ ring: pts, name: t.name || '', height: clamp(h, 3, 320), roof: /gabled|hipped|pitched/.test(t['roof:shape'] || '') || ['house', 'terrace', 'church'].includes(t.building) ? 'gabled' : 'flat' });
      } else if (t.bridge && t.bridge !== 'no' && t.highway) {
        out.bridges.push({ name: t.name || '', width: parseFloat(t.width) || (ROAD_W[t.highway] || 10) + 2, line: pts });
      } else if (t.highway) {
        out.roads.push({ name: t.name || '', width: parseFloat(t.width) || ROAD_W[t.highway] || ({ footway: 2.5, path: 2, steps: 3, cycleway: 2.5, service: 5 }[t.highway]) || 8, line: pts, kind: t.highway });
      } else if (t.natural === 'water' || t.waterway === 'riverbank') {
        if (isClosed(pts)) out.water.push({ ring: pts, name: t.name || '' });
      } else if (t.waterway === 'river' || t.waterway === 'canal') {
        out.riverLines.push({ name: t.name || '', width: parseFloat(t.width) || (t.waterway === 'canal' ? 20 : 60), line: pts });
      } else if ((t.leisure || t.landuse) && isClosed(pts)) {
        out.parks.push({ ring: pts, name: t.name || '' });
      }
    } else if (el.type === 'relation' && Array.isArray(el.members)) {
      const outers = stitchRings(el.members.filter((m) => m.role !== 'inner').map(memberPts));
      const inners = stitchRings(el.members.filter((m) => m.role === 'inner').map(memberPts));
      for (const ring of outers) {
        const holes = outers.length === 1 ? inners : inners.filter((h) => pointInLL(h[0], ring));
        if (t.building) {
          const levels = parseFloat(t['building:levels']);
          const b = { ring, name: t.name || '', height: clamp(parseFloat(t.height) || (Number.isFinite(levels) ? levels * 3.2 : 14), 3, 320), roof: 'flat' };
          if (holes.length) b.holes = holes;
          out.buildings.push(b);
        } else if (t.natural === 'water' || t.waterway === 'riverbank') {
          const w = { ring, name: t.name || '' };
          if (holes.length) w.holes = holes;
          out.water.push(w);
        }
      }
    } else if (el.type === 'node' && Number.isFinite(el.lat)) {
      out.stations.push([el.lat, el.lon, t.name || 'Station']);
    }
  }
  return out;
}

function toLocalDataset(src, proj) {
  const L = (pts) => pts.map(([lat, lon]) => proj.toLocal(lat, lon));
  const d = { buildings: [], waterPolys: [], riverLines: [], parks: [], roads: [], bridges: [], rails: [] };
  for (const b of src.buildings || []) { const o = { ...b, ring: L(b.ring) }; if (b.holes) o.holes = b.holes.map(L); d.buildings.push(o); }
  for (const w of src.water || []) { const ring = L(w.ring || w); ring.holes = w.holes ? w.holes.map(L) : []; d.waterPolys.push(ring); }
  if (src.river) {
    const left = L(src.river.left), right = L(src.river.right);
    d.waterPolys.push(cleanRing([...left, ...right.slice().reverse()]));
  }
  for (const r of src.riverLines || []) d.riverLines.push({ pts: L(r.line), width: r.width });
  for (const p of src.parks || []) d.parks.push(L(p.ring || p));
  for (const r of src.roads || []) d.roads.push({ ...r, pts: L(r.line) });
  for (const b of src.bridges || []) d.bridges.push({ ...b, pts: L(b.line) });
  for (const r of src.rails || []) d.rails.push({ ...r, pts: L(r.line), stations: (r.stations || []).map(([lat, lon, n]) => [...proj.toLocal(lat, lon), n]) });
  if ((src.stations || []).length && d.rails.length) for (const s of src.stations) d.rails[0].stations.push([...proj.toLocal(s[0], s[1]), s[2]]);
  return d;
}

const LONDON = { lat: 51.5033, lon: -0.1195 };
export const OSM_ATTRIBUTION = 'Map data © OpenStreetMap contributors (ODbL)';
let snapshotPromise = null;
export function loadLondonSnapshot() {
  if (!snapshotPromise) snapshotPromise = fetch(new URL('./assets/geo/london_westminster_osm.json', import.meta.url)).then((r) => { if (!r.ok) throw new Error('snapshot HTTP ' + r.status); return r.json(); }).catch((e) => { snapshotPromise = null; throw e; });
  return snapshotPromise;
}
// Compact snapshot: integer decimetres relative to its centre, +x east, +z south.
export function snapshotToLocal(snap, proj) {
  const u = snap.unitM || 0.1;
  const sp = projector(snap.center.lat, snap.center.lon);
  const same = Math.abs(proj.lat0 - snap.center.lat) < 1e-12 && Math.abs(proj.lon0 - snap.center.lon) < 1e-12;
  const P = (p) => { const x = p[0] * u, z = p[1] * u; if (same) return [x, z]; const [lat, lon] = sp.toGeo(x, z); return proj.toLocal(lat, lon); };
  const R = (r) => r.map(P);
  const d = { buildings: [], waterPolys: [], riverLines: [], parks: [], roads: [], bridges: [], rails: [] };
  for (const b of snap.buildings || []) {
    const o = { ring: R(b.r), height: b.h, roof: b.roof || 'flat', name: b.n || '' };
    if (b.holes) o.holes = b.holes.map(R);
    d.buildings.push(o);
  }
  for (const w of snap.water || []) { const ring = R(w.r); ring.holes = (w.holes || []).map(R); d.waterPolys.push(ring); }
  for (const p of snap.parks || []) d.parks.push(R(p.r));
  for (const r of snap.roads || []) d.roads.push({ pts: R(r.l), width: r.w, kind: r.k, name: r.n || '' });
  for (const b of snap.bridges || []) d.bridges.push({ pts: R(b.l), width: b.w, name: b.n || '' });
  for (const r of snap.rails || []) d.rails.push({ pts: R(r.l), name: r.n || 'Underground line', colour: r.c || '', stations: [] });
  if (d.rails.length) for (const st of snap.stations || []) d.rails[0].stations.push([...P(st), st[2]]);
  d.attribution = snap.attribution;
  return d;
}
export function nearLondonPreset(c) { return Math.abs(c.lat - LONDON.lat) < 0.03 && Math.abs(c.lon - LONDON.lon) < 0.05; }

export async function loadGeoDataset(cfg, key, status = () => {}) {
  const c = normalizeGeoConfig(cfg);
  const bounds = boundsOf(c.lat, c.lon, c.sizeM);
  const proj = projector(c.lat, c.lon);
  const notes = [];
  let source = c.source;
  if (source === 'auto') source = 'osm';   // live OpenStreetMap is the default; the OSM snapshot is the offline fallback
  const offline = async (why) => {
    let data;
    try { data = snapshotToLocal(await loadLondonSnapshot(), projector(LONDON.lat, LONDON.lon)); }
    catch { data = toLocalDataset(londonWestminsterPreset(), projector(LONDON.lat, LONDON.lon)); notes.push('OSM snapshot unavailable; used the small built-in London preset.'); }
    return { data, source: why, elevation: null, notes, bounds, offlineLondon: true };
  };
  if (source === 'offline') return offline('offline-london');
  try {
    status('Fetching OpenStreetMap data…');
    const osm = await postJSON('/api/geo/overpass', { query: overpassQuery(bounds) }, 45000);
    const data = toLocalDataset(parseOverpass(osm), proj);
    if (!data.buildings.length && !data.roads.length && !data.waterPolys.length && !data.riverLines.length) throw new Error('no map features returned for this area');
    let elevation = null, elevSource = null;
    try {
      const n = 24, pts = [];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        pts.push(proj.toGeo(-c.sizeM / 2 + (i / (n - 1)) * c.sizeM, -c.sizeM / 2 + (j / (n - 1)) * c.sizeM));
      }
      status('Fetching terrain elevation…');
      const useGoogle = source === 'google' && !!key;
      if (source === 'google' && !key) notes.push('No Google API key set: used free open elevation instead.');
      const er = await postJSON('/api/geo/elevation', { points: pts, provider: useGoogle ? 'google' : 'open', key: useGoogle ? key : undefined }, 40000);
      if (Array.isArray(er.elevations) && er.elevations.length === n * n) { elevation = { n, values: er.elevations }; elevSource = er.provider; }
      else notes.push('Elevation unavailable (' + (er.error || 'no data') + '): flat ground used.');
    } catch (err) { notes.push('Elevation unavailable (' + err.message + '): flat ground used.'); }
    return { data, source: 'osm', elevation, elevSource, notes, bounds, offlineLondon: false };
  } catch (err) {
    notes.push(`Online geo data unavailable (${err.message}); used the built-in offline London preset.`);
    return offline('offline-london-fallback');
  }
}

// Oriented bounding rectangle of a footprint (minimum-area over edge directions).
// A footprint is rectangular when it has 4 corners that match its oriented bounding rectangle.
function isRectFootprint(ring) {
  if (ring.length !== 4) return false;
  const r = orientedRect(ring); if (!r) return false;
  const a = Math.abs(polyArea(ring)), box = (r.u1 - r.u0) * (r.v1 - r.v0);
  return box > 0 && a / box > 0.96;
}

// Dual carriageways of one named bridge (e.g. Waterloo Bridge) become a single centre-line bridge.
function dedupeBridges(list) {
  const mid = (pts) => pointAt(pts, polyLength(pts) / 2).p;
  const out = [];
  for (const b of list) {
    if (polyLength(b.pts) < 8) continue;
    const m = mid(b.pts);
    const dup = b.name && out.find((o) => o.name === b.name && Math.hypot(mid(o.pts)[0] - m[0], mid(o.pts)[1] - m[1]) < 45);
    if (dup) { if (polyLength(b.pts) > polyLength(dup.pts)) dup.pts = b.pts; dup.width = Math.max(dup.width || 0, b.width || 0) + 8; continue; }
    out.push({ ...b });
  }
  return out;
}

function orientedRect(ring) {
  let best = null;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 0.01) continue;
    const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, z] of ring) { const u = x * ux + z * uz, v = -x * uz + z * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, ux, uz, u0, u1, v0, v1 };
  }
  return best;
}
function minEdgeSpan(ring) { const r = orientedRect(ring); return r ? Math.min(r.u1 - r.u0, r.v1 - r.v0) : 4; }
function orientedGableRoof(ring, rise, y0) {
  const r = orientedRect(ring); if (!r) return null;
  const eu = r.u1 - r.u0, ev = r.v1 - r.v0;
  const g = gableRoofGeometry(eu, ev, rise, 0, 0.35);
  // ridge along the longer local axis: if v is longer, turn the roof by 90 degrees
  g.translate(0, y0, 0);
  g.rotateY(Math.atan2(-r.uz, r.ux));
  const uc = (r.u0 + r.u1) / 2, vc = (r.v0 + r.v1) / 2;
  g.translate(uc * r.ux - vc * r.uz, 0, uc * r.uz + vc * r.ux);
  return g;
}

// ---------- blockout builder ----------
export function buildGeoBlockout(loaded, cfg, MAP = 256) {
  const c = normalizeGeoConfig(cfg);
  const size = c.sizeM, half = size / 2;
  const D = loaded.data;
  const vs = c.verticalScale;
  const group = new THREE.Group(); group.name = 'Geo Blockout';

  const buildings = D.buildings.filter((b) => b.name !== 'London Eye').map((b) => ({ ...b, ring: clipPolygon(cleanRing(b.ring), half), holes: (b.holes || []).map((h) => clipPolygon(cleanRing(h), half)).filter((h) => h.length >= 3) })).filter((b) => b.ring.length >= 3 && Math.abs(polyArea(b.ring)) > 4);
  const waterHoles = new Map();
  for (const r of D.waterPolys) waterHoles.set(r, r.holes || []);
  const waterPolys = D.waterPolys.map((r) => { const c2 = clipPolygon(cleanRing(r), half); c2.holes = (r.holes || []).map((h) => clipPolygon(cleanRing(h), half)).filter((h) => h.length >= 3); return c2; }).filter((r) => r.length >= 3);
  const parks = D.parks.map((r) => clipPolygon(cleanRing(r), half)).filter((r) => r.length >= 3);
  const clipLines = (arr) => arr.flatMap((r) => clipPolyline(r.pts, half).map((pts) => ({ ...r, pts })));
  const roads = clipLines(D.roads), bridges = dedupeBridges(clipLines(D.bridges)), rails = clipLines(D.rails), riverLines = clipLines(D.riverLines);

  const inWater = (x, z) => waterPolys.some((r) => pointInPoly(x, z, r)) || riverLines.some((r) => distToPolyline(x, z, r.pts) < r.width / 2);
  const waterEdgeDist = (x, z) => {
    let d = Infinity;
    for (const r of waterPolys) for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; d = Math.min(d, distToSeg(x, z, a[0], a[1], b[0], b[1])); }
    for (const r of riverLines) d = Math.min(d, Math.abs(distToPolyline(x, z, r.pts) - r.width / 2));
    return d;
  };

  let elevFn;
  if (loaded.elevation) {
    const { n, values } = loaded.elevation;
    let lo = Infinity; for (const v of values) if (Number.isFinite(v)) lo = Math.min(lo, v);
    if (!Number.isFinite(lo)) lo = 0;
    const base = (x, z) => {
      const u = clamp((x / size + 0.5) * (n - 1), 0, n - 1.0001), v = clamp((z / size + 0.5) * (n - 1), 0, n - 1.0001);
      const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
      const a = values[j * n + i], b = values[j * n + i + 1], cc = values[(j + 1) * n + i], d = values[(j + 1) * n + i + 1];
      return (a + (b - a) * fu + (cc - a) * fv + (a - b - cc + d) * fu * fv) - lo;
    };
    elevFn = (x, z) => { const h = base(x, z); return inWater(x, z) ? h - 3.5 * clamp(waterEdgeDist(x, z) / 30, 0.2, 1) : h; };
  } else if (loaded.offlineLondon) {
    elevFn = (x, z) => {
      const base = 5.2 - x * 0.0012 - z * 0.0006 + 0.6 * Math.sin(x / 170) * Math.cos(z / 210);
      if (inWater(x, z)) { const t = clamp(waterEdgeDist(x, z) / 45, 0, 1); return 1.2 - 3.4 * t; }
      const d = waterEdgeDist(x, z);
      if (d < 16) { const t = d / 16; return 1.4 * (1 - t) + base * t; }
      return base;
    };
  } else {
    elevFn = (x, z) => (inWater(x, z) ? -2.5 : 0.5);
  }
  const H = (x, z) => elevFn(x, z) * vs;

  // Landscape Mode paint classes + height map (MAP x MAP)
  const heights = new Float32Array(MAP * MAP), classes = new Uint8Array(MAP * MAP), raw = new Float32Array(MAP * MAP);
  let waterLevelGuess = -1.0 * vs;
  { let s0 = 0, n0 = 0; for (let j = 0; j < MAP; j += 2) for (let i = 0; i < MAP; i += 2) { const x = ((i + 0.5) / MAP - 0.5) * size, z = ((j + 0.5) / MAP - 0.5) * size; if (inWater(x, z)) { s0 += H(x, z); n0++; } } if (n0) waterLevelGuess = s0 / n0 + 2.3 * vs; }
  let hLo = Infinity, hHi = -Infinity;
  for (let j = 0; j < MAP; j++) for (let i = 0; i < MAP; i++) {
    const x = ((i + 0.5) / MAP - 0.5) * size, z = ((j + 0.5) / MAP - 0.5) * size, k = j * MAP + i;
    let h = H(x, z);
    // Pull the carved bank slope onto the land side of the OSM shoreline so terrain never pokes up inside the
    // water polygon; the vector embankment shelf then covers the stepped slope on the land side.
    if (!inWater(x, z) && waterPolys.length) { const d = waterEdgeDist(x, z); const band = size / MAP * 3.4; if (d < band) h = Math.min(h, waterLevelGuess - 3.0 * vs); }
    raw[k] = h; hLo = Math.min(hLo, h); hHi = Math.max(hHi, h);
    let cls = 0;                                                              // sand slot = urban ground
    if (parks.some((r) => pointInPoly(x, z, r))) cls = 1;                      // grass = parks
    if (roads.some((r) => r.kind !== 'footway' && r.kind !== 'path' && r.kind !== 'steps' && r.kind !== 'cycleway' && distToPolyline(x, z, r.pts) < r.width / 2 + 1)) cls = 3; // mountain slot = roads
    if (inWater(x, z)) cls = 2;                                               // water = river
    classes[k] = cls;
  }
  const span = Math.max(0.5, hHi - hLo);
  for (let i = 0; i < raw.length; i++) heights[i] = (raw[i] - hLo) / span;

  let ws = 0, wn = 0;
  for (let k = 0; k < raw.length; k += 3) if (classes[k] === 2) { ws += raw[k]; wn++; }
  const waterLevel = wn ? ws / wn + 3.6 * vs : hLo + 0.5;   // high enough to cover the grid-stepped bank slope, so the visible shoreline is the vector polygon edge

  const waterGroup = new THREE.Group(); waterGroup.name = 'Water';
  {
    // Crisp triangulated vector water polygons (real OSM shorelines, island holes), sitting just above the carved bed.
    const geos = waterPolys.map((r) => { const g = flatRing(r, r.holes); g.translate(0, waterLevel, 0); return g; });
    for (const r of riverLines) geos.push(ribbon(r.pts, r.width, () => waterLevel));
    // Vector embankment walls: vertical quads along every water polygon edge, from below the water up to the
    // bank top. They hide the grid-stepped carved bank slope, so the visible shoreline is the OSM polygon edge.
    const quay = [];
    const cellM = size / 256;
    const bankTop = (x, z) => { let m = H(x, z); for (const d of [cellM, cellM * 2]) for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; m = Math.max(m, H(x + Math.cos(a) * d, z + Math.sin(a) * d)); } return m; };

    const wallRing = (ring, inward = false) => {
      const ccw = polyArea(ring) > 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 0.05) continue;
        const steps = Math.max(1, Math.ceil(len / 8));
        for (let k = 0; k < steps; k++) {
          const t0 = k / steps, t1 = (k + 1) / steps;
          let x0 = a[0] + (b[0] - a[0]) * t0, z0 = a[1] + (b[1] - a[1]) * t0, x1 = a[0] + (b[0] - a[0]) * t1, z1 = a[1] + (b[1] - a[1]) * t1;
          // push the wall onto the land side, past the grid-stepped bank slope
          let nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
          const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
          const probe = cellM * 0.6;
          const inA = pointInPoly(mx + nx * probe, mz + nz * probe, ring), inB = pointInPoly(mx - nx * probe, mz - nz * probe, ring);
          if (inA && !inB) { nx = -nx; nz = -nz; }
          if (inward) { nx = -nx; nz = -nz; }
          const off = cellM * 3.2;
          x0 += nx * off; z0 += nz * off; x1 += nx * off; z1 += nz * off;
          const top0 = Math.max(bankTop(x0, z0), waterLevel) + 0.12, top1 = Math.max(bankTop(x1, z1), waterLevel) + 0.12;
          const bot = waterLevel - 3.5;
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute([x0, bot, z0, x1, bot, z1, x1, top1, z1, x0, bot, z0, x1, top1, z1, x0, top0, z0], 3));
          g.computeVertexNormals();
          quay.push(g);
        }
      }
    };
    for (const r of waterPolys) { wallRing(r); for (const h of r.holes || []) wallRing(h, true); }
    // Flat vector shelf from the shoreline polygon out to the offset wall, at bank-top height: covers the
    // grid-stepped slope between the wall and the water so the shoreline reads as the clean OSM polygon edge.
    const shelfGeos = [];
    const shelfRing = (ring, inward = false) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 0.05) continue;
        let nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len;
        const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, probe = cellM * 0.6;
        const inA = pointInPoly(mx + nx * probe, mz + nz * probe, ring), inB = pointInPoly(mx - nx * probe, mz - nz * probe, ring);
        if (inA && !inB) { nx = -nx; nz = -nz; }
        if (inward) { nx = -nx; nz = -nz; }
        const off = cellM * 3.2 + 0.3;
        const y = Math.max(bankTop(mx, mz), waterLevel) + 0.16;
        const g = new THREE.BufferGeometry();
        const p0 = [a[0], y, a[1]], p1 = [b[0], y, b[1]], p2 = [b[0] + nx * off, y, b[1] + nz * off], p3 = [a[0] + nx * off, y, a[1] + nz * off];
        g.setAttribute('position', new THREE.Float32BufferAttribute([...p0, ...p1, ...p2, ...p0, ...p2, ...p3], 3));
        g.computeVertexNormals();
        shelfGeos.push(g);
      }
    };
    for (const r of waterPolys) { shelfRing(r); for (const h of r.holes || []) shelfRing(h, true); }
    const shm = mergedMesh(shelfGeos, mat(0x8f8a80, { side: THREE.DoubleSide }), 'River Embankment Tops');
    if (shm) { shm.userData.geoLayer = 'water'; waterGroup.add(shm); }
    const qm = mergedMesh(quay, mat(0x9a948a, { side: THREE.DoubleSide }), 'River Embankments');
    if (qm) { qm.userData.geoLayer = 'water'; waterGroup.add(qm); }
    const m = mergedMesh(geos, mat(0x2f6fb5, { side: THREE.DoubleSide }), 'River / Water');
    if (m) m.userData.vectorWater = true;
    if (m) { m.userData.geoLayer = 'water'; waterGroup.add(m); }
  }

  const parkGroup = new THREE.Group(); parkGroup.name = 'Parks';
  {
    const m = mergedMesh(parks.map((r) => flatRing(r)), mat(0x5f9e45, { side: THREE.DoubleSide }), 'Parks');
    if (m) {
      const p = m.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, H(p.getX(i), p.getZ(i)) + 0.1);
      m.geometry.computeVertexNormals();
      m.userData.geoLayer = 'parks'; parkGroup.add(m);
    }
  }

  const roadGroup = new THREE.Group(); roadGroup.name = 'Roads';
  {
    // Clean vector road ribbons with hierarchical widths, draped on the terrain.
    const items = [];
    for (const r of roads) {
      const g = ribbon(r.pts, r.width, (x, z) => H(x, z) + (MAJOR.has(r.kind) ? 0.28 : 0.2));
      if (g) items.push({ geo: g, color: ROAD_COL[r.kind] || 0x4a4d53 });
    }
    const m = colouredMesh(items, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }), 'Roads');
    if (m) m.userData.vectorRoads = true;
    if (m) { m.userData.geoLayer = 'roads'; roadGroup.add(m); }
  }

  const buildingGroup = new THREE.Group(); buildingGroup.name = 'Buildings';
  const buildingInfo = [];
  {
    // Real OSM polygon footprints (L-shapes, courtyards) extruded to real heights, merged into
    // two vertex-coloured meshes (flat-roof blocks, gabled blocks + roofs) = a handful of draw calls.
    const flat = [], gabled = [];
    let nonRect = 0, courtyards = 0;
    for (const b of buildings) {
      const ring = b.ring;
      const [cx, cz] = centroid(ring);
      const base = Math.min(...ring.map(([x, z]) => H(x, z)), H(cx, cz)) - 0.3;
      const h = b.height * vs;
      const wall = extrudeRing(ring, base, h, b.holes);
      const tint = 0.9 + 0.2 * hash01(cx, cz);
      const wc = new THREE.Color(WALL_PALETTE[Math.floor(hash01(cx, cz, 1) * WALL_PALETTE.length) % WALL_PALETTE.length]).multiplyScalar(tint);
      if (b.roof === 'gabled') {
        gabled.push({ geo: wall, color: wc });
        const rg = orientedGableRoof(ring, clamp(minEdgeSpan(ring) * 0.28, 1.5, 6) * vs, base + h + 0.03);
        if (rg) gabled.push({ geo: rg, color: new THREE.Color(ROOF_PALETTE[Math.floor(hash01(cx, cz, 2) * ROOF_PALETTE.length) % ROOF_PALETTE.length]) });
      } else {
        // flat roofs: slightly darker cap tint via the same wall colour (roof faces are the top of the extrusion)
        flat.push({ geo: wall, color: wc });
      }
      if (!isRectFootprint(ring)) nonRect++;
      if (b.holes && b.holes.length) courtyards++;
      buildingInfo.push({ name: b.name, height: b.height, roof: b.roof || 'flat', vertices: ring.length, holes: (b.holes || []).length });
    }
    const vmat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true });
    const wm = colouredMesh(flat, vmat(), 'Building Blocks');
    if (wm) { wm.userData.geoLayer = 'buildings'; buildingGroup.add(wm); }
    const rm = colouredMesh(gabled, vmat(), 'Gabled Buildings & Roofs');
    if (rm) { rm.userData.geoLayer = 'buildings'; buildingGroup.add(rm); }
    buildingGroup.userData.footprints = { nonRectangular: nonRect, courtyards, mergedMeshes: buildingGroup.children.length };
  }

  // ---- parametric open-arch bridges (shared archSpanParts from the Blockout library) ----
  const bridgeGroup = new THREE.Group(); bridgeGroup.name = 'Arch Bridges';
  const bridgeInfo = [];
  {
    for (const br of bridges) {
      const L = polyLength(br.pts); if (L < 8) continue;
      const spans = c.bridge.archSpans;
      const width = c.bridge.deckWidthM;
      const start = pointAt(br.pts, 0), end = pointAt(br.pts, L), midP = pointAt(br.pts, L / 2);
      const bed = Math.min(waterLevel - 1.5 * vs, H(midP.p[0], midP.p[1]));
      const rise = c.bridge.archRiseM * vs;
      const springY = waterLevel + Math.max(0.5, c.bridge.clearanceM * vs - rise);
      const deck = 0.9 * vs;
      const deckTop = springY + rise + deck;
      const spanLen = L / spans;
      const pierW = clamp(spanLen * 0.2, 1.8, 5);
      const stone = [], piers = [], decks = [];
      const place = (g, at, yaw, dy = 0) => { g.translate(0, dy, 0); g.rotateY(yaw); g.translate(at[0], 0, at[1]); return g; };
      for (let s = 0; s < spans; s++) {
        const mid = pointAt(br.pts, (s + 0.5) * spanLen);
        const yaw = Math.atan2(-mid.dir[1], mid.dir[0]);
        const parts = archSpanParts({ span: spanLen + 0.05, width, clearance: 0, rise, deck, wall: Math.min(0.9, width * 0.08), pierW, parapet: 1.1 * vs });
        parts.parts.forEach((g, idx) => {
          place(g, mid.p, yaw, springY);
          (idx < 3 ? stone : decks).push(g);
        });
      }
      for (let s = 0; s <= spans; s++) {
        const at = pointAt(br.pts, s * spanLen);
        const yaw = Math.atan2(-at.dir[1], at.dir[0]);
        const bottom = Math.min(bed, H(at.p[0], at.p[1])) - 1.0;
        const topY = springY + rise * 0.3;
        const hgt = Math.max(1, topY - bottom);
        const g = new THREE.BoxGeometry(pierW, hgt, width + 1.0);
        g.translate(0, bottom + hgt / 2, 0); g.rotateY(yaw); g.translate(at.p[0], 0, at.p[1]);
        piers.push(g);
        // pointed cutwaters on both faces
        for (const side of [-1, 1]) {
          const cw = new THREE.CylinderGeometry(pierW * 0.5, pierW * 0.5, hgt, 3);
          cw.rotateY(Math.PI / 2); cw.translate(0, bottom + hgt / 2, side * (width / 2 + 0.5 + pierW * 0.2));
          cw.rotateY(yaw); cw.translate(at.p[0], 0, at.p[1]);
          piers.push(cw);
        }
      }
      // abutments / approach blocks at both ends down to the bank
      for (const pt of [start, end]) {
        const yaw = Math.atan2(-pt.dir[1], pt.dir[0]);
        const bank = H(pt.p[0], pt.p[1]);
        const bottom = Math.min(bank, bed) - 0.5;
        const hgt = Math.max(0.5, deckTop - bottom);
        const g = new THREE.BoxGeometry(Math.min(6, spanLen * 0.3), hgt, width);
        g.translate(0, bottom + hgt / 2, 0); g.rotateY(yaw); g.translate(pt.p[0], 0, pt.p[1]);
        piers.push(g);
      }
      const bg = new THREE.Group(); bg.name = br.name || 'Bridge';
      const sm = mergedMesh(stone, mat(0xb7a48a, { side: THREE.DoubleSide }), 'Arch Vaults');
      const pm = mergedMesh(piers, mat(0x9c8a72), 'Bridge Piers');
      const dm = mergedMesh(decks, mat(0xcfc4b0), 'Bridge Deck & Parapets');
      for (const m of [sm, pm, dm]) if (m) { m.userData.geoLayer = 'bridges'; bg.add(m); }
      const info = { name: br.name || 'Bridge', lengthM: +L.toFixed(1), spans, piers: spans + 1, deckTopY: +deckTop.toFixed(2), springY: +springY.toFixed(2), crownUnderY: +(springY + rise).toFixed(2), waterLevelY: +waterLevel.toFixed(2), clearanceM: c.bridge.clearanceM, archRiseM: c.bridge.archRiseM, deckWidthM: width, centre: [+midP.p[0].toFixed(1), +midP.p[1].toFixed(1)], dir: [+midP.dir[0].toFixed(3), +midP.dir[1].toFixed(3)], openArch: true };
      bg.userData.bridge = info;
      bridgeInfo.push(info);
      bridgeGroup.add(bg);
    }
  }

  // ---- underground tube tunnels ----
  const tunnelGroup = new THREE.Group(); tunnelGroup.name = 'Underground Tunnels';
  const tunnelInfo = [];
  const depth = c.tunnel.depthM, radius = c.tunnel.diameterM / 2;
  {
    const byName = new Map();
    for (const rl of rails) {
      const pts = resample(rl.pts, 8);
      if (pts.length < 2) continue;
      // crown of the bore sits depth metres below the local terrain surface
      const curvePts = pts.map(([x, z]) => new THREE.Vector3(x, H(x, z) - depth - radius, z));
      const curve = new THREE.CatmullRomCurve3(curvePts, false, 'centripetal');
      const tubular = Math.max(8, Math.min(400, pts.length * 2));
      const colour = new THREE.Color(rl.colour && /^#[0-9a-f]{6}$/i.test(rl.colour) ? rl.colour : '#9aa0a6');
      const om = new THREE.Mesh(new THREE.TubeGeometry(curve, tubular, radius + 0.35, 14, false), mat(colour.clone().lerp(new THREE.Color(0xffffff), 0.3), { side: THREE.DoubleSide }));
      om.name = rl.name; om.userData.geoLayer = 'tunnels';
      const im = new THREE.Mesh(new THREE.TubeGeometry(curve, tubular, radius, 14, false), new THREE.MeshStandardMaterial({ color: 0x15181c, side: THREE.BackSide, roughness: 1 }));
      im.name = rl.name + ' bore'; im.userData.geoLayer = 'tunnels';
      tunnelGroup.add(om, im);
      const crowns = curvePts.map((p, i) => p.y + radius);
      const prev = byName.get(rl.name);
      const info = { name: rl.name, crownYMin: +Math.min(...crowns).toFixed(3), crownYMax: +Math.max(...crowns).toFixed(3), centreYMean: +(curvePts.reduce((s, p) => s + p.y, 0) / curvePts.length).toFixed(3), depthM: depth, diameterM: c.tunnel.diameterM };
      if (prev) { prev.centreYMean = +((prev.centreYMean + info.centreYMean) / 2).toFixed(3); prev.crownYMin = Math.min(prev.crownYMin, info.crownYMin); prev.crownYMax = Math.max(prev.crownYMax, info.crownYMax); }
      else { byName.set(rl.name, info); tunnelInfo.push(info); }
    }
    let shaftCount = 0;
    if (c.tunnel.stationShafts) {
      const seen = new Set(), shafts = [];
      for (const rl of D.rails) for (const st of rl.stations || []) {
        const key = st[2] || `${st[0].toFixed(0)},${st[1].toFixed(0)}`;
        if (seen.has(key) || Math.abs(st[0]) > half || Math.abs(st[1]) > half) continue;
        seen.add(key);
        const g0 = H(st[0], st[1]);
        const top = g0 + 0.8, bot = g0 - depth - radius * 2;
        const shaft = new THREE.CylinderGeometry(4.2, 4.2, top - bot, 16, 1, true);
        shaft.translate(st[0], (top + bot) / 2, st[1]); shafts.push(shaft);
        const head = new THREE.CylinderGeometry(5.4, 5.4, 1.2, 16);
        head.translate(st[0], g0 + 1.0, st[1]); shafts.push(head);
      }
      shaftCount = seen.size;
      const sm = mergedMesh(shafts, mat(0xd8dce2, { side: THREE.DoubleSide }), 'Station Shafts');
      if (sm) { sm.userData.geoLayer = 'tunnels'; tunnelGroup.add(sm); }
    }
    tunnelGroup.userData.shafts = shaftCount;
  }

  const counts = {
    buildings: buildings.length,
    bridges: bridgeInfo.length,
    bridgeSpans: bridgeInfo.reduce((s, b) => s + b.spans, 0),
    tunnels: tunnelInfo.length,
    stationShafts: tunnelGroup.userData.shafts || 0,
    roads: roads.length,
    water: waterPolys.length + riverLines.length,
    parks: parks.length,
    tunnelDepthM: depth,
  };
  const layerGroups = { water: waterGroup, parks: parkGroup, roads: roadGroup, buildings: buildingGroup, bridges: bridgeGroup, tunnels: tunnelGroup };
  for (const g of Object.values(layerGroups)) group.add(g);
  group.userData.geo = { counts, bridges: bridgeInfo, tunnels: tunnelInfo, source: loaded.source, sizeM: size };
  return {
    group, layerGroups, counts, heights, classes, hLo, hHi, span, sizeM: size, waterLevel,
    bridges: bridgeInfo, tunnels: tunnelInfo, buildings: buildingInfo, sampleGround: H,
    preview: { buildings: buildings.map((b) => b.ring), water: waterPolys, riverLines: riverLines.map((r) => r.pts), parks, roads: roads.map((r) => r.pts), bridges: bridges.map((b) => b.pts), rails: rails.map((r) => r.pts) },
  };
}

// ---------- Landscape Mode integration + Geo Blockout panel ----------
const PANEL_HTML = `
<details open id="lGeoSec"><summary>Real-World Geo Blockout</summary>
  <div class="hint0">Deterministic city blockout from real geo data. No AI calls, no credits used.</div>
  <div class="row"><span>City</span><select id="gPreset" class="txt"></select></div>
  <div class="row geo3"><label>Lat<input id="gLat" class="txt" type="number" step="0.0001"></label><label>Lon<input id="gLon" class="txt" type="number" step="0.0001"></label><label>Size m<input id="gSize" class="txt" type="number" min="200" max="1200" step="50"></label></div>
  <canvas id="gMap" width="296" height="220" title="Drag the box to move the area, drag a corner to resize, click outside to re-centre"></canvas>
  <div class="geo-bounds" id="gBounds"></div>
  <div class="row"><span>Source</span><select id="gSource" class="txt">
    <option value="auto">OpenStreetMap (Live) — default</option>
    <option value="offline">Offline OSM snapshot: London — Westminster</option>
    <option value="osm">OpenStreetMap + open elevation (free)</option>
    <option value="google">Google elevation (API key) + OSM</option>
  </select></div>
  <div class="row"><span>Google key</span><input id="gKey" class="txt" type="password" autocomplete="off" placeholder="optional" spellcheck="false"><button class="btn" id="gKeyCheck" title="Check the key against Google elevation / map tiles">Check</button><button class="btn" id="gKeyClear" title="Forget the saved key">✕</button></div>
  <div class="geo-status" id="gKeyStatus">No Google key: free OpenStreetMap + offline London work without one. The key is kept only in this browser.</div>
  <div class="geo-layers" id="gLayers">
    <label class="chk"><input type="checkbox" data-layer="terrain" checked> Terrain</label>
    <label class="chk"><input type="checkbox" data-layer="buildings" checked> Buildings</label>
    <label class="chk"><input type="checkbox" data-layer="roads" checked> Roads</label>
    <label class="chk"><input type="checkbox" data-layer="water" checked> Water / River</label>
    <label class="chk"><input type="checkbox" data-layer="parks" checked> Parks</label>
    <label class="chk"><input type="checkbox" data-layer="bridges" checked> Arch Bridges</label>
    <label class="chk"><input type="checkbox" data-layer="tunnels" checked> Tube Tunnels</label>
  </div>
  <div class="geo-sub">Arch bridges</div>
  <div class="row"><span>Arch spans</span><input id="gSpans" type="range" min="1" max="8" step="1"><b id="gSpansV"></b></div>
  <div class="row"><span>Clearance (m)</span><input id="gClear" type="range" min="2" max="20" step="0.5"><b id="gClearV"></b></div>
  <div class="row"><span>Arch rise (m)</span><input id="gRise" type="range" min="0.8" max="10" step="0.2"><b id="gRiseV"></b></div>
  <div class="row"><span>Deck width (m)</span><input id="gDeckW" type="range" min="4" max="40" step="1"><b id="gDeckWV"></b></div>
  <div class="geo-sub">Underground Tube tunnels</div>
  <div class="row"><span>Depth below ground (m)</span><input id="gDepth" type="range" min="4" max="60" step="1"><b id="gDepthV"></b></div>
  <div class="row"><span>Tunnel diameter (m)</span><input id="gDiam" type="range" min="2" max="12" step="0.1"><b id="gDiamV"></b></div>
  <label class="row chk"><input id="gShafts" type="checkbox" checked> Station shafts</label>
  <label class="row chk"><input id="gCut" type="checkbox"> Underground cutaway / X-ray</label>
  <button class="primary" id="gGenerate">Generate Geo Blockout</button>
  <div class="row"><button class="btn" id="gClearGeo">Clear blockout</button><button class="btn" id="gSend" title="Send the landscape and geo blockout to the scene for Play Mode">Send to Scene</button></div>
  <div class="geo-status" id="gStatus">Pick a city, adjust the box, then Generate.</div>
  <div class="geo-counts" id="gCounts"></div>
  <div class="geo-attrib" id="gAttrib">Map data © OpenStreetMap contributors (ODbL)</div>
</details>`;

const PANEL_CSS = `
#lGeoSec .geo3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px}
#lGeoSec .geo3 label{display:flex;flex-direction:column;font-size:11px;color:var(--mute);gap:2px}
#lGeoSec #gMap{width:100%;height:auto;display:block;border-radius:4px;background:#1d232b;cursor:crosshair;touch-action:none;margin:4px 0}
#lGeoSec .geo-bounds,#lGeoSec .geo-status,#lGeoSec .geo-counts{font-size:11px;color:var(--mute);margin:2px 0 4px;line-height:1.35;word-break:break-word}
#lGeoSec .geo-counts{color:var(--text)}
#lGeoSec .geo-layers{display:grid;grid-template-columns:1fr 1fr;gap:2px 6px;margin:4px 0}
#lGeoSec .geo-sub{font-weight:600;margin:6px 0 2px;font-size:12px}
#lGeoSec select.txt{min-width:0}
`;

export function installGeoBlockout(host) {
  const { panel, state, builder, MAP } = host;
  const style = document.createElement('style'); style.textContent = PANEL_CSS; document.head.appendChild(style);
  const holder = document.createElement('div'); holder.innerHTML = PANEL_HTML;
  panel.insertBefore(holder.firstElementChild, panel.firstElementChild);
  const $ = (id) => panel.querySelector('#' + id);

  let cfg = GEO_DEFAULTS();
  let loaded = null, built = null, busy = false;
  let savedLandscape = null;
  const readKey = () => { try { return localStorage.getItem(GEO_KEY_STORAGE) || ''; } catch { return ''; } };
  const setStatus = (m) => { $('gStatus').textContent = m; };

  // presets
  $('gPreset').innerHTML = GEO_PRESETS.map((p) => `<option value="${p.id}">${p.name}</option>`).join('') + '<option value="custom">Custom area</option>';

  function syncUI() {
    $('gPreset').value = GEO_PRESETS.some((p) => p.id === cfg.preset) ? cfg.preset : 'custom';
    $('gLat').value = cfg.lat.toFixed(5); $('gLon').value = cfg.lon.toFixed(5); $('gSize').value = Math.round(cfg.sizeM);
    $('gSource').value = cfg.source;
    panel.querySelectorAll('#gLayers input[data-layer]').forEach((i) => { i.checked = !!cfg.layers[i.dataset.layer]; });
    const setR = (id, v, f = (x) => x) => { $(id).value = v; $(id + 'V').textContent = f(v); };
    setR('gSpans', cfg.bridge.archSpans); setR('gClear', cfg.bridge.clearanceM, (v) => (+v).toFixed(1));
    setR('gRise', cfg.bridge.archRiseM, (v) => (+v).toFixed(1)); setR('gDeckW', cfg.bridge.deckWidthM);
    setR('gDepth', cfg.tunnel.depthM); setR('gDiam', cfg.tunnel.diameterM, (v) => (+v).toFixed(1));
    $('gShafts').checked = !!cfg.tunnel.stationShafts;
    $('gCut').checked = !!cfg.cutaway;
    drawMap();
  }

  // ---------- mini-map ----------
  const map = $('gMap'), mg = map.getContext('2d');
  const VIEW = 2.6; // mini-map shows VIEW x the selected area
  let view = { lat: cfg.lat, lon: cfg.lon };
  let previewData = null;
  const mapScale = () => map.width / (cfg.sizeM * VIEW);
  function mapToPx(x, z) { const s = mapScale(); const p = projector(view.lat, view.lon); return [map.width / 2 + x * s, map.height / 2 + z * s, p]; }
  function localOf(lat, lon) { return projector(view.lat, view.lon).toLocal(lat, lon); }
  function drawMap() {
    const W = map.width, Hh = map.height, s = mapScale();
    mg.fillStyle = '#232a24'; mg.fillRect(0, 0, W, Hh);
    // context: preview of loaded data (in its own local frame) or graticule
    if (previewData && built) {
      const off = localOf(built.centre.lat, built.centre.lon);
      const drawPoly = (rings, fill, stroke) => { for (const r of rings) { mg.beginPath(); r.forEach(([x, z], i) => { const X = W / 2 + (x + off[0]) * s, Y = Hh / 2 + (z + off[1]) * s; if (i) mg.lineTo(X, Y); else mg.moveTo(X, Y); }); mg.closePath(); if (fill) { mg.fillStyle = fill; mg.fill(); } if (stroke) { mg.strokeStyle = stroke; mg.stroke(); } } };
      const drawLines = (lines, stroke, w) => { mg.strokeStyle = stroke; mg.lineWidth = w; for (const l of lines) { mg.beginPath(); l.forEach(([x, z], i) => { const X = W / 2 + (x + off[0]) * s, Y = Hh / 2 + (z + off[1]) * s; if (i) mg.lineTo(X, Y); else mg.moveTo(X, Y); }); mg.stroke(); } mg.lineWidth = 1; };
      drawPoly(previewData.parks, '#3f6b34');
      drawPoly(previewData.water, '#2b5f9e');
      drawLines(previewData.riverLines, '#2b5f9e', Math.max(2, 60 * s));
      drawLines(previewData.roads, '#6b6f76', Math.max(1, 8 * s));
      drawPoly(previewData.buildings, '#b8ad99');
      drawLines(previewData.bridges, '#f0d9a0', Math.max(2, 10 * s));
      drawLines(previewData.rails, '#d08cff', 1.2);
    } else {
      mg.strokeStyle = '#313a33'; mg.lineWidth = 1;
      for (let i = 0; i <= 8; i++) { const x = (i / 8) * W, y = (i / 8) * Hh; mg.beginPath(); mg.moveTo(x, 0); mg.lineTo(x, Hh); mg.moveTo(0, y); mg.lineTo(W, y); mg.stroke(); }
      mg.fillStyle = '#7d8a80'; mg.font = '11px sans-serif'; mg.fillText('Generate to preview map features', 10, Hh - 10);
    }
    // selection box
    const c = localOf(cfg.lat, cfg.lon);
    const cx = W / 2 + c[0] * s, cy = Hh / 2 + c[1] * s, hs = (cfg.sizeM / 2) * s;
    mg.fillStyle = 'rgba(255,150,40,0.12)'; mg.fillRect(cx - hs, cy - hs, hs * 2, hs * 2);
    mg.strokeStyle = '#ff9628'; mg.lineWidth = 2; mg.strokeRect(cx - hs, cy - hs, hs * 2, hs * 2); mg.lineWidth = 1;
    mg.fillStyle = '#ff9628';
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) mg.fillRect(cx + dx * hs - 4, cy + dy * hs - 4, 8, 8);
    mg.fillStyle = '#ffffff'; mg.font = '10px sans-serif'; mg.fillText('N ↑', W - 26, 14);
    mg.fillStyle = '#ffd2a0'; mg.fillText(`${Math.round(cfg.sizeM)} m`, cx - hs + 4, cy - hs + 12);
    const b = boundsOf(cfg.lat, cfg.lon, cfg.sizeM);
    const est = built ? built.counts : null;
    $('gBounds').textContent = `S ${b.south.toFixed(5)}  W ${b.west.toFixed(5)}  N ${b.north.toFixed(5)}  E ${b.east.toFixed(5)}` +
      (est ? ` · ${est.buildings} buildings, ${est.roads} roads, ${est.bridges} bridges, ${est.tunnels} tube lines` : ' · drag box to move, corners to resize');
    map.dataset.box = JSON.stringify({ cx, cy, hs });
  }
  let drag = null;
  const evPx = (e) => { const r = map.getBoundingClientRect(); return [(e.clientX - r.left) * map.width / r.width, (e.clientY - r.top) * map.height / r.height]; };
  map.addEventListener('pointerdown', (e) => {
    const [px, py] = evPx(e); const box = JSON.parse(map.dataset.box || '{}');
    const nearCorner = [[-1, -1], [1, -1], [1, 1], [-1, 1]].some(([dx, dy]) => Math.hypot(px - (box.cx + dx * box.hs), py - (box.cy + dy * box.hs)) < 9);
    const inside = Math.abs(px - box.cx) <= box.hs && Math.abs(py - box.cy) <= box.hs;
    map.setPointerCapture(e.pointerId);
    if (nearCorner) drag = { mode: 'resize' };
    else if (inside) drag = { mode: 'move', px, py, lat: cfg.lat, lon: cfg.lon };
    else {
      const s = mapScale(); const [lat, lon] = projector(view.lat, view.lon).toGeo((px - map.width / 2) / s, (py - map.height / 2) / s);
      cfg.lat = lat; cfg.lon = lon; cfg.preset = presetFor(cfg); syncUI();
      drag = { mode: 'move', px, py, lat, lon };
    }
  });
  map.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [px, py] = evPx(e); const s = mapScale();
    if (drag.mode === 'move') {
      const [lat0, lon0] = [drag.lat, drag.lon];
      const start = projector(view.lat, view.lon).toLocal(lat0, lon0);
      const [lat, lon] = projector(view.lat, view.lon).toGeo(start[0] + (px - drag.px) / s, start[1] + (py - drag.py) / s);
      cfg.lat = lat; cfg.lon = lon;
    } else {
      const c = localOf(cfg.lat, cfg.lon);
      const cx = map.width / 2 + c[0] * s, cy = map.height / 2 + c[1] * s;
      cfg.sizeM = clamp(Math.max(Math.abs(px - cx), Math.abs(py - cy)) * 2 / s, 200, 1200);
    }
    cfg.preset = presetFor(cfg); syncUI();
  });
  const endDrag = () => { drag = null; };
  map.addEventListener('pointerup', endDrag); map.addEventListener('pointercancel', endDrag);
  function presetFor(c) {
    const p = GEO_PRESETS.find((q) => Math.abs(q.lat - c.lat) < 1e-4 && Math.abs(q.lon - c.lon) < 1e-4);
    return p ? p.id : (c.preset === 'london-westminster' && nearLondonPreset(c) ? 'london-westminster' : 'custom');
  }

  // ---------- controls ----------
  $('gPreset').onchange = (e) => {
    const p = GEO_PRESETS.find((q) => q.id === e.target.value);
    if (p) { cfg.preset = p.id; cfg.lat = p.lat; cfg.lon = p.lon; cfg.sizeM = p.size; view = { lat: p.lat, lon: p.lon }; }
    syncUI();
  };
  const numChange = (id, fn) => { $(id).onchange = (e) => { fn(+e.target.value); cfg = normalizeGeoConfig(cfg); cfg.preset = presetFor(cfg); syncUI(); }; };
  numChange('gLat', (v) => { cfg.lat = v; view.lat = v; });
  numChange('gLon', (v) => { cfg.lon = v; view.lon = v; });
  numChange('gSize', (v) => { cfg.sizeM = v; });
  $('gSource').onchange = (e) => { cfg.source = e.target.value; syncUI(); };
  panel.querySelectorAll('#gLayers input[data-layer]').forEach((i) => { i.onchange = () => { cfg.layers[i.dataset.layer] = i.checked; applyLayers(); }; });

  let regenTimer = 0;
  const liveRegen = () => { if (!loaded) return; clearTimeout(regenTimer); regenTimer = setTimeout(() => { rebuildFromLoaded(); }, 60); };
  const range = (id, fn) => { $(id).oninput = (e) => { fn(+e.target.value); cfg = normalizeGeoConfig(cfg); syncUI(); liveRegen(); }; };
  range('gSpans', (v) => { cfg.bridge.archSpans = v; });
  range('gClear', (v) => { cfg.bridge.clearanceM = v; });
  range('gRise', (v) => { cfg.bridge.archRiseM = v; });
  range('gDeckW', (v) => { cfg.bridge.deckWidthM = v; });
  range('gDepth', (v) => { cfg.tunnel.depthM = v; });
  range('gDiam', (v) => { cfg.tunnel.diameterM = v; });
  $('gShafts').onchange = (e) => { cfg.tunnel.stationShafts = e.target.checked; liveRegen(); };
  $('gCut').onchange = (e) => { cfg.cutaway = e.target.checked; applyCutaway(); };

  // key handling: localStorage only
  $('gKey').value = readKey() ? '••••••••' : '';
  let keyDirty = false;
  $('gKey').oninput = () => { keyDirty = true; };
  function commitKey() {
    if (!keyDirty) return readKey();
    const v = $('gKey').value.trim();
    try { if (v) localStorage.setItem(GEO_KEY_STORAGE, v); } catch { /* storage unavailable */ }
    keyDirty = false;
    const k = readKey();
    $('gKey').value = k ? '••••••••' : '';
    return k;
  }
  $('gKey').onchange = () => { commitKey(); $('gKeyStatus').textContent = readKey() ? 'Google key saved in this browser only (never in project files).' : 'No Google key saved.'; };
  $('gKeyClear').onclick = () => { try { localStorage.removeItem(GEO_KEY_STORAGE); } catch { /* ignore */ } keyDirty = false; $('gKey').value = ''; $('gKeyStatus').textContent = 'Google key removed from this browser.'; };
  $('gKeyCheck').onclick = async () => {
    const k = commitKey();
    if (!k) { $('gKeyStatus').textContent = 'No Google key: free OpenStreetMap + offline London still work.'; return { ok: false, status: 'empty' }; }
    $('gKeyStatus').textContent = 'Checking Google key…';
    try {
      const r = await postJSON('/api/geo/google-check', { key: k }, 30000);
      $('gKeyStatus').textContent = r.ok ? `Google key OK (elevation: ${r.elevation}, map tiles: ${r.tiles}).` : `Google key not accepted (elevation: ${r.elevation}, map tiles: ${r.tiles}). Falling back to free data.`;
      return r;
    } catch (err) { $('gKeyStatus').textContent = 'Could not check the key: ' + err.message; return { ok: false, error: err.message }; }
  };

  // ---------- landscape integration ----------
  function snapshotLandscape() {
    if (savedLandscape) return;
    savedLandscape = { params: JSON.parse(JSON.stringify(state.params)), paint: state.paint.slice(), hmap: state.hmap ? state.hmap.slice() : null, regions: state.regions.slice() };
  }
  function applyToLandscape(b) {
    snapshotLandscape();
    const P = state.params;
    P.size = b.sizeM;
    P.res = Math.max(P.res, 256);   // finer grid so carved banks follow the vector shoreline closely
    state.hmap = b.heights.slice();
    P.hmapMin = b.hLo; P.hmapMax = b.hLo + b.span;
    state.paint = b.classes.slice();
    state.regions = [];
    P.noiseAmp = 0; P.blend = 0;
    P.scatter.on = false; if (P.trees) P.trees.on = false;
    if (P.topo) P.topo.enabled = false;
    P.showWater = false;
    // Semantic classes stay in the paint map, but water and road classes are tinted like the urban ground:
    // the visible river and streets are the crisp vector meshes, not coarse painted pixels.
    P.palette = { sand: '#8f8a80', grass: '#6aa84f', water: '#87827a', mountain: '#8b867c', cliff: '#6d6258', tint: 0.08 };
    host.syncAll(); host.rebuild();
  }

  function removeGroup() {
    const old = builder.group.getObjectByName('Geo Blockout');
    if (old) { builder.group.remove(old); old.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); } }); }
  }

  function applyLayers() {
    if (!built) return;
    const L = cfg.layers;
    for (const [k, g] of Object.entries(built.layerGroups)) g.visible = L[k] !== false;
    if (built.layerGroups.tunnels) built.layerGroups.tunnels.visible = L.tunnels !== false && !!cfg.cutaway;
    if (builder.terrain) builder.terrain.visible = L.terrain !== false;
    applyCutaway();
  }

  let terrainOrig = null;
  const terrainMeshes = () => { const out = []; builder.terrain?.traverse((o) => { if (o.isMesh) out.push(o); }); return out; };
  const terrainMat = () => terrainMeshes()[0]?.material || null;
  function applyCutaway() {
    const t = builder.terrain; if (!t) return;
    const meshes = terrainMeshes();
    const on = !!cfg.cutaway && !!built;
    if (on) {
      if (!terrainOrig || terrainOrig.mesh !== t) terrainOrig = { mesh: t, mats: new Map(meshes.map((m) => [m, m.material])) };
      for (const m of meshes) {
        if (!m.material.userData.geoCutaway) {
          if (!terrainOrig.mats.has(m)) terrainOrig.mats.set(m, m.material);
          const c = m.material.clone(); c.transparent = true; c.opacity = 0.28; c.depthWrite = false; c.userData.geoCutaway = true; c.side = THREE.DoubleSide;
          m.material = c;
        }
        m.renderOrder = 3;
      }
    } else if (terrainOrig && terrainOrig.mesh === t) {
      for (const m of meshes) if (m.material.userData.geoCutaway && terrainOrig.mats.has(m)) { m.material = terrainOrig.mats.get(m); m.renderOrder = 0; }
    }
    if (built) {
      const tg = built.layerGroups.tunnels;
      tg.visible = on && cfg.layers.tunnels !== false;
      const w = built.layerGroups.water;
      // Cutaway OFF: water is opaque and writes depth, so underground Tube tunnels can never bleed through the river.
      w.traverse((o) => { if (o.isMesh) { o.material.transparent = on; o.material.opacity = on ? 0.45 : 1; o.material.depthWrite = true; o.material.needsUpdate = true; } });
    }
  }

  function rebuildFromLoaded() {
    if (!loaded) return null;
    removeGroup();
    built = buildGeoBlockout(loaded, cfg, MAP);
    built.centre = loaded.offlineLondon ? { lat: 51.5033, lon: -0.1195 } : { lat: cfg.lat, lon: cfg.lon };
    builder.group.add(built.group);
    previewData = built.preview;
    applyToLandscape(built);
    applyLayers();
    view = { lat: built.centre.lat, lon: built.centre.lon };
    drawMap();
    showCounts();
    return built;
  }

  function showCounts() {
    if (!built) { $('gCounts').textContent = ''; return; }
    const c = built.counts;
    $('gCounts').textContent = `${loaded.source} · ${c.buildings} buildings · ${c.roads} roads · ${c.water} water · ${c.parks} parks · ${c.bridges} arch bridges (${c.bridgeSpans} spans) · ${c.tunnels} tube lines, ${c.stationShafts} shafts · tunnels ${c.tunnelDepthM} m below ground`;
  }

  function summary(extra = {}) {
    if (!built) return { ok: false, error: 'No geo blockout generated', ...extra };
    const c = built.counts;
    return {
      ok: true, source: loaded.source, notes: loaded.notes || [], sizeM: built.sizeM,
      buildings: c.buildings, bridges: c.bridges, bridgeSpans: c.bridgeSpans, tunnels: c.tunnels, roads: c.roads, water: c.water, parks: c.parks,
      stationShafts: c.stationShafts, tunnelDepthM: c.tunnelDepthM,
      bridgeDetails: built.bridges, tunnelDetails: built.tunnels, cutaway: !!cfg.cutaway,
      ...extra,
    };
  }

  async function generate(opts = {}) {
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      if (!host.active()) host.enter();
      const patch = { ...(opts || {}) };
      if (patch.preset) {
        const p = GEO_PRESETS.find((q) => q.id === patch.preset);
        if (p) { cfg.preset = p.id; if (patch.lat == null) cfg.lat = p.lat; if (patch.lon == null) cfg.lon = p.lon; if (patch.sizeM == null) cfg.sizeM = p.size; }
      }
      cfg = normalizeGeoConfig(deepMerge(cfg, patch));
      const key = commitKey();
      const t0 = performance.now();
      setStatus('Loading geo data…');
      loaded = await loadGeoDataset(cfg, key, setStatus);
      if (loaded.offlineLondon) { cfg.lat = 51.5033; cfg.lon = -0.1195; }
      rebuildFromLoaded();
      syncUI();
      const ms = performance.now() - t0;
      setStatus(`Geo blockout ready in ${ms.toFixed(0)} ms.` + ((loaded.notes || []).length ? ' ' + loaded.notes.join(' ') : ''));
      host.status(`Geo Blockout · ${built.counts.buildings} buildings · ${built.counts.bridges} arch bridges · ${built.counts.tunnels} tube lines at ${built.counts.tunnelDepthM} m depth`);
      if (opts.frame !== false) frameGeo();
      return summary({ ms: +ms.toFixed(1), elevation: loaded.elevSource || (loaded.offlineLondon ? 'offline-london' : 'flat') });
    } catch (err) {
      console.error(err); setStatus('Geo blockout failed: ' + err.message);
      return { ok: false, error: err.message };
    } finally { busy = false; }
  }
  function deepMerge(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object') out[k] = { ...a[k], ...v };
      else if (v !== undefined) out[k] = v;
    }
    return out;
  }
  function frameGeo() {
    host.frame();
  }
  function clear() {
    removeGroup(); built = null; loaded = null; previewData = null;
    applyCutaway();
    if (savedLandscape) {
      state.params = savedLandscape.params; state.paint = savedLandscape.paint; state.hmap = savedLandscape.hmap; state.regions = savedLandscape.regions;
      savedLandscape = null; host.syncAll(); host.rebuild();
    }
    setStatus('Geo blockout cleared.'); showCounts(); drawMap();
    return { ok: true };
  }
  $('gGenerate').onclick = () => generate({ frame: true });
  $('gClearGeo').onclick = () => clear();
  $('gSend').onclick = () => host.sendToScene?.();

  // terrain rebuilds replace the terrain mesh material; keep cutaway in sync
  const api = {
    getConfig: () => JSON.parse(JSON.stringify(cfg)),
    setConfig(patch = {}) {
      if (patch.preset) { const p = GEO_PRESETS.find((q) => q.id === patch.preset); if (p) { cfg.preset = p.id; cfg.lat = p.lat; cfg.lon = p.lon; cfg.sizeM = p.size; view = { lat: p.lat, lon: p.lon }; } }
      cfg = normalizeGeoConfig(deepMerge(cfg, patch));
      syncUI(); applyLayers();
      if (loaded && (patch.bridge || patch.tunnel || patch.verticalScale != null)) rebuildFromLoaded();
      return api.getConfig();
    },
    generate,
    clear,
    summary: () => summary(),
    setCutaway(on = true) { cfg.cutaway = !!on; syncUI(); applyCutaway(); return { ok: true, cutaway: cfg.cutaway, terrainTransparent: !!terrainMat()?.transparent, terrainOpacity: terrainMat()?.opacity ?? 1 }; },
    setLayer(name, on) { if (name in cfg.layers) cfg.layers[name] = !!on; applyLayers(); return { ...cfg.layers }; },
    refreshCutaway: () => applyCutaway(),
    inspect() {
      if (!built) return { ok: false };
      const tunnels = [];
      built.layerGroups.tunnels.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry.computeBoundingBox();
        const bb = o.geometry.boundingBox;
        tunnels.push({ name: o.name, yMin: +bb.min.y.toFixed(3), yMax: +bb.max.y.toFixed(3), yMid: +((bb.min.y + bb.max.y) / 2).toFixed(3), visible: o.visible && built.layerGroups.tunnels.visible });
      });
      const bridges = [];
      for (const bg of built.layerGroups.bridges.children) {
        const info = bg.userData.bridge;
        const vault = bg.children.find((m) => m.name === 'Arch Vaults');
        const pier = bg.children.find((m) => m.name === 'Bridge Piers');
        bridges.push({ ...info, vaultTriangles: vault ? vault.geometry.attributes.position.count / 3 : 0, pierTriangles: pier ? pier.geometry.attributes.position.count / 3 : 0 });
      }
      const clsCount = [0, 0, 0, 0]; for (const v of state.paint) clsCount[v]++;
      return {
        ok: true, ...summary(), tunnels, bridges,
        landscape: { size: state.params.size, hasHeightmap: !!state.hmap, hmapMin: state.params.hmapMin, hmapMax: state.params.hmapMax, classCounts: { urban: clsCount[0], parks: clsCount[1], water: clsCount[2], roads: clsCount[3] }, scatter: state.params.scatter.on, showWater: state.params.showWater },
        terrain: { visible: builder.terrain?.visible, transparent: !!terrainMat()?.transparent, opacity: terrainMat()?.opacity ?? 1 },
        groupInLandscape: builder.group.getObjectByName('Geo Blockout') === built.group,
      };
    },
    get built() { return built; },
    get group() { return built?.group || null; },
  };
  syncUI();
  return api;
}
