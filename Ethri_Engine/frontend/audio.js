// Ethri Audio System. Original MIT code.
//
// - Procedural default sounds (footstep, pickup, UI click, ambient wind, music loop) synthesised here,
//   so nothing is downloaded and there are no licensing questions.
// - Mixer with buses Master, Music, SFX, Ambient, Voice (volume + mute), saved per project in audio.json.
// - Audio assets live in the Content Browser (contentbrowser.js stores the bytes in the .mfproj).
// - Audio components on actors: 3D positional (THREE.PositionalAudio / PannerNode) or 2D, with volume,
//   pitch, loop, autoplay on Play, min/max distance and falloff.
// - Level tracks for ambient sound and music, with fade in / fade out.
// - Play Mode cues: footsteps follow the character walk animation, a pickup sound plays on interact.
// - Scripts call api.playSound / api.stopSound / api.setSoundVolume; agents use MeshForge.actions.audio*.
//
// Browser autoplay rules: the AudioContext is created lazily and resumed on the first user gesture.

import * as THREE from 'three';

export const AUDIO_BUSES = ['master', 'music', 'sfx', 'ambient', 'voice'];
export const BUS_LABELS = { master: 'Master', music: 'Music', sfx: 'SFX', ambient: 'Ambient', voice: 'Voice' };
export const BUILTIN_SOUNDS = [
  { id: 'builtin:footstep', name: 'Footstep', kind: 'sfx' },
  { id: 'builtin:pickup', name: 'Pickup', kind: 'sfx' },
  { id: 'builtin:ui_click', name: 'UI Click', kind: 'sfx' },
  { id: 'builtin:ambient_wind', name: 'Ambient Wind', kind: 'ambient' },
  { id: 'builtin:music_loop', name: 'Music Loop', kind: 'music' },
];
const AUDIO_EXT = /\.(wav|mp3|ogg|oga|m4a|aac|flac|opus|webm)$/i;
export const isAudioFile = (name) => AUDIO_EXT.test(String(name || ''));

const clamp = (v, lo, hi, d) => { const n = +v; return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const clone = (v) => JSON.parse(JSON.stringify(v));

export function defaultMixer() {
  const m = {};
  for (const b of AUDIO_BUSES) m[b] = { volume: b === 'music' ? 0.8 : 1, mute: false };
  return m;
}
export function normaliseMixer(raw) {
  const m = defaultMixer();
  if (!raw || typeof raw !== 'object') return m;
  for (const b of AUDIO_BUSES) {
    const r = raw[b];
    if (!r || typeof r !== 'object') continue;
    m[b].volume = clamp(r.volume, 0, 1, m[b].volume);
    m[b].mute = r.mute === true;
  }
  return m;
}
export function defaultCues() {
  return { footsteps: true, footstepSound: 'builtin:footstep', footstepVolume: 0.7, footstepInterval: 0.36, pickup: true, pickupSound: 'builtin:pickup', pickupVolume: 0.9 };
}
export function normaliseCues(raw) {
  const c = defaultCues();
  if (!raw || typeof raw !== 'object') return c;
  if (raw.footsteps != null) c.footsteps = !!raw.footsteps;
  if (raw.pickup != null) c.pickup = !!raw.pickup;
  if (raw.footstepSound) c.footstepSound = String(raw.footstepSound).slice(0, 120);
  if (raw.pickupSound) c.pickupSound = String(raw.pickupSound).slice(0, 120);
  c.footstepVolume = clamp(raw.footstepVolume, 0, 2, c.footstepVolume);
  c.pickupVolume = clamp(raw.pickupVolume, 0, 2, c.pickupVolume);
  c.footstepInterval = clamp(raw.footstepInterval, 0.15, 2, c.footstepInterval);
  return c;
}
let trackSeq = 1;
export function normaliseTrack(raw = {}) {
  const kind = raw.kind === 'music' ? 'music' : 'ambient';
  return {
    id: raw.id ? String(raw.id) : 'trk_' + Date.now().toString(36) + '_' + (trackSeq++),
    name: String(raw.name || (kind === 'music' ? 'Music' : 'Ambient')).slice(0, 80),
    kind,
    sound: String(raw.sound || (kind === 'music' ? 'builtin:music_loop' : 'builtin:ambient_wind')).slice(0, 120),
    volume: clamp(raw.volume, 0, 2, 1),
    loop: raw.loop !== false,
    autoplay: raw.autoplay !== false,
    fadeIn: clamp(raw.fadeIn, 0, 30, kind === 'music' ? 1.5 : 2),
    fadeOut: clamp(raw.fadeOut, 0, 30, kind === 'music' ? 1.5 : 2),
  };
}

// ---------------------------------------------------------------- procedural sounds
// Small deterministic PRNG so the generated sounds are identical on every machine.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function makeBuffer(ctx, seconds, channels, fill) {
  const rate = ctx.sampleRate;
  const buf = ctx.createBuffer(channels, Math.max(1, Math.floor(seconds * rate)), rate);
  for (let ch = 0; ch < channels; ch++) fill(buf.getChannelData(ch), rate, ch);
  return buf;
}

function synthFootstep(ctx) {
  const rand = rng(11);
  return makeBuffer(ctx, 0.22, 1, (d, rate) => {
    let lp = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / rate;
      const n = rand() * 2 - 1;
      lp += 0.18 * (n - lp);
      const thud = Math.sin(2 * Math.PI * (95 - 40 * t) * t) * Math.exp(-t * 38);
      const grit = lp * Math.exp(-t * 22) * (t < 0.012 ? t / 0.012 : 1);
      d[i] = 0.75 * thud + 0.55 * grit;
    }
  });
}

function synthPickup(ctx) {
  const notes = [659.25, 987.77, 1318.51];
  return makeBuffer(ctx, 0.42, 1, (d, rate) => {
    for (let i = 0; i < d.length; i++) {
      const t = i / rate;
      const k = Math.min(notes.length - 1, Math.floor(t / 0.07));
      const lt = t - k * 0.07;
      const env = Math.min(1, lt / 0.004) * Math.exp(-lt * (k === notes.length - 1 ? 7 : 16));
      const f = notes[k];
      d[i] = 0.45 * env * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t));
    }
  });
}

function synthClick(ctx) {
  return makeBuffer(ctx, 0.06, 1, (d, rate) => {
    for (let i = 0; i < d.length; i++) {
      const t = i / rate;
      d[i] = 0.5 * Math.sin(2 * Math.PI * 1800 * t) * Math.exp(-t * 90);
    }
  });
}

function synthWind(ctx) {
  const seconds = 6;
  return makeBuffer(ctx, seconds, 2, (d, rate, ch) => {
    const rand = rng(101 + ch);
    let lp = 0, lp2 = 0;
    const n = d.length;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      lp += 0.035 * ((rand() * 2 - 1) - lp);
      lp2 += 0.12 * (lp - lp2);
      const gust = 0.55 + 0.3 * Math.sin(2 * Math.PI * t / seconds * 2 + ch) + 0.15 * Math.sin(2 * Math.PI * t / seconds * 5 + ch * 2);
      d[i] = lp2 * 3.2 * gust;
    }
    // Crossfade the tail into the head so the loop has no click.
    const fade = Math.floor(0.5 * rate);
    for (let i = 0; i < fade; i++) {
      const a = i / fade;
      d[i] = d[i] * a + d[n - fade + i] * (1 - a);
    }
  });
}

