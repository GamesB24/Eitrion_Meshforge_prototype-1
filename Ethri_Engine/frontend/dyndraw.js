// WebGL side of a dynamic material. No textures. Original MIT code.
// Skinning chunks are the same path MeshForge already uses for programmable materials,
// so a skinned mesh keeps its bones. The fragment program itself is unlit.
import * as THREE from 'three';
import { expressionIndex, fragmentShader } from './dynmat.js';

const VERTEX = `varying vec2 vUv;
varying vec3 vObj;
#include <common>
#include <skinning_pars_vertex>
#include <morphtarget_pars_vertex>
void main() {
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  vUv = uv;
  vObj = transformed;
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

function uniforms() {
  return {
    uTime: { value: 0 },
    uExpression: { value: 0 },
    uTalking: { value: 0 },
    uSpeech: { value: 0.45 },
    uFaceColor: { value: new THREE.Color('#f4f7fb') },
    uBackground: { value: new THREE.Color('#14181f') },
    uOffsetU: { value: 0 },
    uOffsetV: { value: 0 },
    uScaleU: { value: 1 },
    uScaleV: { value: 1 },
    uRotation: { value: 0 },
    uFlipU: { value: 0 },
    uFlipV: { value: 1 },
    uUvSource: { value: 0 },
    uAxis: { value: 2 },
    uCenter: { value: new THREE.Vector3() },
    uSize: { value: new THREE.Vector2(1, 1) },
    uAspect: { value: 1 },
    uFromExpression: { value: 0 },
    uToExpression: { value: 0 },
    uTransition: { value: 1 },
    uErrorBlend: { value: 0 },
    uBrowBlend: { value: 0 },
    uIdleBlend: { value: 1 },
    uOhBlend: { value: 0 },
    uTalkBlend: { value: 0 },
    uPixelGrid: { value: new THREE.Vector2(54, 36) },
    uAspectLed: { value: 1 },
    uUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
  };
}

export function makeDynamicMaterial(def) {
  const program = def?.program || 'face';
  const material = new THREE.ShaderMaterial({
    uniforms: uniforms(),
    vertexShader: VERTEX,
    fragmentShader: fragmentShader(program, def?.mask),
    side: THREE.DoubleSide,
    lights: false,
    fog: false,
  });
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1;
  material.polygonOffsetUnits = 1;
  material.name = def?.name || 'Dynamic Material';
  material.userData.mfDynamic = true;
  material.userData.program = program;
  syncDynamicMaterial(material, def, 0);
  return material;
}

function axisIndex(axis) {
  if (axis === 'x') return 0;
  if (axis === 'y') return 1;
  return 2;
}

export function syncDynamicMaterial(material, def, time = 0) {
  if (!material?.uniforms || !def) return;
  const u = material.uniforms;
  const uv = def.uv || {};
  u.uTime.value = time || 0;
  const index = expressionIndex(def.expression, def.program || 'face');
  u.uExpression.value = index < 0 ? 0 : index;
  u.uTalking.value = def.talking ? 1 : 0;
  u.uSpeech.value = Number.isFinite(+def.speech) ? +def.speech : 0;
  u.uFaceColor.value.set(def.faceColor || '#f4f7fb');
  u.uBackground.value.set(def.background || def.color || '#14181f');
  u.uOffsetU.value = +uv.offsetU || 0;
  u.uOffsetV.value = +uv.offsetV || 0;
  u.uScaleU.value = Number.isFinite(+uv.scaleU) ? +uv.scaleU : 1;
  u.uScaleV.value = Number.isFinite(+uv.scaleV) ? +uv.scaleV : 1;
  u.uRotation.value = +uv.rotation || 0;
  u.uFlipU.value = uv.flipU ? 1 : 0;
  u.uFlipV.value = uv.flipV ? 1 : 0;
  u.uUvSource.value = uv.source === 'object' ? 1 : 0;
  u.uAxis.value = axisIndex(uv.axis);
  const c = uv.center || [0, 0, 0];
  const s = uv.size || [1, 1];
  u.uCenter.value.set(+c[0] || 0, +c[1] || 0, +c[2] || 0);
  u.uSize.value.set(Math.abs(+s[0]) || 1, Math.abs(+s[1]) || 1);
  u.uAspect.value = Number.isFinite(+uv.aspect) ? +uv.aspect : 1;
  material.name = def.name || material.name;
  if ((def.program || 'face') === 'face') syncLedFace(material, def, time || 0);
}

// LED face morph state (mirrors FaceMaterialController in the owner's updated face shader).
const LED_TRANSITION = 0.35;
function ledBlendTargets(id) {
  return [id === 3 ? 1 : 0, id === 2 ? 1 : 0, id === 0 ? 1 : 0, id === 4 ? 1 : 0];
}
function ledEase(t) {
  t = Math.min(1, Math.max(0, t));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
function syncLedFace(material, def, time) {
  const u = material.uniforms;
  if (u.uFromExpression === undefined) return;
  const idx = Math.max(0, expressionIndex(def.expression, def.program || 'face'));
  let st = material.userData.ledFace;
  if (!st) {
    st = material.userData.ledFace = { from: idx, to: idx, start: -1e9, fromB: ledBlendTargets(idx), toB: ledBlendTargets(idx), live: ledBlendTargets(idx), talk: def.talking ? 1 : 0, last: time };
  }
  if (idx !== st.to) {
    st.from = st.to; st.to = idx;
    st.fromB = st.live.slice(); st.toB = ledBlendTargets(idx);
    st.start = time;
  }
  const dt = Math.max(0, Math.min(0.1, time - st.last));
  st.last = time;
  const k = ledEase((time - st.start) / LED_TRANSITION);
  st.live = st.fromB.map((a, i) => a + (st.toB[i] - a) * k);
  u.uFromExpression.value = st.from;
  u.uToExpression.value = st.to;
  u.uTransition.value = k;
  u.uErrorBlend.value = st.live[0];
  u.uBrowBlend.value = st.live[1];
  u.uIdleBlend.value = st.live[2];
  u.uOhBlend.value = st.live[3];
  const rate = 1 / Math.max(0.12, LED_TRANSITION * 0.65);
  const target = def.talking ? 1 : 0;
  if (st.talk < target) st.talk = Math.min(target, st.talk + dt * rate);
  else if (st.talk > target) st.talk = Math.max(target, st.talk - dt * rate);
  u.uTalkBlend.value = ledEase(st.talk);
  const b = material.userData.ledUvBounds || [0, 0, 1, 1];
  u.uUvBounds.value.set(b[0], b[1], b[2], b[3]);
  const spanAspect = (b[3] - b[1]) > 1e-6 ? (b[2] - b[0]) / (b[3] - b[1]) : 1;
  const a = Number.isFinite(+def.uv?.aspect) ? +def.uv.aspect : 1;
  // uAspect is the panel's physical width/height when the import fitted it; otherwise fall back to the UV island aspect.
  u.uAspectLed.value = Math.abs(a - 1) > 1e-4 ? a : spanAspect;
}
