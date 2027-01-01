// Smart UI System (v28) — thin browser HUD overlay & editor over Python /api/smart-ui/*.
// Original MIT code. Connects generated HTML/CSS HUDs directly to the Control & Controller system
// (buttons trigger actions, Phone profile enables mobile touch layout, Gamepad D-pad focus navigation).

async function apiJson(path, body = null) {
  const res = await fetch('/api/smart-ui' + path, body === null ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('Smart UI API error ' + res.status);
  return res.json();
}

export function installSmartUI(ctx = {}) {
  const { status } = ctx;
  /** @type {Map<string, any>} */
  const uis = new Map();
  let activeId = null;
  let previewHud = false;
  let activeTab = 'generate';
  let focusIndex = 0;
  let lastActionTriggered = null;

  // Live HUD overlay mounted over viewport
  const overlay = document.createElement('div');
  overlay.id = 'ethriSmartUiOverlay';
  overlay.className = 'ethri-smart-ui-overlay';
  overlay.hidden = true;
  const styleEl = document.createElement('style');
  const contentEl = document.createElement('div');
  contentEl.className = 'ethri-smart-ui-stage';
  overlay.appendChild(styleEl);
  overlay.appendChild(contentEl);
  document.body.appendChild(overlay);

  function isPlaying() {
    return document.body?.dataset?.meshforgePlaying === '1' || !!document.getElementById('playBtn')?.classList.contains('on');
  }

  function currentUi() {
    return activeId ? uis.get(activeId) || null : null;
  }

  function syncOverlay() {
    const ui = currentUi();
    const show = !!ui && (isPlaying() || previewHud);
    overlay.hidden = !show;
    if (!ui) {
      styleEl.textContent = '';
      contentEl.innerHTML = '';
      return;
    }
    const ctrlState = window.MeshForge?.controls?.state?.();
    const isMobile = ctrlState?.effectiveProfile === 'phone' || ctrlState?.profiles?.[ctrlState?.effectiveProfile]?.kind === 'phone';
    overlay.classList.toggle('smart-ui-mobile', !!isMobile);
    styleEl.textContent = ui.css || '';
    contentEl.innerHTML = ui.html || '';

    // Wire [data-smart-action] buttons to Control & Controller system
    contentEl.querySelectorAll('[data-smart-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = btn.dataset.smartAction;
        lastActionTriggered = act;
        if (act === 'pause_toggle') {
          const p = contentEl.querySelector('[data-smart-pause="1"]');
          if (p) p.hidden = !p.hidden;
          return;
        }
        window.MeshForge?.controls?.triggerAction?.(act, true, true);
        status?.('Smart UI action: ' + act);
      });
    });
    updateGamepadFocus();
  }

  function focusableButtons() {
    return [...contentEl.querySelectorAll('[data-focusable="1"]')].filter((el) => !el.closest('[hidden]'));
  }

  function updateGamepadFocus() {
    const btns = focusableButtons();
    if (!btns.length) return;
    focusIndex = ((focusIndex % btns.length) + btns.length) % btns.length;
    btns.forEach((b, i) => b.classList.toggle('smart-ui-focus', i === focusIndex));
  }

  function moveFocus(delta = 1) {
    const btns = focusableButtons();
    if (!btns.length) return { ok: false, count: 0 };
    focusIndex = ((focusIndex + delta) % btns.length + btns.length) % btns.length;
    updateGamepadFocus();
    return { ok: true, index: focusIndex, action: btns[focusIndex]?.dataset?.smartAction || null };
  }

  function activateFocused() {
    const btns = focusableButtons();
    if (!btns.length) return { ok: false };
    const target = btns[focusIndex % btns.length];
    target?.click();
    return { ok: true, action: target?.dataset?.smartAction || null };
  }

  // Subscribe to Controls profile switches so mobile layout updates immediately
  window.MeshForge?.controls?.onChange?.(() => {
    syncOverlay();
    drawPanel();
  });

  // Watch Play Mode attribute
  const playObs = new MutationObserver(() => syncOverlay());
  playObs.observe(document.body, { attributes: true, attributeFilter: ['data-meshforge-playing'] });

  // Gamepad focus polling when overlay is visible & gamepad profile active
  let lastPadNav = 0;
  function padNavLoop(now) {
    requestAnimationFrame(padNavLoop);
    if (overlay.hidden || now - lastPadNav < 220) return;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && [...pads].find((p) => p && p.connected);
    if (!pad) return;
    if (pad.buttons?.[15]?.pressed || (pad.axes?.[0] || 0) > 0.7) { moveFocus(1); lastPadNav = now; }
    else if (pad.buttons?.[14]?.pressed || (pad.axes?.[0] || 0) < -0.7) { moveFocus(-1); lastPadNav = now; }
    else if (pad.buttons?.[0]?.pressed) { activateFocused(); lastPadNav = now; }
  }
  requestAnimationFrame(padNavLoop);

  async function generate(prompt, opts = {}) {
    const ctrlState = window.MeshForge?.controls?.state?.();
    const customActions = (ctrlState?.actions || []).filter((a) => a.custom).map((a) => a.id);
    const res = await apiJson('/generate', { prompt, ...opts, customActions });
    const ui = res.ui;
    uis.set(ui.id, ui);
    activeId = res.activeId || ui.id;
    syncOverlay();
    drawPanel();
    status?.(`Smart UI "${ui.name}" built (${ui.theme}, ${ui.widgets.length} widgets)`);
    return { ok: true, ui, activeId };
  }

  async function update(uiId, patch = {}) {
    const id = uiId || activeId;
    if (!id || !uis.has(id)) return { ok: false, error: 'No active Game UI' };
    const res = await apiJson('/update', { id, ...patch });
    uis.set(res.ui.id, res.ui);
    syncOverlay();
    drawPanel();
    status?.('Smart UI updated');
    return { ok: true, ui: res.ui };
  }

  async function setActive(uiId) {
    const res = await apiJson('/activate', { id: uiId });
    activeId = res.activeId;
    syncOverlay();
    drawPanel();
    return state();
  }

  async function remove(uiId) {
    const id = uiId || activeId;
    if (!id) return state();
    uis.delete(id);
    try {
      const res = await apiJson('/delete', { id });
      activeId = res.activeId;
    } catch {
      activeId = uis.keys().next().value || null;
    }
    syncOverlay();
    drawPanel();
    return state();
  }

  function setPreview(on) {
    previewHud = on == null ? !previewHud : !!on;
    syncOverlay();
    drawPanel();
    return { ok: true, previewHud, overlayVisible: !overlay.hidden };
  }

  function state() {
    return {
      ok: true,
      version: 1,
      activeId,
      previewHud,
      overlayVisible: !overlay.hidden,
      mobileLayout: overlay.classList.contains('smart-ui-mobile'),
      lastActionTriggered,
      uis: [...uis.values()],
    };
  }

  // ---- Smart UI Panel ----
  const panel = document.createElement('aside');
  panel.id = 'smartUiPanel';
  panel.className = 'controls-panel';
  panel.hidden = true;
  document.body.appendChild(panel);

  let promptDraft = 'Neon sci-fi action HUD with health bar, score, minimap, action buttons and pause menu';

  function drawPanel() {
    if (panel.hidden) return;
    const ui = currentUi();
    const ctrlState = window.MeshForge?.controls?.state?.();

    let body = '';
    if (activeTab === 'generate') {
      const listHtml = [...uis.values()].map((u) => `
        <div class="ctrl-inline" style="justify-content:space-between;border-bottom:1px solid #2b2f38;padding:4px 0;">
          <span><strong>${u.name}</strong> · ${u.theme} (${u.widgets.length} widgets)${u.id === activeId ? ' ★' : ''}</span>
          <span>
            <button type="button" class="sui-act-btn" data-id="${u.id}">Use</button>
            <button type="button" class="sui-del-btn" data-id="${u.id}">Delete</button>
          </span>
        </div>
      `).join('') || '<div style="color:#9ca3af;">No Game UI assets yet. Describe one above!</div>';

      body = `
        <div class="ctrl-sec">
          <div class="ctrl-sub">Describe Your Game UI</div>
          <textarea id="suiPrompt" rows="3" style="background:#14161b;color:#e5e7eb;border:1px solid #353b47;border-radius:4px;padding:6px;font-size:12px;resize:vertical;">${promptDraft}</textarea>
          <div class="ctrl-actions-row">
            <button type="button" id="suiGenBtn" style="background:#2563eb;border-color:#60a5fa;color:#fff;">Generate Game UI</button>
            <button type="button" id="suiPrevBtn">${previewHud ? 'Hide HUD Preview' : 'Preview HUD'}</button>
            <button type="button" id="suiAddCbBtn">Add to Content Browser</button>
          </div>
        </div>
        <div class="ctrl-sec">
          <div class="ctrl-sub">Game UI Assets</div>
          ${listHtml}
        </div>
      `;
    } else if (activeTab === 'code') {
      body = ui ? `
        <div class="ctrl-sec">
          <div class="ctrl-sub">HTML (${ui.name})</div>
          <textarea id="suiHtml" rows="6" style="background:#14161b;color:#e5e7eb;border:1px solid #353b47;border-radius:4px;padding:6px;font-family:monospace;font-size:11px;">${(ui.html || '').replace(/</g, '&lt;')}</textarea>
          <div class="ctrl-sub">CSS</div>
          <textarea id="suiCss" rows="6" style="background:#14161b;color:#e5e7eb;border:1px solid #353b47;border-radius:4px;padding:6px;font-family:monospace;font-size:11px;">${(ui.css || '').replace(/</g, '&lt;')}</textarea>
          <button type="button" id="suiApplyCodeBtn" style="background:#2563eb;border-color:#60a5fa;color:#fff;">Apply HTML &amp; CSS</button>
        </div>
      ` : '<div class="ctrl-sec">Generate a Game UI first to edit its HTML and CSS.</div>';
    } else {
      const wired = (ui?.bindings || []).map((a) => `<span class="ctrl-badge">${a}</span>`).join(' ') || 'None';
      body = `
        <div class="ctrl-sec">
          <div class="ctrl-sub">Control &amp; Controller Wiring</div>
          <div class="ctrl-status">Active Profile: <strong>${ctrlState?.effectiveProfile || 'pc'}</strong></div>
          <div class="ctrl-status">Mobile Touch Layout: <strong>${overlay.classList.contains('smart-ui-mobile') ? 'Active (Phone)' : 'Desktop'}</strong></div>
          <div class="ctrl-status">Wired Actions: ${wired}</div>
          <div class="ctrl-actions-row">
            <button type="button" id="suiFocusNextBtn">Gamepad Focus Next</button>
            <button type="button" id="suiFocusActBtn">Activate Focused</button>
            <button type="button" id="suiOpenCtrlBtn">Open Controls Panel</button>
          </div>
        </div>
      `;
    }

    panel.innerHTML = `
      <div class="ctrl-head">
        <img class="ethri-logo ethri-logo-btn" data-ethri-logo="smartUi" src="assets/ethri-logos/ui/smart-ui-systems-logo.png" alt="" aria-hidden="true">
        <strong>Smart UI</strong>
        <span class="ctrl-badge">${ui ? ui.theme : 'Ready'}</span>
        <button type="button" class="ctrl-close" id="suiCloseBtn" aria-label="Close">×</button>
      </div>
      <div class="ctrl-tabs">
        <button type="button" data-tab="generate" class="${activeTab === 'generate' ? 'on' : ''}">Describe</button>
        <button type="button" data-tab="code" class="${activeTab === 'code' ? 'on' : ''}">HTML / CSS</button>
        <button type="button" data-tab="link" class="${activeTab === 'link' ? 'on' : ''}">Controls Link</button>
      </div>
      <div class="ctrl-body">${body}</div>
    `;

    panel.querySelector('#suiCloseBtn').onclick = () => togglePanel(false);
    panel.querySelectorAll('.ctrl-tabs button').forEach((b) => { b.onclick = () => { activeTab = b.dataset.tab; drawPanel(); }; });

    if (activeTab === 'generate') {
      panel.querySelector('#suiGenBtn').onclick = async () => {
        promptDraft = panel.querySelector('#suiPrompt').value.trim();
        await generate(promptDraft);
        setPreview(true);
      };
      panel.querySelector('#suiPrevBtn').onclick = () => setPreview(!previewHud);
      panel.querySelector('#suiAddCbBtn').onclick = () => {
        const cur = currentUi();
        if (cur) {
          window.MeshForge?.contentBrowser?.addGameUiAsset?.(cur.id, cur.name);
          status?.('Added Game UI asset to Content Browser');
        }
      };
      panel.querySelectorAll('.sui-act-btn').forEach((b) => { b.onclick = () => void setActive(b.dataset.id); });
      panel.querySelectorAll('.sui-del-btn').forEach((b) => { b.onclick = () => void remove(b.dataset.id); });
    } else if (activeTab === 'code' && ui) {
      panel.querySelector('#suiApplyCodeBtn').onclick = () => {
        const h = panel.querySelector('#suiHtml').value;
        const c = panel.querySelector('#suiCss').value;
        void update(ui.id, { html: h, css: c });
      };
    } else if (activeTab === 'link') {
      panel.querySelector('#suiFocusNextBtn').onclick = () => moveFocus(1);
      panel.querySelector('#suiFocusActBtn').onclick = () => activateFocused();
      panel.querySelector('#suiOpenCtrlBtn').onclick = () => window.MeshForge?.controls?.togglePanel?.(true);
    }
  }

  function togglePanel(on, tab = null) {
    if (tab) activeTab = tab;
    panel.hidden = on == null ? !panel.hidden : !on;
    document.getElementById('smartUiBtn')?.classList.toggle('on', !panel.hidden);
    drawPanel();
    return { ok: true, open: !panel.hidden };
  }

  function mountButton() {
    const head = document.querySelector('#contentDock .cb-head');
    if (!head || document.getElementById('smartUiBtn')) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'smartUiBtn'; b.className = 'cb-ctrlbtn';
    b.title = 'Smart UI: Describe your game HUD and wire it to Controls';
    b.innerHTML = '<img class="ethri-logo ethri-logo-btn" data-ethri-logo="smartUi" src="assets/ethri-logos/ui/smart-ui-systems-logo.png" alt="" aria-hidden="true"><span>Smart UI</span>';
    b.onclick = () => togglePanel();
    const save = head.querySelector('.cb-savelevel');
    if (save) head.insertBefore(b, save);
    else head.appendChild(b);
  }
  mountButton();
  setTimeout(mountButton, 300);

  function projectFiles() {
    if (!uis.size) return [];
    const payload = { version: 1, activeId, uis: [...uis.values()] };
    return [{ name: 'smart_ui.json', data: new TextEncoder().encode(JSON.stringify(payload, null, 2)) }];
  }

  async function loadProjectFiles(files) {
    uis.clear();
    activeId = null;
    if (!files || !files['smart_ui.json']) {
      try { await apiJson('/load', {}); } catch { /* ignore */ }
      syncOverlay(); drawPanel();
      return;
    }
    try {
      const parsed = JSON.parse(new TextDecoder().decode(files['smart_ui.json']));
      const res = await apiJson('/load', parsed);
      for (const u of (res.uis || [])) uis.set(u.id, u);
      activeId = res.activeId || null;
      syncOverlay(); drawPanel();
    } catch (err) {
      console.warn('Could not load smart_ui.json:', err);
    }
  }

  const api = {
    state, generate, update, setActive, delete: remove, setPreview,
    moveFocus, activateFocused, togglePanel,
    openUi(uid) { if (uid && uis.has(uid)) activeId = uid; syncOverlay(); return togglePanel(true, 'generate'); },
    projectFiles, loadProjectFiles,
  };
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.smartUi = api;
  return api;
}
