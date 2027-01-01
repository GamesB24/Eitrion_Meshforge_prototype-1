// Ethri Standalone Three.js Web Game Runtime (MIT License — Original Code)
// Self-contained static Play Mode player. No editor UI, no Agent Hub.
import * as THREE from './three.module.js';
import { GLTFLoader } from './GLTFLoader.js';

const $ = (id) => document.getElementById(id);
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function num(v, d = 0) { const n = +v; return Number.isFinite(n) ? n : d; }

async function fetchJson(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// ---------- Procedural Web Audio + Mixer ----------
function createGameAudio(audioCfg, contentAssets) {
  const cfg = audioCfg || {};
  const mixer = Object.assign(
    { master: { volume: 0.9, muted: false }, music: { volume: 0.65, muted: false }, sfx: { volume: 0.85, muted: false }, ambient: { volume: 0.55, muted: false }, voice: { volume: 0.9, muted: false } },
    cfg.mixer || {}
  );
  let ctx = null;
  const busGains = {};
  const decodedCache = new Map();
  const activeLoops = new Map();

  function ensureCtx() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const master = ctx.createGain();
    master.gain.value = mixer.master?.muted ? 0 : num(mixer.master?.volume, 0.9);
    master.connect(ctx.destination);
    busGains.master = master;
    for (const b of ['music', 'sfx', 'ambient', 'voice']) {
      const g = ctx.createGain();
      const m = mixer[b] || {};
      g.gain.value = m.muted ? 0 : num(m.volume, 0.8);
      g.connect(master);
      busGains[b] = g;
    }
    return ctx;
  }

  function playBuiltin(id, volume = 0.7) {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    if (id === 'builtin:footstep') {
      const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.07), ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (data.length * 0.25));
      const src = ac.createBufferSource();
      src.buffer = buf;
      const filt = ac.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.value = 340 + Math.random() * 140;
      const g = ac.createGain();
      g.gain.setValueAtTime(volume * 0.35, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      src.connect(filt); filt.connect(g); g.connect(busGains.sfx || busGains.master);
      src.start(now);
      return;
    }
    if (id === 'builtin:pickup' || id === 'builtin:ui_click') {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = id === 'builtin:pickup' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(id === 'builtin:pickup' ? 520 : 680, now);
      if (id === 'builtin:pickup') osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
      g.gain.setValueAtTime(volume * 0.25, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + (id === 'builtin:pickup' ? 0.18 : 0.06));
      osc.connect(g); g.connect(busGains.sfx || busGains.master);
      osc.start(now); osc.stop(now + 0.2);
      return;
    }
    if (id === 'builtin:ambient_wind' && !activeLoops.has(id)) {
      const len = ac.sampleRate * 2;
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { last = last * 0.98 + (Math.random() * 2 - 1) * 0.02; d[i] = last * 3.0; }
      const src = ac.createBufferSource();
      src.buffer = buf; src.loop = true;
      const g = ac.createGain();
      g.gain.value = volume * 0.22;
      src.connect(g); g.connect(busGains.ambient || busGains.master);
      src.start(now);
      activeLoops.set(id, { src, g });
    }
  }

  async function playSound(soundId, opts = {}) {
    if (!soundId) return;
    const vol = num(opts.volume, 0.75);
    if (String(soundId).startsWith('builtin:')) { playBuiltin(soundId, vol); return; }
    const url = contentAssets?.[soundId];
    if (!url) return;
    const ac = ensureCtx();
    if (!ac) return;
    try {
      let buf = decodedCache.get(url);
      if (!buf) {
        const res = await fetch(url);
        if (!res.ok) return;
        buf = await ac.decodeAudioData(await res.arrayBuffer());
        decodedCache.set(url, buf);
      }
      const src = ac.createBufferSource();
      src.buffer = buf; src.loop = !!opts.loop;
      const g = ac.createGain(); g.gain.value = vol;
      src.connect(g); g.connect(busGains[opts.bus || 'sfx'] || busGains.master);
      src.start();
    } catch { /* ignore decode errors */ }
  }

  function startLevelTracks() {
    ensureCtx();
    for (const tr of cfg.tracks || []) {
      if (tr && tr.sound && tr.autoplay !== false) {
        playSound(tr.sound, { volume: num(tr.volume, 0.5), loop: tr.loop !== false, bus: tr.bus || 'ambient' });
      }
    }
  }

  return { unlock: ensureCtx, playSound, startLevelTracks };
}

