// @ts-check
// Ethri multiplayer client: Town Square rooms (3 x 20 players by default), remote avatars,
// nameplates, chat bubbles, and the Multiplayer panel. Original MIT code.
//
// Offline Play Mode is untouched: nothing here runs against the world unless the user connects.
// URL overrides: ?mp=wss://host (or ?mp=1 for the local server) &room=town-square-1 &name=Alice &autoconnect=0

const STORE_KEY = 'ethri.multiplayer.v1';
const SEND_HZ = 20;
const IDLE_SEND_MS = 500;
const INTERP_DELAY_MS = 100;
const PING_MS = 2000;
const CHAT_BUBBLE_MS = 6000;
const PALETTE = ['#4f7fd6', '#e8963a', '#6bbf59', '#d65f8f', '#9b6fd6', '#3fb8c4', '#e0c341', '#d65a4f'];

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
}
function saveSettings(s) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

export function defaultServerUrl() {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  return proto + location.host + '/mp';
}

/** Accept ws(s):// or http(s):// input and return a ws(s):// URL ending in /mp when no path is given. */
export function normaliseServerUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) return defaultServerUrl();
  url = url.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  if (!/^wss?:\/\//i.test(url)) url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + url;
  try {
    const u = new URL(url);
    if (u.pathname === '/' || u.pathname === '') u.pathname = '/mp';
    return u.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}

function httpBase(wsUrl) {
  try {
    const u = new URL(wsUrl);
    u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
    u.pathname = u.pathname.replace(/\/mp$/, '') || '/';
    u.search = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

function lerpAngle(a, b, t) {
  let d = ((b - a + 540) % 360) - 180;
  return a + d * t;
}

function hashColor(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export class EthriMultiplayerClient {
  /**
   * @param {{ THREE: any, scene: any, camera?: any, runtime: any, bus?: any }} opts
   */
  constructor(opts) {
    this.THREE = opts.THREE;
    this.scene = opts.scene;
    this.camera = opts.camera;
    this.runtime = opts.runtime;
    this.bus = opts.bus;
    const saved = loadSettings();
    const q = new URLSearchParams(location.search);
    this.settings = {
      url: saved.url || defaultServerUrl(),
      name: saved.name || 'Player' + Math.floor(100 + Math.random() * 900),
      room: saved.room || 'auto',
      color: saved.color || PALETTE[Math.floor(Math.random() * PALETTE.length)],
    };
    this.queryAutoConnect = false;
    if (q.has('mp')) {
      const v = q.get('mp') || '';
      this.settings.url = /^(1|true|local|yes)$/i.test(v) || v === '' ? defaultServerUrl() : normaliseServerUrl(v);
      this.queryAutoConnect = q.get('autoconnect') !== '0';
    }
    if (q.get('room')) this.settings.room = String(q.get('room')).toLowerCase();
    if (q.get('name')) this.settings.name = String(q.get('name')).slice(0, 24);

    this.ws = null;
    this.status = 'offline';
    this.statusText = 'Offline';
    this.playerId = null;
    this.room = null;
    this.pingMs = null;
    this.serverConfig = null;
    this.rooms = [];
    /** @type {Map<string, any>} */
    this.remotes = new Map();
    this.chatLog = [];
    this.listeners = new Set();
    this.root = new this.THREE.Group();
    this.root.name = 'EthriMultiplayerRemotes';
    this.scene.add(this.root);
    this.lastSent = null;
    this.lastSentAt = 0;
    this.sendTimer = null;
    this.pingTimer = null;
    this.roomsTimer = null;
    this.manualClose = false;
    this.stats = { snapshots: 0, statesSent: 0, chatReceived: 0, errors: [] };
    this._raf = null;
    this._lastFrame = performance.now();
    const loop = () => {
      const now = performance.now();
      this.update(now, Math.min(0.1, (now - this._lastFrame) / 1000));
      this._lastFrame = now;
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
    this.mountUI();
    this.refreshRooms();
    this.roomsTimer = setInterval(() => this.refreshRooms(), 5000);
    if (this.queryAutoConnect) setTimeout(() => this.connect(), 800);
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) { try { fn(this); } catch { /* ignore */ } } this.renderUI(); }

  get connected() { return this.status === 'connected'; }

  setStatus(status, text) {
    this.status = status;
    this.statusText = text || status;
    this.emit();
  }

  // ------------------------------------------------------------------ connection
  connect(overrides = {}) {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) this.disconnect();
    Object.assign(this.settings, overrides);
    this.settings.url = normaliseServerUrl(this.settings.url);
    saveSettings(this.settings);
    this.manualClose = false;
    this.setStatus('connecting', 'Connecting…');
    let ws;
    try {
      ws = new WebSocket(this.settings.url);
    } catch (err) {
      this.setStatus('error', 'Bad server URL');
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const room = this.settings.room;
      const hello = { type: room === 'auto' ? 'join_auto' : 'hello', name: this.settings.name, avatarColor: this.settings.color };
      if (room !== 'auto') hello.room = room;
      ws.send(JSON.stringify(hello));
    };
    ws.onmessage = (ev) => { if (this.ws === ws) this.handle(ev.data); };
    ws.onerror = () => { if (this.ws === ws && this.status === 'connecting') this.setStatus('error', 'Could not reach server'); };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopLoops();
      this.clearRemotes();
      const wasRejected = this.status === 'rejected';
      this.playerId = null;
      this.room = null;
      this.pingMs = null;
      if (!wasRejected) this.setStatus('offline', this.manualClose ? 'Disconnected' : (ev.code === 4403 ? 'Origin not allowed by server' : 'Disconnected'));
      else this.emit();
      this.refreshRooms();
    };
  }

  disconnect() {
    this.manualClose = true;
    const ws = this.ws;
    if (ws) {
      try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'leave' })); } catch { /* ignore */ }
      try { ws.close(1000); } catch { /* ignore */ }
    }
    this.ws = null;
    this.stopLoops();
    this.clearRemotes();
    this.playerId = null;
    this.room = null;
    this.pingMs = null;
    this.setStatus('offline', 'Disconnected');
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify(obj)); return true; } catch { return false; }
    }
    return false;
  }

  chat(text) {
    const clean = String(text || '').trim();
    if (!clean || !this.connected) return false;
    return this.send({ type: 'chat', text: clean.slice(0, 500) });
  }

  startLoops() {
    this.stopLoops();
    this.sendTimer = setInterval(() => this.sendLocalState(), 1000 / SEND_HZ);
    this.pingTimer = setInterval(() => this.send({ type: 'ping', t: performance.now() }), PING_MS);
    this.send({ type: 'ping', t: performance.now() });
  }

  stopLoops() {
    clearInterval(this.sendTimer); this.sendTimer = null;
    clearInterval(this.pingTimer); this.pingTimer = null;
  }

  // ------------------------------------------------------------------ protocol
  handle(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'welcome': {
        this.playerId = msg.playerId;
        this.room = msg.room;
        this.serverConfig = msg.config || null;
        if (Array.isArray(msg.rooms)) this.rooms = msg.rooms;
        this.clearRemotes();
        for (const p of msg.players || []) this.upsertRemote(p);
        this.setStatus('connected', 'Connected to ' + msg.room);
        this.addChatLine(null, 'Joined ' + msg.room + ' as ' + msg.name, true);
        this.startLoops();
        this.sendLocalState(true);
        break;
      }
      case 'room_full':
      case 'server_full': {
        if (Array.isArray(msg.rooms)) this.rooms = msg.rooms;
        const open = (msg.rooms || []).filter((r) => !r.full).map((r) => r.id);
        this.setStatus('rejected', (msg.message || msg.type) + (open.length ? ' Open: ' + open.join(', ') : ' No rooms open.'));
        break;
      }
      case 'snapshot': {
        this.stats.snapshots += 1;
        const now = performance.now();
        const seen = new Set();
        for (const p of msg.players || []) {
          if (p.id === this.playerId) continue;
          seen.add(p.id);
          this.upsertRemote(p, now);
        }
        if (msg.full) {
          // Full snapshots list every player in the room, so anyone missing has left.
          for (const id of [...this.remotes.keys()]) if (!seen.has(id)) this.removeRemote(id);
        }
        break;
      }
      case 'player_join': {
        if (msg.player && msg.player.id !== this.playerId) {
          this.upsertRemote(msg.player);
          this.addChatLine(null, msg.player.name + ' joined', true);
        }
        this.refreshRooms();
        this.emit();
        break;
      }
      case 'player_leave': {
        const r = this.remotes.get(msg.playerId);
        if (r) this.addChatLine(null, r.name + ' left', true);
        this.removeRemote(msg.playerId);
        this.refreshRooms();
        this.emit();
        break;
      }
      case 'chat': {
        this.stats.chatReceived += 1;
        this.addChatLine(msg.name, msg.text, false, msg.playerId);
        const r = this.remotes.get(msg.playerId);
        if (r) this.showBubble(r, msg.text);
        break;
      }
      case 'chat_limited': {
        this.addChatLine(null, msg.message || 'Slow down.', true);
        break;
      }
      case 'pong': {
        if (typeof msg.t === 'number') {
          const rtt = performance.now() - msg.t;
          this.pingMs = this.pingMs == null ? rtt : this.pingMs * 0.6 + rtt * 0.4;
          this.emit();
        }
        break;
      }
      case 'rooms': {
        if (Array.isArray(msg.rooms)) { this.rooms = msg.rooms; this.emit(); }
        break;
      }
      case 'error': {
        this.stats.errors.push(msg.code || 'error');
        this.addChatLine(null, msg.message || 'Server error', true);
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ local player
  localPlayer() {
    const rt = this.runtime;
    if (!rt?.world || !rt.play?.state?.().playing) return null;
    const world = rt.world;
    const cfgId = rt.play.state().config?.characterId;
    return (cfgId && world.get(cfgId)) || world.entities().find((e) => e.type === 'character') || null;
  }

  localState() {
    const p = this.localPlayer();
    if (!p) return null;
    const pos = p.transform.position;
    const v = p.velocity || { x: 0, y: 0, z: 0 };
    const speed = Math.hypot(v.x || 0, v.z || 0);
    let anim = 'idle';
    if (p.grounded === false && Math.abs(v.y || 0) > 0.6) anim = 'jump';
    else if (speed > 4.6) anim = 'run';
    else if (speed > 0.25) anim = 'walk';
    let pitch = 0;
    if (this.camera) {
      const e = new this.THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
      pitch = e.x * 180 / Math.PI;
    }
    return {
      type: 'state',
      x: +pos[0].toFixed(3), y: +pos[1].toFixed(3), z: +pos[2].toFixed(3),
      yaw: +(p.yaw || 0).toFixed(2), pitch: +pitch.toFixed(2),
      vx: +(v.x || 0).toFixed(3), vy: +(v.y || 0).toFixed(3), vz: +(v.z || 0).toFixed(3),
      anim, expression: p.expression || 'neutral', avatarColor: this.settings.color, name: this.settings.name,
      ts: Date.now(),
    };
  }

  sendLocalState(force = false) {
    if (!this.connected) return;
    const s = this.localState();
    if (!s) return;
    const now = performance.now();
    const prev = this.lastSent;
    const changed = !prev || ['x', 'y', 'z', 'yaw', 'anim', 'expression'].some((k) => Math.abs((prev[k] || 0) - (s[k] || 0)) > 0.001 || (typeof s[k] === 'string' && prev[k] !== s[k]));
    // Throttle when idle: resend at most every IDLE_SEND_MS while standing still.
    if (!force && !changed && now - this.lastSentAt < IDLE_SEND_MS) return;
    if (this.send(s)) {
      this.lastSent = s;
      this.lastSentAt = now;
      this.stats.statesSent += 1;
    }
  }

  // ------------------------------------------------------------------ remote avatars
  upsertRemote(p, now = performance.now()) {
    if (!p || !p.id) return;
    let r = this.remotes.get(p.id);
    if (!r) {
      r = this.createAvatar(p);
      this.remotes.set(p.id, r);
      this.emit();
    }
    if (p.name && p.name !== r.name) { r.name = p.name; this.drawNameplate(r); }
    if (p.avatarColor && p.avatarColor !== r.color) { r.color = p.avatarColor; r.bodyMat.color.set(p.avatarColor); }
    r.anim = p.anim || 'idle';
    r.expression = p.expression || 'neutral';
    const target = { t: now, x: +p.x || 0, y: +p.y || 0, z: +p.z || 0, yaw: +p.yaw || 0 };
    r.buffer.push(target);
    if (r.buffer.length > 30) r.buffer.shift();
    if (!r.placed) {
      r.group.position.set(target.x, target.y, target.z);
      r.group.rotation.y = target.yaw * Math.PI / 180;
      r.placed = true;
    }
    r.lastUpdate = now;
  }

  createAvatar(p) {
    const THREE = this.THREE;
    const color = p.avatarColor || hashColor(p.id);
    const group = new THREE.Group();
    group.name = 'mp_remote_' + p.id;
    group.userData.multiplayerRemote = p.id;
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
    const limbMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.7), roughness: 0.7 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xf1c9a5, roughness: 0.8 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.62, 4, 12), bodyMat);
    body.position.y = 0.95;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), skinMat);
    head.position.y = 1.62;
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
    for (const sx of [-0.08, 0.08]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), eyeMat);
      eye.position.set(sx, 1.66, 0.2);
      group.add(eye);
    }
    const limbs = [];
    for (const [sx, y, len, mat] of [[-0.13, 0.62, 0.6, limbMat], [0.13, 0.62, 0.6, limbMat], [-0.36, 1.22, 0.5, bodyMat], [0.36, 1.22, 0.5, bodyMat]]) {
      const pivot = new THREE.Group();
      pivot.position.set(sx, y, 0);
      const limb = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, len - 0.16, 3, 8), mat);
      limb.position.y = -len / 2;
      pivot.add(limb);
      group.add(pivot);
      limbs.push(pivot);
    }
    // Facing marker: characters face +Z at yaw 0.
    group.add(body, head);
    const plate = this.makeSprite();
    plate.sprite.position.y = 2.08;
    const bubble = this.makeSprite();
    bubble.sprite.position.y = 2.5;
    bubble.sprite.visible = false;
    group.add(plate.sprite, bubble.sprite);
    group.traverse((o) => { o.userData.hideInOutliner = true; o.userData.multiplayerRemote = p.id; });
    this.root.add(group);
    const r = {
      id: p.id, name: p.name || p.id, color, group, bodyMat, limbs, anim: p.anim || 'idle', expression: 'neutral',
      plate, bubble, bubbleUntil: 0, buffer: [], placed: false, phase: Math.random() * 6, lastUpdate: performance.now(),
    };
    this.drawNameplate(r);
    return r;
  }

  makeSprite() {
    const THREE = this.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 64;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace || texture.colorSpace;
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(1.6, 0.4, 1);
    sprite.renderOrder = 999;
    return { canvas, texture, material, sprite };
  }

  drawLabel(label, text, bg, fg) {
    const c = label.canvas;
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    g.font = 'bold 26px "DejaVu Sans", sans-serif';
    const w = Math.min(c.width - 8, g.measureText(text).width + 28);
    const x = (c.width - w) / 2;
    g.fillStyle = bg;
    g.beginPath();
    const h = 44, y = 10, rad = 12;
    g.moveTo(x + rad, y); g.arcTo(x + w, y, x + w, y + h, rad); g.arcTo(x + w, y + h, x, y + h, rad);
    g.arcTo(x, y + h, x, y, rad); g.arcTo(x, y, x + w, y, rad); g.closePath(); g.fill();
    g.fillStyle = fg;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, c.width / 2, y + h / 2 + 1, w - 16);
    label.texture.needsUpdate = true;
  }

  drawNameplate(r) {
    this.drawLabel(r.plate, r.name, 'rgba(10,12,18,0.72)', '#ffffff');
  }

  showBubble(r, text) {
    const t = String(text);
    this.drawLabel(r.bubble, t.length > 26 ? t.slice(0, 25) + '…' : t, 'rgba(255,255,255,0.94)', '#151515');
    r.bubble.sprite.visible = true;
    r.bubbleUntil = performance.now() + CHAT_BUBBLE_MS;
  }

  removeRemote(id) {
    const r = this.remotes.get(id);
    if (!r) return;
    this.disposeAvatar(r);
    this.remotes.delete(id);
    this.emit();
  }

  disposeAvatar(r) {
    this.root.remove(r.group);
    r.group.traverse((o) => {
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) { m.map?.dispose?.(); m.dispose?.(); }
    });
  }

  clearRemotes() {
    for (const r of this.remotes.values()) this.disposeAvatar(r);
    this.remotes.clear();
  }

  update(now, dt) {
    const renderT = now - INTERP_DELAY_MS;
    for (const r of this.remotes.values()) {
      const buf = r.buffer;
      if (buf.length) {
        let a = buf[0], b = buf[buf.length - 1];
        if (renderT <= buf[0].t) { a = b = buf[0]; }
        else if (renderT >= b.t) { a = b; }
        else {
          for (let i = 0; i < buf.length - 1; i++) {
            if (buf[i].t <= renderT && renderT <= buf[i + 1].t) { a = buf[i]; b = buf[i + 1]; break; }
          }
        }
        const span = b.t - a.t;
        const k = span > 0 ? Math.max(0, Math.min(1, (renderT - a.t) / span)) : 1;
        const tx = a.x + (b.x - a.x) * k, ty = a.y + (b.y - a.y) * k, tz = a.z + (b.z - a.z) * k;
        const tyaw = lerpAngle(a.yaw, b.yaw, k);
        const g = r.group;
        const dist = Math.hypot(tx - g.position.x, tz - g.position.z);
        if (dist > 8) { g.position.set(tx, ty, tz); g.rotation.y = tyaw * Math.PI / 180; }
        else {
          const s = 1 - Math.exp(-dt * 18);
          g.position.x += (tx - g.position.x) * s;
          g.position.y += (ty - g.position.y) * s;
          g.position.z += (tz - g.position.z) * s;
          g.rotation.y = lerpAngle(g.rotation.y * 180 / Math.PI, tyaw, s) * Math.PI / 180;
        }
        // Drop samples older than the one before the render time.
        while (buf.length > 2 && buf[1].t < renderT) buf.shift();
      }
      // Walk / run limb swing, jump pose.
      const moving = r.anim === 'walk' || r.anim === 'run';
      if (moving) r.phase += dt * (r.anim === 'run' ? 13 : 8);
      const amp = r.anim === 'run' ? 0.8 : r.anim === 'walk' ? 0.5 : 0;
      const swing = moving ? Math.sin(r.phase) * amp : 0;
      const ease = 1 - Math.exp(-dt * 12);
      const targets = r.anim === 'jump' ? [-0.5, 0.3, -2.2, -2.2] : [swing, -swing, -swing * 0.7, swing * 0.7];
      r.limbs.forEach((pivot, i) => { pivot.rotation.x += (targets[i] - pivot.rotation.x) * ease; });
      if (!moving && r.anim === 'idle') {
        r.group.children[0];
      }
      if (r.bubble.sprite.visible && now > r.bubbleUntil) r.bubble.sprite.visible = false;
    }
  }

  // ------------------------------------------------------------------ lobby
  async refreshRooms() {
    const base = httpBase(normaliseServerUrl(this.ui?.url?.value || this.settings.url));
    if (!base) return;
    try {
      const res = await fetch(base + '/api/mp/rooms', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.rooms)) {
        this.rooms = data.rooms;
        this.lobby = data;
        this.renderRooms();
      }
    } catch { /* server offline: keep last list */ }
  }

  addChatLine(name, text, system = false, playerId = null) {
    this.chatLog.push({ name, text: String(text), system, self: playerId != null && playerId === this.playerId, at: Date.now() });
    if (this.chatLog.length > 80) this.chatLog.shift();
    this.renderChat();
  }

  state() {
    return {
      status: this.status, statusText: this.statusText, connected: this.connected, playerId: this.playerId,
      room: this.room, pingMs: this.pingMs == null ? null : Math.round(this.pingMs), url: this.settings.url,
      name: this.settings.name, remotes: [...this.remotes.values()].map((r) => ({
        id: r.id, name: r.name, anim: r.anim, position: r.group.position.toArray().map((v) => +v.toFixed(3)),
        yaw: +(r.group.rotation.y * 180 / Math.PI).toFixed(2), bubble: r.bubble.sprite.visible,
      })),
      chat: this.chatLog.slice(-20), rooms: this.rooms, stats: { ...this.stats },
      avatarsInScene: this.root.children.length,
    };
  }

  // ------------------------------------------------------------------ UI
  mountUI() {
    const bar = document.querySelector('.vheader');
    const btn = document.createElement('button');
    btn.id = 'mpBtn'; btn.className = 'ib'; btn.type = 'button';
    btn.title = 'Multiplayer: join a Town Square room';
    btn.innerHTML = '<span id="mpDot" class="mp-dot"></span>Multiplayer';
    const stop = document.getElementById('stopBtn');
    if (stop && stop.parentNode === bar) stop.after(btn);
    else if (bar) bar.appendChild(btn);
    else document.body.appendChild(btn);

    const style = document.createElement('style');
    style.textContent = `
#mpPanel{position:fixed;top:64px;right:12px;width:300px;max-height:calc(100vh - 100px);overflow:auto;background:var(--panel,#2b2b2b);color:var(--text,#d9d9d9);border:1px solid var(--wid,#545454);z-index:31;padding:10px;border-radius:6px;box-shadow:0 12px 40px #000a;font-size:12px}
#mpPanel[hidden]{display:none}
#mpPanel h2{margin:0 0 8px;font-size:13px;display:flex;align-items:center;gap:6px}
#mpPanel label{display:block;color:var(--mute,#8f8f8f);margin:6px 0 2px}
#mpPanel input,#mpPanel select{width:100%;background:#1f1f1f;color:var(--text,#d9d9d9);border:1px solid var(--wid2,#3d3d3d);border-radius:4px;padding:4px 6px;font:inherit}
#mpPanel .mp-row{display:flex;gap:6px;align-items:center;margin-top:8px}
#mpPanel .mp-status{color:var(--mute,#8f8f8f);flex:1}
#mpPanel .mp-players{margin:4px 0 0;padding:0;list-style:none;max-height:110px;overflow:auto}
#mpPanel .mp-players li{display:flex;gap:6px;align-items:center;padding:1px 0}
#mpPanel .mp-swatch{width:10px;height:10px;border-radius:50%;display:inline-block}
#mpPanel .mp-log{background:#1c1c1c;border:1px solid var(--wid2,#3d3d3d);border-radius:4px;height:110px;overflow:auto;padding:4px 6px;margin-top:4px}
#mpPanel .mp-log .sys{color:var(--mute,#8f8f8f);font-style:italic}
#mpPanel .mp-log .self b{color:#9cc0ff}
#mpPanel .mp-chatrow{display:flex;gap:4px;margin-top:4px}
#mpPanel .mp-hint{color:var(--mute,#8f8f8f);font-size:11px;margin-top:6px}
.mp-dot{width:8px;height:8px;border-radius:50%;background:#777;display:inline-block}
.mp-dot.connected{background:#6bbf59}.mp-dot.connecting{background:#e0c341}.mp-dot.error,.mp-dot.rejected{background:#e05555}
#mpBtn.on{background:var(--acc,#4f7fd6)}`;
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'mpPanel';
    panel.hidden = true;
    panel.innerHTML = `
      <h2><span class="mp-dot" id="mpPanelDot"></span>Multiplayer <span style="flex:1"></span><button class="ib" id="mpClose" type="button" title="Close">✕</button></h2>
      <label for="mpUrl">Server URL (local ws:// or cloud wss://)</label>
      <input id="mpUrl" spellcheck="false" autocomplete="off">
      <div class="mp-row" style="margin-top:4px"><label for="mpName" style="margin:0">Name</label><input id="mpName" maxlength="24" style="flex:1"><input id="mpColor" type="color" title="Avatar colour" style="width:34px;padding:0;height:24px"></div>
      <label for="mpRoom">Room</label>
      <select id="mpRoom"></select>
      <div class="mp-row"><button class="ib" id="mpConnect" type="button">Connect</button><span class="mp-status" id="mpStatus">Offline</span><span id="mpPing" class="chip" hidden></span></div>
      <div id="mpSession" hidden>
        <label>Players in room <span id="mpCount"></span></label>
        <ul class="mp-players" id="mpPlayers"></ul>
        <label>Room chat</label>
        <div class="mp-log" id="mpLog"></div>
        <div class="mp-chatrow"><input id="mpChat" maxlength="200" placeholder="Say something… (Enter to send)" autocomplete="off"><button class="ib" id="mpSend" type="button">Send</button></div>
      </div>
      <div class="mp-hint">Press Play to walk around with others. Offline Play Mode works as before when disconnected.</div>`;
    document.body.appendChild(panel);

    const $ = (id) => panel.querySelector('#' + id);
    this.ui = {
      btn, panel, dot: btn.querySelector('#mpDot'), panelDot: $('mpPanelDot'), url: $('mpUrl'), name: $('mpName'),
      color: $('mpColor'), room: $('mpRoom'), connect: $('mpConnect'), status: $('mpStatus'), ping: $('mpPing'),
      session: $('mpSession'), players: $('mpPlayers'), count: $('mpCount'), log: $('mpLog'), chat: $('mpChat'), send: $('mpSend'),
    };
    this.ui.url.value = this.settings.url;
    this.ui.name.value = this.settings.name;
    this.ui.color.value = this.settings.color;

    btn.onclick = () => { panel.hidden = !panel.hidden; btn.classList.toggle('on', !panel.hidden); if (!panel.hidden) this.refreshRooms(); };
    $('mpClose').onclick = () => { panel.hidden = true; btn.classList.remove('on'); };
    this.ui.url.onchange = () => { this.settings.url = normaliseServerUrl(this.ui.url.value); this.ui.url.value = this.settings.url; saveSettings(this.settings); this.refreshRooms(); };
    this.ui.name.onchange = () => { this.settings.name = this.ui.name.value.trim().slice(0, 24) || this.settings.name; saveSettings(this.settings); };
    this.ui.color.onchange = () => { this.settings.color = this.ui.color.value; saveSettings(this.settings); };
    this.ui.room.onchange = () => { this.settings.room = this.ui.room.value; saveSettings(this.settings); };
    this.ui.connect.onclick = () => {
      if (this.connected || this.status === 'connecting') { this.disconnect(); return; }
      this.settings.name = this.ui.name.value.trim().slice(0, 24) || this.settings.name;
      this.settings.color = this.ui.color.value;
      this.settings.room = this.ui.room.value || 'auto';
      this.connect({ url: this.ui.url.value });
    };
    const sendChat = () => {
      if (this.chat(this.ui.chat.value)) this.ui.chat.value = '';
    };
    this.ui.send.onclick = sendChat;
    this.ui.chat.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); sendChat(); }
      if (e.key === 'Escape') this.ui.chat.blur();
    });
    for (const el of [this.ui.url, this.ui.name]) el.addEventListener('keydown', (e) => e.stopPropagation());
    this.renderRooms();
    this.renderUI();
    if (this.queryAutoConnect) { panel.hidden = false; btn.classList.add('on'); }
  }

  renderRooms() {
    const sel = this.ui?.room;
    if (!sel) return;
    const rooms = this.rooms.length ? this.rooms : ['town-square-1', 'town-square-2', 'town-square-3'].map((id) => ({ id, players: 0, capacity: 20 }));
    const current = this.settings.room || 'auto';
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = 'auto'; auto.textContent = 'Auto (first room with space)';
    sel.appendChild(auto);
    for (const r of rooms) {
      const o = document.createElement('option');
      o.value = r.id;
      o.textContent = `${r.id} (${r.players}/${r.capacity})` + (r.full ? ' full' : '');
      sel.appendChild(o);
    }
    if (current !== 'auto' && !rooms.some((r) => r.id === current)) {
      const o = document.createElement('option');
      o.value = current; o.textContent = current;
      sel.appendChild(o);
    }
    sel.value = current;
  }

  renderChat() {
    const log = this.ui?.log;
    if (!log) return;
    log.innerHTML = '';
    for (const line of this.chatLog) {
      const d = document.createElement('div');
      if (line.system) { d.className = 'sys'; d.textContent = line.text; }
      else {
        if (line.self) d.className = 'self';
        const b = document.createElement('b');
        b.textContent = (line.name || '?') + ': ';
        d.append(b, document.createTextNode(line.text));
      }
      log.appendChild(d);
    }
    log.scrollTop = log.scrollHeight;
  }

  renderUI() {
    const ui = this.ui;
    if (!ui) return;
    for (const d of [ui.dot, ui.panelDot]) d.className = 'mp-dot ' + this.status;
    ui.status.textContent = this.statusText + (this.connected && this.room ? '' : '');
    ui.connect.textContent = this.connected || this.status === 'connecting' ? 'Disconnect' : 'Connect';
    if (this.pingMs != null && this.connected) { ui.ping.hidden = false; ui.ping.textContent = Math.round(this.pingMs) + ' ms'; }
    else ui.ping.hidden = true;
    ui.session.hidden = !this.connected;
    ui.url.disabled = this.connected;
    ui.room.disabled = this.connected;
    if (this.connected) {
      const list = [{ id: this.playerId, name: this.settings.name + ' (you)', avatarColor: this.settings.color },
        ...[...this.remotes.values()].map((r) => ({ id: r.id, name: r.name, avatarColor: r.color }))];
      ui.players.innerHTML = '';
      for (const p of list) {
        const li = document.createElement('li');
        const sw = document.createElement('span');
        sw.className = 'mp-swatch'; sw.style.background = p.avatarColor || '#888';
        li.append(sw, document.createTextNode(p.name));
        ui.players.appendChild(li);
      }
      const cap = this.serverConfig?.maxPlayersPerRoom || 20;
      ui.count.textContent = `(${list.length}/${cap}) · ${this.room}`;
    }
    this.renderRooms();
  }
}

export function installMultiplayer(opts) {
  const client = new EthriMultiplayerClient(opts);
  if (typeof window !== 'undefined') {
    window.MeshForge = window.MeshForge || {};
    window.MeshForge.multiplayer = client;
  }
  return client;
}
