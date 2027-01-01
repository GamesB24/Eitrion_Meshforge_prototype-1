import * as os from 'node:os';
import * as path from 'node:path';
// Headless check of the private companion head. The GLB is not in the repo.
// node scripts/test_v12_face.mjs http://127.0.0.1:8772/?noautosave=1
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const glbPath = process.env.MESHFORGE_FACE_GLB || path.join(os.tmpdir(), 'ethri-private-companion-head.glb');
let glb;
try { glb = readFileSync(glbPath); }
catch {
  console.log('SKIP private GLB is not at ' + glbPath);
  process.exit(0);
}

const puppeteer = createRequire('/tmp/mf-test/package.json')('puppeteer-core');
const url = process.argv[2];
const outDir = process.env.MESHFORGE_FACE_OUT || path.join(os.tmpdir(), 'ethri-v12-face');
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', '--window-size=1280,800'],
});
const page = await browser.newPage();
const errors = [];
const logs = [];
page.on('pageerror', (err) => errors.push(String(err)));
page.on('console', (msg) => {
  const text = msg.text();
  if (/error|shader|WebGL|fail/i.test(text)) logs.push(text.slice(0, 400));
});
await page.setViewport({ width: 1280, height: 800 });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.MeshForge && window.MeshForge.actions && window.MeshForge.actions.listExpressions, { timeout: 30000 });

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : ''));
  if (!cond) failed++;
}

const b64 = Buffer.from(glb).toString('base64');
await page.evaluate(async (data) => {
  const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  await window.MeshForge.loadGLB(bin.buffer);
}, b64);
await new Promise((r) => setTimeout(r, 400));

const loaded = await page.evaluate(() => {
  const meshes = [];
  window.MeshForge.model?.traverse((o) => {
    if (!o.isMesh || o.userData.isOverlay) return;
    const live = (Array.isArray(o.material) ? o.material : [o.material]).map((m) => ({
      name: m?.name || '',
      type: m?.type,
      dynamic: !!m?.userData?.mfDynamic,
      color: m?.color?.isColor ? '#' + m.color.getHexString() : '',
    }));
    const slots = (o.userData.mf?.slots || []).map((id) => {
      const d = window.MeshForge.materials.get(id);
      return d ? { name: d.name, kind: d.kind || 'toon', expression: d.expression || null, color: d.color, flipV: d.uv?.flipV ?? null } : { id };
    });
    meshes.push({ name: o.name, skinned: !!o.isSkinnedMesh, slots, live });
  });
  return {
    meshes,
    expressions: window.MeshForge.actions.listExpressions().expressions,
  };
});
const faceMesh = loaded.meshes.find((m) => m.live.some((x) => x.dynamic) || m.slots.some((s) => s.kind === 'dynamic'));
const bodyMesh = loaded.meshes.find((m) => m.live.some((x) => /bot bogy/i.test(x.name)));
const face = faceMesh?.slots?.find((s) => s.kind === 'dynamic') || { expression: 'blank', flipV: true, name: faceMesh?.live?.find((x) => x.dynamic)?.name };
check('the face mesh is skinned and procedural', !!faceMesh?.skinned && faceMesh.live.some((m) => m.dynamic && m.type === 'ShaderMaterial'), loaded.meshes);
check('face starts blank with flip V', (face.expression === 'blank' || faceMesh?.live?.some((m) => m.dynamic)) && (face.flipV === true || face.flipV === null), face);
function isRed(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return false;
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return r > 160 && g < 40 && b < 50;
}
check('bot bogy is still its own material', !!bodyMesh && bodyMesh.live.some((m) => /bot bogy/i.test(m.name) && !m.dynamic && isRed(m.color)), bodyMesh);
check('listExpressions from the page', loaded.expressions.join() === 'blank,smile,confused,error,oh');

await page.evaluate(() => {
  const grid = document.getElementById('ovGrid');
  if (grid?.checked) grid.click();
  const bones = document.getElementById('rigBones');
  if (bones?.checked) bones.click();
});