// ---------- Controls System (PC + Phone Touch + Gamepad) ----------
function createControls(controlsCfg, onActionEdge) {
  const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  let activeProfile = controlsCfg?.activeProfile || 'auto';
  const sensitivity = num(controlsCfg?.settings?.sensitivity, 1.0);
  const invertY = !!controlsCfg?.settings?.invertY;
  const keys = new Set();
  const virtualHeld = new Set();
  const virtualEdges = new Set();
  let lookDX = 0, lookDY = 0;
  let dragging = false, lastX = 0, lastY = 0;
  const touchStick = { x: 0, y: 0, active: false, id: null, ox: 0, oy: 0 };
  const touchLook = { active: false, id: null, lx: 0, ly: 0 };

  function effectiveProfile() {
    if (activeProfile && activeProfile !== 'auto') return activeProfile;
    const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
    if (pads.length) return 'gamepad';
    if (isTouchDevice) return 'phone';
    return 'pc';
  }

  function syncTouchOverlay() {
    const el = $('ethri-touch');
    if (!el) return;
    el.style.display = effectiveProfile() === 'phone' ? 'block' : 'none';
  }

  window.addEventListener('keydown', (e) => {
    const code = e.code;
    const key = (e.key || '').toLowerCase();
    if (!keys.has(code)) {
      if (code === 'Space') onActionEdge?.('jump');
      if (code === 'KeyE') onActionEdge?.('interact');
      if (code === 'KeyV') onActionEdge?.('toggle_view');
      if (code === 'Escape') onActionEdge?.('pause');
    }
    keys.add(code); keys.add(key);
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code); keys.delete((e.key || '').toLowerCase());
  });
  window.addEventListener('blur', () => { keys.clear(); virtualHeld.clear(); });

  const canvas = $('ethri-canvas');
  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 0 || e.button === 2) { dragging = true; lastX = e.clientX; lastY = e.clientY; }
  });
  window.addEventListener('mouseup', () => { dragging = false; });
  window.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas) {
      lookDX += e.movementX * 0.0024 * sensitivity;
      lookDY += e.movementY * 0.0020 * sensitivity * (invertY ? -1 : 1);
    } else if (dragging) {
      lookDX += (e.clientX - lastX) * 0.005 * sensitivity;
      lookDY += (e.clientY - lastY) * 0.004 * sensitivity * (invertY ? -1 : 1);
      lastX = e.clientX; lastY = e.clientY;
    }
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const padEl = $('touch-stick');
  const knobEl = $('touch-knob');
  if (padEl && knobEl) {
    padEl.addEventListener('pointerdown', (e) => {
      padEl.setPointerCapture(e.pointerId);
      const r = padEl.getBoundingClientRect();
      touchStick.active = true; touchStick.id = e.pointerId;
      touchStick.ox = r.left + r.width / 2; touchStick.oy = r.top + r.height / 2;
    });
    padEl.addEventListener('pointermove', (e) => {
      if (!touchStick.active || e.pointerId !== touchStick.id) return;
      const dx = e.clientX - touchStick.ox, dy = e.clientY - touchStick.oy;
      const maxR = 42, d = Math.hypot(dx, dy) || 1, c = Math.min(d, maxR);
      touchStick.x = (dx / d) * (c / maxR);
      touchStick.y = (dy / d) * (c / maxR);
      knobEl.style.transform = 'translate(' + ((dx / d) * c) + 'px, ' + ((dy / d) * c) + 'px)';
    });
    const endStick = (e) => {
      if (e.pointerId !== touchStick.id) return;
      touchStick.active = false; touchStick.x = 0; touchStick.y = 0;
      knobEl.style.transform = 'translate(0px, 0px)';
    };
    padEl.addEventListener('pointerup', endStick);
    padEl.addEventListener('pointercancel', endStick);
  }
  canvas.addEventListener('touchstart', (e) => {
    for (const t of e.changedTouches) {
      if (t.clientX > window.innerWidth * 0.4 && !touchLook.active) {
        touchLook.active = true; touchLook.id = t.identifier; touchLook.lx = t.clientX; touchLook.ly = t.clientY;
      }
    }
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    for (const t of e.changedTouches) {
      if (touchLook.active && t.identifier === touchLook.id) {
        lookDX += (t.clientX - touchLook.lx) * 0.006 * sensitivity;
        lookDY += (t.clientY - touchLook.ly) * 0.005 * sensitivity * (invertY ? -1 : 1);
        touchLook.lx = t.clientX; touchLook.ly = t.clientY;
      }
    }
  }, { passive: true });
  canvas.addEventListener('touchend', (e) => {
    for (const t of e.changedTouches) if (t.identifier === touchLook.id) touchLook.active = false;
  }, { passive: true });

  document.querySelectorAll('[data-touch-act]').forEach((btn) => {
    const act = btn.getAttribute('data-touch-act');
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); virtualHeld.add(act); virtualEdges.add(act); onActionEdge?.(act); });
    btn.addEventListener('pointerup', () => virtualHeld.delete(act));
    btn.addEventListener('pointercancel', () => virtualHeld.delete(act));
  });

  function readFrame() {
    let moveX = 0, moveZ = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp') || virtualHeld.has('move_forward')) moveZ -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown') || virtualHeld.has('move_back')) moveZ += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft') || virtualHeld.has('move_left')) moveX -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight') || virtualHeld.has('move_right')) moveX += 1;
    if (touchStick.active) { moveX += touchStick.x; moveZ += touchStick.y; }

    let sprint = keys.has('ShiftLeft') || keys.has('ShiftRight') || virtualHeld.has('sprint');
    let jump = keys.has('Space') || virtualEdges.has('jump');
    let interact = virtualEdges.has('interact');

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && [...pads].find(Boolean);
    if (gp) {
      const dead = 0.16;
      const ax0 = Math.abs(gp.axes[0] || 0) > dead ? gp.axes[0] : 0;
      const ax1 = Math.abs(gp.axes[1] || 0) > dead ? gp.axes[1] : 0;
      const rx = Math.abs(gp.axes[2] || 0) > dead ? gp.axes[2] : 0;
      const ry = Math.abs(gp.axes[3] || 0) > dead ? gp.axes[3] : 0;
      moveX += ax0; moveZ += ax1;
      lookDX += rx * 0.045 * sensitivity;
      lookDY += ry * 0.035 * sensitivity * (invertY ? -1 : 1);
      if (gp.buttons[0]?.pressed) jump = true;
      if (gp.buttons[1]?.pressed || gp.buttons[4]?.pressed) sprint = true;
      if (gp.buttons[2]?.pressed) interact = true;
    }

    const len = Math.hypot(moveX, moveZ);
    if (len > 1) { moveX /= len; moveZ /= len; }
    const dx = lookDX, dy = lookDY;
    lookDX = 0; lookDY = 0;
    virtualEdges.clear();
    return { moveX, moveZ, lookDX: dx, lookDY: dy, sprint, jump, interact };
  }

  function triggerAction(act) { virtualEdges.add(act); onActionEdge?.(act); }
  function setProfile(p) { activeProfile = p || 'auto'; syncTouchOverlay(); }

  syncTouchOverlay();
  return { readFrame, setProfile, effectiveProfile, triggerAction, keys };
}

