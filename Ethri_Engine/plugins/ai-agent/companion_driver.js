// Companion driver for the built-in AI panel.
// Live provider calls are optional and spend credit. Tests pass a mock request.
// Original MIT code. Tool calls are read from the provider payload, not from a regex.

export const COMPANION_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'perceive',
      description: 'Read a compact text view of the world around the companion.',
      parameters: { type: 'object', properties: { radius: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'act',
      description: 'Queue one intent: move_to, follow, look_at, interact, or stop.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string' },
          target: { type: 'string' },
          pos: { type: 'array' },
          distance: { type: 'number' },
        },
        required: ['kind'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'say',
      description: 'Speak one short line, at most 280 characters.',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: 'Wait up to 10 seconds.',
      parameters: { type: 'object', properties: { seconds: { type: 'number' } }, required: ['seconds'] },
    },
  },
];

export const COMPANION_EVENTS = ['owner.said', 'intent.failed', 'near'];

export function companionSystemPrompt() {
  return 'You are the companion actor in a MeshForge play session. Call exactly one tool. The tools are perceive, act, say, and wait. Do not write code. Do not invent tools. Do not put a command in the message text.';
}

export function buildCompanionRequest(perceiveText, eventName, data) {
  return {
    messages: [
      { role: 'system', content: companionSystemPrompt() },
      { role: 'user', content: String(perceiveText || '') + '\nevent: ' + eventName + ' ' + JSON.stringify(data || {}).slice(0, 500) },
    ],
    tools: COMPANION_TOOLS,
  };
}

/** Provider tool_calls only. Message text is ignored on purpose. */
export function toolCallsFrom(data) {
  const calls = Array.isArray(data?.tool_calls) ? data.tool_calls : [];
  return calls.map((call) => {
    const name = call.name || call.function?.name || '';
    let args = call.arguments || call.function?.arguments || {};
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    return { name, arguments: args };
  }).filter((call) => COMPANION_TOOLS.some((tool) => tool.function.name === call.name));
}

/**
 * Event-driven companion. `request` is the provider. Nothing here uses a timer.
 * @param {{ call: Function, bodyId?: string, request: Function }} opts
 */
export function createPanelDriver(opts) {
  let calls = 0;
  async function onEvent(name, data) {
    if (!COMPANION_EVENTS.includes(name)) return { ok: false, skipped: true };
    calls += 1;
    const seen = opts.call('perceive', { format: 'text', body: opts.bodyId });
    const text = seen?.text || seen?.self || '';
    const reply = await opts.request(buildCompanionRequest(text, name, data));
    const applied = [];
    for (const call of toolCallsFrom(reply)) {
      if (call.name === 'perceive') applied.push(opts.call('perceive', { format: 'text', ...(call.arguments || {}) }));
      else if (call.name === 'say') applied.push(opts.call('act', { bodyId: opts.bodyId, intent: { kind: 'say', text: String(call.arguments?.text || '').slice(0, 280) } }));
      else if (call.name === 'wait') applied.push(opts.call('act', { bodyId: opts.bodyId, intent: { kind: 'wait', seconds: Math.min(10, +call.arguments?.seconds || 0) } }));
      else if (call.name === 'act') applied.push(opts.call('act', { bodyId: opts.bodyId, intent: call.arguments || {} }));
    }
    return { ok: true, calls, applied };
  }
  return { onEvent, prompt: companionSystemPrompt(), tools: COMPANION_TOOLS, get calls() { return calls; } };
}

/**
 * How many provider calls a scripted walk produces. Each listened event is one call.
 * There is no interval. Legacy brain polling is about 40 calls per minute at 1.5 s.
 * @param {{ t: number, name: string }[]} script events inside a 300 second walk
 */
export async function runScriptedWalk(driver, script) {
  const ordered = [...script].sort((a, b) => a.t - b.t);
  for (const event of ordered) await driver.onEvent(event.name, event.data || {});
  return driver.calls;
}
