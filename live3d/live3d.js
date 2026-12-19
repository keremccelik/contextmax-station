/* Halden Cross, live. The station is a real 3D model drawn by Three.js at the screen's own resolution, so it stays
   sharp at every zoom. The camera keeps one angle; zoom and pan only. Everything that changes comes from data:
   light and weather per 10-minute tick, departure boards, and what each screen shows in either world.
   The model, baked light and movers come from Blender (export/). Light and colour live in look.js, the screens'
   painting and transitions in screens.js, the interface in panel.js, the explainer in story/; this file wires the model,
   the camera and the replay clock, and owns `app`, the one object the other modules share. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createLook } from './look.js';
import { createScreens } from './screens.js';
import { createMovers } from './movers.js';

const $ = id => document.getElementById(id);
const CARRY_ON = 'halden-cross.carry-on';                       // set by the page when it reloads itself on newer steps
const carryOn = (() => { try { const v = sessionStorage.getItem(CARRY_ON); sessionStorage.removeItem(CARRY_ON); return v === '1'; } catch { return false; } })();
const data = await fetch('./replay.json').then(r => r.json());
const byTick = { on: new Map(data.worlds.on.map(r => [r.t, r])), off: new Map(data.worlds.off.map(r => [r.t, r])) };
const excluded = new Set(data.excluded?.ticks || []);          // ticks left out of the comparison are not played
const covered = data.worlds.on.map(r => r.t).filter(t => byTick.off.has(t) && !excluded.has(t));
const first = covered.length ? Math.min(...covered) : 0, last = covered.length ? Math.max(...covered) : data.ticks.length - 1;

/* The broadcast clock. The run is aired like a live programme: one step (one decision by Savant) every `step_ms` of
   real time, counted from `epoch`. Both come from ./broadcast.json, and the time is the server's: the Date header of
   that response (or `now` in its body, if the server sends one), carried forward by this page's monotonic clock. The
   viewer's own clock and time zone play no part, so every viewer sees the same moment and a reload changes nothing. */
const cast = { epoch: 0, stepMs: 180000, base: Date.now() - performance.now() };
async function syncClock() {
  // A fresh address each time, so a cache in between answers from the server and its Date is the present moment.
  const t0 = performance.now(), r = await fetch(`./broadcast.json?at=${Date.now().toString(36)}`, { cache: 'no-store' }), cfg = await r.json(), t1 = performance.now();
  const date = Date.parse(r.headers.get('date') || ''), age = +r.headers.get('age') || 0, epoch = Date.parse(cfg.epoch);
  // If a cache answered anyway, it either kept the origin's Date (the present is Date + Age) or stamped its own (Date).
  // Both are the server's; this computer's clock only picks which of the two is meant.
  const stamp = age && Math.abs(date + age * 1000 - Date.now()) < Math.abs(date - Date.now()) ? date + age * 1000 : date;
  const at = Number.isFinite(cfg.now) ? cfg.now : Number.isFinite(stamp) ? stamp + 500 : Date.now();   // Date carries whole seconds
  cast.base = at - (t0 + t1) / 2;
  if (Number.isFinite(epoch)) cast.epoch = epoch;
  if (cfg.step_ms >= 1000) cast.stepMs = cfg.step_ms;
}
await syncClock().catch(e => { cast.epoch = cast.base + performance.now(); console.warn('live3d: no broadcast clock, starting from now', e); });
setInterval(() => syncClock().catch(() => {}), 10 * 60 * 1000);

/* What the interface and the story may read and change.
   `live` is the live edge in ticks (fractional), read from the broadcast clock on every frame. While the run is still
   going it runs up to the last step both worlds have finished. If it gets there before the next step has arrived (the
   run is held up: `waiting`), it does not stand still: it plays the last hour this page holds again, round and round,
   until a newer file arrives. Once the run is complete it laps (`lap` counts them).
   `p` is what is on screen. While `following`, p is the live edge. A pause or a seek back leaves p behind; it then
   replays at `msPerTick` until it catches the edge up. Before the first lap nothing after the edge exists, so a seek
   past it lands on it. storyOpen is set by the story while its window is open; the scene stops drawing behind it. */
const span = last + 1 - first;
const complete = !(data.partial && !data.partial.final);
const HOLD = Math.min(6, span);                                // ticks played again while the run is held up: the last hour
const liveEdge = now => {
  const q = Math.max(0, (cast.base + now - cast.epoch) / cast.stepMs);
  if (complete) return { live: first + q % span, lap: Math.floor(q / span), waiting: false };
  if (q < span) return { live: first + q, lap: 0, waiting: false };
  // waiting: the broadcast has aired every step this page holds and the next decision has not arrived yet
  return { live: first + span - HOLD + (q - span) % HOLD, lap: 0, waiting: true };
};
const app = {
  data, byTick, first, last, excluded, complete,
  world: 'on', msPerTick: 2000, p: first, live: first, lap: 0, waiting: false, following: true, storyOpen: false, _playing: true,
  get stepMs() { return cast.stepMs; },                          // how long one step stays on air while live
  get playing() { return this._playing; },
  set playing(v) { this._playing = !!v; if (!v) this.following = false; },   // a pause always leaves the live edge
  behind() { return this.following ? 0 : ((this.live - this.p) % span + span) % span; },     // ticks behind the live edge
  exists(v) { return this.lap > 0 || this.waiting || v <= this.live; },   // has the broadcast reached this tick yet
  seek(v) {
    v = Math.min(last + 0.999, Math.max(first, +v));
    if (Math.abs(v - this.live) < 1e-6 || !this.exists(v)) { this.goLive(); return; }
    this.p = v; this.following = false;
  },
  pause() { this.playing = false; },
  play() { this.playing = true; },
  goLive() { this.p = this.live; this.following = true; this.playing = true; },
  now: () => performance.now(),
};
Object.assign(app, liveEdge(app.now())); app.p = app.live;

