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
}