// ---------- Baked PCG InstancedMesh Builder ----------
function makePcgGeo(assetId) {
  const id = String(assetId || 'tree').toLowerCase();
  if (id.includes('pine') || id.includes('conifer')) { const g = new THREE.ConeGeometry(0.95, 3.6, 7); g.translate(0, 1.8, 0); return g; }
  if (id.includes('rock') || id.includes('boulder')) { const g = new THREE.DodecahedronGeometry(0.85, 0); g.scale(1.1, 0.72, 1.0); g.translate(0, 0.45, 0); return g; }
  if (id.includes('bush') || id.includes('shrub')) { const g = new THREE.IcosahedronGeometry(0.65, 1); g.scale(1.2, 0.8, 1.2); g.translate(0, 0.42, 0); return g; }
  if (id.includes('building') || id.includes('tower') || id.includes('house')) { const g = new THREE.BoxGeometry(3.2, 6.0, 3.2); g.translate(0, 3.0, 0); return g; }
  if (id.includes('lamp') || id.includes('pole')) { const g = new THREE.CylinderGeometry(0.08, 0.12, 3.8, 6); g.translate(0, 1.9, 0); return g; }
  const g = new THREE.ConeGeometry(1.15, 3.2, 7); g.translate(0, 1.6, 0); return g;
}

function buildBakedPCG(scene, pcgData, getGroundY) {
  if (!pcgData || !Array.isArray(pcgData.layers)) return 0;
  let total = 0;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (const layer of pcgData.layers) {
    const pts = layer.points;
    if (!Array.isArray(pts) || pts.length < 7) continue;
    const assets = (layer.assets && layer.assets.length) ? layer.assets : [{ id: 'tree', color: '#3b7a3e' }];
    const count = Math.floor(pts.length / 7);
    const buckets = assets.map(() => []);
    for (let i = 0; i < count; i++) {
      const ai = clamp(Math.round(pts[i * 7 + 5] || 0), 0, assets.length - 1);
      buckets[ai].push(i);
    }
    for (let ai = 0; ai < assets.length; ai++) {
      const idxs = buckets[ai];
      if (!idxs.length) continue;
      const geo = makePcgGeo(assets[ai].id);
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.05 });
      const im = new THREE.InstancedMesh(geo, mat, idxs.length);
      im.castShadow = true; im.receiveShadow = true;
      const baseColor = assets[ai].color || '#4a7c45';
      for (let k = 0; k < idxs.length; k++) {
        const i = idxs[k];
        const x = pts[i * 7], yRaw = pts[i * 7 + 1], z = pts[i * 7 + 2];
        const yaw = pts[i * 7 + 3], sc = pts[i * 7 + 4] || 1;
        const y = Number.isFinite(yRaw) && yRaw !== 0 ? yRaw : getGroundY(x, z);
        dummy.position.set(x, y, z); dummy.rotation.set(0, yaw, 0); dummy.scale.setScalar(sc); dummy.updateMatrix();
        im.setMatrixAt(k, dummy.matrix);
        col.set(baseColor); col.multiplyScalar(0.88 + ((i * 37) % 24) / 100);
        im.setColorAt(k, col);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      scene.add(im);
      total += idxs.length;
    }
  }
  return total;
}

// ---------- Baked Crowds InstancedMesh + Lightweight Wander ----------
function buildBakedCrowds(scene, crowdData, getGroundY) {
  if (!crowdData || !Array.isArray(crowdData.crowds)) return { count: 0, tick() {} };
  const groups = [];
  let total = 0;
  const dummy = new THREE.Object3D();
  const palette = [0x4c8bf5, 0xe06c75, 0x98c379, 0xe5c07b, 0xc678dd, 0x56b6c2];
  for (const cr of crowdData.crowds) {
    const flat = cr.agents;
    if (!Array.isArray(flat) || flat.length < 7) continue;
    const n = Math.floor(flat.length / 7);
    const geo = new THREE.CapsuleGeometry(0.26, 1.05, 4, 8); geo.translate(0, 0.82, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.08 });
    const im = new THREE.InstancedMesh(geo, mat, n);
    im.castShadow = true; im.receiveShadow = true;
    const agents = [];
    const col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const x = flat[i * 7], y = flat[i * 7 + 1], z = flat[i * 7 + 2];
      const yaw = flat[i * 7 + 3], variant = Math.round(flat[i * 7 + 4] || 0);
      const speed = num(flat[i * 7 + 5], 1.1), phase = num(flat[i * 7 + 6], i * 0.7);
      agents.push({ x, y: y || getGroundY(x, z), z, yaw, speed, phase, ox: x, oz: z });
      col.setHex(palette[Math.abs(variant + i) % palette.length]);
      im.setColorAt(i, col);
    }
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    scene.add(im);
    groups.push({ im, agents, radius: num(cr.radius, 8) });
    total += n;
  }
  let t = 0;
  function tick(dt) {
    t += dt;
    for (const g of groups) {
      for (let i = 0; i < g.agents.length; i++) {
        const a = g.agents[i];
        a.yaw += Math.sin(t * 0.7 + a.phase) * 0.35 * dt;
        const nx = a.x + Math.sin(a.yaw) * a.speed * 0.45 * dt;
        const nz = a.z + Math.cos(a.yaw) * a.speed * 0.45 * dt;
        if (Math.hypot(nx - a.ox, nz - a.oz) < Math.max(3, g.radius * 0.6)) { a.x = nx; a.z = nz; } else { a.yaw += Math.PI * 0.7; }
        const bob = Math.abs(Math.sin(t * 5.2 + a.phase)) * 0.05;
        dummy.position.set(a.x, a.y + bob, a.z); dummy.rotation.set(0, a.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
        g.im.setMatrixAt(i, dummy.matrix);
      }
      g.im.instanceMatrix.needsUpdate = true;
    }
  }
  return { count: total, tick };
}

// ---------- Smart UI HUD Overlay ----------
function mountSmartUI(smartUiData, controls) {
  if (!smartUiData || !Array.isArray(smartUiData.uis) || !smartUiData.uis.length) return;
  const ui = smartUiData.uis.find((u) => u.id === smartUiData.activeId) || smartUiData.uis[0];
  if (!ui) return;
  const host = $('ethri-hud');
  if (!host) return;
  if (ui.css) { const st = document.createElement('style'); st.textContent = ui.css; document.head.appendChild(st); }
  if (ui.html) {
    host.innerHTML = ui.html;
    host.style.display = 'block';
    host.querySelectorAll('[data-ethri-action]').forEach((el) => {
      const act = el.getAttribute('data-ethri-action');
      el.addEventListener('click', () => controls.triggerAction(act));
    });
  }
}

