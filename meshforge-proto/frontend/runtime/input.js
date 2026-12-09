// @ts-check
// Action map. Tests push a plain InputFrame. The DOM listeners are optional.
// Original MIT code.

/** @returns {import('./controller.js').Intent & { lookX: number, lookY: number, toggleView: boolean, chat: boolean, stop: boolean, moveX: number, moveZ: number }} */
export function blankFrame() {
  return {
    moveX: 0,
    moveZ: 0,
    lookX: 0,
    lookY: 0,
    yaw: 0,
    pitch: 0,
    jump: false,
    sprint: false,
    interact: false,
    toggleView: false,
    chat: false,
    stop: false,
  };
}

function typingTarget(el) {
  const tag = el?.tagName || '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable;
}

/**
 * @param {{ onStop?: Function, onToggleView?: Function, onChat?: Function }} [hooks]
 */
export function createInput(hooks = {}) {
  let frame = blankFrame();
  let lookX = 0;
  let lookY = 0;
  const held = new Set();
  let attached = false;
  const edges = { interact: false, toggleView: false, chat: false, stop: false };

  function rebuildHeld() {
    const x = (held.has('d') || held.has('arrowright') ? 1 : 0) - (held.has('a') || held.has('arrowleft') ? 1 : 0);
    const z = (held.has('s') || held.has('arrowdown') ? 1 : 0) - (held.has('w') || held.has('arrowup') ? 1 : 0);
    const len = Math.hypot(x, z);
    frame.moveX = len ? x / len : 0;
    frame.moveZ = len ? z / len : 0;
    frame.jump = held.has(' ');
    frame.sprint = held.has('shift');
  }

  function sample() {
    const out = {
      ...frame,
      lookX,
      lookY,
      interact: edges.interact,
      toggleView: edges.toggleView,
      chat: edges.chat,
      stop: edges.stop,
    };
    lookX = 0;
    lookY = 0;
    edges.interact = false;
    edges.toggleView = false;
    edges.chat = false;
    edges.stop = false;
    return out;
  }

  /** @param {object} fake */
  function pushFrame(fake) {
    frame = { ...blankFrame(), ...fake };
    edges.interact = !!fake.interact;
    edges.toggleView = !!fake.toggleView;
    edges.chat = !!fake.chat;
    edges.stop = !!fake.stop;
  }

  function onKeyDown(e) {
    if (typingTarget(e.target)) return;
    const key = String(e.key || '').toLowerCase();
    held.add(key);
    if (key === 'shift') held.add('shift');
    rebuildHeld();
    if (e.repeat) return;
    if (key === 'e') edges.interact = true;
    if (key === 'v') edges.toggleView = true;
    if (key === 'enter') edges.chat = true;
    if (key === 'escape') {
      edges.stop = true;
      hooks.onStop?.();
    }
  }
  function onKeyUp(e) {
    const key = String(e.key || '').toLowerCase();
    held.delete(key);
    if (key === 'shift') held.delete('shift');
    rebuildHeld();
  }
  function onMouse(e) {
    if (typeof document !== 'undefined' && document.pointerLockElement) {
      lookX += e.movementX || 0;
      lookY += e.movementY || 0;
    }
  }
  function onBlur() {
    held.clear();
    rebuildHeld();
  }
  function pollGamepad() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && [...pads].find((p) => p && p.connected);
    if (!pad) return;
    const lx = pad.axes?.[0] || 0;
    const ly = pad.axes?.[1] || 0;
    if (Math.hypot(lx, ly) > 0.2) {
      frame.moveX = lx;
      frame.moveZ = ly;
    }
    if (pad.buttons?.[0]?.pressed) frame.jump = true;
    if (pad.buttons?.[1]?.pressed) edges.interact = true;
    if (pad.buttons?.[7]?.pressed || pad.buttons?.[5]?.pressed) frame.sprint = true;
  }

  function attach(dom) {
    if (attached || typeof window === 'undefined') return;
    attached = true;
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousemove', onMouse);
    window.addEventListener('blur', onBlur);
    dom?.addEventListener?.('click', () => {
      if (typeof document !== 'undefined' && document.body?.dataset?.meshforgePlaying === '1') {
        dom.requestPointerLock?.();
      }
    });
  }

  function detach() {
    if (!attached || typeof window === 'undefined') return;
    attached = false;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('mousemove', onMouse);
    window.removeEventListener('blur', onBlur);
    held.clear();
  }

  return { sample, pushFrame, attach, detach, pollGamepad, blankFrame };
}
