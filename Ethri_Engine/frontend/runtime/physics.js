// @ts-check
// Ethri Jolt Physics runtime wrapper (v32).
// Original MIT glue code around vendored JoltPhysics.js (v1.1.2, MIT).
// Supports static/dynamic/kinematic rigid bodies, 7 shapes (box, sphere, capsule, cylinder,
// convex_hull, trimesh, heightfield), 6 constraint types, ragdolls, CharacterVirtual
// (slopes, steps, ground detection), ContactListenerJS sensor/trigger events, raycasts & shape casts.

const LAYER_STATIC = 0;
const LAYER_DYNAMIC = 1;
const LAYER_KINEMATIC = 2;
const LAYER_CHARACTER = 3;
const LAYER_SENSOR = 4;
const LAYER_DEBRIS = 5;
const NUM_OBJECT_LAYERS = 6;

const LAYER_BY_NAME = {
  static: LAYER_STATIC,
  dynamic: LAYER_DYNAMIC,
  kinematic: LAYER_KINEMATIC,
  character: LAYER_CHARACTER,
  sensor: LAYER_SENSOR,
  debris: LAYER_DEBRIS,
};

const BP_NON_MOVING = 0;
const BP_MOVING = 1;
const NUM_BP_LAYERS = 2;

const MAX_SLOPE_RAD = 45 * Math.PI / 180;

let joltPromise = null;

export async function loadJolt() {
  if (!joltPromise) {
    joltPromise = (async () => {
      let mod;
      try {
        mod = await import('jolt-physics');
      } catch {
        mod = await import('../vendor/jolt/jolt-physics.wasm.js');
      }
      const initFn = mod.default || mod;
      const wasmUrl = new URL('../vendor/jolt/jolt-physics.wasm.wasm', import.meta.url);
      const opts = {
        locateFile: (file) => {
          if (file && file.endsWith('.wasm')) {
            return wasmUrl.protocol === 'file:' ? wasmUrl.pathname : wasmUrl.href;
          }
          return file;
        },
      };
      return await initFn(opts);
    })();
    joltPromise.catch(() => { joltPromise = null; });
  }
  return joltPromise;
}

// Backward-compatible alias for any caller importing loadRapier
export const loadRapier = loadJolt;

function eulerToQuat(rot) {
  const rx = (+rot?.[0] || 0) * 0.5;
  const ry = (+rot?.[1] || 0) * 0.5;
  const rz = (+rot?.[2] || 0) * 0.5;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // XYZ Euler order (matches Three.js default)
  return {
    x: sx * cy * cz + cx * sy * sz,
    y: cx * sy * cz - sx * cy * sz,
    z: cx * cy * sz + sx * sy * cz,
    w: cx * cy * cz - sx * sy * sz,
  };
}

function quatToEuler(q) {
  const x = q.GetX(), y = q.GetY(), z = q.GetZ(), w = q.GetW();
  // XYZ Euler
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m23 = 2 * (y * z - x * w);
  const m32 = 2 * (y * z + x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const sy = Math.max(-1, Math.min(1, m13));
  const ry = Math.asin(sy);
  let rx, rz;
  if (Math.abs(sy) < 0.999999) {
    rx = Math.atan2(-m23, m33);
    rz = Math.atan2(-m12, m11);
  } else {
    rx = Math.atan2(m32, m22);
    rz = 0;
  }
  return [rx, ry, rz];
}

function normVec3(v, fallback = [0, 1, 0]) {
  const x = +v?.[0] || 0, y = +v?.[1] || 0, z = +v?.[2] || 0;
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) return fallback.slice();
  return [x / len, y / len, z / len];
}

function orthoVec3(axis) {
  const [ax, ay, az] = axis;
  const ref = Math.abs(ay) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cx = ay * ref[2] - az * ref[1];
  const cy = az * ref[0] - ax * ref[2];
  const cz = ax * ref[1] - ay * ref[0];
  return normVec3([cx, cy, cz], [1, 0, 0]);
}

function normalizeGravity(g) {
  if (Array.isArray(g)) return { x: +g[0] || 0, y: g[1] != null ? +g[1] : -9.81, z: +g[2] || 0 };
  if (g && typeof g === 'object') return { x: +g.x || 0, y: g.y != null ? +g.y : -9.81, z: +g.z || 0 };
  return { x: 0, y: -9.81, z: 0 };
}

/**
 * @param {{
 *   gravity?: {x:number,y:number,z:number}|number[],
 *   fixedTimestep?: number,
 *   substeps?: number,
 *   maxBodies?: number,
 *   collisionMatrix?: Record<string, string[]>,
 *   onTrigger?: (ev: { type: 'enter'|'stay'|'exit', sensorId: string, otherId: string }) => void,
 * }} [opts]
 */
