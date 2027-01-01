// Ethri logo pack: attaches the supplied Ethri logos to features that already exist.
// Original MIT code. Logos are inserted as <img> elements only; existing ids, classes,
// data-* attributes and visible text are left untouched so existing behaviour and tests hold.
// Dark-ink originals are shown through contrast-adapted copies in assets/ethri-logos/ui/
// (near-black / dark-grey ink lifted to light grey, colour accents kept, the white plate
// behind the Actor Class pawn removed). The untouched originals stay beside them.

const UI = 'assets/ethri-logos/ui/';
export const ETHRI_LOGOS = {
  landscape: 'landscape-mode-settings-logo.png',
  material: 'material-settings-systems-logo.png',
  actorClass: 'actor-class-pawn-logo-1.png',
  aiActorClass: 'ai-actor-class-logo-1.png',
  aiActorPawn: 'ai-actor-class-pawn-logo-1.png',
  gameSystems: 'game-systems-logo.png',
  aiGameSystems: 'ai-game-systems-logo.png',
  gameplayMode: 'game-play-mode-and-systems-logo.png',
  gameplayMechanics: 'game-play-merchanics-systems-logo.png',
  pose: 'pose-setting-logo.png',
  water: 'water-systems-logo.png',
  render: 'render-settings-systems-logo.png',
  link: 'link-systems-logo.png',
  aiLink: 'ai-link-systems-logo.png',
  chat: 'chat-logo.png',
  chatSystems: 'chat-systems-logo.png',
  cloud: 'cloud-systems-logo.png',
  audio: 'audio-systems-logo.png',
  controls: 'contol-systems-logo.png',
  controller: 'contoler-systems-logo.png',
  crowd: 'crowd-systems-or-crowd-ai-logo.png',
  pcg: 'systems-logo.png',
  smartUi: 'smart-ui-systems-logo.png',
  multiplayer: 'multi-player-systems-logo.png',
  particles: 'particle-systems-logo.png',
};

const SYSTEM_LOGO = { game: 'gameSystems', controls: 'controls', controllers: 'controller', audio: 'audio', crowd: 'crowd', pcg: 'pcg', smart_ui: 'smartUi', multiplayer: 'multiplayer', landscape: 'landscape', particles: 'particles' };

function icon(key, size, cls = '') {
  const img = document.createElement('img');
  img.className = ('ethri-logo ' + cls).trim();
  img.src = UI + ETHRI_LOGOS[key];
  img.alt = '';
  img.draggable = false;
  img.setAttribute('aria-hidden', 'true');
  img.dataset.ethriLogo = key;
  if (size) { img.style.width = size + 'px'; img.style.height = size + 'px'; }
  return img;
}

function prepend(host, key, size, cls = '') {
  if (!host || host.querySelector(':scope > img.ethri-logo')) return;
  host.insertBefore(icon(key, size, cls), host.firstChild);
}

function leadText(el) {
  // Direct text of a menu button, ignoring nested submenu text.
  let s = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) s += n.textContent;
  return s.replace(/\u25b8/g, '').trim();
}

function decorateTabs() {
  prepend(document.getElementById('tabLand'), 'landscape', 18, 'ethri-logo-tab');
  prepend(document.getElementById('tabShader'), 'material', 18, 'ethri-logo-tab');
  const agent = document.getElementById('pluginTab-ai-agent');
  if (agent) prepend(agent, 'chatSystems', 18, 'ethri-logo-tab');
}

function decorateHeader() {
  prepend(document.getElementById('playBtn'), 'gameplayMode', 16, 'ethri-logo-btn');
  prepend(document.getElementById('playSetupBtn'), 'gameplayMechanics', 16, 'ethri-logo-btn');
  const pill = document.getElementById('agentLinkPill');
  if (pill) prepend(pill, 'link', 16, 'ethri-logo-btn');
}

function decorateMode() {
  const sel = document.getElementById('mode');
  if (!sel) return;
  let img = document.getElementById('ethriPoseLogo');
  if (!img) {
    img = icon('pose', 18, 'ethri-logo-mode');
    img.id = 'ethriPoseLogo';
    img.title = 'Pose Mode (needs a rigged character)';
    sel.insertAdjacentElement('afterend', img);
  }
  img.classList.toggle('ethri-logo-active', sel.value === 'pose');
}

const SUMMARIES = [
  [/^Topography\b/, 'landscape'],
  [/^Water$/, 'water'],
  [/^Material Slots$|^Material$|^Programmable material$/, 'material'],
  [/^Chibili render settings$/, 'render'],
  [/^Rig & animation$/, 'pose'],
  [/^Actor$/, 'actorClass'],
  [/^GNM Character/, 'actorClass'],
  [/^Chat$/, 'chat'],
  [/^Connect$/, 'aiLink'],
];

