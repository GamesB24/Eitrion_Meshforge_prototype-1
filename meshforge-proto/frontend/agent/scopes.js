// @ts-check
// Permission scopes for the World API. Original MIT code.

export const SCOPES = ['world:read', 'play', 'build', 'admin', 'generate', 'script'];

/** Op name to the scope it requires. play.configure and build.batch have extra rules in the API. */
export const OP_SCOPE = {
  'world.summary': 'world:read',
  perceive: 'world:read',
  subscribe: 'world:read',
  'body.bind': 'play',
  'body.unbind': 'play',
  act: 'play',
  'play.configure': 'play',
  'play.start': 'play',
  'play.stop': 'play',
  'build.batch': 'build',
};

export const BUDGET = {
  opsPerSecond: 20,
  maxIntents: 8,
  maxBuildOps: 200,
};

export function hasScope(principal, scope) {
  const scopes = principal?.scopes || [];
  if (scopes.includes('admin') && scope !== 'generate') return true;
  return scopes.includes(scope);
}

export function scopeError(op, scope) {
  return {
    ok: false,
    code: 'SCOPE',
    message: op + ' needs the ' + scope + ' scope.',
    hint: scope === 'build'
      ? 'this token is play-only; build ops are refused'
      : 'ask for a token that includes ' + scope,
  };
}

export function createBudget(limit = BUDGET.opsPerSecond) {
  /** @type {Map<string, { tokens: number, t: number }>} */
  const buckets = new Map();
  function allow(id, now) {
    const key = String(id || 'anon');
    const t = Number.isFinite(+now) ? +now : Date.now() / 1000;
    let row = buckets.get(key);
    if (!row) {
      row = { tokens: limit, t };
      buckets.set(key, row);
    }
    const dt = Math.max(0, t - row.t);
    row.t = t;
    row.tokens = Math.min(limit, row.tokens + dt * limit);
    if (row.tokens < 1) return false;
    row.tokens -= 1;
    return true;
  }
  return { allow };
}