/* A run that is still going: this page holds the steps that were finished when it loaded. When the broadcast comes to
   the end of them, or is already playing the last hour again, look for a newer file and, if it has more, load the page
   again on it. A reload made here skips the opening, so the scene carries on. */
if (!complete) setInterval(async () => {
  if (document.hidden) return;
  const next = await fetch('./replay.json', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (next && (next.run !== data.run || ((app.waiting || app.live >= last - 1) && next.worlds.on.length > data.worlds.on.length))) {
    try { sessionStorage.setItem(CARRY_ON, '1'); } catch { /* storage is off: the opening plays again */ }
    location.reload();
  }
}, 60 * 1000);

/* ---------------------------------------------------------------- renderer, camera */
const EXP = './export/';
const [manifest, looksDoc] = await Promise.all([fetch(EXP + 'manifest.json').then(r => r.json()), fetch(EXP + 'looks.json').then(r => r.json())]);
const LOOKS = looksDoc.looks, CAM = (await fetch(EXP + 'paths.json').then(r => r.json())).camera;

const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const TARGET = new THREE.Vector3(...CAM.target);
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 600);
const controls = new OrbitControls(camera, renderer.domElement);
const HOME_ZOOM = 1.1, OFFSET = new THREE.Vector3(...CAM.position).sub(TARGET);   // the angle never changes: the camera only slides and zooms
const view = (target, zoom) => { controls.target.copy(target); camera.position.copy(target).add(OFFSET); camera.zoom = zoom; camera.updateProjectionMatrix(); };
const home = () => { camera.up.fromArray(CAM.up); view(TARGET, HOME_ZOOM); camera.lookAt(TARGET); };
controls.enableRotate = false; controls.screenSpacePanning = true; controls.enableDamping = true; controls.dampingFactor = 0.1;
controls.minZoom = 0.93; controls.maxZoom = 14; controls.zoomToCursor = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
home();
renderer.domElement.addEventListener('dblclick', home);

const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));


let panelInset = () => ({});
function frame() {                                             // the city is centred in what the interface leaves free
  const w = stage.clientWidth, h = stage.clientHeight, { left = 0, right = 0, top = 0, bottom = 0 } = panelInset();
  const fw = Math.max(200, w - left - right), fh = Math.max(200, h - top - bottom);
  const u = Math.max(CAM.ortho_height * 0.92 / fh, CAM.ortho_width * 0.92 / fw);
  const cx = (right - left) / 2, cy = (top - bottom) / 2;       // shift of the view centre, in px
  camera.left = (-w / 2 + cx) * u; camera.right = (w / 2 + cx) * u; camera.top = (h / 2 + cy) * u; camera.bottom = (-h / 2 + cy) * u;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h);
  redraw = true;                                                // a resize clears the canvas: draw it again even behind the story
}
var redraw = true;
frame();

/* ---------------------------------------------------------------- the Blender model, its baked light and its screens */
const draco = new DRACOLoader().setDecoderPath('../vendor/three/addons/libs/draco/');
const loader = new GLTFLoader().setDRACOLoader(draco);
const gltf = await loader.loadAsync(EXP + 'halden-static.glb');
scene.add(gltf.scene);
const screens = createScreens({ renderer, camera, model: gltf.scene, manifest, data });
app.screens = screens;                                         // screens.thumb() draws an ad small, for the notes
const look = await createLook({ renderer, scene, composer, model: gltf.scene, manifest, LOOKS, EXP });
composer.addPass(new OutputPass());
renderer.localClippingEnabled = true;                          // trains are cut at the model's edge and in the tunnels
const movers = await createMovers({ scene, loader, EXP });

/* ---------------------------------------------------------------- light per tick (look.js) */
function applyLook(i, f) {
  const acc = {};
  for (const [n, k] of look.weightsFor(data.ticks[i])) acc[n] = (acc[n] || 0) + k * (1 - f);
  for (const [n, k] of look.weightsFor(data.ticks[Math.min(i + 1, data.ticks.length - 1)])) acc[n] = (acc[n] || 0) + k * f;
  look.apply(acc);
  return acc;
}

/* ---------------------------------------------------------------- interface (panel.js) and story (story/story.js)
   Both load on their own: an error in either leaves the scene running. */
