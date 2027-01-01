// Control & Controller Systems (v25) — thin browser frontend over Python /api/controls/*.
// Original MIT code. Captures keyboard/mouse, Phone/Touch virtual controller, and Gamepad API;
// syncs profiles, bindings, and settings with the backend Python API and saves to controls.json in .mfproj.

const DEFAULT_ACTIONS = [
  { id: 'move_forward', label: 'Move Forward', kind: 'axis_pos', group: 'Movement' },
  { id: 'move_back', label: 'Move Back', kind: 'axis_neg', group: 'Movement' },
  { id: 'move_left', label: 'Move Left', kind: 'axis_neg', group: 'Movement' },
  { id: 'move_right', label: 'Move Right', kind: 'axis_pos', group: 'Movement' },
  { id: 'look_x', label: 'Look Horizontal', kind: 'axis', group: 'Camera' },
  { id: 'look_y', label: 'Look Vertical', kind: 'axis', group: 'Camera' },
  { id: 'jump', label: 'Jump', kind: 'button', group: 'Actions' },
  { id: 'sprint', label: 'Sprint', kind: 'button', group: 'Actions' },
  { id: 'interact', label: 'Interact', kind: 'button', group: 'Actions' },
  { id: 'toggle_view', label: 'Toggle View', kind: 'button', group: 'Camera' },
  { id: 'chat', label: 'Chat', kind: 'button', group: 'System' },
  { id: 'stop', label: 'Pause / Stop', kind: 'button', group: 'System' },
];

const DEFAULT_PROFILES = {
  pc: {
    id: 'pc', name: 'PC (Keyboard + Mouse)', kind: 'pc', builtin: true,
    bindings: {
      move_forward: ['w', 'arrowup'], move_back: ['s', 'arrowdown'],
      move_left: ['a', 'arrowleft'], move_right: ['d', 'arrowright'],
      look_x: ['mouse_x'], look_y: ['mouse_y'],
      jump: [' '], sprint: ['shift'], interact: ['e'],
      toggle_view: ['v'], chat: ['enter'], stop: ['escape'],
    },
  },
  phone: {
    id: 'phone', name: 'Phone / Touch', kind: 'phone', builtin: true,
    bindings: {
      move_forward: ['stick_left_up'], move_back: ['stick_left_down'],
      move_left: ['stick_left_left'], move_right: ['stick_left_right'],
      look_x: ['touch_look_x'], look_y: ['touch_look_y'],
      jump: ['touch_btn_jump'], sprint: ['touch_btn_sprint'], interact: ['touch_btn_interact'],
      toggle_view: ['touch_btn_view'], chat: ['touch_btn_chat'], stop: ['touch_btn_stop'],
    },
  },
  gamepad: {
    id: 'gamepad', name: 'Gamepad (Controller)', kind: 'gamepad', builtin: true,
    bindings: {
      move_forward: ['axis_1_neg'], move_back: ['axis_1_pos'],
      move_left: ['axis_0_neg'], move_right: ['axis_0_pos'],
      look_x: ['axis_2'], look_y: ['axis_3'],
      jump: ['btn_0'], sprint: ['btn_7', 'btn_5'], interact: ['btn_1', 'btn_2'],
      toggle_view: ['btn_3'], chat: ['btn_8'], stop: ['btn_9'],
    },
  },
};

const DEFAULT_SETTINGS = {
  autoDetect: true,
  deadzone: 0.18,
  sensitivity: 1.0,
  invertY: false,
  touchScale: 1.0,
  touchOpacity: 0.85,
  showTouchPreview: false,
};

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function normKey(k) {
  const s = String(k ?? '');
  if (s === ' ') return ' ';
  const low = s.trim().toLowerCase();
  return (low === 'space' || low === 'spacebar') ? ' ' : low;
}

function formatToken(tok) {
  if (tok === ' ') return 'Space';
  return String(tok || '');
}

