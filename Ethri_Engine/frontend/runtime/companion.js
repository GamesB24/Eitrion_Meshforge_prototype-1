// @ts-check
// Companion reflex (no model calls) and the multi-tick intent executor.
// Original MIT code.

import { createIntentBook } from '../agent/intents.js';

const ARRIVE = 0.45;
const DEFAULT_FOLLOW = 2.5;
const DEFAULT_CATCH = 30;
const SAY_LIMIT = 280;
// Matches the Face program in dynmat.js. Kept here so the headless runtime does not import the shader file.
export const EMOTES = ['blank', 'smile', 'confused', 'error', 'oh'];

export function agentSettings(entity) {
  const comp = (entity?.components || []).find((c) => c && c.type === 'agent' && c.enabled !== false);
  return {
    label: comp?.agentLabel || entity?.name || 'Companion',
    driver: comp?.defaultDriver || 'reflex',
    followDistance: Number.isFinite(+comp?.followDistance) ? +comp.followDistance : DEFAULT_FOLLOW,
    catchUpDistance: Number.isFinite(+comp?.catchUpDistance) ? +comp.catchUpDistance : DEFAULT_CATCH,
    allowBuild: comp?.allowBuild === true,
  };
}

function flat(a, b) {
  return Math.hypot((a[0] || 0) - (b[0] || 0), (a[2] || 0) - (b[2] || 0));
}

function yawToward(from, to) {
  return Math.atan2((to[0] || 0) - from[0], (to[2] || 0) - from[2]) * 180 / Math.PI;
}

function wishToward(from, to, speedScale = 1) {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const d = Math.hypot(dx, dz) || 1;
  return { moveX: (dx / d) * speedScale, moveZ: (dz / d) * speedScale, yaw: yawToward(from, to) };
}

/**
 * @param {object} world
 * @param {{ nav?: object|null, now?: Function }} [opts]
 */
