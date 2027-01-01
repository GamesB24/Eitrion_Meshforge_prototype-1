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
    let cfg = current();
    const index = ctx.getIndex() || { actors: [], blueprints: [] };
    const actors = index.actors || [];
    const characters = actors.filter((a) => a.type === 'character');
    const agents = actors.filter((a) => a.type === 'ai_agent');
    const spawns = actors.filter((a) => a.spawn || (a.tags || []).includes('spawn'));
    const blueprints = index.blueprints || [];
    if (!cfg.characterId && characters.length === 1) {
      cfg = { ...cfg, characterId: characters[0].id };
      ctx.setConfig(cfg);
    }
    if (!cfg.spawnId && spawns.length === 1) {
      cfg = { ...cfg, spawnId: spawns[0].id };
      ctx.setConfig(cfg);
    }
    const checked = ctx.getConfig() ? validatePlayConfig(cfg, index) : { ok: false, errors: [] };
    root.replaceChildren();
    root.appendChild(el('h2', null, 'Play Setup'));
    root.appendChild(el('p', { class: 'hint0' }, 'Five short steps, then Start playing. This is saved with the scene. Explore, third person, and no companion are the defaults.'));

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

    if (window.MeshForge?.controls) {
      const ctrlState = window.MeshForge.controls.state();
      const cStep = el('div', { class: 'step' });
      cStep.appendChild(el('h3', null, 'Controls'));
      const sel = el('select', { id: 'playSetupControlProfile' });
      sel.appendChild(el('option', { value: 'auto' }, 'Auto (' + ctrlState.effectiveProfile.toUpperCase() + ')'));
      for (const p of Object.values(ctrlState.profiles || {})) {
        const opt = el('option', { value: p.id }, p.name);
        sel.appendChild(opt);
      }
      sel.value = ctrlState.activeProfile || 'auto';
      sel.onchange = () => { void window.MeshForge.controls.setProfile(sel.value); };
      cStep.appendChild(sel);
      const editBtn = el('button', { type: 'button', style: 'margin-left:6px' }, 'Edit Bindings');
      editBtn.onclick = () => window.MeshForge.controls.togglePanel(true, 'bindings');
      cStep.appendChild(editBtn);
      root.appendChild(cStep);
    }
    const summary = el('p', { class: 'hint0' }, summaryLine(cfg, characters, agents, spawns));
    root.appendChild(summary);
    const play = el('button', { class: 'primary', type: 'button' }, 'Start playing');
    play.onclick = async () => {
      const result = validatePlayConfig(current(), ctx.getIndex() || {});
      if (!result.ok) { refresh(); ctx.status?.(result.errors[0]?.message || 'Play setup is incomplete'); return; }
      const started = await ctx.play();
      if (started?.ok) root.hidden = true;
      else ctx.status?.([started?.message || 'Play did not start', started?.hint].filter(Boolean).join(' '));
    };
    root.appendChild(play);
  }

  function summaryLine(cfg, characters, agents, spawns) {
    const who = characters.find((a) => a.id === cfg.characterId);
    const pal = cfg.companionId ? (agents.find((a) => a.id === cfg.companionId)?.name || 'a companion') : 'no companion';
    const where = spawns.find((a) => a.id === cfg.spawnId);
    const mode = cfg.mode === 'build' ? 'Build' : 'Explore';
    const view = cfg.view === 'first' ? 'first person' : 'third person';
    return mode + ', ' + view + '. You play ' + (who ? who.name : 'nobody yet') + ', with ' + pal + ', starting at ' + (where ? where.name : 'no start point') + '.';
  }

  function stepMode(cfg) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '1. What do you want to do?'));
    const row = el('div', { class: 'row' });
    for (const mode of PLAY_MODES) {
      const button = el('button', { type: 'button', class: 'btn' + (cfg.mode === mode ? ' on' : '') }, mode === 'explore' ? 'Explore — walk around' : 'Build — place things');
      button.onclick = () => save({ ...cfg, mode });
      row.appendChild(button);
    }
    box.appendChild(row);
    box.appendChild(el('p', { class: 'hint0' }, cfg.mode === 'build'
      ? 'Build is for you, the world owner, and your Grok Bot. Other agents cannot place things.'
      : 'Explore is the default. You walk the level. Placing things stays off.'));
    return box;
  }

  function stepView(cfg) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '2. Where is the camera?'));
    const row = el('div', { class: 'row' });
    for (const view of PLAY_VIEWS) {
      const button = el('button', { type: 'button', class: 'btn' + (cfg.view === view ? ' on' : '') }, view === 'first' ? 'Through their eyes' : 'Behind the character');
      button.onclick = () => save({ ...cfg, view });
      row.appendChild(button);
    }
    box.appendChild(row);
    const allow = el('label', { class: 'row chk' });
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = cfg.allowViewSwitch !== false;
    input.onchange = () => save({ ...cfg, allowViewSwitch: input.checked });
    allow.append(input, document.createTextNode(' Let me switch with the V key'));
    box.appendChild(allow);
    box.appendChild(el('p', { class: 'hint0' }, 'Third person is the default. V blends to first person and back.'));
    return box;
  }

  function stepCharacter(cfg, characters, prints) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '3. Who do you play?'));
    const select = document.createElement('select');
    select.className = 'txt';
    const none = el('option', { value: '' }, characters.length ? 'Choose a character' : 'No character yet');
    select.appendChild(none);
    for (const actor of characters) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    for (const bp of prints) select.appendChild(el('option', { value: bp.id }, (bp.name || bp.id) + ' (blueprint)'));
    if (cfg.characterId) select.value = cfg.characterId;
    select.onchange = () => save({ ...cfg, characterId: select.value || null });
    box.appendChild(select);
    const row = el('div', { class: 'row' });
    const use = el('button', { type: 'button', class: 'btn' }, 'Use the selected object');
    use.onclick = () => {
      const id = ctx.selectedId?.();
      if (id) save({ ...cfg, characterId: id });
    };
    const make = el('button', { type: 'button', class: 'btn' }, 'Make a simple character');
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
    box.appendChild(el('b', null, '4. Who walks with you?'));
    const select = document.createElement('select');
    select.className = 'txt';
    select.appendChild(el('option', { value: '' }, 'No companion'));
    for (const actor of agents) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    for (const bp of prints) select.appendChild(el('option', { value: bp.id }, (bp.name || bp.id) + ' (blueprint)'));
    select.value = cfg.companionId || '';
    select.onchange = () => save({ ...cfg, companionId: select.value || null });
    box.appendChild(select);
    const make = el('button', { type: 'button', class: 'btn' }, 'Make a simple companion');
    make.onclick = () => {
      const made = ctx.createCompanion();
      if (made?.id) save({ ...cfg, companionId: made.id });
    };
    box.appendChild(make);
    const driver = document.createElement('select');
    driver.className = 'txt';
    for (const kind of COMPANION_DRIVERS) {
      const label = kind === 'reflex' ? 'Follows you (free)' : kind === 'panel' ? 'AI panel (uses your API key)' : 'Your Grok Bot on this computer';
      driver.appendChild(el('option', { value: kind }, label));
    }
    driver.value = cfg.companionDriver || 'reflex';
    driver.onchange = () => save({ ...cfg, companionDriver: driver.value, allowAgents: driver.value === 'link' ? true : cfg.allowAgents });
    box.appendChild(driver);
    box.appendChild(el('p', { class: 'hint0' }, 'A companion is optional. The free choice just follows you. Players, companions, and Grok Bot share one limit of 20 bodies.'));
    if (cfg.companionDriver === 'panel') {
      box.appendChild(el('p', { class: 'err' }, 'The AI panel calls your provider and spends credit. It speaks when something happens, not on a timer.'));
    }
    if (cfg.companionDriver === 'link' || cfg.allowAgents) {
      box.appendChild(el('p', { class: 'hint0' }, 'Only your Grok Bot can connect, and only from this computer: ws://127.0.0.1:8000/agent/link'));
      const mint = el('button', { type: 'button', class: 'btn' }, 'Mint dev token');
      const out = el('p', { class: 'hint0' }, 'The token stays on this page. It is not written into the project.');
      mint.onclick = async () => {
        try {
          const res = await fetch('/api/agent/tokens', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Grok Bot',
              allowBuilder: !!cfg.allowBuilderAgents,
              scopes: cfg.allowBuilderAgents ? ['world:read', 'play', 'build'] : ['world:read', 'play'],
            }),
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
      allow.append(boxIn, document.createTextNode(' Let Grok Bot place things'));
      box.append(mint, allow, out);
    }
    return box;
  }

  function stepSpawn(cfg, spawns) {
    const box = el('div', { class: 'step' });
    box.appendChild(el('b', null, '5. Where do you start?'));
    const select = document.createElement('select');
    select.className = 'txt';
    select.appendChild(el('option', { value: '' }, spawns.length ? 'Choose a start point' : 'No start point yet'));
    for (const actor of spawns) select.appendChild(el('option', { value: actor.id }, actor.name || actor.id));
    select.value = cfg.spawnId || '';
    select.onchange = () => save({ ...cfg, spawnId: select.value || null });
    box.appendChild(select);
    const place = el('button', { type: 'button', class: 'btn' }, 'Put a start point in front of the camera');
    box.appendChild(el('p', { class: 'hint0' }, 'You appear here. If nothing is under your feet, Play adds a ground so you do not fall.'));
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
