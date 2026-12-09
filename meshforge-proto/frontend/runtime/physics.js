// @ts-check
// Rapier wrapper. The page loads the vendored Apache-2.0 module through the import map.
// Node tests fall back to the same file by path. Original MIT code around that module.

const CHARACTER_OFFSET = 0.01;
const MAX_SLOPE = 45 * Math.PI / 180;
const SNAP_TO_GROUND = 0.3;
const AUTOSTEP_MIN_WIDTH = 0.2;

let rapierPromise = null;

export async function loadRapier() {
  if (!rapierPromise) {
    rapierPromise = (async () => {
      let mod;
      try {
        mod = await import('@dimforge/rapier3d-compat');
      } catch {
        mod = await import('../vendor/rapier/rapier.mjs');
      }
      const R = mod.default || mod;
      await R.init();
      return R;
    })();
  }
  return rapierPromise;
}

function vec(R, x, y, z) {
  return { x, y, z };
}

/**
 * @param {{ gravity?: {x:number,y:number,z:number} }} [opts]
 */
export async function initPhysics(opts = {}) {
  const started = performance.now();
  const R = await loadRapier();
  const g = opts.gravity || { x: 0, y: -20, z: 0 };
  const world = new R.World(g);
  world.timestep = 1 / 30;
  /** @type {Map<string, any>} */
  const bodies = new Map();
  /** @type {Map<number, string>} */
  const byHandle = new Map();
  /** @type {Set<number>} */
  const sensors = new Set();
  const initMs = performance.now() - started;

  function remember(id, collider, sensor) {
    byHandle.set(collider.handle, id);
    if (sensor) sensors.add(collider.handle);
  }

  function addFixed(id, desc, position, sensor) {
    const body = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z));
    const collider = world.createCollider(desc, body);
    remember(id, collider, sensor);
    bodies.set(id, { id, kind: 'fixed', body, collider, sensor: !!sensor });
    return bodies.get(id);
  }

  /**
   * @param {{ id: string, shape?: string, position: number[], rotation?: number[], size?: number[], vertices?: Float32Array, indices?: Uint32Array, sensor?: boolean }} spec
   */
  function addCollider(spec) {
    const shape = spec.shape || 'box';
    const size = spec.size || [0.5, 0.5, 0.5];
    const sensor = !!spec.sensor || shape === 'none';
    const position = {
      x: +spec.position?.[0] || 0,
      y: +spec.position?.[1] || 0,
      z: +spec.position?.[2] || 0,
    };
    if (shape === 'none') return null;
    let desc;
    if (shape === 'sphere' || shape === 'ball') {
      desc = R.ColliderDesc.ball(Math.max(0.05, Math.abs(size[0]) || 0.5));
    } else if (shape === 'capsule') {
      const radius = Math.max(0.05, Math.abs(size[0]) || 0.3);
      const half = Math.max(0.05, Math.abs(size[1]) || 0.6);
      desc = R.ColliderDesc.capsule(half, radius);
    } else if ((shape === 'complex' || shape === 'trimesh') && spec.vertices && spec.indices) {
      desc = R.ColliderDesc.trimesh(spec.vertices, spec.indices);
    } else {
      desc = R.ColliderDesc.cuboid(
        Math.max(0.01, Math.abs(size[0]) || 0.5),
        Math.max(0.01, Math.abs(size[1]) || 0.5),
        Math.max(0.01, Math.abs(size[2]) || 0.5),
      );
    }
    if (sensor && desc.setSensor) desc.setSensor(true);
    return addFixed(spec.id, desc, position, sensor);
  }

  /**
   * Kinematic character. `position` is the feet. The capsule centre sits above them.
   */
  function addCharacter(spec) {
    const radius = Math.max(0.05, spec.radius || 0.3);
    const halfHeight = Math.max(0.05, spec.halfHeight || 0.6);
    const feetOffset = halfHeight + radius;
    const stepHeight = spec.stepHeight == null ? 0.35 : spec.stepHeight;
    const px = +spec.position?.[0] || 0;
    const py = (+spec.position?.[1] || 0) + feetOffset;
    const pz = +spec.position?.[2] || 0;
    const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(px, py, pz));
    const collider = world.createCollider(R.ColliderDesc.capsule(halfHeight, radius), body);
    const controller = world.createCharacterController(CHARACTER_OFFSET);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setMaxSlopeClimbAngle(MAX_SLOPE);
    controller.enableAutostep(Math.max(0, stepHeight), AUTOSTEP_MIN_WIDTH, true);
    controller.enableSnapToGround(SNAP_TO_GROUND);
    controller.setSlideEnabled(true);
    remember(spec.id, collider, false);
    const rec = {
      id: spec.id, kind: 'character', body, collider, controller, feetOffset, radius, halfHeight, pending: null,
    };
    bodies.set(spec.id, rec);
    return rec;
  }

  function filterFor(selfHandle) {
    return (other) => other.handle !== selfHandle && !sensors.has(other.handle);
  }

  function moveCharacter(id, disp, opts = {}) {
    const rec = bodies.get(id);
    if (!rec || rec.kind !== 'character') return null;
    if (opts.snap === false) rec.controller.disableSnapToGround();
    else rec.controller.enableSnapToGround(SNAP_TO_GROUND);
    rec.controller.computeColliderMovement(rec.collider, {
      x: disp.x || 0, y: disp.y || 0, z: disp.z || 0,
    }, undefined, undefined, filterFor(rec.collider.handle));
    const moved = rec.controller.computedMovement();
    const t = rec.body.translation();
    rec.pending = {
      x: t.x + moved.x,
      y: t.y + moved.y,
      z: t.z + moved.z,
      grounded: !!rec.controller.computedGrounded(),
      mx: moved.x, my: moved.y, mz: moved.z,
    };
    return rec.pending;
  }

  function step() {
    for (const rec of bodies.values()) {
      if (rec.kind === 'character' && rec.pending) rec.body.setNextKinematicTranslation(rec.pending);
    }
    world.step();
  }

  function feetOf(id) {
    const rec = bodies.get(id);
    if (!rec) return null;
    const t = rec.body.translation();
    const offset = rec.feetOffset || 0;
    return {
      x: t.x,
      y: t.y - offset,
      z: t.z,
      grounded: rec.pending ? !!rec.pending.grounded : false,
    };
  }

  function teleport(id, feet) {
    const rec = bodies.get(id);
    if (!rec) return;
    const next = {
      x: feet[0],
      y: feet[1] + (rec.feetOffset || 0),
      z: feet[2],
    };
    rec.body.setTranslation(next, true);
    rec.body.setNextKinematicTranslation(next);
    rec.pending = null;
  }

  function castRay(origin, dir, maxToi, ignoreIds) {
    const ray = new R.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z },
    );
    const ignore = ignoreIds && ignoreIds.length ? new Set(ignoreIds) : null;
    const pred = ignore
      ? (collider) => !ignore.has(byHandle.get(collider.handle))
      : undefined;
    const hit = world.castRay(ray, maxToi, true, undefined, undefined, undefined, undefined, pred);
    if (!hit) return null;
    const id = byHandle.get(hit.collider.handle) || null;
    return {
      id,
      toi: hit.timeOfImpact,
      point: {
        x: origin.x + dir.x * hit.timeOfImpact,
        y: origin.y + dir.y * hit.timeOfImpact,
        z: origin.z + dir.z * hit.timeOfImpact,
      },
    };
  }

  function overlapSphere(center, radius) {
    let hit = false;
    const shape = new R.Ball(radius);
    world.intersectionsWithShape(
      { x: center.x, y: center.y, z: center.z },
      { x: 0, y: 0, z: 0, w: 1 },
      shape,
      (collider) => {
        const id = byHandle.get(collider.handle);
        const rec = id ? bodies.get(id) : null;
        if (!rec || rec.kind === 'character' || rec.sensor) return true;
        hit = true;
        return false;
      },
    );
    return hit;
  }

  function idAt(handle) {
    return byHandle.get(handle) || null;
  }

  return {
    R, world, initMs, addCollider, addCharacter, moveCharacter, step, feetOf, teleport, castRay, overlapSphere, idAt,
    get ready() { return true; },
  };
}

void vec;