export function createCompanion(world, opts = {}) {
  /** @type {Map<string, { id: string, bodyId: string, kind: string, args: object, started: number, deadline: number }>} */
  const jobs = new Map();
  const now = () => (opts.now ? opts.now() : world.clock);
  const book = opts.book || createIntentBook({ now });

  function fail(job, code, message, hint) {
    jobs.delete(job.id);
    book.complete(job.id);
    const entity = world.get(job.bodyId);
    if (entity) {
      entity.intentId = null;
      entity.intentKind = null;
    }
    world.emit('intent.failed', { id: job.bodyId, intentId: job.id, code, message, hint });
    return { ok: false, code, message, hint };
  }

  function done(job, extra = {}) {
    jobs.delete(job.id);
    book.complete(job.id);
    const entity = world.get(job.bodyId);
    if (entity) {
      entity.intentId = null;
      entity.intentKind = null;
      entity.wish = null;
    }
    world.emit('intent.done', { id: job.bodyId, intentId: job.id, kind: job.kind, ...extra });
    return { ok: true, intentId: job.id };
  }

  function enqueue(bodyId, intent, timeoutSec = 20) {
    const entity = world.get(bodyId);
    if (!entity) return { ok: false, code: 'NOT_FOUND', message: 'No body.', hint: 'bind a companion first' };
    const kind = String(intent?.kind || '');
    if (kind === 'say' && String(intent.text || '').length > SAY_LIMIT) {
      return { ok: false, code: 'INVALID', message: 'say text is longer than 280 characters.', hint: 'shorten the line' };
    }
    if (kind === 'emote' && !EMOTES.includes(String(intent.expression || intent.name || ''))) {
      return { ok: false, code: 'INVALID', message: 'Unknown expression.', hint: 'use ' + EMOTES.join(', ') };
    }
    if (kind === 'wait' && (!(+intent.seconds >= 0) || +intent.seconds > 10)) {
      return { ok: false, code: 'INVALID', message: 'wait seconds must be from 0 to 10.', hint: 'pass seconds: 1' };
    }
    const booked = book.add(bodyId, intent, timeoutSec);
    if (!booked.ok) return booked;
    const id = booked.intentId;
    const job = {
      id,
      bodyId,
      kind,
      args: { ...intent },
      started: now(),
      deadline: now() + Math.max(0.1, timeoutSec),
    };
    jobs.set(id, job);
    entity.intentId = id;
    entity.intentKind = kind;
    return { ok: true, intentId: id };
  }

  function cancel(bodyId) {
    book.cancel(bodyId);
    for (const job of [...jobs.values()]) {
      if (job.bodyId === bodyId) jobs.delete(job.id);
    }
    const entity = world.get(bodyId);
    if (entity) {
      entity.intentId = null;
      entity.intentKind = null;
      entity.wish = null;
    }
  }

  function resolvePos(args) {
    if (Array.isArray(args.pos)) return args.pos.slice(0, 3);
    if (args.target) {
      const other = world.get(args.target);
      if (!other) return null;
      return other.transform.position.slice();
    }
    return null;
  }

  function steer(entity, target, distance) {
    const nav = opts.getNav?.() || opts.nav || null;
    const pos = entity.transform.position;
    const dist = flat(pos, target);
    if (nav && !nav.lineOfSight(pos[0], pos[2], target[0], target[2]) && dist > distance + 0.2) {
      const path = nav.findPath(pos[0], pos[2], target[0], target[2]);
      if (!path.length) return { blocked: true };
      const next = path.length > 1 ? path[1] : path[0];
      return { wish: wishToward(pos, [next[0], pos[1], next[1]]), dist };
    }
    return { wish: wishToward(pos, target), dist };
  }

  function applyJob(entity, job) {
    const kind = job.kind;
    if (kind === 'stop') {
      entity.wish = { moveX: 0, moveZ: 0, yaw: entity.yaw };
      return done(job);
    }
    if (kind === 'wait') {
      entity.wish = { moveX: 0, moveZ: 0, yaw: entity.yaw };
      if (now() - job.started >= (+job.args.seconds || 0)) return done(job);
      return null;
    }
    if (kind === 'say') {
      const text = String(job.args.text || '').slice(0, SAY_LIMIT);
      world.emit('heard', { id: entity.id, speaker: entity.id, text, owner: entity.ownerId });
      return done(job, { text });
    }
    if (kind === 'emote') {
      const expression = String(job.args.expression || job.args.name || 'blank');
      world.emit('emote', { id: entity.id, expression });
      return done(job, { expression });
    }
    if (kind === 'look_at') {
      const target = resolvePos(job.args);
      if (!target) return fail(job, 'NOT_FOUND', 'Nothing to look at.', 'pass target or pos');
      const want = yawToward(entity.transform.position, target);
      let delta = ((want - entity.yaw + 540) % 360) - 180;
      const step = Math.max(-12, Math.min(12, delta));
      entity.yaw += step;
      entity.transform.rotation[1] = entity.yaw;
      entity.wish = { moveX: 0, moveZ: 0, yaw: entity.yaw };
      if (Math.abs(delta) < 4) return done(job);
      return null;
    }
    if (kind === 'interact') {
      const target = world.get(job.args.target);
      if (!target) return fail(job, 'NOT_FOUND', 'No actor to interact with.', 'pass an actor id');
      const dist = flat(entity.transform.position, target.transform.position);
      if (dist > 2.5) {
        return fail(job, 'BLOCKED', 'Too far to interact.', 'target is ' + dist.toFixed(1) + ' m away; use move_to first');
      }
      world.emit('interacted', { id: target.id, by: entity.id, name: target.name });
      return done(job);
    }
    if (kind === 'follow' || kind === 'move_to') {
      const target = kind === 'follow'
        ? (world.get(job.args.target)?.transform?.position || null)
        : resolvePos(job.args);
      if (!target) return fail(job, 'NOT_FOUND', 'No target.', 'pass target or pos');
      const distance = kind === 'follow' ? (Number.isFinite(+job.args.distance) ? +job.args.distance : agentSettings(entity).followDistance) : ARRIVE;
      const steered = steer(entity, target, distance);
      if (steered.blocked) return fail(job, 'BLOCKED', 'No walkable path.', 'the straight line is blocked and the grid has no route');
      if (steered.dist <= distance) {
        entity.wish = { moveX: 0, moveZ: 0, yaw: yawToward(entity.transform.position, target) };
        entity.yaw = entity.wish.yaw;
        return done(job);
      }
      entity.wish = steered.wish;
      return null;
    }
    return fail(job, 'INVALID', 'Unknown intent ' + kind + '.', 'use move_to, follow, look_at, say, emote, interact, stop, or wait');
  }

  function reflex(entity) {
    const owner = world.get(entity.ownerId);
    if (!owner) return;
    const settings = agentSettings(entity);
    const dist = flat(entity.transform.position, owner.transform.position);
    if (dist > settings.catchUpDistance) {
      const offset = settings.followDistance;
      entity.transform.position[0] = owner.transform.position[0] + offset;
      entity.transform.position[1] = owner.transform.position[1];
      entity.transform.position[2] = owner.transform.position[2];
      entity.wish = { moveX: 0, moveZ: 0, yaw: yawToward(entity.transform.position, owner.transform.position) };
      world.touch(entity.id, 'catchup');
      return;
    }
    if (dist > settings.followDistance) {
      const steered = steer(entity, owner.transform.position, settings.followDistance);
      entity.wish = steered.blocked ? { moveX: 0, moveZ: 0, yaw: entity.yaw } : steered.wish;
    } else {
      entity.wish = { moveX: 0, moveZ: 0, yaw: yawToward(entity.transform.position, owner.transform.position) };
      entity.yaw = entity.wish.yaw;
      entity.transform.rotation[1] = entity.yaw;
    }
  }

  function tick() {
    const t = now();
    for (const job of [...jobs.values()]) {
      if (t > job.deadline) {
        fail(job, 'TIMEOUT', 'The intent ran too long.', 'try a closer target or send stop');
        continue;
      }
      const entity = world.get(job.bodyId);
      if (!entity) {
        jobs.delete(job.id);
        continue;
      }
      applyJob(entity, job);
    }
    for (const entity of world.entities()) {
      if (entity.type !== 'ai_agent' || !entity.alive) continue;
      if (entity.driverKind !== 'reflex' && entity.driverKind !== 'agent') continue;
      if (entity.intentId) continue;
      reflex(entity);
    }
    for (const entity of world.entities()) {
      if (!entity.wish) continue;
      if (entity.driverKind === 'player') continue;
      entity.intent = {
        moveX: entity.wish.moveX || 0,
        moveZ: entity.wish.moveZ || 0,
        yaw: entity.wish.yaw ?? entity.yaw,
        pitch: 0,
        jump: false,
        sprint: false,
        interact: false,
      };
    }
  }

  function onHeard(ev) {
    const speaker = ev.data?.speaker;
    for (const entity of world.entities()) {
      if (entity.type !== 'ai_agent') continue;
      if (speaker && speaker !== entity.id) {
        const other = world.get(speaker);
        if (other) {
          entity.yaw = yawToward(entity.transform.position, other.transform.position);
          entity.transform.rotation[1] = entity.yaw;
        }
      }
    }
  }

  return { enqueue, cancel, tick, onHeard, get jobs() { return jobs; } };
}

/** The owner speaking emits owner.said for companions that follow them. */
export function noteOwnerSpeech(world, ownerId, text) {
  world.emit('owner.said', { id: ownerId, text: String(text || '').slice(0, SAY_LIMIT) });
  world.emit('heard', { id: ownerId, speaker: ownerId, text: String(text || '').slice(0, SAY_LIMIT) });
}
