// Unreal-style Content Browser docked at the bottom of the viewport.
// Folders: Levels, Content (project-scoped, saved inside the .mfproj),
// Beginner content and Default Asset Library > Local Library / Downloaded/Cloud Assets (engine-scoped).
// Original MIT code.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import {
  listAssets, addAssetRecord, removeAssetRecord, notifyAssets, onAssets, importFile, objectFromAsset,
} from './content.js';
import { makeZip, readStoredZip } from './editor.js';
import { blankSpec } from './progmat.js';
import { BLOCKOUT_ASSETS, blockoutThumbnail } from './blockout_lib.js';
import { defaultDynamic } from './dynmat.js';

const ENGINE_KEY = 'engine';
const PREFIX = 'content-browser/';
const ROOTS = [
  { id: 'levels', name: 'Levels', scope: 'project' },
  { id: 'content', name: 'Content', scope: 'project' },
  { id: 'beginner', name: 'Beginner content', scope: 'engine' },
  { id: 'library', name: 'Default Asset Library', scope: 'engine' },
  { id: 'library/local', name: 'Local Library', scope: 'engine', parent: 'library' },
  { id: 'library/cloud', name: 'Downloaded/Cloud Assets', scope: 'engine', parent: 'library' },
];
const TYPE_LABEL = { mesh: 'Static Mesh', level: 'Level', blueprint: 'Actor Blueprint', gamesystem: 'Game System', material: 'Material', texture: 'Texture', audio: 'Sound', controlprofile: 'Control Profile', gameui: 'Game UI', system: 'System' };
const AUDIO_EXT = /\.(wav|mp3|ogg|oga|m4a|aac|flac|opus)$/i;
const TYPE_GLYPH = { mesh: 'M', level: 'L', blueprint: 'B', gamesystem: 'G', material: '\u25cf', texture: 'T', audio: '\u266a', controlprofile: 'C', gameui: 'U', system: 'S' };
const ACTOR_NAMES = { character: 'Character', ai_agent: 'AI Agent', npc: 'Normal NPC', static: 'Static Mesh Actor', camera: 'Camera' };

// v29 Content Browser Systems: right-click > Add > Systems. Mirrors meshforge/systems_menu.py
// (GET /api/systems/catalog); used until the Python catalogue loads, or if it cannot be reached.
const SYSTEMS_FALLBACK = [
  { id: 'game', label: 'Game System', assetType: 'gamesystem', defaultName: 'GameSystem', logo: 'gameSystems' },
  { id: 'controls', label: 'Controls System', assetType: 'system', defaultName: 'ControlsSystem', logo: 'controls' },
  { id: 'controllers', label: 'Controller System', assetType: 'system', defaultName: 'ControllerSystem', logo: 'controller' },
  { id: 'audio', label: 'Audio System', assetType: 'system', defaultName: 'AudioSystem', logo: 'audio' },
  { id: 'crowd', label: 'Crowd System', assetType: 'system', defaultName: 'CrowdSystem', logo: 'crowd' },
  { id: 'pcg', label: 'Procedural Generation (PCG)', assetType: 'system', defaultName: 'PCGSystem', logo: 'pcg' },
  { id: 'smart_ui', label: 'Smart UI System', assetType: 'system', defaultName: 'SmartUISystem', logo: 'smartUi' },
  { id: 'multiplayer', label: 'Multiplayer System', assetType: 'system', defaultName: 'MultiplayerSystem', logo: 'multiplayer' },
  { id: 'landscape', label: 'Landscape System', assetType: 'system', defaultName: 'LandscapeSystem', logo: 'landscape' },
  { id: 'physics', label: 'Physics System', assetType: 'system', defaultName: 'PhysicsSystem', logo: 'systems', logoUrl: 'assets/ethri-logos/ui/systems-logo.png' },
  { id: 'particles', label: 'Particle System', assetType: 'particle_system', defaultName: 'ParticleSystem', logo: 'particles' },
];

