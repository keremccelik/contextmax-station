/* Halden Cross, live: the movers. Trains, lifts, escalator steps, gate flaps, street traffic and the crowd.

   Everything here is a function of the replay's playhead, not of elapsed time. The page hands update() the
   fractional playhead p (in ticks) and the playback speed; from them come a stage clock S (real seconds at the
   current speed), a machine clock M that the trains, lifts and traffic loop on (a 20 s loop, as in the
   Blender scene the model comes from) and the distance E the escalator steps have run. Scrubbing either way, pausing and switching
   worlds therefore land on one definite picture. Only a change of speed starts a new epoch: the clocks carry on
   from where they are and the crowd is laid out afresh.

   A tick is ten minutes of the station shown in 0.7 to 6 seconds in a replay (three minutes when live), so the pace is theatrical: people walk about
   3 units a second at 1x and faster at higher speeds, the escalators carry them at their walking pace, and the
   machines run a little fast too (paceFor). A visit of a few minutes takes several ticks to cross the stage.

   The crowd is one run's visits (../live/people.json, built by tools/build_people.py from the run's events): each
   visit is a list of legs on the walk graph, once per world where the worlds differ. A sample of the visits is
   shown, the same people in both worlds; visits that differ between the worlds or stop at a business are sampled
   more often (see `sample`). A figure starts a little before its visit's time, steps off the nearest train or
   bus with open doors, waits for the lift, the zebra, its train or its bus, and is hidden only inside a shop
   door, a train, a bus or beyond a cut face of the model.

   Movers are not in the lightmaps, so they get a soft ambient term (emissive = own colour) per look on top of the
   key light, and their lamps and windows glow by night. */
import * as THREE from 'three';

const T = 20.0, PI = Math.PI;
const smooth = x => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const mod = (a, n) => ((a % n) + n) % n;
function doorAmount(u, tOpen, tClose, ramp = 0.7, period = T) {   // open fraction at phase u; wraps
  const span = mod(tClose - tOpen, period), a = mod(u - tOpen, period);
  if (a >= span) return 0;
  return Math.min(smooth(a / ramp), smooth((span - a) / ramp));
}
const windowAfter = (m, a, b) => mod(m - a, T) <= mod(b - a, T) ? m : m + mod(a - m, T);   // m if its phase is in [a, b], else the next a
function hash(a, b) {                                            // a number in [0, 1) fixed by two integers
  let x = Math.imul(a + 1, 0x9E3779B1) ^ Math.imul(b + 1, 0x85EBCA6B);
  x ^= x >>> 15; x = Math.imul(x, 0x2C1B3C6D); x ^= x >>> 12; x = Math.imul(x, 0x297A2D39); x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

/* The pace of the stage at a playback speed: walking speed (units / s), machine rate, escalator speed. */
function paceFor(msPerTick) {
  // tau: seconds a tick is on stage. Up to 6 s the pace is theatrical (k > 1 hurries everyone). A slower tick, as on
  // the live broadcast, runs the machines at their own speed and lets people stroll, so more of them share the stage.
  const tau = clamp(msPerTick / 1000, 0.25, 600), k = 6 / Math.min(tau, 6), v = 3.0 * (6 / clamp(tau, 0.25, 20)) ** 0.55;
  return { tau, v, rho: k ** 0.45, vE: Math.min(0.7 * 3.0 * k ** 0.55, 4.5) };
}

/* Trains. A eastbound on the back track, B westbound on the front track, B 10 s later. */
const TR = { ARRIVE: 5.0, OPEN: 5.5, CLOSE: 11.8, DEPART: 12.3, GONE: 17.5 };
const STOP_X = -6.0, HALF = 9.6 + 9.4 / 2, WEST = -37.7 - HALF - 0.4, EAST = 30.0 + HALF + 0.4;
const TRAINS = { A: { z: 7.4, phase: 0, xIn: WEST, xOut: EAST, rot: 0 }, B: { z: 15.4, phase: 10, xIn: EAST, xOut: WEST, rot: PI } };
const TRACKS = ['A', 'B'];
const DOORS_OPEN = TR.OPEN + 0.8, DOORS_SHUT = TR.CLOSE - 0.8;   // fully open between these (6.3 .. 11.0)
const SERVICE = { 'good service': 1, 'minor delays': 0.66, 'delays': 0.5, 'severe delays': 0.33 };   // share of trains that run, if the replay gives no interval
function trainState(u) {                                         // u: seconds since this train's arrival began
  if (u < TR.ARRIVE) { const k = u / TR.ARRIVE; return [1 - (1 - k) ** 2, 0, 'in']; }
  if (u < TR.DEPART) return [1, doorAmount(u, TR.OPEN, TR.CLOSE, 0.8, 1e9), 'stop'];
  if (u < TR.GONE) { const k = (u - TR.DEPART) / (TR.GONE - TR.DEPART); return [k * k, 0, 'out']; }
  return [0, 0, 'gone'];
}

/* Lifts. The cab waits 6 s at each level. */
const LIFT_PHASE = [0, 10], Z0 = 6.04, Z1 = 12.2;
function liftY(u) {
  if (u < 4.5 || u >= 18.5) return Z0;
  if (u < 8.5) return Z0 + (Z1 - Z0) * smooth((u - 4.5) / 4);
  if (u < 14.5) return Z1;
  return Z1 - (Z1 - Z0) * smooth((u - 14.5) / 4);
}

/* Street. Pedestrians start over a zebra inside these loop phases; the bus stands 8.0 .. 15.0. */
const ZEBRA = { 2: [9.4, 13.4], 3: [15.7, 22.0] };
const BUS_STAND = [8.0, 15.0], BUS_DOORS = [8.6, 14.6], BUS_OPEN = [9.2, 14.0];
const GATE_Z = 1.95, Y_PLAT = 1.05, Y_HALL = 6.0, Y_ROAD = 12.23;
const ramp = (v, edge, w = 0.16) => smooth((v - (edge - w * 0.5)) / w);
function streetY(x, z) {                                         // walking surface at street level
  const y = -z;
  if (x < -25.5 && y < 26.5) return 12.23 + 0.11 * (1 - ramp(x, -29.2));
  if (y > 26.2) {
    let h = 12.23 + 0.11 * ramp(y, 30.2);
    if (x > -8.5 && y < 26.75) h += 0.11 * (ramp(y, 26.28) - ramp(y, 26.62));
    return h;
  }
  return 12.215 + 0.235 * ramp(x, -19.6) * (1 - ramp(x, -6.5)) * ramp(y, 22.25) * (1 - ramp(y, 24.2));
}
function openSky(x, y, z) {                                      // where an umbrella is up
  if (y < 12) return false;
  if (x > -19.2 && x < -12.3 && z > -24.4 && z < -22.4) return false;       // under the bus shelter
  return !(z < -32.2 || x < -31.2 || z > -3.9);                              // in a shop doorway, the lift or on the escalator
}

/* How much each look lights the movers without a lightmap, and how strongly their own lamps glow. */
const AMBIENT = { sunny: 0.42, overcast: 0.5, rain: 0.42, dusk: 0.3, night: 0.16 };
const LAMPS = { sunny: 0, overcast: 0.15, rain: 0.8, dusk: 1.2, night: 2.0 };
const GLOW = { 'emit-vehicle-glass': 0.3, 'emit-interior-warm': 0.5, 'emit-headlamp': 1.0, 'emit-taillamp': 1.0, 'emit-taxi-sign': 0.8 };

/* A road lane: a polyline addressed by arc length. */
function makeLane(points) {
  const n = points.length, x = new Float32Array(n), z = new Float32Array(n), s = new Float32Array(n);
  for (let i = 0; i < n; i++) { x[i] = points[i][0]; z[i] = points[i][2]; if (i) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]); }
  const lane = { len: s[n - 1], px: 0, pz: 0 };
  lane.at = q => {
    q = clamp(q, 0, lane.len); let i = 1; while (i < n - 1 && s[i] < q) i++;
    const k = (q - s[i - 1]) / Math.max(1e-9, s[i] - s[i - 1]);
    lane.px = x[i - 1] + (x[i] - x[i - 1]) * k; lane.pz = z[i - 1] + (z[i] - z[i - 1]) * k;
  };
  lane.near = (qx, qz) => {
    let best = 1e18, at = 0;
    for (let i = 1; i < n; i++) {
      const ax = x[i] - x[i - 1], az = z[i] - z[i - 1], k = clamp(((qx - x[i - 1]) * ax + (qz - z[i - 1]) * az) / Math.max(1e-12, ax * ax + az * az), 0, 1);
      const d = Math.hypot(x[i - 1] + ax * k - qx, z[i - 1] + az * k - qz);
      if (d < best) { best = d; at = s[i - 1] + k * (s[i] - s[i - 1]); }
    }
    return at;
  };
  return lane;
}
class Drive {                                                    // distance s(t) from constant-acceleration pieces
  constructor(t0, s0 = 0, v0 = 0) { this.k = [[t0, s0, v0]]; }
  get last() { return this.k[this.k.length - 1]; }
  get t0() { return this.k[0][0]; }
  get t1() { return this.last[0]; }
  cruiseTo(s) { const [t, s0, v] = this.last; if (s > s0 + 1e-9) this.k.push([t + (s - s0) / v, s, v]); return this; }
  accelTo(v1, a) { const [t, s0, v] = this.last, dt = Math.abs(v1 - v) / a; if (dt > 1e-9) this.k.push([t + dt, s0 + 0.5 * (v + v1) * dt, v1]); return this; }
  slowBy(sAt, v1, a) {
    const [, s0, v] = this.last, d = (v * v - v1 * v1) / (2 * a);
    if (sAt - s0 > d) this.cruiseTo(sAt - d); else a = (v * v - v1 * v1) / (2 * Math.max(1e-6, sAt - s0));
    return this.accelTo(v1, a);
  }
  waitUntil(t1) { const [, s0] = this.last; this.k.push([t1, s0, 0]); return this; }
  at(t) {
    const k = this.k;
    if (t <= k[0][0]) return k[0][1];
    if (t >= this.t1) return this.last[1];
    let i = 0; while (k[i + 1][0] <= t) i++;
    const [ta, sa, va] = k[i], [tb, , vb] = k[i + 1], dt = t - ta;
    return sa + va * dt + 0.5 * ((vb - va) / (tb - ta)) * dt * dt;
  }
}
/* The street's loop. opt: a vehicle that may stay away when the station is quiet. */
function buildTraffic(paths) {
  const L = k => makeLane(paths.lanes[k].points), hold = k => paths.vehicle_holds[k].vehicle_centre;
  const east = L('north_eastbound'), west = L('north_westbound'), south = L('north_westbound_turning_south'), north = L('west_northbound_turning_west'), bay = L('north_westbound_bus_bay');
  const v = 7.5, V = [], add = (file, lane, tl, opt, clones = 1) => V.push({ file, lane, tl, opt, clones });
  add('car-blush', east, new Drive(18.0, 0, v).cruiseTo(east.len), true);
  add('taxi-plum', east, new Drive(1.5, 0, v).cruiseTo(east.len), true);
  let h = hold('north_eastbound_zebra');                         // the van waits at the zebra for people to cross
  add('van-clay', east, new Drive(5.0, 0, v).slowBy(east.near(h[0], h[2]), 0, 4).waitUntil(17.4).accelTo(v, 3).cruiseTo(east.len), false);
  const stop = paths.bus_bay.stop_centre, sBay = bay.near(stop[0], stop[2]);
  const shift = BUS_STAND[0] - new Drive(0, 0, 6.5).slowBy(sBay, 0, 2.2).t1;                 // at the stop when the stand begins
  add('bus', bay, new Drive(shift, 0, 6.5).slowBy(sBay, 0, 2.2).waitUntil(BUS_STAND[1]).accelTo(6.5, 1.6).cruiseTo(bay.len), false, 2);
  let sTurn = south.near(-24.6, -27.5);
  add('car-lilac', south, new Drive(3.0, 0, v).slowBy(sTurn, 2.8, 4).cruiseTo(sTurn + 3.4).accelTo(7, 3).cruiseTo(south.len), true);
  h = hold('north_westbound_zebra');
  add('taxi-plum', west, new Drive(9.0, 0, v).slowBy(west.near(h[0], h[2]), 0, 4).waitUntil(17.4).accelTo(v, 3).cruiseTo(west.len), false);
  h = hold('west_northbound_zebra'); sTurn = north.near(-28.3, -26.0);
  add('car-sage', north, new Drive(17.5, 0, 7).slowBy(north.near(h[0], h[2]), 0, 4).waitUntil(26.5).accelTo(5, 3).slowBy(sTurn, 2.8, 4).cruiseTo(sTurn + 3.4).accelTo(v, 3).cruiseTo(north.len), false, 2);
  add('car-bloom', north, new Drive(9.0, 0, 7).slowBy(sTurn, 2.8, 4).cruiseTo(sTurn + 3.4).accelTo(v, 3).cruiseTo(north.len), true);
  return V;
}

