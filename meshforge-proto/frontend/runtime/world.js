// @ts-check
// Headless world store. Entities are data. three.js is not imported. Original MIT code.

const DELTA_RING = 512;
const EVENT_RING = 256;

/**
 * @typedef {Object} Transform
 * @property {number[]} position
 * @property {number[]} rotation
 * @property {number[]} scale
 */

/**
 * @typedef {Object} Entity
 * @property {string} id
 * @property {string} type
 * @property {string} name
 * @property {Transform} transform
 * @property {object[]} components
 * @property {null} controller
 * @property {string[]} tags
 * @property {boolean} spawn
 * @property {number|null} slot
 * @property {number[]|null} companionOffset
 * @property {number} yaw
 * @property {number} pitch
 * @property {{x:number,y:number,z:number}} velocity
 * @property {boolean} grounded
 * @property {boolean} wasGrounded
 * @property {string[]} hooks
 * @property {string|null} ownerId
 * @property {string|null} role
 * @property {string|null} driverKind
 * @property {string|null} driverId
 * @property {object|null} intent
 * @property {string|null} intentId
 * @property {string|null} intentKind
 * @property {object|null} wish
 * @property {boolean} alive
 * @property {number[]|null} respawnAt
 */

/** @returns {Entity} */
export function blankEntity(partial = {}) {
  const p = partial || {};
  const position = Array.isArray(p.position) ? p.position.slice(0, 3) : (p.transform?.position || [0, 0, 0]).slice(0, 3);
  const rotation = Array.isArray(p.rotation) ? p.rotation.slice(0, 3) : (p.transform?.rotation || [0, 0, 0]).slice(0, 3);
  return {
    id: String(p.id || ''),
    type: String(p.type || 'static'),
    name: String(p.name || p.id || 'Actor'),
    transform: {
      position: [+position[0] || 0, +position[1] || 0, +position[2] || 0],
      rotation: [+rotation[0] || 0, +rotation[1] || 0, +rotation[2] || 0],
      scale: (p.transform?.scale || p.scale || [1, 1, 1]).slice(0, 3).map((n) => (+n || 1)),
    },
    components: Array.isArray(p.components) ? p.components.map((c) => ({ ...c })) : [],
    controller: null,
    tags: Array.isArray(p.tags) ? p.tags.map((t) => String(t)) : [],
    spawn: !!(p.spawn || (p.tags || []).includes('spawn')),
    slot: Number.isFinite(+p.slot) ? (+p.slot | 0) : null,
    companionOffset: Array.isArray(p.companionOffset) ? p.companionOffset.slice(0, 3).map((n) => +n || 0) : null,
    yaw: Number.isFinite(+p.yaw) ? +p.yaw : (+rotation[1] || 0),
    pitch: Number.isFinite(+p.pitch) ? +p.pitch : 0,
    velocity: { x: 0, y: 0, z: 0 },
    grounded: false,
    wasGrounded: false,
    hooks: Array.isArray(p.hooks) ? p.hooks.map((h) => String(h)) : [],
    ownerId: p.ownerId ? String(p.ownerId) : null,
    role: p.role ? String(p.role) : null,
    driverKind: p.driverKind ? String(p.driverKind) : null,
    driverId: p.driverId ? String(p.driverId) : null,
    intent: null,
    intentId: null,
    intentKind: null,
    wish: null,
    alive: p.alive !== false,
    respawnAt: Array.isArray(p.respawnAt) ? p.respawnAt.slice(0, 3) : null,
  };
}

