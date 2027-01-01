import { pathToFileURL } from 'node:url';

// Farm arena: a low-poly stylised level built by an agent through window.MeshForge only.
// Landscape mode makes the ground (paint classes, raised regions, palette colours), then the object
// tools place fences, crop rows, crates, barrels, bushes and houses in a few batches, and the AI Agent
// Actor gets its default Grok companion body. Original MIT code.
//
// Headless, against a running MeshForge:
//   node scripts/build_farm_arena.mjs http://127.0.0.1:8000/?noautosave=1 farm-arena.mfproj
//
// The function is self-contained so it can be sent to the page with page.evaluate().
// opts.pace(ms) waits between steps (for a screen recording), opts.say(text) shows a caption.

export async function buildFarmArena(mf, opts = {}) {
  const api = mf || globalThis.MeshForge;
  const pace = typeof opts.pace === 'function' ? opts.pace : async () => {};
  const say = typeof opts.say === 'function' ? opts.say : () => {};
  const times = {};
  const clock = () => (globalThis.performance ? performance.now() : Date.now());
  const timed = async (name, fn) => { const t0 = clock(); const r = await fn(); times[name] = Math.round((clock() - t0) * 10) / 10; return r; };
  const S = 48; // metres, square map
  const U = (x) => x / S + 0.5;
  const rect = (x0, z0, x1, z1) => [[U(x0), U(z0)], [U(x1), U(z1)]];
  const poly = (pts) => pts.map(([x, z]) => [U(x), U(z)]);

  await api.newProject({ name: 'Farm arena' });
  api.setWorkspace?.('land');
  api.setCamera?.({ position: [0, 44, 40], target: [0, 0, 2], fov: 45 });
  say('Landscape mode: 48 m map, dirt fill');
  await timed('landscapeSize', () => api.setLandscapeSize({ width: S, height: 1 }));
  const plateaus = {
    nw: poly([[-24, -24], [-9, -24], [-12, -19], [-17, -17], [-24, -13]]),
    ne: poly([[7, -24], [24, -24], [24, -6], [19, -9], [15, -15]]),
    sw: poly([[-24, 11], [-18, 14], [-14, 19], [-11, 24], [-24, 24]]),
    se: poly([[24, 8], [24, 24], [9, 24], [13, 19], [18, 15]]),
  };
  const base = { fill: 'sand', params: {
    res: 96, seed: 7, blend: 0.1, noiseAmp: 0.03, noiseScale: 6, showWater: false, waterLevel: -2,
    base: { sand: 0, grass: 0, water: -1, mountain: 0 },
    scatter: { on: false }, trees: { on: false },
    palette: { sand: '#d48a50', grass: '#6db443', mountain: '#ecbd84', water: '#3a78d0', cliff: '#a8643a', tint: 0.08, flat: true },
  } };
  await timed('paintDirt', () => api.paintLandscape({ ...base, shapes: [] }));
  await pace(900);
  say('Landscape mode: dirt paths to the arena gates');
  const paths = [
    { cls: 'mountain', type: 'rect', pts: rect(-24, -1.4, -12.5, 1.4) },
    { cls: 'mountain', type: 'rect', pts: rect(12.5, -1.4, 24, 1.4) },
    { cls: 'mountain', type: 'rect', pts: rect(-1.6, -24, 1.6, -8.5) },
    { cls: 'mountain', type: 'rect', pts: rect(-1.6, 8.5, 1.6, 24) },
  ];
  await timed('paintPaths', () => api.paintLandscape({ shapes: paths }));
  await pace(900);
  say('Landscape mode: grass plateaus in the corners');
  const grass = Object.values(plateaus).map((pts) => ({ cls: 'grass', type: 'poly', pts }));
  await timed('paintGrass', () => api.paintLandscape({ shapes: grass }));
  await pace(900);
  say('Landscape mode: raise plateaus into cliffs, lift the arena');
  const regions = [
    ...Object.entries(plateaus).map(([k, pts]) => ({ name: 'Plateau ' + k, type: 'poly', pts, offset: 1.6, blend: 0.05, plateau: false })),
    { name: 'Arena', type: 'rect', pts: rect(-13, -9, 13, 9), offset: 0.18, blend: 0.05, plateau: false },
  ];
  await timed('regions', () => api.paintLandscape({ shapes: [], regions }));
  await pace(1400);
  say('Send the landscape to the level');
  const sent = await timed('sendLandscape', () => api.sendLandscapeToScene());
  api.setShading?.('color');
  api.setCamera?.({ position: [0, 30, 27], target: [0, 0, 1], fov: 45 });
  await pace(1000);

  const g = (x, z) => (api.getGroundHeight ? +api.getGroundHeight(x, z) || 0 : 0);
  const WOOD = '#8a5a34', CRATE = '#c98a4a', CROP = '#4fa83d', BARREL = '#9b6136', BUSH = '#5fae4a', WALL = '#f2dcb2', ROOF = '#d9573b';
  const box = (name, x, z, sx, sy, sz, color, extra = {}) => ({ kind: 'cube', name, position: [x, g(x, z), z], scale: [sx, sy, sz], color, ...extra });

  // Fence: posts every 2 m and two rails per side, gaps at the four gates.
  say('Object tools: fence around the arena (one batch)');
  const fence = [];
  const X = 12.6, Z = 8.6, gate = 1.6;
  for (let x = -X; x <= X + 0.01; x += 2.1) for (const z of [-Z, Z]) if (Math.abs(x) > gate) fence.push(box('Fence post', x, z, 0.22, 1.0, 0.22, WOOD));
  for (let z = -Z; z <= Z + 0.01; z += 2.15) for (const x of [-X, X]) if (Math.abs(z) > gate) fence.push(box('Fence post', x, z, 0.22, 1.0, 0.22, WOOD));
  const rail = (x0, z0, x1, z1) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, lx = Math.abs(x1 - x0) || 0.1, lz = Math.abs(z1 - z0) || 0.1, y = g(cx, cz);
    fence.push({ kind: 'cube', name: 'Fence rail', position: [cx, y + 0.35, cz], scale: [lx, 0.12, lz], color: WOOD });
    fence.push({ kind: 'cube', name: 'Fence rail', position: [cx, y + 0.7, cz], scale: [lx, 0.12, lz], color: WOOD });
  };
  for (const z of [-Z, Z]) { rail(-X, z, -gate, z); rail(gate, z, X, z); }
  for (const x of [-X, X]) { rail(x, -Z, x, -gate); rail(x, gate, x, Z); }
  const fenceR = await timed('fence', () => api.placePrimitives(fence, { label: 'Fence' }));
  await pace(900);

  // Crop rows with crate lines and barrels, lanes left open between rows.
  say('Object tools: crop rows, crates and barrels');
  const farm = [];
  const crop = (x0, x1, z) => farm.push(box('Crops', (x0 + x1) / 2, z, x1 - x0, 0.5, 1.1, CROP));
  const crates = (x0, n, z) => { for (let i = 0; i < n; i++) farm.push(box('Crate', x0 + i * 0.85, z, 0.8, 0.8, 0.8, CRATE)); };
  const barrel = (x, z) => farm.push({ kind: 'cylinder', name: 'Barrel', position: [x, g(x, z), z], scale: [0.62, 0.85, 0.62], color: BARREL, segments: 8 });
  // row 1
  crates(-10.2, 3, -6.6); crop(-7, -1, -6.6); barrel(-0.2, -6.6); crop(4, 9, -6.6); crates(2.2, 2, -6.6);
  // row 2
  crop(-11.5, -7.5, -3.1); crates(-7.1, 2, -3.1); crop(-2.5, 5.5, -3.1); barrel(6.3, -3.1); crates(7.3, 3, -3.1);
  // row 3
  crates(-9.2, 3, 0.4); crop(-6, 2.5, 0.4); barrel(3.3, 0.4); crop(6, 10.5, 0.4);
  // row 4
  crop(-11.8, -8, 3.9); crates(-7.6, 3, 3.9); barrel(-4.6, 3.9); crop(-1.5, 4.5, 3.9); crates(5, 3, 3.9);
  // row 5
  crop(-7, -2.5, 6.9); crates(0.2, 4, 6.9); crop(4, 8, 6.9); barrel(8.8, 6.9); barrel(-8, 6.9);
  const farmR = await timed('farm', () => api.placePrimitives(farm, { label: 'Crops, crates, barrels' }));
  await pace(900);

  // Houses on the plateaus, bushes and rocks outside the fence, a few stars.
  say('Object tools: houses, bushes, rocks');
  const village = [];
  const house = (x, z, s, rotY) => village.push({ kind: 'building', name: 'House', position: [x, g(x, z), z], rotation: [0, rotY, 0], scale: [s, s, s], color: WALL, roofColor: ROOF });
  house(-19.5, -20.5, 2.6, 20); house(-14, -21.5, 2.3, -10); house(19, -19, 2.6, -25); house(-19.5, 19.5, 2.6, 15); house(-14.5, 21.5, 2.2, 0); house(19, 19.5, 2.6, -20);
  const bush = (x, z, s) => {
    village.push(box('Bush', x, z, s, s * 0.8, s, BUSH));
    village.push(box('Bush', x + s * 0.55, z + s * 0.2, s * 0.7, s * 0.6, s * 0.7, BUSH));
  };
  [[-15.5, -6], [-16, 5], [15.5, -4], [16, 6.5], [-6, -11.5], [7, 11.5], [5.5, -12], [-7.5, 12], [-21, -2.5], [21, 3], [-10.5, -14], [11, 14.5]].forEach(([x, z], i) => bush(x, z, 1.1 + (i % 3) * 0.25));
  [[-17.5, -12.5], [17, -7.5], [-12.5, 17.5], [12.5, 18.5], [21.5, -11]].forEach(([x, z], i) => village.push(box('Rock', x, z, 0.9 + i * 0.1, 0.5, 0.7, '#b07a52')));
  [[-4, -10.5], [10, -10.8], [-14.5, 0.3], [3.2, 10.6]].forEach(([x, z]) => village.push({ kind: 'cone', name: 'Star', position: [x, g(x, z) + 0.02, z], scale: [0.35, 0.12, 0.35], color: '#ffd23f', segments: 5, collision: { preset: 'NoCollision', type: 'none', enabled: false } }));
  const villageR = await timed('village', () => api.placePrimitives(village, { label: 'Houses, bushes, rocks' }));
  await pace(900);

  // Player, companion (default Grok body), and a spawn point on the west lane.
  say('AI Agent Actor: companion with its default Grok body');
  const spawn = await api.addSpawn({ name: 'Start', position: [-10.8, g(-10.8, -5.4), -5.4] });
  const player = await api.placePrimitive({ kind: 'capsule', name: 'Player', actorType: 'character', position: [-10.8, g(-10.8, -5.4), -5.4], tags: ['player'], color: '#e9e4da' });
  api.addComponent(player.id, { type: 'movement' });
  // Face east along the lane (yaw 90 = +X), so the third-person camera looks down the farm.
  api.actions?.transform?.(spawn.id, { rotation: [0, 90, 0] });
  api.actions?.transform?.(player.id, { rotation: [0, 90, 0] });
  const comp = await api.placePrimitive({ kind: 'capsule', name: 'Grok Bot', actorType: 'ai_agent', position: [-9.4, g(-9.4, -4.3), -4.3] });
  api.addComponent(comp.id, { type: 'agent', agentLabel: 'Grok Bot', defaultDriver: 'reflex', followDistance: 2.5, catchUpDistance: 30, body: 'grok-companion' });
  api.addComponent(comp.id, { type: 'movement' });
  const body = await timed('companionBody', () => api.attachCompanionBody(comp.id));
  api.setPlayConfig({ version: 1, mode: 'explore', view: 'third', allowViewSwitch: true, characterId: player.id, companionId: comp.id, companionDriver: 'link', allowAgents: true, allowBuilderAgents: false, spawnId: spawn.id, spawn: { slot: 0, companionOffset: [1.4, 0, 1.1] } });
  const counts = { fence: fenceR?.count || 0, farm: farmR?.count || 0, village: villageR?.count || 0 };
  let saved = null;
  if (opts.path) saved = await api.saveProject(opts.path);
  return { ok: true, sent, counts, total: counts.fence + counts.farm + counts.village, times, body, ids: { spawn: spawn.id, player: player.id, companion: comp.id }, saved };
}

async function driveBrowser(url, savePath) {
  const { createRequire } = await import('node:module');
  let puppeteer;
  try { puppeteer = createRequire(process.env.PUPPETEER_FROM || '/tmp/mf-test/package.json')('puppeteer-core'); } catch { puppeteer = null; }
  if (!puppeteer) throw new Error('puppeteer-core is not installed. Set PUPPETEER_FROM to a package.json next to it.');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.MeshForge && window.MeshForge.placePrimitives && window.MeshForge.paintLandscape, { timeout: 30000 });
    const result = await page.evaluate(`(${buildFarmArena.toString()})(window.MeshForge, { path: ${JSON.stringify(savePath)} })`);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } finally { await browser.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  driveBrowser(process.argv[2] || 'http://127.0.0.1:8000/?noautosave=1', process.argv[3] || 'farm-arena.mfproj').catch((err) => { console.error(err.message); process.exit(1); });
}