// ---------- Lightweight Actor Script Runner ----------
function createScriptRunner(scriptsData, sceneJson, actorMap, audio) {
  const libById = new Map();
  for (const s of scriptsData?.scripts || []) if (s?.id && s.source) libById.set(s.id, s.source);
  const runners = [];
  for (const rec of sceneJson?.objects || []) {
    const src = rec.script || (rec.actor?.scriptId && libById.get(rec.actor.scriptId)) || '';
    if (!src.trim()) continue;
    const node = actorMap.get(rec.id);
    if (!node) continue;
    try {
      const fn = new Function('api', 'self', '"use strict";\n' + src + '\nreturn { onStart: typeof onStart==="function"?onStart:null, onTick: typeof onTick==="function"?onTick:null };');
      const api = {
        log: (...a) => console.log('[Script:' + (rec.label || rec.id) + ']', ...a),
        playSound: (id, opts) => audio.playSound(id, opts),
        setPosition: (p) => { if (Array.isArray(p)) node.position.set(num(p[0]), num(p[1]), num(p[2])); },
        setRotation: (r) => { if (Array.isArray(r)) node.rotation.set(num(r[0]), num(r[1]), num(r[2])); },
        setScale: (s) => { if (Array.isArray(s)) node.scale.set(num(s[0], 1), num(s[1], 1), num(s[2], 1)); },
      };
      const hooks = fn(api, { id: rec.id, name: rec.label || rec.id, position: node.position });
      runners.push({ hooks, api, node });
    } catch (err) { console.warn('Actor script skipped:', rec.id, err.message); }
  }
  return {
    start() { for (const r of runners) { try { r.hooks.onStart?.(r.api); } catch {} } },
    tick(dt) { for (const r of runners) { try { r.hooks.onTick?.(dt, r.api); } catch {} } },
  };
}

