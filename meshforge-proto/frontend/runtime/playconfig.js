// @ts-check
// PlayConfig schema version 1. Pure data. No DOM. Original MIT code.

/** @typedef {'explore'|'build'} PlayMode */
/** @typedef {'third'|'first'} PlayView */
/** @typedef {'reflex'|'panel'|'link'} CompanionDriver */

/**
 * @typedef {Object} PlayConfig
 * @property {1} version
 * @property {PlayMode} mode
 * @property {PlayView} view
 * @property {boolean} allowViewSwitch
 * @property {string|null} characterId
 * @property {string|null} companionId
 * @property {CompanionDriver} companionDriver
 * @property {boolean} allowAgents
 * @property {boolean} allowBuilderAgents
 * @property {string|null} spawnId
 * @property {{ slot: number, companionOffset: number[] }} spawn
 */

/**
 * @typedef {Object} SceneActorRef
 * @property {string} id
 * @property {string} [type]
 * @property {string} [name]
 * @property {boolean} [spawn]
 * @property {string[]} [tags]
 * @property {number|null} [slot]
 */

/**
 * @typedef {Object} SceneIndex
 * @property {SceneActorRef[]} [actors]
 * @property {{ id: string, actorType?: string, name?: string }[]} [blueprints]
 */

/**
 * @typedef {{ step: number, field: string, message: string }} PlayError
 */

export const PLAY_MODES = ['explore', 'build'];
export const PLAY_VIEWS = ['third', 'first'];
export const COMPANION_DRIVERS = ['reflex', 'panel', 'link'];
export const DEFAULT_COMPANION_OFFSET = [1.2, 0, -1.0];

/** @returns {PlayConfig} */
export function defaultPlayConfig() {
  return {
    version: 1,
    mode: 'explore',
    view: 'third',
    allowViewSwitch: true,
    characterId: null,
    companionId: null,
    companionDriver: 'reflex',
    allowAgents: false,
    allowBuilderAgents: false,
    spawnId: null,
    spawn: { slot: 0, companionOffset: DEFAULT_COMPANION_OFFSET.slice() },
  };
}

function num(value, fallback) {
  return Number.isFinite(+value) ? +value : fallback;
}

function offsetOf(raw) {
  if (!Array.isArray(raw) || raw.length < 3) return DEFAULT_COMPANION_OFFSET.slice();
  return [num(raw[0], 1.2), num(raw[1], 0), num(raw[2], -1)];
}

/**
 * Old projects have no playConfig. `null` means "keep legacy Play".
 * A present object is coerced into schema version 1. Unknown fields are dropped.
 * @param {unknown} raw
 * @returns {PlayConfig|null}
 */
export function migrate(raw) {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = /** @type {Record<string, any>} */ (raw);
  const cfg = defaultPlayConfig();
  cfg.mode = PLAY_MODES.includes(src.mode) ? src.mode : 'explore';
  cfg.view = PLAY_VIEWS.includes(src.view) ? src.view : 'third';
  cfg.allowViewSwitch = src.allowViewSwitch !== false;
  cfg.characterId = src.characterId ? String(src.characterId) : null;
  cfg.companionId = src.companionId ? String(src.companionId) : null;
  cfg.companionDriver = COMPANION_DRIVERS.includes(src.companionDriver) ? src.companionDriver : 'reflex';
  cfg.allowAgents = src.allowAgents === true || cfg.companionDriver === 'link';
  cfg.allowBuilderAgents = src.allowBuilderAgents === true;
  cfg.spawnId = src.spawnId ? String(src.spawnId) : null;
  const spawn = src.spawn && typeof src.spawn === 'object' ? src.spawn : {};
  cfg.spawn = {
    slot: Number.isFinite(+spawn.slot) ? (+spawn.slot | 0) : 0,
    companionOffset: offsetOf(spawn.companionOffset),
  };
  cfg.version = 1;
  return cfg;
}

function isSpawn(actor) {
  return !!(actor && (actor.spawn || (actor.tags || []).includes('spawn')));
}

/**
 * @param {PlayConfig|null|undefined} cfg
 * @param {SceneIndex} [sceneIndex]
 * @returns {{ ok: boolean, errors: PlayError[] }}
 */
export function validatePlayConfig(cfg, sceneIndex = {}) {
  /** @type {PlayError[]} */
  const errors = [];
  const actors = sceneIndex.actors || [];
  const blueprints = sceneIndex.blueprints || [];
  if (!cfg || cfg.version !== 1) {
    errors.push({ step: 1, field: 'version', message: 'Play setup has not been saved yet.' });
    return { ok: false, errors };
  }
  if (!PLAY_MODES.includes(cfg.mode)) errors.push({ step: 1, field: 'mode', message: 'Gameplay mode must be explore or build.' });
  if (!PLAY_VIEWS.includes(cfg.view)) errors.push({ step: 2, field: 'view', message: 'View must be third or first person.' });
  const character = actors.find((a) => a.id === cfg.characterId);
  const characterBp = blueprints.find((b) => b.id === cfg.characterId && b.actorType === 'character');
  if (!cfg.characterId || (!character && !characterBp)) {
    errors.push({ step: 3, field: 'characterId', message: 'Choose a Character actor.' });
  } else if (character && character.type !== 'character') {
    errors.push({ step: 3, field: 'characterId', message: 'The main actor has to be a Character.' });
  }
  if (cfg.companionId) {
    const companion = actors.find((a) => a.id === cfg.companionId);
    const companionBp = blueprints.find((b) => b.id === cfg.companionId && b.actorType === 'ai_agent');
    if (!companion && !companionBp) errors.push({ step: 4, field: 'companionId', message: 'That companion is not in the scene.' });
    else if (companion && companion.type !== 'ai_agent') errors.push({ step: 4, field: 'companionId', message: 'The companion has to be an AI Agent actor, or None.' });
  }
  if (!COMPANION_DRIVERS.includes(cfg.companionDriver)) {
    errors.push({ step: 4, field: 'companionDriver', message: 'Companion driver must be reflex, panel, or link.' });
  }
  const spawn = actors.find((a) => a.id === cfg.spawnId);
  if (!cfg.spawnId || !spawn || !isSpawn(spawn)) {
    errors.push({ step: 5, field: 'spawnId', message: 'Choose a spawn location.' });
  }
  if (!cfg.spawn || !Array.isArray(cfg.spawn.companionOffset) || cfg.spawn.companionOffset.length < 3) {
    errors.push({ step: 5, field: 'companionOffset', message: 'Spawn needs a companion offset.' });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Merge a play config onto a scene manifest without dropping unknown blocks.
 * @param {Record<string, any>|null|undefined} manifest
 * @param {PlayConfig|null} cfg
 */
export function attachPlayConfig(manifest, cfg) {
  const base = manifest && typeof manifest === 'object' ? manifest : { version: 1 };
  if (!cfg) return base;
  base.game = { ...(base.game || {}), playConfig: cfg };
  return base;
}
