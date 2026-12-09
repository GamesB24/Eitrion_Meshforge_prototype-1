// @ts-check
// Possession. One driver per body. Every driver writes the same Intent. Original MIT code.

/**
 * @typedef {Object} Intent
 * @property {number} moveX
 * @property {number} moveZ
 * @property {number} yaw
 * @property {number} pitch
 * @property {boolean} jump
 * @property {boolean} sprint
 * @property {boolean} interact
 */

/** @returns {Intent} */
export function blankIntent(partial = {}) {
  return {
    moveX: +partial.moveX || 0,
    moveZ: +partial.moveZ || 0,
    yaw: Number.isFinite(+partial.yaw) ? +partial.yaw : 0,
    pitch: Number.isFinite(+partial.pitch) ? +partial.pitch : 0,
    jump: !!partial.jump,
    sprint: !!partial.sprint,
    interact: !!partial.interact,
  };
}

let driverSeq = 1;

export function PlayerDriver(readInput) {
  const id = 'drv_' + (driverSeq++);
  return {
    id,
    kind: 'player',
    read(yawDeg) {
      const frame = readInput?.() || {};
      const yaw = (yawDeg || 0) * Math.PI / 180;
      const forward = -(+frame.moveZ || 0);
      const strafe = +frame.moveX || 0;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      return blankIntent({
        moveX: strafe * cos + forward * sin,
        moveZ: forward * cos - strafe * sin,
        yaw: yawDeg || 0,
        pitch: frame.pitch || 0,
        jump: !!frame.jump,
        sprint: !!frame.sprint,
        interact: !!frame.interact,
      });
    },
  };
}

export function AgentDriver() {
  const id = 'drv_' + (driverSeq++);
  return {
    id,
    kind: 'agent',
    /** @type {Intent|null} */
    pending: null,
    push(intent) { this.pending = blankIntent(intent); },
    read(yawDeg) {
      const intent = this.pending || blankIntent({ yaw: yawDeg || 0 });
      return intent;
    },
  };
}

export function ScriptDriver(session) {
  const id = 'drv_' + (driverSeq++);
  return {
    id,
    kind: 'script',
    session: session || null,
    read(yawDeg) {
      const raw = session?.intent?.() || {};
      return blankIntent({ ...raw, yaw: raw.yaw ?? yawDeg ?? 0 });
    },
  };
}

export function IdleDriver() {
  const id = 'drv_' + (driverSeq++);
  return { id, kind: 'idle', read(yawDeg) { return blankIntent({ yaw: yawDeg || 0 }); } };
}

export function ReflexDriver() {
  const id = 'drv_' + (driverSeq++);
  return {
    id,
    kind: 'reflex',
    /** @type {Intent|null} */
    pending: null,
    push(intent) { this.pending = blankIntent(intent); },
    read(yawDeg) { return this.pending || blankIntent({ yaw: yawDeg || 0 }); },
  };
}

const YIELD = new Set(['idle', 'reflex', null]);

/**
 * @param {import('./world.js').ReturnType<import('./world.js').createWorld>} world
 */
export function createPossession(world) {
  /** @type {Map<string, {id:string,kind:string,read:Function,push?:Function}>} */
  const drivers = new Map();

  function possess(entityId, driver) {
    const entity = world.get(entityId);
    if (!entity) {
      return { ok: false, code: 'NOT_FOUND', message: 'No body with that id.', hint: 'bind a companion or pass an actor id that exists' };
    }
    const held = drivers.get(entityId);
    if (held && held !== driver && !YIELD.has(held.kind)) {
      return {
        ok: false,
        code: 'TAKEN',
        message: 'Another driver holds ' + entityId + '.',
        hint: 'unbind the current driver before possessing this body',
      };
    }
    drivers.set(entityId, driver);
    entity.driverKind = driver.kind;
    entity.driverId = driver.id;
    entity.controller = null;
    world.touch(entityId, 'possess');
    return { ok: true, bodyId: entityId, driver: driver.kind };
  }

  function unpossess(entityId) {
    const entity = world.get(entityId);
    if (!entity) return { ok: false, code: 'NOT_FOUND', message: 'No body with that id.', hint: 'the body id came from body.bind' };
    drivers.delete(entityId);
    const reflex = ReflexDriver();
    drivers.set(entityId, reflex);
    entity.driverKind = 'reflex';
    entity.driverId = reflex.id;
    world.touch(entityId, 'unpossess');
    return { ok: true, bodyId: entityId, driver: reflex };
  }

  function driverOf(entityId) {
    return drivers.get(entityId) || null;
  }

  function readAll() {
    for (const [id, driver] of drivers) {
      const entity = world.get(id);
      if (!entity || !entity.alive) continue;
      entity.intent = driver.read(entity.yaw);
    }
  }

  return { possess, unpossess, driverOf, readAll };
}