function synthMusic(ctx) {
  // Slow ambient pad: four chords, each two seconds, with a soft bell arpeggio.
  const chords = [[220, 261.63, 329.63], [174.61, 220, 261.63], [196, 246.94, 293.66], [164.81, 207.65, 246.94]];
  const seconds = 8;
  return makeBuffer(ctx, seconds, 2, (d, rate, ch) => {
    const n = d.length;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const ci = Math.floor(t / 2) % chords.length;
      const ct = t - ci * 2;
      const env = Math.min(1, ct / 0.6) * Math.min(1, (2 - ct) / 0.5 + 0.25);
      let v = 0;
      for (const f of chords[ci]) {
        const det = ch ? 1.003 : 0.997;
        v += Math.sin(2 * Math.PI * f * det * t) * 0.12 + Math.sin(2 * Math.PI * f * 2 * det * t) * 0.03;
      }
      const step = Math.floor(t / 0.5);
      const st = t - step * 0.5;
      const arp = chords[ci][step % 3] * 4;
      v += 0.08 * Math.sin(2 * Math.PI * arp * t) * Math.exp(-st * 5);
      d[i] = v * env * 0.8;
    }
    const fade = Math.floor(0.05 * rate);
    for (let i = 0; i < fade; i++) { d[i] *= i / fade; d[n - 1 - i] *= i / fade; }
  });
}

const SYNTH = {
  'builtin:footstep': synthFootstep,
  'builtin:pickup': synthPickup,
  'builtin:ui_click': synthClick,
  'builtin:ambient_wind': synthWind,
  'builtin:music_loop': synthMusic,
};

