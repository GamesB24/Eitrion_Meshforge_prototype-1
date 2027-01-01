// @ts-check
// Character movement. Numbers are the defaults; a movement component can replace them.
// Original MIT code. Rapier applies the slide, the slope limit, and the step.

export const MOVEMENT_DEFAULTS = {
  walk: 3.5,
  run: 6.5,
  jump: 5.5,
  gravity: -20,
  stepHeight: 0.35,
  killY: -50,
  airControl: 0.3,
};

export function movementOf(entity) {
  const comp = (entity?.components || []).find((c) => c && c.type === 'movement' && c.enabled !== false);
  return {
    walk: num(comp?.walk, MOVEMENT_DEFAULTS.walk),
    run: num(comp?.run, MOVEMENT_DEFAULTS.run),
    jump: num(comp?.jump, MOVEMENT_DEFAULTS.jump),
    gravity: num(comp?.gravity, MOVEMENT_DEFAULTS.gravity),
    stepHeight: num(comp?.stepHeight, MOVEMENT_DEFAULTS.stepHeight),
    killY: num(comp?.killY, MOVEMENT_DEFAULTS.killY),
    airControl: clamp(num(comp?.airControl, MOVEMENT_DEFAULTS.airControl), 0, 1),
  };
}

function num(value, fallback) {
  return Number.isFinite(+value) ? +value : fallback;
}
function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

/**
 * @param {object} world
 * @param {object|null} physics
 * @param {number} dt
 * @param {{ onEvent?: Function }} [hooks]
 */
export function stepCharacters(world, physics, dt, hooks = {}) {
  const stepDt = dt || 0;
  for (const entity of world.entities()) {
    if (!entity.alive) continue;
    if (entity.type !== 'character' && entity.type !== 'ai_agent') continue;
    if (!entity.intent && !entity.wish) continue;
    const intent = entity.intent || { moveX: 0, moveZ: 0, yaw: entity.yaw, jump: false, sprint: false };
    const move = movementOf(entity);
    const wishX = +intent.moveX || 0;
    const wishZ = +intent.moveZ || 0;
    const wishLen = Math.hypot(wishX, wishZ);
    const speed = intent.sprint ? move.run : move.walk;
    let targetX = 0;
    let targetZ = 0;
    if (wishLen > 1e-4) {
      targetX = wishX / wishLen * speed;
      targetZ = wishZ / wishLen * speed;
    }
    const control = entity.grounded ? 1 : move.airControl;
    if (entity.grounded) {
      entity.velocity.x = targetX;
      entity.velocity.z = targetZ;
    } else {
      entity.velocity.x += (targetX - entity.velocity.x) * control;
      entity.velocity.z += (targetZ - entity.velocity.z) * control;
    }
    if (entity.grounded && intent.jump) {
      entity.velocity.y = move.jump;
      entity.grounded = false;
      hooks.onEvent?.('jumped', { id: entity.id });
    } else if (!entity.grounded) {
      entity.velocity.y += move.gravity * stepDt;
    } else if (entity.velocity.y < 0) {
      entity.velocity.y = 0;
    }
    const disp = {
      x: entity.velocity.x * stepDt,
      y: entity.velocity.y * stepDt,
      z: entity.velocity.z * stepDt,
    };
    let feet = {
      x: entity.transform.position[0] + disp.x,
      y: entity.transform.position[1] + disp.y,
      z: entity.transform.position[2] + disp.z,
      grounded: entity.grounded,
    };
    if (physics?.moveCharacter) {
      physics.moveCharacter(entity.id, disp, { snap: entity.velocity.y <= 0 });
    } else {
      entity.transform.position[0] = feet.x;
      entity.transform.position[1] = feet.y;
      entity.transform.position[2] = feet.z;
    }
    if (wishLen > 0.2) {
      entity.yaw = Math.atan2(wishX, wishZ) * 180 / Math.PI;
      entity.transform.rotation[1] = entity.yaw;
    } else if (Number.isFinite(+intent.yaw)) {
      entity.yaw = +intent.yaw;
      entity.transform.rotation[1] = entity.yaw;
    }
    entity._move = move;
    void feet;
    void control;
  }
}

/** Call after physics.step so kinematic bodies have their new translations. */
export function syncCharacters(world, physics, hooks = {}) {
  if (!physics?.feetOf) return;
  for (const entity of world.entities()) {
    if (entity.type !== 'character' && entity.type !== 'ai_agent') continue;
    const feet = physics.feetOf(entity.id);
    if (!feet) continue;
    const was = entity.grounded;
    entity.transform.position[0] = feet.x;
    entity.transform.position[1] = feet.y;
    entity.transform.position[2] = feet.z;
    entity.grounded = !!feet.grounded;
    if (entity.grounded && entity.velocity.y < 0) entity.velocity.y = 0;
    if (!was && entity.grounded && entity.wasGrounded === false) hooks.onEvent?.('landed', { id: entity.id });
    entity.wasGrounded = entity.grounded;
    const killY = entity._move?.killY ?? MOVEMENT_DEFAULTS.killY;
    if (feet.y < killY) {
      hooks.onEvent?.('fell_out', { id: entity.id, y: feet.y });
      const at = entity.respawnAt || [0, 0, 0];
      entity.transform.position[0] = at[0];
      entity.transform.position[1] = at[1];
      entity.transform.position[2] = at[2];
      entity.velocity.x = 0;
      entity.velocity.y = 0;
      entity.velocity.z = 0;
      entity.grounded = false;
      physics.teleport?.(entity.id, at);
    }
  }
}
