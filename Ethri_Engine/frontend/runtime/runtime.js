// @ts-check
// Wires the headless world, Jolt Physics, the camera, and the World API.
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
  /** Start-up timings in ms, for the play HUD and benchmarks. */
  const timings = {};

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

  // Agent Link is open from page load (Editor mode included) unless the URL says agents=0.
  // Before this, the host socket only opened after Play succeeded, so an agent could never
  // call play.start itself, and a failed Play kept Agent Link closed.
  const agentParams = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
  const agentsOff = agentParams.get('agents') === '0';
  let currentProject = null;

  const bridge = createBridge({
    api,
    url: opts.agentUrl,
    // Node test runs have no document and no page socket; they opt in with opts.WebSocketImpl.
    enabled: () => !agentsOff && (typeof document !== 'undefined' || !!opts.WebSocketImpl),
    WebSocketImpl: opts.WebSocketImpl,
    onStatus: (st) => opts.onAgentStatus?.(st),
    state: () => hostState(),
  });

  function hostState() {
    const actors = (opts.sceneIndex?.().actors || []).map((a) => ({ id: a.id, type: a.type, name: a.name }));
    return {
      project: currentProject,
      playing: running,
      mode: config?.mode || world.mode || null,
      allowAgents: !!(config && (config.allowAgents || config.companionDriver === 'link')),
      companionId: config?.companionId || null,
      characterId: config?.characterId || null,
      actors: actors.slice(0, 200),
    };
  }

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
      entity.collision = actor.collision || null;
      entity.scale = Array.isArray(actor.scale) ? actor.scale.slice(0, 3) : [1, 1, 1];
      // Terrain and other complex colliders: bake the real triangles in world space from the scene node.
      const ctype = actor.collision?.type;
      if (!entity.geometry && (ctype === 'complex' || ctype === 'trimesh') && view?.worldGeometryOf) {
        entity.geometry = view.worldGeometryOf(actor.id);
        if (entity.geometry) entity.geometryWorld = true;
      }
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

  async function start(fromEditor = false) {
    if (running) return { ok: true, playing: true };
    // An agent calling play.start from Editor mode goes through the editor's Play button path,
    // which applies the project's saved Play Setup before starting.
    if (!fromEditor && opts.editorPlay) return opts.editorPlay();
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
    const now = () => (globalThis.performance ? performance.now() : Date.now());
    let t0 = now();
    const physMgr = typeof window !== 'undefined' ? window.MeshForge?.physics : null;
    const worldCfg = physMgr?.getWorldSettings?.() || {};
    try {
      physics = await initPhysics({
        gravity: worldCfg.gravity || [0, -9.81, 0],
        fixedTimestep: worldCfg.fixedTimestep || (1 / 60),
        substeps: worldCfg.substeps || 1,
        maxBodies: worldCfg.maxBodies || 2048,
        collisionMatrix: worldCfg.collisionMatrix,
        onTrigger: (ev) => {
          world.emit('trigger.' + ev.type, ev);
          const hook = ev.type === 'enter' ? 'onTriggerEnter' : ev.type === 'exit' ? 'onTriggerExit' : 'onTriggerStay';
          opts.onScript?.(ev.sensorId, hook, [ev.otherId, ev]);
          opts.onScript?.(ev.otherId, hook, [ev.sensorId, ev]);
        },
      });
    } catch (err) {
      const why = err?.message ? ' (' + String(err.message).slice(0, 160) + ')' : '';
      return {
        ok: false, code: 'INVALID', message: 'Physics did not start' + why + '.',
        hint: 'The Jolt physics module (/vendor/jolt/jolt-physics.wasm.js) did not load. Reload the page with Ctrl+Shift+R and press Play again.',
      };
    }
    timings.physicsInit = now() - t0; t0 = now();
    for (const entity of world.entities()) addBody(entity);
    if (physMgr?.attachExtrasToRuntime) physMgr.attachExtrasToRuntime(physics, world);
    ensureGround(player);
    timings.colliders = now() - t0; t0 = now();
    const extent = typeof opts.navExtent === 'function' ? opts.navExtent() : (opts.navExtent || 12);
    try {
      nav = await bakeNavGrid({
        overlapSphere: (c, r) => physics.overlapSphere(c, r),
        center: places.player.position,
        extent,
      });
    } catch {
      nav = null;
    }
    timings.navBake = now() - t0;
    timings.navCells = nav ? nav.width * nav.height : 0;
    timings.entities = world.entities().length;
    running = true;
    world.playing = true;
    world.mode = config.mode;
    if (typeof document !== 'undefined') document.body.dataset.meshforgePlaying = '1';
    view?.snapshot();
    if (companionEnt) view?.ensureProxy(companionEnt);
    camera.begin(config.view, config.allowViewSwitch !== false);
    hud.mount();
    input.attach(opts.dom || (typeof document !== 'undefined' ? document.getElementById('c') : null));
    bridge.start();
    bridge.reportState();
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
    const physMgr = typeof window !== 'undefined' ? window.MeshForge?.physics : null;
    const pSpec = physMgr?.getBodySpec?.(entity.id) || (entity.components || []).find((c) => c.type === 'physics') || null;
    if (pSpec && pSpec.enabled !== false) {
      const sc = entity.scale || [1, 1, 1];
      const off = pSpec.offset || [0, 0, 0];
      const p = entity.transform.position;
      const r = entity.transform.rotation || [0, 0, 0];
      const shape = pSpec.shape || 'box';
      let geo = entity.geometry;
      if (!geo && (shape === 'trimesh' || shape === 'convex_hull') && view?.worldGeometryOf) {
        geo = view.worldGeometryOf(entity.id);
      }
      const worldMesh = !!geo && shape === 'trimesh';
      physics.addBody({
        id: entity.id,
        bodyType: pSpec.bodyType || 'dynamic',
        shape,
        position: worldMesh ? [0, 0, 0] : [p[0] + off[0] * sc[0], p[1] + off[1] * sc[1], p[2] + off[2] * sc[2]],
        rotation: [(r[0] || 0) * Math.PI / 180, (r[1] || 0) * Math.PI / 180, (r[2] || 0) * Math.PI / 180],
        size: (pSpec.size || [0.5, 0.5, 0.5]).map((v, i) => v * Math.abs(sc[i] || 1)),
        offset: [off[0] * sc[0], off[1] * sc[1], off[2] * sc[2]],
        mass: pSpec.mass ?? 1.0,
        friction: pSpec.friction ?? 0.5,
        restitution: pSpec.restitution ?? 0.2,
        linearDamping: pSpec.linearDamping ?? 0.05,
        angularDamping: pSpec.angularDamping ?? 0.05,
        ccd: !!pSpec.ccd,
        isSensor: !!pSpec.isSensor,
        layer: pSpec.layer,
        gravityFactor: pSpec.gravityFactor ?? 1.0,
        vertices: geo?.vertices,
        indices: geo?.indices,
      });
      return;
    }
    const col = (entity.components || []).find((c) => c.type === 'collision') || entity.collision;
    if (!col || col.enabled === false || col.preset === 'NoCollision' || col.shape === 'none' || col.type === 'none') return;
    const shape = col.shape || col.type || 'box';
    // Collision centre and half size are in the node's local space. Apply the node scale and centre offset.
    const sc = entity.scale || [1, 1, 1];
    const c = col.center || [0, 0, 0];
    const p = entity.transform.position;
    const r = entity.transform.rotation || [0, 0, 0];
    const worldMesh = entity.geometryWorld && (shape === 'complex' || shape === 'trimesh');
    physics.addCollider({
      id: entity.id,
      shape,
      position: worldMesh ? [0, 0, 0] : [p[0] + c[0] * sc[0], p[1] + c[1] * sc[1], p[2] + c[2] * sc[2]],
      rotation: [(r[0] || 0) * Math.PI / 180, (r[1] || 0) * Math.PI / 180, (r[2] || 0) * Math.PI / 180],
      size: (col.size || [0.5, 0.5, 0.5]).map((v, i) => v * Math.abs(sc[i] || 1)),
      sensor: col.preset === 'OverlapAll' || col.preset === 'Water',
      vertices: entity.geometry?.vertices,
      indices: entity.geometry?.indices,
    });
  }

  function stop(fromEditor = false) {
    if (!fromEditor && opts.editorStop && running) return opts.editorStop();
    if (!running && !world.playing) return { ok: true, playing: false };
    world.emit('play.stopped', {});
    running = false;
    world.playing = false;
    input.detach();
    // In the browser, Agent Link stays open in Editor mode after Play stops.
    // Headless Node runs have no page to keep serving agents, so they release the socket.
    if (typeof document === 'undefined') bridge.stop();
    hud.unmount();
    camera.restore();
    view?.restore();
    if (typeof document !== 'undefined') {
      delete document.body.dataset.meshforgePlaying;
      if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    }
    try { physics?.destroy?.(); } catch {}
    physics = null;
    bridge.reportState();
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
    physics(dt) {
      physics?.step(dt);
      if (physics?.listDynamicIds) {
        for (const id of physics.listDynamicIds()) {
          const ent = world.get(id);
          const tr = physics.bodyTransform(id);
          if (ent && tr) {
            ent.transform.position = tr.position;
            ent.transform.quaternion = tr.quaternion;
            ent.transform.rotation = tr.rotation.map((rad) => rad * 180 / Math.PI);
          }
        }
      }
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
    return { playing: running, mode: world.mode, view: camera.mode, config, timings: { ...timings } };
  }

  function connectAgents() {
    bridge.start();
    return { ok: true, status: bridge.status };
  }
  function setProject(name) {
    currentProject = name || null;
    bridge.reportState();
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

  return { configure, start, stop, step, world, api, play, camera, input, companion, bridge, connectAgents, setProject, get physics() { return physics; } };
}