function cloneData(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createWorld() {
  /** @type {Map<string, Entity>} */
  const entities = new Map();
  /** @type {{v:number,id:string,op:string,entity:Entity|null}[]} */
  const deltas = [];
  /** @type {{v:number,t:number,name:string,data:object}[]} */
  const events = [];
  /** @type {((ev: {v:number,t:number,name:string,data:object}) => void)[]} */
  const listeners = [];
  let version = 0;
  let clock = 0;
  let mode = 'explore';
  let playing = false;

  function bump(id, op, entity) {
    version += 1;
    deltas.push({ v: version, id, op, entity: entity ? cloneData(entity) : null });
    if (deltas.length > DELTA_RING) deltas.shift();
    return version;
  }

  function add(raw) {
    const entity = blankEntity(raw);
    if (!entity.id) entity.id = 'ent_' + (entities.size + 1);
    entities.set(entity.id, entity);
    bump(entity.id, 'spawned', entity);
    return entity;
  }

  function get(id) {
    return entities.get(String(id || '')) || null;
  }

  function touch(id, op = 'set') {
    const entity = get(id);
    if (!entity) return 0;
    return bump(entity.id, op, entity);
  }

  function remove(id) {
    const entity = get(id);
    if (!entity) return false;
    entities.delete(entity.id);
    bump(entity.id, 'removed', null);
    return true;
  }

  function clear() {
    for (const id of [...entities.keys()]) remove(id);
  }

  /**
   * @param {number} v
   * @returns {{v:number,id:string,op:string,entity:Entity|null,truncated?:boolean}[]}
   */
  function changesSince(v) {
    const from = +v || 0;
    if (deltas.length && from < deltas[0].v - 1) {
      return deltas.map((row, i) => (i === 0 ? { ...row, truncated: true } : row));
    }
    return deltas.filter((row) => row.v > from);
  }

  function eventsSince(v) {
    const from = +v || 0;
    return events.filter((row) => row.v > from);
  }

  function emit(name, data) {
    version += 1;
    const ev = { v: version, t: clock, name: String(name), data: data || {} };
    events.push(ev);
    if (events.length > EVENT_RING) events.shift();
    deltas.push({ v: version, id: data?.id || '', op: 'event:' + name, entity: null });
    if (deltas.length > DELTA_RING) deltas.shift();
    for (const fn of listeners) {
      try { fn(ev); } catch { /* a listener must not stop the tick */ }
    }
    return ev;
  }

  function onEvent(fn) {
    listeners.push(fn);
    return () => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function snapshot() {
    return {
      version,
      clock,
      mode,
      playing,
      entities: [...entities.values()].map((entity) => cloneData(entity)),
    };
  }

  function restore(snap) {
    entities.clear();
    deltas.length = 0;
    events.length = 0;
    if (!snap) {
      version = 0;
      clock = 0;
      mode = 'explore';
      playing = false;
      return;
    }
    version = snap.version || 0;
    clock = snap.clock || 0;
    mode = snap.mode || 'explore';
    playing = !!snap.playing;
    for (const row of snap.entities || []) {
      const entity = blankEntity(row);
      entity.yaw = row.yaw || 0;
      entity.pitch = row.pitch || 0;
      entity.velocity = { ...(row.velocity || { x: 0, y: 0, z: 0 }) };
      entity.grounded = !!row.grounded;
      entity.ownerId = row.ownerId || null;
      entity.role = row.role || null;
      entity.driverKind = row.driverKind || null;
      entity.driverId = row.driverId || null;
      entity.intentKind = row.intentKind || null;
      entity.respawnAt = row.respawnAt || null;
      entity.alive = row.alive !== false;
      entities.set(entity.id, entity);
    }
  }

  function counts() {
    const out = { character: 0, ai_agent: 0, npc: 0, static: 0, spawn: 0 };
    for (const entity of entities.values()) {
      if (out[entity.type] != null) out[entity.type] += 1;
      else if (entity.type !== 'level' && entity.type !== 'camera') out.static += 1;
      if (entity.spawn || entity.tags.includes('spawn')) out.spawn += 1;
    }
    return out;
  }

  return {
    add, get, touch, remove, clear, emit, onEvent, changesSince, eventsSince, snapshot, restore, counts,
    entities() { return [...entities.values()]; },
    setClock(t) { clock = t; },
    get version() { return version; },
    get clock() { return clock; },
    get mode() { return mode; },
    set mode(value) { mode = value === 'build' ? 'build' : 'explore'; },
    get playing() { return playing; },
    set playing(value) { playing = !!value; },
  };
}
