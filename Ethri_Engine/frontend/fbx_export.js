// Binary FBX 7.4 exporter for Ethri / MeshForge. Original MIT code, written from the public description of
// the binary FBX layout (node records, typed properties, Objects + Connections). No third-party exporter code.
//
// Writes: node hierarchy (Null / Mesh / LimbNode models with local TRS), triangle meshes (positions,
// per-corner normals, UV set 0, material slots), Phong materials with colour, opacity and embedded
// diffuse / normal textures (PNG), skins (Skin deformer + one Cluster per bone with weights and bind
// matrices, plus a BindPose), and animation clips (one AnimStack per clip, linear translation / Euler
// rotation / scale curves sampled at the clip's own keys).
// Not written: morph targets, vertex colours, extra UV sets, cameras, lights, constraints, custom properties.
import * as THREE from 'three';
import { zlibSync } from './vendor/fflate.module.js';

const TICKS_PER_SECOND = 46186158000;
const SEP = '\x00\x01';
const enc = new TextEncoder();

// ---- typed properties ----
const P = {
  I: (v) => ({ t: 'I', v }), L: (v) => ({ t: 'L', v: BigInt(v) }), D: (v) => ({ t: 'D', v: +v || 0 }), F: (v) => ({ t: 'F', v }),
  C: (v) => ({ t: 'C', v: v ? 1 : 0 }), S: (s) => ({ t: 'S', b: enc.encode(String(s)) }), R: (bytes) => ({ t: 'R', b: bytes }),
  ad: (a) => arr('d', Float64Array.from(a)), af: (a) => arr('f', Float32Array.from(a)), ai: (a) => arr('i', Int32Array.from(a)),
  al: (a) => arr('l', BigInt64Array.from(a, (x) => BigInt(x))),
};
function arr(t, typed) {
  const raw = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  if (raw.byteLength > 256) { const z = zlibSync(raw, { level: 6 }); return { t, n: typed.length, enc: 1, b: z }; }
  return { t, n: typed.length, enc: 0, b: raw };
}
const N = (name, props = [], children = []) => ({ name, props, children });
const scalarSize = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 };
function propSize(p) { if (scalarSize[p.t]) return 1 + scalarSize[p.t]; if (p.t === 'S' || p.t === 'R') return 5 + p.b.byteLength; return 13 + p.b.byteLength; }
function nodeSize(n) {
  let s = 13 + enc.encode(n.name).byteLength;
  for (const p of n.props) s += propSize(p);
  for (const c of n.children) s += nodeSize(c);
  if (n.children.length || !n.props.length) s += 13;
  return s;
}

class Out {
  constructor(size) { this.u8 = new Uint8Array(size); this.dv = new DataView(this.u8.buffer); this.o = 0; }
  u8w(v) { this.u8[this.o++] = v; } u32(v) { this.dv.setUint32(this.o, v, true); this.o += 4; } i32(v) { this.dv.setInt32(this.o, v, true); this.o += 4; }
  bytes(b) { this.u8.set(b, this.o); this.o += b.byteLength; }
  prop(p) {
    this.u8w(p.t.charCodeAt(0));
    const dv = this.dv;
    switch (p.t) {
      case 'C': this.u8w(p.v); break;
      case 'Y': dv.setInt16(this.o, p.v, true); this.o += 2; break;
      case 'I': this.i32(p.v); break;
      case 'F': dv.setFloat32(this.o, p.v, true); this.o += 4; break;
      case 'D': dv.setFloat64(this.o, p.v, true); this.o += 8; break;
      case 'L': dv.setBigInt64(this.o, p.v, true); this.o += 8; break;
      case 'S': case 'R': this.u32(p.b.byteLength); this.bytes(p.b); break;
      default: this.u32(p.n); this.u32(p.enc); this.u32(p.b.byteLength); this.bytes(p.b);
    }
  }
  node(n) {
    const start = this.o, size = nodeSize(n), nameB = enc.encode(n.name);
    let plen = 0; for (const p of n.props) plen += propSize(p);
    this.u32(start + size); this.u32(n.props.length); this.u32(plen); this.u8w(nameB.byteLength); this.bytes(nameB);
    for (const p of n.props) this.prop(p);
    for (const c of n.children) this.node(c);
    if (n.children.length || !n.props.length) this.o += 13;
  }
}

