// @ts-check
// Camera rig. third, first, and orbit (the editor camera, restored on Stop).
// Original MIT code. The three.js camera is written to, not owned.

export const THIRD_DISTANCE = 4;
export const THIRD_HEIGHT = 1.6;
export const THIRD_SHOULDER = 0.4;
export const EYE_HEIGHT = 1.65;
export const BLEND_SECONDS = 0.25;
const LOOK_SENS = 0.12;

function lerp(a, b, t) { return a + (b - a) * t; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/**
 * @param {{ camera?: any, controls?: any, getPlayer?: Function, castRay?: Function, setHidden?: Function }} opts
 */
export function createCameraRig(opts = {}) {
  let mode = 'orbit';
  let playMode = 'third';
  let yaw = 0;
  let pitch = 10;
  let blend = 1;
  let from = { x: 0, y: 2, z: 4, tx: 0, ty: 1, tz: 0 };
  let saved = null;
  let allowSwitch = true;

  function readCamera() {
    const cam = opts.camera;
    if (!cam?.position) return { ...from };
    const p = cam.position;
    return { x: p.x, y: p.y, z: p.z, tx: opts.controls?.target?.x || 0, ty: opts.controls?.target?.y || 0, tz: opts.controls?.target?.z || 0 };
  }

  function write(pose) {
    const cam = opts.camera;
    if (cam?.position?.set) cam.position.set(pose.x, pose.y, pose.z);
    else if (cam?.position) { cam.position.x = pose.x; cam.position.y = pose.y; cam.position.z = pose.z; }
    if (cam?.lookAt) cam.lookAt(pose.tx, pose.ty, pose.tz);
    if (opts.controls?.target?.set) opts.controls.target.set(pose.tx, pose.ty, pose.tz);
    from = pose;
  }

  function playerPos() {
    const player = opts.getPlayer?.();
    const p = player?.transform?.position || [0, 0, 0];
    return { x: p[0], y: p[1], z: p[2], yaw: player?.yaw || yaw };
  }

  function desired() {
    const p = playerPos();
    yaw = p.yaw;
    const rad = yaw * Math.PI / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    if (playMode === 'first') {
      const eyeY = p.y + EYE_HEIGHT;
      const look = 4;
      return {
        x: p.x, y: eyeY, z: p.z,
        tx: p.x + Math.sin(rad) * look * Math.cos(pitch * Math.PI / 180),
        ty: eyeY + Math.sin(pitch * Math.PI / 180) * look,
        tz: p.z + Math.cos(rad) * look * Math.cos(pitch * Math.PI / 180),
      };
    }
    let dist = THIRD_DISTANCE;
    const head = { x: p.x, y: p.y + THIRD_HEIGHT, z: p.z };
    const backX = head.x - sin * dist + cos * THIRD_SHOULDER;
    const backZ = head.z - cos * dist - sin * THIRD_SHOULDER;
    if (opts.castRay) {
      const dir = { x: backX - head.x, y: 0, z: backZ - head.z };
      const len = Math.hypot(dir.x, dir.z) || 1;
      const hit = opts.castRay(head, { x: dir.x / len, y: 0, z: dir.z / len }, dist);
      if (hit && hit.toi > 0.15 && hit.toi < dist) dist = Math.max(0.4, hit.toi - 0.15);
    }
    return {
      x: head.x - sin * dist + cos * THIRD_SHOULDER,
      y: head.y,
      z: head.z - cos * dist - sin * THIRD_SHOULDER,
      tx: head.x,
      ty: head.y - 0.2,
      tz: head.z,
    };
  }

  function captureEditor() {
    const cam = opts.camera;
    saved = {
      pose: readCamera(),
      fov: cam?.fov,
      enabled: opts.controls ? opts.controls.enabled : null,
    };
  }

  function begin(nextMode, canSwitch) {
    playMode = nextMode === 'first' ? 'first' : 'third';
    allowSwitch = canSwitch !== false;
    mode = playMode;
    captureEditor();
    if (opts.controls) opts.controls.enabled = false;
    blend = 1;
    write(desired());
    opts.setHidden?.(playMode === 'first');
  }

  function restore() {
    mode = 'orbit';
    if (saved?.pose) write(saved.pose);
    if (opts.camera && saved?.fov != null) opts.camera.fov = saved.fov;
    if (opts.controls && saved?.enabled != null) opts.controls.enabled = saved.enabled;
    opts.setHidden?.(false);
    saved = null;
  }

  function toggle() {
    if (!allowSwitch || mode === 'orbit') return mode;
    from = readCamera();
    playMode = playMode === 'first' ? 'third' : 'first';
    mode = playMode;
    blend = 0;
    opts.setHidden?.(playMode === 'first');
    return mode;
  }

  function addLook(dx, dy) {
    yaw -= dx * LOOK_SENS;
    pitch = clamp(pitch - dy * LOOK_SENS, -80, 80);
    const player = opts.getPlayer?.();
    if (player) {
      player.yaw = yaw;
      player.pitch = pitch;
      player.transform.rotation[1] = yaw;
    }
  }

  function update(dt) {
    if (mode === 'orbit') return;
    const target = desired();
    blend = Math.min(1, blend + (dt || 0) / BLEND_SECONDS);
    const t = blend * blend * (3 - 2 * blend);
    write({
      x: lerp(from.x, target.x, t),
      y: lerp(from.y, target.y, t),
      z: lerp(from.z, target.z, t),
      tx: lerp(from.tx, target.tx, t),
      ty: lerp(from.ty, target.ty, t),
      tz: lerp(from.tz, target.tz, t),
    });
    if (blend >= 1) from = target;
  }

  return {
    begin, restore, toggle, update, addLook,
    get mode() { return mode; },
    get blend() { return blend; },
    get yaw() { return yaw; },
    pose: () => ({ ...from }),
  };
}

/** Meshes tagged hideInFirstPerson, or named head, hide while mode is first. */
export function applyFirstPersonHides(entries, mode) {
  const hide = mode === 'first';
  for (const entry of entries || []) {
    const tagged = entry.hideInFirstPerson || entry.name === 'head' || (entry.tags || []).includes('hideInFirstPerson');
    if (!tagged) continue;
    entry.visible = hide ? false : entry.wasVisible !== false;
    if (entry.object) entry.object.visible = entry.visible;
  }
  return entries;
}