async function apiPost(path, body) {
  try {
    const res = await fetch('/api/controls' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export function installControls(ctx = {}) {
  let state = {
    version: 1,
    activeProfile: 'auto',
    detectedProfile: (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0) ? 'phone' : 'pc',
    effectiveProfile: 'pc',
    settings: clone(DEFAULT_SETTINGS),
    actions: clone(DEFAULT_ACTIONS),
    profiles: clone(DEFAULT_PROFILES),
  };

  function recomputeEffective() {
    if (state.activeProfile === 'auto') {
      state.effectiveProfile = state.profiles[state.detectedProfile] ? state.detectedProfile : 'pc';
    } else {
      state.effectiveProfile = state.profiles[state.activeProfile] ? state.activeProfile : 'pc';
    }
  }
  recomputeEffective();

  // Live input state for touch, gamepad, and edge triggers (from Smart UI or touch buttons)
  const touchStick = { x: 0, y: 0, active: false, pointerId: null };
  const touchButtons = new Set();
  const virtualEdges = new Set();
  const virtualHeld = new Set();
  let simulatedGamepad = null; // { axes: number[], buttons: boolean[], name?: string }
  let listeningRemap = null; // { profile, action }
  let activeTab = 'profiles';
  let editProfileId = 'pc';
  const listeners = new Set();

  function notify() {
    recomputeEffective();
    syncTouchOverlay();
    drawPanel();
    for (const fn of listeners) {
      try { fn(getState()); } catch { /* ignore */ }
    }
  }

  function applyBackendState(data) {
    if (!data || !data.profiles) return;
    state = {
      version: data.version || 1,
      activeProfile: data.activeProfile || 'auto',
      detectedProfile: data.detectedProfile || state.detectedProfile || 'pc',
      effectiveProfile: data.effectiveProfile || 'pc',
      settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
      actions: Array.isArray(data.actions) ? data.actions : clone(DEFAULT_ACTIONS),
      profiles: data.profiles,
    };
    if (!state.profiles[editProfileId]) editProfileId = 'pc';
    notify();
  }

  // Initial sync from Python backend
  fetch('/api/controls/state').then((r) => r.ok ? r.json() : null).then((d) => {
    if (d && d.profiles) applyBackendState(d);
  }).catch(() => {});

  function getState() {
    recomputeEffective();
    return {
      ok: true,
      version: state.version,
      activeProfile: state.activeProfile,
      detectedProfile: state.detectedProfile,
      effectiveProfile: state.effectiveProfile,
      settings: clone(state.settings),
      actions: clone(state.actions),
      profiles: clone(state.profiles),
      gamepadConnected: !!readActiveGamepad(),
      touchOverlayVisible: !!(touchOverlay && !touchOverlay.hidden),
    };
  }

  function activeProfileObj() {
    recomputeEffective();
    return state.profiles[state.effectiveProfile] || state.profiles.pc;
  }

  function readActiveGamepad() {
    if (simulatedGamepad) return simulatedGamepad;
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && [...pads].find((p) => p && p.connected);
    if (!pad) return null;
    return {
      name: pad.id || 'Gamepad',
      axes: [...(pad.axes || [])].map((v) => Number(v) || 0),
      buttons: [...(pad.buttons || [])].map((b) => !!(b && (b.pressed || b.value > 0.5))),
    };
  }

  function setDetected(kind) {
    if (!state.settings.autoDetect || !state.profiles[kind]) return;
    if (state.detectedProfile === kind) return;
    state.detectedProfile = kind;
    notify();
    void apiPost('/profile', { op: 'detected', profile: kind });
  }

  // Evaluate a single binding token against live keys + touch + gamepad
  function evalToken(tok, heldKeys, gp) {
    if (!tok) return 0;
    if (heldKeys && heldKeys.has(tok)) return 1;
    if (touchButtons.has(tok)) return 1;
    const dz = state.settings.deadzone ?? 0.18;
    if (tok === 'stick_left_right') return touchStick.x > dz ? touchStick.x : 0;
    if (tok === 'stick_left_left') return touchStick.x < -dz ? -touchStick.x : 0;
    if (tok === 'stick_left_down') return touchStick.y > dz ? touchStick.y : 0;
    if (tok === 'stick_left_up') return touchStick.y < -dz ? -touchStick.y : 0;
    if (gp) {
      if (tok.startsWith('btn_')) {
        const idx = parseInt(tok.slice(4), 10);
        return gp.buttons[idx] ? 1 : 0;
      }
      if (tok.startsWith('axis_')) {
        const parts = tok.split('_');
        const idx = parseInt(parts[1], 10);
        const val = gp.axes[idx] || 0;
        if (Math.abs(val) < dz) return 0;
        if (parts[2] === 'pos') return val > 0 ? val : 0;
        if (parts[2] === 'neg') return val < 0 ? -val : 0;
        return val;
      }
    }
    return 0;
  }

  // Read normalized action frame for Play Mode (runtime/input.js & gameplay.js) & scripts/agents
  function readFrame(heldKeys, extraEdges = null) {
    const prof = activeProfileObj();
    const gp = readActiveGamepad();
    const bindings = prof?.bindings || {};
    const pcBindings = state.profiles.pc?.bindings || {};
    const vals = {};

    // Always allow the active profile's bindings; in auto mode also check PC keys & gamepad
    for (const act of state.actions) {
      const aid = act.id;
      let best = virtualHeld.has(aid) || virtualEdges.has(aid) ? 1 : 0;
      const toks = bindings[aid] || [];
      for (const tok of toks) {
        const v = evalToken(tok, heldKeys, gp);
        if (Math.abs(v) > Math.abs(best)) best = v;
      }
      if (state.activeProfile === 'auto' && prof.id !== 'pc') {
        for (const tok of pcBindings[aid] || []) {
          const v = evalToken(tok, heldKeys, null);
          if (Math.abs(v) > Math.abs(best)) best = v;
        }
      }
      vals[aid] = best;
    }

    let mx = (vals.move_right || 0) - (vals.move_left || 0);
    let mz = (vals.move_back || 0) - (vals.move_forward || 0);
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }

    const sens = state.settings.sensitivity ?? 1.0;
    const invY = state.settings.invertY ? -1 : 1;
    const lookX = (vals.look_x || 0) * 14 * sens;
    const lookY = (vals.look_y || 0) * 14 * sens * invY;

    const out = {
      profile: prof.id,
      kind: prof.kind,
      moveX: mx,
      moveZ: mz,
      lookX,
      lookY,
      jump: (vals.jump || 0) > 0.5,
      sprint: (vals.sprint || 0) > 0.5,
      interact: !!(extraEdges?.interact || virtualEdges.has('interact') || (vals.interact || 0) > 0.5),
      toggleView: !!(extraEdges?.toggleView || virtualEdges.has('toggle_view') || (vals.toggle_view || 0) > 0.5),
      chat: !!(extraEdges?.chat || virtualEdges.has('chat') || (vals.chat || 0) > 0.5),
      stop: !!(extraEdges?.stop || virtualEdges.has('stop') || (vals.stop || 0) > 0.5),
      actions: {},
    };
    for (const [k, v] of Object.entries(vals)) out.actions[k] = v > 0.5;
    virtualEdges.clear();
    return out;
  }

  function matchKeyEdge(key) {
    const nk = normKey(key);
    const prof = state.profiles[state.effectiveProfile] || state.profiles.pc;
    const matched = [];
    const checkBindings = (bmap) => {
      for (const [aid, toks] of Object.entries(bmap || {})) {
        if ((toks || []).includes(nk) && !matched.includes(aid)) matched.push(aid);
      }
    };
    checkBindings(prof.bindings);
    if (state.activeProfile === 'auto' && prof.id !== 'pc') checkBindings(state.profiles.pc?.bindings);
    return matched;
  }

  function triggerAction(actionId, pressed = true, isEdge = true) {
    const aid = String(actionId || '').trim();
    if (!aid) return { ok: false, error: 'Missing action id' };
    if (isEdge && pressed) virtualEdges.add(aid);
    if (!isEdge) {
      if (pressed) virtualHeld.add(aid);
      else virtualHeld.delete(aid);
    }
    if (aid === 'stop' && pressed) {
      window.MeshForge?.stopPlay?.();
    }
    return { ok: true, action: aid, pressed: !!pressed };
  }

  async function setProfile(profileId) {
    const pid = String(profileId || 'auto').trim();
    if (pid !== 'auto' && !state.profiles[pid]) return { ok: false, error: 'Unknown profile: ' + pid };
    state.activeProfile = pid;
    if (pid !== 'auto') editProfileId = pid;
    notify();
    const res = await apiPost('/profile', { op: 'select', profile: pid });
    if (res && res.profiles) applyBackendState(res);
    ctx.status?.('Control profile: ' + (pid === 'auto' ? 'Auto (' + state.effectiveProfile + ')' : state.profiles[pid].name));
    return getState();
  }

  async function createProfile(id, name, kind = 'pc', base = null) {
    const slug = String(id || name || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    if (!slug || slug === 'auto') return { ok: false, error: 'Invalid profile id' };
    if (state.profiles[slug]) return { ok: false, error: 'Profile already exists: ' + slug };
    const k = ['pc', 'phone', 'gamepad'].includes(kind) ? kind : 'pc';
    const src = state.profiles[base || k] || DEFAULT_PROFILES[k];
    state.profiles[slug] = { id: slug, name: (name || slug).trim(), kind: k, builtin: false, bindings: clone(src.bindings) };
    editProfileId = slug;
    notify();
    const res = await apiPost('/profile', { op: 'create', id: slug, name: name || slug, kind: k, base: base || k });
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  async function deleteProfile(id) {
    const p = state.profiles[id];
    if (!p) return { ok: false, error: 'Unknown profile: ' + id };
    if (p.builtin) return { ok: false, error: 'Cannot delete built-in profile' };
    delete state.profiles[id];
    if (state.activeProfile === id) state.activeProfile = 'auto';
    if (editProfileId === id) editProfileId = 'pc';
    notify();
    const res = await apiPost('/profile', { op: 'delete', id });
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  async function bind(profileId, actionId, bindings) {
    const pid = profileId || editProfileId || 'pc';
    const prof = state.profiles[pid];
    if (!prof) return { ok: false, error: 'Unknown profile: ' + pid };
    if (!state.actions.some((a) => a.id === actionId)) return { ok: false, error: 'Unknown action: ' + actionId };
    const list = (Array.isArray(bindings) ? bindings : String(bindings ?? '').split(','))
      .map(normKey).filter((x, i, arr) => x !== '' && arr.indexOf(x) === i);
    prof.bindings[actionId] = list;
    notify();
    const res = await apiPost('/bind', { profile: pid, action: actionId, bindings: list });
    if (res && res.profiles) applyBackendState(res);
    return { ...getState(), conflicts: res?.conflicts || [] };
  }

  async function addAction(id, label, kind = 'button', defaults = {}) {
    const slug = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    if (!slug) return { ok: false, error: 'Action id required' };
    if (!state.actions.some((a) => a.id === slug)) {
      state.actions.push({ id: slug, label: (label || slug.replace(/_/g, ' ')).trim(), kind, group: 'Custom', custom: true });
    }
    for (const [pid, prof] of Object.entries(state.profiles)) {
      const def = defaults?.[pid] ?? defaults?.[prof.kind];
      if (def != null) prof.bindings[slug] = (Array.isArray(def) ? def : [def]).map(normKey).filter(Boolean);
      else if (!prof.bindings[slug]) prof.bindings[slug] = prof.kind === 'phone' ? ['touch_btn_' + slug] : [];
    }
    notify();
    const res = await apiPost('/action', { op: 'add', id: slug, label, kind, defaults });
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  async function removeAction(id) {
    const act = state.actions.find((a) => a.id === id);
    if (!act || !act.custom) return { ok: false, error: 'Cannot remove built-in action' };
    state.actions = state.actions.filter((a) => a.id !== id);
    for (const prof of Object.values(state.profiles)) delete prof.bindings[id];
    notify();
    const res = await apiPost('/action', { op: 'remove', id });
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  async function updateSettings(patch) {
    state.settings = { ...state.settings, ...(patch || {}) };
    notify();
    const res = await apiPost('/settings', patch || {});
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  async function reset(profileId = null) {
    if (profileId && DEFAULT_PROFILES[profileId]) {
      state.profiles[profileId] = clone(DEFAULT_PROFILES[profileId]);
      for (const act of state.actions) if (!state.profiles[profileId].bindings[act.id]) state.profiles[profileId].bindings[act.id] = [];
    } else {
      state.actions = clone(DEFAULT_ACTIONS);
      state.profiles = clone(DEFAULT_PROFILES);
      state.activeProfile = 'auto';
      state.settings = clone(DEFAULT_SETTINGS);
    }
    notify();
    const res = await apiPost('/reset', profileId ? { profile: profileId } : {});
    if (res && res.profiles) applyBackendState(res);
    return getState();
  }

  // ---- Phone / Touch Virtual Controller Overlay ----
  const touchOverlay = document.createElement('div');
  touchOverlay.id = 'ethriTouchOverlay';
  touchOverlay.className = 'ethri-touch-overlay';
  touchOverlay.hidden = true;
  touchOverlay.innerHTML = `
    <div class="ethri-touch-pill" title="Switch control profile">
      <img class="ethri-logo ethri-logo-btn" data-ethri-logo="controller" src="assets/ethri-logos/ui/contoler-systems-logo.png" alt="" aria-hidden="true">
      <button type="button" data-prof="pc">PC</button>
      <button type="button" data-prof="phone">Phone</button>
      <button type="button" data-prof="gamepad">Gamepad</button>
    </div>
    <div class="ethri-touch-stick" id="ethriTouchStick" aria-label="Move joystick">
      <div class="ethri-touch-knob" id="ethriTouchKnob"></div>
    </div>
    <div class="ethri-touch-btns">
      <button type="button" class="ethri-tbtn ethri-tbtn-lg" data-tok="touch_btn_jump" data-act="jump">Jump</button>
      <button type="button" class="ethri-tbtn" data-tok="touch_btn_interact" data-act="interact">Use</button>
      <button type="button" class="ethri-tbtn" data-tok="touch_btn_sprint" data-act="sprint">Sprint</button>
      <button type="button" class="ethri-tbtn" data-tok="touch_btn_view" data-act="toggle_view">View</button>
      <button type="button" class="ethri-tbtn" data-tok="touch_btn_stop" data-act="stop">Stop</button>
    </div>
  `;
  document.body.appendChild(touchOverlay);

  touchOverlay.querySelectorAll('.ethri-touch-pill button[data-prof]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      void setProfile(btn.dataset.prof);
    });
  });

  // Virtual joystick pointer handling (works with touch AND mouse)
  const stickEl = touchOverlay.querySelector('#ethriTouchStick');
  const knobEl = touchOverlay.querySelector('#ethriTouchKnob');
  function updateStick(clientX, clientY) {
    const r = stickEl.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const maxR = Math.max(16, r.width / 2 - 18);
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) { dx = (dx / dist) * maxR; dy = (dy / dist) * maxR; }
    touchStick.x = dx / maxR;
    touchStick.y = dy / maxR;
    knobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  }
  function resetStick() {
    touchStick.x = 0; touchStick.y = 0; touchStick.active = false; touchStick.pointerId = null;
    knobEl.style.transform = 'translate(0px, 0px)';
  }
  stickEl.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    touchStick.active = true; touchStick.pointerId = e.pointerId;
    stickEl.setPointerCapture?.(e.pointerId);
    updateStick(e.clientX, e.clientY);
  });
  stickEl.addEventListener('pointermove', (e) => {
    if (!touchStick.active || e.pointerId !== touchStick.pointerId) return;
    e.preventDefault();
    updateStick(e.clientX, e.clientY);
  });
  stickEl.addEventListener('pointerup', (e) => { if (e.pointerId === touchStick.pointerId) resetStick(); });
  stickEl.addEventListener('pointercancel', resetStick);

  touchOverlay.querySelectorAll('.ethri-tbtn').forEach((btn) => {
    const tok = btn.dataset.tok;
    const act = btn.dataset.act;
    const down = (e) => {
      e.preventDefault(); e.stopPropagation();
      touchButtons.add(tok);
      btn.classList.add('active');
      if (act === 'interact' || act === 'toggle_view' || act === 'stop') triggerAction(act, true, true);
    };
    const up = (e) => {
      e.preventDefault();
      touchButtons.delete(tok);
      btn.classList.remove('active');
    };
    btn.addEventListener('pointerdown', down);
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('pointerleave', up);
  });

  function isPlaying() {
    return document.body?.dataset?.meshforgePlaying === '1' || !!document.getElementById('playBtn')?.classList.contains('on');
  }

  function syncTouchOverlay() {
    const prof = activeProfileObj();
    const show = (isPlaying() && prof?.kind === 'phone') || !!state.settings.showTouchPreview;
    touchOverlay.hidden = !show;
    touchOverlay.style.opacity = String(state.settings.touchOpacity ?? 0.85);
    touchOverlay.style.setProperty('--touch-scale', String(state.settings.touchScale ?? 1.0));
    touchOverlay.querySelectorAll('.ethri-touch-pill button[data-prof]').forEach((b) => {
      b.classList.toggle('on', b.dataset.prof === prof?.id || b.dataset.prof === prof?.kind);
    });
  }

  // Auto-detect device events + key capture for remapping
  window.addEventListener('keydown', (e) => {
    if (listeningRemap) {
      e.preventDefault(); e.stopPropagation();
      const k = normKey(e.key);
      const { profile, action } = listeningRemap;
      listeningRemap = null;
      if (k !== 'escape') void bind(profile, action, [k]);
      else drawPanel();
      return;
    }
    if (isPlaying()) setDetected('pc');
  }, true);

  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') setDetected('phone');
  }, { passive: true });

  window.addEventListener('gamepadconnected', () => {
    setDetected('gamepad');
    notify();
  });
  window.addEventListener('gamepaddisconnected', () => notify());

  // Watch Play Mode state attribute so touch overlay appears/hides immediately
  const playObserver = new MutationObserver(() => syncTouchOverlay());
  playObserver.observe(document.body, { attributes: true, attributeFilter: ['data-meshforge-playing'] });

  // ---- Controls & Controllers Panel ----
  const panel = document.createElement('aside');
  panel.id = 'controlsPanel';
  panel.className = 'controls-panel';
  panel.hidden = true;
  document.body.appendChild(panel);

  function drawPanel() {
    if (panel.hidden) return;
    const prof = activeProfileObj();
    const editProf = state.profiles[editProfileId] || state.profiles.pc;
    const gp = readActiveGamepad();
    const profileOpts = Object.values(state.profiles)
      .map((p) => `<option value="${p.id}"${state.activeProfile === p.id ? ' selected' : ''}>${p.name}</option>`).join('');
    const editOpts = Object.values(state.profiles)
      .map((p) => `<option value="${p.id}"${editProf.id === p.id ? ' selected' : ''}>${p.name}</option>`).join('');

    let body = '';
    if (activeTab === 'profiles') {
      body = `
        <div class="ctrl-sec">
          <label class="ctrl-row"><span>Active Profile</span>
            <select id="ctrlActiveSel">
              <option value="auto"${state.activeProfile === 'auto' ? ' selected' : ''}>Auto (currently ${state.effectiveProfile.toUpperCase()})</option>
              ${profileOpts}
            </select>
          </label>
          <div class="ctrl-quick">
            <button type="button" data-qprof="auto" class="${state.activeProfile === 'auto' ? 'on' : ''}">Auto</button>
            <button type="button" data-qprof="pc" class="${state.activeProfile === 'pc' ? 'on' : ''}">PC</button>
            <button type="button" data-qprof="phone" class="${state.activeProfile === 'phone' ? 'on' : ''}">Phone</button>
            <button type="button" data-qprof="gamepad" class="${state.activeProfile === 'gamepad' ? 'on' : ''}">Gamepad</button>
          </div>
          <label class="ctrl-chk"><input type="checkbox" id="ctrlAutoDetect"${state.settings.autoDetect ? ' checked' : ''}> Auto-detect device switches in Play Mode</label>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Add Custom Control Profile</div>
          <div class="ctrl-inline">
            <input type="text" id="ctrlNewName" placeholder="e.g. Left-Handed PC">
            <select id="ctrlNewKind"><option value="pc">PC</option><option value="phone">Phone</option><option value="gamepad">Gamepad</option></select>
            <button type="button" id="ctrlAddProfBtn">Create</button>
          </div>
          <div class="ctrl-actions-row">
            <button type="button" id="ctrlSaveCbBtn">Add Profile Asset to Content Browser</button>
            <button type="button" id="ctrlResetAllBtn">Reset Defaults</button>
          </div>
        </div>
      `;
    } else if (activeTab === 'bindings') {
      const rows = state.actions.map((a) => {
        const toks = (editProf.bindings[a.id] || []).map(formatToken).join(', ');
        const capturing = listeningRemap && listeningRemap.profile === editProf.id && listeningRemap.action === a.id;
        return `<tr>
          <td><span class="ctrl-act-name">${a.label}</span><small class="ctrl-act-id">${a.id}</small></td>
          <td><input type="text" class="ctrl-bind-in" data-act="${a.id}" value="${toks.replace(/"/g, '&quot;')}"></td>
          <td><button type="button" class="ctrl-cap-btn${capturing ? ' on' : ''}" data-cap="${a.id}">${capturing ? 'Press key...' : 'Capture'}</button></td>
        </tr>`;
      }).join('');
      body = `
        <div class="ctrl-sec">
          <div class="ctrl-inline">
            <label>Editing:</label>
            <select id="ctrlEditProfSel">${editOpts}</select>
            <button type="button" id="ctrlResetProfBtn">Reset Profile</button>
          </div>
          <table class="ctrl-table"><thead><tr><th>Action</th><th>Bindings (comma-separated)</th><th></th></tr></thead><tbody>${rows}</tbody></table>
          <div class="ctrl-sub">Add Custom Action</div>
          <div class="ctrl-inline">
            <input type="text" id="ctrlActId" placeholder="action_id (e.g. dash)">
            <input type="text" id="ctrlActKey" placeholder="PC key (e.g. q)">
            <button type="button" id="ctrlAddActBtn">Add</button>
          </div>
        </div>
      `;
    } else {
      body = `
        <div class="ctrl-sec">
          <div class="ctrl-head-row">
            <img class="ethri-logo ethri-logo-btn" data-ethri-logo="controller" src="assets/ethri-logos/ui/contoler-systems-logo.png" alt="" aria-hidden="true">
            <span>Gamepad &amp; Touch Controller</span>
          </div>
          <div class="ctrl-status">Gamepad: <strong>${gp ? (gp.name || 'Connected') : 'Not connected (plug in or press a button)'}</strong></div>
          <label class="ctrl-row"><span>Stick Deadzone (${Number(state.settings.deadzone).toFixed(2)})</span>
            <input type="range" id="ctrlDeadzone" min="0.05" max="0.5" step="0.01" value="${state.settings.deadzone}">
          </label>
          <label class="ctrl-row"><span>Look Sensitivity (${Number(state.settings.sensitivity).toFixed(2)}x)</span>
            <input type="range" id="ctrlSens" min="0.2" max="3.0" step="0.05" value="${state.settings.sensitivity}">
          </label>
          <label class="ctrl-chk"><input type="checkbox" id="ctrlInvertY"${state.settings.invertY ? ' checked' : ''}> Invert Look Y</label>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Phone / Touch Virtual Controller</div>
          <label class="ctrl-row"><span>Touch Scale (${Number(state.settings.touchScale).toFixed(2)}x)</span>
            <input type="range" id="ctrlTouchScale" min="0.7" max="1.4" step="0.05" value="${state.settings.touchScale}">
          </label>
          <label class="ctrl-row"><span>Touch Opacity (${Math.round(Number(state.settings.touchOpacity) * 100)}%)</span>
            <input type="range" id="ctrlTouchOpacity" min="0.3" max="1.0" step="0.05" value="${state.settings.touchOpacity}">
          </label>
          <label class="ctrl-chk"><input type="checkbox" id="ctrlTouchPreview"${state.settings.showTouchPreview ? ' checked' : ''}> Preview Phone / Touch Overlay now</label>
        </div>
      `;
    }

    panel.innerHTML = `
      <div class="ctrl-head">
        <img class="ethri-logo ethri-logo-btn" data-ethri-logo="controls" src="assets/ethri-logos/ui/contol-systems-logo.png" alt="" aria-hidden="true">
        <strong>Controls &amp; Controllers</strong>
        <span class="ctrl-badge">${prof.name}</span>
        <button type="button" class="ctrl-close" id="ctrlCloseBtn" aria-label="Close">×</button>
      </div>
      <div class="ctrl-tabs">
        <button type="button" data-tab="profiles" class="${activeTab === 'profiles' ? 'on' : ''}">Profiles</button>
        <button type="button" data-tab="bindings" class="${activeTab === 'bindings' ? 'on' : ''}">Bindings</button>
        <button type="button" data-tab="controller" class="${activeTab === 'controller' ? 'on' : ''}">
          <img class="ethri-logo ethri-logo-btn" data-ethri-logo="controller" src="assets/ethri-logos/ui/contoler-systems-logo.png" alt="" aria-hidden="true">Controller
        </button>
      </div>
      <div class="ctrl-body">${body}</div>
    `;

    panel.querySelector('#ctrlCloseBtn').onclick = () => togglePanel(false);
    panel.querySelectorAll('.ctrl-tabs button').forEach((b) => {
      b.onclick = () => { activeTab = b.dataset.tab; listeningRemap = null; drawPanel(); };
    });

    if (activeTab === 'profiles') {
      panel.querySelector('#ctrlActiveSel').onchange = (e) => void setProfile(e.target.value);
      panel.querySelectorAll('[data-qprof]').forEach((b) => { b.onclick = () => void setProfile(b.dataset.qprof); });
      panel.querySelector('#ctrlAutoDetect').onchange = (e) => void updateSettings({ autoDetect: e.target.checked });
      panel.querySelector('#ctrlAddProfBtn').onclick = () => {
        const name = panel.querySelector('#ctrlNewName').value.trim();
        const kind = panel.querySelector('#ctrlNewKind').value;
        if (name) void createProfile(name, name, kind, kind);
      };
      panel.querySelector('#ctrlSaveCbBtn').onclick = () => {
        window.MeshForge?.contentBrowser?.addControlProfileAsset?.(state.effectiveProfile, activeProfileObj().name);
        ctx.status?.('Added Control Profile to Content Browser');
      };
      panel.querySelector('#ctrlResetAllBtn').onclick = () => void reset(null);
    } else if (activeTab === 'bindings') {
      panel.querySelector('#ctrlEditProfSel').onchange = (e) => { editProfileId = e.target.value; listeningRemap = null; drawPanel(); };
      panel.querySelector('#ctrlResetProfBtn').onclick = () => void reset(editProf.id);
      panel.querySelectorAll('.ctrl-bind-in').forEach((inp) => {
        inp.onchange = () => {
          const toks = inp.value.split(',').map((s) => s.trim()).filter(Boolean);
          void bind(editProf.id, inp.dataset.act, toks);
        };
      });
      panel.querySelectorAll('.ctrl-cap-btn').forEach((btn) => {
        btn.onclick = () => {
          listeningRemap = { profile: editProf.id, action: btn.dataset.cap };
          drawPanel();
        };
      });
      panel.querySelector('#ctrlAddActBtn').onclick = () => {
        const aid = panel.querySelector('#ctrlActId').value.trim();
        const key = panel.querySelector('#ctrlActKey').value.trim();
        if (aid) void addAction(aid, null, 'button', key ? { pc: [key] } : {});
      };
    } else {
      panel.querySelector('#ctrlDeadzone').oninput = (e) => void updateSettings({ deadzone: parseFloat(e.target.value) });
      panel.querySelector('#ctrlSens').oninput = (e) => void updateSettings({ sensitivity: parseFloat(e.target.value) });
      panel.querySelector('#ctrlInvertY').onchange = (e) => void updateSettings({ invertY: e.target.checked });
      panel.querySelector('#ctrlTouchScale').oninput = (e) => void updateSettings({ touchScale: parseFloat(e.target.value) });
      panel.querySelector('#ctrlTouchOpacity').oninput = (e) => void updateSettings({ touchOpacity: parseFloat(e.target.value) });
      panel.querySelector('#ctrlTouchPreview').onchange = (e) => void updateSettings({ showTouchPreview: e.target.checked });
    }
  }

  function togglePanel(on, tab = null) {
    if (tab) activeTab = tab;
    panel.hidden = on == null ? !panel.hidden : !on;
    document.getElementById('controlsBtn')?.classList.toggle('on', !panel.hidden);
    drawPanel();
    return { ok: true, open: !panel.hidden };
  }

  function mountButton() {
    const head = document.querySelector('#contentDock .cb-head');
    if (!head || document.getElementById('controlsBtn')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'controlsBtn'; b.className = 'cb-ctrlbtn';
    b.title = 'Controls & Controllers: PC, Phone/Touch and Gamepad profiles';
    b.innerHTML = '<img class="ethri-logo ethri-logo-btn" data-ethri-logo="controls" src="assets/ethri-logos/ui/contol-systems-logo.png" alt="" aria-hidden="true"><span>Controls</span>';
    b.onclick = () => togglePanel();
    const save = head.querySelector('.cb-savelevel');
    if (save) head.insertBefore(b, save);
    else head.appendChild(b);
  }
  mountButton();
  setTimeout(mountButton, 300);

  // ---- Project Save / Load (.mfproj) ----
  function projectFiles() {
    const payload = {
      version: 1,
      activeProfile: state.activeProfile,
      detectedProfile: state.detectedProfile,
      settings: state.settings,
      actions: state.actions,
      profiles: state.profiles,
    };
    return [{ name: 'controls.json', data: new TextEncoder().encode(JSON.stringify(payload, null, 2)) }];
  }

  function loadProjectFiles(files) {
    if (!files || !files['controls.json']) {
      void reset(null);
      return;
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(files['controls.json']));
      applyBackendState(parsed);
      void apiPost('/load', parsed);
    } catch (err) {
      console.warn('Could not parse controls.json, using defaults', err);
    }
  }

  // Helper for legacy gameplay.js readInput
  function readGameplayInput(heldKeys, interactLatch) {
    const f = readFrame(heldKeys, { interact: !!interactLatch });
    return {
      axes: { x: f.moveX, z: f.moveZ },
      jump: f.jump,
      sprint: f.sprint,
      interact: f.interact,
      profile: f.profile,
      actions: f.actions,
      keys: { w: heldKeys.has('w'), a: heldKeys.has('a'), s: heldKeys.has('s'), d: heldKeys.has('d') },
    };
  }

  const api = {
    state: getState,
    setProfile,
    createProfile,
    deleteProfile,
    bind,
    addAction,
    removeAction,
    updateSettings,
    reset,
    readFrame,
    readGameplayInput,
    matchKeyEdge,
    triggerAction,
    togglePanel,
    openProfile(pid) { if (pid && state.profiles[pid]) editProfileId = pid; return togglePanel(true, 'bindings'); },
    simulateGamepad(gp) { simulatedGamepad = gp || null; if (gp) setDetected('gamepad'); notify(); return getState(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    projectFiles,
    loadProjectFiles,
    syncTouchOverlay,
  };

  window.MeshForge = window.MeshForge || {};
  window.MeshForge.controls = api;
  return api;
}