function serialize(top, version = 7400) {
  const header = enc.encode('Kaydara FBX Binary  \x00');
  const FOOT_ID = [0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e];
  const FOOT_MAGIC = [0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b];
  let body = header.byteLength + 2 + 4; for (const n of top) body += nodeSize(n); body += 13;
  const afterId = body + 16 + 4; let pad = ((afterId + 15) & ~15) - afterId; if (pad === 0) pad = 16;
  const out = new Out(afterId + pad + 4 + 120 + 16);
  out.bytes(header); out.u8w(0x1a); out.u8w(0); out.u32(version);
  for (const n of top) out.node(n);
  out.o += 13;
  out.bytes(Uint8Array.from(FOOT_ID)); out.o += 4 + pad; out.u32(version); out.o += 120; out.bytes(Uint8Array.from(FOOT_MAGIC));
  return out.u8;
}

// ---- Properties70 helpers ----
const p70 = (rows) => N('Properties70', [], rows);
const pInt = (k, v) => N('P', [P.S(k), P.S('int'), P.S('Integer'), P.S(''), P.I(v)]);
const pEnum = (k, v) => N('P', [P.S(k), P.S('enum'), P.S(''), P.S(''), P.I(v)]);
const pDouble = (k, v) => N('P', [P.S(k), P.S('double'), P.S('Number'), P.S(''), P.D(v)]);
const pNumA = (k, v) => N('P', [P.S(k), P.S('Number'), P.S(''), P.S('A'), P.D(v)]);
const pColor = (k, c) => N('P', [P.S(k), P.S('Color'), P.S(''), P.S('A'), P.D(c.r), P.D(c.g), P.D(c.b)]);
const pVec = (k, type, v) => N('P', [P.S(k), P.S(type), P.S(''), P.S('A'), P.D(v[0]), P.D(v[1]), P.D(v[2])]);
const pTime = (k, t) => N('P', [P.S(k), P.S('KTime'), P.S('Time'), P.S(''), P.L(t)]);
const pStr = (k, s) => N('P', [P.S(k), P.S('KString'), P.S(''), P.S(''), P.S(s)]);

const clean = (s, fallback) => String(s || fallback).replace(/[\x00\x01]/g, '_');
const ticks = (sec) => Math.round(sec * TICKS_PER_SECOND);

