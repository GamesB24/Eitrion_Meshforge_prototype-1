// @ts-check
// Wires the headless world, Rapier, the camera, and the World API.
// Original MIT code.

import { createWorldApi, humanPrincipal } from '../agent/api.js';
import { createBridge } from '../agent/bridge.js';
import { applyFirstPersonHides, createCameraRig } from './camera.js';
import { syncCharacters, stepCharacters } from './character.js';
import { createCompanion, noteOwnerSpeech } from './companion.js';
import { AgentDriver, PlayerDriver, ReflexDriver, createPossession } from './controller.js';
import { createHud } from './hud.js';
import { createInput } from './input.js';
import { createInteraction } from './interaction.js';
import { bakeNavGrid } from './navgrid.js';
import { initPhysics } from './physics.js';
import { migrate, validatePlayConfig } from './playconfig.js';
import { admitSessionBody } from './session.js';
import { assignSpawn } from './spawn.js';
import { createTicker } from './tick.js';
import { createThreeView } from './view_three.js';
import { createWorld } from './world.js';

export function createRuntime(opts = {}) {
  const world = createWorld();
  const possession = createPossession(world);
  let nav = null;
  const companion = createCompanion(world, { getNav: () => nav });
  const input = createInput({ onStop: () => { void stop(); } });
  const hud = createHud();
  let physics = null;
  let config = null;
  let frame = input.sample();
  let focusName = '';
  let sayLine = '';
  let running = false;
  const hides = [];

  const view = opts.three ? createThreeView(opts) : null;
  const camera = createCameraRig({
    camera: opts.camera,
    controls: opts.controls,
    getPlayer: () => playerEntity(),
    castRay: (origin, dir, max) => physics?.castRay(origin, dir, max) || null,
    setHidden: (on) => {
      if (view) view.setFirstPerson(on);
      applyFirstPersonHides(hides, on ? 'first' : 'third');
    },
  });
  const interaction = createInteraction(world, {
    getPlayer: () => playerEntity(),
    getMode: () => camera.mode,
    consumeInteract: () => {
      const pressed = frame.interact;
      frame = { ...frame, interact: false };
      return pressed;
    },
    onScript: (id, hook, args) => opts.onScript?.(id, hook, args),
  });

  const api = createWorldApi({
    world,
    possession,
    companion,
    drivers: { AgentDriver },
    getConfig: () => config,
    setConfig: (cfg) => { config = cfg; opts.onConfig?.(cfg); },
    start: () => start(),
    stop: () => stop(),
    sceneIndex: () => opts.sceneIndex?.() || sceneIndexFromWorld(),
    normalize: (raw) => migrate(raw) || raw,
    applyBuild: (ops, ids) => opts.onBuild?.(ops, ids),
  });

  const bridge = createBridge({
    api,
    url: opts.agentUrl,
    enabled: () => !!(config && (config.allowAgents || config.companionDriver === 'link')),
    WebSocketImpl: opts.WebSocketImpl,
  });

  world.onEvent((ev) => {
    if (ev.name === 'heard' && ev.data?.text) sayLine = ev.data.text;
    if (ev.name === 'heard') companion.onHeard(ev);
    opts.bus?.emit?.('world:' + ev.name, ev);
  });

  function playerEntity() {
    if (config?.characterId && world.get(config.characterId)) return world.get(config.characterId);
    return world.entities().find((e) => e.type === 'character') || null;
  }

  function sceneIndexFromWorld() {
    return {
      actors: world.entities().map((e) => ({
        id: e.id, type: e.type, name: e.name, spawn: e.spawn, tags: e.tags, slot: e.slot,
      })),
      blueprints: [],
    };
  }

  function adopt(list) {
    world.clear();
    for (const actor of list || []) {
      const tags = actor.tags || actor.actor?.tags || [];
      const script = actor.script || '';
      const hooks = [];
      if (tags.includes('interactable') || script.includes('onInteract')) hooks.push('onInteract');
      const entity = world.add({
        id: actor.id,
        type: actor.type || actor.actor?.type || 'static',
        name: actor.name || actor.label || actor.id,
        position: actor.position || [0, 0, 0],
        rotation: actor.rotation || [0, 0, 0],
        components: actor.components || [],
        tags,
        spawn: !!(actor.spawn || tags.includes('spawn')),
        slot: actor.actor?.slot ?? actor.slot ?? null,
        companionOffset: actor.actor?.companionOffset || actor.companionOffset || null,
        hooks,
      });
      entity.geometry = actor.geometry || null;
    }
  }

  async function configure(cfg) {
    const next = migrate(cfg);
    if (!next) return { ok: false, code: 'INVALID', errors: [{ step: 1, message: 'Play setup is missing.' }], message: 'Play setup is missing.', hint: 'open Play Setup' };
    const index = opts.sceneIndex?.() || { actors: opts.actors || [], blueprints: [] };
    const checked = validatePlayConfig(next, index);
    config = next;
    world.mode = next.mode;
    opts.onConfig?.(next);
    return { ok: checked.ok, errors: checked.errors, message: checked.ok ? '' : checked.errors[0]?.message, hint: checked.ok ? '' : 'fix the step in errors' };
  }

  async function start() {
    if (running) return { ok: true, playing: true };
    if (!config) return { ok: false, code: 'INVALID', message: 'Play is not configured.', hint: 'open Play Setup' };
    const index = opts.sceneIndex?.() || { actors: opts.actors || [], blueprints: [] };
    const checked = validatePlayConfig(config, index);
    if (!checked.ok) {
      return { ok: false, code: 'INVALID', errors: checked.errors, message: checked.errors[0]?.message || 'Play setup is incomplete.', hint: 'finish Play Setup' };
    }
    const list = opts.listActors?.() || opts.actors || index.actors || [];
    adopt(list);
    if (view && opts.listActors) view.remember(list);
    const places = assignSpawn(config, world.entities());
    const player = world.get(config.characterId) || playerEntity();
    if (!player) return { ok: false, code: 'NOT_FOUND', message: 'The character is not in the world.', hint: 'pick a Character actor' };
    player.transform.position = places.player.position.slice();
    player.yaw = places.player.yaw;
    player.respawnAt = places.player.position.slice();
    player.driverKind = 'player';
    let companionEnt = config.companionId ? world.get(config.companionId) : null;
    if (companionEnt) {
      companionEnt.transform.position = places.companion.position.slice();
      companionEnt.ownerId = player.id;
      companionEnt.role = 'companion';
      companionEnt.respawnAt = places.companion.position.slice();
    }
    const room = admitSessionBody(world.entities(), 0);
    if (!room.ok) return room;
    possession.possess(player.id, PlayerDriver(() => frame));
    if (companionEnt) possession.possess(companionEnt.id, ReflexDriver());
    try {
      physics = await initPhysics();
    } catch (err) {
      return { ok: false, code: 'INVALID', message: 'Physics did not start.', hint: err?.message || 'Rapier failed to load' };
    }
    for (const entity of world.entities()) addBody(entity);
    ensureGround(player);
    try {
      nav = await bakeNavGrid({
        overlapSphere: (c, r) => physics.overlapSphere(c, r),
        center: places.player.position,
        extent: opts.navExtent || 12,
      });
    } catch {
      nav = null;
    }
    running = true;
    world.playing = true;
    world.mode = config.mode;
    if (typeof document !== 'undefined') document.body.dataset.meshforgePlaying = '1';
    view?.snapshot();
    if (companionEnt) view?.ensureProxy(companionEnt);
    camera.begin(config.view, config.allowViewSwitch !== false);
    hud.mount();
    input.attach(opts.dom || (typeof document !== 'undefined' ? document.getElementById('c') : null));
    if (config.allowAgents || config.companionDriver === 'link') bridge.start();
    world.emit('play.started', { mode: config.mode, view: config.view });
    return { ok: true, playing: true, spawn: places };
  }

  function ensureGround(player) {
    if (!physics) return;
    const feet = player.transform.position;
    const ignore = world.entities().filter((e) => e.type === 'character' || e.type === 'ai_agent').map((e) => e.id);
    const origin = { x: feet[0], y: feet[1] + 1.5, z: feet[2] };
    const hit = physics.castRay(origin, { x: 0, y: -1, z: 0 }, 8, ignore);
    if (hit && hit.toi <= 8) return;
    const groundY = feet[1] - 0.05;
    physics.addCollider({
      id: 'session_ground',
      shape: 'box',
      position: [feet[0], groundY, feet[2]],
      size: [30, 0.05, 30],
    });
    view?.addGround?.({ x: feet[0], y: feet[1], z: feet[2] });
  }

  function addBody(entity) {
    if (!physics) return;
    if (entity.type === 'character' || entity.type === 'ai_agent') {
      const col = (entity.components || []).find((c) => c.type === 'collision');
      const move = (entity.components || []).find((c) => c.type === 'movement');
      const radius = col?.shape === 'capsule' ? Math.max(0.05, col.size?.[0] || 0.3) : 0.3;
      const half = col?.shape === 'capsule' ? Math.max(0.05, (col.size?.[1] || 0.5) - radius) : 0.6;
      physics.addCharacter({
        id: entity.id,
        position: entity.transform.position,
        radius,
        halfHeight: half,
        stepHeight: move?.stepHeight ?? 0.35,
      });
      return;
    }
    const col = (entity.components || []).find((c) => c.type === 'collision') || entity.collision;
    if (!col || col.preset === 'NoCollision' || col.shape === 'none' || col.type === 'none') return;
    const shape = col.shape || col.type || 'box';
    physics.addCollider({
      id: entity.id,
      shape,
      position: entity.transform.position,
      size: col.size || [0.5, 0.5, 0.5],
      sensor: col.preset === 'OverlapAll' || col.preset === 'Water',
      vertices: entity.geometry?.vertices,
      indices: entity.geometry?.indices,
    });
  }

  function stop() {
    if (!running && !world.playing) return { ok: true, playing: false };
    world.emit('play.stopped', {});
    running = false;
    world.playing = false;
    input.detach();
    bridge.stop();
    hud.unmount();
    camera.restore();
    view?.restore();
    if (typeof document !== 'undefined') {
      delete document.body.dataset.meshforgePlaying;
      if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    }
    physics = null;
    return { ok: true, playing: false };
  }

  const ticker = createTicker({
    input() {
      input.pollGamepad();
      frame = input.sample();
      if (frame.lookX || frame.lookY) camera.addLook(frame.lookX, frame.lookY);
      if (frame.toggleView && config?.allowViewSwitch !== false) camera.toggle();
      if (frame.chat) noteOwnerSpeech(world, playerEntity()?.id || 'player', '');
      if (frame.stop) stop();
    },
    drivers() { possession.readAll(); },
    intents() { companion.tick(); },
    character(dt) { stepCharacters(world, physics, dt, { onEvent: (name, data) => world.emit(name, data) }); },
    physics() {
      physics?.step();
      syncCharacters(world, physics, { onEvent: (name, data) => world.emit(name, data) });
    },
    interaction() {
      const hit = interaction.update();
      focusName = hit?.name || '';
    },
    scripts(dt) { opts.onScripts?.(world.entities(), dt); },
    events(dt) {
      world.setClock(world.clock + dt);
      api.scanNear();
      camera.update(dt);
      view?.applyTransforms(world);
      hud.update({
        mode: camera.mode,
        prompt: focusName,
        say: sayLine,
        link: bridge.connected ? 'connected' : 'idle',
      });
    },
  });

  function step(dt) {
    if (!running) return { substeps: 0, dt: 0 };
    return ticker.step(dt);
  }

  function state() {
    return { playing: running, mode: world.mode, view: camera.mode, config };
  }

  const play = {
    configure, start, stop, state,
    get api() { return api; },
  };
  if (typeof window !== 'undefined') {
    window.MeshForge = window.MeshForge || {};
    window.MeshForge.play = play;
    const human = humanPrincipal();
    window.MeshForge.world = {
      call(op, args) { return api.call(human, op, args); },
    };
    window.MeshForge.bus?.emit?.('runtime:ready', window.MeshForge.world);
  }

  return { configure, start, stop, step, world, api, play, camera, input, companion, get physics() { return physics; } };
}
