// @ts-check
// Session body cap. Original MIT code.
// Players, companion agents, and the central agent all count.
// A static mesh is a placement, not a session body.
// The TypeScript session server re-exports this same constant.

/** Hard cap for one play session. */
export const MAX_SESSION_BODIES = 20;

/**
 * @param {{ type?: string, role?: string, alive?: boolean }|null|undefined} entity
 */
export function isSessionBody(entity) {
  if (!entity || entity.alive === false) return false;
  if (entity.role === 'central') return true;
  if (entity.type === 'character' || entity.type === 'ai_agent') return true;
  return false;
}

/**
 * @param {Array<{ type?: string, role?: string, alive?: boolean }>|null|undefined} entities
 */
export function sessionBodyCount(entities) {
  let n = 0;
  for (const entity of entities || []) if (isSessionBody(entity)) n += 1;
  return n;
}

/**
 * @param {Array<{ type?: string, role?: string, alive?: boolean }>} entities
 * @param {number} [adding] how many new session bodies this join or bind would add
 * @returns {{ ok: true, count: number }|{ ok: false, code: string, message: string, hint: string, count: number }}
 */
export function admitSessionBody(entities, adding = 1) {
  const count = sessionBodyCount(entities);
  const extra = Math.max(0, adding | 0);
  if (count + extra > MAX_SESSION_BODIES) {
    return {
      ok: false,
      code: 'FULL',
      count,
      message: 'This session is full (' + count + ' of ' + MAX_SESSION_BODIES + ' bodies).',
      hint: 'a session holds 20 bodies in total: players, companions, and the central agent',
    };
  }
  return { ok: true, count };
}