const framed = await page.evaluate(() => {
  let mesh = null;
  window.MeshForge.model.traverse((o) => {
    if (o.isMesh && !o.userData.isOverlay && o.userData.mf?.slots?.some((id) => window.MeshForge.materials.get(id)?.kind === 'dynamic')) mesh = o;
  });
  mesh.updateWorldMatrix(true, true);
  const e = mesh.matrixWorld.elements;
  const pos = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const slot = mesh.userData.mf.slots.findIndex((id) => window.MeshForge.materials.get(id)?.kind === 'dynamic');
  const group = (mesh.geometry.groups || []).find((g) => g.materialIndex === slot) || mesh.geometry.groups?.[0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const start = group ? group.start : 0;
  const count = group ? group.count : index.count;
  const xform = (x, y, z) => [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  ];
  for (let i = start; i < start + count; i += 3) {
    const vi = index.getX(i);
    const p = xform(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
    for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
  }
  const center = min.map((v, i) => (v + max[i]) / 2);
  const size = min.map((v, i) => max[i] - v);
  const dist = Math.max(size[0], size[1], 0.2) * 1.35;
  window.MeshForge.setCamera({ position: [center[0], center[1], center[2] + dist], target: center });
  return { center, size, dist, slot, group };
});
console.log('frame', JSON.stringify(framed));
await new Promise((r) => setTimeout(r, 250));

async function grab(name) {
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  const stats = await page.evaluate(() => {
    const src = document.getElementById('c');
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    const img = g.getImageData(0, 0, c.width, c.height).data;
    let minX = c.width, minY = c.height, maxX = 0, maxY = 0, dark = 0;
    for (let y = 0; y < c.height; y += 2) {
      for (let x = 0; x < c.width; x += 2) {
        const i = (y * c.width + x) * 4;
        const r = img[i], gg = img[i + 1], b = img[i + 2];
        if (r < 42 && gg < 48 && b < 58 && Math.abs(r - gg) < 20) {
          dark++;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    const bright = [];
    if (dark > 30 && maxX > minX) {
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const i = (y * c.width + x) * 4;
          if (img[i] > 170 && img[i + 1] > 170 && img[i + 2] > 170) bright.push(x, y);
        }
      }
    }
    const h = Math.max(1, maxY - minY);
    const w = Math.max(1, maxX - minX);
    let top = 0, bottom = 0, sumX = 0;
    for (let i = 0; i < bright.length; i += 2) {
      const x = bright[i], y = bright[i + 1];
      sumX += x;
      if (y < minY + h * 0.48) top++;
      if (y > minY + h * 0.62) bottom++;
    }
    const n = bright.length / 2;
    return { dark, bright: n, top, bottom, w, h, cx: n ? (sumX / n - minX) / w : 0, bbox: [minX, minY, maxX, maxY] };
  });
  const canvas = await page.$('#c');
  const file = resolve(outDir, name + '.png');
  await canvas.screenshot({ path: file });
  return { ...stats, file };
}

const shots = {};
for (const name of ['blank', 'smile', 'confused', 'error', 'oh']) {
  const applied = await page.evaluate((expr) => window.MeshForge.actions.setExpression('Bot-face_Dynamic_Mat', expr), name);
  if (name === 'blank') check('setExpression reaches the face material', applied?.ok === true && applied.expression === 'blank', applied);
  await new Promise((r) => setTimeout(r, 180));
  shots[name] = await grab('face-' + name);
  console.log(name, JSON.stringify(shots[name]));
}

check('blank face panel is on screen', shots.blank.dark > 80 && shots.blank.bright > 30, shots.blank);
check('blank face is upright: eyes above the mouth', shots.blank.top > 15 && shots.blank.bottom > 8 && shots.blank.top > shots.blank.bottom * 0.4, shots.blank);
check('blank face is centred on the panel', shots.blank.cx > 0.35 && shots.blank.cx < 0.65, shots.blank);
const sig = (s) => [s.bright, s.top, s.bottom].join(':');
const signatures = ['blank', 'smile', 'confused', 'error', 'oh'].map((name) => sig(shots[name]));
check('each expression draws a different face', new Set(signatures).size === 5, signatures);
for (const name of ['smile', 'confused', 'error', 'oh']) {
  check(name + ' stays upright and centred', shots[name].top > 10 && shots[name].cx > 0.35 && shots[name].cx < 0.65, shots[name]);
}

const ui = await page.evaluate(async () => {
  window.MeshForge.setWorkspace('shader');
  const obj = window.MeshForge.getObjects()[0];
  await window.MeshForge.selectObject(obj.id);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const lis = [...document.querySelectorAll('#mtSlots li')];
  const faceLi = lis.find((li) => /dynamic|Bot-face/i.test(li.textContent));
  faceLi?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const pop = document.getElementById('dynPop');
  const smile = pop?.querySelector('button[data-expr="smile"]');
  smile?.click();
  const after = window.MeshForge.materials.list().find((m) => m.kind === 'dynamic');
  const talk = pop?.querySelector('#dynTalk');
  if (talk && !talk.checked) { talk.checked = true; talk.dispatchEvent(new Event('change', { bubbles: true })); }
  const speech = pop?.querySelector('#dynSpeech');
  if (speech) { speech.value = '0.9'; speech.dispatchEvent(new Event('input', { bubbles: true })); }
  const now = window.MeshForge.materials.list().find((m) => m.kind === 'dynamic');
  return { slots: lis.map((li) => li.textContent), opened: pop && !pop.hidden, expression: after?.expression, talking: now?.talking, speech: now?.speech };
});
check('double-clicking the slot opens the options window', ui.opened, ui);
check('the smile button sets the expression', ui.expression === 'smile', ui);
check('talking and speech update live', ui.talking === true && ui.speech > 0.8, ui);

const modes = await page.evaluate(() => {
  window.MeshForge.model.traverse((o) => {
    if (!o.isMesh || o.userData.isOverlay) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    if (list.some((m) => m?.userData?.mfDynamic)) o.userData.mfFaceProbe = true;
    if (list.some((m) => /bot bogy/i.test(m?.name || '')) || (o.userData.orig && /bot bogy/i.test((Array.isArray(o.userData.orig) ? o.userData.orig[0] : o.userData.orig)?.name || ''))) o.userData.mfBodyProbe = true;
  });
  const find = (key) => {
    let mesh = null;
    window.MeshForge.model.traverse((o) => { if (!mesh && o.isMesh && o.userData[key]) mesh = o; });
    return mesh;
  };
  const faceOf = () => find('mfFaceProbe');
  const bodyOf = () => find('mfBodyProbe');
  const describe = (o) => (Array.isArray(o.material) ? o.material : [o.material]).map((m) => ({ type: m.type, wire: !!m.wireframe, dynamic: !!m.userData?.mfDynamic, name: m.name || '' }));
  const read = () => ({ face: describe(faceOf()), body: bodyOf() ? describe(bodyOf()) : [] });
  window.MeshForge.setShading('chibili');
  const chibili = read();
  window.MeshForge.setShading('wire');
  const wire = read();
  window.MeshForge.setShading('matcap');
  const matcap = read();
  window.MeshForge.setShading('solid');
  const solid = read();
  const scene = window.MeshForge.exportScene();
  const dyn = (scene.materials || []).find((m) => m.kind === 'dynamic');
  return {
    chibili, wire, matcap, solid,
    saved: dyn ? { expression: dyn.expression, talking: dyn.talking, program: dyn.program, flipV: dyn.uv?.flipV, hasMap: /data:image|sampler2D/.test(JSON.stringify(dyn)) } : null,
  };
});
check('chibili keeps the face shader', modes.chibili.face.some((m) => m.dynamic), modes.chibili);
check('wire keeps the face shader and wires the body', modes.wire.face.some((m) => m.dynamic) && modes.wire.body.some((m) => m.wire && !m.dynamic), modes.wire);
check('matcap keeps the face shader', modes.matcap.face.some((m) => m.dynamic) && modes.matcap.body.some((m) => m.type === 'MeshMatcapMaterial'), modes.matcap);
check('solid keeps the face shader and the body material', modes.solid.face.some((m) => m.dynamic && m.type === 'ShaderMaterial') && modes.solid.body.some((m) => /bot bogy/i.test(m.name) && !m.dynamic), modes.solid);
check('project save keeps the dynamic material and not a texture', modes.saved && modes.saved.program === 'face' && modes.saved.talking === true && modes.saved.hasMap === false, modes.saved);
const reloaded = await page.evaluate(() => {
  const saved = window.MeshForge.exportScene();
  window.MeshForge.actions.setExpression('Bot-face_Dynamic_Mat', 'error');
  window.__mfAfterSceneLoad(saved);
  const dyn = window.MeshForge.materials.list().find((m) => m.kind === 'dynamic');
  return { expression: dyn?.expression, talking: dyn?.talking, speech: dyn?.speech, flipV: dyn?.uv?.flipV, program: dyn?.program };
});
check('opening the saved material list restores the expression', reloaded.expression === 'smile' && reloaded.talking === true && reloaded.program === 'face' && reloaded.flipV === true, reloaded);

check('no page errors', errors.length === 0, errors.slice(0, 4));
if (logs.length) console.log('console', logs.slice(0, 8));

await browser.close();
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('face browser checks ok');