export function installContentBrowser(ctx) {
  const { vp, status } = ctx;
  let folders = [];
  let entries = [];
  let hiddenMaterials = new Set();
  let current = 'content';
  let search = '';
  let typeFilter = 'all';
  let selected = null;
  let seq = 1;
  const uid = (p) => p + '_' + Date.now().toString(36) + '_' + (seq++);

  const rootOf = (id) => ROOTS.find((r) => r.id === id);
  function folderInfo(id) {
    const r = rootOf(id); if (r) return { id, name: r.name, parent: r.parent || null, root: true };
    const f = folders.find((x) => x.id === id); if (!f) return null;
    return { ...f, root: false };
  }
  function scopeOf(id) {
    let cur = id; let guard = 0;
    while (cur && guard++ < 100) { const r = rootOf(cur); if (r) return r.scope; cur = folders.find((x) => x.id === cur)?.parent; }
    return 'project';
  }
  function rootIdOf(id) {
    let cur = id; let guard = 0;
    while (cur && guard++ < 100) { if (rootOf(cur)) return cur; cur = folders.find((x) => x.id === cur)?.parent; }
    return 'content';
  }
  const childrenOf = (id) => [
    ...ROOTS.filter((r) => (r.parent || null) === (id || null)).map((r) => ({ id: r.id, name: r.name })),
    ...folders.filter((f) => f.parent === id).map((f) => ({ id: f.id, name: f.name })),
  ];
  function pathOf(id) {
    const out = []; let cur = id; let guard = 0;
    while (cur && guard++ < 100) { const f = folderInfo(cur); if (!f) break; out.unshift({ id: cur, name: f.name }); cur = f.parent; }
    return out;
  }
  const meshFolder = (a) => a.folder || 'content';

  function allItems() {
    const out = [];
    for (const a of listAssets()) out.push({ id: a.id, name: a.name, folder: meshFolder(a), type: 'mesh', mesh: a });
    for (const e of entries) out.push(e);
    const placed = new Set(entries.filter((e) => e.type === 'material').map((e) => e.materialId));
    for (const m of ctx.materials?.() || []) {
      if (placed.has(m.id) || hiddenMaterials.has(m.id)) continue;
      out.push({ id: 'mat_' + m.id, name: m.name, folder: 'library/local', type: 'material', materialId: m.id, virtual: true });
    }
    return out;
  }
  const itemById = (id) => allItems().find((x) => x.id === id) || null;
  function uniqueName(name, folder, ignoreId = null) {
    const base = String(name || 'Asset').trim() || 'Asset';
    const taken = new Set(allItems().filter((a) => a.folder === folder && a.id !== ignoreId).map((a) => a.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 1; ; i++) { const n = `${base}_${i}`; if (!taken.has(n.toLowerCase())) return n; }
  }

  // ---------- DOM ----------
  const dock = ctx.dock;
  dock.classList.add('content-browser', 'cb-dock');
  dock.innerHTML = `
    <div class="cb-resize" title="Drag to resize"></div>
    <div class="cb-head">
      <button type="button" class="cb-fold" title="Collapse / expand Content Browser">\u25be</button>
      <b>Content Browser</b>
      <span class="cb-crumbs"></span>
      <span class="grow"></span>
      <input class="cb-search" type="search" placeholder="Search assets" aria-label="Search assets">
      <select class="cb-filter" aria-label="Filter by type">
        <option value="all">All types</option><option value="mesh">Static Meshes</option><option value="level">Levels</option>
        <option value="blueprint">Actor Blueprints</option><option value="gamesystem">Game Systems</option><option value="material">Materials</option><option value="texture">Textures</option><option value="audio">Sounds</option><option value="controlprofile">Control Profiles</option><option value="gameui">Game UI</option><option value="system">Systems</option>
      </select>
      <button type="button" class="cb-savelevel" title="Save the open level into Levels">Save level</button>
    </div>
    <div class="cb-body">
      <div class="cb-tree" role="tree"></div>
      <div class="cb-main"><div class="cb-tiles"></div></div>
    </div>
    <input class="cb-file" type="file" multiple hidden accept=".glb,.gltf,.fbx,.obj,.mfproj,.png,.jpg,.jpeg,.webp,.wav,.mp3,.ogg,.oga,.m4a,.flac,.opus">`;
  const $ = (s) => dock.querySelector(s);
  const treeEl = $('.cb-tree'), tilesEl = $('.cb-tiles'), crumbsEl = $('.cb-crumbs'), fileEl = $('.cb-file');

  try {
    const saved = JSON.parse(localStorage.getItem('ethri.contentBrowser.ui') || '{}');
    if (saved.height) dock.style.height = Math.max(90, Math.min(600, saved.height)) + 'px';
    if (saved.collapsed) dock.classList.add('collapsed');
  } catch { /* ignore */ }
  const saveUi = () => { try { localStorage.setItem('ethri.contentBrowser.ui', JSON.stringify({ height: dock.offsetHeight, collapsed: dock.classList.contains('collapsed') })); } catch { /* ignore */ } };
  function syncViewportInset() {
    const h = dock.classList.contains('collapsed') ? 28 : dock.offsetHeight;
    vp.style.setProperty('--cb-h', h + 'px');
    $('.cb-fold').textContent = dock.classList.contains('collapsed') ? '\u25b8' : '\u25be';
  }
  $('.cb-fold').onclick = () => { dock.classList.toggle('collapsed'); syncViewportInset(); saveUi(); };
  $('.cb-resize').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY, startH = dock.offsetHeight;
    const move = (ev) => { dock.classList.remove('collapsed'); dock.style.height = Math.max(90, Math.min(vp.clientHeight - 80, startH + (startY - ev.clientY))) + 'px'; syncViewportInset(); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); saveUi(); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });

  // ---------- drawing ----------
  function drawTree() {
    treeEl.replaceChildren();
    const walk = (id, depth) => {
      const f = folderInfo(id); if (!f) return;
      const row = document.createElement('div');
      row.className = 'cb-folder' + (id === current ? ' on' : '');
      row.dataset.folder = id; row.style.paddingLeft = 6 + depth * 14 + 'px';
      const kids = childrenOf(id);
      row.innerHTML = `<span class="cb-twisty">${kids.length ? '\u25be' : ''}</span><span class="cb-ficon">\ud83d\udcc1</span><span class="cb-fname"></span>`;
      row.querySelector('.cb-fname').textContent = f.name;
      row.onclick = () => { current = id; selected = null; draw(); };
      row.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); current = id; draw(); openFolderMenu(e, id); };
      row.ondragover = (e) => { if ([...(e.dataTransfer.types || [])].includes('application/x-mf-cb-item')) { e.preventDefault(); row.classList.add('over'); } };
      row.ondragleave = () => row.classList.remove('over');
      row.ondrop = (e) => {
        row.classList.remove('over');
        if (e.dataTransfer.files?.length) return;
        const id2 = e.dataTransfer.getData('application/x-mf-cb-item');
        if (id2) { e.preventDefault(); e.stopPropagation(); moveItem(id2, id); }
      };
      treeEl.appendChild(row);
      for (const k of kids) walk(k.id, depth + 1);
    };
    for (const r of ROOTS.filter((x) => !x.parent)) walk(r.id, 0);
  }
  function drawCrumbs() {
    crumbsEl.replaceChildren();
    pathOf(current).forEach((p, i) => {
      if (i) { const s = document.createElement('span'); s.textContent = ' / '; crumbsEl.appendChild(s); }
      const b = document.createElement('button'); b.type = 'button'; b.className = 'cb-crumb'; b.textContent = p.name; b.dataset.folder = p.id;
      b.onclick = () => { current = p.id; draw(); };
      crumbsEl.appendChild(b);
    });
  }
  function visibleItems() {
    const q = search.trim().toLowerCase();
    return allItems().filter((a) => {
      if (typeFilter !== 'all' && a.type !== typeFilter) return false;
      if (q) {
        let f = a.folder; let guard = 0;
        while (f && guard++ < 100) { if (f === current) return a.name.toLowerCase().includes(q); f = folderInfo(f)?.parent; }
        return false;
      }
      return a.folder === current;
    });
  }
  function drawTiles() {
    tilesEl.replaceChildren();
    if (!search.trim()) for (const sub of childrenOf(current)) {
      const t = document.createElement('div');
      t.className = 'cb-tile cb-subfolder'; t.dataset.folder = sub.id;
      t.innerHTML = `<div class="cb-thumb cb-thumb-folder">\ud83d\udcc1</div><div class="cb-name"></div><div class="cb-type">Folder</div>`;
      t.querySelector('.cb-name').textContent = sub.name;
      t.ondblclick = () => { current = sub.id; draw(); };
      t.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); openFolderMenu(e, sub.id); };
      tilesEl.appendChild(t);
    }
    const items = visibleItems();
    for (const a of items) {
      const t = document.createElement('div');
      t.className = 'cb-tile cb-asset' + (a.id === selected ? ' on' : ''); t.dataset.id = a.id; t.dataset.type = a.type; t.dataset.name = a.name;
      if (a.systemKind) t.dataset.system = a.systemKind; else delete t.dataset.system;
      t.draggable = true;
      t.title = `${a.name} (${TYPE_LABEL[a.type] || a.type})`;
      t.innerHTML = `<div class="cb-thumb cb-thumb-${a.type}"></div><div class="cb-name"></div><div class="cb-type"></div>`;
      t.querySelector('.cb-name').textContent = a.name;
      const mat = a.type === 'material' ? ctx.materialById?.(a.materialId) : null;
      t.querySelector('.cb-type').textContent = a.type === 'particle_system' ? ((a.particleType === 'hair' ? 'Hair' : 'Emitter') + ' Particle System') : a.type === 'system' ? (findSystem(a.systemKind)?.label || 'System') : a.type === 'blueprint' ? `${TYPE_LABEL.blueprint} \u00b7 ${ACTOR_NAMES[a.actorType] || ''}`
        : (mat?.kind === 'dynamic' ? 'Dynamic Material' : mat?.kind === 'program' ? 'Smart Material' : (TYPE_LABEL[a.type] || a.type));
      const thumb = t.querySelector('.cb-thumb');
      if (a.type === 'texture' && a.dataUrl) { thumb.style.backgroundImage = `url(${a.dataUrl})`; thumb.classList.add('img'); }
      else if (a.type === 'material') { thumb.textContent = TYPE_GLYPH.material; thumb.style.color = mat?.kind === 'dynamic' ? (mat.background || '#88a') : (mat?.color && mat.kind !== 'program' ? mat.color : (mat?.pbr?.color || '#c8c8c8')); }
      else if (a.type === 'mesh' && a.mesh?.thumb) { thumb.style.backgroundImage = 'url(' + a.mesh.thumb + ')'; thumb.classList.add('img'); }
      else thumb.textContent = TYPE_GLYPH[a.type] || '?';
      t.onclick = () => { selected = a.id; tilesEl.querySelectorAll('.cb-tile').forEach((x) => x.classList.remove('on')); t.classList.add('on'); };
      t.ondblclick = (e) => { e.preventDefault(); activate(a); };
      t.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); selected = a.id; openItemMenu(e, a); };
      t.ondragstart = (e) => {
        e.dataTransfer.setData('application/x-mf-cb-item', a.id);
        if (a.type === 'mesh') {
          e.dataTransfer.setData('application/x-meshforge-asset', a.id);
          e.dataTransfer.setData('text/plain', 'mf-asset:' + a.id);
        } else if (a.type === 'material') {
          e.dataTransfer.setData('text/x-mf-material', a.materialId);
          e.dataTransfer.setData('text/plain', 'mf-material:' + a.materialId);
        } else e.dataTransfer.setData('text/plain', 'mf-cb:' + a.id);
        e.dataTransfer.effectAllowed = 'copy';
      };
      tilesEl.appendChild(t);
    }
    if (!items.length && (search.trim() || !childrenOf(current).length)) {
      const empty = document.createElement('div'); empty.className = 'cb-empty hint0';
      empty.textContent = 'Nothing here. Right-click to import an asset or create something.';
      tilesEl.appendChild(empty);
    }
  }
  function draw() { drawTree(); drawCrumbs(); drawTiles(); syncViewportInset(); }
  onAssets(() => draw());

  // Viewport drop of a blueprint / game system tile places it. Meshes and materials use the existing drop handlers.
  vp.addEventListener('drop', async (e) => {
    const id = e.dataTransfer?.getData('application/x-mf-cb-item');
    if (!id) return;
    const a = itemById(id);
    if (!a || a.type === 'mesh' || a.type === 'material') return;
    e.preventDefault(); e.stopPropagation();
    if (a.type === 'blueprint' || a.type === 'gamesystem') await addToViewport(a);
    else if (a.type === 'audio') window.MeshForge?.audio?.addAudioActor?.(a.id);
    else if (a.type === 'particle_system') window.MeshForge?.particles?.attachAssetFromDrop?.(a.particleAssetId || a.id, e);
    else if (a.type === 'system') openSystemAsset(a);
    else if (a.type === 'level') status('Double-click a level in Levels to open it.');
  }, true);

  dock.addEventListener('drop', async (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation(); dock.classList.remove('over');
    const folder = e.target.closest?.('[data-folder]')?.dataset.folder || current;
    for (const f of files) await importIntoBrowser(f, folder);
  }, true);

  $('.cb-search').oninput = (e) => { search = e.target.value; drawTiles(); };
  $('.cb-filter').onchange = (e) => { typeFilter = e.target.value; drawTiles(); };
  $('.cb-savelevel').onclick = () => saveLevel();
  $('.cb-main').addEventListener('contextmenu', (e) => { if (e.target.closest('.cb-tile')) return; e.preventDefault(); openCreateMenu(e, current); });

  // ---------- menus ----------
  const menu = document.createElement('div'); menu.id = 'cbMenu'; menu.className = 'cb-menu objmenu'; menu.hidden = true; document.body.appendChild(menu);
  function showMenu(e, rows) {
    menu.replaceChildren();
    const mk = (row, host) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = row.label; b.dataset.cb = row.key || row.label;
      if (row.sub) {
        b.classList.add('cb-has-sub');
        const sub = document.createElement('div'); sub.className = 'cb-submenu';
        for (const s of row.sub) mk(s, sub);
        b.appendChild(sub);
      } else b.onclick = (ev) => { ev.stopPropagation(); hideMenu(); row.fn(); };
      if (row.sub) b.addEventListener('mouseenter', () => fitSubmenu(b));
      host.appendChild(b);
    };
    for (const row of rows) {
      if (row === '-') { menu.appendChild(document.createElement('hr')); continue; }
      if (row.header) { const h = document.createElement('b'); h.className = 'cb-menu-head'; h.textContent = row.header; menu.appendChild(h); continue; }
      mk(row, menu);
    }
    menu.hidden = false;
    menu.style.left = '0px'; menu.style.top = '0px';
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(e.clientX, innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(4, Math.min(e.clientY - r.height, innerHeight - r.height - 8)) + 'px';
  }
  // v29: keep a submenu on screen. The Content Browser sits at the bottom, so a long submenu
  // (Systems) is shifted up, and it opens to the left when there is no room on the right.
  function fitSubmenu(b) {
    const sub = b.querySelector(':scope > .cb-submenu'); if (!sub) return;
    sub.style.left = '100%'; sub.style.right = 'auto'; sub.style.top = '-4px';
    sub.style.maxHeight = ''; sub.style.overflowY = '';
    let r = sub.getBoundingClientRect();
    if (r.right > innerWidth - 4) { sub.style.left = 'auto'; sub.style.right = '100%'; }
    if (r.height > innerHeight - 8) { sub.style.maxHeight = (innerHeight - 8) + 'px'; sub.style.overflowY = 'auto'; }
    r = sub.getBoundingClientRect();
    let top = -4;
    if (r.bottom > innerHeight - 4) top -= r.bottom - (innerHeight - 4);
    if (r.top + (top + 4) < 4) top = 4 - b.getBoundingClientRect().top;
    sub.style.top = top + 'px';
  }
  const hideMenu = () => { menu.hidden = true; };
  addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) hideMenu(); }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });

  let pendingFolder = 'content';
  fileEl.onchange = async () => { const files = [...fileEl.files]; fileEl.value = ''; for (const f of files) await importIntoBrowser(f, pendingFolder); };
  function pickImport(folder) { pendingFolder = folder; fileEl.click(); }

  function createRows(folder) {
    return [
      { label: 'Import Asset...', key: 'import', fn: () => pickImport(folder) },
      { label: 'New Folder', key: 'newfolder', fn: () => newFolder(folder) },
      '-',
      { header: 'Add' },
      { label: 'Actor Class Blueprint \u25b8', key: 'blueprint', sub: Object.entries(ACTOR_NAMES).map(([t, label]) => ({ label, key: 'bp-' + t, fn: () => createBlueprintAsset(folder, t) })) },
      { label: 'Systems \u25b8', key: 'systems', sub: systemsCatalog.map((sy) => ({ label: sy.label, key: 'sys-' + sy.id, fn: () => (sy.id === 'particles' && window.MeshForge?.particles?.openCreateDialog ? window.MeshForge.particles.openCreateDialog({ mode: 'content_browser', folder }) : addSystemAsset(sy.id, { folder })) })) },
      { label: 'Game System', key: 'gamesystem', fn: () => createGameSystem(folder) },
      { label: 'Material \u25b8', key: 'material', sub: [
        { label: 'Default Material', key: 'mat-default', fn: () => createMaterial(folder, 'default') },
        { label: 'Dynamic Material', key: 'mat-dynamic', fn: () => createMaterial(folder, 'dynamic') },
        { label: 'Smart Material', key: 'mat-smart', fn: () => createMaterial(folder, 'smart') },
      ] },
    ];
  }
  function openCreateMenu(e, folder) { showMenu(e, createRows(folder)); }
  function openFolderMenu(e, id) {
    const f = folderInfo(id);
    const rows = createRows(id);
    if (id === 'levels' || rootIdOf(id) === 'levels') rows.push('-', { label: 'Save Current Level Here', key: 'savelevel', fn: () => saveLevel() });
    if (f && !f.root) rows.push('-', { label: 'Rename Folder', key: 'renamefolder', fn: () => renameFolder(id) }, { label: 'Delete Folder', key: 'deletefolder', fn: () => deleteFolder(id) });
    showMenu(e, rows);
  }
  function openItemMenu(e, a) {
    const rows = [];
    if (a.type === 'level') rows.push({ label: 'Open / Load Level', key: 'open', fn: () => loadLevel(a) });
    else rows.push({ label: 'Open', key: 'open', fn: () => openItem(a) });
    if (a.type === 'mesh' || a.type === 'blueprint' || a.type === 'gamesystem') rows.push({ label: 'Add to Viewport', key: 'add', fn: () => addToViewport(a) });
    if (a.type === 'material') rows.push({ label: 'Apply Material to Selection', key: 'apply', fn: () => addToViewport(a) });
    if (a.type === 'mesh') rows.push({ label: 'Edit Collision', key: 'collision', fn: () => ctx.editCollision?.(a.mesh) });
    if (a.type === 'system') rows.push({ label: 'Add to Level', key: 'system-place', fn: () => openSystemAsset(a) });
    if (a.type === 'audio') rows.push(
      { label: 'Play Preview', key: 'audio-play', fn: () => window.MeshForge?.audio?.preview?.(a.id) },
      { label: 'Stop Preview', key: 'audio-stop', fn: () => window.MeshForge?.audio?.stopPreview?.() },
      { label: 'Add to Level as Audio Actor', key: 'audio-place', fn: () => window.MeshForge?.audio?.addAudioActor?.(a.id) },
      { label: 'Attach to Selected Actor', key: 'audio-attach', fn: () => window.MeshForge?.audio?.attachToSelected?.(a.id) },
    );
    rows.push('-', { label: 'Rename', key: 'rename', fn: () => renameItem(a) }, { label: 'Duplicate', key: 'duplicate', fn: () => duplicateItem(a) }, { label: 'Delete', key: 'delete', fn: () => deleteItem(a) });
    showMenu(e, rows);
  }

  // ---------- folder actions ----------
  function newFolder(parent) {
    const name = prompt('Folder name', 'New Folder'); if (!name) return null;
    const f = { id: uid('folder'), name: name.trim() || 'New Folder', parent };
    folders.push(f); current = f.id; draw(); persistSoon(); return f;
  }
  function renameFolder(id) {
    const f = folders.find((x) => x.id === id); if (!f) return;
    const name = prompt('Folder name', f.name); if (!name) return;
    f.name = name.trim() || f.name; draw(); persistSoon();
  }
  function deleteFolder(id) {
    const f = folders.find((x) => x.id === id); if (!f) return;
    const kids = folders.filter((x) => x.parent === id);
    const items = allItems().filter((a) => a.folder === id);
    if ((kids.length || items.length) && !confirm(`Delete "${f.name}"? Its contents move to the parent folder.`)) return;
    for (const k of kids) k.parent = f.parent;
    for (const a of items) setItemFolder(a, f.parent);
    folders = folders.filter((x) => x.id !== id);
    if (current === id || !folderInfo(current)) current = f.parent;
    draw(); persistSoon();
  }
  function setItemFolder(a, folder) {
    if (a.type === 'mesh') a.mesh.folder = folder;
    else if (a.virtual) { entries.push({ id: a.id, name: a.name, folder, type: 'material', materialId: a.materialId }); }
    else { const e = entries.find((x) => x.id === a.id); if (e) e.folder = folder; }
  }
  function moveItem(id, folder) { const a = itemById(id); if (!a) return; setItemFolder(a, folder); draw(); persistSoon(); }

  // ---------- import ----------
  async function importIntoBrowser(file, folder = current) {
    const fname = file.name;
    const base = fname.replace(/\.[^.]+$/, '');
    try {
      if (/\.(png|jpe?g|webp)$/i.test(fname)) {
        const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
        const e = { id: uid('tex'), name: uniqueName(base, folder), folder, type: 'texture', dataUrl };
        entries.push(e); draw(); persistSoon(); status(`Imported texture ${fname} into ${folderInfo(folder)?.name}`); return e;
      }
      if (AUDIO_EXT.test(fname)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!bytes.length) { status(`${fname}: the audio file is empty`); return null; }
        const e = { id: uid('aud'), name: uniqueName(base, folder), fileName: fname, folder, type: 'audio', mime: file.type || audioMime(fname), bytes };
        entries.push(e); selected = e.id; draw(); persistSoon();
        status(`Imported sound ${fname} into ${folderInfo(folder)?.name}. Right-click it to preview, or add it to the level as an audio actor.`);
        return e;
      }
      if (/\.(mfproj|json)$/i.test(fname)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const e = { id: uid('level'), name: uniqueName(base, folder), fileName: fname, folder, type: 'level', bytes };
        entries.push(e); draw(); persistSoon(); status(`Imported level ${fname} into ${folderInfo(folder)?.name}`); return e;
      }
      if (!/\.(glb|gltf|fbx|obj)$/i.test(fname)) { status(`${fname}: unsupported asset type`); return null; }
      const rec = await importFile(file);
      if (!rec) { status(`${fname}: no mesh found`); return null; }
      rec.folder = folder; rec.fileName = fname;
      rec.name = uniqueName(base, folder, rec.id);
      notifyAssets(); persistSoon();
      status(`Imported ${fname} into ${folderInfo(folder)?.name}. Drag it into the viewport or right-click > Add to Viewport.`);
      return rec;
    } catch (err) { status(`Could not import ${fname}: ${err.message || err}`); return null; }
  }

  function audioMime(name) {
    const ext = (String(name).match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
    return { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac' }[ext] || 'application/octet-stream';
  }

  // File -> Import places the asset in the viewport and registers it here, in Content/<asset file name>.
  async function registerViewportImport(file, beforeIds = null) {
    if (!file?.name) return null;
    await ready;
    const base = file.name.replace(/\.[^.]+$/, '');
    if (/\.mfproj$/i.test(file.name)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hit = entries.find((e) => e.type === 'level' && e.folder === 'levels' && e.name === base);
      if (hit) hit.bytes = bytes;
      else entries.push({ id: uid('level'), name: base, fileName: file.name, folder: 'levels', type: 'level', bytes });
      draw(); persistSoon(); return true;
    }
    if (!/\.(glb|gltf|fbx|obj)$/i.test(file.name)) return null;
    let f = folders.find((x) => x.parent === 'content' && x.name === base && x.fromImport);
    if (!f) { f = { id: uid('folder'), name: uniqueFolderName(base, 'content'), parent: 'content', fromImport: true }; folders.push(f); }
    // Reuse the record the viewport import already created, so the mesh is stored once.
    let rec = beforeIds ? listAssets().find((a) => !beforeIds.has(a.id) && !a.beginner) : null;
    if (!rec) {
      try { rec = await importFile(file); } catch (err) { console.warn('Content Browser: could not register import', err); }
    }
    if (rec) { rec.folder = f.id; rec.fileName = file.name; rec.name = base; }
    notifyAssets(); draw(); persistSoon();
    return rec;
  }
  function uniqueFolderName(name, parent) {
    const taken = new Set(folders.filter((f) => f.parent === parent).map((f) => f.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 1; ; i++) if (!taken.has(`${name}_${i}`.toLowerCase())) return `${name}_${i}`;
  }

  // ---------- create ----------
  function createBlueprintAsset(folder, actorType) {
    const label = ACTOR_NAMES[actorType] || actorType;
    const bp = ctx.createBlueprint?.({ name: uniqueName('BP_' + label.replace(/\s+/g, ''), folder), actorType });
    if (!bp?.ok) { status(bp?.error || 'Could not create the blueprint'); return null; }
    const e = { id: uid('bp'), name: bp.name, folder, type: 'blueprint', blueprintId: bp.id, actorType };
    entries.push(e); selected = e.id; draw(); persistSoon();
    status(`Created ${label} blueprint ${bp.name}. Drag it into the viewport to place an actor.`);
    return e;
  }
  function createGameSystem(folder) {
    const e = { id: uid('gs'), name: uniqueName('GameSystem', folder), folder, type: 'gamesystem',
      source: '// Game System: runs on the Level when Play starts.\nfunction onStart() {\n}\n\nfunction onUpdate(dt) {\n}\n' };
    entries.push(e); selected = e.id; draw(); persistSoon();
    status(`Created Game System ${e.name}. Double-click to edit its script.`);
    return e;
  }
  // ---------- v29 Systems (right-click > Add > Systems) ----------
  let systemsCatalog = SYSTEMS_FALLBACK.map((s) => ({ ...s }));
  const systemsCatalogReady = fetch('api/systems/catalog').then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (j?.ok && Array.isArray(j.systems) && j.systems.length) systemsCatalog = j.systems;
    return systemsCatalog;
  }).catch(() => systemsCatalog);
  const normSystem = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  function findSystem(v) {
    const k = normSystem(v);
    if (!k) return null;
    return systemsCatalog.find((s) => s.id === k || normSystem(s.label) === k || (s.aliases || []).some((a) => normSystem(a) === k))
      || SYSTEMS_FALLBACK.find((s) => s.id === k) || null;
  }
  function systemFolder(folder) {
    if (folder && folderInfo(folder)) return folder;
    if (folder) { const hit = [...ROOTS, ...folders].find((f) => f.name.toLowerCase() === String(folder).toLowerCase()); if (hit) return hit.id; }
    return scopeOf(current) === 'project' ? current : 'content';
  }
  // Creates a system asset in the Content Browser exactly like createBlueprintAsset does for a character blueprint.
  function addSystemAsset(kind, opts = {}) {
    const sy = findSystem(kind);
    if (!sy) return { ok: false, error: 'Unknown system: ' + kind, systems: systemsCatalog.map((s) => s.id) };
    const folder = systemFolder(opts.folder);
    if (sy.assetType === 'gamesystem' || sy.id === 'game') {
      const e = { id: uid('gs'), name: uniqueName(opts.name || 'GameSystem', folder), folder, type: 'gamesystem',
        source: '// Game System: runs on the Level when Play starts.\nfunction onStart() {\n}\n\nfunction onUpdate(dt) {\n}\n' };
      entries.push(e); selected = e.id; current = folder; draw(); persistSoon();
      status('Created Game System ' + e.name + '. Double-click to edit its script.');
      if (opts.open) openItem(e);
      return { ok: true, id: e.id, name: e.name, folder, type: e.type, system: 'game' };
    }
    if (sy.id === 'particles' || sy.assetType === 'particle_system') {
      const pType = opts.system_type === 'hair' ? 'hair' : 'emitter';
      const pName = uniqueName(opts.name || (pType === 'hair' ? 'HairSystem' : 'ParticleSystem'), folder);
      const pid = opts.particleAssetId || uid('psys');
      const e = { id: pid, particleAssetId: pid, name: pName, folder, type: 'particle_system', systemKind: 'particles', particleType: pType };
      entries.push(e); selected = e.id; current = folder; draw(); persistSoon();
      if (window.MeshForge?.particles?.syncAssetFromCB) window.MeshForge.particles.syncAssetFromCB(e);
      status('Created ' + (pType === 'hair' ? 'Hair' : 'Emitter') + ' Particle System ' + e.name);
      if (opts.open) window.MeshForge?.particles?.openAsset?.(e.particleAssetId);
      return { ok: true, id: e.id, name: e.name, folder, type: e.type, system: 'particles', system_type: pType };
    }
    const e = { id: uid('sys'), name: uniqueName(opts.name || sy.defaultName || sy.label.replace(/\W+/g, ''), folder), folder, type: 'system', systemKind: sy.id };
    entries.push(e); selected = e.id; current = folder; draw(); persistSoon();
    status('Created ' + sy.label + ' ' + e.name + '. Double-click to open it.');
    if (opts.open) openSystemAsset(e);
    return { ok: true, id: e.id, name: e.name, folder, type: e.type, system: sy.id };
  }
  function openSystemAsset(a) {
    const M = window.MeshForge || {};
    const kind = a.systemKind;
    const click = (sel) => { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; };
    let ok = false;
    if (kind === 'controls') { M.controls?.togglePanel?.(true, 'profiles'); ok = !!M.controls; }
    else if (kind === 'controllers') { M.controls?.togglePanel?.(true, 'controller'); ok = !!M.controls; }
    else if (kind === 'audio') { M.audio?.togglePanel?.(true); ok = !!M.audio; }
    else if (kind === 'crowd') { M.crowd?.togglePanel?.(true); ok = !!M.crowd; }
    else if (kind === 'pcg') { M.pcg?.togglePanel?.(true); ok = !!M.pcg; }
    else if (kind === 'smart_ui') { M.smartUi?.togglePanel?.(true); ok = !!M.smartUi; }
    else if (kind === 'physics') { M.physics?.togglePanel?.(true); ok = !!M.physics; }
    else if (kind === 'multiplayer') {
      const panel = document.getElementById('mpPanel');
      if (panel?.hidden) ok = click('#mpBtn'); else ok = !!panel;
    } else if (kind === 'landscape') {
      if (!document.body.classList.contains('ws-land')) click('#tabLand');
      ok = true;
    }
    const label = findSystem(kind)?.label || 'System';
    status(ok ? 'Opened ' + label + ' ' + a.name : label + ' is not available');
    return { ok, id: a.id, system: kind, name: a.name };
  }
  function listSystemAssets() {
    return entries.filter((e) => e.type === 'system' || e.type === 'gamesystem')
      .map((e) => ({ id: e.id, name: e.name, folder: e.folder, type: e.type, system: e.type === 'gamesystem' ? 'game' : e.systemKind }));
  }

  function createMaterial(folder, kind) {
    let id = null;
    if (kind === 'default') id = ctx.createMaterial?.({ name: 'M_Default', color: '#d0d0d0' });
    else if (kind === 'dynamic') id = ctx.createMaterial?.({ ...defaultDynamic({ name: 'M_Dynamic' }) });
    else id = ctx.createMaterial?.({ ...blankSpec('M_Smart') });
    if (!id) { status('Could not create the material'); return null; }
    const m = ctx.materialById?.(id);
    const e = { id: 'mat_' + id, name: m?.name || 'Material', folder, type: 'material', materialId: id, materialKind: kind };
    entries.push(e); selected = e.id; draw(); persistSoon();
    status(`Created ${kind === 'smart' ? 'Smart' : kind === 'dynamic' ? 'Dynamic' : 'Default'} Material ${e.name}. Drag it onto an object to apply it.`);
    return e;
  }

  // ---------- item actions ----------
  async function activate(a) {
    if (a.type === 'level') return loadLevel(a);
    if (a.type === 'mesh' || a.type === 'blueprint') return addToViewport(a);
    return openItem(a);
  }
  function openItem(a) {
    if (a.type === 'level') return loadLevel(a);
    if (a.type === 'mesh') return ctx.editCollision?.(a.mesh);
    if (a.type === 'blueprint') return ctx.openBlueprint?.(a.blueprintId);
    if (a.type === 'audio') return window.MeshForge?.audio?.preview?.(a.id);
    if (a.type === 'particle_system') return window.MeshForge?.particles?.openAsset?.(a.particleAssetId || a.id);
    if (a.type === 'system') return openSystemAsset(a);
    if (a.type === 'gamesystem') return ctx.openGameSystem?.(a, (src) => { const e = entries.find((x) => x.id === a.id); if (e) { e.source = src; persistSoon(); } });
    if (a.type === 'material') return ctx.openMaterial?.(a.materialId);
    if (a.type === 'texture') status(`Texture ${a.name}`);
  }
  async function addToViewport(a) {
    if (a.type === 'mesh') { const node = await ctx.placeAsset?.(a.mesh); status(`Added ${a.name} to the viewport`); return node; }
    if (a.type === 'blueprint') {
      const r = ctx.spawnBlueprint?.(a.blueprintId);
      status(!r || r.ok === false ? (r?.error || 'Could not place the blueprint') : `Placed ${a.name} in the viewport`); return r;
    }
    if (a.type === 'material') {
      const ok = ctx.assignMaterial?.(a.materialId);
      status(ok === false ? 'Select an object first, or drag the material onto it' : `Applied ${a.name}`); return ok;
    }
    if (a.type === 'gamesystem') {
      const r = ctx.attachGameSystem?.(a);
      status(r?.ok === false ? (r.error || 'Could not attach the Game System') : `Attached Game System ${a.name} to the Level`); return r;
    }
    return null;
  }
  async function loadLevel(a) {
    if (!a.bytes) { status('That level has no saved data'); return null; }
    ctx.closeCollision?.();
    const keepLevels = entries.filter((e) => e.type === 'level' && e.folder === 'levels').map((e) => ({ ...e }));
    const b = a.bytes;
    const r = await ctx.openProjectBytes?.(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    // The Levels list belongs to the project: opening a level must not drop the other saved levels.
    for (const lv of keepLevels) if (!entries.some((e) => e.type === 'level' && e.folder === 'levels' && e.name === lv.name)) entries.push(lv);
    status(r?.ok === false ? `Could not open ${a.name}: ${r.error}` : `Opened level ${a.name}`);
    draw(); persistSoon();
    return r;
  }
  async function saveLevel(name) {
    const blob = await ctx.buildProject?.();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let levelName = name || ctx.projectName?.() || '';
    if (!levelName) levelName = prompt('Level name', 'Level') || '';
    levelName = String(levelName).replace(/\.mfproj$/i, '').trim();
    if (!levelName) return null;
    const hit = entries.find((e) => e.type === 'level' && e.folder === 'levels' && e.name === levelName);
    if (hit) hit.bytes = bytes;
    else entries.push({ id: uid('level'), name: levelName, fileName: levelName + '.mfproj', folder: 'levels', type: 'level', bytes });
    draw(); persistSoon();
    status(`Saved level ${levelName} into Levels`);
    return levelName;
  }
  function renameItem(a) {
    const name = prompt('Rename', a.name); if (!name || !name.trim()) return;
    const next = name.trim();
    if (a.type === 'mesh') a.mesh.name = next;
    else if (a.virtual) ctx.renameMaterial?.(a.materialId, next);
    else { const e = entries.find((x) => x.id === a.id); if (e) e.name = next; if (a.type === 'material') ctx.renameMaterial?.(a.materialId, next); if (a.type === 'particle_system') window.MeshForge?.particles?.onCBAssetRenamed?.(a.particleAssetId || a.id, next); }
    notifyAssets(); draw(); persistSoon();
  }
  async function duplicateItem(a) {
    if (a.type === 'mesh') {
      const src = a.mesh;
      addAssetRecord({ ...src, id: uid('asset'), name: uniqueName(src.name + '_copy', a.folder), folder: a.folder,
        parts: src.parts.map((p) => ({ geometry: p.geometry.clone(), material: Array.isArray(p.material) ? p.material.map((m) => m.clone()) : p.material?.clone() })),
        collision: src.collision ? JSON.parse(JSON.stringify(src.collision)) : undefined });
    } else if (a.type === 'material') {
      const id = ctx.duplicateMaterial?.(a.materialId);
      if (id) { const m = ctx.materialById?.(id); entries.push({ id: 'mat_' + id, name: m?.name || a.name, folder: a.folder, type: 'material', materialId: id }); }
    } else if (a.type === 'blueprint') {
      const bp = ctx.blueprintById?.(a.blueprintId);
      const made = ctx.createBlueprint?.({ ...(bp || {}), id: undefined, name: uniqueName(a.name + '_copy', a.folder), actorType: a.actorType });
      if (made?.ok) entries.push({ ...a, id: uid('bp'), name: made.name, blueprintId: made.id });
    } else {
      const copy = { ...a, id: uid(a.type), name: uniqueName(a.name + '_copy', a.folder) };
      if (a.bytes) copy.bytes = a.bytes.slice();
      entries.push(copy);
    }
    draw(); persistSoon();
  }
  function deleteItem(a) {
    if (a.builtin) { status('Built-in sounds cannot be deleted'); return; }
    if (!confirm(`Delete "${a.name}" from the Content Browser?`)) return;
    if (a.type === 'mesh') removeAssetRecord(a.id);
    else {
      entries = entries.filter((x) => x.id !== a.id);
      if (a.type === 'material') hiddenMaterials.add(a.materialId);
      if (a.type === 'particle_system') window.MeshForge?.particles?.onCBAssetDeleted?.(a.particleAssetId || a.id);
    }
    if (selected === a.id) selected = null;
    draw(); persistSoon();
  }

  // ---------- beginner content ----------
  function seedBeginner() {
    if (listAssets().some((a) => a.beginner)) return;
    const mk = (name, geo, folder, color) => {
      geo.computeBoundingBox();
      const bb = geo.boundingBox; geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
      const size = bb.getSize(new THREE.Vector3());
      addAssetRecord({ id: 'beg_' + name.replace(/\W+/g, '_').toLowerCase(), name, category: 'prop', parts: [{ geometry: geo, material: new THREE.MeshStandardMaterial({ color, roughness: 0.7 }) }], size: { x: size.x, y: size.y, z: size.z, rigged: false }, folder, beginner: true });
    };
    mk('Cube', new THREE.BoxGeometry(1, 1, 1), 'beginner', 0xb0b0b0);
    mk('Sphere', new THREE.SphereGeometry(0.5, 32, 20), 'beginner', 0xb0b0b0);
    mk('Cylinder', new THREE.CylinderGeometry(0.5, 0.5, 1, 32), 'beginner', 0xb0b0b0);
    mk('Cone', new THREE.ConeGeometry(0.5, 1, 32), 'beginner', 0xb0b0b0);
    mk('Plane', new THREE.BoxGeometry(2, 0.02, 2), 'beginner', 0x9aa0a6);
    mk('Ramp', new THREE.CylinderGeometry(0.001, 1.2, 1, 4, 1).rotateY(Math.PI / 4), 'beginner', 0xa8a8a8);
    mk('Wall', new THREE.BoxGeometry(2, 1.5, 0.15), 'beginner', 0xc0b8a8);
    mk('Pillar', new THREE.CylinderGeometry(0.25, 0.25, 2, 20), 'beginner', 0xc0b8a8);
  }
  // Blockout library: low-poly blockout shapes + modular geo pieces, preloaded in Beginner content by default.
  function seedBlockout() {
    for (const def of BLOCKOUT_ASSETS) {
      if (listAssets().some((a) => a.id === def.id)) continue;
      const geo = def.make();
      geo.computeBoundingBox();
      const size = geo.boundingBox.getSize(new THREE.Vector3());
      addAssetRecord({
        id: def.id, name: def.name, category: 'blockout', parts: [{ geometry: geo, material: new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.8, flatShading: true }) }],
        size: { x: size.x, y: size.y, z: size.z, rigged: false }, folder: 'beginner', beginner: true, blockout: true,
        thumb: blockoutThumbnail(geo, def.color),
      });
    }
  }

  // v24 Audio System: the procedural built-in sounds, listed in Beginner content (generated in audio.js, no files).
  function addControlProfileAsset(profileId = 'pc', label = 'Control Profile', folder = current) {
    const id = 'ctrl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const entry = { id, type: 'controlprofile', name: label || ('Profile: ' + profileId), folder: folder || 'content', profileId: profileId || 'pc' };
    entries.push(entry);
    draw(); persistSoon();
    return entry;
  }
  function addGameUiAsset(uiId, label = 'Game UI', folder = current) {
    const id = 'sui_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const entry = { id, type: 'gameui', name: label || 'Game UI', folder: folder || 'content', uiId: uiId || null };
    entries.push(entry);
    draw(); persistSoon();
    return entry;
  }
  function seedAudio() {
    const list = [['builtin:footstep', 'Footstep'], ['builtin:pickup', 'Pickup'], ['builtin:ui_click', 'UI Click'], ['builtin:ambient_wind', 'Ambient Wind'], ['builtin:music_loop', 'Music Loop']];
    for (const [id, name] of list) if (!entries.some((e) => e.id === id)) entries.push({ id, name, folder: 'beginner', type: 'audio', builtin: true });
  }

  function glbHasSkin(bytes) {
    try {
      const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (b.length < 20 || b[0] !== 0x67 || b[1] !== 0x6c || b[2] !== 0x54 || b[3] !== 0x46) return false;
      const len = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(12, true);
      const doc = JSON.parse(dec.decode(b.subarray(20, 20 + len)));
      return Array.isArray(doc.skins) && doc.skins.length > 0;
    } catch { return false; }
  }

  // GNM demo: register a rigged GLB (ArrayBuffer) under Content/<name>, skeleton preserved.
  async function registerRiggedGlb(name, buffer, folder = 'content') {
    await ready;
    const file = new File([buffer], `${name}.glb`, { type: 'model/gltf-binary' });
    const rec = await importFile(file);
    if (!rec) return null;
    if (!rec.rigGlb) rec.rigGlb = buffer.slice(0);
    rec.size = { ...(rec.size || {}), rigged: true };
    rec.gnm = true;
    rec.folder = folder; rec.fileName = `${name}.glb`;
    rec.name = uniqueName(name, folder, rec.id);
    notifyAssets(); draw(); persistSoon();
    return rec;
  }

  // ---------- persistence ----------
  const enc = new TextEncoder(), dec = new TextDecoder();
  async function meshToGlb(a) {
    if (a.rigGlb) return new Uint8Array(a.rigGlb.slice(0)); // rigged asset: keep the original skinned GLB
    const obj = objectFromAsset(a);
    return new Uint8Array(await new GLTFExporter().parseAsync(obj, { binary: true, onlyVisible: false }));
  }
  async function glbToParts(bytes) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf, '', res, rej));
    gltf.scene.updateMatrixWorld(true);
    const parts = [];
    gltf.scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const geo = o.geometry.clone(); geo.applyMatrix4(o.matrixWorld);
      const mat = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : (o.material ? o.material.clone() : new THREE.MeshStandardMaterial({ color: 0xcccccc }));
      parts.push({ geometry: geo, material: mat });
    });
    return parts;
  }
  async function serialize(scope) {
    const files = [];
    const inScope = (folder) => scopeOf(folder) === scope;
    const meta = { version: 1, folders: folders.filter((f) => inScope(f.parent)).map((f) => ({ ...f })), meshes: [], entries: [] };
    for (const a of listAssets()) {
      if (a.beginner || !inScope(meshFolder(a))) continue;
      const file = `mesh_${meta.meshes.length}.glb`;
      try { files.push({ name: PREFIX + file, data: await meshToGlb(a) }); } catch (err) { console.warn(err); continue; }
      meta.meshes.push({ id: a.id, name: a.name, folder: meshFolder(a), file, category: a.category, fileName: a.fileName || null, collision: a.collision || null, rigged: !!a.size?.rigged, ...(a.gnm ? { gnm: true } : {}) });
    }
    for (const e of entries) {
      if (!inScope(e.folder)) continue;
      const row = { ...e };
      if (e.bytes && e.type === 'audio') { const ext = (String(e.fileName || '').match(/\.[a-z0-9]+$/i)?.[0] || '.bin').toLowerCase(); const file = `audio_${meta.entries.length}${ext}`; files.push({ name: PREFIX + file, data: e.bytes }); row.file = file; delete row.bytes; }
      else if (e.bytes) { const file = `level_${meta.entries.length}.mfproj`; files.push({ name: PREFIX + file, data: e.bytes }); row.file = file; delete row.bytes; }
      meta.entries.push(row);
    }
    if (scope === 'engine') meta.hiddenMaterials = [...hiddenMaterials];
    files.unshift({ name: PREFIX + 'index.json', data: enc.encode(JSON.stringify(meta)) });
    return files;
  }
  async function deserialize(meta, getFile) {
    for (const f of meta.folders || []) if (!folders.some((x) => x.id === f.id)) folders.push({ ...f });
    for (const m of meta.meshes || []) {
      const data = getFile(m.file); if (!data) continue;
      try {
        const parts = await glbToParts(data);
        if (!parts.length || listAssets().some((a) => a.id === m.id)) continue;
        const rec = { id: m.id, name: m.name, category: m.category || 'prop', parts, size: { rigged: !!m.rigged }, folder: m.folder || 'content', fileName: m.fileName || null, collision: m.collision || undefined };
        if (m.rigged && glbHasSkin(data)) rec.rigGlb = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        if (m.gnm) rec.gnm = true;
        addAssetRecord(rec);
      } catch (err) { console.warn('Content Browser: could not restore', m.name, err); }
    }
    for (const row of meta.entries || []) {
      const e = { ...row };
      if (row.file) { const d = getFile(row.file); if (d) e.bytes = new Uint8Array(d); delete e.file; }
      if (e.builtin) continue;
      if (!entries.some((x) => x.id === e.id)) entries.push(e);
    }
    for (const id of meta.hiddenMaterials || []) hiddenMaterials.add(id);
  }
  function clearScope(scope) {
    const inScope = (folder) => scopeOf(folder) === scope;
    for (const a of listAssets().slice()) if (!a.beginner && inScope(meshFolder(a))) removeAssetRecord(a.id);
    entries = entries.filter((e) => e.builtin || !inScope(e.folder));
    folders = folders.filter((f) => !inScope(f.parent));
    if (!folderInfo(current)) current = 'content';
  }
  async function projectFiles() { saveEngine(); return serialize('project'); }
  async function loadProjectFiles(zipFiles) {
    await ready;
    clearScope('project');
    const idx = zipFiles?.[PREFIX + 'index.json'];
    if (idx) { try { await deserialize(JSON.parse(dec.decode(idx)), (f) => zipFiles[PREFIX + f]); } catch (err) { console.warn('Content Browser: bad index', err); } }
    draw();
  }
  function newProject() { clearScope('project'); current = 'content'; draw(); }

  let engineTimer = 0;
  function persistSoon() { clearTimeout(engineTimer); engineTimer = setTimeout(() => { saveEngine(); }, 400); }
  async function saveEngine() {
    try { await idbSet(ENGINE_KEY, makeZip(await serialize('engine'))); } catch (err) { console.warn('Content Browser: engine library not saved', err); }
  }
  async function loadEngine() {
    try {
      const buf = await idbGet(ENGINE_KEY);
      if (!buf) return;
      const files = readStoredZip(buf);
      const idx = files[PREFIX + 'index.json'];
      if (idx) await deserialize(JSON.parse(dec.decode(idx)), (f) => files[PREFIX + f]);
    } catch (err) { console.warn('Content Browser: engine library not loaded', err); }
  }
  function idbOpen() {
    return new Promise((res, rej) => { const r = indexedDB.open('ethri-content-browser', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function idbSet(k, v) { const db = await idbOpen(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); }
  async function idbGet(k) { const db = await idbOpen(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readonly'); const q = tx.objectStore('kv').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); }); }

  seedBeginner();
  seedBlockout();
  seedAudio();
  draw();
  const ready = loadEngine().then(() => draw());

  function registerParticleAsset(asset) {
    if (!asset || !asset.id) return null;
    const folder = systemFolder(asset.folder || current);
    const existing = entries.find((x) => x.type === 'particle_system' && (x.particleAssetId === asset.id || x.id === asset.id));
    if (existing) {
      existing.name = asset.name || existing.name;
      existing.folder = folder;
      existing.particleType = asset.system_type || existing.particleType || 'emitter';
      draw(); persistSoon();
      return existing;
    }
    const e = { id: asset.id, particleAssetId: asset.id, name: asset.name || 'ParticleSystem', folder, type: 'particle_system', systemKind: 'particles', particleType: asset.system_type || 'emitter' };
    entries.push(e); selected = e.id; draw(); persistSoon();
    return e;
  }
  function removeParticleAsset(assetId) {
    const before = entries.length;
    entries = entries.filter((x) => !(x.type === 'particle_system' && (x.particleAssetId === assetId || x.id === assetId)));
    if (selected === assetId) selected = null;
    if (entries.length !== before) { draw(); persistSoon(); }
  }
  function revealAsset(assetId) {
    const e = entries.find((x) => x.id === assetId || x.particleAssetId === assetId);
    if (!e) return false;
    current = e.folder || 'content';
    selected = e.id;
    dock.classList.remove('collapsed');
    draw();
    return true;
  }
  function listProjectFolders() {
    const out = [];
    const walk = (id, depth, pathStr) => {
      const f = folderInfo(id);
      if (!f) return;
      const p = pathStr ? pathStr + '/' + f.name : f.name;
      out.push({ id: f.id, name: f.name, parent: f.parent, depth, path: p, scope: scopeOf(f.id) });
      for (const ch of childrenOf(id)) walk(ch.id, depth + 1, p);
    };
    walk('content', 0, '');
    return out;
  }
  function createFolderAt(parentId, name) {
    const p = folderInfo(parentId) ? parentId : 'content';
    const clean = String(name || '').trim();
    if (!clean) return null;
    const dup = folders.find((f) => f.parent === p && f.name.toLowerCase() === clean.toLowerCase());
    if (dup) return dup;
    const f = { id: uid('fld'), name: clean, parent: p };
    folders.push(f);
    draw(); persistSoon();
    return f;
  }

  const api = {
    ready, projectFiles, loadProjectFiles, newProject, registerViewportImport, importIntoBrowser, saveLevel, registerRiggedGlb,
    openFolder: (id) => { if (folderInfo(id)) { current = id; draw(); } },
    state: () => ({ current, folders: folders.map((f) => ({ ...f })), items: allItems().map((a) => ({ id: a.id, name: a.name, folder: a.folder, type: a.type, blueprintId: a.blueprintId || null, materialId: a.materialId || null, actorType: a.actorType || null, systemKind: a.systemKind || null })) }),
    gameSystemSource: (id) => entries.find((e) => e.id === id && e.type === 'gamesystem')?.source ?? null,
    setGameSystemSource: (id, src) => { const e = entries.find((x) => x.id === id && x.type === 'gamesystem'); if (!e) return false; e.source = String(src ?? ''); persistSoon(); return true; },
    draw, dock, addControlProfileAsset, addGameUiAsset,
    // v29 Systems
    systemsCatalogReady,
    systemsCatalog: () => systemsCatalog.map((s) => ({ ...s })),
    addSystemAsset: async (kind, opts = {}) => { await systemsCatalogReady; return addSystemAsset(kind, opts || {}); },
    openSystemAsset: (id) => { const a = entries.find((x) => x.id === id || x.name === id); if (!a) return { ok: false, error: 'No such asset' }; if (a.type === 'system') return openSystemAsset(a); if (a.type === 'gamesystem') { openItem(a); return { ok: true, id: a.id, system: 'game', name: a.name }; } return { ok: false, error: 'Not a system asset' }; },
    listSystemAssets,
    // v31 Particle System asset helpers
    registerParticleAsset, removeParticleAsset, revealAsset, listProjectFolders, createFolderAt,
    // v24 Audio System: imported sounds (bytes stay here and are written into the .mfproj on save).
    audioAssets: () => entries.filter((e) => e.type === 'audio' && !e.builtin).map((e) => ({ id: e.id, name: e.name, folder: e.folder, fileName: e.fileName || null, mime: e.mime || null, size: e.bytes?.length || 0, duration: e.duration ?? null })),
    audioBytes: (id) => { const e = entries.find((x) => x.id === id && x.type === 'audio'); return e?.bytes ? e.bytes.slice() : null; },
    setAudioDuration: (id, d) => { const e = entries.find((x) => x.id === id && x.type === 'audio'); if (e) e.duration = d; },
    audioFile: (id, name) => { const e = entries.find((x) => x.id === id && x.type === 'audio'); return e?.bytes ? new File([e.bytes], name || e.fileName || e.name, { type: e.mime || 'application/octet-stream' }) : null; },
  };
  window.MeshForge = window.MeshForge || {};
  window.MeshForge.contentBrowser = api;
  return api;
}
