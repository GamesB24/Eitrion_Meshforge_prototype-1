// Ethri Hub: minimalist hive-mind management screen for multiple AI agents.
// Adds a "Hub" tab right after "Agent" in the top bar. Plain flat dark screen: single-color dots,
// names, plain task/progress boxes, @mention chat at the bottom. Original MIT code.
export function installHub() {
  const CSS = `
#hubScreen{position:fixed;top:28px;left:0;right:0;bottom:0;z-index:24;background:#1a1c20;color:#e6e7ea;display:flex;flex-direction:column;font:14px/1.45 Inter,"DejaVu Sans",system-ui,-apple-system,"Segoe UI",sans-serif}
#hubScreen[hidden]{display:none}
#hubScreen *{box-sizing:border-box}
.hub-utils{position:absolute;top:12px;right:16px;display:flex;gap:6px;z-index:2}
.hub-utils button{background:transparent;border:1px solid #2f333c;color:#8b909a;border-radius:6px;padding:3px 9px;font:inherit;font-size:12px;cursor:pointer}
.hub-utils button:hover{color:#e6e7ea;border-color:#454a55}
.hub-stage{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:44px 24px 196px}
.hub-lead{display:flex;flex-direction:column;align-items:center;width:min(640px,100%)}
.hub-workers{display:flex;flex-wrap:wrap;justify-content:center;gap:18px;margin-top:40px;width:min(1100px,100%)}
.hub-agent{display:flex;flex-direction:column;align-items:center;width:300px;max-width:100%}
.hub-workers .hub-agent{width:300px}
.hub-head{display:flex;align-items:center;gap:10px;cursor:pointer;background:none;border:0;color:inherit;font:inherit;padding:2px 4px;border-radius:6px}
.hub-head:hover .hub-name{color:#fff}
.hub-dot{width:18px;height:18px;border-radius:50%;flex:none;display:inline-block}
.hub-workers .hub-dot{width:16px;height:16px}
.hub-name{font-size:20px;font-weight:600;color:#f1f2f4}
.hub-workers .hub-name{font-size:18px}
.hub-pill{font-size:12px;color:#a3a8b2;background:#262930;border-radius:6px;padding:2px 8px;margin-left:2px}
.hub-box{width:100%;margin-top:12px;background:#23262c;border:1px solid #2f333c;border-radius:8px;padding:12px 14px;color:#e6e7ea}
.hub-task{font-size:14px;color:#eceef1;word-break:break-word}
.hub-task .hub-ref{color:#d9a441}
.hub-meta{margin-top:8px;font-size:13px;color:#a3a8b2;display:flex;align-items:center;gap:6px;flex-wrap:nowrap;white-space:nowrap}
.hub-meta b{color:#d9a441;font-weight:500}
.hub-lead .hub-meta b{color:#d9a441}
.hub-status{font-size:11px;border-radius:4px;padding:0 6px;border:1px solid #2f333c;color:#8b909a}
.hub-status.aborted{color:#e0857a;border-color:#4a3331}
.hub-status.completed{color:#7cc48a;border-color:#2f4636}
.hub-bar{margin-top:10px;height:5px;border-radius:3px;background:#34383f;overflow:hidden}
.hub-bar i{display:block;height:100%;background:#e8963a;border-radius:3px}
.hub-workers .hub-bar{height:4px;margin-top:8px}
.hub-workers .hub-bar i{background:#6b7280}
.hub-abort{margin-left:auto;background:none;border:0;color:#7d828c;font:inherit;font-size:12px;cursor:pointer;padding:0 2px}
.hub-abort:hover{color:#e0857a}
.hub-empty{margin-top:40px;color:#6f747e;font-size:13px;text-align:center}
.hub-bottom{flex:none;padding:0 24px 28px;display:flex;flex-direction:column;align-items:stretch;position:relative}
.hub-log{max-height:132px;overflow:auto;margin:0 auto 8px;width:100%;display:flex;flex-direction:column;gap:3px;font-size:13px}
.hub-log[hidden]{display:none}
.hub-msg{display:flex;align-items:flex-start;gap:8px;color:#c9ccd2}
.hub-msg .hub-dot{width:9px;height:9px;margin-top:5px}
.hub-msg .hub-who{color:#e6e7ea;font-weight:500;flex:none}
.hub-msg.user .hub-who{color:#a3a8b2;font-weight:400}
.hub-inputrow{display:flex;align-items:center;gap:10px;background:#23262c;border:1px solid #2f333c;border-radius:8px;padding:8px 8px 8px 14px;position:relative}
.hub-inputrow:focus-within{border-color:#454a55}
#hubInput{flex:1;background:transparent;border:0;outline:none;color:#e6e7ea;font:inherit;font-size:15px;min-width:0}
#hubInput::placeholder{color:#6f747e}
#hubSend{background:#2c3038;border:1px solid #3a3f49;color:#e6e7ea;border-radius:6px;padding:6px 18px;font:inherit;font-size:14px;cursor:pointer}
#hubSend:hover{background:#343943}
.hub-ac{position:absolute;left:24px;bottom:calc(100% - 2px);min-width:190px;background:#23262c;border:1px solid #2f333c;border-radius:8px;padding:4px;z-index:3}
.hub-ac[hidden]{display:none}
.hub-ac button{display:flex;align-items:center;gap:10px;width:100%;background:none;border:0;color:#e6e7ea;font:inherit;font-size:14px;padding:5px 10px;border-radius:6px;cursor:pointer;text-align:left}
.hub-ac button.sel,.hub-ac button:hover{background:#2e323a}
.hub-ac .hub-dot{width:12px;height:12px}
`;
  const style = document.createElement('style');
  style.id = 'hubStyle';
  style.textContent = CSS;
  document.head.appendChild(style);

  const screen = document.createElement('section');
  screen.id = 'hubScreen';
  screen.hidden = true;
  screen.setAttribute('aria-label', 'Hub: AI agent hive');
  screen.innerHTML = `
    <div class="hub-utils">
      <button type="button" id="hubDemo" title="Load a sample hive: Lead plus Terrain, Gameplay and Assets">Load demo hive</button>
      <button type="button" id="hubReset" title="Back to Lead only">Reset</button>
    </div>
    <div class="hub-stage" id="hubStage"></div>
    <div class="hub-bottom">
      <div class="hub-log" id="hubLog" hidden></div>
      <div class="hub-ac" id="hubAc" hidden role="listbox"></div>
      <div class="hub-inputrow">
        <input id="hubInput" type="text" autocomplete="off" spellcheck="false" maxlength="500" placeholder="Message an agent with @  ·  e.g. @Lead abort @Terrain and move to plaza" aria-label="Message an agent">
        <button type="button" id="hubSend">Send</button>
      </div>
    </div>`;
  document.body.appendChild(screen);

  const $ = (id) => document.getElementById(id);
  const stage = $('hubStage'), log = $('hubLog'), input = $('hubInput'), ac = $('hubAc');
  let state = { agents: [], messages: [], inChargeId: 'lead' };
  let open = false, ws = null, wsRetry = 0, pollTimer = null;
  let acItems = [], acIndex = 0, acStart = -1;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const refText = (s) => esc(s).replace(/@([A-Za-z0-9_\-]+)/g, '<span class="hub-ref">@$1</span>');

  async function api(path, opts) {
    const r = await fetch('/api/hub' + path, opts);
    if (!r.ok) throw new Error('Hub HTTP ' + r.status);
    return r.json();
  }
  const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  function applyState(st) {
    if (!st || !Array.isArray(st.agents)) return;
    state = st;
    render();
  }

  function dot(color, cls) { return `<span class="hub-dot${cls ? ' ' + cls : ''}" style="background:${esc(color)}"></span>`; }

  function statusBadge(a) {
    if (a.status === 'aborted') return '<span class="hub-status aborted">aborted</span>';
    if (a.status === 'completed') return '<span class="hub-status completed">completed</span>';
    return '';
  }

  function abortBtn(a) {
    return a.status === 'working' ? `<button type="button" class="hub-abort" data-abort="${esc(a.id)}" title="Abort ${esc(a.name)}'s current task">Abort</button>` : '';
  }

  function leadCard(a) {
    const n = a.completedCount || 0;
    return `<div class="hub-lead" data-agent="${esc(a.id)}">
      <button type="button" class="hub-head" data-mention="${esc(a.name)}" title="Message @${esc(a.name)}">${dot(a.color)}<span class="hub-name">${esc(a.name)}</span>${a.inCharge ? '<span class="hub-pill">In charge</span>' : ''}</button>
      <div class="hub-box">
        <div class="hub-task">${refText(a.currentTask || 'Ready to coordinate')}</div>
        <div class="hub-meta"><b>${a.progress | 0}%</b><span>·</span><span>${n} completed</span>${abortBtn(a)}</div>
        <div class="hub-bar"><i style="width:${Math.max(0, Math.min(100, a.progress | 0))}%"></i></div>
      </div>
    </div>`;
  }

  function workerCard(a) {
    const done = (a.completedTasks || []).length ? a.completedTasks.join(', ') : 'none yet';
    const task = a.status === 'aborted' && a.note ? a.note : (a.currentTask || (a.note || 'Idle'));
    const pivotNote = a.status !== 'aborted' && a.note && /pivot/i.test(a.note) ? `<div class="hub-meta">${refText(a.note)}</div>` : '';
    return `<div class="hub-agent" data-agent="${esc(a.id)}">
      <button type="button" class="hub-head" data-mention="${esc(a.name)}" title="Message @${esc(a.name)}">${dot(a.color)}<span class="hub-name">${esc(a.name)}</span>${a.inCharge ? '<span class="hub-pill">In charge</span>' : ''}</button>
      <div class="hub-box">
        <div class="hub-task">${refText(task)}</div>
        ${pivotNote}
        <div class="hub-meta"><span>Progress: ${a.progress | 0}%</span><span>·</span><span>Done: ${esc(done)}</span>${abortBtn(a)}</div>
      </div>
    </div>`;
  }

  function render() {
    const agents = state.agents || [];
    const top = agents.find((a) => a.inCharge) || agents.find((a) => a.role === 'lead') || agents[0];
    const workers = agents.filter((a) => a !== top);
    let html = top ? leadCard(top) : '';
    if (workers.length) html += '<div class="hub-workers">' + workers.map(workerCard).join('') + '</div>';
    else html += '<div class="hub-empty">No worker agents yet. Ask @Lead to spawn one, e.g. “@Lead spawn Terrain”, or load the demo hive.</div>';
    stage.innerHTML = html;

    const msgs = state.messages || [];
    log.hidden = msgs.length === 0;
    log.innerHTML = msgs.map((m) => `<div class="hub-msg ${m.kind === 'user' ? 'user' : ''}">${dot(m.kind === 'user' ? '#6f747e' : m.color)}<span class="hub-who">${esc(m.from)}</span><span>${refText(m.text)}</span></div>`).join('');
    log.scrollTop = log.scrollHeight;
  }

  // ---------- tab ----------
  const tab = document.createElement('span');
  tab.className = 'tab';
  tab.id = 'tabHub';
  tab.title = 'Hub: see what each AI agent is doing, who is in charge, and chat with @mentions';
  tab.textContent = 'Hub';
  const tabsEl = document.querySelector('.tabs');
  function placeTab() {
    if (!tabsEl) return;
    const agentTab = document.getElementById('pluginTab-ai-agent');
    const anchor = agentTab || document.getElementById('tabScript');
    if (!anchor) { if (tab.parentNode !== tabsEl) tabsEl.appendChild(tab); return; }
    if (anchor.nextSibling !== tab) anchor.after(tab);
  }
  placeTab();
  if (tabsEl) new MutationObserver(placeTab).observe(tabsEl, { childList: true });

  let prevOn = [];
  function showHub() {
    if (open) return;
    open = true;
    prevOn = [...document.querySelectorAll('.tabs .tab.on')].filter((t) => t !== tab);
    document.querySelectorAll('.tabs .tab.on').forEach((t) => t.classList.remove('on'));
    tab.classList.add('on');
    screen.hidden = false;
    document.body.classList.add('hub-open');
    refresh();
    connect();
    setTimeout(() => input.focus(), 0);
  }
  function hideHub(restoreTabs = true) {
    if (!open) return;
    open = false;
    screen.hidden = true;
    document.body.classList.remove('hub-open');
    tab.classList.remove('on');
    closeAc();
    if (restoreTabs) prevOn.forEach((t) => { if (t.isConnected) t.classList.add('on'); });
    prevOn = [];
    requestAnimationFrame(() => dispatchEvent(new Event('resize')));
  }
  tab.onclick = () => { if (open) hideHub(); else showHub(); };
  tabsEl?.addEventListener('click', (e) => {
    const t = e.target.closest?.('.tab');
    if (t && t !== tab && open) hideHub(false);
  }, true);
  addEventListener('meshforge-workspace-change', () => { if (open) hideHub(false); });

  async function refresh() {
    try { applyState(await api('/state')); } catch (e) { /* backend offline: keep last state */ }
  }

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    try {
      const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      ws = new WebSocket(proto + location.host + '/hub');
    } catch { ws = null; startPoll(); return; }
    ws.onopen = () => { wsRetry = 0; stopPoll(); };
    ws.onmessage = (ev) => {
      try { const m = JSON.parse(ev.data); if (m.type === 'state') applyState(m.state); } catch { /* ignore */ }
    };
    ws.onclose = () => { ws = null; if (open) { startPoll(); setTimeout(connect, Math.min(8000, 1000 * ++wsRetry)); } };
    ws.onerror = () => { try { ws?.close(); } catch { /* ignore */ } };
  }
  function startPoll() { if (!pollTimer) pollTimer = setInterval(() => { if (open) refresh(); }, 2000); }
  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

  // ---------- actions ----------
  stage.addEventListener('click', async (e) => {
    const ab = e.target.closest?.('[data-abort]');
    if (ab) {
      try { const r = await post('/agents/' + encodeURIComponent(ab.dataset.abort) + '/abort', { by: 'You' }); applyState(r.state); } catch { /* ignore */ }
      return;
    }
    const head = e.target.closest?.('[data-mention]');
    if (head) {
      input.value = '@' + head.dataset.mention + ' ';
      input.focus();
      closeAc();
    }
  });
  $('hubDemo').onclick = async () => { try { applyState((await post('/demo')).state); } catch { /* ignore */ } };
  $('hubReset').onclick = async () => { try { applyState((await post('/reset')).state); } catch { /* ignore */ } };

  async function send() {
    const text = input.value.trim();
    if (!text) return;
    closeAc();
    input.value = '';
    try { const r = await post('/chat', { text, from: 'You' }); applyState(r.state); } catch { input.value = text; }
    input.focus();
  }
  $('hubSend').onclick = send;

  // ---------- @ autocomplete ----------
  function mentionChoices() {
    const list = (state.agents || []).map((a) => ({ name: a.name, color: a.color }));
    list.push({ name: 'all', color: '#9ca3af' });
    return list;
  }
  function updateAc() {
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos);
    const m = before.match(/(^|\s)@([A-Za-z0-9_\-]*)$/);
    if (!m) { closeAc(); return; }
    const q = m[2].toLowerCase();
    acStart = pos - m[2].length - 1;
    acItems = mentionChoices().filter((c) => c.name.toLowerCase().startsWith(q));
    if (!acItems.length) { closeAc(); return; }
    acIndex = Math.min(acIndex, acItems.length - 1);
    if (acIndex < 0) acIndex = 0;
    ac.innerHTML = acItems.map((c, i) => `<button type="button" role="option" data-i="${i}" class="${i === acIndex ? 'sel' : ''}">${dot(c.color)}<span>@${esc(c.name)}</span></button>`).join('');
    ac.hidden = false;
  }
  function closeAc() { ac.hidden = true; acItems = []; acIndex = 0; acStart = -1; }
  function pickAc(i) {
    const c = acItems[i];
    if (!c || acStart < 0) return;
    const pos = input.selectionStart ?? input.value.length;
    const tail = input.value.slice(pos).replace(/^[^\s]*/, '');
    input.value = input.value.slice(0, acStart) + '@' + c.name + ' ' + tail;
    const caret = acStart + c.name.length + 2;
    closeAc();
    input.focus();
    input.setSelectionRange(caret, caret);
  }
  ac.addEventListener('mousedown', (e) => {
    const b = e.target.closest?.('[data-i]');
    if (b) { e.preventDefault(); pickAc(Number(b.dataset.i)); }
  });
  input.addEventListener('input', () => { acIndex = 0; updateAc(); });
  input.addEventListener('click', updateAc);
  input.addEventListener('blur', () => setTimeout(closeAc, 120));
  input.addEventListener('keydown', (e) => {
    if (!ac.hidden && acItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); acIndex = (acIndex + 1) % acItems.length; updateAc(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); acIndex = (acIndex - 1 + acItems.length) % acItems.length; updateAc(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAc(acIndex); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeAc(); return; }
    }
    if (e.key === 'Enter') { e.preventDefault(); send(); }
    e.stopPropagation();
  });
  input.addEventListener('keyup', (e) => e.stopPropagation());

  window.MeshForge = window.MeshForge || {};
  window.MeshForge.hub = {
    open: showHub, close: hideHub, refresh,
    get isOpen() { return open; },
    state: () => state,
  };
}
