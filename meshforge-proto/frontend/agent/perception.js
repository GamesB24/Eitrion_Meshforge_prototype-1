// @ts-check
// Compact perception text. Token counts here are chars ÷ 4, not a tokenizer. Original MIT code.

function pos(entity) {
  const p = entity?.transform?.position || [0, 0, 0];
  return [round(p[0]), round(p[1]), round(p[2])];
}
function round(n) {
  return Math.round((+n || 0) * 10) / 10;
}

export function bearingDeg(self, other) {
  const a = self.transform.position;
  const b = other.transform.position;
  const world = Math.atan2(b[0] - a[0], b[2] - a[2]) * 180 / Math.PI;
  let rel = world - (self.yaw || 0);
  rel = ((rel % 360) + 360) % 360;
  return Math.round(rel);
}

export function distanceM(self, other) {
  const a = self.transform.position;
  const b = other.transform.position;
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * One line describing the bound body.
 * @param {object} world
 * @param {string} [bodyId]
 */
export function selfLine(world, bodyId) {
  const entity = bodyId ? world.get(bodyId) : null;
  if (!entity) return 'self: (none)';
  const p = pos(entity);
  const mode = entity.role || entity.driverKind || 'idle';
  const owner = entity.ownerId || '-';
  const intent = entity.intentKind || (entity.driverKind === 'reflex' ? 'follow' : '-');
  return 'self: ' + entity.id + ' ' + entity.type + ' "' + entity.name + '" pos(' + p[0] + ',' + p[1] + ',' + p[2] + ') yaw ' + Math.round(entity.yaw || 0) + ' mode=' + mode + ' owner=' + owner + ' intent=' + intent;
}

/**
 * @param {object} world
 * @param {{ body?: string, radius?: number, limit?: number, kinds?: string[] }} [query]
 */
export function nearbyRows(world, query = {}) {
  const radius = Number.isFinite(+query.radius) ? +query.radius : 15;
  const limit = Number.isFinite(+query.limit) ? +query.limit : 12;
  const kinds = query.kinds || null;
  const self = query.body ? world.get(query.body) : null;
  const origin = self || { transform: { position: [0, 0, 0] }, yaw: 0, id: '' };
  const rows = [];
  for (const entity of world.entities()) {
    if (!entity.alive || entity.id === origin.id) continue;
    if (kinds && !kinds.includes(entity.type)) continue;
    const dist = self ? distanceM(self, entity) : Math.hypot(...entity.transform.position);
    if (dist > radius) continue;
    rows.push({
      id: entity.id,
      kind: entity.type,
      name: entity.name,
      dist: round(dist),
      brg: self ? bearingDeg(self, entity) : 0,
      tags: (entity.tags || []).filter((t) => t !== 'team:' + (entity.team || '')).slice(0, 4),
      entity,
    });
  }
  rows.sort((a, b) => a.dist - b.dist);
  return rows.slice(0, limit);
}

export function formatNearby(rows) {
  const header = 'id        kind      name          dist  brg  tags';
  const lines = rows.map((row) => {
    const tags = row.tags.length ? row.tags.join(',') : '-';
    return pad(row.id, 10) + pad(row.kind, 10) + pad('"' + row.name + '"', 14) + pad(String(row.dist), 6) + pad(String(row.brg), 5) + tags;
  });
  return [header, ...lines].join('\n');
}

function pad(text, n) {
  const s = String(text);
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

export function formatEvents(events) {
  if (!events?.length) return '';
  const bits = events.slice(-8).map((ev) => {
    if (ev.name === 'heard' || ev.name === 'owner.said') return (ev.data?.speaker || ev.data?.id || 'someone') + ' said "' + (ev.data?.text || '') + '"';
    if (ev.name === 'interacted') return (ev.data?.id || 'actor') + ' opened';
    return ev.name;
  });
  const since = events[0].v;
  return 'events since ' + since + ': ' + bits.join('; ');
}

/**
 * chars ÷ 4. This is an estimate, not a tokenizer count.
 * @param {string} text
 */
export function estimateTokens(text) {
  const chars = String(text || '').length;
  return { chars, tokensEstimate: chars / 4, note: 'chars ÷ 4, not a tokenizer count' };
}

/**
 * @param {object} world
 * @param {{ body?: string, radius?: number, limit?: number, kinds?: string[], since?: number, format?: 'text'|'json' }} query
 */
export function perceive(world, query = {}) {
  const rows = nearbyRows(world, query);
  const events = world.eventsSince(query.since || 0);
  const self = selfLine(world, query.body);
  if (query.format === 'json') {
    return {
      v: world.version,
      self: world.get(query.body) ? { id: query.body, line: self } : null,
      nearby: rows.map(({ entity, ...row }) => row),
      events,
    };
  }
  const nearby = formatNearby(rows);
  const ev = formatEvents(events);
  const text = 'v=' + world.version + ' ' + self + '\n' + nearby + (ev ? '\n' + ev : '');
  return { v: world.version, self, nearby, events, text, tokens: estimateTokens(text) };
}
