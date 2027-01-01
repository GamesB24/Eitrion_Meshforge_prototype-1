// Ethri Particle System (v31) — Emitter + Hair Particle Systems.
// Original MIT-compatible code. Python + Rust backend (/api/particles/*) for asset management,
// deterministic simulation, hair generation/grooming/dynamics, caching and PCG integration;
// Three.js + DOM frontend for the Blender-inspired Particle Settings right-side panel,
// Save Location dialog, viewport rendering, and interactive hair grooming.

export function installParticles(ctx) {
  const { THREE, scene, camera, editor, status = () => {} } = ctx;
  const propsAside = document.querySelector('aside.props');
  const workspace = document.querySelector('.workspace');
  if (!propsAside || !workspace) return null;

  const state = {
    panelOpen: false,
    assets: [],
    attachments: [],
    forceFields: [],
    selectedAttachmentId: null,
    selectedAssetId: null,
    searchQuery: '',
    hasClipboard: false,
    clipboardType: null,
    presets: { emitter: {}, hair: {} },
    currentFrame: 1,
    playing: false,
    playTimer: 0,
    simFps: 24,
    simFrames: {},        // attachment_id -> last frame payload
    groomingActive: false,
    groomUndoCache: {},
  };

  // Three.js root group for particles, hair strands, and force-field gizmos
  const rootGroup = new THREE.Group();
  rootGroup.name = '__ethri_particles_root';
  rootGroup.userData.nonSelectable = true;
  scene.add(rootGroup);

  const visualMap = new Map(); // attachment_id -> THREE.Group
  const fieldGizmoMap = new Map(); // field_id -> THREE.Group

  // ---- API helper ----
  async function api(path, opts = {}) {
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const r = await fetch('api/particles' + path, init);
    const j = await r.json().catch(() => ({ ok: false, error: 'Invalid JSON' }));
    if (!r.ok || j.ok === false) throw new Error(j.detail || j.error || ('HTTP ' + r.status));
    return j;
  }

  // ---- Mesh selection helpers ----
  function getSceneMeshes() {
    const out = [];
    const seen = new Set();
    const walk = (o) => {
      if (!o || o.userData?.nonSelectable || o.name?.startsWith('__ethri_')) return;
      if (o.isMesh && !seen.has(o.uuid)) {
        seen.add(o.uuid);
        out.push(o);
      }
      if (o.children) for (const c of o.children) walk(c);
    };
    const root = editor?.root || scene;
    walk(root);
    return out;
  }

  function getSelectedMesh() {
    const sel = editor?.sel || editor?.selection?.()?.[0] || window.MeshForge?.selected?.();
    if (!sel) return null;
    if (sel.isMesh) return sel;
    let found = null;
    sel.traverse?.((o) => { if (!found && o.isMesh) found = o; });
    return found || sel;
  }

  function meshKey(obj) {
    if (!obj) return null;
    if (!obj.userData.ethriMeshId) {
      obj.userData.ethriMeshId = obj.name || ('mesh_' + obj.uuid.slice(0, 8));
    }
    return obj.userData.ethriMeshId;
  }

  function findMeshById(meshId) {
    if (!meshId) return null;
    const meshes = getSceneMeshes();
    return meshes.find((m) => m.userData?.ethriMeshId === meshId || m.name === meshId || m.uuid === meshId) || null;
  }

  function extractMeshGeometryPayload(mesh) {
    if (!mesh || !mesh.isMesh || !mesh.geometry) return null;
    mesh.updateMatrixWorld(true);
    const pos = mesh.geometry.attributes?.position;
    if (!pos) return null;
    const maxVerts = 1200;
    const step = Math.max(1, Math.floor(pos.count / maxVerts));
    const verts = [];
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      verts.push([+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)]);
    }
    const faces = [];
    const idx = mesh.geometry.index;
    if (idx && step === 1) {
      const maxFaces = 800;
      const fStep = Math.max(1, Math.floor((idx.count / 3) / maxFaces));
      for (let i = 0; i + 2 < idx.count; i += 3 * fStep) {
        faces.push([idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)]);
      }
    }
    const box = new THREE.Box3().setFromObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    return {
      vertices: verts,
      faces,
      center: [+center.x.toFixed(4), +center.y.toFixed(4), +center.z.toFixed(4)],
      size: [+size.x.toFixed(4), +size.y.toFixed(4), +size.z.toFixed(4)],
      position: [+mesh.position.x.toFixed(4), +mesh.position.y.toFixed(4), +mesh.position.z.toFixed(4)],
      quaternion: [mesh.quaternion.x, mesh.quaternion.y, mesh.quaternion.z, mesh.quaternion.w],
      masks: mesh.userData?.particleMasks || mesh.userData?.masks || {},
    };
  }

  // ---- Right-side Blender-style vertical toolbar rail ----
  const rail = document.createElement('aside');
  rail.id = 'psysRightRail';
  rail.className = 'psys-rail';
  rail.innerHTML = `
    <button type="button" id="psysRailPropsBtn" class="psys-rail-btn on" title="Object & Generator Properties">⚙</button>
    <button type="button" id="psysRailBtn" class="psys-rail-btn" title="Particle Settings (Emitter & Hair)"></button>
  `;
  workspace.insertBefore(rail, propsAside);

  // Create Particle Settings container inside aside.props
  const panel = document.createElement('div');
  panel.id = 'particleSettingsPanel';
  panel.className = 'psys-panel';
  panel.hidden = true;
  propsAside.appendChild(panel);

  function setPanelOpen(open) {
    state.panelOpen = !!open;
    for (const child of [...propsAside.children]) {
      if (child === panel) continue;
      if (state.panelOpen) {
        if (!child.dataset.psysPrevHidden) child.dataset.psysPrevHidden = child.hidden ? '1' : '0';
        child.hidden = true;
      } else {
        if (child.dataset.psysPrevHidden !== undefined) {
          child.hidden = child.dataset.psysPrevHidden === '1';
          delete child.dataset.psysPrevHidden;
        }
      }
    }
    panel.hidden = !state.panelOpen;
    document.getElementById('psysRailPropsBtn')?.classList.toggle('on', !state.panelOpen);
    document.getElementById('psysRailBtn')?.classList.toggle('on', state.panelOpen);
    if (state.panelOpen) renderPanel();
  }

  document.getElementById('psysRailPropsBtn').onclick = () => setPanelOpen(false);
  document.getElementById('psysRailBtn').onclick = () => setPanelOpen(!state.panelOpen);

  // ---- Sync state with Python backend ----
  async function refreshState() {
    try {
      const res = await api('/state');
      state.assets = res.assets || [];
      state.attachments = res.attachments || [];
      state.hasClipboard = !!res.has_clipboard;
      state.clipboardType = res.clipboard_type || null;
      state.forceFields = res.force_fields || [];
      // Sync Content Browser tiles for all assets
      const cb = window.MeshForge?.contentBrowser;
      if (cb?.registerParticleAsset) {
        for (const a of state.assets) cb.registerParticleAsset(a);
      }
      if (state.panelOpen) renderPanel();
    } catch (err) {
      console.warn('Particles refreshState failed:', err);
    }
  }

  api('/schema').then((s) => {
    if (s?.presets) state.presets = s.presets;
    if (state.panelOpen) renderPanel();
  }).catch(() => {});

  // ---- Undo/Redo helper ----
  function pushUndo(label, undoFn, redoFn) {
    if (editor?.pushHistory) {
      editor.pushHistory({ label, undo: undoFn, redo: redoFn });
    }
  }

  // ---- Create Particle System & Save Location Dialog ----
  const modal = document.createElement('div');
  modal.id = 'psysCreateModal';
  modal.className = 'psys-modal-backdrop';
  modal.hidden = true;
  document.body.appendChild(modal);

  let dialogResolve = null;

  function openCreateDialog(opts = {}) {
    // opts: { mode: 'toolbar' | 'add_menu' | 'content_browser', folder?: string, mesh?: Object3D }
    const mode = opts.mode || 'toolbar';
    const showFolderPicker = mode !== 'content_browser';
    const cb = window.MeshForge?.contentBrowser;
    const initialFolder = opts.folder || cb?.state?.()?.current || 'content';
    const targetMesh = opts.mesh || (mode !== 'content_browser' ? getSelectedMesh() : null);

    let chosenType = opts.system_type === 'hair' ? 'hair' : 'emitter';
    let chosenFolder = initialFolder;

    return new Promise((resolve) => {
      dialogResolve = resolve;
      modal.hidden = false;

      function renderDialog() {
        const folders = cb?.listProjectFolders ? cb.listProjectFolders() : [{ id: 'content', name: 'Content', depth: 0, path: 'Content' }];
        const currentFolderObj = folders.find((f) => f.id === chosenFolder) || folders[0] || { id: 'content', name: 'Content', path: 'Content' };
        chosenFolder = currentFolderObj.id;

        modal.innerHTML = `
          <div class="psys-modal" role="dialog" aria-label="Create Particle System">
            <div class="psys-modal-head">
              <strong>Create Particle System</strong>
              <button type="button" class="psys-x" data-close="1" title="Cancel">✕</button>
            </div>
            <div class="psys-modal-body">
              <div class="psys-field">
                <label>System Type</label>
                <div class="psys-type-grid">
                  <button type="button" class="psys-type-card ${chosenType === 'emitter' ? 'on' : ''}" data-ptype="emitter">
                    <b>Emitter</b>
                    <small>Time-based sparks, smoke, dust, debris &amp; forces</small>
                  </button>
                  <button type="button" class="psys-type-card ${chosenType === 'hair' ? 'on' : ''}" data-ptype="hair">
                    <b>Hair</b>
                    <small>Groomable strands, character hair, eyebrows &amp; fur</small>
                  </button>
                </div>
              </div>
              <div class="psys-field">
                <label for="psysDlgName">Asset Name</label>
                <input id="psysDlgName" type="text" value="${chosenType === 'hair' ? 'CharacterHair' : 'Sparks'}" placeholder="Particle system name">
              </div>
              ${showFolderPicker ? `
                <div class="psys-field">
                  <div class="psys-folder-head">
                    <label>Save Location in Content Browser</label>
                    <button type="button" id="psysDlgNewFolder" class="psys-btn-sm">+ Create Folder</button>
                  </div>
                  <div class="psys-folder-path" id="psysDlgFolderPath">${currentFolderObj.path}</div>
                  <div class="psys-folder-tree" id="psysDlgFolderTree">
                    ${folders.map((f) => `
                      <button type="button" class="psys-folder-row ${f.id === chosenFolder ? 'on' : ''}" data-fid="${f.id}" style="padding-left:${8 + f.depth * 14}px">
                        📁 ${f.name}
                      </button>
                    `).join('')}
                  </div>
                  <div class="psys-newfolder-row" id="psysNewFolderRow" hidden>
                    <input id="psysNewFolderInput" type="text" placeholder="New folder name">
                    <button type="button" id="psysNewFolderOk" class="psys-btn-sm">Create</button>
                  </div>
                </div>
              ` : `
                <div class="psys-field">
                  <label>Destination Folder</label>
                  <div class="psys-folder-path">${currentFolderObj.path} (current folder)</div>
                </div>
              `}
              ${targetMesh ? `<div class="psys-hint">Will attach to selected mesh: <b>${targetMesh.name || 'Mesh'}</b></div>` : (showFolderPicker ? `<div class="psys-hint">No mesh selected — asset will be saved in Content Browser (drag onto a mesh to attach).</div>` : '')}
            </div>
            <div class="psys-modal-foot">
              <button type="button" id="psysDlgCancel" class="psys-btn">Cancel</button>
              <button type="button" id="psysDlgSave" class="psys-btn psys-btn-primary">Save</button>
            </div>
          </div>
        `;

        const nameInput = modal.querySelector('#psysDlgName');
        modal.querySelectorAll('[data-ptype]').forEach((btn) => {
          btn.onclick = () => {
            const prevDefault = chosenType === 'hair' ? 'CharacterHair' : 'Sparks';
            chosenType = btn.dataset.ptype;
            const curVal = nameInput.value.trim();
            if (!curVal || curVal === prevDefault) {
              nameInput.value = chosenType === 'hair' ? 'CharacterHair' : 'Sparks';
            }
            modal.querySelectorAll('[data-ptype]').forEach((b) => b.classList.toggle('on', b.dataset.ptype === chosenType));
          };
        });

        modal.querySelectorAll('[data-fid]').forEach((btn) => {
          btn.onclick = () => {
            chosenFolder = btn.dataset.fid;
            modal.querySelectorAll('[data-fid]').forEach((b) => b.classList.toggle('on', b.dataset.fid === chosenFolder));
            const hit = folders.find((f) => f.id === chosenFolder);
            const pathEl = modal.querySelector('#psysDlgFolderPath');
            if (pathEl && hit) pathEl.textContent = hit.path;
          };
        });

        const nfBtn = modal.querySelector('#psysDlgNewFolder');
        const nfRow = modal.querySelector('#psysNewFolderRow');
        const nfInput = modal.querySelector('#psysNewFolderInput');
        const nfOk = modal.querySelector('#psysNewFolderOk');
        if (nfBtn && nfRow) {
          nfBtn.onclick = () => { nfRow.hidden = !nfRow.hidden; if (!nfRow.hidden) nfInput?.focus(); };
          nfOk.onclick = () => {
            const nm = nfInput?.value.trim();
            if (!nm || !cb?.createFolderAt) return;
            const created = cb.createFolderAt(chosenFolder, nm);
            if (created) { chosenFolder = created.id; renderDialog(); }
          };
        }

        const cancel = () => {
          modal.hidden = true;
          const res = { ok: false, canceled: true };
          if (dialogResolve) { const r = dialogResolve; dialogResolve = null; r(res); }
        };
        modal.querySelector('#psysDlgCancel').onclick = cancel;
        modal.querySelector('[data-close]').onclick = cancel;

        modal.querySelector('#psysDlgSave').onclick = async () => {
          const assetName = nameInput.value.trim() || (chosenType === 'hair' ? 'HairSystem' : 'EmitterSystem');
          modal.hidden = true;
          try {
            const created = await createParticleSystem({
              name: assetName,
              system_type: chosenType,
              folder: chosenFolder,
              attach_mesh: targetMesh || null,
            });
            if (dialogResolve) { const r = dialogResolve; dialogResolve = null; r(created); }
          } catch (err) {
            status('Create Particle System failed: ' + err.message);
            if (dialogResolve) { const r = dialogResolve; dialogResolve = null; r({ ok: false, error: err.message }); }
          }
        };
      }

      renderDialog();
    });
  }

  // ---- Core Operations (with Undo/Redo) ----
  async function createParticleSystem({ name, system_type = 'emitter', folder = 'content', preset = null, attach_mesh = null, recordUndo = true }) {
    const body = { name, system_type, folder, preset };
    if (attach_mesh) {
      body.attach_mesh_id = meshKey(attach_mesh);
      body.attach_mesh_name = attach_mesh.name || body.attach_mesh_id;
    }
    const res = await api('/assets', { method: 'POST', body });
    const asset = res.asset;
    const attachment = res.attachment;
    window.MeshForge?.contentBrowser?.registerParticleAsset?.(asset);
    await refreshState();
    if (attachment) {
      state.selectedAttachmentId = attachment.id;
      state.selectedAssetId = asset.id;
      setPanelOpen(true);
    } else {
      state.selectedAssetId = asset.id;
    }
    status(`Created ${asset.system_type === 'hair' ? 'Hair' : 'Emitter'} Particle System "${asset.name}"`);

    if (recordUndo) {
      const savedAsset = JSON.parse(JSON.stringify(asset));
      const savedAtt = attachment ? JSON.parse(JSON.stringify(attachment)) : null;
      pushUndo('Create Particle System ' + savedAsset.name, async () => {
        if (savedAtt) { try { await api('/attachments/' + savedAtt.id, { method: 'DELETE' }); } catch {} }
        try { await api('/assets/' + savedAsset.id, { method: 'DELETE' }); } catch {}
        window.MeshForge?.contentBrowser?.removeParticleAsset?.(savedAsset.id);
        await refreshState();
      }, async () => {
        await api('/assets', { method: 'POST', body: { id: savedAsset.id, name: savedAsset.name, system_type: savedAsset.system_type, folder: savedAsset.folder, settings: savedAsset.settings, modifiers: savedAsset.modifiers, material_ref: savedAsset.material_ref, object_refs: savedAsset.object_refs } });
        window.MeshForge?.contentBrowser?.registerParticleAsset?.(savedAsset);
        if (savedAtt) {
          await api('/attachments', { method: 'POST', body: { id: savedAtt.id, mesh_id: savedAtt.mesh_id, mesh_name: savedAtt.mesh_name, asset_id: savedAsset.id, name: savedAtt.name, local_overrides: savedAtt.local_overrides } });
        }
        await refreshState();
      });
    }
    return { ok: true, asset, attachment };
  }

  async function attachExistingAsset(assetId, mesh = null, recordUndo = true) {
    const target = mesh || getSelectedMesh();
    if (!target) return { ok: false, error: 'Select a mesh first' };
    const mId = meshKey(target);
    const res = await api('/attachments', {
      method: 'POST',
      body: { mesh_id: mId, mesh_name: target.name || mId, asset_id: assetId },
    });
    const att = res.attachment;
    state.selectedAttachmentId = att.id;
    state.selectedAssetId = att.asset_id;
    await refreshState();
    setPanelOpen(true);
    status(`Attached "${att.name}" to ${target.name || mId}`);
    if (recordUndo) {
      const saved = JSON.parse(JSON.stringify(att));
      pushUndo('Attach Particle System ' + saved.name, async () => {
        try { await api('/attachments/' + saved.id, { method: 'DELETE' }); } catch {}
        await refreshState();
      }, async () => {
        await api('/attachments', { method: 'POST', body: { id: saved.id, mesh_id: saved.mesh_id, mesh_name: saved.mesh_name, asset_id: saved.asset_id, name: saved.name, local_overrides: saved.local_overrides } });
        await refreshState();
      });
    }
    return { ok: true, attachment: att };
  }

  async function detachAttachment(attachmentId, recordUndo = true) {
    const before = state.attachments.find((a) => a.id === attachmentId);
    if (!before) return { ok: false, error: 'Attachment not found' };
    await api('/attachments/' + attachmentId, { method: 'DELETE' });
    removeVisual(attachmentId);
    if (state.selectedAttachmentId === attachmentId) state.selectedAttachmentId = null;
    await refreshState();
    status(`Removed "${before.name}" from mesh (Content Browser asset kept)`);
    if (recordUndo) {
      const saved = JSON.parse(JSON.stringify(before));
      pushUndo('Remove Particle System ' + saved.name, async () => {
        await api('/attachments', { method: 'POST', body: { id: saved.id, mesh_id: saved.mesh_id, mesh_name: saved.mesh_name, asset_id: saved.asset_id, name: saved.name, local_overrides: saved.local_overrides } });
        await refreshState();
      }, async () => {
        try { await api('/attachments/' + saved.id, { method: 'DELETE' }); } catch {}
        removeVisual(saved.id);
        await refreshState();
      });
    }
    return { ok: true, detached: attachmentId };
  }

  async function updateAssetSettings(assetId, settingsPatch, label = 'Edit Particle Setting', recordUndo = true) {
    const prevAsset = state.assets.find((a) => a.id === assetId);
    const prevSettings = prevAsset ? JSON.parse(JSON.stringify(prevAsset.settings)) : null;
    const res = await api('/assets/' + assetId, { method: 'PATCH', body: { settings: settingsPatch } });
    await refreshState();
    if (state.selectedAttachmentId) simulateAttachment(state.selectedAttachmentId, state.currentFrame).catch(() => {});
    if (recordUndo && prevSettings) {
      const nextSettings = JSON.parse(JSON.stringify(res.asset.settings));
      pushUndo(label, async () => {
        await api('/assets/' + assetId, { method: 'PATCH', body: { settings: prevSettings } });
        await refreshState();
      }, async () => {
        await api('/assets/' + assetId, { method: 'PATCH', body: { settings: nextSettings } });
        await refreshState();
      });
    }
    return res;
  }

  function removeVisual(attachmentId) {
    const grp = visualMap.get(attachmentId);
    if (grp) {
      rootGroup.remove(grp);
      visualMap.delete(attachmentId);
    }
  }


  // ---- Phase 2: Three.js Emitter Rendering, Force Field Gizmos & Timeline/Cache ----
  function collectSceneColliders(excludeMeshId) {
    const out = [];
    const box3 = new THREE.Box3();
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    for (const m of getSceneMeshes()) {
      const k = meshKey(m);
      if (k === excludeMeshId) continue;
      box3.setFromObject(m);
      if (box3.isEmpty()) continue;
      box3.getCenter(center);
      box3.getSize(size);
      const r = Math.max(size.x, size.y, size.z) * 0.5;
      const nm = (m.name || '').toLowerCase();
      if (r > 0.01 && r < 10.0 && !nm.includes('sky') && !nm.includes('grid') && !nm.includes('water') && !nm.includes('outline')) {
        out.push([+center.x.toFixed(3), +center.y.toFixed(3), +center.z.toFixed(3), +r.toFixed(3)]);
      }
    }
    return out;
  }

  function renderEmitterFrame(att, frameData) {
    removeVisual(att.id);
    if (!att.enabled || !att.viewport_visible) return;
    if (frameData && frameData.quality === 'render' && (att.render_visible === false || frameData.render_visible === false)) return;
    if (!frameData || !frameData.count) return;

    const grp = new THREE.Group();
    grp.name = '__ethri_psys_' + att.id;
    grp.userData.nonSelectable = true;

    const count = frameData.count;
    const pos = frameData.positions || [];
    const vel = frameData.velocities || [];
    const col = frameData.colors || [];
    const sz = frameData.sizes || [];
    const rots = frameData.rotations || [];
    const mode = frameData.render_mode || 'points';

    if (mode === 'mesh_instance' || mode === 'collection_instance') {
      let baseGeo = mode === 'collection_instance'
        ? new THREE.OctahedronGeometry(0.5, 0)
        : new THREE.IcosahedronGeometry(0.5, 0);
      const instRef = mode === 'collection_instance'
        ? ((frameData.instance_collection_refs || [])[0] || '')
        : (frameData.instance_mesh_ref || '');
      if (instRef) {
        const src = findSceneMeshByRef(instRef);
        if (src && src.geometry) baseGeo = src.geometry.clone();
      }
      const matColor = materialColorFromRef(frameData.material_ref || frameData.asset_material_ref || '');
      const mat = new THREE.MeshStandardMaterial({ color: matColor == null ? 0xffffff : matColor, roughness: 0.45, metalness: 0.15 });
      const im = new THREE.InstancedMesh(baseGeo, mat, count);
      const dummy = new THREE.Object3D();
      const c = new THREE.Color();
      const dir = new THREE.Vector3();
      const up = new THREE.Vector3(0, 1, 0);
      const q = new THREE.Quaternion();
      for (let i = 0; i < count; i++) {
        dummy.position.set(pos[i * 3] || 0, pos[i * 3 + 1] || 0, pos[i * 3 + 2] || 0);
        const s = Math.max(0.01, sz[i] || 0.08);
        dummy.scale.set(s, s, s);
        const orient = frameData.orientation || (frameData.velocity_align ? 'velocity' : 'none');
        const alignVel = orient === 'velocity' || (orient !== 'none' && orient !== 'random' && orient !== 'normal' && frameData.velocity_align);
        if (alignVel || orient === 'normal') {
          dir.set(vel[i * 3] || 0, vel[i * 3 + 1] || 1, vel[i * 3 + 2] || 0);
          if (dir.lengthSq() > 1e-6) {
            q.setFromUnitVectors(up, dir.normalize());
            dummy.quaternion.copy(q);
          }
        } else if (orient === 'none') {
          const rv = frameData.rotation || [0, 0, 0];
          dummy.rotation.set(rv[0] || 0, rv[1] || 0, rv[2] || 0);
        } else {
          dummy.rotation.set(rots[i] || 0, (rots[i] || 0) * 0.7, 0);
        }
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        c.setRGB(col[i * 4] ?? 1, col[i * 4 + 1] ?? 0.8, col[i * 4 + 2] ?? 0.4);
        im.setColorAt(i, c);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      grp.add(im);
    } else {
      const geo = new THREE.BufferGeometry();
      const pArr = new Float32Array(count * 3);
      const cArr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        pArr[i * 3] = pos[i * 3] || 0;
        pArr[i * 3 + 1] = pos[i * 3 + 1] || 0;
        pArr[i * 3 + 2] = pos[i * 3 + 2] || 0;
        cArr[i * 3] = col[i * 4] ?? 1;
        cArr[i * 3 + 1] = col[i * 4 + 1] ?? 0.85;
        cArr[i * 3 + 2] = col[i * 4 + 2] ?? 0.4;
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pArr, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(cArr, 3));
      const avgSize = sz.length ? sz.reduce((a, b) => a + b, 0) / sz.length : 0.08;
      const pMat = new THREE.PointsMaterial({
        size: Math.max(0.03, avgSize * (mode === 'sprites' ? 2.4 : 1.6)),
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        sizeAttenuation: true,
      });
      grp.add(new THREE.Points(geo, pMat));
    }

    // Trails or motion blur streaks
    const trails = frameData.trails || [];
    if (trails.length || frameData.motion_blur) {
      const segs = [];
      if (trails.length) {
        for (const tr of trails) {
          for (let j = 0; j + 1 < tr.length; j++) {
            segs.push(tr[j][0], tr[j][1], tr[j][2], tr[j + 1][0], tr[j + 1][1], tr[j + 1][2]);
          }
        }
      } else if (frameData.motion_blur) {
        for (let i = 0; i < count; i++) {
          const px = pos[i * 3] || 0, py = pos[i * 3 + 1] || 0, pz = pos[i * 3 + 2] || 0;
          const mb = 0.08 * Math.max(0, Number(frameData.motion_blur_scale ?? 0.5));
          const vx = (vel[i * 3] || 0) * mb, vy = (vel[i * 3 + 1] || 0) * mb, vz = (vel[i * 3 + 2] || 0) * mb;
          segs.push(px, py, pz, px - vx, py - vy, pz - vz);
        }
      }
      if (segs.length) {
        const tGeo = new THREE.BufferGeometry();
        tGeo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
        const tMat = new THREE.LineBasicMaterial({ color: 0xffaa44, transparent: true, opacity: 0.55 });
        grp.add(new THREE.LineSegments(tGeo, tMat));
      }
    }

    rootGroup.add(grp);
    visualMap.set(att.id, grp);
  }


  function findSceneMeshByRef(ref) {
    if (!ref) return null;
    const want = String(ref).toLowerCase();
    for (const m of getSceneMeshes()) {
      if ((m.name || '').toLowerCase() === want || m.uuid === ref || meshKey(m) === ref) return m;
    }
    return null;
  }

  function materialColorFromRef(ref) {
    if (!ref) return null;
    const sref = String(ref);
    if (/^#[0-9a-fA-F]{6}$/.test(sref)) return parseInt(sref.slice(1), 16);
    const src = findSceneMeshByRef(sref);
    const mat = src && src.material;
    if (mat && mat.color) return mat.color.getHex();
    return null;
  }

  function hairDrawMode(frameData) {
    const q = frameData.quality === 'render'
      ? (frameData.render_quality || 'high')
      : (frameData.viewport_quality || 'medium');
    if (q === 'low') return 'lines';
    if (q === 'high' && frameData.quality === 'render') return 'tubes';
    return 'ribbons';
  }

  function buildHairSurface(frameData, mode) {
    const pts = frameData.strand_points || [];
    const offs = frameData.strand_offsets || [];
    const widths = frameData.strand_widths || [];
    const cols = frameData.colors || [];
    const positions = [];
    const colors = [];
    const indices = [];
    const cam = camera ? camera.position : new THREE.Vector3(0, 2, 6);
    const sides = mode === 'tubes' ? 4 : 2;
    let vertBase = 0;
    const strandCount = Math.max(0, offs.length - 1);
    for (let s = 0; s < strandCount; s++) {
      const a = offs[s];
      const b = offs[s + 1];
      const n = b - a;
      if (n < 2) continue;
      for (let j = 0; j < n; j++) {
        const i0 = a + j;
        const px = pts[i0 * 3], py = pts[i0 * 3 + 1], pz = pts[i0 * 3 + 2];
        const jn = Math.min(n - 1, j + 1);
        const jp = Math.max(0, j - 1);
        let tx = pts[(a + jn) * 3] - pts[(a + jp) * 3];
        let ty = pts[(a + jn) * 3 + 1] - pts[(a + jp) * 3 + 1];
        let tz = pts[(a + jn) * 3 + 2] - pts[(a + jp) * 3 + 2];
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl; ty /= tl; tz /= tl;
        let vx = cam.x - px, vy = cam.y - py, vz = cam.z - pz;
        let sx = ty * vz - tz * vy;
        let sy = tz * vx - tx * vz;
        let sz = tx * vy - ty * vx;
        let sl = Math.hypot(sx, sy, sz);
        if (sl < 1e-6) { sx = 1; sy = 0; sz = 0; sl = 1; }
        sx /= sl; sy /= sl; sz /= sl;
        const hw = Math.max(0.0002, (widths[i0] || 0.004) * 0.5);
        // Root-to-tip colour from the packed segment colours (2 vertices per segment).
        let cr = 0.36, cg = 0.23, cb = 0.13;
        if (cols.length) {
          const segBase = (a - s) * 6; // segments before this strand: each strand contributes (n-1)*6? computed below
        }
        const t = j / (n - 1);
        const rootC = frameData._rootColor;
        const tipC = frameData._tipColor;
        void rootC; void tipC; void t; void segBaseSafe;
        const ci = strandColorIndex(offs, s, j, n);
        if (cols.length > ci + 2) {
          cr = cols[ci]; cg = cols[ci + 1]; cb = cols[ci + 2];
        }
        if (mode === 'tubes') {
          let ux = sy * tz - sz * ty;
          let uy = sz * tx - sx * tz;
          let uz = sx * ty - sy * tx;
          const ul = Math.hypot(ux, uy, uz) || 1;
          ux /= ul; uy /= ul; uz /= ul;
          for (let k = 0; k < 4; k++) {
            const ang = (k / 4) * Math.PI * 2;
            const ca = Math.cos(ang), sa = Math.sin(ang);
            positions.push(px + (sx * ca + ux * sa) * hw, py + (sy * ca + uy * sa) * hw, pz + (sz * ca + uz * sa) * hw);
            colors.push(cr, cg, cb);
          }
        } else {
          positions.push(px - sx * hw, py - sy * hw, pz - sz * hw);
          positions.push(px + sx * hw, py + sy * hw, pz + sz * hw);
          colors.push(cr, cg, cb, cr, cg, cb);
        }
      }
      for (let j = 0; j < n - 1; j++) {
        if (mode === 'tubes') {
          for (let k = 0; k < 4; k++) {
            const k2 = (k + 1) % 4;
            const i00 = vertBase + j * 4 + k;
            const i01 = vertBase + j * 4 + k2;
            const i10 = vertBase + (j + 1) * 4 + k;
            const i11 = vertBase + (j + 1) * 4 + k2;
            indices.push(i00, i10, i01, i01, i10, i11);
          }
        } else {
          const i00 = vertBase + j * 2;
          const i01 = i00 + 1;
          const i10 = vertBase + (j + 1) * 2;
          const i11 = i10 + 1;
          indices.push(i00, i10, i01, i01, i10, i11);
        }
      }
      vertBase += n * sides;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  function strandColorIndex(offs, s, j, n) {
    // Packed colours are 2 vertices * 3 floats per segment. Segment index before strand s:
    let segBefore = 0;
    for (let k = 0; k < s; k++) segBefore += Math.max(0, (offs[k + 1] - offs[k]) - 1);
    const seg = segBefore + Math.min(j, Math.max(0, n - 2));
    const useSecond = j === n - 1;
    return seg * 6 + (useSecond ? 3 : 0);
  }
  const segBaseSafe = 0;

  function renderHairFrame(att, frameData) {
    removeVisual(att.id);
    if (!att.enabled || !att.viewport_visible) return;
    if (frameData && frameData.quality === 'render' && (att.render_visible === false || frameData.render_visible === false)) return;
    const segs = frameData?.segments || [];
    const cols = frameData?.colors || [];
    if (!segs.length && !(frameData?.strand_points || []).length) return;

    const grp = new THREE.Group();
    grp.name = '__ethri_hair_' + att.id;
    grp.userData.nonSelectable = true;
    const mode = hairDrawMode(frameData || {});
    grp.userData.hairDrawMode = mode;
    grp.userData.rootThickness = frameData.root_thickness;
    grp.userData.tipThickness = frameData.tip_thickness;

    if (mode === 'lines' || !(frameData.strand_points || []).length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
      if (cols.length === segs.length) {
        geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      }
      const mat = new THREE.LineBasicMaterial({
        vertexColors: cols.length === segs.length,
        color: cols.length === segs.length ? 0xffffff : 0x5c3b20,
        transparent: true,
        opacity: 0.94,
      });
      grp.add(new THREE.LineSegments(geo, mat));
    } else {
      const geo = buildHairSurface(frameData, mode);
      const rough = Math.max(0.05, Math.min(1, Number(frameData.roughness ?? 0.45)));
      const scat = Math.max(0, Math.min(1, Number(frameData.scattering ?? 0.35)));
      const tint = materialColorFromRef(frameData.material_ref || frameData.asset_material_ref || '');
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        color: tint == null ? 0xffffff : tint,
        roughness: rough,
        metalness: 0.02,
        side: THREE.DoubleSide,
        emissive: new THREE.Color(scat * 0.25, scat * 0.16, scat * 0.08),
        transparent: true,
        opacity: 0.98,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.hairFrame = frameData;
      mesh.userData.hairMode = mode;
      mesh.onBeforeRender = () => {
        if (mode !== 'ribbons' || !camera) return;
        const cp = camera.position;
        const prev = mesh.userData.camKey;
        const key = cp.x.toFixed(3) + ',' + cp.y.toFixed(3) + ',' + cp.z.toFixed(3);
        if (prev === key) return;
        mesh.userData.camKey = key;
        const next = buildHairSurface(frameData, 'ribbons');
        mesh.geometry.dispose();
        mesh.geometry = next;
      };
      grp.add(mesh);
      let maxW = 0;
      for (const w of (frameData.strand_widths || [])) if (w > maxW) maxW = w;
      grp.userData.maxStrandWidth = maxW;
    }
    rootGroup.add(grp);
    visualMap.set(att.id, grp);
  }

  async function hairGroomStroke(attachmentId, strokeOpts = {}, recordUndo = true) {
    const att = state.attachments.find((a) => a.id === attachmentId);
    if (!att || att.system_type !== 'hair') return { ok: false, error: 'Not a Hair attachment' };
    const mesh = findMeshById(att.mesh_id);
    const meshGeom = extractMeshGeometryPayload(mesh);
    const res = await api('/hair/' + attachmentId + '/groom', {
      method: 'POST',
      body: { ...strokeOpts, mesh_geom: meshGeom, frame: state.currentFrame },
    });
    state.simFrames[attachmentId] = res.frame_data;
    renderHairFrame(att, res.frame_data);
    if (recordUndo) {
      pushUndo('Groom Hair (' + (strokeOpts.brush || 'comb') + ')', async () => {
        const u = await api('/hair/' + attachmentId + '/groom/undo', { method: 'POST', body: { mesh_geom: extractMeshGeometryPayload(findMeshById(att.mesh_id)), frame: state.currentFrame } });
        renderHairFrame(att, u.frame_data);
      }, async () => {
        const r = await api('/hair/' + attachmentId + '/groom/redo', { method: 'POST', body: { mesh_geom: extractMeshGeometryPayload(findMeshById(att.mesh_id)), frame: state.currentFrame } });
        renderHairFrame(att, r.frame_data);
      });
    }
    return res;
  }

  async function hairUndoGroom(attachmentId) {
    const att = state.attachments.find((a) => a.id === attachmentId);
    if (!att) return { ok: false, error: 'Attachment not found' };
    const res = await api('/hair/' + attachmentId + '/groom/undo', { method: 'POST', body: { mesh_geom: extractMeshGeometryPayload(findMeshById(att.mesh_id)), frame: state.currentFrame } });
    renderHairFrame(att, res.frame_data);
    return res;
  }

  async function hairRedoGroom(attachmentId) {
    const att = state.attachments.find((a) => a.id === attachmentId);
    if (!att) return { ok: false, error: 'Attachment not found' };
    const res = await api('/hair/' + attachmentId + '/groom/redo', { method: 'POST', body: { mesh_geom: extractMeshGeometryPayload(findMeshById(att.mesh_id)), frame: state.currentFrame } });
    renderHairFrame(att, res.frame_data);
    return res;
  }

  // Interactive Viewport Grooming Brush pointer handler
  const vpCanvas = document.getElementById('c');
  const raycaster = new THREE.Raycaster();
  let groomDragging = false;
  let lastHitWorld = null;

  function activeGroomContext() {
    if (!state.selectedAttachmentId) return null;
    const att = state.attachments.find((a) => a.id === state.selectedAttachmentId);
    if (!att || att.system_type !== 'hair' || !att.enabled) return null;
    const asset = state.assets.find((a) => a.id === att.asset_id);
    if (!asset?.settings?.grooming?.active) return null;
    const mesh = findMeshById(att.mesh_id);
    if (!mesh) return null;
    return { att, asset, mesh, gcfg: asset.settings.grooming };
  }

  function raycastGroom(ev, mesh) {
    if (!vpCanvas || !camera) return null;
    const rect = vpCanvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(mesh, true);
    return hits.length ? hits[0].point.clone() : null;
  }

  if (vpCanvas) {
    vpCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const g = activeGroomContext();
      if (!g) return;
      const pt = raycastGroom(e, g.mesh);
      if (!pt) return;
      groomDragging = true;
      lastHitWorld = pt;
      e.stopPropagation();
      hairGroomStroke(g.att.id, {
        brush: g.gcfg.brush,
        center: [pt.x, pt.y, pt.z],
        delta: [0, -0.04, 0],
        radius: g.gcfg.radius,
        strength: g.gcfg.strength,
        falloff: g.gcfg.falloff,
        pressure: e.pressure && e.pressure > 0 ? e.pressure : g.gcfg.pressure,
        symmetry: g.gcfg.symmetry,
      });
    }, true);

    vpCanvas.addEventListener('pointermove', (e) => {
      if (!groomDragging) return;
      const g = activeGroomContext();
      if (!g) { groomDragging = false; return; }
      const pt = raycastGroom(e, g.mesh);
      if (!pt || !lastHitWorld) return;
      const delta = pt.clone().sub(lastHitWorld);
      if (delta.lengthSq() < 1e-4) return;
      lastHitWorld = pt;
      hairGroomStroke(g.att.id, {
        brush: g.gcfg.brush,
        center: [pt.x, pt.y, pt.z],
        delta: [delta.x, delta.y, delta.z],
        radius: g.gcfg.radius,
        strength: g.gcfg.strength,
        falloff: g.gcfg.falloff,
        pressure: e.pressure && e.pressure > 0 ? e.pressure : g.gcfg.pressure,
        symmetry: g.gcfg.symmetry,
      }, false);
    }, true);

    window.addEventListener('pointerup', () => { groomDragging = false; lastHitWorld = null; });
  }

  function renderForceFieldGizmos() {
    for (const [id, g] of fieldGizmoMap.entries()) {
      rootGroup.remove(g);
    }
    fieldGizmoMap.clear();
    for (const ff of state.forceFields) {
      if (!ff.enabled) continue;
      const g = new THREE.Group();
      g.userData.nonSelectable = true;
      const color = ff.field_type === 'wind' ? 0x38bdf8 : ff.field_type === 'vortex' ? 0xc084fc : ff.field_type === 'turbulence' ? 0xf59e0b : 0x34d399;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.35, 0.02, 8, 24),
        new THREE.MeshBasicMaterial({ color, wireframe: true })
      );
      g.add(ring);
      const dir = new THREE.Vector3(...(ff.direction || [1, 0, 0])).normalize();
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(0, 0, 0), 0.9, color);
      g.add(arrow);
      g.position.set(...(ff.position || [0, 1, 0]));
      rootGroup.add(g);
      fieldGizmoMap.set(ff.id, g);
    }
  }

  async function simulateAttachment(attachmentId, frame = state.currentFrame, opts = {}) {
    const att = state.attachments.find((a) => a.id === attachmentId);
    if (!att || att.missing_asset || !att.enabled) return null;
    const mesh = findMeshById(att.mesh_id);
    const meshGeom = extractMeshGeometryPayload(mesh);
    const colliders = collectSceneColliders(att.mesh_id);
    const camDist = camera && mesh ? camera.position.distanceTo(mesh.position) : 8.0;
    const res = await api('/simulate/' + attachmentId, {
      method: 'POST',
      body: {
        frame,
        mesh_geom: meshGeom,
        colliders,
        quality: opts.quality || 'viewport',
        camera_distance: camDist,
        pcg_points: opts.pcg_points || null,
      },
    });
    state.simFrames[attachmentId] = res.frame_data;
    if (res.frame_data?.system_type === 'emitter') renderEmitterFrame(att, res.frame_data);
    else if (res.frame_data?.system_type === 'hair') renderHairFrame(att, res.frame_data);
    return res;
  }

  async function simulateAll(frame = state.currentFrame) {
    state.currentFrame = Math.max(1, Math.round(frame));
    const jobs = state.attachments.filter((a) => a.enabled && !a.missing_asset)
      .map((a) => simulateAttachment(a.id, state.currentFrame).catch(() => null));
    await Promise.all(jobs);
    renderForceFieldGizmos();
  }

  async function bakeAttachment(attachmentId, opts = {}) {
    const att = state.attachments.find((a) => a.id === attachmentId);
    if (!att) return { ok: false, error: 'Attachment not found' };
    const mesh = findMeshById(att.mesh_id);
    const meshGeom = extractMeshGeometryPayload(mesh);
    const colliders = collectSceneColliders(att.mesh_id);
    const res = await api('/bake/' + attachmentId, {
      method: 'POST',
      body: {
        start_frame: opts.start_frame,
        end_frame: opts.end_frame,
        disk_cache: opts.disk_cache,
        background: !!opts.background,
        mesh_geom: meshGeom,
        colliders,
      },
    });
    await refreshState();
    await simulateAttachment(attachmentId, state.currentFrame);
    status(`Baked "${att.name}" (${res.cache?.frame_count || 0} frames)`);
    return res;
  }

  async function unbakeAttachment(attachmentId) {
    const res = await api('/unbake/' + attachmentId, { method: 'POST' });
    await refreshState();
    status('Unbaked particle cache');
    return res;
  }

  async function resetSimulation(attachmentId) {
    state.currentFrame = 1;
    if (attachmentId) await api('/reset/' + attachmentId, { method: 'POST' });
    await refreshState();
    await simulateAll(1);
    status('Simulation reset to frame 1');
  }

  function setPlaying(on) {
    state.playing = !!on;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = 0; }
    if (state.playing) {
      state.playTimer = setInterval(() => {
        const next = state.currentFrame >= 120 ? 1 : state.currentFrame + 1;
        simulateAll(next);
        const fEl = panel.querySelector('#psysFrameNum');
        const sEl = panel.querySelector('#psysFrameSlider');
        if (fEl) fEl.textContent = String(next);
        if (sEl) sEl.value = String(next);
      }, Math.round(1000 / Math.max(12, state.simFps)));
    }
    const pBtn = panel.querySelector('#psysPlayBtn');
    if (pBtn) pBtn.textContent = state.playing ? '⏸' : '▶';
  }

  async function addForceField(spec = {}) {
    const res = await api('/force-fields', { method: 'POST', body: spec });
    await refreshState();
    renderForceFieldGizmos();
    if (state.selectedAttachmentId) await simulateAttachment(state.selectedAttachmentId, state.currentFrame);
    status(`Added ${res.force_field.field_type} force field "${res.force_field.name}"`);
    return res;
  }

  async function deleteForceField(fieldId) {
    await api('/force-fields/' + fieldId, { method: 'DELETE' });
    await refreshState();
    renderForceFieldGizmos();
    if (state.selectedAttachmentId) await simulateAttachment(state.selectedAttachmentId, state.currentFrame);
  }

  // ---- Property UI Definitions (Emitter vs Hair, strictly separated) ----
  const EMITTER_SECTIONS = [
    {
      id: 'emission', title: 'Emission', fields: [
        { key: 'count', label: 'Particle Count', type: 'number', min: 1, max: 50000, step: 10, tip: 'Total particles emitted across the frame range' },
        { key: 'start_frame', label: 'Start Frame', type: 'number', min: 1, max: 10000, step: 1, tip: 'First frame of emission' },
        { key: 'end_frame', label: 'End Frame', type: 'number', min: 1, max: 10000, step: 1, tip: 'Last frame of emission' },
        { key: 'lifetime', label: 'Lifetime (frames)', type: 'number', min: 1, max: 5000, step: 1, tip: 'How many frames each particle lives' },
        { key: 'lifetime_randomness', label: 'Lifetime Random', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Random variation in particle lifetime' },
        { key: 'mode', label: 'Emission Mode', type: 'select', options: ['continuous', 'burst', 'scheduled'], tip: 'Continuous stream, single burst, or scheduled keyframes' },
        { key: 'burst_frame', label: 'Burst Frame', type: 'number', min: 1, max: 10000, step: 1, tip: 'Frame when burst fires' },
        { key: 'burst_count', label: 'Burst Count', type: 'number', min: 1, max: 50000, step: 10, tip: 'Particles spawned in burst mode' },
        { key: 'seed', label: 'Random Seed', type: 'number', min: 0, max: 999999, step: 1, tip: 'Deterministic random seed' },
        { key: 'source', label: 'Emit From', type: 'select', options: ['vertices', 'edges', 'faces', 'volume'], tip: 'Geometry source on the emitter mesh' },
        { key: 'distribution', label: 'Distribution', type: 'select', options: ['random', 'uniform', 'grid', 'weighted'], tip: 'Spatial distribution pattern' },
        { key: 'density_mask_type', label: 'Density Mask', type: 'select', options: ['none', 'attribute', 'texture', 'vertex_group'], tip: 'Mask emission density using mesh data' },
        { key: 'emit_from_deforming', label: 'Deforming Mesh', type: 'checkbox', tip: 'Sample live animated/deforming mesh surface' },
      ],
    },
    {
      id: 'velocity', title: 'Velocity', fields: [
        { key: 'normal', label: 'Normal Velocity', type: 'range', min: -20, max: 20, step: 0.1, tip: 'Initial speed along surface normal' },
        { key: 'tangential', label: 'Tangential', type: 'range', min: -10, max: 10, step: 0.1, tip: 'Initial tangential swirl speed' },
        { key: 'directional', label: 'Directional (X,Y,Z)', type: 'vec3', tip: 'Directional launch vector' },
        { key: 'object_motion_inherit', label: 'Object Inherit', type: 'range', min: 0, max: 2, step: 0.05, tip: 'Inherit velocity from moving emitter mesh' },
        { key: 'space', label: 'Velocity Space', type: 'select', options: ['world', 'local'], tip: 'World or object-local velocity coordinates' },
        { key: 'random', label: 'Random Velocity', type: 'range', min: 0, max: 15, step: 0.1, tip: 'Random isotropic velocity spread' },
        { key: 'angular_velocity', label: 'Angular Velocity', type: 'range', min: 0, max: 20, step: 0.1, tip: 'Initial rotation rate' },
        { key: 'spin', label: 'Spin', type: 'range', min: -10, max: 10, step: 0.1, tip: 'Continuous spin torque' },
      ],
    },
    {
      id: 'physics', title: 'Physics', fields: [
        { key: 'type', label: 'Physics Type', type: 'select', options: ['newtonian', 'keyframed', 'path'], tip: 'Simulation solver mode' },
        { key: 'gravity', label: 'Gravity (X,Y,Z)', type: 'vec3', tip: 'Gravity acceleration vector' },
        { key: 'gravity_weight', label: 'Gravity Weight', type: 'range', min: -2, max: 3, step: 0.05, tip: 'Multiplier on gravity' },
        { key: 'mass', label: 'Mass', type: 'range', min: 0.05, max: 20, step: 0.05, tip: 'Particle mass' },
        { key: 'drag', label: 'Drag', type: 'range', min: 0, max: 2, step: 0.01, tip: 'Aerodynamic drag resistance' },
        { key: 'damping', label: 'Damping', type: 'range', min: 0, max: 1, step: 0.01, tip: 'Velocity damping per step' },
        { key: 'brownian', label: 'Brownian Motion', type: 'range', min: 0, max: 5, step: 0.05, tip: 'Random thermal jitter' },
        { key: 'substeps', label: 'Solver Substeps', type: 'number', min: 1, max: 16, step: 1, tip: 'Substeps per frame for stability' },
        { key: 'quality', label: 'Quality', type: 'select', options: ['low', 'medium', 'high'], tip: 'Solver precision preset' },
        { key: 'particle_interaction', label: 'Particle Interaction', type: 'checkbox', tip: 'Enable pairwise repulsion/cohesion' },
        { key: 'interaction_radius', label: 'Interaction Radius', type: 'range', min: 0.02, max: 2, step: 0.01, tip: 'Neighbour radius for pairwise particle interaction' },
        { key: 'interaction_strength', label: 'Interaction Strength', type: 'range', min: -4, max: 4, step: 0.05, tip: 'Positive repels, negative attracts' },
      ],
    },
    {
      id: 'collisions', title: 'Collisions', fields: [
        { key: 'enabled', label: 'Enable Collisions', type: 'checkbox', tip: 'Detect and respond to collisions' },
        { key: 'ground_plane', label: 'Ground Plane', type: 'checkbox', tip: 'Collide with world ground plane' },
        { key: 'ground_y', label: 'Ground Height Y', type: 'number', min: -100, max: 100, step: 0.1, tip: 'Y elevation of ground plane' },
        { key: 'scene_colliders', label: 'Scene Colliders', type: 'checkbox', tip: 'Collide with other scene meshes' },
        { key: 'bounce', label: 'Bounce', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Restitution coefficient on impact' },
        { key: 'friction', label: 'Friction', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Tangential surface friction' },
        { key: 'stickiness', label: 'Stickiness', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Stick to surface on impact' },
        { key: 'randomness', label: 'Collision Random', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Random deflection on bounce' },
        { key: 'die_on_hit', label: 'Die On Hit', type: 'checkbox', tip: 'Kill particle on first collision' },
        { key: 'secondary_emission', label: 'Secondary Emission', type: 'checkbox', tip: 'Spawn secondary sparks/debris on hit' },
        { key: 'secondary_count', label: 'Secondary Count', type: 'number', min: 1, max: 16, step: 1, tip: 'Child particles spawned per impact' },
      ],
    },
    {
      id: 'forces', title: 'Force Fields', fields: [
        { key: 'global_influence', label: 'Global Influence', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Overall scene force field weight' },
        { key: 'wind_weight', label: 'Wind Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Wind field influence' },
        { key: 'turbulence_weight', label: 'Turbulence Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Turbulence field influence' },
        { key: 'vortex_weight', label: 'Vortex Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Vortex field influence' },
        { key: 'attraction_weight', label: 'Attraction Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Attraction field influence' },
        { key: 'repulsion_weight', label: 'Repulsion Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Repulsion field influence' },
        { key: 'drag_weight', label: 'Drag Field Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Drag field influence' },
        { key: 'vector_weight', label: 'Vector Field Weight', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Vector field influence' },
      ],
    },
    {
      id: 'rendering', title: 'Rendering', fields: [
        { key: 'mode', label: 'Render Mode', type: 'select', options: ['points', 'sprites', 'mesh_instance', 'collection_instance'], tip: 'How particles are drawn in the viewport' },
        { key: 'size', label: 'Size', type: 'range', min: 0.005, max: 2, step: 0.005, tip: 'Base particle size' },
        { key: 'size_randomness', label: 'Size Random', type: 'range', min: 0, max: 1, step: 0.05, tip: 'Per-particle size randomness' },
        { key: 'orientation', label: 'Orientation', type: 'select', options: ['none', 'velocity', 'random', 'normal'], tip: 'Particle orientation mode' },
        { key: 'velocity_align', label: 'Velocity Align', type: 'checkbox', tip: 'Align particle axis to velocity vector' },
        { key: 'trails', label: 'Trails', type: 'checkbox', tip: 'Render particle motion trails' },
        { key: 'trail_length', label: 'Trail Length', type: 'number', min: 2, max: 32, step: 1, tip: 'Trail history segments' },
        { key: 'motion_blur', label: 'Motion Blur', type: 'checkbox', tip: 'Velocity streak motion blur' },
        { key: 'viewport_limit', label: 'Viewport Limit', type: 'number', min: 10, max: 50000, step: 100, tip: 'Max particles rendered in viewport' },
        { key: 'render_limit', label: 'Render Limit', type: 'number', min: 10, max: 200000, step: 500, tip: 'Max particles at final render quality' },
        { key: 'lod_enabled', label: 'LOD Enabled', type: 'checkbox', tip: 'Distance-based level of detail reduction' },
      ],
    },
    {
      id: 'cache', title: 'Cache & Timeline', fields: [
        { key: 'start_frame', label: 'Cache Start', type: 'number', min: 1, max: 10000, step: 1, tip: 'First frame to bake' },
        { key: 'end_frame', label: 'Cache End', type: 'number', min: 1, max: 10000, step: 1, tip: 'Last frame to bake' },
        { key: 'fps', label: 'FPS', type: 'number', min: 12, max: 120, step: 1, tip: 'Simulation frame rate' },
        { key: 'disk_cache', label: 'Disk Cache', type: 'checkbox', tip: 'Store baked frames on disk' },
        { key: 'background_bake', label: 'Background Bake', type: 'checkbox', tip: 'Bake asynchronously without blocking UI' },
      ],
    },
  ];

  const HAIR_SECTIONS = [
    {
      id: 'generation', title: 'Hair Generation', fields: [
        { key: 'count', label: 'Guide Count', type: 'number', min: 1, max: 10000, step: 10, tip: 'Number of editable guide hair strands' },
        { key: 'length', label: 'Strand Length', type: 'range', min: 0.01, max: 3, step: 0.01, tip: 'Base hair strand length' },
        { key: 'root_distribution', label: 'Root Distribution', type: 'select', options: ['random', 'uniform', 'weighted'], tip: 'How roots are placed on the mesh' },
        { key: 'density', label: 'Density', type: 'range', min: 0.05, max: 3, step: 0.05, tip: 'Hair density multiplier' },
        { key: 'seed', label: 'Random Seed', type: 'number', min: 0, max: 999999, step: 1, tip: 'Deterministic root placement seed' },
        { key: 'segments', label: 'Segments', type: 'number', min: 2, max: 32, step: 1, tip: 'Control segments per strand' },
        { key: 'interpolation_quality', label: 'Interpolation Quality', type: 'select', options: ['low', 'medium', 'high'], tip: 'Child strand interpolation precision' },
        { key: 'region', label: 'Root Region', type: 'select', options: ['scalp', 'full', 'top', 'custom'], tip: 'Surface region for hair roots' },
        { key: 'attach_to_deforming', label: 'Deforming Mesh', type: 'checkbox', tip: 'Track animated/deforming mesh surface' },
      ],
    },
    {
      id: 'grooming', title: 'Grooming', fields: [
        { key: 'active', label: 'Viewport Grooming Mode', type: 'checkbox', tip: 'Enable interactive grooming brush in the viewport' },
        { key: 'brush', label: 'Brush', type: 'select', options: ['comb', 'cut', 'lengthen', 'shorten', 'add', 'remove', 'smooth', 'puff', 'pinch', 'twist', 'clump', 'relax'], tip: 'Active hair grooming brush' },
        { key: 'radius', label: 'Brush Radius', type: 'range', min: 0.02, max: 2, step: 0.02, tip: 'World-space brush radius' },
        { key: 'strength', label: 'Strength', type: 'range', min: 0.05, max: 1, step: 0.05, tip: 'Brush influence strength' },
        { key: 'falloff', label: 'Falloff', type: 'select', options: ['smooth', 'linear', 'sphere', 'sharp'], tip: 'Radial falloff profile' },
        { key: 'pressure', label: 'Pressure', type: 'range', min: 0.1, max: 1, step: 0.05, tip: 'Stylus/input pressure multiplier' },
        { key: 'symmetry', label: 'Symmetry', type: 'select', options: ['none', 'x', 'y', 'z'], tip: 'Mirror grooming strokes across an axis' },
      ],
    },
    {
      id: 'styling', title: 'Styling', fields: [
        { key: 'root_thickness', label: 'Root Thickness', type: 'range', min: 0.001, max: 0.05, step: 0.001, tip: 'Strand width at root' },
        { key: 'tip_thickness', label: 'Tip Thickness', type: 'range', min: 0.0005, max: 0.03, step: 0.0005, tip: 'Strand width at tip' },
        { key: 'clumping', label: 'Clumping', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Pull strand tips toward clump centers' },
        { key: 'clump_variation', label: 'Clump Variation', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Variation in clump tightness' },
        { key: 'curl', label: 'Curl', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Helical curl strength' },
        { key: 'wave', label: 'Wave', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Sinusoidal wave amplitude' },
        { key: 'kink', label: 'Kink', type: 'range', min: 0, max: 1, step: 0.02, tip: 'High-frequency zigzag kink' },
        { key: 'spiral', label: 'Spiral', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Tight tip spiral' },
        { key: 'frizz', label: 'Frizz', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Random per-segment frizz' },
        { key: 'roughness', label: 'Roughness', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Organic strand roughness' },
        { key: 'flyaways', label: 'Flyaways', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Stray flyaway strands' },
        { key: 'length_variation', label: 'Length Variation', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Random strand length variation' },
        { key: 'direction_variation', label: 'Direction Variation', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Random root direction jitter' },
      ],
    },
    {
      id: 'children', title: 'Children', fields: [
        { key: 'mode', label: 'Child Mode', type: 'select', options: ['none', 'simple', 'interpolated'], tip: 'Generate dense hair from guide strands' },
        { key: 'viewport_count', label: 'Viewport Children', type: 'number', min: 0, max: 64, step: 1, tip: 'Children per guide in viewport' },
        { key: 'render_count', label: 'Render Children', type: 'number', min: 0, max: 256, step: 1, tip: 'Children per guide at final render' },
        { key: 'radius', label: 'Child Radius', type: 'range', min: 0.005, max: 0.3, step: 0.005, tip: 'Spread radius around guide roots' },
        { key: 'clumping', label: 'Child Clumping', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Clump children toward parent guide tip' },
        { key: 'variation', label: 'Child Variation', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Random variation across children' },
        { key: 'roughness', label: 'Child Roughness', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Child strand roughness' },
      ],
    },
    {
      id: 'dynamics', title: 'Dynamics', fields: [
        { key: 'enabled', label: 'Enable Dynamics', type: 'checkbox', tip: 'Simulate physical hair motion' },
        { key: 'gravity', label: 'Gravity (X,Y,Z)', type: 'vec3', tip: 'Gravity vector for hair' },
        { key: 'wind_influence', label: 'Wind Influence', type: 'range', min: 0, max: 3, step: 0.05, tip: 'Scene wind field influence' },
        { key: 'bending_stiffness', label: 'Bending Stiffness', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Resistance to bending away from rest shape' },
        { key: 'damping', label: 'Damping', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Velocity damping' },
        { key: 'drag', label: 'Drag', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Air drag on strands' },
        { key: 'root_pinning', label: 'Root Pinning', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Pin strength near roots' },
        { key: 'collision_enabled', label: 'Mesh Collisions', type: 'checkbox', tip: 'Collide hair with character & scene meshes' },
        { key: 'collision_thickness', label: 'Collision Thickness', type: 'range', min: 0.005, max: 0.2, step: 0.005, tip: 'Collision offset margin' },
        { key: 'self_collision', label: 'Self-Collision', type: 'checkbox', tip: 'Prevent strands from collapsing into each other' },
        { key: 'substeps', label: 'Substeps', type: 'number', min: 1, max: 12, step: 1, tip: 'Dynamics solver substeps per frame' },
      ],
    },
    {
      id: 'rendering', title: 'Rendering', fields: [
        { key: 'root_color', label: 'Root Color', type: 'color', tip: 'Strand color at root' },
        { key: 'tip_color', label: 'Tip Color', type: 'color', tip: 'Strand color at tip' },
        { key: 'color_variation', label: 'Color Variation', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Per-strand color randomness' },
        { key: 'thickness_scale', label: 'Thickness Scale', type: 'range', min: 0.1, max: 5, step: 0.1, tip: 'Global strand thickness multiplier' },
        { key: 'roughness', label: 'Roughness', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Hair specular roughness' },
        { key: 'scattering', label: 'Scattering', type: 'range', min: 0, max: 1, step: 0.02, tip: 'Multiple-scattering sheen' },
        { key: 'viewport_strand_limit', label: 'Viewport Strands', type: 'number', min: 50, max: 50000, step: 100, tip: 'Max strands drawn in viewport' },
        { key: 'render_strand_limit', label: 'Render Strands', type: 'number', min: 100, max: 200000, step: 500, tip: 'Max strands at final render' },
        { key: 'viewport_quality', label: 'Viewport Quality', type: 'select', options: ['low', 'medium', 'high'], tip: 'Viewport strand quality' },
        { key: 'render_quality', label: 'Render Quality', type: 'select', options: ['low', 'medium', 'high'], tip: 'Final render strand quality' },
      ],
    },
    {
      id: 'cache', title: 'Cache & Timeline', fields: [
        { key: 'start_frame', label: 'Cache Start', type: 'number', min: 1, max: 10000, step: 1, tip: 'First frame to bake' },
        { key: 'end_frame', label: 'Cache End', type: 'number', min: 1, max: 10000, step: 1, tip: 'Last frame to bake' },
        { key: 'fps', label: 'FPS', type: 'number', min: 12, max: 120, step: 1, tip: 'Dynamics frame rate' },
        { key: 'disk_cache', label: 'Disk Cache', type: 'checkbox', tip: 'Store baked frames on disk' },
        { key: 'background_bake', label: 'Background Bake', type: 'checkbox', tip: 'Bake asynchronously' },
      ],
    },
  ];

  // ---- Render Blender-inspired Particle Settings Panel ----
  function renderPanel() {
    const mesh = getSelectedMesh();
    const mId = mesh ? meshKey(mesh) : null;
    const meshAtts = mId ? state.attachments.filter((a) => a.mesh_id === mId) : [];

    // Ensure selectedAttachmentId is valid for current mesh
    let selAtt = meshAtts.find((a) => a.id === state.selectedAttachmentId) || meshAtts[0] || null;
    if (selAtt) state.selectedAttachmentId = selAtt.id;
    const selAsset = selAtt ? state.assets.find((a) => a.id === selAtt.asset_id) : (state.selectedAssetId ? state.assets.find((a) => a.id === state.selectedAssetId) : null);

    const meshLabel = mesh ? (mesh.name || mId) : 'No Mesh Selected';

    panel.innerHTML = `
      <div class="psys-head">
        <span class="psys-mesh-badge" title="Selected Mesh">◻ ${meshLabel}</span>
        <span class="grow"></span>
        <span class="psys-count">${meshAtts.length} system${meshAtts.length === 1 ? '' : 's'}</span>
      </div>

      <div class="psys-stack-wrap">
        <div class="psys-stack-list" id="psysStackList">
          ${meshAtts.length ? meshAtts.map((att, idx) => `
            <div class="psys-stack-row ${selAtt && selAtt.id === att.id ? 'on' : ''} ${att.missing_asset ? 'missing' : ''}" data-att="${att.id}">
              <span class="psys-type-tag ${att.system_type}">${att.system_type === 'hair' ? 'Hair' : 'Emitter'}</span>
              <span class="psys-row-name" title="Double-click to rename">${att.name}</span>
              ${att.missing_asset ? '<span class="psys-missing-badge" title="Saved asset is missing from Content Browser">⚠</span>' : ''}
              <button type="button" class="psys-icon-btn ${att.enabled ? 'on' : ''}" data-act="toggle-en" title="Enable / Disable">⏻</button>
              <button type="button" class="psys-icon-btn ${att.viewport_visible ? 'on' : ''}" data-act="toggle-vp" title="Viewport Visibility">👁</button>
              <button type="button" class="psys-icon-btn ${att.render_visible ? 'on' : ''}" data-act="toggle-rn" title="Render Visibility">📷</button>
            </div>
          `).join('') : '<div class="psys-stack-empty">Click + to create a Particle System (Emitter or Hair)</div>'}
        </div>
        <div class="psys-stack-side">
          <button type="button" id="psysAddBtn" class="psys-side-btn" title="Create Particle System">+</button>
          <button type="button" id="psysRemBtn" class="psys-side-btn" title="Remove from Mesh (keeps Content Browser asset)" ${selAtt ? '' : 'disabled'}>−</button>
          <button type="button" id="psysUpBtn" class="psys-side-btn" title="Move Up" ${selAtt ? '' : 'disabled'}>▲</button>
          <button type="button" id="psysDownBtn" class="psys-side-btn" title="Move Down" ${selAtt ? '' : 'disabled'}>▼</button>
          <button type="button" id="psysDupBtn" class="psys-side-btn" title="Duplicate Entry" ${selAtt ? '' : 'disabled'}>⧉</button>
          <button type="button" id="psysRevealBtn" class="psys-side-btn" title="Open Saved Asset in Content Browser" ${selAtt && !selAtt.missing_asset ? '' : 'disabled'}>📂</button>
        </div>
      </div>

      <div class="psys-attach-row">
        <select id="psysAttachSelect" ${mesh ? '' : 'disabled'}>
          <option value="">Attach existing asset…</option>
          ${state.assets.map((a) => `<option value="${a.id}">[${a.system_type === 'hair' ? 'Hair' : 'Emitter'}] ${a.name}</option>`).join('')}
        </select>
        <button type="button" id="psysAttachBtn" class="psys-btn-sm" ${mesh ? '' : 'disabled'}>Attach</button>
      </div>

      ${selAtt && selAtt.missing_asset ? `
        <div class="psys-missing-banner">
          ⚠ Missing Asset (<code>${selAtt.asset_id}</code>). Re-attach an existing asset above or remove this slot.
        </div>
      ` : ''}

      ${selAsset ? renderAssetInspector(selAsset, selAtt) : '<div class="psys-empty-inspector">Select or create a Particle System to edit its settings.</div>'}
    `;

    // Wire stack buttons
    panel.querySelector('#psysAddBtn').onclick = () => openCreateDialog({ mode: 'toolbar', mesh });
    panel.querySelector('#psysRemBtn').onclick = () => { if (selAtt) detachAttachment(selAtt.id); };
    panel.querySelector('#psysDupBtn').onclick = async () => {
      if (!selAtt) return;
      const res = await api('/attachments/' + selAtt.id + '/duplicate', { method: 'POST', body: { duplicate_asset: false } });
      state.selectedAttachmentId = res.attachment.id;
      await refreshState();
    };
    panel.querySelector('#psysRevealBtn').onclick = () => {
      if (selAtt) window.MeshForge?.contentBrowser?.revealAsset?.(selAtt.asset_id);
    };
    panel.querySelector('#psysUpBtn').onclick = async () => {
      if (!selAtt || !mId) return;
      const ids = meshAtts.map((a) => a.id);
      const i = ids.indexOf(selAtt.id);
      if (i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; await api('/attachments/reorder', { method: 'POST', body: { mesh_id: mId, order: ids } }); await refreshState(); }
    };
    panel.querySelector('#psysDownBtn').onclick = async () => {
      if (!selAtt || !mId) return;
      const ids = meshAtts.map((a) => a.id);
      const i = ids.indexOf(selAtt.id);
      if (i >= 0 && i < ids.length - 1) { [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; await api('/attachments/reorder', { method: 'POST', body: { mesh_id: mId, order: ids } }); await refreshState(); }
    };
    panel.querySelector('#psysAttachBtn').onclick = () => {
      const aid = panel.querySelector('#psysAttachSelect')?.value;
      if (aid && mesh) attachExistingAsset(aid, mesh);
    };

    // Wire stack row clicks & toggles
    panel.querySelectorAll('.psys-stack-row').forEach((row) => {
      const aid = row.dataset.att;
      const att = meshAtts.find((a) => a.id === aid);
      row.onclick = (e) => {
        if (e.target.closest('button')) return;
        state.selectedAttachmentId = aid;
        state.selectedAssetId = att?.asset_id || null;
        renderPanel();
      };
      row.querySelector('.psys-row-name').ondblclick = async (e) => {
        e.stopPropagation();
        const next = prompt('Rename Particle System entry', att.name);
        if (!next || !next.trim()) return;
        await api('/attachments/' + aid, { method: 'PATCH', body: { name: next.trim() } });
        await refreshState();
      };
      row.querySelector('[data-act="toggle-en"]').onclick = async (e) => {
        e.stopPropagation();
        await api('/attachments/' + aid, { method: 'PATCH', body: { enabled: !att.enabled } });
        await refreshState();
      };
      row.querySelector('[data-act="toggle-vp"]').onclick = async (e) => {
        e.stopPropagation();
        await api('/attachments/' + aid, { method: 'PATCH', body: { viewport_visible: !att.viewport_visible } });
        const v = visualMap.get(aid); if (v) v.visible = !att.viewport_visible;
        await refreshState();
      };
      row.querySelector('[data-act="toggle-rn"]').onclick = async (e) => {
        e.stopPropagation();
        await api('/attachments/' + aid, { method: 'PATCH', body: { render_visible: !att.render_visible } });
        await refreshState();
      };
    });

    if (selAsset) wireInspectorEvents(selAsset, selAtt);
  }

  function renderAssetInspector(asset, att) {
    const isHair = asset.system_type === 'hair';
    const sections = isHair ? HAIR_SECTIONS : EMITTER_SECTIONS;
    const presetMap = isHair ? (state.presets.hair || {}) : (state.presets.emitter || {});
    const q = state.searchQuery.trim().toLowerCase();

    return `
      <div class="psys-asset-bar">
        <div class="psys-asset-title">
          <span class="psys-type-tag ${asset.system_type}">${isHair ? 'Hair' : 'Emitter'}</span>
          <input id="psysAssetName" type="text" value="${asset.name}" title="Asset Name">
        </div>
        <div class="psys-asset-meta">
          <span title="Content Browser Asset Reference">Asset: <b>${asset.folder}/${asset.name}</b></span>
          ${att ? `<span class="psys-cache-pill ${att.cache_status || 'unbaked'}">${att.cache_status || 'unbaked'}</span>` : ''}
        </div>
        <div class="psys-tools-row">
          <select id="psysPresetSelect" title="Apply Preset">
            <option value="">Presets…</option>
            ${Object.entries(presetMap).map(([k, v]) => `<option value="${k}">${v.label || k}</option>`).join('')}
          </select>
          <button type="button" id="psysCopyBtn" class="psys-btn-sm" title="Copy Settings">Copy</button>
          <button type="button" id="psysPasteBtn" class="psys-btn-sm" title="Paste Settings" ${state.hasClipboard && state.clipboardType === asset.system_type ? '' : 'disabled'}>Paste</button>
        </div>
        ${att ? `
          <div class="psys-timeline-bar">
            <button type="button" id="psysStepBack" class="psys-btn-sm" title="Previous Frame">◀</button>
            <button type="button" id="psysPlayBtn" class="psys-btn-sm" title="Play / Pause">${state.playing ? '⏸' : '▶'}</button>
            <button type="button" id="psysStepFwd" class="psys-btn-sm" title="Next Frame">▶|</button>
            <button type="button" id="psysResetSimBtn" class="psys-btn-sm" title="Reset Simulation">↺</button>
            <input id="psysFrameSlider" type="range" min="1" max="120" value="${state.currentFrame}" title="Timeline Frame">
            <span id="psysFrameNum" class="psys-val">${state.currentFrame}</span>
          </div>
          <div class="psys-bake-row">
            <button type="button" id="psysBakeBtn" class="psys-btn-sm">Bake</button>
            <button type="button" id="psysUnbakeBtn" class="psys-btn-sm">Unbake</button>
            <span class="psys-hint">${att.cache_info?.frame_count ? att.cache_info.frame_count + ' frames cached' : 'Live sim'}</span>
          </div>
        ` : ''}
        <input id="psysPropSearch" type="search" class="psys-search" placeholder="Search ${isHair ? 'Hair' : 'Emitter'} properties…" value="${state.searchQuery}">
      </div>

      <div class="psys-sections">
        ${sections.map((sec) => {
          const vals = asset.settings?.[sec.id] || {};
          const matchingFields = q
            ? sec.fields.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q) || sec.title.toLowerCase().includes(q))
            : sec.fields;
          if (q && !matchingFields.length) return '';
          return `
            <details class="psys-sec" data-sec="${sec.id}" open>
              <summary>
                <span>${sec.title}</span>
                <button type="button" class="psys-reset-sec" data-reset-sec="${sec.id}" title="Reset ${sec.title} section to defaults">↺</button>
              </summary>
              <div class="psys-sec-body">
                ${matchingFields.map((f) => renderField(sec.id, f, vals[f.key])).join('')}
                ${sec.id === 'styling' ? `
                  <div class="psys-ff-box">
                    <div class="psys-ff-head">
                      <span>Styling Modifiers (${(asset.modifiers || []).length})</span>
                      <select id="psysNewModType">
                        <option value="clump">Clump</option><option value="curl">Curl</option>
                        <option value="wave">Wave</option><option value="kink">Kink</option>
                        <option value="spiral">Spiral</option><option value="frizz">Frizz</option>
                        <option value="roughness">Roughness</option><option value="flyaways">Flyaways</option>
                      </select>
                      <button type="button" id="psysAddModBtn" class="psys-btn-sm">+ Mod</button>
                    </div>
                    ${(asset.modifiers || []).map((m, mi) => `
                      <div class="psys-ff-row">
                        <label style="display:flex;align-items:center;gap:4px">
                          <input type="checkbox" data-mod-en="${mi}" ${m.enabled ? 'checked' : ''}>
                          <span>${m.name || m.type} (${m.strength})</span>
                        </label>
                        <span>
                          <button type="button" class="psys-icon-btn" data-mod-up="${mi}" title="Move Up">▲</button>
                          <button type="button" class="psys-icon-btn" data-mod-dn="${mi}" title="Move Down">▼</button>
                          <button type="button" class="psys-icon-btn" data-mod-del="${mi}" title="Remove">✕</button>
                        </span>
                      </div>
                    `).join('')}
                  </div>
                ` : ''}
                ${sec.id === 'forces' ? `
                  <div class="psys-ff-box">
                    <div class="psys-ff-head">
                      <span>Scene Force Fields (${state.forceFields.length})</span>
                      <select id="psysNewFFType">
                        <option value="wind">Wind</option><option value="turbulence">Turbulence</option>
                        <option value="vortex">Vortex</option><option value="attraction">Attraction</option>
                        <option value="repulsion">Repulsion</option><option value="drag">Drag</option>
                        <option value="vector">Vector</option>
                      </select>
                      <button type="button" id="psysAddFFBtn" class="psys-btn-sm">+ Field</button>
                    </div>
                    ${state.forceFields.map((ff) => `
                      <div class="psys-ff-row">
                        <span>${ff.name} (${ff.field_type}, s=${ff.strength})</span>
                        <button type="button" class="psys-icon-btn" data-del-ff="${ff.id}" title="Delete Force Field">✕</button>
                      </div>
                    `).join('')}
                  </div>
                ` : ''}
              </div>
            </details>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderField(secId, f, val) {
    const id = `psys_${secId}_${f.key}`;
    let ctrl = '';
    if (f.type === 'checkbox') {
      ctrl = `<input id="${id}" type="checkbox" data-sec="${secId}" data-key="${f.key}" ${val ? 'checked' : ''}>`;
    } else if (f.type === 'select') {
      ctrl = `<select id="${id}" data-sec="${secId}" data-key="${f.key}">${f.options.map((o) => `<option value="${o}" ${val === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    } else if (f.type === 'color') {
      ctrl = `<input id="${id}" type="color" data-sec="${secId}" data-key="${f.key}" value="${val || '#ffffff'}">`;
    } else if (f.type === 'vec3') {
      const arr = Array.isArray(val) ? val : [0, 0, 0];
      ctrl = `<div class="psys-vec3" data-sec="${secId}" data-key="${f.key}">
        <input type="number" step="0.1" data-axis="0" value="${arr[0] ?? 0}">
        <input type="number" step="0.1" data-axis="1" value="${arr[1] ?? 0}">
        <input type="number" step="0.1" data-axis="2" value="${arr[2] ?? 0}">
      </div>`;
    } else if (f.type === 'range') {
      const num = val ?? 0;
      ctrl = `<div class="psys-range-wrap"><input id="${id}" type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${num}" data-sec="${secId}" data-key="${f.key}"><span class="psys-val">${num}</span></div>`;
    } else {
      ctrl = `<input id="${id}" type="number" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}" value="${val ?? 0}" data-sec="${secId}" data-key="${f.key}">`;
    }
    return `
      <div class="psys-prop-row" title="${f.tip || f.label}">
        <label for="${id}">${f.label}</label>
        ${ctrl}
        <button type="button" class="psys-reset-prop" data-reset-sec="${secId}" data-reset-prop="${f.key}" title="Reset ${f.label}">↺</button>
      </div>
    `;
  }

  function wireInspectorEvents(asset, att) {
    const nameIn = panel.querySelector('#psysAssetName');
    if (nameIn) {
      nameIn.onchange = async () => {
        const next = nameIn.value.trim();
        if (!next || next === asset.name) return;
        await api('/assets/' + asset.id, { method: 'PATCH', body: { name: next } });
        window.MeshForge?.contentBrowser?.registerParticleAsset?.({ ...asset, name: next });
        await refreshState();
      };
    }

    const searchIn = panel.querySelector('#psysPropSearch');
    if (searchIn) {
      searchIn.oninput = () => {
        state.searchQuery = searchIn.value;
        const pos = searchIn.selectionStart;
        renderPanel();
        const re = panel.querySelector('#psysPropSearch');
        if (re) { re.focus(); re.setSelectionRange(pos, pos); }
      };
    }

    const presetSel = panel.querySelector('#psysPresetSelect');
    if (presetSel) {
      presetSel.onchange = async () => {
        if (!presetSel.value) return;
        await api('/assets/' + asset.id + '/preset', { method: 'POST', body: { preset: presetSel.value } });
        await refreshState();
      };
    }

    const stepBack = panel.querySelector('#psysStepBack');
    if (stepBack) stepBack.onclick = () => { const f = Math.max(1, state.currentFrame - 1); simulateAll(f); renderPanel(); };
    const stepFwd = panel.querySelector('#psysStepFwd');
    if (stepFwd) stepFwd.onclick = () => { const f = Math.min(240, state.currentFrame + 1); simulateAll(f); renderPanel(); };
    const playBtn = panel.querySelector('#psysPlayBtn');
    if (playBtn) playBtn.onclick = () => setPlaying(!state.playing);
    const resetBtn = panel.querySelector('#psysResetSimBtn');
    if (resetBtn) resetBtn.onclick = () => resetSimulation(att?.id);
    const fSlider = panel.querySelector('#psysFrameSlider');
    if (fSlider) fSlider.oninput = () => {
      const f = parseInt(fSlider.value, 10) || 1;
      const num = panel.querySelector('#psysFrameNum'); if (num) num.textContent = String(f);
      simulateAll(f);
    };
    const bakeBtn = panel.querySelector('#psysBakeBtn');
    if (bakeBtn && att) bakeBtn.onclick = () => bakeAttachment(att.id, {});
    const unbakeBtn = panel.querySelector('#psysUnbakeBtn');
    if (unbakeBtn && att) unbakeBtn.onclick = () => unbakeAttachment(att.id);
    const addFF = panel.querySelector('#psysAddFFBtn');
    if (addFF) addFF.onclick = () => {
      const ft = panel.querySelector('#psysNewFFType')?.value || 'wind';
      addForceField({ name: ft.charAt(0).toUpperCase() + ft.slice(1) + ' Field', field_type: ft, strength: 6.0, radius: 12.0 });
    };
    panel.querySelectorAll('[data-del-ff]').forEach((b) => { b.onclick = () => deleteForceField(b.dataset.delFf); });
    const addMod = panel.querySelector('#psysAddModBtn');
    if (addMod) addMod.onclick = async () => {
      const mt = panel.querySelector('#psysNewModType')?.value || 'curl';
      const mods = [...(asset.modifiers || []), { id: 'mod_' + Date.now(), type: mt, name: mt.charAt(0).toUpperCase() + mt.slice(1), enabled: true, strength: 0.25, variation: 0.1, frequency: 2.0 }];
      await api('/assets/' + asset.id, { method: 'PATCH', body: { modifiers: mods } });
      await refreshState();
      if (att) simulateAttachment(att.id, state.currentFrame).catch(() => {});
    };
    panel.querySelectorAll('[data-mod-en]').forEach((cb) => {
      cb.onchange = async () => {
        const i = parseInt(cb.dataset.modEn, 10);
        const mods = JSON.parse(JSON.stringify(asset.modifiers || []));
        if (mods[i]) mods[i].enabled = cb.checked;
        await api('/assets/' + asset.id, { method: 'PATCH', body: { modifiers: mods } });
        await refreshState();
        if (att) simulateAttachment(att.id, state.currentFrame).catch(() => {});
      };
    });
    panel.querySelectorAll('[data-mod-up]').forEach((b) => {
      b.onclick = async () => {
        const i = parseInt(b.dataset.modUp, 10);
        const mods = JSON.parse(JSON.stringify(asset.modifiers || []));
        if (i > 0) { [mods[i - 1], mods[i]] = [mods[i], mods[i - 1]]; await api('/assets/' + asset.id, { method: 'PATCH', body: { modifiers: mods } }); await refreshState(); if (att) simulateAttachment(att.id, state.currentFrame).catch(() => {}); }
      };
    });
    panel.querySelectorAll('[data-mod-dn]').forEach((b) => {
      b.onclick = async () => {
        const i = parseInt(b.dataset.modDn, 10);
        const mods = JSON.parse(JSON.stringify(asset.modifiers || []));
        if (i < mods.length - 1) { [mods[i + 1], mods[i]] = [mods[i], mods[i + 1]]; await api('/assets/' + asset.id, { method: 'PATCH', body: { modifiers: mods } }); await refreshState(); if (att) simulateAttachment(att.id, state.currentFrame).catch(() => {}); }
      };
    });
    panel.querySelectorAll('[data-mod-del]').forEach((b) => {
      b.onclick = async () => {
        const i = parseInt(b.dataset.modDel, 10);
        const mods = JSON.parse(JSON.stringify(asset.modifiers || []));
        mods.splice(i, 1);
        await api('/assets/' + asset.id, { method: 'PATCH', body: { modifiers: mods } });
        await refreshState();
        if (att) simulateAttachment(att.id, state.currentFrame).catch(() => {});
      };
    });

    panel.querySelector('#psysCopyBtn').onclick = async () => {
      await api('/assets/' + asset.id + '/copy', { method: 'POST' });
      await refreshState();
      status('Copied particle settings');
    };
    panel.querySelector('#psysPasteBtn').onclick = async () => {
      await api('/assets/' + asset.id + '/paste', { method: 'POST' });
      await refreshState();
      status('Pasted particle settings');
    };

    panel.querySelectorAll('[data-reset-sec]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        await api('/assets/' + asset.id + '/reset', {
          method: 'POST',
          body: { section: btn.dataset.resetSec, property: btn.dataset.resetProp || null },
        });
        await refreshState();
      };
    });

    panel.querySelectorAll('.psys-sec-body input[data-sec], .psys-sec-body select[data-sec]').forEach((el) => {
      el.onchange = async () => {
        const sec = el.dataset.sec;
        const key = el.dataset.key;
        let val;
        if (el.type === 'checkbox') val = el.checked;
        else if (el.type === 'number' || el.type === 'range') val = parseFloat(el.value);
        else val = el.value;
        if (el.type === 'range') {
          const sp = el.parentElement?.querySelector('.psys-val');
          if (sp) sp.textContent = String(val);
        }
        await updateAssetSettings(asset.id, { [sec]: { [key]: val } }, `Set ${sec}.${key}`);
      };
      if (el.type === 'range') {
        el.oninput = () => {
          const sp = el.parentElement?.querySelector('.psys-val');
          if (sp) sp.textContent = el.value;
        };
      }
    });

    panel.querySelectorAll('.psys-vec3').forEach((wrap) => {
      const sec = wrap.dataset.sec;
      const key = wrap.dataset.key;
      wrap.querySelectorAll('input').forEach((inp) => {
        inp.onchange = async () => {
          const vec = [...wrap.querySelectorAll('input')].map((i) => parseFloat(i.value) || 0);
          await updateAssetSettings(asset.id, { [sec]: { [key]: vec } }, `Set ${sec}.${key}`);
        };
      });
    });
  }

  // Keep panel synced when viewport selection changes
  if (editor && typeof editor.select === 'function') {
    const origSelect = editor.select.bind(editor);
    editor.select = function (...args) {
      const r = origSelect(...args);
      if (state.panelOpen) renderPanel();
      return r;
    };
  }

  // ---- Project Serialization (.mfproj) ----
  function projectFiles() {
    const enc = new TextEncoder();
    return [
      {
        name: 'particles/project.json',
        data: enc.encode(JSON.stringify({
          version: 1,
          assets: state.assets,
          attachments: state.attachments,
          force_fields: state.forceFields,
        }, null, 2)),
      },
    ];
  }

  async function loadProjectFiles(files) {
    const raw = files?.['particles/project.json'];
    if (!raw) return;
    try {
      const data = JSON.parse(new TextDecoder().decode(raw));
      await api('/project', { method: 'POST', body: { data, clear: true } });
      await refreshState();
    } catch (err) {
      console.warn('Particle project data not loaded:', err);
    }
  }

  // ---- Public API & Agent Hooks ----
  const publicApi = {
    openPanel: (on = true) => setPanelOpen(on),
    togglePanel: (on) => setPanelOpen(on === undefined ? !state.panelOpen : !!on),
    openCreateDialog,
    create: createParticleSystem,
    attach: attachExistingAsset,
    detach: detachAttachment,
    set: updateAssetSettings,
    refresh: refreshState,
    simulate: simulateAttachment,
    simulateAll,
    bake: bakeAttachment,
    unbake: unbakeAttachment,
    resetSim: resetSimulation,
    setFrame: (f) => simulateAll(f),
    play: () => setPlaying(true),
    pause: () => setPlaying(false),
    addForceField,
    deleteForceField,
    hairGroom: hairGroomStroke,
    hairUndoGroom,
    hairRedoGroom,
    openAsset: (assetId) => {
      state.selectedAssetId = assetId;
      const att = state.attachments.find((a) => a.asset_id === assetId);
      if (att) state.selectedAttachmentId = att.id;
      setPanelOpen(true);
      return { ok: true, asset_id: assetId };
    },
    attachAssetFromDrop: (assetId) => attachExistingAsset(assetId, getSelectedMesh()),
    syncAssetFromCB: async (cbEntry) => {
      if (!cbEntry?.id) return;
      if (state.assets.some((a) => a.id === cbEntry.id)) return;
      try {
        await api('/assets', {
          method: 'POST',
          body: {
            id: cbEntry.id,
            name: cbEntry.name,
            system_type: cbEntry.particleType || 'emitter',
            folder: cbEntry.folder || 'content',
          },
        });
        await refreshState();
      } catch (err) { console.warn(err); }
    },
    onCBAssetRenamed: async (assetId, newName) => {
      try { await api('/assets/' + assetId, { method: 'PATCH', body: { name: newName } }); await refreshState(); } catch {}
    },
    onCBAssetDeleted: async (assetId) => {
      try { await api('/assets/' + assetId, { method: 'DELETE' }); await refreshState(); } catch {}
    },
    state: () => ({
      panelOpen: state.panelOpen,
      assets: state.assets,
      attachments: state.attachments,
      forceFields: state.forceFields,
      selectedAttachmentId: state.selectedAttachmentId,
      selectedAssetId: state.selectedAssetId,
      currentFrame: state.currentFrame,
    }),
    projectFiles,
    loadProjectFiles,
    extractMeshGeometryPayload,
    findMeshById,
    rootGroup,
    visualMap,
  };

  window.MeshForge = window.MeshForge || {};
  window.MeshForge.particles = publicApi;
  refreshState();
  return publicApi;
}
