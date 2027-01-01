// Ethri Three.js Web Game Exporter UI & Agent Action (v30). Original MIT code.
// Opens from File > Export > Export Game > Export Three.js Web Game.
// Packages the current project via POST /api/export/web-game.

function toBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function defaultGameName() {
  try {
    const scene = window.MeshForge?.exportScene?.();
    const lvl = window.MeshForge?._projectName || (scene?.level?.name && scene.level.name !== 'Scene' ? scene.level.name : '') || scene?.name;
    if (lvl && typeof lvl === 'string' && lvl.trim()) return lvl.trim();
  } catch { /* ignore */ }
  return 'Ethri Game';
}

function detectSystems() {
  const out = ['Three.js r170 Runtime', 'Controls (PC / Phone / Gamepad)', 'Web Audio'];
  try {
    const s = window.MeshForge?.exportScene?.();
    const objs = s?.objects || [];
    if (s?.game?.playConfig?.characterId || objs.some((o) => o?.actor?.type === 'character')) out.push('Character + Animations');
    if (s?.game?.playConfig?.companionId || objs.some((o) => o?.actor?.type === 'ai_agent' || o?.actor?.type === 'companion')) out.push('Companion');
    if (window.MeshForge?.crowd?.state?.()?.totalAgents > 0) out.push('Baked Crowds');
    if (window.MeshForge?.pcg?.state?.()?.totalInstances > 0) out.push('Baked PCG');
    if ((window.MeshForge?.smartUi?.state?.()?.uis || []).length > 0) out.push('Smart UI HUD');
    if (objs.some((o) => o?.script)) out.push('Actor Scripts');
    if (objs.some((o) => String(o?.id || '').toLowerCase().includes('landscape'))) out.push('Landscape');
  } catch { /* ignore */ }
  return out;
}

async function collectProjectLogoChoices() {
  const choices = [
    { label: 'Default Ethri Icon', url: './icon.png', mime: 'image/png', filename: 'icon.png' },
    { label: 'Ethri Game Systems Logo', url: './assets/ethri-logos/ui/game-systems-logo.png', mime: 'image/png', filename: 'game-systems-logo.png' },
    { label: 'Ethri Play Mode Logo', url: './assets/ethri-logos/ui/game-play-mode-and-systems-logo.png', mime: 'image/png', filename: 'game-play-mode-and-systems-logo.png' },
  ];
  try {
    const cbFiles = await window.MeshForge?.contentBrowser?.projectFiles?.();
    if (Array.isArray(cbFiles)) {
      for (const f of cbFiles) {
        if (!f?.name || !f?.data) continue;
        if (/\.(png|jpe?g|svg|webp)$/i.test(f.name)) {
          const ext = f.name.split('.').pop().toLowerCase();
          const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : (ext === 'webp' ? 'image/webp' : 'image/png'));
          const b64 = toBase64(f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data));
          choices.unshift({
            label: 'Project Asset: ' + f.name.split('/').pop(),
            url: 'data:' + mime + ';base64,' + b64,
            base64: b64,
            mime,
            filename: f.name.split('/').pop(),
          });
        }
      }
    }
  } catch { /* ignore */ }
  return choices;
}

async function gatherLiveProjectFiles() {
  const files = {};
  const bundle = await window.MeshForge.exportSceneBundle();
  const enc = new TextEncoder();
  files['scene.json'] = toBase64(enc.encode(JSON.stringify(bundle.manifest, null, 2)));
  files['scene.glb'] = toBase64(new Uint8Array(await bundle.glb.arrayBuffer()));
  files['materials.json'] = toBase64(enc.encode(JSON.stringify(bundle.manifest.materials || [])));
  if (window.MeshForge.exportScriptLibrary) {
    files['scripts.json'] = toBase64(enc.encode(JSON.stringify(window.MeshForge.exportScriptLibrary(), null, 2)));
  }
  const sources = [
    () => window.MeshForge.contentBrowser?.projectFiles?.(),
    () => window.MeshForge.audio?.projectFiles?.(),
    () => window.MeshForge.controls?.projectFiles?.(),
    () => window.MeshForge.crowd?.projectFiles?.(),
    () => window.MeshForge.pcg?.projectFiles?.(),
    () => window.MeshForge.smartUi?.projectFiles?.(),
    () => window.MeshForge.physics?.projectFiles?.(),
    () => window.MeshForge.particles?.projectFiles?.(),
  ];
  for (const fn of sources) {
    try {
      const arr = await fn();
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item?.name || !item?.data) continue;
          if (new RegExp('code' + '_mode|code' + '_graph_3d', 'i').test(item.name)) continue;
          const u8 = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
          files[item.name] = toBase64(u8);
        }
      }
    } catch { /* optional system */ }
  }
  return files;
}

