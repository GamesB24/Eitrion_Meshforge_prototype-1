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

// Face mask: the owner's updated procedural pixelated LED-matrix face (54x36 grid, 3.6x larger eyes).
// Ported from "facial expression trial.py" FRAGMENT_SHADER. p is centred, +Y is up.
const FACE_MASK = `
const float TWO_PI = 6.28318530718;
const float EYE_RADIUS = 0.162;      // ~3.6x larger than the original 0.045 dot
const float EYE_X_OFFSET = 0.275;
const float EYE_Y = 0.115;
const float ERROR_X_ARM = 0.138;
const float ERROR_X_HALF_WIDTH = 0.030;

float mfSdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 1e-6);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}
float curveY(int kind, float t) {
  if (kind == 1) {          // welcoming U-shaped smile
    return -0.235 - 0.085 * (1.0 - t * t);
  } else if (kind == 2) {   // uneven, uncertain wavy mouth
    return -0.275 + 0.040 * sin(t * 4.2);
  } else if (kind == 3) {   // error frown
    return -0.320 + 0.085 * (1.0 - t * t);
  }
  return -0.285;            // calm straight mouth
}
vec2 mouthPoint(int expr, float theta) {
  if (expr == 4) {          // Surprised O mouth scaled for larger eyes
    return vec2(-0.068 * cos(theta), -0.275 + 0.085 * sin(theta));
  }
  float t = -cos(theta);
  return vec2(0.255 * t, curveY(expr, t));
}
vec2 blendedMouthPoint(float theta, float openY) {
  vec2 pFrom = mouthPoint(uFromExpression, theta);
  vec2 pTo = mouthPoint(uToExpression, theta);
  vec2 baseP = mix(pFrom, pTo, clamp(uTransition, 0.0, 1.0));
  if (uTalkBlend > 0.001) {
    vec2 talkP = vec2(-0.082 * cos(theta), -0.275 + openY * sin(theta));
    baseP = mix(baseP, talkP, uTalkBlend);
  }
  return baseP;
}
// Kept so the face program still exposes its procedural mask entry point.
float mfDrawFace(vec2 p) {
  return 0.0;
}
vec3 mfLedFace(vec2 sUv) {
  // Pixelated LED matrix coordinate quantization
  vec2 grid = max(uPixelGrid, vec2(1.0));
  vec2 cellIndex = floor(sUv * grid);
  vec2 cellCenterUV = (cellIndex + 0.5) / grid;
  vec2 cellLocal = fract(sUv * grid);

  float aspect = uAspectLed;
  vec2 p = vec2((cellCenterUV.x - 0.5) * aspect, cellCenterUV.y - 0.5);
  float texelSize = 1.0 / grid.y;
  float aa = texelSize * 0.55;

  float face = 0.0;

  // 1. Enlarged pixelated eyes (~3.6x original radius) with vertical squash blink
  float blinkPhase = fract(uTime * 0.18);
  float blinkPulse = smoothstep(0.0, 0.055, abs(blinkPhase - 0.94));
  float blinkY = 1.0 - uIdleBlend * (1.0 - mix(0.14, 1.0, blinkPulse));

  float ohScale = 1.0 + 0.07 * uOhBlend;
  vec2 leftCenter = vec2(-EYE_X_OFFSET, EYE_Y + 0.014 * uBrowBlend);
  vec2 rightCenter = vec2(EYE_X_OFFSET, EYE_Y - 0.008 * uBrowBlend);
  float leftAsym = 1.0 + 0.04 * uBrowBlend;
  float rightAsym = 1.0 - 0.04 * uBrowBlend;

  float dotStrength = 1.0 - smoothstep(0.0, 0.65, uErrorBlend);
  float xStrength = smoothstep(0.25, 1.0, uErrorBlend);

  if (dotStrength > 0.01) {
    float scale = (0.30 + 0.70 * dotStrength) * ohScale;
    vec2 lRad = vec2(EYE_RADIUS * scale * leftAsym,
                     max(texelSize * 0.65, EYE_RADIUS * scale * leftAsym * blinkY));
    vec2 rRad = vec2(EYE_RADIUS * scale * rightAsym,
                     max(texelSize * 0.65, EYE_RADIUS * scale * rightAsym * blinkY));
    float d1 = (length((p - leftCenter) / lRad) - 1.0) * min(lRad.x, lRad.y);
    float d2 = (length((p - rightCenter) / rRad) - 1.0) * min(rRad.x, rRad.y);
    face = max(face, (1.0 - smoothstep(0.0, aa, d1)) * dotStrength);
    face = max(face, (1.0 - smoothstep(0.0, aa, d2)) * dotStrength);
  }

  if (xStrength > 0.01) {
    float arm = ERROR_X_ARM * xStrength;
    vec2 lp = p - leftCenter;
    vec2 rp = p - rightCenter;
    float leftX = min(
      mfSdSegment(lp, vec2(-arm, -arm), vec2(arm, arm)),
      mfSdSegment(lp, vec2(-arm, arm), vec2(arm, -arm))
    );
    float rightX = min(
      mfSdSegment(rp, vec2(-arm, -arm), vec2(arm, arm)),
      mfSdSegment(rp, vec2(-arm, arm), vec2(arm, -arm))
    );
    face = max(face, (1.0 - smoothstep(ERROR_X_HALF_WIDTH, ERROR_X_HALF_WIDTH + aa, leftX)) * xStrength);
    face = max(face, (1.0 - smoothstep(ERROR_X_HALF_WIDTH, ERROR_X_HALF_WIDTH + aa, rightX)) * xStrength);
  }

  // 2. Raised pixelated eyebrow for Confused
  if (uBrowBlend > 0.01) {
    vec2 mid = vec2(-EYE_X_OFFSET, 0.345 - 0.025 * (1.0 - uBrowBlend));
    vec2 halfSpan = vec2(0.130, 0.032) * uBrowBlend;
    float browD = mfSdSegment(p, mid - halfSpan, mid + halfSpan);
    face = max(face, (1.0 - smoothstep(0.022, 0.022 + aa, browD)) * uBrowBlend);
  }

  // 3. Unified morphing mouth (Curves <-> Oh Ring <-> Pulsing Talking Oval)
  float level = clamp(uSpeech, 0.0, 1.0);
  float pulse = 0.5 + 0.5 * sin(uTime * 11.0);
  float openY = 0.024 + (0.072 + 0.095 * level) * pulse;

  const int MOUTH_SEGS = 28;
  float minMouthD = 10.0;
  vec2 prevPt = blendedMouthPoint(0.0, openY);
  for (int i = 1; i <= MOUTH_SEGS; i++) {
    float theta = TWO_PI * float(i) / float(MOUTH_SEGS);
    vec2 currPt = blendedMouthPoint(theta, openY);
    minMouthD = min(minMouthD, mfSdSegment(p, prevPt, currPt));
    prevPt = currPt;
  }

  float strokeHW = mix(0.022, 0.014, uTalkBlend);
  face = max(face, 1.0 - smoothstep(strokeHW, strokeHW + aa, minMouthD));

  // Smooth interior fill when talking
  if (uTalkBlend > 0.02) {
    vec2 talkRad = vec2(0.082, max(texelSize * 0.5, openY));
    float dTalk = (length((p - vec2(0.0, -0.275)) / talkRad) - 1.0) * min(talkRad.x, talkRad.y);
    face = max(face, (1.0 - smoothstep(0.0, aa, dTalk)) * uTalkBlend);
  }

  // Quantize LED intensity & add subtle dark pixel-matrix bezel spacing
  float quantized = floor(clamp(face, 0.0, 1.0) * 10.0 + 0.5) / 10.0;
  vec3 unlitLed = vec3(0.043, 0.051, 0.071);
  vec3 litLed = vec3(0.961, 0.973, 0.988);
  vec3 pixelColor = mix(unlitLed, litLed, quantized);

  float pad = 0.12;
  float inCell = step(pad, cellLocal.x) * step(cellLocal.x, 1.0 - pad)
               * step(pad, cellLocal.y) * step(cellLocal.y, 1.0 - pad);
  vec3 bezel = vec3(0.020, 0.024, 0.032);
  return mix(bezel, pixelColor, inCell);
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
uniform int uFromExpression;
uniform int uToExpression;
uniform float uTransition;
uniform float uErrorBlend;
uniform float uBrowBlend;
uniform float uIdleBlend;
uniform float uOhBlend;
uniform float uTalkBlend;
uniform vec2 uPixelGrid;
uniform float uAspectLed;
uniform vec4 uUvBounds;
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

const LED_TAIL = `
  // Fit the face slot's real UV island (uUvBounds = minU, minV, maxU, maxV) onto the 0..1 LED screen.
  vec2 ledUv = (vUv - uUvBounds.xy) / max(uUvBounds.zw - uUvBounds.xy, vec2(1e-5));
  if (uFlipU > 0.5) ledUv.x = 1.0 - ledUv.x;
  if (uFlipV > 0.5) ledUv.y = 1.0 - ledUv.y;
  mfMask = mfDrawFace(mfP);
  gl_FragColor = vec4(mfLedFace(ledUv), 1.0);
}
`;

export function fragmentShader(programId, extraMask) {
  const prog = PROGRAMS[programId] || null;
  const mask = (prog && prog.mask) || extraMask || 'mfMask = 0.0;\n';
  const preamble = (prog && prog.preamble) || '';
  const head = FRAGMENT_HEAD.replace('void main() {', preamble + 'void main() {');
  const led = !!(prog && prog.builtin && prog.id === 'face');
  return head + mask + (led ? LED_TAIL : FRAGMENT_TAIL);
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
