// @ts-check
// Fixed-step loop. Tests call step(dt). Original MIT code.

export const FIXED_DT = 1 / 30;
export const MAX_SUBSTEPS = 5;

/**
 * Order inside one substep: input, drivers, intents, character, physics, interaction, scripts, events.
 * @param {{ input?: Function, drivers?: Function, intents?: Function, character?: Function, physics?: Function, interaction?: Function, scripts?: Function, events?: Function }} handlers
 */
export function createTicker(handlers = {}) {
  let acc = 0;
  const order = ['input', 'drivers', 'intents', 'character', 'physics', 'interaction', 'scripts', 'events'];

  function substep() {
    for (const name of order) handlers[name]?.(FIXED_DT);
  }

  /**
   * @param {number} dt seconds since the previous frame
   * @returns {{ substeps: number, dt: number }}
   */
  function step(dt) {
    const frame = Number.isFinite(+dt) ? Math.max(0, +dt) : 0;
    acc += frame;
    if (acc > FIXED_DT * MAX_SUBSTEPS) acc = FIXED_DT * MAX_SUBSTEPS;
    let n = 0;
    while (acc + 1e-9 >= FIXED_DT && n < MAX_SUBSTEPS) {
      acc -= FIXED_DT;
      n += 1;
      substep();
    }
    return { substeps: n, dt: FIXED_DT };
  }

  return { step, get accumulator() { return acc; } };
}
