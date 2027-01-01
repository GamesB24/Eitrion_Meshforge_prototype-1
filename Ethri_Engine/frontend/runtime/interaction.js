// @ts-check
// Interaction ray. 2.5 m from the camera in first person, from the chest in third.
// Original MIT code.

export const INTERACT_RANGE = 2.5;

export function isInteractable(entity) {
  if (!entity || entity.type === 'level') return false;
  if ((entity.tags || []).includes('interactable')) return true;
  if ((entity.hooks || []).includes('onInteract')) return true;
  return false;
}

/**
 * Nearest interactable whose centre lies close to the ray segment.
 * @param {object[]} entities
 * @param {{x:number,y:number,z:number}} origin
 * @param {{x:number,y:number,z:number}} dir unit vector
 * @param {number} range
 * @param {string} [ignoreId]
 */
export function focusAlong(entities, origin, dir, range = INTERACT_RANGE, ignoreId) {
  let best = null;
  let bestT = range;
  for (const entity of entities || []) {
    if (!entity.alive || entity.id === ignoreId || !isInteractable(entity)) continue;
    const p = entity.transform.position;
    const cx = p[0];
    const cy = p[1] + 0.8;
    const cz = p[2];
    const vx = cx - origin.x;
    const vy = cy - origin.y;
    const vz = cz - origin.z;
    const t = vx * dir.x + vy * dir.y + vz * dir.z;
    if (t < 0 || t > range) continue;
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const miss = Math.hypot(cx - px, cy - py, cz - pz);
    if (miss > 0.75) continue;
    if (t < bestT) { best = entity; bestT = t; }
  }
  return best ? { id: best.id, name: best.name, distance: bestT, entity: best } : null;
}

export function aimFrom(player, mode) {
  const p = player?.transform?.position || [0, 0, 0];
  const yaw = (player?.yaw || 0) * Math.PI / 180;
  const pitch = (player?.pitch || 0) * Math.PI / 180;
  const dir = {
    x: Math.sin(yaw) * Math.cos(pitch),
    y: Math.sin(pitch),
    z: Math.cos(yaw) * Math.cos(pitch),
  };
  if (mode === 'first') {
    return { origin: { x: p[0], y: p[1] + 1.65, z: p[2] }, dir };
  }
  return { origin: { x: p[0], y: p[1] + 1.2, z: p[2] }, dir };
}

/**
 * @param {object} world
 * @param {{ getPlayer: Function, getMode: Function, consumeInteract: Function, onScript?: Function }} opts
 */
export function createInteraction(world, opts) {
  let focusId = null;

  function update() {
    const player = opts.getPlayer();
    if (!player) return null;
    const mode = opts.getMode() === 'first' ? 'first' : 'third';
    const aim = aimFrom(player, mode);
    const hit = focusAlong(world.entities(), aim.origin, aim.dir, INTERACT_RANGE, player.id);
    const next = hit?.id || null;
    if (next !== focusId) {
      focusId = next;
      world.emit('focus.changed', { id: player.id, focusId: next, name: hit?.name || '' });
    }
    if (opts.consumeInteract?.()) {
      const tp = hit?.entity?.transform?.position;
      world.emit('interact.pressed', { id: player.id, targetId: hit?.id || null, at: tp ? tp.slice() : null });
      if (!hit) return null;
      world.emit('interacted', { id: hit.id, by: player.id, name: hit.name });
      opts.onScript?.(hit.id, 'onInteract', [{ id: player.id, name: player.name, type: player.type }]);
    }
    return hit;
  }

  return {
    update,
    get focusId() { return focusId; },
  };
}