// ---------------------------------------------------------------- engine
export function installAudio(ctx) {
  const status = (m) => ctx.status?.(m);
  let ac = null;
  let listener = null;
  const buses = {};
  let mixer = defaultMixer();
  let cues = defaultCues();
  let tracks = [];
  const buffers = new Map();
  const voices = new Map();
  let handleSeq = 1;
  const compVoices = new Map();
  const trackVoices = new Map();
  let preview = null;
  let playing = false;
  let unlocked = false;
  let stepClock = 0;
  let firstStep = true;
  let lastPickupAt = -1e9;
  const cueLog = [];
  const stats = { footsteps: 0, pickups: 0, started: 0, errors: [] };

  const cb = () => window.MeshForge?.contentBrowser;

  // ---------- context, buses, autoplay unlock ----------
  function ensureContext() {
    if (ac) return ac;
    try {
      ac = THREE.AudioContext.getContext();
    } catch (err) {
      stats.errors.push(String(err?.message || err));
      return null;
    }
    listener = new THREE.AudioListener();
    ctx.camera.add(listener);
    const master = ac.createGain();
    master.connect(ac.destination);
    buses.master = master;
    for (const b of AUDIO_BUSES) {
      if (b === 'master') continue;
      const g = ac.createGain();
      g.connect(master);
      buses[b] = g;
    }
    applyMixer();
    ac.addEventListener?.('statechange', () => { unlocked = ac.state === 'running'; drawPanel(); });
    return ac;
  }

  function unlock() {
    const c = ensureContext();
    if (!c) return;
    if (c.state !== 'running') c.resume().then(() => { unlocked = c.state === 'running'; drawPanel(); }).catch(() => {});
    else unlocked = true;
  }
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, unlock, { capture: true, passive: true });

  function applyMixer() {
    if (!ac) return;
    for (const b of AUDIO_BUSES) {
      const g = buses[b];
      if (!g) continue;
      const v = mixer[b].mute ? 0 : mixer[b].volume;
      g.gain.setTargetAtTime(v, ac.currentTime, 0.015);
    }
  }

  // ---------- sound library ----------
  function listSounds() {
    const out = BUILTIN_SOUNDS.map((s) => ({ ...s, builtin: true }));
    for (const a of cb()?.audioAssets?.() || []) out.push({ id: a.id, name: a.name, kind: 'imported', builtin: false, folder: a.folder, fileName: a.fileName, bytes: a.size, duration: a.duration ?? null });
    return out;
  }
  function findSound(ref) {
    if (ref == null || ref === '') return null;
    const s = String(ref);
    const all = listSounds();
    return all.find((x) => x.id === s) || all.find((x) => x.name.toLowerCase() === s.toLowerCase())
      || all.find((x) => (x.fileName || '').toLowerCase() === s.toLowerCase()) || null;
  }
  function bufferFor(ref) {
    const snd = findSound(ref);
    if (!snd) return Promise.reject(new Error('No sound "' + ref + '"'));
    if (buffers.has(snd.id)) return buffers.get(snd.id);
    const c = ensureContext();
    if (!c) return Promise.reject(new Error('Web Audio is not available'));
    let p;
    if (snd.builtin) p = Promise.resolve(SYNTH[snd.id](c));
    else {
      p = Promise.resolve(cb()?.audioBytes?.(snd.id)).then((bytes) => {
        if (!bytes) throw new Error('Audio asset "' + snd.name + '" has no data');
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return c.decodeAudioData(copy);
      }).then((buf) => { cb()?.setAudioDuration?.(snd.id, +buf.duration.toFixed(3)); return buf; });
    }
    p = p.catch((err) => { buffers.delete(snd.id); throw err; });
    buffers.set(snd.id, p);
    return p;
  }

  // ---------- voices ----------
  function makeVoice(opts) {
    const spatial = !!opts.spatial;
    const node = spatial ? new THREE.PositionalAudio(listener) : new THREE.Audio(listener);
    // Route through the mixer bus instead of straight to the destination.
    node.gain.disconnect();
    const bus = AUDIO_BUSES.includes(opts.bus) && opts.bus !== 'master' ? opts.bus : 'sfx';
    node.gain.connect(buses[bus]);
    if (spatial) {
      node.setDistanceModel('inverse');
      node.setRefDistance(clamp(opts.minDistance, 0.01, 10000, 1));
      node.setMaxDistance(clamp(opts.maxDistance, 0.01, 100000, 40));
      node.setRolloffFactor(clamp(opts.rolloff, 0, 10, 1));
      const host = opts.node || ctx.scene;
      host.add(node);
    }
    node.setVolume(clamp(opts.volume, 0, 4, 1));
    node.setPlaybackRate(clamp(opts.pitch, 0.05, 4, 1));
    node.setLoop(!!opts.loop);
    const handle = 'snd_' + (handleSeq++);
    const v = { handle, node, spatial, bus, kind: opts.kind || 'oneshot', actorId: opts.actorId || null, sound: opts.sound, baseVolume: clamp(opts.volume, 0, 4, 1), fade: 0 };
    // THREE reconnects node.gain to the listener on every play(); keep it routed into the mixer bus.
    const route = () => { try { node.gain.disconnect(); } catch { /* not connected */ } node.gain.connect(buses[bus]); };
    node.connect = function () { route(); this._connected = true; return this; };
    // Replacing THREE's onEnded skips its own isPlaying reset, so clear it here.
    node.onEnded = () => { node.isPlaying = false; if (!node.getLoop()) removeVoice(handle); };
    v.duration = null;
    voices.set(handle, v);
    return v;
  }
  function removeVoice(handle) {
    const v = voices.get(handle);
    if (!v) return;
    voices.delete(handle);
    clearTimeout(v.fade);
    try { if (v.node.isPlaying) v.node.stop(); } catch { /* already stopped */ }
    try { v.node.disconnect(); } catch { /* ignore */ }
    if (v.spatial) v.node.removeFromParent();
    for (const [k, h] of compVoices) if (h === handle) compVoices.delete(k);
    for (const [k, h] of trackVoices) if (h === handle) trackVoices.delete(k);
    if (preview?.handle === handle) preview = null;
  }
  function fadeVoice(v, to, seconds, then) {
    if (!ac) return;
    const g = v.node.gain.gain;
    const now = ac.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (seconds > 0) g.linearRampToValueAtTime(to, now + seconds);
    else g.setValueAtTime(to, now);
    clearTimeout(v.fade);
    if (then) v.fade = setTimeout(then, Math.max(0, seconds) * 1000 + 20);
  }

  async function startVoice(opts) {
    const c = ensureContext();
    if (!c) return { ok: false, error: 'Web Audio is not available' };
    let buf;
    try { buf = await bufferFor(opts.sound); } catch (err) { return { ok: false, error: err.message || String(err) }; }
    if (opts.guard && !opts.guard()) return { ok: false, error: 'Cancelled' };
    const snd = findSound(opts.sound);
    const v = makeVoice({ ...opts, sound: snd ? snd.id : opts.sound });
    v.node.setBuffer(buf);
    v.duration = buf.duration;
    v.startedAt = performance.now();
    v.rate = clamp(opts.pitch, 0.05, 4, 1);
    try { v.node.play(); } catch (err) { removeVoice(v.handle); return { ok: false, error: err.message || String(err) }; }
    stats.started++;
    if (opts.fadeIn > 0) {
      v.node.gain.gain.setValueAtTime(0, c.currentTime);
      v.node.gain.gain.linearRampToValueAtTime(v.baseVolume, c.currentTime + opts.fadeIn);
    }
    drawPanelSoon();
    return { ok: true, handle: v.handle, sound: v.sound, bus: v.bus, spatial: v.spatial, duration: +buf.duration.toFixed(3), contextState: c.state };
  }

  // ---------- actors ----------
  function idOf(o) { return o?.userData?.sceneId || o?.uuid || ''; }
  function eachActor(fn) {
    const root = ctx.getModel?.();
    if (!root) return;
    root.traverse((o) => fn(o));
  }
  function findActor(ref) {
    if (!ref) return null;
    if (ref.isObject3D) return ref;
    let hit = null;
    eachActor((o) => { if (!hit && (idOf(o) === ref || o.name === ref || o.uuid === ref)) hit = o; });
    return hit;
  }
  function audioComponents(o) { return (o?.userData?.components || []).filter((c) => c && c.type === 'audio'); }
  function compKey(o, c) { return idOf(o) + '|' + c.id; }

  function componentOpts(o, c, extra = {}) {
    const role = c.role || 'sfx';
    return {
      sound: c.sound, spatial: c.spatial !== false && role === 'sfx', volume: c.volume ?? 1, pitch: c.pitch ?? 1,
      loop: !!c.loop, minDistance: c.minDistance ?? 1, maxDistance: c.maxDistance ?? 40, rolloff: c.rolloff ?? 1,
      bus: c.bus || (role === 'music' ? 'music' : role === 'ambient' ? 'ambient' : role === 'voice' ? 'voice' : 'sfx'),
      node: o, actorId: idOf(o), kind: 'component', ...extra,
    };
  }

  async function playComponent(o, c, extra = {}) {
    if (!o || !c || c.enabled === false || !c.sound) return { ok: false, error: !c?.sound ? 'The audio component has no sound' : 'Audio component disabled' };
    const key = compKey(o, c);
    const old = compVoices.get(key);
    if (old) removeVoice(old);
    const r = await startVoice(componentOpts(o, c, extra));
    if (r.ok) compVoices.set(key, r.handle);
    return { ...r, actorId: idOf(o), componentId: c.id };
  }
  function stopComponent(o, c, fade = 0) {
    const h = compVoices.get(compKey(o, c));
    if (!h) return false;
    const v = voices.get(h);
    if (v && fade > 0) fadeVoice(v, 0, fade, () => removeVoice(h));
    else removeVoice(h);
    return true;
  }

  // Resolve a target: a voice handle, a level track id/name, an actor id/name with audio components, or a sound id/name.
  function resolveTarget(target) {
    const t = target == null ? '' : String(target);
    if (voices.has(t)) return { kind: 'voice', voice: voices.get(t) };
    const tr = tracks.find((x) => x.id === t) || tracks.find((x) => x.name.toLowerCase() === t.toLowerCase());
    if (tr) return { kind: 'track', track: tr };
    const actor = findActor(t);
    if (actor && audioComponents(actor).length) return { kind: 'actor', actor, comps: audioComponents(actor) };
    const snd = findSound(t);
    if (snd) return { kind: 'sound', sound: snd };
    if (actor) return { kind: 'actor', actor, comps: [] };
    return null;
  }

  async function play(target, opts = {}) {
    unlock();
    if (target == null || target === '') {
      const sel = ctx.getSelected?.();
      if (sel && audioComponents(sel).length) target = idOf(sel);
      else return { ok: false, error: 'Give a sound, actor, or level track to play' };
    }
    const hit = resolveTarget(target);
    if (!hit) return { ok: false, error: 'Nothing called "' + target + '" to play' };
    if (hit.kind === 'voice') return { ok: true, handle: hit.voice.handle, already: true };
    if (hit.kind === 'track') return playTrack(hit.track, { editor: true });
    if (hit.kind === 'actor') {
      if (!hit.comps.length) return { ok: false, error: (hit.actor.name || 'That actor') + ' has no audio component' };
      const out = [];
      for (const c of hit.comps) out.push(await playComponent(hit.actor, c, opts.volume != null ? { volume: clamp(opts.volume, 0, 4, 1) } : {}));
      return { ok: out.some((r) => r.ok), actorId: idOf(hit.actor), results: out, handle: out.find((r) => r.ok)?.handle || null };
    }
    const host = opts.actor ? findActor(opts.actor) : null;
    return startVoice({
      sound: hit.sound.id, spatial: !!opts.spatial && !!host, node: host,
      volume: opts.volume ?? 1, pitch: opts.pitch ?? 1, loop: !!opts.loop,
      bus: opts.bus || (hit.sound.kind === 'music' ? 'music' : hit.sound.kind === 'ambient' ? 'ambient' : 'sfx'),
      minDistance: opts.minDistance, maxDistance: opts.maxDistance, rolloff: opts.rolloff, kind: 'oneshot',
    });
  }

  function stop(target, opts = {}) {
    const fade = clamp(opts.fade, 0, 30, 0);
    if (target == null || target === '' || target === 'all') { const n = stopAll(fade); return { ok: true, stopped: n }; }
    const hit = resolveTarget(target);
    if (!hit) return { ok: false, error: 'Nothing called "' + target + '" to stop' };
    let n = 0;
    const stopHandle = (h) => { const v = voices.get(h); if (!v) return; if (fade > 0) fadeVoice(v, 0, fade, () => removeVoice(h)); else removeVoice(h); n++; };
    if (hit.kind === 'voice') stopHandle(hit.voice.handle);
    else if (hit.kind === 'track') { if (stopTrack(hit.track, fade || undefined)) n++; }
    else if (hit.kind === 'actor') { for (const c of hit.comps) if (stopComponent(hit.actor, c, fade)) n++; }
    else if (hit.kind === 'sound') for (const v of [...voices.values()]) if (v.sound === hit.sound.id) stopHandle(v.handle);
    drawPanelSoon();
    return { ok: true, stopped: n };
  }

  function setVolume(target, volume) {
    const vol = clamp(volume, 0, 4, 1);
    if (AUDIO_BUSES.includes(String(target || '').toLowerCase())) return setMixer(String(target).toLowerCase(), { volume: Math.min(1, vol) });
    const hit = resolveTarget(target);
    if (!hit) return { ok: false, error: 'Nothing called "' + target + '"' };
    let n = 0;
    const apply = (h) => { const v = voices.get(h); if (!v) return; v.baseVolume = vol; v.node.setVolume(vol); n++; };
    if (hit.kind === 'voice') apply(hit.voice.handle);
    else if (hit.kind === 'track') { hit.track.volume = Math.min(2, vol); const h = trackVoices.get(hit.track.id); if (h) apply(h); drawPanel(); }
    else if (hit.kind === 'actor') {
      for (const c of hit.comps) { c.volume = Math.min(2, vol); const h = compVoices.get(compKey(hit.actor, c)); if (h) apply(h); }
    } else if (hit.kind === 'sound') for (const v of voices.values()) if (v.sound === hit.sound.id) apply(v.handle);
    return { ok: true, target: String(target), volume: vol, updated: n };
  }

  function stopAll(fade = 0) {
    let n = 0;
    for (const v of [...voices.values()]) {
      n++;
      if (fade > 0) fadeVoice(v, 0, fade, () => removeVoice(v.handle));
      else removeVoice(v.handle);
    }
    if (!fade) { compVoices.clear(); trackVoices.clear(); preview = null; }
    drawPanelSoon();
    return n;
  }

  // ---------- level tracks ----------
  async function playTrack(tr, opts = {}) {
    const old = trackVoices.get(tr.id);
    if (old && voices.get(old)) return { ok: true, handle: old, trackId: tr.id, already: true };
    const r = await startVoice({
      sound: tr.sound, spatial: false, volume: tr.volume, loop: tr.loop, bus: tr.kind === 'music' ? 'music' : 'ambient',
      fadeIn: opts.fadeIn ?? tr.fadeIn, kind: 'track', guard: () => opts.editor === true || playing,
    });
    if (r.ok) trackVoices.set(tr.id, r.handle);
    return { ...r, trackId: tr.id };
  }
  function stopTrack(tr, fade) {
    const h = trackVoices.get(tr.id);
    const v = h && voices.get(h);
    if (!v) return false;
    const f = fade ?? tr.fadeOut;
    if (f > 0) fadeVoice(v, 0, f, () => removeVoice(h));
    else removeVoice(h);
    trackVoices.delete(tr.id);
    return true;
  }

  // ---------- Play Mode ----------
  function isPlaying() {
    if (document.body?.dataset?.meshforgePlaying === '1') return true;
    return !!document.getElementById('playBtn')?.classList.contains('on');
  }
  function enterPlay() {
    playing = true;
    unlock();
    stepClock = 0; firstStep = true;
    eachActor((o) => {
      for (const c of audioComponents(o)) if (c.autoplay !== false && c.enabled !== false && c.sound) void playComponent(o, c, { guard: () => playing });
    });
    for (const tr of tracks) if (tr.autoplay) void playTrack(tr);
    logCue('play.started');
  }
  function leavePlay() {
    playing = false;
    // Stop everything cleanly: a short fade avoids clicks, then every voice is released.
    for (const v of [...voices.values()]) {
      const trId = [...trackVoices.entries()].find(([, h]) => h === v.handle)?.[0];
      const f = trId ? Math.min(tracks.find((x) => x.id === trId)?.fadeOut ?? 0.3, 0.6) : 0.08;
      fadeVoice(v, 0, f, () => removeVoice(v.handle));
    }
    logCue('play.stopped');
  }
  function logCue(name, data) {
    cueLog.push({ name, data: data || null, t: +(performance.now() / 1000).toFixed(2) });
    if (cueLog.length > 60) cueLog.shift();
  }

  function cueFootstep(who) {
    if (!cues.footsteps) return;
    stats.footsteps++;
    logCue('footstep', { who });
    void startVoice({ sound: cues.footstepSound, spatial: false, volume: cues.footstepVolume * (0.9 + Math.random() * 0.2), pitch: 0.94 + Math.random() * 0.12, bus: 'sfx', kind: 'cue' });
  }
  function cuePickup(who) {
    if (!cues.pickup || !playing) return;
    const now = performance.now();
    if (now - lastPickupAt < 250) return;
    lastPickupAt = now;
    stats.pickups++;
    logCue('pickup', { who });
    void startVoice({ sound: cues.pickupSound, spatial: false, volume: cues.pickupVolume, bus: 'sfx', kind: 'cue' });
  }

  // Footsteps follow the character walk animation state exposed by characterBodies.
  function stepFootsteps(dt) {
    const bodies = window.MeshForge?.characterBodies?.info?.() || [];
    const walking = bodies.filter((b) => b.state === 'walk');
    if (!walking.length) { stepClock = 0; firstStep = true; return; }
    const speed = Math.max(...walking.map((b) => b.speed || 1));
    const interval = cues.footstepInterval * Math.min(1.6, Math.max(0.6, 1.45 / Math.max(0.3, speed)));
    if (firstStep) { firstStep = false; stepClock = interval; }
    stepClock += dt;
    if (stepClock >= interval) { stepClock -= interval; cueFootstep(walking[0].id); }
  }

  // Pickup: E (interact) in Play Mode, the same input that plays the character pickup clip.
  addEventListener('keydown', (e) => {
    if (!playing || e.repeat || String(e.key).toLowerCase() !== 'e') return;
    if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
    cuePickup('key');
  }, true);
  try {
    ctx.world?.onEvent?.((ev) => {
      if (ev.name === 'interact.pressed') cuePickup(ev.data?.id || 'interact');
    });
  } catch { /* runtime events are optional */ }

  // Script commands (api.playSound / api.stopSound / api.setSoundVolume) and api.emit('sound:play', ...).
  function handleScriptAudio(cmd, actorId) {
    // Scripts only run in Play Mode. Check the live flag too, because onStart can run before the next frame.
    if (!cmd || !(playing || isPlaying())) return false;
    if (cmd.op === 'playSound') { void scriptPlay(cmd, actorId); return true; }
    if (cmd.op === 'stopSound') { stop(cmd.target || actorId, { fade: cmd.fade }); return true; }
    if (cmd.op === 'setSoundVolume') { setVolume(cmd.target || actorId, cmd.volume); return true; }
    if (cmd.op === 'emit' && /^sound[:.]/i.test(cmd.name || '')) {
      const what = String(cmd.name).slice(6).toLowerCase();
      const d = cmd.data && typeof cmd.data === 'object' ? cmd.data : { sound: cmd.data };
      if (what === 'play') void scriptPlay({ ...d, target: d.target ?? d.sound }, actorId);
      else if (what === 'stop') stop(d.target ?? d.sound ?? actorId, { fade: d.fade });
      else if (what === 'volume' || what === 'setvolume') setVolume(d.target ?? d.sound ?? actorId, d.volume);
      return true;
    }
    return false;
  }
  async function scriptPlay(cmd, actorId) {
    const target = cmd.target ?? cmd.sound;
    if (target) return play(target, cmd);
    return play(actorId, cmd);
  }

  // ---------- frame ----------
  let lastT = performance.now();
  function frame() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    const p = isPlaying();
    if (p && !playing) enterPlay();
    else if (!p && playing) leavePlay();
    if (playing) stepFootsteps(dt);
    for (const [key, h] of [...compVoices]) {
      const actorId = key.split('|')[0];
      if (!findActor(actorId)) removeVoice(h);
    }
    if (ac) {
      // Safety net for finished one-shots (wall clock, generous margin).
      for (const v of [...voices.values()]) {
        if (v.node.getLoop() || !v.duration) continue;
        if ((performance.now() - v.startedAt) / 1000 > v.duration / (v.rate || 1) + 0.5) removeVoice(v.handle);
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- preview (Content Browser) ----------
  async function previewSound(id) {
    unlock();
    stopPreview();
    const snd = findSound(id);
    if (!snd) return { ok: false, error: 'No sound "' + id + '"' };
    const r = await startVoice({ sound: snd.id, spatial: false, volume: 1, loop: false, bus: snd.kind === 'music' ? 'music' : snd.kind === 'ambient' ? 'ambient' : 'sfx', kind: 'preview' });
    if (r.ok) preview = { id: snd.id, handle: r.handle };
    drawPanelSoon();
    return { ...r, preview: snd.id };
  }
  function stopPreview() {
    if (preview) removeVoice(preview.handle);
    preview = null;
    drawPanelSoon();
    return { ok: true };
  }

  // ---------- mixer / tracks / cues setters ----------
  function setMixer(bus, patch = {}) {
    const b = String(bus || '').toLowerCase();
    if (!AUDIO_BUSES.includes(b)) return { ok: false, error: 'Unknown bus. Use master, music, sfx, ambient, or voice.' };
    if (patch.volume != null) mixer[b].volume = clamp(patch.volume, 0, 1, mixer[b].volume);
    if (patch.mute != null) mixer[b].mute = !!patch.mute;
    applyMixer();
    drawPanel();
    return { ok: true, bus: b, ...mixer[b], mixer: clone(mixer) };
  }
  function addTrack(spec = {}) {
    const tr = normaliseTrack({ ...spec, id: undefined });
    tracks.push(tr);
    if (playing && tr.autoplay) void playTrack(tr);
    drawPanel();
    return { ok: true, track: clone(tr), tracks: clone(tracks) };
  }
  function updateTrack(id, patch = {}) {
    const i = tracks.findIndex((t) => t.id === id || t.name === id);
    if (i < 0) return { ok: false, error: 'No level track ' + id };
    tracks[i] = normaliseTrack({ ...tracks[i], ...patch, id: tracks[i].id });
    const h = trackVoices.get(tracks[i].id);
    const v = h && voices.get(h);
    if (v) { v.baseVolume = tracks[i].volume; v.node.setVolume(tracks[i].volume); v.node.setLoop(tracks[i].loop); }
    drawPanel();
    return { ok: true, track: clone(tracks[i]) };
  }
  function removeTrack(id) {
    const tr = tracks.find((t) => t.id === id || t.name === id);
    if (!tr) return { ok: false, error: 'No level track ' + id };
    stopTrack(tr, 0);
    tracks = tracks.filter((t) => t !== tr);
    drawPanel();
    return { ok: true, removed: tr.id };
  }
  function setCues(patch = {}) { cues = normaliseCues({ ...cues, ...patch }); drawPanel(); return { ok: true, cues: clone(cues) }; }

  // Add an audio actor (small marker sphere) with an audio component, e.g. from a Content Browser sound.
  function addAudioActor(soundRef, opts = {}) {
    const snd = findSound(soundRef);
    if (!snd) return { ok: false, error: 'No sound "' + soundRef + '"' };
    const role = opts.role || (snd.kind === 'music' ? 'music' : snd.kind === 'ambient' ? 'ambient' : 'sfx');
    const made = window.MeshForge?.actions?.placePrimitive?.({ kind: 'sphere', name: opts.name || snd.name + (role === 'sfx' ? ' Sound' : role === 'music' ? ' Music' : ' Ambience'), position: opts.position || ctx.viewCenter?.() || [0, 0, 0], scale: 0.3, color: role === 'music' ? '#7f8fd6' : role === 'ambient' ? '#6fb0a0' : '#d6b36f' });
    if (!made?.ok) return { ok: false, error: made?.error || 'Could not place the audio actor' };
    const comp = { type: 'audio', sound: snd.id, role, spatial: role === 'sfx', loop: role !== 'sfx', autoplay: true, bus: role === 'music' ? 'music' : role === 'ambient' ? 'ambient' : 'sfx' };
    const added = window.MeshForge?.actions?.addComponent?.(made.id, comp);
    if (!added?.ok) return { ok: false, error: added?.error || 'Could not add the audio component', actorId: made.id };
    status('Placed audio actor ' + made.name + ' with ' + snd.name);
    return { ok: true, actorId: made.id, name: made.name, component: added.component };
  }
  function attachToSelected(soundRef) {
    const sel = ctx.getSelected?.();
    if (!sel) { status('Select an actor first, then attach the sound'); return { ok: false, error: 'Select an actor first' }; }
    const snd = findSound(soundRef);
    if (!snd) return { ok: false, error: 'No sound "' + soundRef + '"' };
    const id = idOf(sel);
    const have = audioComponents(sel)[0];
    const r = have ? window.MeshForge.actions.setComponent(id, have.id, { sound: snd.id }) : window.MeshForge.actions.addComponent(id, { type: 'audio', sound: snd.id });
    status(r?.ok ? 'Attached ' + snd.name + ' to ' + (sel.name || id) : (r?.error || 'Could not attach the sound'));
    return r;
  }

  // ---------- project save / load ----------
  function projectFiles() {
    const data = { version: 1, mixer: clone(mixer), tracks: clone(tracks), cues: clone(cues) };
    return [{ name: 'audio.json', data: new TextEncoder().encode(JSON.stringify(data, null, 2)) }];
  }
  function loadProjectFiles(files) {
    stopAll(0);
    mixer = defaultMixer(); tracks = []; cues = defaultCues();
    const raw = files?.['audio.json'];
    if (raw) {
      try {
        const d = JSON.parse(new TextDecoder().decode(raw));
        mixer = normaliseMixer(d.mixer);
        tracks = Array.isArray(d.tracks) ? d.tracks.map((t) => normaliseTrack(t)) : [];
        cues = normaliseCues(d.cues);
      } catch (err) { console.warn('Audio data not loaded', err); }
    }
    buffers.clear();
    applyMixer();
    drawPanel();
  }
  function newProject() { stopAll(0); mixer = defaultMixer(); tracks = []; cues = defaultCues(); buffers.clear(); applyMixer(); drawPanel(); }

  // ---------- UI: Audio panel ----------
  const panel = document.createElement('div');
  panel.id = 'audioPanel';
  panel.hidden = true;
  document.body.appendChild(panel);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let panelTab = 'mixer';

  function soundOptions(selected) {
    return '<option value="">(none)</option>' + listSounds().map((s) => '<option value="' + esc(s.id) + '"' + (s.id === selected ? ' selected' : '') + '>' + esc(s.name) + (s.builtin ? ' (built-in)' : '') + '</option>').join('');
  }

  function drawPanel() {
    if (panel.hidden) return;
    const sounds = listSounds();
    const active = [...voices.values()];
    panel.innerHTML = '<div class="au-head"><img class="ethri-logo au-logo" data-ethri-logo="audio" src="assets/ethri-logos/ui/audio-systems-logo.png" alt="" aria-hidden="true"><b>Audio</b>'
      + '<span class="au-state" id="auCtxState">' + (ac ? (ac.state === 'running' ? 'Audio ready' : 'Click anywhere to enable audio') : 'Audio starts on first click') + '</span>'
      + '<span class="grow"></span><button type="button" class="btn" id="auStopAll">Stop all</button><button type="button" class="btn" id="auClose" title="Close">\u2715</button></div>'
      + '<div class="au-tabs">' + [['mixer', 'Mixer'], ['tracks', 'Level Tracks'], ['sounds', 'Sounds'], ['cues', 'Play Cues']].map(([k, l]) => '<button type="button" class="au-tab' + (panelTab === k ? ' on' : '') + '" data-tab="' + k + '">' + l + '</button>').join('') + '</div>'
      + '<div class="au-body">' + (panelTab === 'mixer' ? mixerHtml(active) : panelTab === 'tracks' ? tracksHtml() : panelTab === 'sounds' ? soundsHtml(sounds) : cuesHtml()) + '</div>';
    panel.querySelector('#auClose').onclick = () => togglePanel(false);
    panel.querySelector('#auStopAll').onclick = () => { stopAll(0.05); };
    panel.querySelectorAll('.au-tab').forEach((b) => { b.onclick = () => { panelTab = b.dataset.tab; drawPanel(); }; });
    panel.querySelectorAll('[data-bus-vol]').forEach((r) => { r.oninput = () => { setMixer(r.dataset.busVol, { volume: +r.value }); const lab = panel.querySelector('[data-bus-val="' + r.dataset.busVol + '"]'); if (lab) lab.textContent = Math.round(+r.value * 100) + '%'; }; });
    panel.querySelectorAll('[data-bus-mute]').forEach((b) => { b.onclick = () => setMixer(b.dataset.busMute, { mute: !mixer[b.dataset.busMute].mute }); });
    panel.querySelector('#auAddMusic')?.addEventListener('click', () => addTrack({ kind: 'music' }));
    panel.querySelector('#auAddAmbient')?.addEventListener('click', () => addTrack({ kind: 'ambient' }));
    panel.querySelectorAll('[data-track]').forEach((row) => {
      const id = row.dataset.track;
      row.querySelectorAll('[data-tf]').forEach((inp) => {
        inp.onchange = () => { const k = inp.dataset.tf; const v = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' || inp.type === 'range' ? +inp.value : inp.value); updateTrack(id, { [k]: v }); };
      });
      row.querySelector('[data-tplay]').onclick = () => {
        const tr = tracks.find((t) => t.id === id);
        if (tr) { unlock(); void startVoice({ sound: tr.sound, spatial: false, volume: tr.volume, loop: tr.loop, bus: tr.kind === 'music' ? 'music' : 'ambient', fadeIn: tr.fadeIn, kind: 'track' }).then((r) => { if (r.ok) trackVoices.set(tr.id, r.handle); drawPanel(); }); }
      };
      row.querySelector('[data-tstop]').onclick = () => { const tr = tracks.find((t) => t.id === id); if (tr) stopTrack(tr); drawPanelSoon(); };
      row.querySelector('[data-tdel]').onclick = () => removeTrack(id);
    });
    panel.querySelectorAll('[data-splay]').forEach((b) => { b.onclick = () => previewSound(b.dataset.splay); });
    panel.querySelectorAll('[data-sstop]').forEach((b) => { b.onclick = () => stopPreview(); });
    panel.querySelectorAll('[data-splace]').forEach((b) => { b.onclick = () => addAudioActor(b.dataset.splace); });
    panel.querySelector('#auImport')?.addEventListener('click', () => importPicker());
    panel.querySelectorAll('[data-cue]').forEach((inp) => {
      inp.onchange = () => { const k = inp.dataset.cue; setCues({ [k]: inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' ? +inp.value : inp.value) }); };
    });
    panel.querySelector('#auTestStep')?.addEventListener('click', () => { unlock(); void startVoice({ sound: cues.footstepSound, volume: cues.footstepVolume, bus: 'sfx', kind: 'preview' }); });
    panel.querySelector('#auTestPickup')?.addEventListener('click', () => { unlock(); void startVoice({ sound: cues.pickupSound, volume: cues.pickupVolume, bus: 'sfx', kind: 'preview' }); });
  }
  let drawTimer = 0;
  function drawPanelSoon() { if (panel.hidden) return; clearTimeout(drawTimer); drawTimer = setTimeout(() => drawPanel(), 150); }

  function mixerHtml(active) {
    return '<div class="au-mixer">' + AUDIO_BUSES.map((b) => {
      const m = mixer[b];
      return '<div class="au-bus' + (b === 'master' ? ' au-master' : '') + '" data-bus="' + b + '"><div class="au-bus-name">' + BUS_LABELS[b] + '</div>'
        + '<input type="range" min="0" max="1" step="0.01" value="' + m.volume + '" data-bus-vol="' + b + '" aria-label="' + BUS_LABELS[b] + ' volume">'
        + '<div class="au-bus-val" data-bus-val="' + b + '">' + Math.round(m.volume * 100) + '%</div>'
        + '<button type="button" class="btn au-mute' + (m.mute ? ' on' : '') + '" data-bus-mute="' + b + '" aria-pressed="' + m.mute + '">' + (m.mute ? 'Muted' : 'Mute') + '</button></div>';
    }).join('') + '</div>'
      + '<div class="hint0">Bus volume and mute are saved with the project. Music and Ambient level tracks play through their own bus; audio components choose a bus in the Actor panel.</div>'
      + '<div class="au-sub">Playing now (' + active.length + ')</div>'
      + (active.length ? '<ul class="au-voices">' + active.map((v) => '<li>' + esc(findSound(v.sound)?.name || v.sound) + ' <span class="hint0">' + esc(v.kind) + ' \u00b7 ' + BUS_LABELS[v.bus] + (v.spatial ? ' \u00b7 3D' : '') + '</span></li>').join('') + '</ul>' : '<div class="hint0">Nothing is playing.</div>');
  }
  function tracksHtml() {
    return '<div class="row au-row"><button type="button" class="btn" id="auAddMusic">+ Music track</button><button type="button" class="btn" id="auAddAmbient">+ Ambient track</button></div>'
      + '<div class="hint0">Level tracks play across the whole level (2D). Autoplay tracks start when Play starts and fade out when Play stops.</div>'
      + (tracks.length ? tracks.map((t) => '<div class="au-track" data-track="' + esc(t.id) + '"><div class="row"><input class="txt au-tname" data-tf="name" value="' + esc(t.name) + '"><select data-tf="kind"><option value="music"' + (t.kind === 'music' ? ' selected' : '') + '>Music</option><option value="ambient"' + (t.kind === 'ambient' ? ' selected' : '') + '>Ambient</option></select>'
        + '<button type="button" class="btn" data-tplay title="Play this track">\u25b6</button><button type="button" class="btn" data-tstop title="Stop (fade out)">\u25a0</button><button type="button" class="btn" data-tdel title="Remove track">\u2715</button></div>'
        + '<div class="row"><span>Sound</span><select data-tf="sound">' + soundOptions(t.sound) + '</select></div>'
        + '<div class="row"><span>Volume</span><input type="range" min="0" max="2" step="0.01" data-tf="volume" value="' + t.volume + '"><b>' + Math.round(t.volume * 100) + '%</b></div>'
        + '<div class="row"><span>Fade in (s)</span><input type="number" min="0" max="30" step="0.1" data-tf="fadeIn" value="' + t.fadeIn + '"><span>Fade out (s)</span><input type="number" min="0" max="30" step="0.1" data-tf="fadeOut" value="' + t.fadeOut + '"></div>'
        + '<div class="row"><label class="chk"><input type="checkbox" data-tf="loop"' + (t.loop ? ' checked' : '') + '> Loop</label><label class="chk"><input type="checkbox" data-tf="autoplay"' + (t.autoplay ? ' checked' : '') + '> Autoplay on Play</label>'
        + '<span class="au-tstate hint0">' + (trackVoices.has(t.id) ? 'playing' : 'stopped') + '</span></div></div>').join('')
        : '<div class="hint0">No level tracks yet.</div>');
  }
  function soundsHtml(sounds) {
    return '<div class="row au-row"><button type="button" class="btn" id="auImport">Import audio\u2026</button><span class="hint0">WAV, MP3, OGG. Imported sounds are stored in the Content Browser and saved with the project.</span></div>'
      + '<table class="au-sounds"><tbody>' + sounds.map((s) => '<tr data-sound="' + esc(s.id) + '"><td>' + esc(s.name) + '</td><td class="hint0">' + (s.builtin ? 'built-in' : esc(s.fileName || 'imported')) + (s.duration ? ' \u00b7 ' + s.duration + 's' : '') + '</td>'
        + '<td><button type="button" class="btn" data-splay="' + esc(s.id) + '">\u25b6 Play</button> <button type="button" class="btn" data-sstop="' + esc(s.id) + '">\u25a0 Stop</button> <button type="button" class="btn" data-splace="' + esc(s.id) + '">Place in level</button></td></tr>').join('') + '</tbody></table>'
      + (preview ? '<div class="hint0" id="auPreviewState">Previewing ' + esc(findSound(preview.id)?.name || preview.id) + '</div>' : '');
  }
  function cuesHtml() {
    return '<label class="chk"><input type="checkbox" data-cue="footsteps"' + (cues.footsteps ? ' checked' : '') + '> Footsteps while the character walk animation plays</label>'
      + '<div class="row"><span>Footstep sound</span><select data-cue="footstepSound">' + soundOptions(cues.footstepSound) + '</select><button type="button" class="btn" id="auTestStep">Test</button></div>'
      + '<div class="row"><span>Footstep volume</span><input type="number" min="0" max="2" step="0.05" data-cue="footstepVolume" value="' + cues.footstepVolume + '"><span>Step interval (s)</span><input type="number" min="0.15" max="2" step="0.01" data-cue="footstepInterval" value="' + cues.footstepInterval + '"></div>'
      + '<label class="chk"><input type="checkbox" data-cue="pickup"' + (cues.pickup ? ' checked' : '') + '> Pickup sound when the character interacts (E)</label>'
      + '<div class="row"><span>Pickup sound</span><select data-cue="pickupSound">' + soundOptions(cues.pickupSound) + '</select><button type="button" class="btn" id="auTestPickup">Test</button></div>'
      + '<div class="hint0">Scripts and blueprints: <code>api.playSound(sound)</code>, <code>api.stopSound(target)</code>, <code>api.setSoundVolume(target, volume)</code>. Agents: <code>MeshForge.actions.audioPlay</code>, <code>audioStop</code>, <code>audioSetVolume</code>.</div>';
  }
  function togglePanel(on) {
    panel.hidden = on == null ? !panel.hidden : !on;
    document.getElementById('audioBtn')?.classList.toggle('on', !panel.hidden);
    drawPanel();
    return { ok: true, open: !panel.hidden };
  }
  function importPicker() {
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true; input.accept = '.wav,.mp3,.ogg,.oga,.m4a,.flac,.opus,audio/*';
    input.onchange = async () => { for (const f of input.files) await cb()?.importIntoBrowser?.(f, 'content'); drawPanel(); };
    input.click();
  }

  // Button in the Content Browser header.
  function mountButton() {
    const head = document.querySelector('#contentDock .cb-head');
    if (!head || document.getElementById('audioBtn')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'audioBtn'; b.className = 'cb-audiobtn'; b.title = 'Audio: mixer, level tracks, sounds and Play cues';
    b.innerHTML = '<img class="ethri-logo ethri-logo-btn" data-ethri-logo="audio" src="assets/ethri-logos/ui/audio-systems-logo.png" alt="" aria-hidden="true"><span>Audio</span>';
    b.onclick = () => togglePanel();
    const save = head.querySelector('.cb-savelevel');
    if (save) head.insertBefore(b, save); else head.appendChild(b);
  }
  mountButton();
  cb()?.ready?.then?.(() => mountButton());

  // ---------- audio component fields in the Actor panel ----------
  function decorateComponents() {
    const host = document.querySelector('#compSec');
    if (!host) return;
    const sel = ctx.getSelected?.();
    if (!sel) return;
    for (const c of audioComponents(sel)) {
      const row = host.querySelector('.comp-row[data-id="' + CSS.escape(c.id) + '"]');
      if (!row || row.querySelector('.au-comp')) continue;
      const box = document.createElement('div');
      box.className = 'au-comp';
      const id = esc(c.id);
      const num = (f, label, v, step = 0.1, min = 0, max = 1000) => '<div class="row"><span>' + label + '</span><input type="number" step="' + step + '" min="' + min + '" max="' + max + '" data-af="' + f + '" value="' + esc(v) + '"></div>';
      const chk = (f, label, on) => '<label class="chk"><input type="checkbox" data-af="' + f + '"' + (on ? ' checked' : '') + '> ' + label + '</label>';
      const role = c.role || 'sfx';
      box.innerHTML = '<div class="row"><span>Sound</span><select data-af="sound">' + soundOptions(c.sound || '') + '</select></div>'
        + '<div class="row"><span>Role</span><select data-af="role">' + ['sfx', 'ambient', 'music', 'voice'].map((r) => '<option value="' + r + '"' + (role === r ? ' selected' : '') + '>' + r + '</option>').join('') + '</select>'
        + '<span>Bus</span><select data-af="bus">' + ['sfx', 'music', 'ambient', 'voice'].map((r) => '<option value="' + r + '"' + ((c.bus || 'sfx') === r ? ' selected' : '') + '>' + BUS_LABELS[r] + '</option>').join('') + '</select></div>'
        + num('volume', 'Volume', c.volume ?? 1, 0.05, 0, 2) + num('pitch', 'Pitch', c.pitch ?? 1, 0.05, 0.05, 4)
        + '<div class="row">' + chk('loop', 'Loop', !!c.loop) + chk('autoplay', 'Autoplay on Play', c.autoplay !== false) + chk('spatial', '3D positional', c.spatial !== false && role === 'sfx') + '</div>'
        + num('minDistance', 'Min distance', c.minDistance ?? 1, 0.1) + num('maxDistance', 'Max distance', c.maxDistance ?? 40, 1) + num('rolloff', 'Falloff', c.rolloff ?? 1, 0.1, 0, 10)
        + '<div class="row"><button type="button" class="btn" data-aplay="' + id + '">\u25b6 Play</button><button type="button" class="btn" data-astop="' + id + '">\u25a0 Stop</button><span class="hint0 au-cstate">' + (compVoices.has(compKey(sel, c)) ? 'playing' : 'stopped') + '</span></div>';
      row.appendChild(box);
      box.querySelectorAll('[data-af]').forEach((inp) => {
        inp.onchange = () => {
          const f = inp.dataset.af;
          const v = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' ? +inp.value : inp.value);
          const patch = { [f]: v };
          if (f === 'role') { patch.spatial = v === 'sfx'; patch.bus = v; if (v !== 'sfx') patch.loop = true; }
          window.MeshForge.actions.setComponent(idOf(sel), c.id, patch);
        };
      });
      box.querySelector('[data-aplay]').onclick = () => { unlock(); void playComponent(sel, audioComponents(sel).find((x) => x.id === c.id) || c).then(() => { const s = box.querySelector('.au-cstate'); if (s) s.textContent = compVoices.has(compKey(sel, c)) ? 'playing' : 'stopped'; }); };
      box.querySelector('[data-astop]').onclick = () => { stopComponent(sel, c, 0.05); const s = box.querySelector('.au-cstate'); if (s) s.textContent = 'stopped'; };
    }
  }
  const mo = new MutationObserver(() => decorateComponents());
  mo.observe(document.body, { childList: true, subtree: true });
  decorateComponents();

  // ---------- public API ----------
  const api = {
    list: () => ({ ok: true, sounds: listSounds(), tracks: clone(tracks), mixer: clone(mixer), cues: clone(cues) }),
    sounds: listSounds,
    play: (target, opts) => play(target, opts || {}),
    stop: (target, opts) => stop(target, opts || {}),
    setVolume: (target, volume) => setVolume(target, volume),
    mixer: () => ({ ok: true, mixer: clone(mixer) }),
    setMixer,
    tracks: () => clone(tracks),
    addTrack, updateTrack, removeTrack,
    playTrack: (id) => { const tr = tracks.find((t) => t.id === id || t.name === id); return tr ? playTrack(tr, { editor: true }) : Promise.resolve({ ok: false, error: 'No level track ' + id }); },
    stopTrack: (id) => { const tr = tracks.find((t) => t.id === id || t.name === id); return tr ? { ok: true, stopped: stopTrack(tr) } : { ok: false, error: 'No level track ' + id }; },
    cues: () => clone(cues),
    setCues,
    preview: previewSound,
    stopPreview,
    addAudioActor,
    attachToSelected,
    projectFiles, loadProjectFiles, newProject,
    handleScriptAudio,
    togglePanel,  // v29: opened from a Content Browser Audio System asset
    state: () => ({
      contextState: ac ? ac.state : 'none', unlocked, playing,
      voices: [...voices.values()].map((v) => ({ handle: v.handle, sound: v.sound, kind: v.kind, bus: v.bus, spatial: v.spatial, actorId: v.actorId, playing: !!v.node.isPlaying, volume: +v.node.getVolume().toFixed(3), pitch: +v.node.getPlaybackRate().toFixed(3), loop: !!v.node.getLoop(),
        panner: v.spatial ? { distanceModel: v.node.panner.distanceModel, refDistance: v.node.getRefDistance(), maxDistance: v.node.getMaxDistance(), rolloff: v.node.getRolloffFactor() } : null })),
      preview: preview ? preview.id : null,
      components: [...compVoices.keys()],
      tracks: tracks.map((t) => ({ ...clone(t), playing: trackVoices.has(t.id) && !!voices.get(trackVoices.get(t.id)) })),
      mixer: clone(mixer), cues: clone(cues),
      busGain: ac ? Object.fromEntries(AUDIO_BUSES.map((b) => [b, +buses[b].gain.value.toFixed(3)])) : null,
      stats: { ...stats, errors: stats.errors.slice() },
      cueLog: cueLog.slice(),
    }),
  };
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.audio = api;
  return api;
}
