// @ts-check
// Play Setup panel: five steps, then Play. Original MIT code.

import { COMPANION_DRIVERS, PLAY_MODES, PLAY_VIEWS, defaultPlayConfig, migrate, validatePlayConfig } from './runtime/playconfig.js';

function el(tag, attrs, text) {
  const node = document.createElement(tag);
  if (attrs) for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else node.setAttribute(key, value);
  }
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {{
 *   getIndex: Function,
 *   getConfig: Function,
 *   setConfig: Function,
 *   createCharacter: Function,
 *   createCompanion: Function,
 *   placeSpawn: Function,
 *   selectedId: Function,
 *   play: Function,
 *   status?: Function,
 * }} ctx
 */
export function mountPlaySetup(ctx) {
  if (typeof document === 'undefined') return { open() {}, close() {}, refresh() {} };
  const root = el('aside', { id: 'playSetup' });
  root.hidden = true;
  document.body.appendChild(root);

  function current() {
    return migrate(ctx.getConfig()) || defaultPlayConfig();
  }

  function save(next) {
    ctx.setConfig(next);
    refresh();
  }

  function refresh() {
    const cfg = current();
    const index = ctx.getIndex() || { actors: [], blueprints: [] };
    const checked = ctx.getConfig() ? validatePlayConfig(cfg, index) : { ok: false, errors: [] };
    const actors = index.actors || [];
    const characters = actors.filter((a) => a.type === 'character');
    const agents = actors.filter((a) => a.type === 'ai_agent');
    const spawns = actors.filter((a) => a.spawn || (a.tags || []).includes('spawn'));
    const blueprints = index.blueprints || [];
    root.replaceChildren();
    root.appendChild(el('h2', null, 'Play Setup'));
    root.appendChild(el('p', { class: 'hint0' }, 'Mode, view, character, companion, spawn. Saved on the scene as game.playConfig.'));

    const steps = [
      stepMode(cfg),
      stepView(cfg),
      stepCharacter(cfg, characters, blueprints.filter((b) => b.actorType === 'character')),
      stepCompanion(cfg, agents, blueprints.filter((b) => b.actorType === 'ai_agent')),
      stepSpawn(cfg, spawns),
    ];
    steps.forEach((node, i) => {
      const errors = (checked.errors || []).filter((e) => e.step === i + 1);
      for (const error of errors) node.appendChild(el('div', { class: 'err' }, error.message));
      root.appendChild(node);
    });

    const play = el('button', { class: 'primary', type: 'button' }, 'Play');
    play.onclick = async () => {
      const result = validatePlayConfig(current(), ctx.getIndex() || {});
      if (!result.ok) { refresh(); ctx.status?.(result.errors[0]?.message || 'Play setup is incomplete'); return; }
      const started = await ctx.play();
      if (started?.ok) root.hidden = true;
      else ctx.status?.(started?.message || 'Play did not start');
    };
    root.appendChild(play);
  }

  function stepMode(cfg) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '1. Gameplay mode'));
    const row = el('div', { class: 'row' });
    for (const mode of PLAY_MODES) {
      const button = el('button', { type: 'button', class: 'btn' + (cfg.mode === mode ? ' on' : '') }, mode === 'explore' ? 'Explore' : 'Build');
      button.onclick = () => save({ ...cfg, mode });
      row.appendChild(button);
    }
    box.appendChild(row);
    box.appendChild(el('p', { class: 'hint0' }, cfg.mode === 'build' ? 'Build: the player and an admin agent can place things.' : 'Explore: play. Build ops are refused.'));
    return box;
  }

  function stepView(cfg) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '2. View'));
    const row = el('div', { class: 'row' });
    for (const view of PLAY_VIEWS) {
      const button = el('button', { type: 'button', class: 'btn' + (cfg.view === view ? ' on' : '') }, view === 'first' ? '1st person' : '3rd person');
      button.onclick = () => save({ ...cfg, view });
      row.appendChild(button);
    }
    box.appendChild(row);
    const allow = el('label', { class: 'row chk' });
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = cfg.allowViewSwitch !== false;
    input.onchange = () => save({ ...cfg, allowViewSwitch: input.checked });
    allow.append(input, document.createTextNode(' Allow switching with V'));
    box.appendChild(allow);
    return box;
  }

  function stepCharacter(cfg, characters, prints) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '3. Main character'));
    const select = document.createElement('select');
    select.className = 'txt';
    const none = el('option', { value: '' }, 'Choose…');
    select.appendChild(none);
    for (const actor of characters) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    for (const bp of prints) select.appendChild(el('option', { value: bp.id }, (bp.name || bp.id) + ' (blueprint)'));
    if (cfg.characterId) select.value = cfg.characterId;
    select.onchange = () => save({ ...cfg, characterId: select.value || null });
    box.appendChild(select);
    const row = el('div', { class: 'row' });
    const use = el('button', { type: 'button', class: 'btn' }, 'Use selected');
    use.onclick = () => {
      const id = ctx.selectedId?.();
      if (id) save({ ...cfg, characterId: id });
    };
    const make = el('button', { type: 'button', class: 'btn' }, 'Create default capsule character');
    make.onclick = () => {
      const made = ctx.createCharacter();
      if (made?.id) save({ ...cfg, characterId: made.id });
    };
    row.append(use, make);
    box.appendChild(row);
    return box;
  }

  function stepCompanion(cfg, agents, prints) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '4. Companion'));
    const select = document.createElement('select');
    select.className = 'txt';
    select.appendChild(el('option', { value: '' }, 'None'));
    for (const actor of agents) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    for (const bp of prints) select.appendChild(el('option', { value: bp.id }, (bp.name || bp.id) + ' (blueprint)'));
    select.value = cfg.companionId || '';
    select.onchange = () => save({ ...cfg, companionId: select.value || null });
    box.appendChild(select);
    const make = el('button', { type: 'button', class: 'btn' }, 'Create default companion');
    make.onclick = () => {
      const made = ctx.createCompanion();
      if (made?.id) save({ ...cfg, companionId: made.id });
    };
    box.appendChild(make);
    const driver = document.createElement('select');
    driver.className = 'txt';
    for (const kind of COMPANION_DRIVERS) {
      const label = kind === 'reflex' ? 'reflex only (free)' : kind === 'panel' ? 'built-in AI panel' : 'external agent (Agent Link)';
      driver.appendChild(el('option', { value: kind }, label));
    }
    driver.value = cfg.companionDriver || 'reflex';
    driver.onchange = () => save({ ...cfg, companionDriver: driver.value, allowAgents: driver.value === 'link' ? true : cfg.allowAgents });
    box.appendChild(driver);
    if (cfg.companionDriver === 'panel') {
      box.appendChild(el('p', { class: 'err' }, 'The built-in panel calls your provider and spends credit. It is not polled on a timer.'));
    }
    if (cfg.companionDriver === 'link' || cfg.allowAgents) {
      box.appendChild(el('p', { class: 'hint0' }, 'Agent Link: ws://127.0.0.1:8000/agent/link'));
      const mint = el('button', { type: 'button', class: 'btn' }, 'Mint dev token');
      const out = el('p', { class: 'hint0' }, 'The token stays on this page. It is not written into the project.');
      mint.onclick = async () => {
        try {
          const res = await fetch('/api/agent/tokens', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ allowBuilder: !!cfg.allowBuilderAgents, scopes: cfg.allowBuilderAgents ? ['world:read', 'play', 'build'] : ['world:read', 'play'] }),
          });
          const body = await res.json();
          out.textContent = res.ok ? ('Token (copy now): ' + body.token) : (body.detail || 'The local server did not mint a token.');
        } catch {
          out.textContent = 'Start the MeshForge server, then mint the token.';
        }
      };
      const allow = el('label', { class: 'row chk' });
      const boxIn = document.createElement('input');
      boxIn.type = 'checkbox';
      boxIn.checked = !!cfg.allowBuilderAgents;
      boxIn.onchange = () => save({ ...cfg, allowBuilderAgents: boxIn.checked, allowAgents: true });
      allow.append(boxIn, document.createTextNode(' Allow builder agents'));
      box.append(mint, allow, out);
    }
    return box;
  }

  function stepSpawn(cfg, spawns) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '5. Spawn location'));
    const select = document.createElement('select');
    select.className = 'txt';
    select.appendChild(el('option', { value: '' }, 'Choose…'));
    for (const actor of spawns) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    select.value = cfg.spawnId || '';
    select.onchange = () => save({ ...cfg, spawnId: select.value || null });
    box.appendChild(select);
    const place = el('button', { type: 'button', class: 'btn' }, 'Place spawn point at view centre');
    place.onclick = () => {
      const made = ctx.placeSpawn();
      if (made?.id) save({ ...cfg, spawnId: made.id });
    };
    box.appendChild(place);
    return box;
  }

  function open() { root.hidden = false; refresh(); }
  function close() { root.hidden = true; }
  const button = document.getElementById('playSetupBtn');
  if (button) button.onclick = () => { root.hidden ? open() : close(); };
  return { open, close, refresh, root };
}
