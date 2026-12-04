// Dynamic materials: procedural programs with no textures. Original MIT code.
// The face program is a port of the owner's image-free GLSL face into MeshForge uniforms.
// The mask is GLSL. It is never evaluated as JavaScript.

import { normalizeColor } from './progmat.js';

export const FACE_MATERIAL_NAME = 'Bot-face_Dynamic_Mat';
export const EXPRESSIONS = ['blank', 'smile', 'confused', 'error', 'oh'];

const PROGRAMS = Object.create(null);

export function listPrograms() {
  return Object.keys(PROGRAMS).map((id) => ({
    id,
    name: PROGRAMS[id].name,
    expressions: PROGRAMS[id].expressions.slice(),
    builtin: !!PROGRAMS[id].builtin,
  }));
}

export function getProgram(id) {
  return PROGRAMS[id] || null;
}

export function registerDynamicProgram(spec = {}) {
  const id = String(spec.id || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{0,24}$/.test(id)) return { ok: false, error: 'Program id must be a short name' };
  if (PROGRAMS[id]?.builtin) return { ok: false, error: 'That program is built in' };
  const mask = String(spec.mask || '');
  if (!mask.trim() || mask.length > 8000) return { ok: false, error: 'A program needs a GLSL mask' };
  if (/sampler2D|samplerCube|texture2D|texture\s*\(|eval\s*\(|document\.|localStorage/i.test(mask)) {
    return { ok: false, error: 'Dynamic programs are procedural. Textures and scripts are not allowed.' };
  }
  if (/\bmain\s*\(/.test(mask)) return { ok: false, error: 'The mask is inserted into main. Do not declare main.' };
  const expressions = Array.isArray(spec.expressions) && spec.expressions.length
    ? spec.expressions.map((name) => String(name).trim().toLowerCase()).filter(Boolean).slice(0, 12)
    : EXPRESSIONS.slice();
  PROGRAMS[id] = {
    id,
    name: String(spec.name || id).slice(0, 48),
    expressions,
    mask,
    builtin: false,
  };
  return { ok: true, id };
}

function builtin(id, name, expressions, mask, preamble) {
  PROGRAMS[id] = { id, name, expressions, mask, preamble: preamble || '', builtin: true };
}

// Face mask. p is centred, +Y is up, and circles in p are round when uAspect matches the panel.
const FACE_MASK = `
float mfSdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
float mfLine(float dist, float width) {
  return 1.0 - smoothstep(width, width + fwidth(dist), dist);
}
float mfCurve(vec2 p, int kind) {
  float halfWidth = 0.235;
  float x = clamp(p.x, -halfWidth, halfWidth);
  float t = x / halfWidth;
  float curveY;
  if (kind == 1) {
    curveY = -0.205 - 0.075 * (1.0 - t * t);
  } else if (kind == 2) {
    curveY = -0.235 + 0.035 * sin(t * 4.2);
  } else if (kind == 3) {
    curveY = -0.285 + 0.075 * (1.0 - t * t);
  } else {
    curveY = -0.245;
  }
  float d = length(vec2(p.x - x, p.y - curveY));
  float ends = step(abs(p.x), halfWidth);
  return mfLine(d, 0.010) * ends;
}
float mfDrawFace(vec2 p) {
  float face = 0.0;
  int expr = int(uExpression + 0.5);
  vec2 leftEye = p - vec2(-0.175, 0.115);
  vec2 rightEye = p - vec2(0.175, 0.115);
  if (expr == 3) {
    float leftX = min(mfSdSegment(leftEye, vec2(-0.040, -0.040), vec2(0.040, 0.040)),
                      mfSdSegment(leftEye, vec2(-0.040, 0.040), vec2(0.040, -0.040)));
    float rightX = min(mfSdSegment(rightEye, vec2(-0.040, -0.040), vec2(0.040, 0.040)),
                       mfSdSegment(rightEye, vec2(-0.040, 0.040), vec2(0.040, -0.040)));
    face = max(face, mfLine(leftX, 0.008));
    face = max(face, mfLine(rightX, 0.008));
  } else {
    float blink = 1.0;
    float blinkPulse = smoothstep(0.0, 0.06, abs(fract(uTime * 0.18) - 0.94));
    if (expr == 0) blink = mix(0.20, 1.0, blinkPulse);
    float eyeRadius = 0.045 * ((expr == 0) ? blink : 1.0);
    float e1 = length(leftEye) - eyeRadius;
    float e2 = length(rightEye) - eyeRadius;
    face = max(face, 1.0 - smoothstep(0.0, fwidth(e1), e1));
    face = max(face, 1.0 - smoothstep(0.0, fwidth(e2), e2));
  }
  if (expr == 2) {
    float brow = mfSdSegment(p, vec2(-0.225, 0.205), vec2(-0.125, 0.235));
    face = max(face, mfLine(brow, 0.008));
  }
  if (uTalking > 0.5) {
    float level = clamp(uSpeech, 0.0, 1.0);
    float pulse = 0.5 + 0.5 * sin(uTime * 11.0);
    float openY = 0.018 + (0.070 + 0.095 * level) * pulse;
    vec2 mouthP = (p - vec2(0.0, -0.245)) / vec2(0.052, openY);
    float d = (length(mouthP) - 1.0) * min(0.052, openY);
    face = max(face, 1.0 - smoothstep(0.0, fwidth(d), d));
  } else if (expr == 4) {
    vec2 q = (p - vec2(0.0, -0.245)) / vec2(0.043, 0.060);
    float ring = abs(length(q) - 1.0) * 0.043;
    face = max(face, mfLine(ring, 0.010));
  } else {
    face = max(face, mfCurve(p, expr));
  }
  return face;
}
`;

builtin('face', 'Face', EXPRESSIONS, 'mfMask = mfDrawFace(mfP);\n', FACE_MASK);

const FRAGMENT_HEAD = `uniform float uTime;
uniform float uExpression;
uniform float uTalking;
uniform float uSpeech;
uniform vec3 uFaceColor;
uniform vec3 uBackground;
uniform float uOffsetU;
uniform float uOffsetV;
uniform float uScaleU;
uniform float uScaleV;
uniform float uRotation;
uniform float uFlipU;
uniform float uFlipV;
uniform float uUvSource;
uniform float uAxis;
uniform vec3 uCenter;
uniform vec2 uSize;
uniform float uAspect;
varying vec2 vUv;
varying vec3 vObj;
vec2 mfAligned() {
  vec2 uv = vUv;
  if (uUvSource > 0.5) {
    vec3 q = vObj - uCenter;
    vec2 st = q.xy;
    if (uAxis < 0.5) st = q.yz;
    else if (uAxis < 1.5) st = q.xz;
    uv = st / max(abs(uSize), vec2(0.0001)) + vec2(0.5);
  }
  if (uFlipU > 0.5) uv.x = 1.0 - uv.x;
  if (uFlipV > 0.5) uv.y = 1.0 - uv.y;
  uv -= vec2(0.5);
  float ang = radians(uRotation);
  float cs = cos(ang);
  float sn = sin(ang);
  uv = vec2(uv.x * cs - uv.y * sn, uv.x * sn + uv.y * cs);
  uv.x *= max(uScaleU, 0.05);
  uv.y *= max(uScaleV, 0.05);
  uv += vec2(0.5);
  uv -= vec2(uOffsetU, uOffsetV);
  return uv;
}
void main() {
  vec2 uv = mfAligned();
  vec2 mfP = vec2((uv.x - 0.5) * max(uAspect, 0.05), uv.y - 0.5);
  float mfMask = 0.0;
`;

const FRAGMENT_TAIL = `
  mfMask = clamp(mfMask, 0.0, 1.0);
  gl_FragColor = vec4(mix(uBackground, uFaceColor, mfMask), 1.0);
}
`;

export function fragmentShader(programId, extraMask) {
  const prog = PROGRAMS[programId] || null;
  const mask = (prog && prog.mask) || extraMask || 'mfMask = 0.0;\n';
  const preamble = (prog && prog.preamble) || '';
  const head = FRAGMENT_HEAD.replace('void main() {', preamble + 'void main() {');
  return head + mask + FRAGMENT_TAIL;
}

export function defaultUv() {
  return {
    offsetU: 0,
    offsetV: 0,
    scaleU: 1,
    scaleV: 1,
    rotation: 0,
    flipU: false,
    flipV: true,
    source: 'uv',
    axis: 'z',
    center: [0, 0, 0],
    size: [1, 1],
    aspect: 1,
  };
}

export function defaultDynamic(over = {}) {
  const uv = { ...defaultUv(), ...(over.uv || {}) };
  const background = normalizeColor(over.background || over.backgroundColor || '#14181f');
  return {
    name: over.name || 'Dynamic Material',
    kind: 'dynamic',
    program: over.program || 'face',
    expression: 'blank',
    talking: false,
    speech: 0.45,
    faceColor: normalizeColor(over.faceColor || '#f4f7fb'),
    background,
    color: background,
    uv,
  };
}

function num(v, fallback) {
  const n = +v;
  return Number.isFinite(n) ? n : fallback;
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function bool(v) { return v === true || v === 1 || v === '1' || v === 'true'; }
function vec(v, n, fallback) {
  const src = Array.isArray(v) ? v : [];
  return Array.from({ length: n }, (_, i) => num(src[i], fallback[i] || 0));
}
function axisOf(v) {
  const s = String(v || 'z').toLowerCase();
  return s === 'x' || s === 'y' || s === 'z' ? s : null;
}

export function expressionIndex(name, programId = 'face') {
  const list = (PROGRAMS[programId] || PROGRAMS.face).expressions;
  return list.indexOf(String(name || '').trim().toLowerCase());
}

export function cleanUv(uv = {}) {
  const base = defaultUv();
  const axis = axisOf(uv.axis) || base.axis;
  const source = uv.source === 'object' ? 'object' : 'uv';
  const center = vec(uv.center, 3, base.center);
  const size = vec(uv.size, 2, base.size).map((v) => Math.max(Math.abs(v), 1e-4));
  return {
    offsetU: clamp(num(uv.offsetU, 0), -2, 2),
    offsetV: clamp(num(uv.offsetV, 0), -2, 2),
    scaleU: clamp(num(uv.scaleU, 1), 0.05, 8),
    scaleV: clamp(num(uv.scaleV, 1), 0.05, 8),
    rotation: clamp(num(uv.rotation, 0), -360, 360),
    flipU: bool(uv.flipU),
    flipV: uv.flipV === undefined ? true : bool(uv.flipV),
    source,
    axis,
    center,
    size,
    aspect: clamp(num(uv.aspect, 1), 0.05, 8),
  };
}

export function exportDynamic(def = {}) {
  const uv = cleanUv(def.uv || {});
  const background = normalizeColor(def.background || def.color || '#14181f');
  const program = PROGRAMS[def.program] ? def.program : 'face';
  const out = {
    id: def.id,
    name: String(def.name || 'Dynamic Material').slice(0, 48),
    kind: 'dynamic',
    program,
    expression: expressionIndex(def.expression, program) >= 0 ? String(def.expression).trim().toLowerCase() : 'blank',
    talking: bool(def.talking),
    speech: clamp(num(def.speech, 0.45), 0, 1),
    faceColor: normalizeColor(def.faceColor || '#f4f7fb'),
    background,
    color: background,
    uv,
  };
  if (!PROGRAMS[program]?.builtin && def.mask) out.mask = String(def.mask).slice(0, 8000);
  if (Array.isArray(def.expressions)) out.expressions = def.expressions.map((n) => String(n)).slice(0, 12);
  return out;
}

export function applyDynamicPatch(def, params = {}) {
  if (!def || def.kind !== 'dynamic') return { ok: false, error: 'No dynamic material' };
  const next = exportDynamic(def);
  const patch = params && typeof params === 'object' ? params : {};
  if (patch.program) {
    const id = String(patch.program);
    if (!PROGRAMS[id] && patch.mask) {
      const made = registerDynamicProgram({ id, name: patch.programName || id, mask: patch.mask, expressions: patch.expressions });
      if (!made.ok) return made;
    }
    if (!PROGRAMS[id]) return { ok: false, error: 'Unknown program ' + id };
    next.program = id;
    if (PROGRAMS[id] && !PROGRAMS[id].builtin) next.mask = PROGRAMS[id].mask;
  }
  if (patch.expression !== undefined) {
    const name = String(patch.expression).trim().toLowerCase();
    if (expressionIndex(name, next.program) < 0) return { ok: false, error: 'Unknown expression ' + name };
    next.expression = name;
  }
  if (patch.talking !== undefined) next.talking = bool(patch.talking);
  if (patch.speech !== undefined || patch.speechLevel !== undefined) {
    next.speech = clamp(num(patch.speech !== undefined ? patch.speech : patch.speechLevel, next.speech), 0, 1);
  }
  if (patch.faceColor !== undefined || patch.faceColour !== undefined) {
    next.faceColor = normalizeColor(patch.faceColor || patch.faceColour);
  }
  if (patch.background !== undefined || patch.backgroundColor !== undefined || patch.backgroundColour !== undefined) {
    next.background = normalizeColor(patch.background || patch.backgroundColor || patch.backgroundColour);
  }
  if (patch.name) next.name = String(patch.name).slice(0, 48);
  const uvPatch = { ...(patch.uv || {}) };
  for (const key of ['offsetU', 'offsetV', 'scaleU', 'scaleV', 'rotation', 'flipU', 'flipV', 'source', 'axis', 'center', 'size', 'aspect']) {
    if (patch[key] !== undefined) uvPatch[key] = patch[key];
  }
  if (Object.keys(uvPatch).length) {
    if (uvPatch.axis !== undefined && !axisOf(uvPatch.axis)) return { ok: false, error: 'Axis must be x, y, or z' };
    if (uvPatch.source !== undefined && uvPatch.source !== 'uv' && uvPatch.source !== 'object') {
      return { ok: false, error: 'UV source must be uv or object' };
    }
    next.uv = cleanUv({ ...next.uv, ...uvPatch });
  }
  next.color = next.background;
  const id = def.id;
  for (const key of Object.keys(def)) if (key !== 'id') delete def[key];
  Object.assign(def, next, { id });
  return { ok: true, material: exportDynamic(def) };
}

export function alignUv(uv, opts = {}) {
  const o = cleanUv({ ...defaultUv(), flipV: false, ...opts });
  let u = uv[0];
  let v = uv[1];
  if (o.flipU) u = 1 - u;
  if (o.flipV) v = 1 - v;
  u -= 0.5;
  v -= 0.5;
  const ang = o.rotation * Math.PI / 180;
  const cs = Math.cos(ang);
  const sn = Math.sin(ang);
  const ru = u * cs - v * sn;
  const rv = u * sn + v * cs;
  u = ru * o.scaleU;
  v = rv * o.scaleV;
  u += 0.5;
  v += 0.5;
  u -= o.offsetU;
  v -= o.offsetV;
  return [u, v];
}

export function projectObject(point, opts = {}) {
  const o = cleanUv(opts);
  const q = [point[0] - o.center[0], point[1] - o.center[1], point[2] - o.center[2]];
  let st;
  if (o.axis === 'x') st = [q[1], q[2]];
  else if (o.axis === 'y') st = [q[0], q[2]];
  else st = [q[0], q[1]];
  const raw = [st[0] / o.size[0] + 0.5, st[1] / o.size[1] + 0.5];
  return alignUv(raw, { ...o, source: 'uv' });
}

export function boundsOfSlot(positions, index, slots, slot) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  for (let t = 0; t < slots.length; t++) {
    if (slots[t] !== slot) continue;
    for (let k = 0; k < 3; k++) {
      const vi = index ? index[t * 3 + k] : t * 3 + k;
      for (let a = 0; a < 3; a++) {
        const v = positions[vi * 3 + a];
        if (!Number.isFinite(v)) continue;
        min[a] = Math.min(min[a], v);
        max[a] = Math.max(max[a], v);
      }
      n++;
    }
  }
  if (!n) return null;
  return {
    min,
    max,
    center: min.map((v, i) => (v + max[i]) / 2),
    size: min.map((v, i) => max[i] - v),
  };
}

export function axisFromSize(size) {
  const axes = ['x', 'y', 'z'];
  let best = 2;
  let thin = Infinity;
  for (let i = 0; i < 3; i++) if (size[i] < thin) { thin = size[i]; best = i; }
  return axes[best];
}

export function planarSize(size, axis) {
  if (axis === 'x') return [size[1], size[2]];
  if (axis === 'y') return [size[0], size[2]];
  return [size[0], size[1]];
}

export function uvFromBounds(bounds) {
  const uv = defaultUv();
  if (!bounds) return uv;
  const axis = axisFromSize(bounds.size);
  const size = planarSize(bounds.size, axis);
  uv.axis = axis;
  uv.center = bounds.center.slice();
  uv.size = [Math.max(size[0], 1e-4), Math.max(size[1], 1e-4)];
  uv.aspect = uv.size[1] > 1e-6 ? clamp(uv.size[0] / uv.size[1], 0.05, 8) : 1;
  uv.source = 'uv';
  uv.flipV = true;
  return uv;
}

export function importSlotPlan(materials) {
  return (materials || []).map((entry) => {
    const name = typeof entry === 'string' ? entry : (entry?.name || '');
    const saved = entry && typeof entry === 'object' ? entry.saved : null;
    return {
      name,
      dynamic: saved?.kind === 'dynamic' || name === FACE_MATERIAL_NAME,
      keep: !(saved?.kind === 'dynamic' || name === FACE_MATERIAL_NAME),
    };
  });
}

export function dynamicNotice(def, action) {
  const row = exportDynamic(def);
  return {
    kind: 'dynamic',
    action,
    id: row.id,
    name: row.name,
    program: row.program,
    expression: row.expression,
    talking: row.talking,
    speech: row.speech,
    faceColor: row.faceColor,
    background: row.background,
  };
}

function snapshot(def) {
  return JSON.parse(JSON.stringify(exportDynamic(def)));
}

export function createDynamicActions(deps) {
  const mats = deps.mats;
  function meshFrom(node) {
    if (!node) return null;
    if (node.isMesh && !node.userData?.isOverlay) {
      const slots = node.userData?.mf?.slots || [];
      if (slots.some((id) => mats.byId(id)?.kind === 'dynamic')) return node;
    }
    let found = null;
    node.traverse?.((o) => {
      if (found || !o.isMesh || o.userData?.isOverlay) return;
      const slots = o.userData?.mf?.slots || [];
      if (slots.some((id) => mats.byId(id)?.kind === 'dynamic')) found = o;
    });
    if (found) return found;
    return node.isMesh && !node.userData?.isOverlay ? node : null;
  }
  function byName(name) {
    return mats.byId(name) || mats.lib.find((m) => m.name === name) || null;
  }
  function onlyDynamic() {
    const rows = mats.lib.filter((m) => m.kind === 'dynamic');
    return rows.length === 1 ? rows[0] : null;
  }
  function resolve(target) {
    const wanted = target == null || target === '' ? '' : String(target);
    if (wanted) {
      const direct = byName(wanted);
      if (direct?.kind === 'dynamic') return { ok: true, def: direct, mesh: null };
    }
    const node = (wanted && deps.findMesh?.(wanted)) || (!wanted ? deps.selected?.() : null);
    const mesh = meshFrom(node);
    if (mesh) {
      const slots = mesh.userData?.mf?.slots || [];
      const index = slots.findIndex((id) => mats.byId(id)?.kind === 'dynamic');
      if (index >= 0) return { ok: true, def: mats.byId(slots[index]), mesh, slot: index };
      if (wanted) return { ok: true, def: null, mesh, slot: mesh.userData?.mf?.active || 0, missing: true };
    }
    if (!wanted) {
      const only = onlyDynamic();
      if (only) return { ok: true, def: only, mesh: null };
    }
    return { ok: false, error: wanted ? 'No dynamic material or object matches ' + wanted : 'No dynamic material is selected' };
  }
  function announce(def, action) {
    const body = dynamicNotice(def, action);
    deps.bus?.emit?.('ai:material', body);
    return body;
  }
  function write(def, params) {
    if (mats.patchDynamic) return mats.patchDynamic(def.id, params);
    const applied = applyDynamicPatch(def, params);
    if (applied.ok) deps.touch?.(def);
    return applied;
  }
  return {
    listExpressions() {
      return { ok: true, expressions: EXPRESSIONS.slice(), programs: listPrograms() };
    },
    setExpression(target, name) {
      const hit = resolve(target);
      if (!hit.ok) return hit;
      if (!hit.def) return { ok: false, error: 'That object has no dynamic material' };
      const applied = write(hit.def, { expression: name, talking: false });
      if (!applied.ok) return applied;
      const body = announce(hit.def, 'expression');
      return { ok: true, id: hit.def.id, expression: body.expression, name: hit.def.name };
    },
    setDynamicMaterial(target, params = {}) {
      const hit = resolve(target);
      if (!hit.ok) return hit;
      let def = hit.def;
      let created = false;
      if (!def) {
        const seeded = defaultDynamic({ name: 'Dynamic Material' });
        const made = mats.create(seeded);
        def = mats.byId(made.id);
        created = true;
        if (hit.mesh && mats.setSlotMaterial) mats.setSlotMaterial(hit.mesh, hit.slot || 0, def.id);
        else if (hit.mesh && mats.assignObject) mats.assignObject(hit.mesh, def.id);
      }
      const applied = write(def, params || {});
      if (!applied.ok) return applied;
      const body = announce(def, created ? 'create' : 'update');
      return { ok: true, id: def.id, name: def.name, created, expression: body.expression, material: snapshot(def) };
    },
  };
}
