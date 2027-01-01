// @ts-check
// Copies transforms between the headless world and the existing three.js scene.
// three.js is passed in. This file does not import it. Original MIT code.

const D2R = Math.PI / 180;

export function createThreeView(opts) {
  const THREE = opts.three;
  /** @type {Map<string, any>} */
  const nodes = new Map();
  /** @type {any[]} */
  const born = [];
  /** @type {{ obj: any, p: any, q: any, s: any, visible: boolean }[]} */
  let snap = [];
  /** @type {any[]} */
  let hides = [];

  function remember(list) {
    nodes.clear();
    for (const actor of list || []) {
      const node = opts.resolve?.(actor.id);
      if (node) nodes.set(actor.id, node);
    }
  }

  function geometryOf(id) {
    const node = nodes.get(id);
    if (!node) return null;
    let mesh = node.isMesh ? node : null;
    node.traverse?.((child) => { if (!mesh && child.isMesh) mesh = child; });
    const attr = mesh?.geometry?.attributes?.position;
    const index = mesh?.geometry?.index;
    if (!attr || !index) return null;
    return {
      vertices: attr.array instanceof Float32Array ? attr.array : new Float32Array(attr.array),
      indices: index.array instanceof Uint32Array ? index.array : new Uint32Array(index.array),
    };
  }

  /** Triangles of the first mesh under an actor, in world space (for a terrain trimesh collider). */
  function worldGeometryOf(id) {
    const node = nodes.get(id) || opts.resolve?.(id);
    if (!node || !THREE) return null;
    let mesh = node.isMesh ? node : null;
    node.traverse?.((child) => { if (!mesh && child.isMesh && child.name === 'Terrain') mesh = child; });
    node.traverse?.((child) => { if (!mesh && child.isMesh) mesh = child; });
    const attr = mesh?.geometry?.attributes?.position;
    if (!attr) return null;
    mesh.updateWorldMatrix(true, false);
    const m = mesh.matrixWorld, v = new THREE.Vector3(), out = new Float32Array(attr.count * 3);
    for (let i = 0; i < attr.count; i++) { v.fromBufferAttribute(attr, i).applyMatrix4(m); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z; }
    let indices;
    if (mesh.geometry.index) indices = Uint32Array.from(mesh.geometry.index.array);
    else { indices = new Uint32Array(attr.count); for (let i = 0; i < attr.count; i++) indices[i] = i; }
    return { vertices: out, indices };
  }

  function colliderSpec(actor) {
    const comp = (actor.components || []).find((c) => c.type === 'collision');
    const col = actor.collision || null;
    const shape = comp?.shape || col?.type || 'box';
    const size = comp?.size || col?.size || [0.5, 0.5, 0.5];
    const preset = comp?.preset || col?.preset || 'BlockAll';
    const sensor = preset === 'OverlapAll' || preset === 'Water' || preset === 'NoCollision' || shape === 'none';
    const spec = {
      id: actor.id,
      shape: preset === 'NoCollision' ? 'none' : shape,
      position: (actor.position || [0, 0, 0]).slice(),
      size: size.slice(),
      sensor,
    };
    if (shape === 'complex' || shape === 'trimesh') {
      const geo = geometryOf(actor.id);
      if (geo) {
        spec.vertices = geo.vertices;
        spec.indices = geo.indices;
      } else {
        spec.shape = 'box';
      }
    }
    return spec;
  }

  function snapshot() {
    snap = [];
    const root = opts.getModel?.();
    root?.traverse?.((obj) => {
      if (!obj.position) return;
      snap.push({
        obj,
        p: obj.position.clone(),
        q: obj.quaternion.clone(),
        s: obj.scale.clone(),
        visible: obj.visible,
      });
    });
    hides = [];
    root?.traverse?.((obj) => {
      const tagged = obj.userData?.hideInFirstPerson || obj.name === 'head' || (obj.userData?.tags || []).includes('hideInFirstPerson');
      if (tagged) hides.push(obj);
    });
  }

  function restore() {
    for (const row of snap) {
      if (!row.obj.parent && row.obj !== opts.getModel?.()) continue;
      row.obj.position.copy(row.p);
      row.obj.quaternion.copy(row.q);
      row.obj.scale.copy(row.s);
      row.obj.visible = row.visible;
    }
    for (const obj of born) obj.parent?.remove(obj);
    born.length = 0;
    snap = [];
    for (const obj of hides) obj.visible = true;
  }

  function applyTransforms(world) {
    for (const entity of world.entities()) {
      const obj = nodes.get(entity.id);
      if (!obj) continue;
      const p = entity.transform.position;
      const r = entity.transform.rotation;
      obj.position.set(p[0], p[1], p[2]);
      const q = entity.transform.quaternion;
      if (q && q.length === 4) {
        obj.quaternion.set(q[0], q[1], q[2], q[3]);
      } else {
        obj.rotation.set((r[0] || 0) * D2R, (r[1] || 0) * D2R, (r[2] || 0) * D2R);
      }
    }
  }

  function setFirstPerson(on) {
    for (const obj of hides) obj.visible = !on;
  }

  function addGround(at) {
    if (!THREE) return null;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(60, 0.1, 60),
      new THREE.MeshStandardMaterial({ color: 0x6a7a62, roughness: 0.9 }),
    );
    mesh.name = 'Ground';
    mesh.position.set(at.x || 0, (at.y || 0) - 0.05, at.z || 0);
    mesh.userData.playProxy = true;
    mesh.userData.hideInOutliner = true;
    opts.getModel?.()?.add?.(mesh);
    born.push(mesh);
    return mesh;
  }

  function ensureProxy(entity) {
    if (nodes.has(entity.id) || !THREE) return null;
    const geo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    geo.translate(0, 0.7, 0);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: entity.type === 'ai_agent' ? 0x6aa0e0 : 0xd8d8d8 }));
    mesh.name = entity.name || entity.id;
    const p = entity.transform.position;
    mesh.position.set(p[0], p[1], p[2]);
    mesh.userData.sceneId = entity.id;
    mesh.userData.actor = { type: entity.type, tags: entity.tags.slice(), spawn: false, controller: null };
    mesh.userData.playProxy = true;
    opts.getModel?.()?.add?.(mesh);
    nodes.set(entity.id, mesh);
    born.push(mesh);
    return mesh;
  }

  return { remember, geometryOf, worldGeometryOf, colliderSpec, snapshot, restore, applyTransforms, setFirstPerson, ensureProxy, addGround };
}