function decorateSummaries() {
  for (const s of document.querySelectorAll('summary')) {
    if (s.querySelector(':scope > img.ethri-logo')) continue;
    const t = leadText(s) || s.textContent.trim();
    for (const [re, key] of SUMMARIES) {
      if (re.test(t)) { prepend(s, key, 20, 'ethri-logo-summary'); break; }
    }
  }
  // Agent panel "Chat" summary lives inside the plugin panel; covered above.
}

function decorateMenus() {
  for (const b of document.querySelectorAll('[data-act="addwater"]')) prepend(b, 'water', 16, 'ethri-logo-menu');
  for (const b of document.querySelectorAll('[data-act="addparticles"]')) prepend(b, 'particles', 16, 'ethri-logo-menu');
  prepend(document.getElementById('psysRailBtn'), 'particles', 20, 'ethri-logo-rail');
  const menu = document.getElementById('cbMenu');
  if (!menu || menu.hidden) return;
  for (const b of menu.querySelectorAll('button[data-cb]')) {
    const k = b.dataset.cb;
    let key = null;
    if (k === 'blueprint') key = 'actorClass';
    else if (k === 'gamesystem') key = 'gameSystems';
    else if (k === 'systems') key = 'pcg';
    else if (k === 'controlprofile') key = 'controls';
    else if (k === 'material') key = 'material';
    else if (k === 'bp-ai_agent') key = 'aiActorClass';
    else if (k && k.startsWith('bp-')) key = 'actorClass';
    else if (k && k.startsWith('mat-')) key = 'material';
    else if (k && k.startsWith('sys-')) key = SYSTEM_LOGO[k.slice(4)] || 'pcg';
    if (key) prepend(b, key, 18, 'ethri-logo-menu');
  }
  for (const b of menu.querySelectorAll('button[data-cb^="audio-"]')) prepend(b, 'audio', 18, 'ethri-logo-menu');
}

function decorateTiles() {
  for (const t of document.querySelectorAll('#contentDock .cb-tile.cb-asset')) {
    const thumb = t.querySelector('.cb-thumb');
    if (!thumb) continue;
    const type = t.dataset.type;
    let key = null;
    if (type === 'blueprint') key = /AI Agent/.test(t.querySelector('.cb-type')?.textContent || '') ? 'aiActorPawn' : 'actorClass';
    else if (type === 'gamesystem') key = 'gameSystems';
    else if (type === 'material') key = 'material';
    else if (type === 'audio') key = 'audio';
    else if (type === 'controlprofile') key = 'controls';
    else if (type === 'gameui') key = 'smartUi';
    else if (type === 'particle_system') key = 'particles';
    else if (type === 'system') key = SYSTEM_LOGO[t.dataset.system] || 'pcg';
    if (!key) continue;
    const have = thumb.querySelector(':scope > img.ethri-logo');
    if (have && have.dataset.ethriLogo === key) continue;
    if (have) have.remove();
    if (type !== 'material') thumb.textContent = '';
    else thumb.classList.add('ethri-mat-thumb');
    thumb.appendChild(icon(key, type === 'material' ? 34 : 44, 'ethri-logo-tile'));
  }
  for (const row of document.querySelectorAll('#contentDock .cb-folder')) {
    const name = row.querySelector('.cb-fname')?.textContent || '';
    if (/Cloud/i.test(name)) {
      const fi = row.querySelector('.cb-ficon');
      if (fi && !fi.querySelector('img.ethri-logo')) { fi.textContent = ''; fi.appendChild(icon('cloud', 16, 'ethri-logo-folder')); }
    }
  }
}

function decorateAll() {
  decorateTabs();
  decorateHeader();
  decorateMode();
  decorateSummaries();
  decorateMenus();
  decorateTiles();
}

export function installEthriLogos() {
  decorateAll();
  let queued = false;
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; decorateAll(); });
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  document.getElementById('mode')?.addEventListener('change', () => decorateMode());
  // Mode can also be changed by scripts / shortcuts; poll cheaply on the next frame after clicks and keys.
  document.addEventListener('click', () => requestAnimationFrame(decorateMode), true);
  document.addEventListener('keyup', () => requestAnimationFrame(decorateMode), true);
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.ethriLogos = () => [...document.querySelectorAll('img.ethri-logo')].map((i) => ({ key: i.dataset.ethriLogo, src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 }));
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installEthriLogos);
else installEthriLogos();