export function installWebExport({ status } = {}) {
  let modal = null;
  let selectedLogo = { base64: null, mime: 'image/png', filename: 'icon.png', previewUrl: './icon.png' };

  async function runExport(opts = {}) {
    const gameName = String(opts.gameName || opts.game_name || defaultGameName()).trim() || 'Ethri Game';
    const download = opts.download !== false;
    status?.('Packaging Three.js Web Game…');

    const payload = {
      game_name: gameName,
      return_zip: download,
    };
    if (opts.saveDir || opts.save_dir) payload.save_dir = opts.saveDir || opts.save_dir;

    if (opts.mfprojPath || opts.mfproj_path) {
      payload.mfproj_path = opts.mfprojPath || opts.mfproj_path;
    } else {
      payload.files = await gatherLiveProjectFiles();
    }

    // Attach logo
    if (opts.logoBase64 || opts.logo_base64) {
      payload.logo_base64 = opts.logoBase64 || opts.logo_base64;
      payload.logo_mime = opts.logoMime || opts.logo_mime || 'image/png';
      payload.logo_filename = opts.logoFilename || opts.logo_filename || 'logo.png';
    } else if (selectedLogo.base64) {
      payload.logo_base64 = selectedLogo.base64;
      payload.logo_mime = selectedLogo.mime;
      payload.logo_filename = selectedLogo.filename;
    } else if (selectedLogo.previewUrl && selectedLogo.previewUrl !== './icon.png') {
      try {
        const r = await fetch(selectedLogo.previewUrl);
        if (r.ok) {
          payload.logo_base64 = toBase64(new Uint8Array(await r.arrayBuffer()));
          payload.logo_mime = selectedLogo.mime;
          payload.logo_filename = selectedLogo.filename;
        }
      } catch { /* fallback to default */ }
    }

    const res = await fetch('/api/export/web-game', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || ('HTTP ' + res.status));
    }

    if (!download) {
      const data = await res.json();
      status?.('Exported web game: ' + data.filename + ' (' + Math.round(data.size_bytes / 1024) + ' KB)');
      return data;
    }

    const savedPath = res.headers.get('X-Ethri-Export-Path') || '';
    const filename = res.headers.get('X-Ethri-Export-Filename') || (gameName.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-web.zip');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);

    status?.('Exported ' + filename + ' (' + (blob.size / (1024 * 1024)).toFixed(2) + ' MB)' + (savedPath ? ' · saved to ' + savedPath : ''));
    return { ok: true, filename, saved_path: savedPath, size_bytes: blob.size, game_name: gameName };
  }

  async function openDialog() {
    if (modal) { modal.remove(); modal = null; }
    const choices = await collectProjectLogoChoices();
    const systems = detectSystems();
    selectedLogo = { base64: null, mime: 'image/png', filename: 'icon.png', previewUrl: './icon.png' };

    modal = document.createElement('div');
    modal.id = 'webExportModal';
    modal.className = 'wex-backdrop';
    modal.innerHTML = [
      '<div class="wex-dialog" role="dialog" aria-label="Export Three.js Web Game">',
      '  <div class="wex-head">',
      '    <h2>Export Three.js Web Game</h2>',
      '    <button type="button" class="wex-close" aria-label="Close">✕</button>',
      '  </div>',
      '  <div class="wex-body">',
      '    <label class="wex-field">',
      '      <span>Game Name</span>',
      '      <input id="wexGameName" type="text" placeholder="My Ethri Game">',
      '    </label>',
      '    <div class="wex-field">',
      '      <span>Game Logo (favicon, loading splash &amp; title screen)</span>',
      '      <div class="wex-logo-row">',
      '        <img id="wexLogoPreview" class="wex-logo-preview" src="./icon.png" alt="Logo preview">',
      '        <div class="wex-logo-controls">',
      '          <input id="wexLogoFile" type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp">',
      '          <select id="wexLogoAsset" aria-label="Choose from project assets"></select>',
      '        </div>',
      '      </div>',
      '    </div>',
      '    <div class="wex-systems">',
      '      <div class="wex-sys-title">Included in static .zip build:</div>',
      '      <div class="wex-tags" id="wexTags"></div>',
      '      <div class="wex-note">Runs on any static web host (itch.io, Netlify, GitHub Pages) or locally via play.sh / play.bat. Single-player mode; editor UI is excluded.</div>',
      '    </div>',
      '    <div id="wexStatus" class="wex-status"></div>',
      '  </div>',
      '  <div class="wex-foot">',
      '    <button type="button" class="wex-btn-sec" id="wexCancel">Cancel</button>',
      '    <button type="button" class="wex-btn-pri" id="wexExportBtn">Export Three.js Web Game (.zip)</button>',
      '  </div>',
      '</div>',
    ].join('\n');
    document.body.appendChild(modal);

    const nameInput = modal.querySelector('#wexGameName');
    const logoPreview = modal.querySelector('#wexLogoPreview');
    const logoFile = modal.querySelector('#wexLogoFile');
    const logoAsset = modal.querySelector('#wexLogoAsset');
    const tagsEl = modal.querySelector('#wexTags');
    const statusEl = modal.querySelector('#wexStatus');
    const exportBtn = modal.querySelector('#wexExportBtn');

    nameInput.value = defaultGameName();
    for (const s of systems) {
      const sp = document.createElement('span'); sp.className = 'wex-tag'; sp.textContent = s; tagsEl.appendChild(sp);
    }
    for (let i = 0; i < choices.length; i++) {
      const opt = document.createElement('option');
      opt.value = String(i); opt.textContent = choices[i].label;
      logoAsset.appendChild(opt);
    }

    logoAsset.onchange = () => {
      const c = choices[+logoAsset.value];
      if (!c) return;
      selectedLogo = { base64: c.base64 || null, mime: c.mime, filename: c.filename, previewUrl: c.url };
      logoPreview.src = c.url;
    };

    logoFile.onchange = async () => {
      const f = logoFile.files?.[0];
      if (!f) return;
      const buf = new Uint8Array(await f.arrayBuffer());
      const b64 = toBase64(buf);
      const mime = f.type || 'image/png';
      const dataUrl = 'data:' + mime + ';base64,' + b64;
      selectedLogo = { base64: b64, mime, filename: f.name, previewUrl: dataUrl };
      logoPreview.src = dataUrl;
    };

    const close = () => { modal?.remove(); modal = null; };
    modal.querySelector('.wex-close').onclick = close;
    modal.querySelector('#wexCancel').onclick = close;
    modal.onclick = (e) => { if (e.target === modal) close(); };

    exportBtn.onclick = async () => {
      exportBtn.disabled = true;
      exportBtn.textContent = 'Exporting…';
      statusEl.textContent = 'Bundling Three.js runtime, scene, character, and systems…';
      try {
        const res = await runExport({ gameName: nameInput.value, download: true });
        statusEl.textContent = 'Exported ' + res.filename + ' (' + (res.size_bytes / (1024 * 1024)).toFixed(2) + ' MB)' + (res.saved_path ? ' — saved on server: ' + res.saved_path : '');
        exportBtn.textContent = 'Exported ✓';
      } catch (err) {
        statusEl.textContent = 'Export failed: ' + (err?.message || err);
        exportBtn.disabled = false;
        exportBtn.textContent = 'Export Three.js Web Game (.zip)';
      }
    };
    return { ok: true };
  }

  const api = { openDialog, exportWebGame: runExport };
  if (window.MeshForge) window.MeshForge.webExport = api;
  return api;
}