/* One escalator. u runs from the foot along the floor; the steps wrap round under the landings. */
function makeEsc(def) {
  const ulen = Math.abs(def.head[0] - def.foot[0]), p = def.step_pitch, nTot = Math.ceil(ulen / p) + 1;
  return { x0: def.foot[0], sx: def.head[0] >= def.foot[0] ? 1 : -1, ulen, flat: def.flat_landing, p, nTot, cyc: nTot * p, ya: def.foot[1], dy: def.head[1] - def.foot[1],
    run: ulen - 2 * def.flat_landing, z: def.Z, d: def.direction === 'up' ? 1 : -1 };
}
const escY = (e, u) => e.ya + e.dy * clamp((u - e.flat) / e.run, 0, 1);

/* Several meshes as one geometry in the frame `base`, material colours baked into a vertex colour; with `glow`,
   the lamp materials (emit-*) also carry their light as a second colour. */
function merge(meshes, base, glow) {
  let nv = 0, ni = 0;
  for (const m of meshes) { nv += m.geometry.attributes.position.count; ni += m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), glo = glow ? new Float32Array(nv * 3) : null;
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  const mat = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  let vo = 0, io = 0;
  for (const m of meshes) {
    mat.multiplyMatrices(base, m.matrixWorld); nm.getNormalMatrix(mat);
    const g = m.geometry, P = g.attributes.position, N = g.attributes.normal, c = m.material.color, name = m.material.name || '';
    const k = glow && name.startsWith('emit-') ? (GLOW[name] ?? 0.6) : 0, e = m.material.emissive;
    for (let i = 0; i < P.count; i++) {
      const o = (vo + i) * 3;
      v.fromBufferAttribute(P, i).applyMatrix4(mat); pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
      if (N) { v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor[o] = v.x; nor[o + 1] = v.y; nor[o + 2] = v.z; }
      col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
      if (k) { glo[o] = e.r * k; glo[o + 1] = e.g * k; glo[o + 2] = e.b * k; }
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[io++] = g.index.getX(i) + vo; else for (let i = 0; i < P.count; i++) idx[io++] = vo + i;
    vo += P.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3)); if (glo) out.setAttribute('glow', new THREE.BufferAttribute(glo, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}
const meshesOf = (root, skip) => { const out = []; root.traverse(o => { if (o.isMesh && !(skip && skip(o))) out.push(o); }); return out; };

/* An instance matrix: turn h about Y, lean r about the forward axis, scale, place. */
function put(a, i, x, y, z, h, r, sx, sy, sz) {
  const c = Math.cos(h), s = Math.sin(h), cr = Math.cos(r), sr = Math.sin(r), o = i * 16;
  a[o] = c * sx; a[o + 1] = 0; a[o + 2] = -s * sx; a[o + 3] = 0;
  a[o + 4] = s * sr * sy; a[o + 5] = cr * sy; a[o + 6] = c * sr * sy; a[o + 7] = 0;
  a[o + 8] = s * cr * sz; a[o + 9] = -sr * sz; a[o + 10] = c * cr * sz; a[o + 11] = 0;
  a[o + 12] = x; a[o + 13] = y; a[o + 14] = z; a[o + 15] = 1;
}

const K_WALK = 0, K_STAND = 1, K_RIDE = 2;                       // the pieces of a figure's timeline
const E_GATE = 1, E_ZEBRA_N = 2, E_ZEBRA_W = 3, E_ESC = 10, E_LIFT = 20, A_EXIT = 0, A_HIDE = 1, A_LINGER = 2;   // as tools/build_people.py writes them
const FIG_CAP = 96, UMB_CAP = 160, BEAD_CAP = 48;
const sample = { target: 260, weight: 2.2 };                     // figures on stage at the busiest moment; how much likelier a visit that differs or shops is shown

export async function createMovers({ scene, loader, EXP }) {
  const here = f => new URL(f, import.meta.url).href;
  const json = (url, need) => fetch(url).then(r => r.ok ? r.json() : null).catch(() => null).then(d => { if (!d && need) throw new Error('movers: no ' + url); return d; });
  const glb = name => loader.loadAsync(EXP + 'movers/' + name + '.glb');
  const VEHICLES = ['bus', 'car-blush', 'car-lilac', 'car-sage', 'car-bloom', 'taxi-plum', 'van-clay'];
  const [paths, people, replay, trainGltf, liftGltf, figGltf, umbGltf, stepGltf, gateGltf, ...vehGltf] = await Promise.all([
    json(EXP + 'paths.json', true), json(here('../live/people.json')), json(here('./replay.json')),
    glb('train'), glb('lifts'), glb('figures'), glb('umbrellas'), glb('escalator-steps'), glb('gates'), ...VEHICLES.map(glb)]);

  const cut = paths.model_cut;
  const clip = [new THREE.Plane(new THREE.Vector3(1, 0, 0), 37.7), new THREE.Plane(new THREE.Vector3(-1, 0, 0), 30.0)];
  const street = [new THREE.Plane(new THREE.Vector3(1, 0, 0), -cut.X_min), new THREE.Plane(new THREE.Vector3(-1, 0, 0), cut.X_max), new THREE.Plane(new THREE.Vector3(0, 0, -1), cut.Z_max)];
  const plain = [], lamps = [];
  function dress(root, clipped) {
    root.traverse(o => {
      if (!o.isMesh) return;
      const src = o.material, name = src.name || '';
      const lamp = name.startsWith('emit-');
      const m = new THREE.MeshLambertMaterial({ name, color: src.color, transparent: src.transparent, opacity: src.opacity });
      if (name.includes('glass')) { m.transparent = true; m.opacity = Math.min(m.opacity, 0.55); }
      m.emissive.copy(lamp && src.emissive.getHex() ? src.emissive : src.color);
      if (clipped) m.clippingPlanes = clip;
      (lamp ? lamps : plain).push(m);
      o.material = m; o.castShadow = true; o.receiveShadow = !lamp;
    });
  }
  /* One material for everything merged or instanced: the vertex colour is the paint, the ambient term follows it,
     and (vehicles) the lamps add their own light by look. Cut at the model's faces, shadows included. */
  const lampLevel = { value: 0 };
  function paint(glow) {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xffffff });
    m.clippingPlanes = street; m.clipShadows = true;
    m.onBeforeCompile = sh => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n\ttotalEmissiveRadiance *= diffuseColor.rgb;' + (glow ? '\n\ttotalEmissiveRadiance += vGlow * uLamp;' : ''));
      if (!glow) return;
      sh.uniforms.uLamp = lampLevel;
      sh.vertexShader = 'attribute vec3 glow;\nvarying vec3 vGlow;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvGlow = glow;');
      sh.fragmentShader = 'varying vec3 vGlow;\nuniform float uLamp;\n' + sh.fragmentShader;
    };
    m.customProgramCacheKey = () => 'halden-movers-' + (glow ? 'lamps' : 'paint');
    plain.push(m);
    return m;
  }
  const paintMat = paint(false), lampMat = paint(true), ID = new THREE.Matrix4();
  for (const g of [figGltf, umbGltf, stepGltf, ...vehGltf]) g.scene.updateMatrixWorld(true);
  function instanced(geometry, cap, shadow) {
    const m = new THREE.InstancedMesh(geometry, paintMat, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.count = 0; m.castShadow = shadow; m.receiveShadow = true;
    scene.add(m); return m;
  }

  /* ------------------------------------------------------------ clocks */
  const dbg = { force: null, ms: 0, worst: 0 };                            // ms: what the last update() cost; worst: the dearest so far
  const NT = replay?.ticks?.length ?? 0;
  const WET = replay?.ticks ? Uint8Array.from({ length: NT + 2 }, (_, i) => (replay.ticks[i]?.rain_mm_h ?? 0) >= 0.2 ? 1 : 0) : null;   // rain enough for an umbrella, per tick
  /* The ticks the page plays, as live3d.js picks them (both worlds, none excluded): it wraps from the last to the first. */
  const PLAYED = (() => {
    const on = replay?.worlds?.on, off = replay?.worlds?.off; if (!on || !off) return null;
    const skip = new Set(replay.excluded?.ticks ?? []), offT = new Set(off.map(r => r.t)), t = on.map(r => r.t).filter(x => offT.has(x) && !skip.has(x));
    return t.length ? { first: Math.min(...t), last: Math.max(...t), span: Math.max(...t) + 1 - Math.min(...t) } : null;
  })();
  const ep = { ms: 0, tau: 2, v: 5.5, rho: 1.6, vE: 3.8, pa: 0, Ma: 0, Ea: 0 };   // the epoch: pace, and where the clocks stood when it began
  const ep0 = { on: false, tau: 2, rho: 1.6, pa: 0, Ma: 0 };   // the epoch before it: machine times from before the change still map to its ticks
  let P = 0, S = 0, M = 0, E = 0;
  const mOf = s => ep.Ma + s * ep.rho, sOfM = m => (m - ep.Ma) / ep.rho, sOfP = p => (p - ep.pa) * ep.tau;
  const tickAtM = (m, n) => clamp(Math.floor(m < ep.Ma && ep0.on ? ep0.pa + (m - ep0.Ma) / ep0.rho / ep0.tau : ep.pa + sOfM(m) / ep.tau), 0, n - 1);   // the tick a machine time falls in, for a table of n ticks

  /* Which trains run. The replay gives the interval between trains per tick; the shortest one is "every train of
     the loop", a longer one leaves trains out evenly. */
  let service = null;
  if (NT) {
    const every = replay.ticks.map(t => t.train_every_min), base = Math.min(...every.filter(x => x > 0));
    service = Float32Array.from(replay.ticks, (t, i) => every[i] > 0 && isFinite(base) ? clamp(base / every[i], 0.12, 1) : SERVICE[t.line_status] ?? 1);
  }
  function trainRuns(k, n) {                                     // does train n of track k run?
    if (!service) return true;
    const f = service[tickAtM(TRAINS[TRACKS[k]].phase + n * T, NT)];   // decided when the train's slot begins, so a change of epoch never takes away a train already on its way in
    if (f > 0.999) return true;
    const a = n + k * 0.5;
    return Math.floor((a + 1) * f) > Math.floor(a * f);
  }
  const win = { k: 0, o: 0, c: 0 };                              // a train with its doors fully open from o to c (machine seconds)
  function trainNear(m) {                                        // the one nearest to m, either track
    let best = 1e18;
    for (let k = 0; k < 2; k++) {
      const ph = TRAINS[TRACKS[k]].phase, n0 = Math.round((m - ph - 8.65) / T);
      for (let d = 0, found = false; d < 9 && !found; d++) for (let sg = -1; sg <= 1; sg += 2) {
        if ((!d && sg > 0) || !trainRuns(k, n0 + sg * d)) continue;
        found = true;
        const n = n0 + sg * d, gap = Math.abs(ph + n * T + 8.65 - m);
        if (gap < best) { best = gap; win.k = k; win.o = ph + n * T + DOORS_OPEN; win.c = ph + n * T + DOORS_SHUT; }
      }
    }
    if (best > 1e17) { win.k = 0; win.o = Math.round((m - 8.65) / T) * T + DOORS_OPEN; win.c = win.o + DOORS_SHUT - DOORS_OPEN; }
  }
  function trainAfter(k, m, need) {                              // the first train of track k one can still board at m, needing `need` to get in
    const ph = TRAINS[TRACKS[k]].phase;
    for (let n = Math.floor((m - ph) / T), i = 0; i < 40; i++, n++) {
      const c = ph + n * T + DOORS_SHUT;
      if (c - need >= m && trainRuns(k, n)) { win.k = k; win.o = ph + n * T + DOORS_OPEN; win.c = c; return; }
    }
    win.k = k; win.o = m; win.c = m + need;
  }

  /* ------------------------------------------------------------ trains, lifts, gates, steps */
  const trains = {};
  for (const [key, tr] of Object.entries(TRAINS)) {
    const root = key === 'A' ? trainGltf.scene : trainGltf.scene.clone(true);
    dress(root, true);
    root.rotation.y = tr.rot; root.position.set(tr.xOut, 0, tr.z); root.visible = false;
    const doors = []; root.traverse(o => { if (o.userData.closed_local_x !== undefined) doors.push(o); });
    scene.add(root);
    trains[key] = { root, doors, u: 0 };
  }
  const liftRoot = liftGltf.scene; dress(liftRoot, false); scene.add(liftRoot);
  const cabs = [0, 1].map(i => liftRoot.getObjectByName('lift-cab-' + i));
  const cables = [0, 1].map(i => [0, 1, 2].map(k => liftRoot.getObjectByName(`lift-cable-${i}-${k}`)));
  const doorsOf = (i, level) => ['L', 'R'].map(s => liftRoot.getObjectByName(`lift-door-${i}-${level}-${s}`));
  const liftDoors = [0, 1].map(i => ({ hall: doorsOf(i, 'hall'), square: doorsOf(i, 'square') }));
  const cabXZ = [0, 1].map(i => paths.lifts[i].cab_centre_XZ);

  dress(gateGltf.scene, false); scene.add(gateGltf.scene);
  const flaps = [], gateOpen = new Float32Array(8);
  for (let i = 0; i < 8; i++) { const f = gateGltf.scene.getObjectByName('gate-flap-' + i); if (f) { f.traverse(o => { o.castShadow = false; }); flaps.push({ f, x0: f.userData.x0 ?? f.position.x, i }); } }

  const escNames = Object.keys(paths.escalators), escs = escNames.map(n => makeEsc(paths.escalators[n]));
  const steps = escNames.map((n, i) => {
    const node = stepGltf.scene.getObjectByName('escalator-step-' + n);
    return node ? instanced(merge(meshesOf(node), ID, false), escs[i].nTot, false) : null;
  });
  function poseSteps() {
    for (let i = 0; i < escs.length; i++) {
      const e = escs[i], mesh = steps[i]; if (!mesh) continue;
      const a = mesh.instanceMatrix.array; let n = 0;
      for (let k = 0; k < e.nTot; k++) {
        const u = mod(k * e.p + e.d * E, e.cyc);
        if (u > 0.26 && u < e.ulen - 0.26) put(a, n++, e.x0 + e.sx * u, escY(e, u + e.p * 0.5) + 0.01, e.z, 0, 0, 1, 1, 1);   // drawn only on the visible run
      }
      mesh.count = n; mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /* ------------------------------------------------------------ street traffic */
  const vehGeo = {}, busDoors = [];
  VEHICLES.forEach((name, i) => {
    const root = vehGltf[i].scene, isDoor = o => { for (let q = o; q; q = q.parent) if (q.userData.closed_local_x !== undefined) return true; return false; };
    vehGeo[name] = merge(meshesOf(root, isDoor), ID, true);
    if (name === 'bus') root.traverse(o => { if (o.userData.closed_local_x !== undefined) busDoors.push({ geo: merge(meshesOf(o), new THREE.Matrix4().copy(o.matrixWorld).invert(), true), pos: o.position.clone(), a: o.userData.closed_local_x, b: o.userData.open_local_x }); });
  });
  const traffic = [];
  buildTraffic(paths).forEach((spec, si) => {
    for (let j = 0; j < spec.clones; j++) {
      const mesh = new THREE.Mesh(vehGeo[spec.file], lampMat); mesh.castShadow = mesh.receiveShadow = true; mesh.visible = false; mesh.frustumCulled = false;
      const doors = spec.file !== 'bus' ? null : busDoors.map(d => { const m = new THREE.Mesh(d.geo, lampMat); m.position.copy(d.pos); m.castShadow = true; mesh.add(m); return { m, a: d.a, b: d.b }; });
      scene.add(mesh); traffic.push({ spec, si, j, mesh, doors });
    }
  });
  let quiet = null;                                              // how busy the station is per tick, 0 .. 1: thins the optional traffic
  function poseTraffic() {
    for (const v of traffic) {
      const tl = v.spec.tl, n = Math.floor((M - tl.t0) / T) - v.j, tau = tl.t0 + mod(M - tl.t0, T) + v.j * T;
      let on = tau < tl.t1;
      if (on && v.spec.opt && quiet && hash(v.si * 7919 + 13, n) > quiet[tickAtM(tl.t0 + n * T, quiet.length)]) on = false;
      v.mesh.visible = on; if (!on) continue;
      const s = tl.at(tau), lane = v.spec.lane;
      lane.at(s - 0.6); const ax = lane.px, az = lane.pz; lane.at(s + 0.6); const bx = lane.px, bz = lane.pz; lane.at(s);
      v.mesh.position.set(lane.px, Y_ROAD, lane.pz); v.mesh.rotation.y = Math.atan2(-(bz - az), bx - ax);
      if (v.doors) { const f = tau > BUS_DOORS[0] && tau < BUS_DOORS[1] ? Math.min(smooth((tau - BUS_DOORS[0]) / 0.6), smooth((BUS_DOORS[1] - tau) / 0.6)) : 0; for (const d of v.doors) d.m.position.x = d.a + (d.b - d.a) * f; }
    }
  }

  /* ------------------------------------------------------------ the crowd */
  const crowd = people && people.visits?.length && (!replay || people.run === replay.run) ? people : null;
  if (people && !crowd) console.warn(`movers: people.json is of run ${people.run}, the replay of ${replay?.run}; no crowd. Run tools/build_people.py for this run.`);
  if (!people) console.warn('movers: no ../live/people.json; no crowd. Run tools/build_people.py.');
  const figs = [], umbs = [];
  let rain = 0, bead = null, drawPeople = () => {}, layOut = () => {}, shownShare = 0, onStage = 0;
  const beadColor = { on: new THREE.Color('#ff4f7d'), off: new THREE.Color('#aeb4cf') };
  if (crowd) {
    for (const coat of crowd.coats) for (const kind of crowd.kinds) {
      const node = figGltf.scene.getObjectByName(`figure-${coat}-${kind}`);
      figs.push(node ? instanced(merge(meshesOf(node), ID, false), FIG_CAP, true) : null);
    }
    for (const c of ['blue', 'clay', 'mustard', 'plum']) { const node = umbGltf.scene.getObjectByName('umbrella-' + c); umbs.push(node ? instanced(merge(meshesOf(node), ID, false), UMB_CAP, true) : null); }
    /* A sale should read at any zoom: the bead never gets smaller on screen than about 0.8 % of the view's width
       (8 CSS px across on a 1000 px view), growing in the world when the view is zoomed out. */
    const beadMat = new THREE.MeshBasicMaterial({ color: beadColor.on });
    beadMat.onBeforeCompile = sh => { sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed *= max(1.0, 0.008 / (projectionMatrix[0][0] * 0.3));'); };
    beadMat.customProgramCacheKey = () => 'halden-bead';
    bead = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.3, 1), beadMat, BEAD_CAP);
    bead.instanceMatrix.setUsage(THREE.DynamicDrawUsage); bead.frustumCulled = false; bead.count = 0; bead.visible = false; scene.add(bead);   // sale beads are switched off: the scores and the timeline carry the sales

    /* the walk graph, as build_people.py checked it */
    const ND = crowd.nodes, nN = ND.length, nx = new Float32Array(nN), ny = new Float32Array(nN), nz = new Float32Array(nN), nl = new Uint8Array(nN), slack = new Float32Array(nN), tag = ND.map(n => n[5]);
    const blocked = new Uint8Array(nN);                          // doors and places beyond the model: ends of a walk, never on the way
    ND.forEach((n, i) => { nx[i] = n[1]; ny[i] = n[2]; nz[i] = n[3]; nl[i] = 'PHS'.indexOf(n[4]); slack[i] = n[6]; blocked[i] = n[5] === 'off' || n[5] === 'bus' || n[5] === 'shop' || n[5].startsWith('train') ? 1 : 0; });
    const id = Object.fromEntries(ND.map((n, i) => [n[0], i]));
    const ED = crowd.edges.slice().sort((a, b) => a[0] - b[0]), nE = ED.length;
    const eStart = new Int32Array(nN + 1), eTo = new Int16Array(nE), eLen = new Float32Array(nE), eKind = new Uint8Array(nE), eGate = new Int8Array(nE);
    ED.forEach((e, i) => { eStart[e[0] + 1]++; eTo[i] = e[1]; eLen[i] = e[2]; eKind[i] = e[3]; eGate[i] = e[4]; });
    for (let i = 0; i < nN; i++) eStart[i + 1] += eStart[i];
    const escOf = crowd.escalators.map(n => escNames.indexOf(n)), escMain = crowd.escalators.map(n => n.startsWith('main')), escUp = crowd.escalators.map(n => crowd.up_escalators.indexOf(n));
    const trainDoor = TRACKS.map(t => Array.from({ length: 16 }, (_, d) => id[`train_${t}_door_${d}`] ?? -1));
    const trees = new Map();
    function tree(src, filt) {                                   // shortest walks from src for one set of route choices
      const key = src * 256 + filt; let t = trees.get(key); if (t) return t;
      const dist = new Float32Array(nN).fill(Infinity), prev = new Int16Array(nN).fill(-1), via = new Int16Array(nN).fill(-1), done = new Uint8Array(nN);
      const gOut = filt & 7, gIn = filt >> 3 & 7, up = filt >> 6 & 1, lift = filt >> 7 & 1;
      dist[src] = 0;
      for (;;) {
        let u = -1, best = Infinity;
        for (let i = 0; i < nN; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
        if (u < 0) break;
        done[u] = 1;
        if (u !== src && blocked[u]) continue;
        for (let e = eStart[u]; e < eStart[u + 1]; e++) {
          const k = eKind[e];
          if (k === E_GATE) { if (eGate[e] !== gOut && eGate[e] !== gIn) continue; }
          else if (k >= E_LIFT) { if (!lift) continue; }
          else if (k >= E_ESC && escMain[k - E_ESC]) { if (lift || (escUp[k - E_ESC] >= 0 && escUp[k - E_ESC] !== up)) continue; }
          const d = best + eLen[e];
          if (d < dist[eTo[e]] - 1e-6) { dist[eTo[e]] = d; prev[eTo[e]] = u; via[eTo[e]] = e; }
        }
      }
      t = { dist, prev, via }; trees.set(key, t); return t;
    }
    const rN = new Int16Array(256), rK = new Uint8Array(256);
    function route(src, dst, filt) {                             // fills rN (nodes) and rK (kind of the edge into each); returns the count, 0 if none
      const t = tree(src, filt);
      if (src !== dst && t.prev[dst] < 0) return 0;
      let n = 0; for (let u = dst; ; u = t.prev[u]) { n++; if (u === src) break; }
      for (let u = dst, i = n - 1; i >= 0; u = t.prev[u], i--) { rN[i] = u; rK[i] = i ? eKind[t.via[u]] : 0; }
      return n;
    }

    /* the visits */
    const VS = crowd.visits, nV = VS.length, p0 = Float32Array.from(VS, v => v[0]), shown = new Uint8Array(nV), dayA = new Float32Array(nV), dayB = new Float32Array(nV);
    const dayFirst = Object.entries(crowd.days).map(([d, t]) => [+d, t]).sort((a, b) => a[1] - b[1]);
    VS.forEach((v, i) => { const k = dayFirst.findIndex(d => d[0] === v[1]); dayA[i] = k < 0 ? 0 : dayFirst[k][1]; dayB[i] = k < 0 || k === dayFirst.length - 1 ? Math.max(NT, p0[nV - 1] + 1) : dayFirst[k + 1][1]; });
    /* The page loops back before the ticks the replay leaves out; figures shrink out there and at each day's end
       (the clock jumps overnight) rather than vanish in the open, over 0.45 s of real time at least. */
    const loopEnd = PLAYED ? PLAYED.last + 1 : Infinity;
    const lastTick = Math.ceil(Math.max(NT, p0[nV - 1] + 1)), rate = new Float32Array(lastTick + 1);
    for (let i = 0; i < nV; i++) rate[Math.floor(p0[i])]++;
    const peak = Math.max(1, ...rate), flagged = VS.reduce((n, v) => n + (v[6] ? 1 : 0), 0) / nV, walkMedian = crowd.walk_median ?? 140;
    quiet = Float32Array.from(rate, (_, i) => { let a = 0, n = 0; for (let k = -3; k <= 3; k++) if (rate[i + k] !== undefined) { a += rate[i + k]; n++; } return 0.25 + 0.75 * Math.sqrt(a / n / peak); });
    let tlOn = new Array(nV), tlOff = new Array(nV), back = 60, fwd = 8, lead = 8, thrFlag = 1000, thrPlain = 1000;
    layOut = () => {                                             // a new epoch: who is shown, how far to look for them, and nothing built yet
      tlOn = new Array(nV); tlOff = new Array(nV);
      const stay = (walkMedian / ep.v + 6) / ep.tau, life = Math.max(1, Math.round(stay));   // ticks a typical figure is on stage
      let busiest = 1, run = 0;
      for (let i = 0; i < rate.length; i++) { run += rate[i] - (i >= life ? rate[i - life] : 0); if (run > busiest) busiest = run; }
      if (stay < 1) busiest = Math.max(1, busiest * stay);       // a slow tick: only part of its arrivals are on stage at once
      const f = clamp(sample.target / busiest, 0.02, 1), ff = Math.min(1, f * sample.weight), fp = clamp((f - flagged * ff) / Math.max(1e-6, 1 - flagged), 0, 1);
      thrFlag = ff * 1000; thrPlain = fp * 1000; shownShare = f;
      let n = 0; for (let i = 0; i < nV; i++) { shown[i] = VS[i][5] < (VS[i][6] ? thrFlag : thrPlain) ? 1 : 0; n += shown[i]; }
      shownShare = n / nV;
      lead = 0.3 * walkMedian / ep.v;
      fwd = (lead + 4 * T / ep.rho) / ep.tau + 1;
      back = (480 / (0.8 * ep.v) + 9 * T / ep.rho + 40) / ep.tau;
    };

    /* building one figure's timeline: pieces of walking, standing and riding, in stage seconds */
    const pX = new Float64Array(64), pZ = new Float64Array(64), pS = new Float64Array(64), oX = new Float64Array(64), oZ = new Float64Array(64), dX = new Float64Array(2048), dZ = new Float64Array(2048);
    let pn = 0, bt = 0, bx = 0, bz = 0, bh = 0, bl = 0, bcab = -1, bv = 1, blat = 0, bvi = 0, fin = 0, salt = 0, pieces = null;
    const begin = () => { pn = 1; pX[0] = bx; pZ[0] = bz; pS[0] = 0; };
    const add = (x, z, sl) => { pX[pn] = x; pZ[pn] = z; pS[pn] = sl; pn++; };
    const addNode = i => add(nx[i], nz[i], slack[i]);
    const rnd = () => hash(bvi, 1000 + salt++);
    function walk(jx, jz, fout) {                                // what is queued becomes one walk: keep left by `blat`, round the corners
      const n = pn; pn = 0;
      oX[0] = pX[0]; oZ[0] = pZ[0];
      for (let j = 1; j < n; j++) {
        let ax = pX[j] - pX[j - 1], az = pZ[j] - pZ[j - 1], l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
        if (j < n - 1) { let cx = pX[j + 1] - pX[j], cz = pZ[j + 1] - pZ[j]; l = Math.hypot(cx, cz) || 1; ax += cx / l; az += cz / l; l = Math.hypot(ax, az); if (l > 0.2) { ax /= l; az /= l; } else { ax = (pX[j] - pX[j - 1]); az = (pZ[j] - pZ[j - 1]); l = Math.hypot(ax, az) || 1; ax /= l; az /= l; } }
        const k = blat * pS[j];
        oX[j] = pX[j] + az * k; oZ[j] = pZ[j] - ax * k;
      }
      oX[n - 1] += jx; oZ[n - 1] += jz;
      let m = 0; dX[m] = oX[0]; dZ[m++] = oZ[0];
      for (let j = 1; j < n; j++) {                              // corners rounded at r = 0.45
        if (j < n - 1) {
          const ax = oX[j] - oX[j - 1], az = oZ[j] - oZ[j - 1], cx = oX[j + 1] - oX[j], cz = oZ[j + 1] - oZ[j], la = Math.hypot(ax, az), lc = Math.hypot(cx, cz);
          if (la < 1e-6) continue;
          if (lc < 1e-6) { dX[m] = oX[j]; dZ[m++] = oZ[j]; continue; }
          const cos = clamp((ax * cx + az * cz) / (la * lc), -1, 1);
          if (cos > 0.9995) { dX[m] = oX[j]; dZ[m++] = oZ[j]; continue; }
          const th = Math.acos(cos), tl = Math.min(0.45 * Math.tan(th * 0.5), 0.45 * la, 0.45 * lc), q = Math.max(4, Math.floor(th / 0.16) + 2);
          const x0 = oX[j] - ax / la * tl, z0 = oZ[j] - az / la * tl, x1 = oX[j] + cx / lc * tl, z1 = oZ[j] + cz / lc * tl;
          for (let k = 0; k <= q; k++) { const u = k / q, a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u; dX[m] = a * x0 + b * oX[j] + c * x1; dZ[m++] = a * z0 + b * oZ[j] + c * z1; }
        } else if (Math.hypot(oX[j] - dX[m - 1], oZ[j] - dZ[m - 1]) > 1e-6) { dX[m] = oX[j]; dZ[m++] = oZ[j]; }
      }
      if (m < 2) { begin(); return; }
      const pts = new Float32Array(m * 2), cum = new Float32Array(m);
      for (let i = 0; i < m; i++) { pts[2 * i] = dX[i]; pts[2 * i + 1] = dZ[i]; if (i) cum[i] = cum[i - 1] + Math.hypot(dX[i] - dX[i - 1], dZ[i] - dZ[i - 1]); }
      const len = cum[m - 1];
      pieces.push({ k: K_WALK, t0: bt, t1: bt + len / bv, pts, cum, n: m, len, v: bv, lvl: bl, cab: bcab, fin, fout });
      bt += len / bv; fin = 0; bx = dX[m - 1]; bz = dZ[m - 1]; bh = Math.atan2(-(dZ[m - 1] - dZ[m - 2]), dX[m - 1] - dX[m - 2]);
      begin();
    }
    function stand(dur, hid, h) {
      if (h !== undefined) bh = h;
      if (dur > 1e-4) { pieces.push({ k: K_STAND, t0: bt, t1: bt + dur, x: bx, z: bz, lvl: bl, cab: bcab, h: bh, hid }); bt += dur; }
      begin();
    }
    function waitSpot(tox, toz, side, b0, b1) {                  // stop short of the next point: a little to one side and back, so a queue is not one figure
      let ax = tox - pX[pn - 1], az = toz - pZ[pn - 1]; const l = Math.hypot(ax, az) || 1; ax /= l; az /= l;
      const s = (rnd() - 0.5) * 2 * side, b = b0 + rnd() * (b1 - b0);
      walk(az * s - ax * b, -ax * s - az * b, 0);
      bh = Math.atan2(-az, ax);
    }
    const waitM = m1 => stand(Math.max(0, sOfM(m1) - bt), false);
    function follow(n, board) {                                  // walk the route in rN/rK; board: 0 no, 1 a train, 2 the bus (wait for its doors before the last step)
      begin();
      for (let i = 1; i < n; i++) {
        const a = rN[i - 1], b = rN[i], k = rK[i];
        if (k === E_ZEBRA_N || k === E_ZEBRA_W) {                // wait at the kerb for the traffic to hold
          waitSpot(nx[b], nz[b], 0.55, 0, 0.45);
          const m = mOf(bt), w = ZEBRA[k], go = windowAfter(m, w[0], w[1]);
          waitM(go > m ? go + rnd() * 0.9 : m);
          addNode(b);
        } else if (k >= E_LIFT) {
          const cab = k - E_LIFT, up = ny[b] > ny[a], ph = LIFT_PHASE[cab], cz = cabXZ[cab][1];
          waitSpot(nx[a], cz, 0.5, 0.15, 0.75);
          const m = mOf(bt);
          waitM(windowAfter(m, ph + (up ? 0 : 10), ph + (up ? 2.6 : 12.6)));
          bcab = cab; add(nx[a], nz[a], 0); add(nx[a] + (rnd() - 0.5) * 0.7, cz + (rnd() - 0.5) * 0.6, 0); walk(0, 0, 0);
          const m2 = mOf(bt); waitM(m2 + mod(ph + (up ? 10.15 : 0.15) - m2, T)); bh = up ? PI / 2 : -PI / 2;
          add(nx[b], nz[b], 0); walk(0, 0, 0);
          bcab = -1; bl = nl[b];
        } else if (k >= E_ESC) {                                 // stand on one step
          walk(0, 0, 0);
          const e = escs[escOf[k - E_ESC]], u0 = (nx[a] - e.x0) * e.sx, u1 = (nx[b] - e.x0) * e.sx;
          const delta = -(mod(u0 - e.d * (ep.Ea + bt * ep.vE) + e.p * 0.5, e.p) - e.p * 0.5), dur = (e.d * (u1 - u0) - e.d * delta) / ep.vE, lat = (rnd() - 0.5) * 0.4;
          pieces.push({ k: K_RIDE, t0: bt, t1: bt + dur, e, u0, delta, lat });
          bt += dur; bx = nx[b]; bz = nz[b] + lat; bl = nl[b]; bh = e.sx * e.d > 0 ? 0 : PI;
          begin();
        } else if (board && i === n - 1) {
          const need = (2.2 / bv) * ep.rho + 0.3;
          if (board === 1) {
            waitSpot(nx[b], nz[b], 0.8, -0.3, 0.5);
            const k2 = tag[b] === 'trainA' ? 0 : 1, m = mOf(bt); trainAfter(k2, m, need);
            waitM(clamp(win.o + 0.2 + rnd() * 1.6, m, win.c - need));
            add(nx[b], nz[b] + (nz[b] < 11.4 ? -0.3 : 0.3), 0);
          } else {
            waitSpot(nx[b], nz[b], 0.45, 0, 0.35);
            const m = mOf(bt), go = windowAfter(m, BUS_OPEN[0], BUS_OPEN[1] - need);
            waitM(go > m ? go + rnd() * 1.2 : m);
            addNode(b);
          }
          walk(0, 0, 0.5);
        } else addNode(b);
      }
    }
    function build(vi, w) {                                      // the timeline of visit vi in world w (0 Savant, 1 Rotation), or null if it never shows
      const V = VS[vi], legs = w && V[10] !== 0 ? V[10] : V[9];
      if (!legs.length) return null;
      const filt = V[7] & 255, doorOf = [V[7] >> 8 & 15, V[7] >> 12 & 15];
      pieces = []; bvi = vi; salt = 0; bv = ep.v * V[4] / 100; blat = 0.15 + 0.85 * hash(vi, 7); bcab = -1; fin = 0;
      let s0 = Math.max(sOfP(p0[vi]) - lead, sOfP(dayA[vi])), cur = V[8];
      if (cur === -2) {                                          // off the nearest train with open doors
        trainNear(mOf(s0));
        cur = trainDoor[win.k][doorOf[win.k]];
        bt = sOfM(win.o + 0.15 + rnd() * Math.max(0.2, win.c - win.o - 1.3)); bx = nx[cur]; bz = nz[cur] + (nz[cur] < 11.4 ? -0.3 : 0.3); fin = 0.5;
      } else if (tag[cur] === 'bus') {                           // off the bus at its stop
        const m = mOf(s0), n = Math.round((m - 11.6) / T);
        bt = sOfM(n * T + BUS_OPEN[0] + 0.1 + rnd() * 3.4); bx = nx[cur]; bz = nz[cur]; fin = 0.5;
      } else { bt = s0; bx = nx[cur]; bz = nz[cur]; }
      bl = nl[cur]; bh = 0;
      const t0 = bt;
      for (let q = 0; q < legs.length; q += 4) {
        let to = legs[q]; const action = legs[q + 1], dwell = legs[q + 2] / 100 * ep.tau;
        if (to === -2) {                                         // board whichever train comes first
          let best = 1e18, pick = 0;
          for (let k = 0; k < 2; k++) { const d = trainDoor[k][doorOf[k]], t = tree(cur, filt); if (d < 0 || !(t.dist[d] < 1e9)) continue; trainAfter(k, mOf(bt + t.dist[d] / bv), 1); if (win.o < best) { best = win.o; pick = k; } }
          to = trainDoor[pick][doorOf[pick]];
          const n = route(cur, to, filt); if (!n) return null;
          follow(n, 1); cur = to;
        } else if (to >= 0 && to !== cur) {
          const n = route(cur, to, filt); if (!n) return null;
          const bus = tag[to] === 'bus' && action === A_EXIT, shop = tag[to] === 'shop' && action === A_HIDE;
          follow(n, bus ? 2 : 0);
          if (!bus) {
            const r = action === A_LINGER ? Math.max(0.12, Math.min([0.3, 0.45, 0.7][nl[to]], slack[to] * 1.2)) * Math.sqrt(rnd()) : 0, a = rnd() * 2 * PI;   // lingerers spread as far as the spot has room
            walk(Math.cos(a) * r, Math.sin(a) * r, shop ? 0.5 : 0);
          }
          cur = to;
        }
        if (action === A_HIDE) { stand(clamp(dwell, 1.2, 6), true); if (tag[cur] === 'shop') fin = 0.5; }
        else if (action !== A_EXIT) stand(clamp(dwell, 1.5, 8), false, bh + (rnd() - 0.5) * 2.4);
      }
      return pieces.length ? { t0, t1: bt, pieces, at: 0 } : null;
    }

    /* where a figure is at stage time s; false while it is hidden */
    const O = { x: 0, y: 0, z: 0, h: 0, s: 1, w: -1 }, O2 = { x: 0, y: 0, z: 0, h: 0, s: 1, w: -1 };
    function where(tl, s, o) {
      const ps = tl.pieces; let i = tl.at < ps.length ? tl.at : 0;
      while (i > 0 && s < ps[i].t0) i--;
      while (i < ps.length - 1 && s >= ps[i].t1) i++;
      tl.at = i;
      const q = ps[i];
      o.s = 1; o.w = -1;
      if (q.k === K_WALK) {
        const d = clamp((s - q.t0) * q.v, 0, q.len), c = q.cum; let lo = 1, hi = q.n - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (c[mid] < d) lo = mid + 1; else hi = mid; }
        const x0 = q.pts[2 * lo - 2], z0 = q.pts[2 * lo - 1], x1 = q.pts[2 * lo], z1 = q.pts[2 * lo + 1], k = (d - c[lo - 1]) / Math.max(1e-9, c[lo] - c[lo - 1]);
        o.x = x0 + (x1 - x0) * k; o.z = z0 + (z1 - z0) * k; o.h = Math.atan2(-(z1 - z0), x1 - x0); o.w = d;
        if (q.fin) o.s = Math.min(o.s, d / q.fin);
        if (q.fout) o.s = Math.min(o.s, (q.len - d) / q.fout);
      } else if (q.k === K_STAND) {
        if (q.hid) return false;
        o.x = q.x; o.z = q.z; o.h = q.h;
      } else {
        const e = q.e, a = s - q.t0, u = q.u0 + e.d * ep.vE * a + q.delta * smooth(a / 0.25);
        o.x = e.x0 + e.sx * u; o.z = e.z + q.lat * smooth(a / 0.3); o.y = escY(e, u + e.p * 0.5) + 0.036; o.h = e.sx * e.d > 0 ? 0 : PI;
        return true;
      }
      o.y = q.cab >= 0 ? liftY(mod(mOf(s) - LIFT_PHASE[q.cab], T)) + 0.045 : q.lvl === 0 ? Y_PLAT : q.lvl === 1 ? Y_HALL : streetY(o.x, o.z);
      return o.s > 0.01;
    }
    const timeline = (vi, w) => {
      const same = VS[vi][10] === 0, arr = w && !same ? tlOff : tlOn;
      let tl = arr[vi]; if (tl === undefined) tl = arr[vi] = build(vi, w);
      return tl;
    };
    const figN = new Int32Array(figs.length), umbN = new Int32Array(umbs.length);
    function draw(vi, tl, o, k) {                                // one figure, scaled by k
      const V = VS[vi], mesh = figs[V[2]]; if (!mesh || figN[V[2]] >= FIG_CAP) return;
      const sc = o.s * k, bob = o.w < 0 ? 0 : 0.028 * Math.abs(Math.sin(o.w * 3.4)), roll = o.w < 0 ? 0 : 0.05 * Math.sin(o.w * 3.4);
      put(mesh.instanceMatrix.array, figN[V[2]]++, o.x, o.y + bob, o.z, o.h, roll, sc, sc, sc);
      onStage++;
      if (Math.abs(o.y - Y_HALL) < 0.3 && Math.abs(o.z - GATE_Z) < 1) for (const g of flaps) if (Math.abs(o.x - g.x0) < 0.4) gateOpen[g.i] = Math.max(gateOpen[g.i], smooth((1 - Math.abs(o.z - GATE_Z)) / 0.45));
      const u = V[3] - 1;
      if (rain > 0.01 && u >= 0 && umbs[u] && umbN[u] < UMB_CAP) {                // the umbrella opens as its owner steps out under the sky
        let acc = 0;
        for (let j = -2; j <= 2; j++) { const s = clamp(S + j * 0.14, tl.t0, tl.t1 - 1e-3); if (where(tl, s, O2) && openSky(O2.x, O2.y, O2.z)) acc++; }
        const a = rain * smooth(acc / 5) * sc;
        if (a > 0.02) put(umbs[u].instanceMatrix.array, umbN[u]++, o.x, o.y + bob + 0.16, o.z, o.h + 0.6, 0.10, a, 0.35 * sc + 0.65 * a, a);
      }
    }
    drawPeople = (blend) => {                                    // blend: 0 Savant .. 1 Rotation; in between, the figures that differ shrink out and in
      figN.fill(0); umbN.fill(0); gateOpen.fill(0); onStage = 0;
      const w = blend < 0.5 ? 0 : 1, mid = blend > 0 && blend < 1, k = smooth(Math.abs(1 - 2 * blend));
      let lo = 0, hi = nV; const from = P - back, to = P + fwd, edgeW = Math.max(0.12, 0.45 / ep.tau);   // shrinking out at a day's end or the loop takes 0.45 s at least
      while (lo < hi) { const m = (lo + hi) >> 1; if (p0[m] < from) lo = m + 1; else hi = m; }
      for (let vi = lo; vi < nV && p0[vi] <= to; vi++) {
        if (!shown[vi] || P < dayA[vi] || P >= dayB[vi]) continue;
        const end = P < loopEnd ? Math.min(dayB[vi], loopEnd) : dayB[vi], kd = smooth((end - P) / edgeW);
        if (kd <= 0) continue;
        const tl = timeline(vi, w);
        if (!tl || S < tl.t0 || S >= tl.t1 || !where(tl, S, O)) continue;
        if (!mid || VS[vi][10] === 0) { draw(vi, tl, O, kd); continue; }
        const other = timeline(vi, 1 - w), there = other && S >= other.t0 && S < other.t1 && where(other, S, O2);     // still on the walk both worlds share?
        draw(vi, tl, O, kd * (there && Math.abs(O2.x - O.x) + Math.abs(O2.y - O.y) + Math.abs(O2.z - O.z) < 0.05 ? 1 : k));
      }
      for (let i = 0; i < figs.length; i++) if (figs[i]) { figs[i].count = figN[i]; figs[i].instanceMatrix.needsUpdate = true; }
      for (let i = 0; i < umbs.length; i++) if (umbs[i]) { umbs[i].count = umbN[i]; umbs[i].instanceMatrix.needsUpdate = true; }
    };

    /* For tests: build every shown figure's timeline in this epoch and report. walks: each walk as [level, x, z, ...]. */
    dbg.audit = (walks) => {
      const out = { shown: 0, built: 0, none: 0, longest: 0, early: 0, concurrent: 0, walks: walks ? [] : undefined }, ends = [], lives = [];
      for (let vi = 0; vi < nV; vi++) if (shown[vi]) {
        out.shown++;
        for (let w = 0; w < (VS[vi][10] === 0 ? 1 : 2); w++) {
          const tl = timeline(vi, w), legs = w && VS[vi][10] !== 0 ? VS[vi][10] : VS[vi][9];
          if (!tl) { if (legs.length) out.none++; continue; }
          out.built++; lives.push(tl.t1 - tl.t0);
          if (tl.t1 / ep.tau + ep.pa - p0[vi] > out.longest) { out.longest = tl.t1 / ep.tau + ep.pa - p0[vi]; out.slowest = [vi, ...tl.pieces.map(q => 'WSR'[q.k] + (q.hid ? 'h' : '') + (q.t1 - q.t0).toFixed(1))]; } out.early = Math.max(out.early, p0[vi] - (tl.t0 / ep.tau + ep.pa));
          if (!w) ends.push([tl.t0, 1], [tl.t1, -1]);
          if (walks) for (const q of tl.pieces) if (q.k === K_WALK) out.walks.push([q.cab >= 0 ? 3 : q.lvl, ...q.pts]);
        }
      }
      ends.sort((a, b) => a[0] - b[0] || a[1] - b[1]); let n = 0; for (const e of ends) { n += e[1]; if (n > out.concurrent) out.concurrent = n; }
      lives.sort((a, b) => a - b); out.life = [0.1, 0.5, 0.9, 0.99].map(q => +lives[Math.floor(q * (lives.length - 1))].toFixed(1));   // seconds on stage
      out.back = back; out.fwd = fwd; out.trees = trees.size;
      return out;
    };

    /* For tests: every point where a shown figure comes into view or leaves it, in this epoch: [x, y, z, level, 1 in | 0 out]. */
    dbg.events = () => {
      const out = [], o = { x: 0, y: 0, z: 0, h: 0, s: 1, w: -1 };
      for (let vi = 0; vi < nV; vi++) if (shown[vi]) for (let w = 0; w < (VS[vi][10] === 0 ? 1 : 2); w++) {
        const tl = timeline(vi, w); if (!tl) continue;
        let was = false, lx = 0, ly = 0, lz = 0, ll = -1;
        for (let s = tl.t0; ; s = Math.min(s + 0.04, tl.t1 - 1e-6)) {
          const is = where(tl, s, o) && o.s > 0.01, lv = tl.pieces[tl.at].k === K_RIDE ? 4 : (tl.pieces[tl.at].cab >= 0 ? 3 : tl.pieces[tl.at].lvl);
          if (is && !was) out.push([+o.x.toFixed(2), +o.y.toFixed(2), +o.z.toFixed(2), lv, 1, vi]);
          if (!is && was) out.push([lx, ly, lz, ll, 0, vi]);
          if (is) { lx = +o.x.toFixed(2); ly = +o.y.toFixed(2); lz = +o.z.toFixed(2); ll = lv; }
          was = is; if (s >= tl.t1 - 1e-6) break;
        }
        if (was) out.push([lx, ly, lz, ll, 0, vi]);
      }
      return out;
    };

    /* sales: a bead at the shop's door at the sale's time */
    const spot = crowd.business.map(b => {
      const pl = crowd.place[b]; if (!pl || pl.node < 0) return null;
      const i = pl.node; let x = nx[i], z = nz[i];
      if (pl.kind === 'door') { const e = ED.find(q => q[1] === i); if (e) { const ax = nx[e[0]] - x, az = nz[e[0]] - z, l = Math.hypot(ax, az) || 1; x += ax / l * 0.9; z += az / l * 0.9; } }
      const low = nl[i] === 1;                                   // under the square's slab: rise less, so the bead stays below the hall's ceiling in view
      return [clamp(x, cut.X_min + 1.2, cut.X_max - 1.2), ny[i] + (low ? 1.3 : 2.3), Math.min(z, cut.Z_max - 1.2), low ? 1.5 : 2.6];
    });
    const sales = { on: crowd.sales.on, off: crowd.sales.off };
    crowd.drawBeads = (world) => {
      const list = sales[world], life = 1.7 / ep.tau, a = bead.instanceMatrix.array; let n = 0, lo = 0, hi = list.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (list[m][0] < P - life) lo = m + 1; else hi = m; }
      for (let i = lo; i < list.length && list[i][0] <= P && n < BEAD_CAP; i++) {
        const sp = spot[list[i][1]]; if (!sp) continue;
        const k = (P - list[i][0]) / life, s = smooth(k / 0.12) * (1 - smooth((k - 0.65) / 0.35)), side = (hash(i, 3) - 0.5) * 1.6;
        put(a, n++, sp[0] + side, sp[1] + sp[3] * (1 - (1 - k) * (1 - k)), sp[2], 0, 0, s, s, s);
      }
      bead.count = n; bead.instanceMatrix.needsUpdate = true; bead.material.color.copy(beadColor[world]);
    };
  }

  /* ------------------------------------------------------------ light */
  const seen = new Map();
  function light(weights) {
    let same = true;
    for (const n in weights) { const k = weights[n], o = seen.get(n); if (o === undefined || Math.abs(o - k) > 0.004) { same = false; seen.set(n, k); } }
    if (same) return;
    let amb = 0, lamp = 0;
    for (const [n, k] of Object.entries(weights)) { amb += (AMBIENT[n] ?? 0.4) * k; lamp += (LAMPS[n] ?? 0) * k; }
    for (const m of plain) m.emissiveIntensity = amb;
    for (const m of lamps) m.emissiveIntensity = Math.max(amb, lamp * (GLOW[m.name] ?? 0.6));   // train and lift lamps by the same factors as the vehicles'
    lampLevel.value = lamp;
  }

  /* ------------------------------------------------------------ each frame
     dt: real seconds since the last frame (0 while paused); tick: the replay tick; weights: look weights;
     ctx: { world: 'on' | 'off', p: playhead in ticks, msPerTick }. */
  let blend = 0, lastNow = null, own = 0, lastP = null;
  function update(dt, tick, weights, ctx) {
    const began = performance.now();
    light(weights);
    const f = dbg.force;
    let p = f?.p ?? ctx?.p, world = f?.world ?? ctx?.world ?? 'on', ms = f?.msPerTick ?? ctx?.msPerTick ?? 2000;
    if (p === undefined) { own += dt * 1000 / ms; p = own; }                     // no playhead given: keep our own
    /* The page wrapping from its last tick to its first while it plays: p drops by the loop's length, landing just past
       where playing on would have put it. A seek that lands there by chance counts too, which does no harm. */
    const ahead = lastP === null || !PLAYED ? -1 : p + PLAYED.span - lastP, wrapped = ahead > -1e-3 && ahead < 2.5 && p < lastP - PLAYED.span / 2;
    lastP = p;
    if (ms !== ep.ms || wrapped) {                               // a new speed or a lap: the clocks carry on, the crowd is laid out afresh
      const q = wrapped ? p + PLAYED.span : p;                   // where the old epoch's clocks stand now
      const m = ep.ms ? ep.Ma + (q - ep.pa) * ep.tau * ep.rho : 0, e = ep.ms ? ep.Ea + (q - ep.pa) * ep.tau * ep.vE : 0;
      ep0.on = ep.ms > 0; ep0.tau = ep.tau; ep0.rho = ep.rho; ep0.pa = ep.pa; ep0.Ma = ep.Ma;
      Object.assign(ep, paceFor(ms), { ms, pa: ep.ms ? p : 0, Ma: m, Ea: e });   // the first epoch starts at tick 0, so a tick looks the same on every load
      layOut();
    }
    P = p; S = (p - ep.pa) * ep.tau; M = ep.Ma + S * ep.rho; E = ep.Ea + S * ep.vE;

    for (let k = 0; k < 2; k++) {
      const key = TRACKS[k], def = TRAINS[key], tr = trains[key], n = Math.floor((M - def.phase) / T), u = M - def.phase - n * T;
      const [fr, door, stage] = trainRuns(k, n) ? trainState(u) : [0, 0, 'gone'];
      tr.u = u; tr.root.visible = stage !== 'gone';
      tr.root.position.x = stage === 'out' ? STOP_X + (def.xOut - STOP_X) * fr : def.xIn + (STOP_X - def.xIn) * fr;
      for (const d of tr.doors) d.position.x = d.userData.closed_local_x + (d.userData.open_local_x - d.userData.closed_local_x) * door;
    }
    for (let i = 0; i < 2; i++) {
      const cab = cabs[i]; if (!cab) continue;
      const u = mod(M - LIFT_PHASE[i], T), y = liftY(u), hall = doorAmount(u, 19.3, 4.4), square = doorAmount(u, 9.3, 14.4);
      cab.position.y = y;
      const h = cab.userData.height ?? 2.38;
      for (const c of cables[i]) if (c) c.scale.y = Math.max(0.01, (c.userData.top_z ?? 15.4) - (y + h));
      for (const d of liftDoors[i].hall) if (d) d.position.x = d.userData.closed_x + (d.userData.open_x - d.userData.closed_x) * hall;
      for (const d of liftDoors[i].square) if (d) d.position.x = d.userData.closed_x + (d.userData.open_x - d.userData.closed_x) * square;
    }
    poseSteps();
    poseTraffic();

    /* a change of world eases over a third of a second of real time, paused or not */
    const now = performance.now(), gone = lastNow === null ? 0 : clamp((now - lastNow) / 1000, 0, 0.25); lastNow = now;
    const want = world === 'off' ? 1 : 0;
    blend = blend < want ? Math.min(want, blend + gone / 0.36) : Math.max(want, blend - gone / 0.36);
    if (crowd) {
      /* Umbrellas follow the replay's own rain (the look's weights drop it at night), easing in over the last
         third of the tick before it changes. */
      const i = Math.floor(P);
      rain = WET ? WET[i] + (WET[i + 1] - WET[i]) * smooth((P - i - 0.67) / 0.33) : (weights.rain ?? 0);
      drawPeople(blend);
      crowd.drawBeads(blend < 0.5 ? 'on' : 'off');
    }
    for (const g of flaps) { const k = gateOpen[g.i]; g.f.scale.x = 1 - 0.86 * k; g.f.position.x = g.x0 - 0.24 * k; }
    dbg.ms = performance.now() - began; if (dbg.ms > dbg.worst) dbg.worst = dbg.ms;
  }

  return {
    update,
    state: () => ({
      A: { x: +trains.A.root.position.x.toFixed(1), u: +trains.A.u.toFixed(1), on: trains.A.root.visible },
      B: { x: +trains.B.root.position.x.toFixed(1), u: +trains.B.u.toFixed(1), on: trains.B.root.visible },
      run: crowd?.run ?? null, figures: onStage, shown: +shownShare.toFixed(3),
    }),
  };
}