const idle = { update() {}, inset: () => ({}) };
const panel = await import('./panel.js').then(m => m.createPanel(app)).catch(e => { console.error('panel.js failed', e); return idle; });
import('./story/story.js').then(m => m.mountStory($('story'), app)).catch(e => console.error('story.js failed', e));
panelInset = () => panel.inset?.() ?? {}; frame(); addEventListener('resize', frame);

/* ---------------------------------------------------------------- frame pacing
   At most 60 frames a second, also on 120 Hz screens. While nothing moves in the scene (paused, camera at rest, no
   opening) it is drawn a few times a second only; while the story window is open, not at all. If frames keep arriving
   late the drawing resolution steps down once or twice (2 → 1.5 → 1.25) and stays there. */
let lastDraw = -1e9, stirUntil = 0, slow = 0;
const stir = () => { stirUntil = app.now() + 600; };
controls.addEventListener('change', stir); addEventListener('resize', stir);
for (const ev of ['pointerdown', 'wheel', 'keydown']) addEventListener(ev, stir, { passive: true });
function dueToDraw(now) {
  if (redraw) { redraw = false; return true; }
  if (app.storyOpen) return false;
  const moving = app.playing || intro.on || now < stirUntil;
  return now - lastDraw >= (moving ? 1000 / 60 - 2 : 250);
}
function adapt(interval) {
  if (!app.playing || intro.on || document.hidden || interval > 200) return;
  slow = slow * 0.97 + (interval > 26 ? 1 : 0) * 0.03;          // share of recent frames slower than ~38 fps
  const dpr = renderer.getPixelRatio();
  if (slow > 0.6 && dpr > 1.25) {
    const next = dpr > 1.5 ? 1.5 : 1.25; slow = 0;
    renderer.setPixelRatio(next); composer.setPixelRatio(next); frame();
    console.info('live3d: drawing resolution lowered to', next);
  }
}

/* ---------------------------------------------------------------- loop */
/* The opening: the page starts close on the platforms, out of focus for a moment, then pulls back to the whole
   station. Any touch of the scene ends it where it is. Skipped for reduced motion.
   <html data-intro="run|done"> lets the interface fade itself in when the pull-back is over. */
const intro = { on: !matchMedia('(prefers-reduced-motion: reduce)').matches && !carryOn,
  from: new THREE.Vector3(-6, 1.05, 11.4), zoom: 5.4, hold: 500, ms: 4200, blurMs: 1500, blurPx: 14, t0: null, at: new THREE.Vector3() };
const ease = k => { k = Math.min(1, Math.max(0, k)); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; };
function endIntro() { if (!intro.on) return; intro.on = false; controls.enabled = true; stage.style.filter = ''; document.documentElement.dataset.intro = 'done'; }
function stepIntro(now) {
  if (intro.t0 === null) intro.t0 = now;
  const t = now - intro.t0, e = ease((t - intro.hold) / intro.ms);
  view(intro.at.lerpVectors(intro.from, TARGET, e), Math.exp(Math.log(intro.zoom) + (Math.log(HOME_ZOOM) - Math.log(intro.zoom)) * e));
  const blur = intro.blurPx * (1 - ease(t / intro.blurMs));
  stage.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : '';
  if (t >= intro.hold + intro.ms) endIntro();
}
if (intro.on) {
  controls.enabled = false; document.documentElement.dataset.intro = 'run'; view(intro.from, intro.zoom); stage.style.filter = `blur(${intro.blurPx}px)`;
  for (const ev of ['pointerdown', 'wheel', 'touchstart']) stage.addEventListener(ev, endIntro, { once: true, passive: true });
} else document.documentElement.dataset.intro = 'done';

let lastT = app.now(), panelOk = true;
renderer.setAnimationLoop(() => {
  const now = app.now();
  if (!dueToDraw(now)) return;
  adapt(now - lastDraw); lastDraw = now;
  const real = Math.max(0, Math.min(2000, now - lastT)), dt = Math.min(250, real); lastT = now;   // movers step at most 250 ms
  Object.assign(app, liveEdge(now));                            // the live edge is the server's clock, whoever watches
  if (app.following) app.p = app.live;
  else if (app.playing) {                                       // a replay runs faster than the broadcast and ends on its edge
    const step = real / app.msPerTick;
    // while the last hour plays again, a replay that reaches the end of what this page holds joins it
    if (step >= app.behind() || (app.waiting && app.p + step > last + 0.999)) app.goLive(); else app.p = app.p + step > last + 0.999 ? app.p + step - span : app.p + step;
  }
  const i = Math.min(data.ticks.length - 1, Math.floor(app.p)), f = app.p - i;
  const w = applyLook(i, f);
  movers.update(app.playing ? dt / 1000 : 0, data.ticks[i], w, { world: app.world, p: app.p, msPerTick: app.following ? cast.stepMs : app.msPerTick });
  screens.update(i, f, app.world, byTick[app.world].get(data.ticks[i].tick));
  if (panelOk) try { panel.update(i, f); } catch (e) { panelOk = false; console.error('panel.update failed', e); }
  if (intro.on) stepIntro(now);
  controls.update();
  composer.render();
});
