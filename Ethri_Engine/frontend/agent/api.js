// @ts-check
// World API. One entry point for the wizard, the in-page panel, and Agent Link.
// Original MIT code.

import { perceive } from './perception.js';
import { BUDGET, OP_SCOPE, createBudget, hasScope, scopeError } from './scopes.js';
import { validatePlayConfig } from '../runtime/playconfig.js';
import { admitSessionBody, isSessionBody } from '../runtime/session.js';

/** The person at the editor. They are the world owner for this prototype. */
export function humanPrincipal() {
  return {
    id: 'owner',
    kind: 'human',
    role: 'owner',
    scopes: ['world:read', 'play', 'build', 'admin', 'generate', 'script'],
  };
}

function fail(code, message, hint) {
  return { ok: false, code, message, hint };
}

/**
 * @param {{ world: any, possession: any, companion: any, getConfig: Function, setConfig: Function, start: Function, stop: Function, sceneIndex: Function, applyBuild?: Function }} deps
 */
export function createWorldApi(deps) {
  const budget = createBudget(BUDGET.opsPerSecond);
  /** @type {Map<string, string>} */
  const bound = new Map();
  /** @type {{ principalId: string, session: string|null, events: string[], throttleMs: number, radius: number, bodyId: string|null, last: Record<string, number>, near: Set<string> }[]} */
  const subs = [];
  /** @type {((msg: object) => void)|null} */
  let relay = null;
  /** @type {Map<string, { fn: Function, scope: string }>} */
  const extraOps = new Map();
  /** @type {object[]} */
  const undo = [];

  deps.world.onEvent((ev) => deliver(ev));

  function setRelay(fn) { relay = fn; }

  function deliver(ev) {
    for (const sub of subs) {
      const names = sub.events;
      const wantNear = names.some((name) => String(name).startsWith('near'));
      const wanted = names.includes(ev.name) || (wantNear && ev.name === 'near');
      if (!wanted) continue;
      if (ev.name === 'near' && sub.radius && ev.data?.dist > sub.radius) continue;
      const stamp = deps.world.clock;
      const always = ev.name === 'intent.done' || ev.name === 'intent.failed' || ev.name === 'play.started' || ev.name === 'play.stopped';
      if (!always && sub.throttleMs > 0 && sub.last[ev.name] != null && (stamp - sub.last[ev.name]) < sub.throttleMs / 1000) continue;
      sub.last[ev.name] = stamp;
      relay?.({ t: 'event', name: ev.name, v: ev.v, data: ev.data, session: sub.session });
    }
  }

  function scanNear() {
    for (const sub of subs) {
      if (!sub.events.some((name) => String(name).startsWith('near'))) continue;
      const body = deps.world.get(sub.bodyId);
      if (!body) continue;
      const seen = new Set();
      for (const other of deps.world.entities()) {
        if (other.id === body.id || !other.alive) continue;
        const a = body.transform.position;
        const b = other.transform.position;
        const dist = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        if (dist > (sub.radius || 8)) continue;
        seen.add(other.id);
        if (!sub.near.has(other.id)) {
          deps.world.emit('near', { id: body.id, other: other.id, dist: Math.round(dist * 10) / 10, radius: sub.radius || 8 });
        }
      }
      sub.near = seen;
    }
  }

  function call(principal, op, args) {
    if (!principal || typeof principal !== 'object' || !Array.isArray(principal.scopes)) {
      return fail('INVALID', 'The caller has no principal.', 'pass {id, kind, scopes}');
    }
    if (!budget.allow(principal.id, Date.now() / 1000)) {
      return fail('RATE', 'Too many calls this second.', 'stay under 20 operations per second');
    }
    const extra = extraOps.get(op);
    const scope = OP_SCOPE[op] || extra?.scope;
    if (!scope) return fail('INVALID', 'Unknown operation.', 'use world.summary, perceive, body.bind, act, subscribe, play.configure, play.start, play.stop, or build.batch');
    const pack = args || {};
    if (op === 'play.configure' && pack.mode === 'build' && !hasScope(principal, 'build')) return scopeError(op, 'build');
    if (op === 'build.batch') {
      if (!hasScope(principal, 'build')) return scopeError(op, 'build');
      if (deps.world.mode === 'explore' && !hasScope(principal, 'admin')) {
        return fail('SCOPE', 'build.batch is refused while the mode is explore.', 'switch the play mode to build, or use an admin token');
      }
    } else if (!hasScope(principal, scope)) {
      return scopeError(op, scope);
    }
    try {
      return dispatch(principal, op, pack);
    } catch (err) {
      return fail('INVALID', err?.message || 'The call failed.', 'check the arguments');
    }
  }

  function registerOps(ops, scope = 'script') {
    for (const [name, fn] of Object.entries(ops || {})) if (!OP_SCOPE[name] && typeof fn === 'function') extraOps.set(name, { fn, scope });
  }

  function dispatch(principal, op, args) {
    const extra = extraOps.get(op);
    if (extra) return extra.fn(principal, args);
    if (op === 'world.summary') {
      return { ok: true, v: deps.world.version, counts: deps.world.counts(), mode: deps.world.mode, playing: deps.world.playing };
    }
    if (op === 'perceive') {
      const body = args.body || bound.get(principal.id) || null;
      const view = perceive(deps.world, { ...args, body });
      return { ok: true, ...view };
    }
    if (op === 'subscribe') {
      const events = Array.isArray(args.events) ? args.events.map(String) : [];
      subs.push({
        principalId: principal.id,
        session: args.session || null,
        events,
        throttleMs: Number.isFinite(+args.throttleMs) ? +args.throttleMs : 250,
        radius: Number.isFinite(+args.radius) ? +args.radius : 8,
        bodyId: args.bodyId || bound.get(principal.id) || null,
        last: {},
        near: new Set(),
      });
      return { ok: true };
    }
    if (op === 'body.bind') return bind(principal, args);
    if (op === 'body.unbind') return unbind(args);
    if (op === 'act') return act(args);
    if (op === 'play.configure') return configure(args);
    if (op === 'play.start') return deps.start();
    if (op === 'play.stop') return deps.stop();
    if (op === 'build.batch') return build(args);
    return fail('INVALID', 'Unknown operation.', 'the op is not in this slice');
  }

  function bind(principal, args) {
    if (!deps.world.playing) return fail('NOT_PLAYING', 'Play is not running.', 'press Play first');
    let id = args.actorId || null;
    if (args.spawnCompanion) {
      const existing = deps.world.entities().find((e) => e.type === 'ai_agent' && (e.driverKind === 'reflex' || e.driverKind == null || e.driverId === principal.id));
      if (existing && (existing.driverKind === 'reflex' || !existing.driverKind)) id = existing.id;
      else if (!existing) {
        const room = admitSessionBody(deps.world.entities(), 1);
        if (!room.ok) return room;
        const owner = deps.world.entities().find((e) => e.type === 'character');
        const base = owner?.transform.position || [0, 0, 0];
        const made = deps.world.add({
          id: 'comp_' + (deps.world.entities().length + 1),
          type: 'ai_agent',
          name: 'Companion',
          position: [base[0] + 1.2, base[1], base[2] - 1],
          tags: [],
          components: [{ type: 'agent', defaultDriver: 'reflex', followDistance: 2.5, catchUpDistance: 30 }],
        });
        made.ownerId = owner?.id || null;
        made.role = 'companion';
        id = made.id;
        deps.world.emit('spawned', { id });
      } else {
        id = existing.id;
      }
    }
    const entity = deps.world.get(id);
    if (!entity) return fail('NOT_FOUND', 'No actor to bind.', 'pass actorId or spawnCompanion: true');
    const nextRole = args.role || 'companion';
    if (!isSessionBody(entity) && isSessionBody({ type: entity.type, role: nextRole, alive: entity.alive })) {
      const room = admitSessionBody(deps.world.entities(), 1);
      if (!room.ok) return room;
    }
    const { AgentDriver } = deps.drivers;
    const driver = AgentDriver();
    const held = deps.possession.possess(entity.id, driver);
    if (!held.ok) return held;
    entity.role = nextRole;
    if (!entity.ownerId) {
      const owner = deps.world.entities().find((e) => e.type === 'character' && e.id !== entity.id);
      entity.ownerId = owner?.id || null;
    }
    bound.set(principal.id, entity.id);
    driver.ownerPrincipal = principal.id;
    return { ok: true, bodyId: entity.id, v: deps.world.version };
  }

  function unbind(args) {
    const entity = deps.world.get(args.bodyId);
    if (!entity) return fail('NOT_FOUND', 'No body.', 'the body id came from body.bind');
    deps.companion.cancel(entity.id);
    const result = deps.possession.unpossess(entity.id);
    if (!result.ok) return result;
    entity.role = 'companion';
    return { ok: true, v: deps.world.version };
  }

  function act(args) {
    if (!deps.world.playing) return fail('NOT_PLAYING', 'Play is not running.', 'press Play first');
    const entity = deps.world.get(args.bodyId);
    if (!entity) return fail('NOT_FOUND', 'No body for that act.', 'bind the companion first');
    const intent = args.intent || {};
    const known = ['move_to', 'follow', 'look_at', 'say', 'emote', 'interact', 'stop', 'wait'];
    if (!known.includes(intent.kind)) {
      return fail('INVALID', 'Unknown intent.', 'use move_to, follow, look_at, say, emote, interact, stop, or wait');
    }
    if (intent.kind === 'stop') {
      deps.companion.cancel(entity.id);
    }
    const queued = deps.companion.enqueue(entity.id, intent);
    if (!queued.ok) return queued;
    return { ok: true, intentId: queued.intentId, v: deps.world.version };
  }

  function configure(args) {
    const cfg = deps.normalize ? deps.normalize(args) : args;
    const checked = validatePlayConfig(cfg, deps.sceneIndex());
    if (!checked.ok) {
      return {
        ok: false,
        code: 'INVALID',
        errors: checked.errors,
        message: checked.errors[0]?.message || 'Play setup is incomplete.',
        hint: 'finish the step named in errors[].step',
      };
    }
    deps.setConfig(cfg);
    deps.world.mode = cfg.mode;
    return { ok: true, errors: [] };
  }

  function build(args) {
    const ops = Array.isArray(args.ops) ? args.ops : null;
    if (!ops) return fail('INVALID', 'build.batch needs ops.', 'pass ops: [{op: place|set|remove}]');
    if (ops.length > BUDGET.maxBuildOps) {
      return fail('INVALID', 'A batch can hold 200 ops.', 'split the batch');
    }
    const before = deps.world.snapshot();
    const ids = [];
    for (const op of ops) {
      if (op.op === 'place') {
        const draft = { type: op.type || 'static', role: op.role || null, alive: true };
        if (isSessionBody(draft)) {
          const room = admitSessionBody(deps.world.entities(), 1);
          if (!room.ok) {
            deps.world.restore(before);
            return room;
          }
        }
        const entity = deps.world.add({
          id: op.id,
          type: op.type || 'static',
          name: op.name || 'Placed',
          position: op.position || op.pos || [0, 0, 0],
          tags: op.tags || [],
          components: op.components || [],
        });
        ids.push(entity.id);
        deps.world.emit('spawned', { id: entity.id });
      } else if (op.op === 'set') {
        const entity = deps.world.get(op.id);
        if (!entity) {
          deps.world.restore(before);
          return fail('NOT_FOUND', 'No actor ' + op.id + '.', 'place it before set');
        }
        if (op.position || op.pos) {
          const p = op.position || op.pos;
          entity.transform.position[0] = +p[0] || 0;
          entity.transform.position[1] = +p[1] || 0;
          entity.transform.position[2] = +p[2] || 0;
        }
        if (op.name) entity.name = String(op.name);
        if (Array.isArray(op.tags)) entity.tags = op.tags.map(String);
        deps.world.touch(entity.id, 'set');
        ids.push(entity.id);
      } else if (op.op === 'remove') {
        if (!deps.world.get(op.id)) {
          deps.world.restore(before);
          return fail('NOT_FOUND', 'No actor ' + op.id + '.', 'the id is not in the world');
        }
        deps.world.remove(op.id);
        deps.world.emit('removed', { id: op.id });
        ids.push(op.id);
      } else {
        deps.world.restore(before);
        return fail('INVALID', 'Unknown build op.', 'use place, set, or remove');
      }
    }
    undo.push(before);
    deps.applyBuild?.(ops, ids);
    return { ok: true, ids, v: deps.world.version };
  }

  function undoLastBuild() {
    const snap = undo.pop();
    if (!snap) return { ok: false, code: 'INVALID', message: 'Nothing to undo.', hint: 'build.batch pushes one undo step' };
    deps.world.restore(snap);
    return { ok: true, v: deps.world.version };
  }

  const api = { call, registerOps, setRelay, scanNear, undoLastBuild, get subs() { return subs; } };
  return api;
}
