// Floating options window for a dynamic material. Original MIT code.
import { EXPRESSIONS, listPrograms } from './dynmat.js';

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function mountDynamicUi(ctx) {
  const pop = document.createElement('div');
  pop.id = 'dynPop';
  pop.className = 'dyn-pop';
  pop.hidden = true;
  pop.innerHTML = `
    <div class="pm-head" id="dynHead"><b id="dynTitle">Dynamic Material</b><span class="grow"></span><button type="button" id="dynClose">Close</button></div>
    <div class="dyn-body">
      <label>Program <select id="dynProgram" class="txt"></select></label>
      <div class="dyn-expr" id="dynExpr"></div>
      <label class="chk"><input id="dynTalk" type="checkbox"> Talking</label>
      <label>Speech level <input id="dynSpeech" type="range" min="0" max="1" step="0.01"></label>
      <label>Face colour <input id="dynFace" type="color"></label>
      <label>Background <input id="dynBg" type="color"></label>
      <fieldset>
        <legend>UV alignment</legend>
        <div class="row"><span>Offset U</span><input id="dynOU" type="range" min="-1" max="1" step="0.01"><b id="dynOUV"></b></div>
        <div class="row"><span>Offset V</span><input id="dynOV" type="range" min="-1" max="1" step="0.01"><b id="dynOVV"></b></div>
        <div class="row"><span>Scale U</span><input id="dynSU" type="range" min="0.2" max="3" step="0.01"><b id="dynSUV"></b></div>
        <div class="row"><span>Scale V</span><input id="dynSV" type="range" min="0.2" max="3" step="0.01"><b id="dynSVV"></b></div>
        <div class="row"><span>Rotation</span><input id="dynRot" type="range" min="-180" max="180" step="1"><b id="dynRotV"></b></div>
        <label class="chk"><input id="dynFlipU" type="checkbox"> Flip U</label>
        <label class="chk"><input id="dynFlipV" type="checkbox"> Flip V</label>
        <p class="hint0">Flip V is on for mesh UVs that run from the top of the panel. Positive offset moves the face right and up. Scale 1 fits the panel. Below 1 zooms in.</p>
        <label class="chk"><input id="dynObject" type="checkbox"> Align by object coordinates</label>
        <div class="row"><span>Axis</span><select id="dynAxis" class="txt"><option value="x">X</option><option value="y">Y</option><option value="z">Z</option></select></div>
        <div class="row"><span>Centre</span><input id="dynCX" class="txt num" type="number" step="0.01"><input id="dynCY" class="txt num" type="number" step="0.01"><input id="dynCZ" class="txt num" type="number" step="0.01"></div>
        <div class="row"><span>Size</span><input id="dynSX" class="txt num" type="number" step="0.01" min="0.01"><input id="dynSY" class="txt num" type="number" step="0.01" min="0.01"></div>
      </fieldset>
      <p class="hint0" id="dynNote">The face is drawn by the program. There is no texture.</p>
    </div>`;
  document.body.appendChild(pop);
  const $ = (id) => pop.querySelector(id);
  let openId = '';
  let drag = null;

  function programs() {
    const sel = $('#dynProgram');
    const list = listPrograms();
    sel.innerHTML = list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  }
  function paintExpr(current) {
    const prog = listPrograms().find((p) => p.id === ($('#dynProgram').value || 'face'));
    const names = prog?.expressions?.length ? prog.expressions : EXPRESSIONS;
    $('#dynExpr').innerHTML = names.map((name) => `<button type="button" data-expr="${esc(name)}" class="${name === current ? 'on' : ''}">${esc(name)}</button>`).join('');
    $('#dynExpr').querySelectorAll('button').forEach((btn) => {
      btn.onclick = () => ctx.setExpression(openId, btn.dataset.expr);
    });
  }
  function readUv() {
    return {
      offsetU: +$('#dynOU').value,
      offsetV: +$('#dynOV').value,
      scaleU: +$('#dynSU').value,
      scaleV: +$('#dynSV').value,
      rotation: +$('#dynRot').value,
      flipU: $('#dynFlipU').checked,
      flipV: $('#dynFlipV').checked,
      source: $('#dynObject').checked ? 'object' : 'uv',
      axis: $('#dynAxis').value,
      center: [+$('#dynCX').value, +$('#dynCY').value, +$('#dynCZ').value],
      size: [Math.max(0.01, +$('#dynSX').value), Math.max(0.01, +$('#dynSY').value)],
    };
  }
  function fill(def) {
    if (!def) return;
    $('#dynTitle').textContent = def.name || 'Dynamic Material';
    if ($('#dynProgram').value !== (def.program || 'face')) $('#dynProgram').value = def.program || 'face';
    paintExpr(def.expression || 'blank');
    $('#dynTalk').checked = !!def.talking;
    $('#dynSpeech').value = def.speech ?? 0.45;
    $('#dynFace').value = def.faceColor || '#f4f7fb';
    $('#dynBg').value = def.background || '#14181f';
    const uv = def.uv || {};
    const set = (id, v) => { const el = $(id); if (el && document.activeElement !== el) el.value = v; };
    set('#dynOU', uv.offsetU || 0); $('#dynOUV').textContent = (+$('#dynOU').value).toFixed(2);
    set('#dynOV', uv.offsetV || 0); $('#dynOVV').textContent = (+$('#dynOV').value).toFixed(2);
    set('#dynSU', uv.scaleU ?? 1); $('#dynSUV').textContent = (+$('#dynSU').value).toFixed(2);
    set('#dynSV', uv.scaleV ?? 1); $('#dynSVV').textContent = (+$('#dynSV').value).toFixed(2);
    set('#dynRot', uv.rotation || 0); $('#dynRotV').textContent = Math.round(+$('#dynRot').value) + '°';
    $('#dynFlipU').checked = !!uv.flipU;
    $('#dynFlipV').checked = !!uv.flipV;
    $('#dynObject').checked = uv.source === 'object';
    $('#dynAxis').value = uv.axis || 'z';
    const c = uv.center || [0, 0, 0];
    const s = uv.size || [1, 1];
    if (document.activeElement !== $('#dynCX')) $('#dynCX').value = (+c[0] || 0).toFixed(3);
    if (document.activeElement !== $('#dynCY')) $('#dynCY').value = (+c[1] || 0).toFixed(3);
    if (document.activeElement !== $('#dynCZ')) $('#dynCZ').value = (+c[2] || 0).toFixed(3);
    if (document.activeElement !== $('#dynSX')) $('#dynSX').value = (+s[0] || 1).toFixed(3);
    if (document.activeElement !== $('#dynSY')) $('#dynSY').value = (+s[1] || 1).toFixed(3);
    $('#dynNote').textContent = uv.source === 'object'
      ? 'Object alignment projects the panel from its local axes. Flip V is usually off here, because +Y is already up.'
      : 'Mesh UVs are in use. Flip V turns this panel upright. The drawing updates in the viewport as you edit.';
  }
  function patch(partial) {
    if (!openId) return;
    ctx.patch(openId, partial);
  }
  function liveUv() { patch({ uv: readUv() }); }

  $('#dynClose').onclick = () => { pop.hidden = true; openId = ''; };
  $('#dynProgram').onchange = (e) => patch({ program: e.target.value });
  $('#dynTalk').onchange = (e) => patch({ talking: e.target.checked });
  $('#dynSpeech').oninput = (e) => patch({ speech: +e.target.value });
  $('#dynFace').oninput = (e) => patch({ faceColor: e.target.value });
  $('#dynBg').oninput = (e) => patch({ background: e.target.value });
  for (const id of ['#dynOU', '#dynOV', '#dynSU', '#dynSV', '#dynRot']) $(id).oninput = () => { liveUv(); fill(ctx.byId(openId)); };
  $('#dynFlipU').onchange = liveUv;
  $('#dynFlipV').onchange = liveUv;
  $('#dynObject').onchange = liveUv;
  $('#dynAxis').onchange = liveUv;
  for (const id of ['#dynCX', '#dynCY', '#dynCZ', '#dynSX', '#dynSY']) $(id).onchange = liveUv;

  const head = $('#dynHead');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = { x: e.clientX, y: e.clientY, l: pop.offsetLeft, t: pop.offsetTop };
    head.setPointerCapture?.(e.pointerId);
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pop.style.left = (drag.l + e.clientX - drag.x) + 'px';
    pop.style.top = (drag.t + e.clientY - drag.y) + 'px';
  });
  head.addEventListener('pointerup', () => { drag = null; });

  programs();
  return {
    open(id) {
      const def = ctx.byId(id);
      if (!def || def.kind !== 'dynamic') return false;
      openId = id;
      programs();
      fill(def);
      pop.hidden = false;
      return true;
    },
    close() { pop.hidden = true; openId = ''; },
    sync() { if (openId && !pop.hidden) fill(ctx.byId(openId)); },
    get openId() { return openId; },
    get el() { return pop; },
  };
}