// ---------- Jolt Physics (baked into the export when the project has a Physics System) ----------
async function createExportPhysics(physicsData, sceneJson, scene, allNodes, actorMap) {
  if (!physicsData) return null;
  let mod;
  try {
    mod = await import('./physics.js');
  } catch (err) {
    console.warn('Jolt physics runtime unavailable in export:', err);
    return null;
  }
  const world = physicsData.world || {};
  const triggers = [];
  let phys;
  try {
    phys = await mod.initPhysics({
      gravity: world.gravity || [0, -9.81, 0],
      fixedTimestep: world.fixedTimestep || (1 / 60),
      substeps: world.substeps || 1,
      maxBodies: world.maxBodies || 2048,
      collisionMatrix: world.collisionMatrix,
      onTrigger: (ev) => { triggers.push(ev); if (triggers.length > 100) triggers.shift(); },
    });
  } catch (err) {
    console.warn('Jolt physics failed to start in export:', err);
    return null;
  }

  const records = new Map();
  for (const rec of sceneJson?.objects || []) if (rec && rec.id) records.set(rec.id, rec);
  const nodeFor = (body) => {
    if (actorMap.has(body.id)) return actorMap.get(body.id);
    const rec = records.get(body.id);
    const keys = [body.id, rec?.node, rec?.label, rec?.name, body.name].filter(Boolean);
    for (const k of keys) {
      const hit = allNodes.find((n) => n.name === k || n.userData?.sceneId === k);
      if (hit) return hit;
    }
    return null;
  };
  const proxyFor = (b) => {
    const size = b.size || [0.5, 0.5, 0.5];
    const shape = String(b.shape || 'box').toLowerCase();
    let geo;
    if (shape === 'sphere') geo = new THREE.SphereGeometry(Math.max(0.05, Math.abs(num(size[0], 0.5))), 20, 14);
    else if (shape === 'capsule') geo = new THREE.CapsuleGeometry(Math.max(0.05, Math.abs(num(size[0], 0.3))), Math.max(0.1, Math.abs(num(size[1], 0.5)) * 2), 6, 14);
    else if (shape === 'cylinder') geo = new THREE.CylinderGeometry(Math.abs(num(size[0], 0.5)), Math.abs(num(size[0], 0.5)), Math.abs(num(size[1], 0.5)) * 2, 20);
    else geo = new THREE.BoxGeometry(Math.abs(num(size[0], 0.5)) * 2, Math.abs(num(size[1], 0.5)) * 2, Math.abs(num(size[2], 0.5)) * 2);
    const dynamic = b.bodyType === 'dynamic';
    const mat = new THREE.MeshStandardMaterial({
      color: b.isSensor ? 0x22d3ee : (dynamic ? 0xd97706 : 0x6b7280),
      roughness: 0.6,
      transparent: !!b.isSensor,
      opacity: b.isSensor ? 0.35 : 1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = '__ethri_phys_' + b.id;
    mesh.castShadow = !b.isSensor;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };

  const links = [];
  let bodyCount = 0;
  for (const b of physicsData.bodies || []) {
    if (!b || b.enabled === false || !b.id) continue;
    let node = nodeFor(b);
    const rec = records.get(b.id);
    const pos = node ? [node.position.x, node.position.y, node.position.z] : (b.position || rec?.position || [0, 0, 0]);
    const rot = node ? [node.rotation.x, node.rotation.y, node.rotation.z] : (b.rotation || [0, 0, 0]);
    const off = b.offset || [0, 0, 0];
    const shape = String(b.shape || 'box').toLowerCase();
    let vertices, indices;
    if ((shape === 'trimesh' || shape === 'convex_hull') && node) {
      node.updateMatrixWorld(true);
      const vs = [], ix = [];
      node.traverse((m) => {
        if (!m.isMesh || !m.geometry?.attributes?.position) return;
        const p = m.geometry.attributes.position;
        const base = vs.length / 3;
        const v = new THREE.Vector3();
        for (let i = 0; i < p.count; i++) {
          v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
          vs.push(v.x, v.y, v.z);
        }
        const idx = m.geometry.index;
        if (idx) for (let i = 0; i < idx.count; i++) ix.push(base + idx.getX(i));
        else for (let i = 0; i < p.count; i++) ix.push(base + i);
      });
      vertices = vs; indices = ix;
    }
    const worldMesh = shape === 'trimesh' && vertices && vertices.length;
    const res = phys.addBody({
      ...b,
      position: worldMesh ? [0, 0, 0] : [num(pos[0]) + num(off[0]), num(pos[1]) + num(off[1]), num(pos[2]) + num(off[2])],
      rotation: rot,
      vertices,
      indices,
    });
    if (res === null) continue;
    bodyCount++;
    if (!node && shape !== 'trimesh' && shape !== 'heightfield') node = proxyFor(b);
    if (node) {
      if (!node.parent || node.parent === scene) {
        node.position.set(num(pos[0]), num(pos[1]), num(pos[2]));
      }
      links.push({ id: b.id, node, dynamic: b.bodyType === 'dynamic' });
    }
  }
  for (const c of physicsData.constraints || []) {
    if (!c || c.enabled === false) continue;
    try { phys.addConstraint(c); } catch (err) { console.warn('Constraint skipped:', c.id, err); }
  }

  const sync = () => {
    for (const l of links) {
      if (!l.dynamic) continue;
      const tr = phys.bodyTransform(l.id);
      if (!tr) continue;
      const parent = l.node.parent;
      if (parent && parent !== scene) {
        const wp = new THREE.Vector3(tr.position[0], tr.position[1], tr.position[2]);
        parent.worldToLocal(wp);
        l.node.position.copy(wp);
      } else {
        l.node.position.set(tr.position[0], tr.position[1], tr.position[2]);
      }
      l.node.quaternion.set(tr.quaternion[0], tr.quaternion[1], tr.quaternion[2], tr.quaternion[3]);
    }
  };
  return {
    bodyCount,
    dynamicCount: links.filter((l) => l.dynamic).length,
    triggers,
    step(dt) { phys.step(dt, world.substeps || 1); sync(); },
    positionOf(id) { const tr = phys.bodyTransform(id); return tr ? tr.position : null; },
  };
}

// ---------- Particle Systems (Emitter + Hair), baked at export time ----------
function hairColor(c) {
  const col = Array.isArray(c) && c.length >= 3 ? c.map((v) => num(v)) : [0.36, 0.23, 0.13];
  // Very dark hair colours disappear as 1px lines; lift them toward a readable brown.
  const lum = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2];
  return lum < 0.12 ? col.map((v) => Math.min(1, v + 0.22)) : col;
}

async function loadExportParticles(scene) {
  const meta = await fetchJson('./game/particles.json');
  if (!meta || !Array.isArray(meta.systems)) return null;
  let bin = null;
  if (meta.binary) {
    try {
      const res = await fetch('./game/particles.bin');
      if (res.ok) bin = await res.arrayBuffer();
    } catch { bin = null; }
  }
  const root = new THREE.Group();
  root.name = '__ethri_export_particles';
  scene.add(root);
  const players = [];

  const spriteTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();

  for (const sys of meta.systems) {
    if (sys.type === 'hair') {
      if (!bin) continue;
      const geo = new THREE.BufferGeometry();
      const mat = new THREE.LineBasicMaterial({ color: new THREE.Color(...hairColor(sys.color)), transparent: true, opacity: 0.95 });
      const lines = new THREE.LineSegments(geo, mat);
      lines.frustumCulled = false;
      root.add(lines);
      const q = sys.quant || { min: [0, 0, 0], span: [1, 1, 1] };
      const decode = (fb) => {
        const u16 = new Uint16Array(bin, fb.points_offset, fb.point_count * 3);
        const offs = new Uint32Array(bin, fb.offsets_offset, fb.offsets_count);
        const pts = new Float32Array(fb.point_count * 3);
        for (let i = 0; i < fb.point_count; i++) {
          for (let k = 0; k < 3; k++) pts[i * 3 + k] = q.min[k] + (u16[i * 3 + k] / 65535) * q.span[k];
        }
        const segs = [];
        for (let s = 0; s + 1 < offs.length; s++) {
          for (let j = offs[s]; j + 1 < offs[s + 1]; j++) {
            segs.push(pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2], pts[(j + 1) * 3], pts[(j + 1) * 3 + 1], pts[(j + 1) * 3 + 2]);
          }
        }
        return new Float32Array(segs);
      };
      const frames = (sys.frames_bin || []).map(decode);
      players.push({
        name: sys.name, type: 'hair', frames: sys.frames || [],
        show(i) {
          const arr = frames[Math.min(i, frames.length - 1)];
          if (!arr) return;
          geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
          geo.attributes.position.needsUpdate = true;
        },
        count: () => sys.frames_bin?.[0]?.point_count || 0,
      });
    } else {
      const geo = new THREE.BufferGeometry();
      const soft = sys.data?.[0]?.render_mode === 'sprites';
      const mat = new THREE.PointsMaterial({
        size: 0.12, vertexColors: true, transparent: true, opacity: 0.95,
        depthWrite: false, sizeAttenuation: true, blending: soft ? THREE.AdditiveBlending : THREE.NormalBlending,
        map: soft ? spriteTex : null,
      });
      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      root.add(points);
      let lastCount = 0;
      players.push({
        name: sys.name, type: 'emitter', frames: sys.frames || [],
        show(i) {
          const fr = sys.data?.[Math.min(i, (sys.data || []).length - 1)];
          if (!fr) return;
          const n = fr.count || 0;
          lastCount = n;
          geo.setAttribute('position', new THREE.Float32BufferAttribute(fr.positions || [], 3));
          const cols = fr.colors || [];
          if (cols.length >= n * 3) geo.setAttribute('color', new THREE.Float32BufferAttribute(cols.slice(0, n * 3), 3));
          const avg = n && fr.sizes?.length ? fr.sizes.reduce((a, b) => a + b, 0) / n : 0.1;
          mat.size = Math.max(0.02, avg * (soft ? 2.2 : 1.4));
          geo.setDrawRange(0, n);
        },
        count: () => lastCount,
      });
    }
  }
  const fps = Math.max(1, meta.fps || 24);
  let elapsed = 0;
  const apply = () => {
    for (const p of players) {
      const ids = p.frames;
      if (!ids.length) continue;
      const first = ids[0];
      const last = ids[ids.length - 1];
      const span = Math.max(1, last - first + (ids.length > 1 ? ids[1] - ids[0] : 1));
      const f = first + ((elapsed * fps) % span);
      let idx = 0;
      for (let i = 0; i < ids.length; i++) { if (ids[i] <= f) idx = i; else break; }
      p.show(idx);
    }
  };
  apply();
  return {
    systemCount: players.length,
    names: players.map((p) => p.name),
    tick(dt) { elapsed += dt; apply(); },
    counts() { return players.map((p) => ({ name: p.name, type: p.type, count: p.count() })); },
  };
}

