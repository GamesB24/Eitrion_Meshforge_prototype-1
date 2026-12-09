// @ts-check
// Page side of Agent Link. Stays quiet until Allow agents is on. Original MIT code.

/**
 * @param {{ api: { call: Function, setRelay: Function }, url?: string, enabled?: Function, WebSocketImpl?: any }} opts
 */
export function createBridge(opts) {
  const url = opts.url || 'ws://127.0.0.1:8000/agent/host';
  let socket = null;
  let delay = 500;
  let timer = 0;
  let stopped = false;
  let linked = false;

  function send(msg) {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg));
  }

  function connect() {
    if (stopped) return;
    if (opts.enabled && !opts.enabled()) return;
    const WS = opts.WebSocketImpl || globalThis.WebSocket;
    if (!WS) return;
    try {
      socket = new WS(url);
    } catch {
      schedule();
      return;
    }
    socket.onopen = () => { delay = 500; linked = true; };
    socket.onclose = () => { linked = false; schedule(); };
    socket.onerror = () => { linked = false; };
    socket.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t !== 'call') return;
      const principal = msg.principal || { id: 'agent', kind: 'agent', scopes: [] };
      const result = opts.api.call(principal, msg.op, { ...(msg.args || {}), session: msg.session });
      Promise.resolve(result).then((body) => {
        send({ t: 'result', id: msg.id, session: msg.session, ...(body || { ok: false, code: 'INVALID', message: 'Empty result.', hint: 'the op returned nothing' }) });
      });
    };
  }

  function schedule() {
    if (stopped || timer) return;
    if (opts.enabled && !opts.enabled()) return;
    timer = setTimeout(() => { timer = 0; connect(); }, delay);
    delay = Math.min(8000, delay * 2);
  }

  opts.api.setRelay((msg) => send(msg));

  function start() {
    stopped = false;
    connect();
  }
  function stop() {
    stopped = true;
    linked = false;
    if (timer) clearTimeout(timer);
    timer = 0;
    try { socket?.close(); } catch { /* already closed */ }
    socket = null;
  }

  return { start, stop, get connected() { return linked; } };
}
