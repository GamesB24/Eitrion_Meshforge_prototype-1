// @ts-check
// Spawn points and respawn. Original MIT code.

import { DEFAULT_COMPANION_OFFSET } from './playconfig.js';

export function isSpawnEntity(entity) {
  if (!entity) return false;
  return !!(entity.spawn || (entity.tags || []).includes('spawn'));
}

export function listSpawnEntities(entities) {
  return (entities || []).filter(isSpawnEntity);
}

function posOf(entity) {
  const p = entity?.transform?.position || entity?.position || [0, 0, 0];
  return [+p[0] || 0, +p[1] || 0, +p[2] || 0];
}

/**
 * @param {import('./playconfig.js').PlayConfig} cfg
 * @param {object[]} entities
 * @returns {{ spawnId: string|null, player: { position: number[], yaw: number }, companion: { position: number[], yaw: number } }}
 */
export function assignSpawn(cfg, entities) {
  const spawns = listSpawnEntities(entities);
  const wanted = cfg?.spawnId || null;
  const slot = cfg?.spawn?.slot;
  const spawn = spawns.find((s) => s.id === wanted)
    || spawns.find((s) => slot != null && s.slot === slot)
    || spawns[0]
    || null;
  const base = spawn ? posOf(spawn) : [0, 0, 0];
  const offset = (cfg?.spawn?.companionOffset)
    || spawn?.companionOffset
    || DEFAULT_COMPANION_OFFSET;
  return {
    spawnId: spawn?.id || null,
    player: { position: base.slice(), yaw: spawn?.yaw || 0 },
    companion: {
      position: [base[0] + (+offset[0] || 0), base[1] + (+offset[1] || 0), base[2] + (+offset[2] || 0)],
      yaw: spawn?.yaw || 0,
    },
  };
}

/**
 * Put an entity back on its spawn transform and clear its velocity.
 * @param {object} entity
 * @param {{ position: number[], yaw?: number }} [at]
 */
export function respawn(entity, at) {
  if (!entity) return null;
  const position = (at?.position || entity.respawnAt || entity.transform.position).slice();
  entity.transform.position[0] = position[0];
  entity.transform.position[1] = position[1];
  entity.transform.position[2] = position[2];
  entity.yaw = at?.yaw || 0;
  entity.transform.rotation[1] = entity.yaw;
  entity.velocity.x = 0;
  entity.velocity.y = 0;
  entity.velocity.z = 0;
  entity.grounded = false;
  entity.alive = true;
  return entity;
}