// ---------- Main Boot ----------
async function boot() {
  const statusEl = $('load-status');
  const barEl = $('load-bar');
  const setProg = (pct, msg) => {
    if (barEl) barEl.style.width = pct + '%';
    if (statusEl) statusEl.textContent = msg;
  };

  setProg(10, 'Loading game manifest…');
  const manifest = await fetchJson('./game/manifest.json');
  const mf = manifest?.files || {};
  const [sceneJson, scriptsJson, audioJson, controlsJson, crowdJson, pcgJson, smartUiJson, physicsJson] = await Promise.all([
    mf.scene !== false ? fetchJson('./game/scene.json') : null,
    mf.scripts ? fetchJson('./game/scripts.json') : null,
    mf.audio ? fetchJson('./game/audio.json') : null,
    mf.controls ? fetchJson('./game/controls.json') : null,
    mf.crowd ? fetchJson('./game/crowd.json') : null,
    mf.pcg ? fetchJson('./game/pcg.json') : null,
    mf.smartUi ? fetchJson('./game/smart_ui.json') : null,
    mf.physics ? fetchJson('./game/physics.json') : null,
  ]);

  const gameName = manifest?.name || sceneJson?.level?.name || 'Ethri Game';
  document.title = gameName;
  document.querySelectorAll('.game-title').forEach((el) => { el.textContent = gameName; });
  if (manifest?.logo) document.querySelectorAll('.game-logo').forEach((img) => { img.src = manifest.logo; });

  const canvas = $('ethri-canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x88b4dc);
  scene.fog = new THREE.FogExp2(0x9ec0de, 0.0045);

  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 600);
  scene.add(new THREE.HemisphereLight(0xdff0ff, 0x4b5b3c, 0.85));
  const sun = new THREE.DirectionalLight(0xfff5e4, 1.35);
  sun.position.set(24, 38, 18);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 140;
  const d = 40;
  sun.shadow.camera.left = -d; sun.shadow.camera.right = d; sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
  scene.add(sun);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  setProg(35, 'Loading 3D world…');
  const loader = new GLTFLoader();
  const worldRoot = new THREE.Group();
  scene.add(worldRoot);
  const actorMap = new Map();
  const groundMeshes = [];
  const blockers = [];

  try {
    if (mf.sceneGlb === false) throw new Error('no scene.glb in this project');
    const gltf = await loader.loadAsync('./game/scene.glb');
    worldRoot.add(gltf.scene);
    gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  } catch (err) {
    if (mf.sceneGlb !== false) console.warn('Could not load scene.glb, creating fallback floor:', err);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0x567d46, roughness: 0.9 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    worldRoot.add(floor); groundMeshes.push(floor);
  }

  const allNodes = [];
  worldRoot.traverse((o) => allNodes.push(o));
  function findNode(rec) {
    const keys = [rec.id, rec.node, rec.label, rec.name].filter(Boolean);
    for (const k of keys) {
      const exact = allNodes.find((n) => n.name === k || n.userData?.sceneId === k);
      if (exact) return exact;
    }
    return null;
  }

  const playCfg = manifest?.playConfig || sceneJson?.game?.playConfig || {};
  let playerRec = null, companionRec = null, spawnRec = null;

  for (const rec of sceneJson?.objects || []) {
    const node = findNode(rec);
    if (node) {
      actorMap.set(rec.id, node);
      const isGround = String(rec.id || '').toLowerCase().includes('landscape') || String(rec.label || '').toLowerCase().includes('landscape') || String(rec.label || '').toLowerCase().includes('ground') || String(rec.label || '').toLowerCase().includes('terrain');
      if (isGround) node.traverse((m) => { if (m.isMesh) groundMeshes.push(m); });
    }
    const atype = rec.actor?.type || rec.type;
    if (rec.id === playCfg.characterId || (!playerRec && atype === 'character')) playerRec = rec;
    if (rec.id === playCfg.companionId || (!companionRec && (atype === 'ai_agent' || atype === 'companion'))) companionRec = rec;
    if (rec.id === playCfg.spawnId || (!spawnRec && (rec.actor?.spawn || atype === 'spawn' || String(rec.id || '').toLowerCase().includes('spawn')))) spawnRec = rec;

    if (rec.collision?.enabled !== false && rec.collision?.preset === 'BlockAll' && rec.id !== playCfg.characterId && rec.id !== playCfg.companionId && !String(rec.id || '').toLowerCase().includes('landscape')) {
      const p = rec.position || [0, 0, 0];
      const s = rec.collision?.size || [0.5, 0.5, 0.5];
      blockers.push({ x: num(p[0]), z: num(p[2]), hx: Math.abs(num(s[0], 0.5)), hz: Math.abs(num(s[2], 0.5)) });
    }
  }
  if (!groundMeshes.length) worldRoot.traverse((m) => { if (m.isMesh) groundMeshes.push(m); });

  let joltPhysics = null;
  if (physicsJson) {
    setProg(55, 'Starting Jolt Physics…');
    joltPhysics = await createExportPhysics(physicsJson, sceneJson, scene, allNodes, actorMap);
  }
  let particlePlayback = null;
  if (mf.particles) {
    try { particlePlayback = await loadExportParticles(scene); } catch (err) { console.warn('Particles unavailable in export:', err); }
  }

  const raycaster = new THREE.Raycaster();
  const downVec = new THREE.Vector3(0, -1, 0);
  const rayOrig = new THREE.Vector3();
  function getGroundY(x, z, fallback = 0) {
    if (!groundMeshes.length) return fallback;
    rayOrig.set(x, 120, z); raycaster.set(rayOrig, downVec);
    const hits = raycaster.intersectObjects(groundMeshes, false);
    return hits.length ? hits[0].point.y : fallback;
  }

  setProg(60, 'Preparing character & animations…');
  const spawnPos = (spawnRec?.position || playerRec?.position || [0, 0, 0]).slice();
  const spawnY = getGroundY(num(spawnPos[0]), num(spawnPos[2]), num(spawnPos[1]));
  const playerRoot = new THREE.Group();
  playerRoot.position.set(num(spawnPos[0]), spawnY, num(spawnPos[2]));
  scene.add(playerRoot);

  if (playerRec && actorMap.has(playerRec.id)) actorMap.get(playerRec.id).visible = false;
  if (companionRec && actorMap.has(companionRec.id)) actorMap.get(companionRec.id).visible = false;
  if (spawnRec && actorMap.has(spawnRec.id)) actorMap.get(spawnRec.id).visible = false;

  let charMixer = null, charActions = {}, charState = 'idle';
  if (manifest?.assets?.characterGlb) {
    try {
      const cgltf = await loader.loadAsync(manifest.assets.characterGlb);
      const body = cgltf.scene;
      body.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      playerRoot.add(body);
      if (cgltf.animations?.length) {
        charMixer = new THREE.AnimationMixer(body);
        for (const clip of cgltf.animations) charActions[clip.name.toLowerCase()] = charMixer.clipAction(clip);
        const idleAct = charActions.idle || charActions.pickup_right || Object.values(charActions)[0];
        if (idleAct) { idleAct.play(); charState = 'idle'; }
      }
    } catch (err) { console.warn('Character GLB load fallback:', err); }
  }
  if (playerRoot.children.length === 0) {
    const cap = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.1, 6, 12), new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.5 }));
    cap.position.y = 0.87; cap.castShadow = true; playerRoot.add(cap);
  }

  let compRoot = null, compMixer = null;
  if (companionRec || manifest?.assets?.companionGlb) {
    const off = playCfg?.spawn?.companionOffset || [1.4, 0, 1.1];
    compRoot = new THREE.Group();
    const cx = playerRoot.position.x + num(off[0], 1.4);
    const cz = playerRoot.position.z + num(off[2], 1.1);
    compRoot.position.set(cx, getGroundY(cx, cz, spawnY) + 0.55, cz);
    scene.add(compRoot);
    if (manifest?.assets?.companionGlb) {
      try {
        const bgltf = await loader.loadAsync(manifest.assets.companionGlb);
        bgltf.scene.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        compRoot.add(bgltf.scene);
        if (bgltf.animations?.length) { compMixer = new THREE.AnimationMixer(bgltf.scene); compMixer.clipAction(bgltf.animations[0]).play(); }
      } catch { /* fallback below */ }
    }
    if (compRoot.children.length === 0) {
      compRoot.add(new THREE.Mesh(new THREE.SphereGeometry(0.32, 16, 12), new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0c4a6e, roughness: 0.3 })));
    }
  }

  setProg(80, 'Placing world systems…');
  const pcgCount = buildBakedPCG(scene, pcgJson, getGroundY);
  const crowds = buildBakedCrowds(scene, crowdJson, getGroundY);
  const audio = createGameAudio(audioJson, manifest?.contentAssets || {});
  let viewMode = playCfg.view === 'first' ? 'first' : 'third';
  let started = false, paused = false;

  const controls = createControls(controlsJson, (act) => {
    if (!started && (act === 'jump' || act === 'interact')) startGame();
    if (act === 'toggle_view' && playCfg.allowViewSwitch !== false) {
      viewMode = viewMode === 'third' ? 'first' : 'third';
      playerRoot.visible = viewMode !== 'first';
    }
    if (act === 'interact') audio.playSound('builtin:pickup', { volume: 0.65 });
    if (act === 'pause' && started) togglePause();
  });
  mountSmartUI(smartUiJson, controls);
  const scripts = createScriptRunner(scriptsJson, sceneJson, actorMap, audio);

  function startGame() {
    if (started) return;
    started = true; paused = false;
    $('title-screen')?.classList.add('hidden');
    $('pause-screen')?.classList.add('hidden');
    audio.unlock();
    audio.playSound('builtin:ui_click', { volume: 0.5 });
    audio.startLevelTracks();
    scripts.start();
  }
  function togglePause() { paused = !paused; $('pause-screen')?.classList.toggle('hidden', !paused); }
  function restartGame() {
    playerRoot.position.set(num(spawnPos[0]), spawnY, num(spawnPos[2]));
    playerVelY = 0; camYaw = 0; paused = false;
    $('pause-screen')?.classList.add('hidden');
  }

  $('btn-play')?.addEventListener('click', startGame);
  $('btn-resume')?.addEventListener('click', togglePause);
  $('btn-restart')?.addEventListener('click', restartGame);
  $('btn-view')?.addEventListener('click', () => { viewMode = viewMode === 'third' ? 'first' : 'third'; playerRoot.visible = viewMode !== 'first'; });
  $('sel-profile')?.addEventListener('change', (e) => controls.setProfile(e.target.value));

  let camYaw = 0, camPitch = 0.28, playerYaw = 0, playerVelY = 0, grounded = true, footstepTimer = 0;
  let lastTime = performance.now();

  function setCharAnim(next) {
    if (!charMixer || next === charState) return;
    const prevAct = charActions[charState];
    const nextAct = charActions[next] || charActions.idle || Object.values(charActions)[0];
    if (nextAct && nextAct !== prevAct) { nextAct.reset().fadeIn(0.18).play(); if (prevAct) prevAct.fadeOut(0.18); }
    charState = next;
  }

  function step(now) {
    requestAnimationFrame(step);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    const frame = controls.readFrame();
    if (!started && (Math.abs(frame.moveX) > 0.1 || Math.abs(frame.moveZ) > 0.1)) startGame();

    if (started && !paused) {
      camYaw -= frame.lookDX;
      camPitch = clamp(camPitch + frame.lookDY, -0.45, 1.15);
      const speed = frame.sprint ? 6.5 : 3.6;
      const forwardX = -Math.sin(camYaw), forwardZ = -Math.cos(camYaw);
      const rightX = Math.cos(camYaw), rightZ = -Math.sin(camYaw);
      const wx = rightX * frame.moveX - forwardX * frame.moveZ;
      const wz = rightZ * frame.moveX - forwardZ * frame.moveZ;
      const wlen = Math.hypot(wx, wz);
      if (wlen > 0.01) {
        const nx = playerRoot.position.x + (wx / wlen) * speed * dt;
        const nz = playerRoot.position.z + (wz / wlen) * speed * dt;
        let blocked = false;
        for (const b of blockers) {
          if (Math.abs(nx - b.x) < b.hx + 0.35 && Math.abs(nz - b.z) < b.hz + 0.35) { blocked = true; break; }
        }
        if (!blocked) { playerRoot.position.x = nx; playerRoot.position.z = nz; }
        playerYaw = Math.atan2(wx, wz);
        playerRoot.rotation.y = playerYaw;
        setCharAnim('walk');
        footstepTimer -= dt * (frame.sprint ? 1.55 : 1.0);
        if (grounded && footstepTimer <= 0) { audio.playSound('builtin:footstep', { volume: 0.45 }); footstepTimer = 0.42; }
      } else {
        setCharAnim('idle');
      }
      if (frame.jump && grounded) { playerVelY = 6.0; grounded = false; }
      playerVelY -= 18.0 * dt;
      playerRoot.position.y += playerVelY * dt;
      const gy = getGroundY(playerRoot.position.x, playerRoot.position.z, spawnY);
      if (playerRoot.position.y <= gy) { playerRoot.position.y = gy; playerVelY = 0; grounded = true; }
      if (playerRoot.position.y < -40) restartGame();

      if (compRoot) {
        const tx = playerRoot.position.x + Math.cos(playerYaw) * 1.3;
        const tz = playerRoot.position.z - Math.sin(playerYaw) * 1.3;
        const dx = tx - compRoot.position.x, dz = tz - compRoot.position.z;
        if (Math.hypot(dx, dz) > 0.6) {
          compRoot.position.x += dx * Math.min(1, dt * 2.2);
          compRoot.position.z += dz * Math.min(1, dt * 2.2);
          compRoot.rotation.y = Math.atan2(dx, dz);
        }
        const cgy = getGroundY(compRoot.position.x, compRoot.position.z, gy);
        compRoot.position.y = cgy + 0.65 + Math.sin(now * 0.003) * 0.12;
      }
      crowds.tick(dt);
      scripts.tick(dt);
      if (joltPhysics) joltPhysics.step(dt);
    } else if (!started) {
      camYaw += dt * 0.18;
    }

    if (particlePlayback && !paused) particlePlayback.tick(dt);
    if (charMixer) charMixer.update(dt);
    if (compMixer) compMixer.update(dt);

    const targetX = playerRoot.position.x, targetY = playerRoot.position.y + 1.5, targetZ = playerRoot.position.z;
    if (viewMode === 'first') {
      camera.position.set(targetX, targetY + 0.12, targetZ);
      camera.lookAt(targetX - Math.sin(camYaw) * 4, targetY - Math.sin(camPitch) * 3, targetZ - Math.cos(camYaw) * 4);
    } else {
      const dist = 5.4, horiz = Math.cos(camPitch) * dist;
      camera.position.set(targetX + Math.sin(camYaw) * horiz, targetY + Math.sin(camPitch) * dist + 0.4, targetZ + Math.cos(camYaw) * horiz);
      camera.lookAt(targetX, targetY, targetZ);
    }
    renderer.render(scene, camera);
  }

  window.EthriGame = {
    name: gameName,
    start: startGame,
    pause: togglePause,
    restart: restartGame,
    setProfile: (p) => controls.setProfile(p),
    getPlayerPosition: () => [playerRoot.position.x, playerRoot.position.y, playerRoot.position.z],
    getState: () => ({
      ready: true, started, paused, viewMode, profile: controls.effectiveProfile(),
      pcgInstances: pcgCount, crowdAgents: crowds.count,
      playerPosition: [playerRoot.position.x, playerRoot.position.y, playerRoot.position.z],
      singlePlayerOnly: true,
      physics: joltPhysics ? { engine: 'jolt', bodies: joltPhysics.bodyCount, dynamic: joltPhysics.dynamicCount, triggers: joltPhysics.triggers.length } : null,
      particles: particlePlayback ? { systems: particlePlayback.systemCount, names: particlePlayback.names, counts: particlePlayback.counts() } : null,
    }),
    physicsPosition: (id) => (joltPhysics ? joltPhysics.positionOf(id) : null),
  };

  setProg(100, 'Ready!');
  setTimeout(() => {
    $('loading-screen')?.classList.add('hidden');
    if (new URLSearchParams(location.search).get('autostart') === '1') startGame();
  }, 180);
  requestAnimationFrame(step);
}

boot().catch((err) => {
  console.error('Ethri Web Game boot error:', err);
  const el = $('load-status');
  if (el) el.textContent = 'Error loading game: ' + (err?.message || err);
});