async function imageBytes(tex, maxSize) {
  const im = tex?.image;
  if (!im || !(im.width > 0)) return null;
  const k = Math.min(1, maxSize / Math.max(im.width, im.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
  const g = c.getContext('2d');
  if (tex.flipY === false) { g.translate(0, c.height); g.scale(1, -1); } // glTF textures are stored flipped; FBX expects upright images
  g.drawImage(im, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Export an object (and its children) to binary FBX 7.4.
 * @param {any} root three.js Object3D
 * @param {{ animations?: any[], embedTextures?: boolean, maxTextureSize?: number, creator?: string, unitScaleCm?: number }} [opts]
 * @returns {Promise<{ bytes: Uint8Array, stats: object }>}
 */
export async function exportFBX(root, opts = {}) {
  const animations = opts.animations ?? root.animations ?? [];
  const embed = opts.embedTextures !== false;
  const maxTex = opts.maxTextureSize || 2048;
  let nextId = 1000000;
  const id = () => nextId++;
  const objects = [], conns = [];
  const OO = (c, p) => conns.push(N('C', [P.S('OO'), P.L(c), P.L(p)]));
  const OP = (c, p, prop) => conns.push(N('C', [P.S('OP'), P.L(c), P.L(p), P.S(prop)]));
  const counts = {};
  const count = (k) => { counts[k] = (counts[k] || 0) + 1; };
  const stats = { models: 0, meshes: 0, triangles: 0, bones: 0, skins: 0, clusters: 0, materials: 0, textures: 0, clips: 0, curves: 0, warnings: [] };

  root.updateMatrixWorld(true);
  const parentInv = root.parent ? root.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
  const rel = (o) => new THREE.Matrix4().multiplyMatrices(parentInv, o.matrixWorld);
  const modelId = new Map(); // Object3D -> id
  const byName = new Map();  // sanitized name -> Object3D (for animation tracks)
  const euler = new THREE.Euler();
  const D = 180 / Math.PI;

  // ---- models ----
  const visit = (o, parentId) => {
    if (o.isLight || o.isCamera || o.userData?.isOverlay) { stats.warnings.push('skipped ' + o.type + ' ' + o.name); return; }
    const mid = id(); modelId.set(o, mid);
    const kind = o.isMesh ? 'Mesh' : o.isBone ? 'LimbNode' : 'Null';
    const name = clean(o.name, kind + '_' + mid);
    byName.set(THREE.PropertyBinding.sanitizeNodeName(o.name || ''), o);
    euler.setFromQuaternion(o.quaternion, 'ZYX');
    objects.push(N('Model', [P.L(mid), P.S(name + SEP + 'Model'), P.S(kind)], [
      N('Version', [P.I(232)]),
      p70([pEnum('InheritType', 1), pInt('DefaultAttributeIndex', 0),
        pVec('Lcl Translation', 'Lcl Translation', o.position.toArray()),
        pVec('Lcl Rotation', 'Lcl Rotation', [euler.x * D, euler.y * D, euler.z * D]),
        pVec('Lcl Scaling', 'Lcl Scaling', o.scale.toArray())]),
      N('Shading', [P.C(true)]), N('Culling', [P.S('CullingOff')]),
    ]));
    count('Model'); stats.models++;
    OO(mid, parentId);
    if (kind !== 'Mesh') {
      const aid = id();
      objects.push(N('NodeAttribute', [P.L(aid), P.S(name + SEP + 'NodeAttribute'), P.S(kind === 'LimbNode' ? 'LimbNode' : 'Null')], [
        ...(kind === 'LimbNode' ? [p70([pDouble('Size', 10)])] : []), N('TypeFlags', [P.S(kind === 'LimbNode' ? 'Skeleton' : 'Null')])]));
      count('NodeAttribute'); OO(aid, mid);
      if (o.isBone) stats.bones++;
    }
    for (const c of o.children) visit(c, mid);
  };
  visit(root, 0);

  // ---- materials and textures ----
  const matId = new Map(), texId = new Map(), usedNames = new Set();
  async function textureFor(tex) {
    if (texId.has(tex)) return texId.get(tex);
    const tid = id(), vid = id();
    let stem = clean(tex.name || ('texture_' + tid), 'tex').replace(/\.[a-z]+$/i, '');
    if (usedNames.has(stem)) stem += '_' + tid;
    usedNames.add(stem);
    const fname = stem + '.png';
    const bytes = embed ? await imageBytes(tex, maxTex) : null;
    objects.push(N('Video', [P.L(vid), P.S(fname + SEP + 'Video'), P.S('Clip')], [
      N('Type', [P.S('Clip')]), p70([pStr('Path', fname)]), N('UseMipMap', [P.I(0)]),
      N('Filename', [P.S(fname)]), N('RelativeFilename', [P.S(fname)]), ...(bytes ? [N('Content', [P.R(bytes)])] : [])]));
    objects.push(N('Texture', [P.L(tid), P.S(fname + SEP + 'Texture'), P.S('')], [
      N('Type', [P.S('TextureVideoClip')]), N('Version', [P.I(202)]), N('TextureName', [P.S(fname + SEP + 'Texture')]),
      p70([pEnum('WrapModeU', tex.wrapS === THREE.ClampToEdgeWrapping ? 1 : 0), pEnum('WrapModeV', tex.wrapT === THREE.ClampToEdgeWrapping ? 1 : 0)]),
      N('Media', [P.S(fname + SEP + 'Video')]), N('FileName', [P.S(fname)]), N('RelativeFilename', [P.S(fname)]),
      N('ModelUVTranslation', [P.D(0), P.D(0)]), N('ModelUVScaling', [P.D(1), P.D(1)]), N('Texture_Alpha_Source', [P.S('None')]),
      N('Cropping', [P.I(0), P.I(0), P.I(0), P.I(0)])]));
    count('Video'); count('Texture'); stats.textures++;
    OO(vid, tid);
    texId.set(tex, tid);
    return tid;
  }
  async function materialFor(m) {
    if (matId.has(m)) return matId.get(m);
    const mid = id();
    const col = m.color || new THREE.Color(1, 1, 1), em = m.emissive || new THREE.Color(0, 0, 0);
    const shin = m.shininess ?? Math.max(2, (1 - (m.roughness ?? 0.6)) * 100);
    objects.push(N('Material', [P.L(mid), P.S(clean(m.name, 'Material_' + mid) + SEP + 'Material'), P.S('')], [
      N('Version', [P.I(102)]), N('ShadingModel', [P.S('phong')]), N('MultiLayer', [P.I(0)]),
      p70([pColor('DiffuseColor', col), pNumA('DiffuseFactor', 1), pColor('EmissiveColor', em), pNumA('EmissiveFactor', 1),
        pColor('SpecularColor', m.specular || new THREE.Color(0.2, 0.2, 0.2)), pNumA('Shininess', shin), pNumA('ShininessExponent', shin),
        pNumA('Opacity', m.opacity ?? 1), pNumA('TransparencyFactor', 1 - (m.opacity ?? 1))])]));
    count('Material'); stats.materials++;
    matId.set(m, mid);
    if (m.map) OP(await textureFor(m.map), mid, 'DiffuseColor');
    if (m.normalMap) OP(await textureFor(m.normalMap), mid, 'NormalMap');
    if (m.emissiveMap) OP(await textureFor(m.emissiveMap), mid, 'EmissiveColor');
    return mid;
  }

  // ---- geometry, skins ----
  const posePairs = [];
  for (const [o, mid] of modelId) {
    if (!o.isMesh) continue;
    let g = o.geometry;
    if (!g?.attributes?.position) continue;
    if (!g.attributes.normal) { g = g.clone(); g.computeVertexNormals(); }
    const pos = g.attributes.position, nrm = g.attributes.normal, uv = g.attributes.uv;
    const idx = g.index ? g.index.array : Uint32Array.from({ length: pos.count }, (_, i) => i);
    const triCount = Math.floor(idx.length / 3);
    const verts = new Float64Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { verts[i * 3] = pos.getX(i); verts[i * 3 + 1] = pos.getY(i); verts[i * 3 + 2] = pos.getZ(i); }
    const pvi = new Int32Array(triCount * 3), normals = new Float64Array(triCount * 9);
    for (let t = 0; t < triCount; t++) for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k], c = t * 3 + k;
      pvi[c] = k === 2 ? ~v : v;
      normals[c * 3] = nrm.getX(v); normals[c * 3 + 1] = nrm.getY(v); normals[c * 3 + 2] = nrm.getZ(v);
    }
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const polyMat = new Int32Array(triCount);
    if (Array.isArray(o.material) && g.groups.length) for (const gr of g.groups) for (let t = Math.floor(gr.start / 3); t < Math.min(triCount, Math.floor((gr.start + gr.count) / 3)); t++) polyMat[t] = gr.materialIndex || 0;
    const layers = [N('LayerElement', [], [N('Type', [P.S('LayerElementNormal')]), N('TypedIndex', [P.I(0)])]),
      N('LayerElement', [], [N('Type', [P.S('LayerElementMaterial')]), N('TypedIndex', [P.I(0)])])];
    const gid = id();
    const kids = [
      N('Vertices', [P.ad(verts)]), N('PolygonVertexIndex', [P.ai(pvi)]), N('GeometryVersion', [P.I(124)]),
      N('LayerElementNormal', [P.I(0)], [N('Version', [P.I(102)]), N('Name', [P.S('')]), N('MappingInformationType', [P.S('ByPolygonVertex')]),
        N('ReferenceInformationType', [P.S('Direct')]), N('Normals', [P.ad(normals)])]),
    ];
    if (uv) {
      const uvs = new Float64Array(uv.count * 2);
      for (let i = 0; i < uv.count; i++) { uvs[i * 2] = uv.getX(i); uvs[i * 2 + 1] = uv.getY(i); }
      const uvi = new Int32Array(triCount * 3); for (let c = 0; c < uvi.length; c++) uvi[c] = idx[c];
      kids.push(N('LayerElementUV', [P.I(0)], [N('Version', [P.I(101)]), N('Name', [P.S('UVMap')]), N('MappingInformationType', [P.S('ByPolygonVertex')]),
        N('ReferenceInformationType', [P.S('IndexToDirect')]), N('UV', [P.ad(uvs)]), N('UVIndex', [P.ai(uvi)])]));
      layers.push(N('LayerElement', [], [N('Type', [P.S('LayerElementUV')]), N('TypedIndex', [P.I(0)])]));
    }
    const allSame = mats.length < 2;
    kids.push(N('LayerElementMaterial', [P.I(0)], [N('Version', [P.I(101)]), N('Name', [P.S('')]),
      N('MappingInformationType', [P.S(allSame ? 'AllSame' : 'ByPolygon')]), N('ReferenceInformationType', [P.S('IndexToDirect')]),
      N('Materials', [P.ai(allSame ? [0] : polyMat)])]));
    kids.push(N('Layer', [P.I(0)], [N('Version', [P.I(100)]), ...layers]));
    objects.push(N('Geometry', [P.L(gid), P.S(clean(o.name, 'Mesh') + SEP + 'Geometry'), P.S('Mesh')], kids));
    count('Geometry'); stats.meshes++; stats.triangles += triCount;
    OO(gid, mid);
    for (const m of mats) if (m) OO(await materialFor(m), mid);

    if (o.isSkinnedMesh && o.skeleton) {
      const sk = o.skeleton, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
      const meshW = rel(o);
      const bindInv = new THREE.Matrix4().copy(o.bindMatrix).invert();
      const skinId = id();
      objects.push(N('Deformer', [P.L(skinId), P.S(clean(o.name, 'Mesh') + SEP + 'Deformer'), P.S('Skin')], [N('Version', [P.I(101)]), N('Link_DeformAcuracy', [P.D(50)])]));
      count('Deformer'); stats.skins++;
      OO(skinId, gid);
      posePairs.push([mid, meshW]);
      const per = sk.bones.map(() => ({ idx: [], w: [] }));
      if (si && sw) for (let v = 0; v < si.count; v++) for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k); if (w <= 0) continue;
        const b = si.getComponent(v, k); if (per[b]) { per[b].idx.push(v); per[b].w.push(w); }
      }
      sk.bones.forEach((bone, bi) => {
        const bmid = modelId.get(bone);
        if (!bmid) { stats.warnings.push('bone outside export root: ' + bone.name); return; }
        const link = new THREE.Matrix4().multiplyMatrices(meshW, bindInv).multiply(new THREE.Matrix4().copy(sk.boneInverses[bi]).invert());
        const xf = new THREE.Matrix4().multiplyMatrices(sk.boneInverses[bi], o.bindMatrix);
        const cid = id();
        objects.push(N('Deformer', [P.L(cid), P.S(clean(bone.name, 'Bone') + SEP + 'SubDeformer'), P.S('Cluster')], [
          N('Version', [P.I(100)]), N('UserData', [P.S(''), P.S('')]), N('Indexes', [P.ai(per[bi].idx)]), N('Weights', [P.ad(per[bi].w)]),
          N('Transform', [P.ad(xf.elements)]), N('TransformLink', [P.ad(link.elements)])]));
        count('Deformer'); stats.clusters++;
        OO(cid, skinId); OO(bmid, cid);
        posePairs.push([bmid, link]);
      });
    }
  }
  if (posePairs.length) {
    const seen = new Set(), rows = [];
    for (const [nid, m] of posePairs) { if (seen.has(nid)) continue; seen.add(nid); rows.push(N('PoseNode', [], [N('Node', [P.L(nid)]), N('Matrix', [P.ad(m.elements)])])); }
    objects.push(N('Pose', [P.L(id()), P.S('BindPose' + SEP + 'Pose'), P.S('BindPose')], [N('Type', [P.S('BindPose')]), N('Version', [P.I(100)]), N('NbPoseNodes', [P.I(rows.length)]), ...rows]));
    count('Pose');
  }

  // ---- animation ----
  let maxStop = 0;
  for (const clip of animations) {
    const sid = id(), lid = id(), stop = ticks(clip.duration);
    maxStop = Math.max(maxStop, stop);
    objects.push(N('AnimationStack', [P.L(sid), P.S(clean(clip.name, 'Take') + SEP + 'AnimStack'), P.S('')], [p70([pTime('LocalStart', 0), pTime('LocalStop', stop), pTime('ReferenceStart', 0), pTime('ReferenceStop', stop)])]));
    objects.push(N('AnimationLayer', [P.L(lid), P.S('BaseLayer' + SEP + 'AnimLayer'), P.S('')]));
    count('AnimationStack'); count('AnimationLayer'); OO(lid, sid); stats.clips++;
    for (const track of clip.tracks) {
      const parsed = THREE.PropertyBinding.parseTrackName(track.name);
      const target = byName.get(parsed.nodeName) || (parsed.nodeName === root.name ? root : null);
      const tmid = target && modelId.get(target);
      if (!tmid) { stats.warnings.push('no node for track ' + track.name); continue; }
      const prop = parsed.propertyName;
      const times = track.times, vals = track.values, n = times.length;
      let curves;
      if (prop === 'quaternion') {
        const q = new THREE.Quaternion(), e = new THREE.Euler(), xs = [], ys = [], zs = [];
        for (let i = 0; i < n; i++) {
          q.fromArray(vals, i * 4); e.setFromQuaternion(q, 'ZYX');
          let x = e.x * D, y = e.y * D, z = e.z * D;
          if (i) { x = unwrap(x, xs[i - 1]); y = unwrap(y, ys[i - 1]); z = unwrap(z, zs[i - 1]); }
          xs.push(x); ys.push(y); zs.push(z);
        }
        curves = ['Lcl Rotation', 'R', [xs, ys, zs]];
      } else if (prop === 'position' || prop === 'scale') {
        const c = [[], [], []]; for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k].push(vals[i * 3 + k]);
        curves = [prop === 'position' ? 'Lcl Translation' : 'Lcl Scaling', prop === 'position' ? 'T' : 'S', c];
      } else { stats.warnings.push('track type not exported: ' + track.name); continue; }
      const [fbxProp, short, xyz] = curves;
      const cnid = id();
      objects.push(N('AnimationCurveNode', [P.L(cnid), P.S(short + SEP + 'AnimCurveNode'), P.S('')], [p70([pNumA('d|X', xyz[0][0]), pNumA('d|Y', xyz[1][0]), pNumA('d|Z', xyz[2][0])])]));
      count('AnimationCurveNode'); OO(cnid, lid); OP(cnid, tmid, fbxProp);
      const keyTimes = Array.from(times, (t) => ticks(t));
      ['d|X', 'd|Y', 'd|Z'].forEach((ch, k) => {
        const cid = id();
        objects.push(N('AnimationCurve', [P.L(cid), P.S(SEP + 'AnimCurve'), P.S('')], [
          N('Default', [P.D(xyz[k][0])]), N('KeyVer', [P.I(4009)]), N('KeyTime', [P.al(keyTimes)]), N('KeyValueFloat', [P.af(xyz[k])]),
          N('KeyAttrFlags', [P.ai([0x00000004])]), N('KeyAttrDataFloat', [P.af([0, 0, 0, 0])]), N('KeyAttrRefCount', [P.ai([n])])]));
        count('AnimationCurve'); stats.curves++; OP(cid, cnid, ch);
      });
    }
  }

  // ---- document ----
  const now = new Date();
  const total = Object.values(counts).reduce((a, b) => a + b, 0) + 1;
  const defs = N('Definitions', [], [N('Version', [P.I(100)]), N('Count', [P.I(total)]),
    N('ObjectType', [P.S('GlobalSettings')], [N('Count', [P.I(1)])]),
    ...Object.entries(counts).map(([k, v]) => N('ObjectType', [P.S(k)], [N('Count', [P.I(v)])]))]);
  const top = [
    N('FBXHeaderExtension', [], [N('FBXHeaderVersion', [P.I(1003)]), N('FBXVersion', [P.I(7400)]), N('EncryptionType', [P.I(0)]),
      N('CreationTimeStamp', [], [N('Version', [P.I(1000)]), N('Year', [P.I(now.getFullYear())]), N('Month', [P.I(now.getMonth() + 1)]), N('Day', [P.I(now.getDate())]),
        N('Hour', [P.I(now.getHours())]), N('Minute', [P.I(now.getMinutes())]), N('Second', [P.I(now.getSeconds())]), N('Millisecond', [P.I(0)])]),
      N('Creator', [P.S(opts.creator || 'Ethri MeshForge FBX exporter')])]),
    N('FileId', [P.R(crypto.getRandomValues(new Uint8Array(16)))]),
    N('CreationTime', [P.S(now.toISOString().replace('T', ' ').slice(0, 23).replace('.', ':'))]),
    N('Creator', [P.S(opts.creator || 'Ethri MeshForge FBX exporter')]),
    N('GlobalSettings', [], [N('Version', [P.I(1000)]), p70([pInt('UpAxis', 1), pInt('UpAxisSign', 1), pInt('FrontAxis', 2), pInt('FrontAxisSign', 1),
      pInt('CoordAxis', 0), pInt('CoordAxisSign', 1), pInt('OriginalUpAxis', 1), pInt('OriginalUpAxisSign', 1),
      pDouble('UnitScaleFactor', opts.unitScaleCm ?? 100), pDouble('OriginalUnitScaleFactor', opts.unitScaleCm ?? 100),
      pEnum('TimeMode', 6), pTime('TimeSpanStart', 0), pTime('TimeSpanStop', maxStop || TICKS_PER_SECOND), pDouble('CustomFrameRate', 30)])]),
    N('Documents', [], [N('Count', [P.I(1)]), N('Document', [P.L(id()), P.S(''), P.S('Scene')], [p70([]), N('RootNode', [P.L(0)])])]),
    N('References', []),
    defs,
    N('Objects', [], objects),
    N('Connections', [], conns),
    N('Takes', [], [N('Current', [P.S(animations[0] ? clean(animations[0].name, 'Take') : '')])]),
  ];
  const bytes = serialize(top);
  stats.bytes = bytes.byteLength;
  return { bytes, stats };
}

function unwrap(a, prev) { while (a - prev > 180) a -= 360; while (a - prev < -180) a += 360; return a; }

/** What the exporter writes, for the UI and docs. */
export const FBX_EXPORT_SUPPORT = {
  writes: ['node hierarchy (Null, Mesh, LimbNode) with local translation / rotation / scale', 'triangle meshes with per-corner normals and UV set 0',
    'multi-material meshes (ByPolygon material index)', 'Phong materials: diffuse, emissive, specular, shininess, opacity',
    'embedded PNG textures for diffuse, normal and emissive maps', 'skinning: Skin + Cluster per bone, weights, bind matrices, BindPose',
    'animation clips as AnimStacks with linear T / R (Euler XYZ degrees) / S curves'],
  missing: ['morph targets / blend shapes', 'vertex colours', 'second UV set', 'cameras and lights', 'PBR (roughness / metalness) maps', 'constraints and custom properties', 'ASCII FBX output'],
};