export async function initPhysics(opts = {}) {
  const started = performance.now();
  const Jolt = await loadJolt();

  const settings = new Jolt.JoltSettings();
  settings.mMaxBodies = Math.max(128, Math.min(65536, opts.maxBodies || 2048));
  settings.mMaxBodyPairs = settings.mMaxBodies * 2;
  settings.mMaxContactConstraints = settings.mMaxBodies * 2;

  const objectFilter = new Jolt.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
  if (opts.collisionMatrix && typeof opts.collisionMatrix === 'object') {
    for (const [aName, targets] of Object.entries(opts.collisionMatrix)) {
      const la = LAYER_BY_NAME[aName];
      if (la == null || !Array.isArray(targets)) continue;
      for (const bName of targets) {
        const lb = LAYER_BY_NAME[bName];
        if (lb != null) objectFilter.EnableCollision(la, lb);
      }
    }
  } else {
    // Default collision rules
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_DYNAMIC);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_KINEMATIC);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_CHARACTER);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_SENSOR);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_DEBRIS);
    objectFilter.EnableCollision(LAYER_DYNAMIC, LAYER_DYNAMIC);
    objectFilter.EnableCollision(LAYER_DYNAMIC, LAYER_KINEMATIC);
    objectFilter.EnableCollision(LAYER_DYNAMIC, LAYER_CHARACTER);
    objectFilter.EnableCollision(LAYER_DYNAMIC, LAYER_SENSOR);
    objectFilter.EnableCollision(LAYER_DYNAMIC, LAYER_DEBRIS);
    objectFilter.EnableCollision(LAYER_KINEMATIC, LAYER_CHARACTER);
    objectFilter.EnableCollision(LAYER_KINEMATIC, LAYER_SENSOR);
    objectFilter.EnableCollision(LAYER_CHARACTER, LAYER_CHARACTER);
    objectFilter.EnableCollision(LAYER_CHARACTER, LAYER_SENSOR);
    objectFilter.EnableCollision(LAYER_DEBRIS, LAYER_DEBRIS);
  }

  const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, NUM_BP_LAYERS);
  const bpNonMoving = new Jolt.BroadPhaseLayer(BP_NON_MOVING);
  const bpMoving = new Jolt.BroadPhaseLayer(BP_MOVING);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, bpNonMoving);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_DYNAMIC, bpMoving);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_KINEMATIC, bpMoving);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_CHARACTER, bpMoving);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_SENSOR, bpMoving);
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_DEBRIS, bpMoving);
  Jolt.destroy(bpNonMoving);
  Jolt.destroy(bpMoving);

  const objVsBpFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
    bpInterface, NUM_BP_LAYERS, objectFilter, NUM_OBJECT_LAYERS
  );
  settings.mObjectLayerPairFilter = objectFilter;
  settings.mBroadPhaseLayerInterface = bpInterface;
  settings.mObjectVsBroadPhaseLayerFilter = objVsBpFilter;

  const joltInterface = new Jolt.JoltInterface(settings);
  Jolt.destroy(settings);

  const physicsSystem = joltInterface.GetPhysicsSystem();
  const bodyInterface = physicsSystem.GetBodyInterface();
  const g = normalizeGravity(opts.gravity);
  const gVec = new Jolt.Vec3(g.x, g.y, g.z);
  physicsSystem.SetGravity(gVec);
  Jolt.destroy(gVec);

  const fixedTimestep = opts.fixedTimestep > 0 ? opts.fixedTimestep : (1 / 60);
  const defaultSubsteps = Math.max(1, Math.min(16, opts.substeps || 1));

  /** @type {Map<string, any>} */
  const bodies = new Map();
  /** @type {Map<number, string>} */
  const byBodyId = new Map();
  /** @type {Set<number>} */
  const sensorBodyIds = new Set();
  /** @type {Map<string, any>} */
  const constraints = new Map();
  /** @type {Array<{ type: 'enter'|'stay'|'exit', sensorId: string, otherId: string }>} */
  const eventQueue = [];
  /** @type {Map<string, { sensorId: string, otherId: string }>} */
  const activeSensorPairs = new Map();

  // ContactListenerJS for trigger/sensor events
  const contactListener = new Jolt.ContactListenerJS();
  contactListener.OnContactValidate = () => Jolt.ValidateResult_AcceptAllContactsForThisBodyPair;
  contactListener.OnContactAdded = (body1Ptr, body2Ptr) => {
    try {
      const b1 = Jolt.wrapPointer(body1Ptr, Jolt.Body);
      const b2 = Jolt.wrapPointer(body2Ptr, Jolt.Body);
      const k1 = b1.GetID().GetIndexAndSequenceNumber();
      const k2 = b2.GetID().GetIndexAndSequenceNumber();
      const s1 = sensorBodyIds.has(k1);
      const s2 = sensorBodyIds.has(k2);
      if (!s1 && !s2) return;
      const id1 = byBodyId.get(k1);
      const id2 = byBodyId.get(k2);
      if (!id1 || !id2) return;
      const sensorId = s1 ? id1 : id2;
      const otherId = s1 ? id2 : id1;
      const pairKey = k1 < k2 ? (k1 + ':' + k2) : (k2 + ':' + k1);
      if (!activeSensorPairs.has(pairKey)) {
        activeSensorPairs.set(pairKey, { sensorId, otherId });
        const ev = { type: 'enter', sensorId, otherId };
        eventQueue.push(ev);
        opts.onTrigger?.(ev);
      }
    } catch { /* ignore transient pointer errors */ }
  };
  contactListener.OnContactPersisted = (body1Ptr, body2Ptr) => {
    try {
      const b1 = Jolt.wrapPointer(body1Ptr, Jolt.Body);
      const b2 = Jolt.wrapPointer(body2Ptr, Jolt.Body);
      const k1 = b1.GetID().GetIndexAndSequenceNumber();
      const k2 = b2.GetID().GetIndexAndSequenceNumber();
      if (!sensorBodyIds.has(k1) && !sensorBodyIds.has(k2)) return;
      const id1 = byBodyId.get(k1);
      const id2 = byBodyId.get(k2);
      if (!id1 || !id2) return;
      const sensorId = sensorBodyIds.has(k1) ? id1 : id2;
      const otherId = sensorBodyIds.has(k1) ? id2 : id1;
      eventQueue.push({ type: 'stay', sensorId, otherId });
    } catch { /* ignore */ }
  };
  contactListener.OnContactRemoved = (pairPtr) => {
    try {
      const pair = Jolt.wrapPointer(pairPtr, Jolt.SubShapeIDPair);
      const k1 = pair.GetBody1ID().GetIndexAndSequenceNumber();
      const k2 = pair.GetBody2ID().GetIndexAndSequenceNumber();
      const pairKey = k1 < k2 ? (k1 + ':' + k2) : (k2 + ':' + k1);
      const existing = activeSensorPairs.get(pairKey);
      if (existing) {
        activeSensorPairs.delete(pairKey);
        const ev = { type: 'exit', sensorId: existing.sensorId, otherId: existing.otherId };
        eventQueue.push(ev);
        opts.onTrigger?.(ev);
      }
    } catch { /* ignore */ }
  };
  physicsSystem.SetContactListener(contactListener);

  const initMs = performance.now() - started;

  function buildShape(spec) {
    const rawShape = String(spec.shape || 'box').toLowerCase();
    const size = spec.size || [0.5, 0.5, 0.5];
    if (rawShape === 'none') return null;

    if (rawShape === 'sphere' || rawShape === 'ball') {
      const r = Math.max(0.05, Math.abs(+size[0] || 0.5));
      const ss = new Jolt.SphereShapeSettings(r);
      const res = ss.Create();
      const shape = res.Get();
      shape.AddRef();
      Jolt.destroy(ss);
      return shape;
    }

    if (rawShape === 'capsule') {
      const radius = Math.max(0.05, Math.abs(+size[0] || 0.3));
      const halfHeight = Math.max(0.05, Math.abs(+size[1] || 0.5));
      const ss = new Jolt.CapsuleShapeSettings(halfHeight, radius);
      const res = ss.Create();
      const shape = res.Get();
      shape.AddRef();
      Jolt.destroy(ss);
      return shape;
    }

    if (rawShape === 'cylinder') {
      const radius = Math.max(0.05, Math.abs(+size[0] || 0.5));
      const halfHeight = Math.max(0.05, Math.abs(+size[1] || 0.5));
      const ss = new Jolt.CylinderShapeSettings(halfHeight, radius);
      const res = ss.Create();
      const shape = res.Get();
      shape.AddRef();
      Jolt.destroy(ss);
      return shape;
    }

    if (rawShape === 'convex_hull' && spec.vertices && spec.vertices.length >= 12) {
      const ss = new Jolt.ConvexHullShapeSettings();
      const pts = ss.mPoints;
      const verts = spec.vertices;
      const step = Math.max(1, Math.floor((verts.length / 3) / 256));
      for (let i = 0; i + 2 < verts.length; i += 3 * step) {
        const v = new Jolt.Vec3(+verts[i], +verts[i + 1], +verts[i + 2]);
        pts.push_back(v);
        Jolt.destroy(v);
      }
      const res = ss.Create();
      Jolt.destroy(ss);
      if (res.IsValid()) {
        const shape = res.Get();
        shape.AddRef();
        return shape;
      }
    }

    if ((rawShape === 'complex' || rawShape === 'trimesh') && spec.vertices && spec.indices && spec.indices.length >= 3) {
      const verts = spec.vertices;
      const idx = spec.indices;
      const tris = new Jolt.TriangleList();
      const triCount = Math.floor(idx.length / 3);
      tris.resize(triCount);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx[t * 3] * 3;
        const i1 = idx[t * 3 + 1] * 3;
        const i2 = idx[t * 3 + 2] * 3;
        const tri = tris.at(t);
        const v0 = tri.get_mV(0); v0.x = +verts[i0] || 0; v0.y = +verts[i0 + 1] || 0; v0.z = +verts[i0 + 2] || 0;
        const v1 = tri.get_mV(1); v1.x = +verts[i1] || 0; v1.y = +verts[i1 + 1] || 0; v1.z = +verts[i1 + 2] || 0;
        const v2 = tri.get_mV(2); v2.x = +verts[i2] || 0; v2.y = +verts[i2 + 1] || 0; v2.z = +verts[i2 + 2] || 0;
      }
      const mats = new Jolt.PhysicsMaterialList();
      const ss = new Jolt.MeshShapeSettings(tris, mats);
      const res = ss.Create();
      Jolt.destroy(ss);
      Jolt.destroy(tris);
      Jolt.destroy(mats);
      if (res.IsValid()) {
        const shape = res.Get();
        shape.AddRef();
        return shape;
      }
    }

    if (rawShape === 'heightfield' && spec.heights && spec.sampleCount >= 2) {
      const n = spec.sampleCount | 0;
      const ss = new Jolt.HeightFieldShapeSettings();
      const off = spec.offset || [0, 0, 0];
      const sc = spec.scale || [1, 1, 1];
      const offV = new Jolt.Vec3(+off[0] || 0, +off[1] || 0, +off[2] || 0);
      const scV = new Jolt.Vec3(+sc[0] || 1, +sc[1] || 1, +sc[2] || 1);
      ss.mOffset = offV;
      ss.mScale = scV;
      ss.mSampleCount = n;
      const total = n * n;
      for (let i = 0; i < total; i++) {
        ss.mHeightSamples.push_back(+spec.heights[i] || 0);
      }
      const res = ss.Create();
      Jolt.destroy(offV);
      Jolt.destroy(scV);
      Jolt.destroy(ss);
      if (res.IsValid()) {
        const shape = res.Get();
        shape.AddRef();
        return shape;
      }
    }

    // Default: box
    const hx = Math.max(0.01, Math.abs(+size[0] || 0.5));
    const hy = Math.max(0.01, Math.abs(+size[1] || 0.5));
    const hz = Math.max(0.01, Math.abs(+size[2] || 0.5));
    const half = new Jolt.Vec3(hx, hy, hz);
    const ss = new Jolt.BoxShapeSettings(half);
    const res = ss.Create();
    const shape = res.Get();
    shape.AddRef();
    Jolt.destroy(half);
    Jolt.destroy(ss);
    return shape;
  }

  /**
   * Add a static, dynamic, or kinematic rigid body (or sensor/trigger).
   */
  function addBody(spec) {
    if (!spec || !spec.id) return null;
    if (bodies.has(spec.id)) removeBody(spec.id);
    const shape = buildShape(spec);
    if (!shape) return null;

    const bodyType = String(spec.bodyType || spec.kind || 'static').toLowerCase();
    const isSensor = !!(spec.isSensor || spec.sensor);
    const motionType = bodyType === 'dynamic'
      ? Jolt.EMotionType_Dynamic
      : bodyType === 'kinematic'
        ? Jolt.EMotionType_Kinematic
        : Jolt.EMotionType_Static;

    let layer = LAYER_BY_NAME[String(spec.layer || '').toLowerCase()];
    if (layer == null) {
      layer = isSensor ? LAYER_SENSOR
        : bodyType === 'dynamic' ? LAYER_DYNAMIC
        : bodyType === 'kinematic' ? LAYER_KINEMATIC
        : LAYER_STATIC;
    }

    const pos = new Jolt.RVec3(+spec.position?.[0] || 0, +spec.position?.[1] || 0, +spec.position?.[2] || 0);
    const q = eulerToQuat(spec.rotation);
    const rot = new Jolt.Quat(q.x, q.y, q.z, q.w);

    const bcs = new Jolt.BodyCreationSettings(shape, pos, rot, motionType, layer);
    bcs.mIsSensor = isSensor;
    bcs.mFriction = spec.friction != null ? Math.max(0, +spec.friction) : 0.5;
    bcs.mRestitution = spec.restitution != null ? Math.max(0, Math.min(1, +spec.restitution)) : 0.2;
    bcs.mLinearDamping = spec.linearDamping != null ? Math.max(0, +spec.linearDamping) : 0.05;
    bcs.mAngularDamping = spec.angularDamping != null ? Math.max(0, +spec.angularDamping) : 0.05;
    bcs.mGravityFactor = spec.gravityFactor != null ? +spec.gravityFactor : 1.0;
    if (spec.ccd && bodyType === 'dynamic') {
      bcs.mMotionQuality = Jolt.EMotionQuality_LinearCast;
    }
    if (bodyType === 'dynamic' && spec.mass > 0) {
      bcs.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
      bcs.mMassPropertiesOverride.mMass = +spec.mass;
    }
    if (spec.allowSleeping === false) {
      bcs.mAllowSleeping = false;
    }

    const body = bodyInterface.CreateBody(bcs);
    Jolt.destroy(bcs);
    Jolt.destroy(pos);
    Jolt.destroy(rot);
    if (!body) {
      shape.Release();
      return null;
    }

    const activation = bodyType === 'static' ? Jolt.EActivation_DontActivate : Jolt.EActivation_Activate;
    bodyInterface.AddBody(body.GetID(), activation);
    const numId = body.GetID().GetIndexAndSequenceNumber();
    byBodyId.set(numId, spec.id);
    if (isSensor) sensorBodyIds.add(numId);

    const rec = {
      id: spec.id,
      kind: bodyType,
      bodyType,
      body,
      bodyId: body.GetID(),
      numId,
      shape,
      sensor: isSensor,
      offset: spec.offset ? spec.offset.slice(0, 3) : [0, 0, 0],
      spec: { ...spec },
    };
    bodies.set(spec.id, rec);
    return rec;
  }

  /** Backward-compatible static collider helper (also honors spec.bodyType if provided). */
  function addCollider(spec) {
    return addBody({ bodyType: spec.bodyType || 'static', ...spec });
  }

  function removeBody(id) {
    const rec = bodies.get(id);
    if (!rec) return false;
    if (rec.kind === 'character') {
      if (rec.proxyBodyId) {
        bodyInterface.RemoveBody(rec.proxyBodyId);
        bodyInterface.DestroyBody(rec.proxyBodyId);
        byBodyId.delete(rec.proxyNumId);
      }
      if (rec.character) Jolt.destroy(rec.character);
      if (rec.extSettings) Jolt.destroy(rec.extSettings);
      if (rec.shape) rec.shape.Release();
      bodies.delete(id);
      return true;
    }
    byBodyId.delete(rec.numId);
    sensorBodyIds.delete(rec.numId);
    bodyInterface.RemoveBody(rec.bodyId);
    bodyInterface.DestroyBody(rec.bodyId);
    if (rec.shape) rec.shape.Release();
    bodies.delete(id);
    return true;
  }

  /**
   * Add a constraint between bodyA and bodyB (or world if bodyA is empty/missing).
   * Types: fixed, hinge, slider, point, distance, cone.
   */
  function addConstraint(spec) {
    if (!spec) return null;
    const id = spec.id || ('cst_' + (constraints.size + 1));
    if (constraints.has(id)) removeConstraint(id);

    const recA = spec.bodyA ? bodies.get(spec.bodyA) : null;
    const recB = spec.bodyB ? bodies.get(spec.bodyB) : null;
    const body1 = recA?.body || Jolt.JoltInterface.prototype.sGetFixedToWorldBody();
    const body2 = recB?.body;
    if (!body2) return null;

    const type = String(spec.type || 'hinge').toLowerCase();
    const anchor = spec.anchor || [0, 0, 0];
    const anchorB = spec.anchorB || anchor;
    const axis = normVec3(spec.axis, [0, 1, 0]);
    const normal = orthoVec3(axis);
    let cs = null;
    let constraint = null;

    const p1 = new Jolt.RVec3(+anchor[0] || 0, +anchor[1] || 0, +anchor[2] || 0);
    const p2 = new Jolt.RVec3(+anchorB[0] || 0, +anchorB[1] || 0, +anchorB[2] || 0);
    const axV = new Jolt.Vec3(axis[0], axis[1], axis[2]);
    const nmV = new Jolt.Vec3(normal[0], normal[1], normal[2]);

    if (type === 'fixed') {
      cs = new Jolt.FixedConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mAutoDetectPoint = true;
    } else if (type === 'hinge') {
      cs = new Jolt.HingeConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mPoint1 = p1;
      cs.mPoint2 = p2;
      cs.mHingeAxis1 = axV;
      cs.mHingeAxis2 = axV;
      cs.mNormalAxis1 = nmV;
      cs.mNormalAxis2 = nmV;
      if (spec.limitsEnabled !== false) {
        cs.mLimitsMin = spec.minLimit != null ? +spec.minLimit : -Math.PI * 0.5;
        cs.mLimitsMax = spec.maxLimit != null ? +spec.maxLimit : Math.PI * 0.5;
      }
      if (spec.motorEnabled) {
        cs.mMotorSettings.mMaxTorqueLimit = spec.motorTorque != null ? +spec.motorTorque : 50;
        cs.mMotorSettings.mMinTorqueLimit = -(spec.motorTorque != null ? +spec.motorTorque : 50);
      }
    } else if (type === 'slider') {
      cs = new Jolt.SliderConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mAutoDetectPoint = false;
      cs.mPoint1 = p1;
      cs.mPoint2 = p2;
      cs.mSliderAxis1 = axV;
      cs.mSliderAxis2 = axV;
      cs.mNormalAxis1 = nmV;
      cs.mNormalAxis2 = nmV;
      if (spec.limitsEnabled !== false) {
        cs.mLimitsMin = spec.minLimit != null ? +spec.minLimit : -2;
        cs.mLimitsMax = spec.maxLimit != null ? +spec.maxLimit : 2;
      }
    } else if (type === 'point') {
      cs = new Jolt.PointConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mPoint1 = p1;
      cs.mPoint2 = p2;
    } else if (type === 'distance') {
      cs = new Jolt.DistanceConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mPoint1 = p1;
      cs.mPoint2 = p2;
      cs.mMinDistance = spec.minLimit != null ? Math.max(0, +spec.minLimit) : 0;
      cs.mMaxDistance = spec.maxLimit != null ? Math.max(cs.mMinDistance, +spec.maxLimit) : 2;
    } else if (type === 'cone') {
      cs = new Jolt.ConeConstraintSettings();
      cs.mSpace = Jolt.EConstraintSpace_WorldSpace;
      cs.mPoint1 = p1;
      cs.mPoint2 = p2;
      cs.mTwistAxis1 = axV;
      cs.mTwistAxis2 = axV;
      cs.mHalfConeAngle = spec.halfConeAngle != null ? +spec.halfConeAngle : Math.PI * 0.25;
    }

    if (cs) {
      constraint = cs.Create(body1, body2);
      if (type === 'hinge' && spec.motorEnabled) {
        const hc = Jolt.castObject(constraint, Jolt.HingeConstraint);
        hc.SetMotorState(Jolt.EMotorState_Velocity);
        hc.SetTargetAngularVelocity(+spec.motorVelocity || 0);
      }
      physicsSystem.AddConstraint(constraint);
      Jolt.destroy(cs);
    }

    Jolt.destroy(p1);
    Jolt.destroy(p2);
    Jolt.destroy(axV);
    Jolt.destroy(nmV);

    if (!constraint) return null;
    const rec = { id, type, constraint, spec: { ...spec } };
    constraints.set(id, rec);
    return rec;
  }

  function removeConstraint(id) {
    const rec = constraints.get(id);
    if (!rec) return false;
    physicsSystem.RemoveConstraint(rec.constraint);
    constraints.delete(id);
    return true;
  }

  /**
   * Build a humanoid ragdoll from bodies + cone constraints.
   */
  function addRagdoll(spec) {
    const createdBodies = [];
    const createdConstraints = [];
    for (const b of spec.bodies || []) {
      const r = addBody(b);
      if (r) createdBodies.push(r.id);
    }
    for (const c of spec.constraints || []) {
      const r = addConstraint(c);
      if (r) createdConstraints.push(r.id);
    }
    return { id: spec.id, bodies: createdBodies, constraints: createdConstraints };
  }

  /**
   * Character controller using Jolt CharacterVirtual (slopes, steps, ground detection, dynamic body pushing).
   * `position` is the feet. The capsule centre sits `feetOffset` above them.
   */
  function addCharacter(spec) {
    const radius = Math.max(0.05, +spec.radius || 0.3);
    const halfHeight = Math.max(0.05, +spec.halfHeight || 0.6);
    const feetOffset = halfHeight + radius;
    const stepHeight = spec.stepHeight == null ? 0.35 : Math.max(0, +spec.stepHeight);
    const maxSlope = spec.maxSlope != null ? (+spec.maxSlope * Math.PI / 180) : MAX_SLOPE_RAD;
    const px = +spec.position?.[0] || 0;
    const py = (+spec.position?.[1] || 0) + feetOffset;
    const pz = +spec.position?.[2] || 0;

    const ss = new Jolt.CapsuleShapeSettings(halfHeight, radius);
    const res = ss.Create();
    const shape = res.Get();
    shape.AddRef();
    Jolt.destroy(ss);

    const cvSettings = new Jolt.CharacterVirtualSettings();
    cvSettings.mShape = shape;
    cvSettings.mMaxSlopeAngle = maxSlope;
    cvSettings.mMass = spec.mass || 70;
    cvSettings.mMaxStrength = spec.maxStrength || 100;
    cvSettings.mCharacterPadding = 0.02;
    cvSettings.mPenetrationRecoverySpeed = 1.0;
    cvSettings.mPredictiveContactDistance = 0.1;

    const pos = new Jolt.RVec3(px, py, pz);
    const rot = new Jolt.Quat(0, 0, 0, 1);
    const character = new Jolt.CharacterVirtual(cvSettings, pos, rot, physicsSystem);
    Jolt.destroy(cvSettings);

    // Kinematic sensor-trigger proxy body so CharacterVirtual triggers ContactListenerJS sensors & raycasts
    const proxyBcs = new Jolt.BodyCreationSettings(shape, pos, rot, Jolt.EMotionType_Kinematic, LAYER_CHARACTER);
    const proxyBody = bodyInterface.CreateBody(proxyBcs);
    Jolt.destroy(proxyBcs);
    Jolt.destroy(pos);
    Jolt.destroy(rot);

    let proxyBodyId = null;
    let proxyNumId = -1;
    if (proxyBody) {
      proxyBodyId = proxyBody.GetID();
      bodyInterface.AddBody(proxyBodyId, Jolt.EActivation_Activate);
      proxyNumId = proxyBodyId.GetIndexAndSequenceNumber();
      byBodyId.set(proxyNumId, spec.id);
    }

    const extSettings = new Jolt.ExtendedUpdateSettings();
    const stepUp = new Jolt.Vec3(0, stepHeight, 0);
    const stepDown = new Jolt.Vec3(0, -0.35, 0);
    extSettings.mWalkStairsStepUp = stepUp;
    extSettings.mStickToFloorStepDown = stepDown;
    Jolt.destroy(stepUp);
    Jolt.destroy(stepDown);

    const rec = {
      id: spec.id,
      kind: 'character',
      character,
      shape,
      extSettings,
      proxyBody,
      proxyBodyId,
      proxyNumId,
      feetOffset,
      radius,
      halfHeight,
      stepHeight,
      pending: null,
      grounded: false,
      groundNormal: [0, 1, 0],
    };
    bodies.set(spec.id, rec);
    return rec;
  }

  function makeNonSensorBodyFilter(ignoreIds) {
    const filter = new Jolt.IgnoreMultipleBodiesFilter();
    for (const numId of sensorBodyIds) {
      const idStr = byBodyId.get(numId);
      const r = idStr ? bodies.get(idStr) : null;
      if (r?.bodyId) filter.IgnoreBody(r.bodyId);
    }
    if (ignoreIds) {
      for (const id of ignoreIds) {
        const r = bodies.get(id);
        if (r?.bodyId) filter.IgnoreBody(r.bodyId);
        if (r?.proxyBodyId) filter.IgnoreBody(r.proxyBodyId);
      }
    }
    return filter;
  }

  function moveCharacter(id, disp, moveOpts = {}) {
    const rec = bodies.get(id);
    if (!rec || rec.kind !== 'character') return null;
    const dt = moveOpts.dt > 0 ? moveOpts.dt : (1 / 30);
    const vx = (+disp.x || 0) / dt;
    const vy = (+disp.y || 0) / dt;
    const vz = (+disp.z || 0) / dt;

    const vel = new Jolt.Vec3(vx, vy, vz);
    rec.character.SetLinearVelocity(vel);
    Jolt.destroy(vel);

    const stickDown = new Jolt.Vec3(0, moveOpts.snap === false ? 0 : -0.35, 0);
    rec.extSettings.mStickToFloorStepDown = stickDown;
    Jolt.destroy(stickDown);

    const grav = new Jolt.Vec3(0, 0, 0); // character.js already integrates gravity into disp.y
    const bpFilter = new Jolt.DefaultBroadPhaseLayerFilter(joltInterface.GetObjectVsBroadPhaseLayerFilter(), LAYER_CHARACTER);
    const objFilter = new Jolt.DefaultObjectLayerFilter(joltInterface.GetObjectLayerPairFilter(), LAYER_CHARACTER);
    const bodyFilter = makeNonSensorBodyFilter([id]);
    const shapeFilter = new Jolt.ShapeFilter();

    const prev = rec.character.GetPosition();
    const px0 = prev.GetX(), py0 = prev.GetY(), pz0 = prev.GetZ();

    rec.character.ExtendedUpdate(
      dt,
      grav,
      rec.extSettings,
      bpFilter,
      objFilter,
      bodyFilter,
      shapeFilter,
      joltInterface.GetTempAllocator()
    );

    const next = rec.character.GetPosition();
    const nx = next.GetX(), ny = next.GetY(), nz = next.GetZ();
    const gs = rec.character.GetGroundState();
    const grounded = gs === Jolt.EGroundState_OnGround;
    const gn = rec.character.GetGroundNormal();
    rec.grounded = grounded;
    rec.groundNormal = [gn.GetX(), gn.GetY(), gn.GetZ()];

    Jolt.destroy(grav);
    Jolt.destroy(bpFilter);
    Jolt.destroy(objFilter);
    Jolt.destroy(bodyFilter);
    Jolt.destroy(shapeFilter);

    rec.pending = {
      x: nx,
      y: ny,
      z: nz,
      grounded,
      mx: nx - px0,
      my: ny - py0,
      mz: nz - pz0,
    };

    if (rec.proxyBodyId) {
      const pPos = new Jolt.RVec3(nx, ny, nz);
      const pRot = new Jolt.Quat(0, 0, 0, 1);
      bodyInterface.SetPositionAndRotation(rec.proxyBodyId, pPos, pRot, Jolt.EActivation_Activate);
      Jolt.destroy(pPos);
      Jolt.destroy(pRot);
    }
    return rec.pending;
  }

  function step(dt, substeps) {
    const stepDt = dt > 0 ? Math.min(dt, 0.05) : fixedTimestep;
    const steps = substeps > 0 ? Math.min(16, substeps | 0) : defaultSubsteps;
    joltInterface.Step(stepDt, steps);
  }

  function bodyTransform(id) {
    const rec = bodies.get(id);
    if (!rec) return null;
    if (rec.kind === 'character') {
      const p = rec.character.GetPosition();
      return {
        position: [p.GetX(), p.GetY() - rec.feetOffset, p.GetZ()],
        rotation: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        grounded: rec.grounded,
      };
    }
    const p = bodyInterface.GetPosition(rec.bodyId);
    const q = bodyInterface.GetRotation(rec.bodyId);
    const v = bodyInterface.GetLinearVelocity(rec.bodyId);
    const av = bodyInterface.GetAngularVelocity(rec.bodyId);
    return {
      position: [p.GetX() - rec.offset[0], p.GetY() - rec.offset[1], p.GetZ() - rec.offset[2]],
      rotation: quatToEuler(q),
      quaternion: [q.GetX(), q.GetY(), q.GetZ(), q.GetW()],
      velocity: [v.GetX(), v.GetY(), v.GetZ()],
      angularVelocity: [av.GetX(), av.GetY(), av.GetZ()],
      active: bodyInterface.IsActive(rec.bodyId),
    };
  }

  function setBodyTransform(id, position, rotation) {
    const rec = bodies.get(id);
    if (!rec || rec.kind === 'character') return;
    const p = new Jolt.RVec3((+position[0] || 0) + rec.offset[0], (+position[1] || 0) + rec.offset[1], (+position[2] || 0) + rec.offset[2]);
    const q = eulerToQuat(rotation || [0, 0, 0]);
    const r = new Jolt.Quat(q.x, q.y, q.z, q.w);
    bodyInterface.SetPositionAndRotation(rec.bodyId, p, r, Jolt.EActivation_Activate);
    Jolt.destroy(p);
    Jolt.destroy(r);
  }

  function setBodyVelocity(id, vel) {
    const rec = bodies.get(id);
    if (!rec || rec.kind === 'character') return;
    const v = new Jolt.Vec3(+vel[0] || 0, +vel[1] || 0, +vel[2] || 0);
    bodyInterface.SetLinearVelocity(rec.bodyId, v);
    Jolt.destroy(v);
  }

  function applyImpulse(id, imp) {
    const rec = bodies.get(id);
    if (!rec || rec.kind === 'character') return;
    const v = new Jolt.Vec3(+imp[0] || 0, +imp[1] || 0, +imp[2] || 0);
    bodyInterface.AddImpulse(rec.bodyId, v);
    Jolt.destroy(v);
  }

  function feetOf(id) {
    const rec = bodies.get(id);
    if (!rec) return null;
    if (rec.kind === 'character') {
      const p = rec.character.GetPosition();
      return {
        x: p.GetX(),
        y: p.GetY() - rec.feetOffset,
        z: p.GetZ(),
        grounded: !!rec.grounded,
      };
    }
    const p = bodyInterface.GetPosition(rec.bodyId);
    return { x: p.GetX(), y: p.GetY(), z: p.GetZ(), grounded: false };
  }

  function teleport(id, feet) {
    const rec = bodies.get(id);
    if (!rec) return;
    const nx = +feet[0] || 0;
    const ny = (+feet[1] || 0) + (rec.feetOffset || 0);
    const nz = +feet[2] || 0;
    const p = new Jolt.RVec3(nx, ny, nz);
    if (rec.kind === 'character') {
      rec.character.SetPosition(p);
      const z = new Jolt.Vec3(0, 0, 0);
      rec.character.SetLinearVelocity(z);
      Jolt.destroy(z);
      if (rec.proxyBodyId) {
        const q = new Jolt.Quat(0, 0, 0, 1);
        bodyInterface.SetPositionAndRotation(rec.proxyBodyId, p, q, Jolt.EActivation_Activate);
        Jolt.destroy(q);
      }
      rec.pending = null;
    } else {
      bodyInterface.SetPosition(rec.bodyId, p, Jolt.EActivation_Activate);
    }
    Jolt.destroy(p);
  }

  function castRay(origin, dir, maxDist = 100, ignoreIds = null) {
    const ox = Array.isArray(origin) ? +origin[0] : +origin.x || 0;
    const oy = Array.isArray(origin) ? +origin[1] : +origin.y || 0;
    const oz = Array.isArray(origin) ? +origin[2] : +origin.z || 0;
    const dNorm = normVec3(Array.isArray(dir) ? dir : [dir.x, dir.y, dir.z], [0, -1, 0]);
    const dist = Math.max(0.001, +maxDist || 100);

    const oVec = new Jolt.RVec3(ox, oy, oz);
    const dVec = new Jolt.Vec3(dNorm[0] * dist, dNorm[1] * dist, dNorm[2] * dist);
    const ray = new Jolt.RRayCast(oVec, dVec);
    const raySettings = new Jolt.RayCastSettings();
    const collector = new Jolt.CastRayClosestHitCollisionCollector();
    const bpFilter = new Jolt.BroadPhaseLayerFilter();
    const objFilter = new Jolt.ObjectLayerFilter();
    const bodyFilter = new Jolt.IgnoreMultipleBodiesFilter();
    if (ignoreIds && ignoreIds.length) {
      for (const id of ignoreIds) {
        const r = bodies.get(id);
        if (r?.bodyId) bodyFilter.IgnoreBody(r.bodyId);
        if (r?.proxyBodyId) bodyFilter.IgnoreBody(r.proxyBodyId);
      }
    }
    const shapeFilter = new Jolt.ShapeFilter();

    physicsSystem.GetNarrowPhaseQuery().CastRay(ray, raySettings, collector, bpFilter, objFilter, bodyFilter, shapeFilter);

    let out = null;
    if (collector.HadHit()) {
      const hit = collector.mHit;
      const frac = hit.mFraction;
      const toi = frac * dist;
      const numId = hit.mBodyID.GetIndexAndSequenceNumber();
      const hitId = byBodyId.get(numId) || null;
      out = {
        id: hitId,
        toi,
        fraction: frac,
        point: {
          x: ox + dNorm[0] * toi,
          y: oy + dNorm[1] * toi,
          z: oz + dNorm[2] * toi,
        },
      };
    }

    Jolt.destroy(oVec);
    Jolt.destroy(dVec);
    Jolt.destroy(ray);
    Jolt.destroy(raySettings);
    Jolt.destroy(collector);
    Jolt.destroy(bpFilter);
    Jolt.destroy(objFilter);
    Jolt.destroy(bodyFilter);
    Jolt.destroy(shapeFilter);
    return out;
  }

  function castShape(shapeSpec, origin, dir, maxDist = 50, ignoreIds = null) {
    const shape = buildShape(shapeSpec || { shape: 'sphere', size: [0.3, 0.3, 0.3] });
    if (!shape) return null;
    const ox = Array.isArray(origin) ? +origin[0] : +origin.x || 0;
    const oy = Array.isArray(origin) ? +origin[1] : +origin.y || 0;
    const oz = Array.isArray(origin) ? +origin[2] : +origin.z || 0;
    const dNorm = normVec3(Array.isArray(dir) ? dir : [dir.x, dir.y, dir.z], [0, -1, 0]);
    const dist = Math.max(0.001, +maxDist || 50);

    const startPos = new Jolt.RVec3(ox, oy, oz);
    const startMat = Jolt.RMat44.prototype.sTranslation(startPos);
    const scaleVec = new Jolt.Vec3(1, 1, 1);
    const dirVec = new Jolt.Vec3(dNorm[0] * dist, dNorm[1] * dist, dNorm[2] * dist);
    const shapeCast = new Jolt.RShapeCast(shape, scaleVec, startMat, dirVec);
    const scSettings = new Jolt.ShapeCastSettings();
    const baseOffset = new Jolt.RVec3(0, 0, 0);
    const collector = new Jolt.CastShapeClosestHitCollisionCollector();
    const bpFilter = new Jolt.BroadPhaseLayerFilter();
    const objFilter = new Jolt.ObjectLayerFilter();
    const bodyFilter = new Jolt.IgnoreMultipleBodiesFilter();
    if (ignoreIds && ignoreIds.length) {
      for (const id of ignoreIds) {
        const r = bodies.get(id);
        if (r?.bodyId) bodyFilter.IgnoreBody(r.bodyId);
        if (r?.proxyBodyId) bodyFilter.IgnoreBody(r.proxyBodyId);
      }
    }
    const shapeFilter = new Jolt.ShapeFilter();

    physicsSystem.GetNarrowPhaseQuery().CastShape(
      shapeCast, scSettings, baseOffset, collector, bpFilter, objFilter, bodyFilter, shapeFilter
    );

    let out = null;
    if (collector.HadHit()) {
      const hit = collector.mHit;
      const frac = hit.mFraction;
      const toi = frac * dist;
      const numId = hit.mBodyID2.GetIndexAndSequenceNumber();
      const hitId = byBodyId.get(numId) || null;
      const cp = hit.mContactPointOn2;
      out = {
        id: hitId,
        toi,
        fraction: frac,
        point: { x: cp.GetX(), y: cp.GetY(), z: cp.GetZ() },
      };
    }

    Jolt.destroy(startPos);
    Jolt.destroy(startMat);
    Jolt.destroy(scaleVec);
    Jolt.destroy(dirVec);
    Jolt.destroy(shapeCast);
    Jolt.destroy(scSettings);
    Jolt.destroy(baseOffset);
    Jolt.destroy(collector);
    Jolt.destroy(bpFilter);
    Jolt.destroy(objFilter);
    Jolt.destroy(bodyFilter);
    Jolt.destroy(shapeFilter);
    shape.Release();
    return out;
  }

  function overlapSphere(center, radius) {
    const r = Math.max(0.02, +radius || 0.3);
    const hit = castShape({ shape: 'sphere', size: [r, r, r] }, center, [0, -1, 0], 0.001,
      [...bodies.values()].filter((b) => b.kind === 'character' || b.sensor).map((b) => b.id)
    );
    return !!(hit && hit.fraction <= 0.001);
  }

  function drainEvents() {
    if (!eventQueue.length) return [];
    return eventQueue.splice(0, eventQueue.length);
  }

  function setGravity(gNext) {
    const ng = normalizeGravity(gNext);
    const v = new Jolt.Vec3(ng.x, ng.y, ng.z);
    physicsSystem.SetGravity(v);
    Jolt.destroy(v);
  }

  function idAt(numId) {
    return byBodyId.get(numId) || null;
  }

  function listDynamicIds() {
    const out = [];
    for (const [id, rec] of bodies.entries()) {
      if (rec.kind === 'dynamic') out.push(id);
    }
    return out;
  }

  function destroy() {
    for (const id of [...constraints.keys()]) removeConstraint(id);
    for (const id of [...bodies.keys()]) removeBody(id);
    Jolt.destroy(contactListener);
    Jolt.destroy(joltInterface);
  }

  return {
    engine: 'jolt',
    version: '1.1.2',
    Jolt,
    joltInterface,
    physicsSystem,
    bodyInterface,
    initMs,
    bodies,
    constraints,
    addBody,
    addCollider,
    removeBody,
    addConstraint,
    removeConstraint,
    addRagdoll,
    addCharacter,
    moveCharacter,
    step,
    bodyTransform,
    setBodyTransform,
    setBodyVelocity,
    applyImpulse,
    feetOf,
    teleport,
    castRay,
    castShape,
    overlapSphere,
    drainEvents,
    setGravity,
    idAt,
    listDynamicIds,
    destroy,
    get ready() { return true; },
  };
}
