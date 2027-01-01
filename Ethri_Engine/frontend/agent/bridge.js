// @ts-check
// Page side of Agent Link. Connects as soon as the editor starts, so an external agent can
// reach the page in Editor mode, before Play. Original MIT code.
//
// Several MeshForge tabs: the newest connection owns the link. The server closes the tab it
// replaced with code 4001 (and a host.superseded message). That tab stops reconnecting and
// shows "Take Agent Link control" instead of fighting the other tab in a reconnect loop.

export const SUPERSEDED_CODE = 4001;

function makeTabId() {
  try {
    const saved = sessionStorage.getItem('mfAgentTab');
    if (saved) return saved;
    const id = 'tab_' + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem('mfAgentTab', id);
    return id;
  } catch {
    return 'tab_' + Math.random().toString(36).slice(2, 10);
  }
}

/**
 * @param {{ api: { call: Function, setRelay: Function }, url?: string, enabled?: Function, WebSocketImpl?: any, onStatus?: Function, state?: Function }} opts
 */
export function createBridge(opts) {
  const loc = globalThis.location;
  const base = opts.url || (loc && /^https?:$/.test(loc.protocol) ? (loc.protocol === 'https:' ? 'wss://' : 'ws://') + loc.host + '/agent/host' : 'ws://127.0.0.1:8000/agent/host');
  const tabId = makeTabId();
  let socket = null;
  let delay = 500;
  let timer = 0;
  let stopped = true;
  let linked = false;
  let superseded = false;
  let status = 'idle';

  function setStatus(next) {
    if (status === next) return;
    status = next;
    try { opts.onStatus?.(next, { tabId }); } catch { /* the indicator is optional */ }
  }

  function send(msg) {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg));
  }

  function reportState() {
    if (!opts.state) return;
    try { send({ t: 'host.state', state: opts.state() }); } catch { /* state is best effort */ }
  }

  function url() {
    return base + (base.includes('?') ? '&' : '?') + 'tab=' + encodeURIComponent(tabId);
  }

  function markSuperseded() {
    superseded = true;
    linked = false;
    if (timer) clearTimeout(timer);
    timer = 0;
    setStatus('superseded');
  }

  function connect() {
    if (stopped || superseded) return;
    if (opts.enabled && !opts.enabled()) return;
    const WS = opts.WebSocketImpl || globalThis.WebSocket;
    if (!WS) return;
    setStatus(status === 'disconnected' ? 'disconnected' : 'connecting');
    let sock;
    try {
      sock = new WS(url());
    } catch {
      schedule();
      return;
    }
    socket = sock;
    sock.onopen = () => {
      if (socket !== sock) return;
      delay = 500;
      linked = true;
      setStatus('connected');
      reportState();
    };
    sock.onclose = (ev) => {
      if (socket !== sock) return;
      linked = false;
      if (superseded || (ev && ev.code === SUPERSEDED_CODE)) { markSuperseded(); return; }
      setStatus('disconnected');
      schedule();
    };
    sock.onerror = () => { if (socket === sock) linked = false; };
    sock.onmessage = (ev) => {
      if (socket !== sock) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'host.superseded') {
        markSuperseded();
        try { sock.close(); } catch { /* already closed */ }
        return;
      }
      if (msg.t === 'host.welcome') { reportState(); return; }
      if (msg.t !== 'call') return;
      const principal = msg.principal || { id: 'agent', kind: 'agent', scopes: [] };
      const result = opts.api.call(principal, msg.op, { ...(msg.args || {}), session: msg.session });
      Promise.resolve(result).then((body) => {
        send({ t: 'result', id: msg.id, session: msg.session, ...(body || { ok: false, code: 'INVALID', message: 'Empty result.', hint: 'the op returned nothing' }) });
        reportState();
      });
    };
  }

  function schedule() {
    if (stopped || superseded || timer) return;
    if (opts.enabled && !opts.enabled()) return;
    timer = setTimeout(() => { timer = 0; connect(); }, delay);
    timer?.unref?.(); // Node tests: a pending reconnect must not keep the process alive
    delay = Math.min(8000, delay * 2);
  }

  opts.api.setRelay((msg) => send(msg));

  function start() {
    stopped = false;
    if (superseded) return;
    if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
    connect();
  }
  function stop() {
    stopped = true;
    linked = false;
    if (timer) clearTimeout(timer);
    timer = 0;
    const sock = socket;
    socket = null;
    try { sock?.close(); } catch { /* already closed */ }
    setStatus('idle');
  }
  /** Take Agent Link back from the tab that replaced this one. */
  function takeControl() {
    superseded = false;
    stopped = false;
    delay = 500;
    setStatus('connecting');
    connect();
  }

  return {
    start, stop, takeControl, reportState,
    get connected() { return linked; },
    get superseded() { return superseded; },
    get status() { return status; },
    get tabId() { return tabId; },
  };
}
