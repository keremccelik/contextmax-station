/* Halden Cross, live: the screens. Each screen mesh from the Blender model (manifest.screens) shows what the replay
   row says: row.s[screen] = [business, headline, line, discount %, source, ad_id, product].
   live3d.js calls update(tick index, fraction into the tick, world, that world's row) every frame.

   An ad is three layers drawn by one shader: the business's backdrop image, the isolated product (alpha), and the
   copy. A pool ad with art in ads/manifest.json (ads[id].file: cut-out hero; businesses[biz].backdrop; or an ad's own
   wide/tall scene) gets all three; Savant's own copy (no ad_id) and any ad whose art is not there yet get a typographic
   poster: brand colour, an accent disc and the copy. Wide faces: copy left, hero right. Tall faces: copy on top, hero
   seated at the bottom on a soft contact shadow.
   The copy is a mask canvas, drawn once per change at a resolution that follows the zoom (R = text in the brand's
   foreground colour, G = accent shapes, B = text in the background colour) and tinted in the shader, so it stays sharp.
   Everything that moves is a shader uniform on static textures: the backdrop drifts and breathes, the product floats
   against it, a soft light passes now and then. Nothing is repainted per frame.

   A change is content-led and never on every screen at once: the screens that change on a tick go one after another
   in a shuffled order; on each, the outgoing copy fades, the new picture washes in from a direction of its own, the
   product rises into place, then the copy settles. Its length follows the replay speed so it ends before the next
   tick. Departure boards tick over without one; the ribbon is text and changes the same calm way.
   The clock is performance.now(), as app.now() in live3d.js. */
import * as THREE from 'three';

const PALETTE = {                                              // background, foreground, accent
  'halden-roast': ['#f4e7d3', '#2b1d17', '#e2774a'], 'crumb': ['#f6d9a8', '#4a2a12', '#c8553d'],
  'noodle-yard': ['#e94b3c', '#fff4e6', '#ffd166'], 'juniper': ['#1f3a34', '#e9f5ec', '#9be3c1'],
  'stride': ['#151515', '#ffffff', '#c6ff3d'], 'cobble-last': ['#6b3f2a', '#f7e9dc', '#e8b04b'],
  'kiln-thread': ['#2f48d6', '#ffffff', '#ffd23f'], 'loop': ['#6b5ce6', '#ffffff', '#c9f26b'],
  'pantry': ['#2f6b4c', '#eef5e8', '#f6c56a'], 'halden-kino': ['#17123a', '#ffffff', '#ff6fa3'],
  'fieldhouse': ['#ff7a59', '#2a0f08', '#fff1a8'],
};
const SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", system-ui, sans-serif';
const ADS = './ads/';
const clock = () => performance.now();

/* Length of a change in ms of real time: LONG at slow speeds and while paused. When ticks come faster, the change takes
   half a tick and the screens' start times spread over at most 0.3 of one, so all is done before the next tick. */
const LONG = 1700, SHORT = 380, SPREAD = 1100;

/* ---------------------------------------------------------------- the shader */
const KEYS = ['M', 'B', 'P', 'R', 'X', 'F', 'A', 'G', 'H', 'C', 'S'];
const slotDecl = s => `uniform sampler2D M${s}; uniform sampler2D B${s}; uniform sampler2D P${s};
  uniform vec4 R${s}; uniform vec4 X${s}; uniform vec3 F${s}; uniform vec3 A${s}; uniform vec3 G${s}; uniform vec4 H${s}; uniform vec3 C${s}; uniform vec4 S${s};`;
const VERT = `varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = `${slotDecl('a')}
  ${slotDecl('b')}
  uniform float uP, uT, uSeed, uAspect, uDir;
  uniform vec3 uZoom;                                         // backdrop zoom, its breathing, drift scale (smaller on tight crops)
  varying vec2 vUv;
  float ease(float k) { k = clamp(k, 0.0, 1.0); return k * k * (3.0 - 2.0 * k); }
  float easeOut(float k) { k = clamp(k, 0.0, 1.0); return 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k); }
  /* One poster. M: copy mask, B: backdrop, P: product (premultiplied), R: product rect (centre xy, size wh, face uv),
     X: backdrop cover crop (scale xy, offset zw), F/A/G: foreground, accent, background colours (linear),
     H: has backdrop, has product, has disc, copy side (0 left, 1 bottom, 2 ribbon), C: disc centre (uv) and radius (face heights).
     pk: how far the product has arrived, ck: how far the copy has. */
  vec3 poster(sampler2D M, sampler2D B, sampler2D P, vec4 R, vec4 X, vec3 F, vec3 A, vec3 G, vec4 H, vec3 C, vec4 S,
              vec2 uv, float pk, float ck, float seed) {
    float t = uT;
    vec2 drift = vec2(sin(t * 0.071 + seed * 2.3), cos(t * 0.053 + seed * 1.7)) * vec2(0.010, 0.014) * uZoom.z;
    vec3 col = G;
    if (H.x > 0.5) {                                             // backdrop: cover crop, slow drift and breathing
      vec2 q = (uv - 0.5) / (uZoom.x + uZoom.y * sin(t * 0.083 + seed)) + 0.5 + drift;
      col = texture2D(B, q * X.xy + X.zw).rgb;
    }
    if (H.z > 0.5) {                                             // accent disc, drawn exactly at any zoom
      vec2 d = vec2((uv.x - C.x - drift.x * 2.5) * uAspect, uv.y - C.y - drift.y * 1.5);
      float e = length(d) - C.z * (1.0 + 0.02 * sin(t * 0.21 + seed)), aa = fwidth(e) * 0.75;
      col = mix(col, A, 1.0 - smoothstep(-aa, aa, e));
    }
    if (H.x > 0.5 && abs(H.w - 2.0) > 0.5) {                    // a soft scrim behind the copy (S: colour, strength); H.w 0 left, 1 top, 3 bottom
      float k = H.w < 0.5 ? 1.0 - smoothstep(0.1, 0.62, uv.x) : H.w < 1.5 ? 1.0 - smoothstep(0.12, 0.48, uv.y) : smoothstep(0.46, 0.72, uv.y);
      col = mix(col, S.rgb, k * S.a);
    }
    if (H.y > 0.5) {                                             // product: floats against the backdrop, arrives from a touch below
      vec2 pd = vec2(sin(t * 0.19 + seed * 3.1) * 0.006, sin(t * 0.27 + seed) * 0.012) - drift * 0.6;
      float sc = 1.0 + 0.014 * sin(t * 0.15 + seed * 1.3) + (1.0 - pk) * 0.05;
      vec2 g = (vec2(uv.x, uv.y) - (R.xy + vec2(0.0, R.w * 0.47))) / vec2(R.z * 0.46, R.w * 0.045);   // a soft contact shadow where it stands
      col *= 1.0 - 0.28 * pk * exp(-dot(g, g) * 1.6);
      vec2 q = (uv - R.xy - pd - vec2(0.0, (1.0 - pk) * 0.035)) / (R.zw * sc) + 0.5;
      vec2 inside = step(vec2(0.0), q) * step(q, vec2(1.0));
      vec4 s = texture2D(P, clamp(q, 0.0, 1.0)) * (inside.x * inside.y * pk);
      col = col * (1.0 - s.a) + s.rgb;
    }
    // now and then a soft light passes across the picture (not the copy)
    float per = 13.0 + fract(seed * 7.13) * 9.0, ph = fract(t / per + seed * 0.37);
    float w = (uv.x * uAspect + (1.0 - uv.y)) / (uAspect + 1.0), pos = ph * 4.5 - 0.6;
    col += (1.0 - col) * exp(-pow((w - pos) / 0.07, 2.0)) * 0.11;
    // copy, settling upwards into place
    vec3 m = texture2D(M, uv + vec2(0.0, (1.0 - ck) * 0.045)).rgb * ck;
    col = mix(col, A, m.g); col = mix(col, G, m.b); col = mix(col, F, m.r);
    return col;
  }
  void main() {
    vec2 uv = vUv;
    float p = uP;
    vec3 col = poster(Mb, Bb, Pb, Rb, Xb, Fb, Ab, Gb, Hb, Cb, Sb, uv, easeOut((p - 0.28) / 0.47), easeOut((p - 0.5) / 0.5), uSeed + 1.0);
    if (p < 1.0) {
      vec3 outgoing = poster(Ma, Ba, Pa, Ra, Xa, Fa, Aa, Ga, Ha, Ca, Sa, uv, 1.0, 1.0 - ease(p / 0.22), uSeed);
      // the new picture washes in from a direction of its own behind a wide soft edge
      vec2 dir = vec2(cos(uDir), sin(uDir));
      float e = dot(vec2(uv.x * uAspect, uv.y) - vec2(uAspect, 1.0) * 0.5, dir) / (abs(dir.x) * uAspect + abs(dir.y)) + 0.5;
      float r = ease((p - 0.08) / 0.5), FE = 0.75;
      col = mix(outgoing, col, ease((r * (1.0 + FE) - e) / FE));
    }
    gl_FragColor = vec4(col, 0.0);                              // alpha 0: shown as painted by look.js's grade pass
  }`;

export function createScreens({ renderer, camera, model, manifest, data }) {
  const aniso = renderer.capabilities.getMaxAnisotropy();

  /* ---------------------------------------------------------------- ad art (ads/manifest.json) */
  const art = { ads: {}, backdrops: {} }; let artSettled = false;   // screens wait for the manifest, so nothing flips at load
  const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] != null) return o[k]; return null; };
  fetch(ADS + 'manifest.json').then(r => (r.ok ? r.json() : null)).then(m => {
    if (!m) return;
    const list = Array.isArray(m.ads) ? m.ads : Object.entries(m.ads || {}).map(([id, a]) => ({ id, ...a }));
    for (const a of list) {
      const id = pick(a, 'id', 'ad_id'); if (!id) continue;
      const wide = pick(a, 'wide', 'banner', 'scene', 'image'), tall = pick(a, 'tall', 'portrait');
      // a scene already holds the product: the cut-out ('file') is only for the backdrop + cut-out fallback
      art.ads[id] = { wide, tall, tone: pick(a, 'tone'), scenes: a.scenes || {}, backdrop: pick(a, 'backdrop', 'background'),
        product: wide || tall ? pick(a, 'product', 'cutout') : pick(a, 'product', 'product_image', 'cutout', 'file') };
    }
    const bd = m.backdrops || m.businesses || {};
    for (const [biz, v] of Object.entries(bd)) art.backdrops[biz] = typeof v === 'string' ? v : pick(v, 'backdrop', 'image', 'path');
  }).catch(() => {}).finally(() => { artSettled = true; });

  /* Images load when first needed (and for the next ticks ahead) and are uploaded at the size the zoom asks for. */
  const images = new Map();                                     // url -> { img, tex, px, aspect, used, failed }
  function load(url) {                                         // the image element, loading on first ask (no GPU texture)
    let e = images.get(url);
    if (!e) {
      e = { img: null, tex: null, px: 0, aspect: 1, used: clock(), failed: false };
      images.set(url, e);
      const img = new Image(); img.decoding = 'async';
      img.onload = () => { e.img = img; e.aspect = img.naturalWidth / img.naturalHeight; };
      img.onerror = () => { e.failed = true; };
      img.src = /^(data:|blob:|\/|https?:)/.test(url) ? url : ADS + url;   // manifest paths are relative to ads/
    }
    e.used = clock();
    return e;
  }
  function image(url, px) {
    const e = load(url);
    if (!e.img) return null;
    const full = Math.max(e.img.naturalWidth, e.img.naturalHeight);
    const want = Math.min(full, Math.pow(2, Math.ceil(Math.log2(Math.max(256, px)))));
    if (want > e.px) {                                          // redraw larger when the zoom needs it, never smaller
      const s = want / full, c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(e.img.naturalWidth * s)); c.height = Math.max(1, Math.round(e.img.naturalHeight * s));
      c.getContext('2d').drawImage(e.img, 0, 0, c.width, c.height);
      if (!e.tex) {
        e.tex = new THREE.CanvasTexture(c);
        Object.assign(e.tex, { colorSpace: THREE.SRGBColorSpace, flipY: false, premultiplyAlpha: true, anisotropy: aniso });
      } else { e.tex.dispose(); e.tex.image = c; e.tex.needsUpdate = true; }   // same object: every screen using it follows
      e.px = want;
    }
    return e;
  }
  /* The copy area of a scene as it really is: mean colour and texture of an image rect (0..1, image coords),
     measured once on a small copy of the image. The manifest's tone and copy_color are hints that can be wrong. */
  const lin = c => (c /= 255) <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const rgb = hex => { const c = new THREE.Color(hex); c.convertLinearToSRGB(); return [c.r * 255, c.g * 255, c.b * 255]; };
  function area(e, [x0, y0, x1, y1]) {
    const key = [x0, y0, x1, y1].map(v => v.toFixed(3)).join();
    if ((e.areas ||= {})[key]) return e.areas[key];
    if (!e.small) { const c = document.createElement('canvas'); c.width = 96; c.height = Math.max(8, Math.round(96 / e.aspect));
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(e.img, 0, 0, c.width, c.height); e.small = g; }
    const W = e.small.canvas.width, H = e.small.canvas.height, X0 = Math.floor(x0 * W), Y0 = Math.floor(y0 * H);
    const d = e.small.getImageData(X0, Y0, Math.max(1, Math.ceil(x1 * W) - X0), Math.max(1, Math.ceil(y1 * H) - Y0)).data;
    let n = 0, m = [0, 0, 0], l = 0, l2 = 0;
    for (let i = 0; i < d.length; i += 4) { n++; for (let k = 0; k < 3; k++) m[k] += d[i + k]; const y = lum([d[i], d[i + 1], d[i + 2]]); l += y; l2 += y * y; }
    m = m.map(v => v / n);
    return (e.areas[key] = { mean: m, std: Math.sqrt(Math.max(0, l2 / n - (l / n) ** 2)) });
  }
  const waiting = url => { const e = url && images.get(url); return !!url && (!e || (!e.img && !e.failed)); };
  let lastSweep = 0;
  function sweep(now) {                                         // let go of art no screen holds and none asked for in a minute
    if (now - lastSweep < 15000) return; lastSweep = now;
    const held = new Set(); for (const s of screens.values()) for (const c of s.contents || []) if (c) for (const u of c.urls) held.add(u);
    for (const [u, e] of images) if (!held.has(u) && now - e.used > 60000) { e.tex?.dispose(); images.delete(u); }
  }

  /* ---------------------------------------------------------------- screens */
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1); blank.needsUpdate = true;
  const screens = new Map();
  const canvasTex = space => { const canvas = document.createElement('canvas'), tex = new THREE.CanvasTexture(canvas);
    Object.assign(tex, { colorSpace: space, flipY: false, anisotropy: aniso });
    return { canvas, tex }; };
  const slot = s => ({ ['M' + s]: { value: blank }, ['B' + s]: { value: blank }, ['P' + s]: { value: blank },
    ['R' + s]: { value: new THREE.Vector4(0.5, 0.5, 0, 0) }, ['X' + s]: { value: new THREE.Vector4(1, 1, 0, 0) },
    ['F' + s]: { value: new THREE.Color() }, ['A' + s]: { value: new THREE.Color() }, ['G' + s]: { value: new THREE.Color(0x17171b) },
    ['H' + s]: { value: new THREE.Vector4() }, ['C' + s]: { value: new THREE.Vector3() }, ['S' + s]: { value: new THREE.Vector4() } });
  let n = 0;
  model.traverse(o => {
    if (!o.isMesh) return;
    const sid = (o.name.match(/^screen-(.+)$/) || o.material.name.match(/^screen-(.+)$/) || [])[1];
    if (!sid) return;
    const sc = manifest.screens['screen-' + sid], dep = sid.startsWith('dep-');
    const s = { mesh: o, id: sid, dep, ww: sc.width, wh: sc.height, aspect: sc.width / sc.height, size: '', key: null };
    o.userData.screen = sid;
    if (dep) {                                                   // departure boards: one canvas, repainted when the tick changes
      s.layer = canvasTex(THREE.SRGBColorSpace);
      o.material = new THREE.MeshBasicMaterial({ map: s.layer.tex, toneMapped: false });
      o.material.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n\tgl_FragColor.a = 0.0;'); };
    } else {
      // slot 'b' (index 1) is what the screen shows; during a change 'a' (index 0) is the outgoing ad
      s.uni = { uZoom: { value: new THREE.Vector3(1.06, 0.025, 1) }, uP: { value: 1 }, uT: { value: 0 }, uSeed: { value: (n++ * 0.618034) % 1 * 10 }, uAspect: { value: s.aspect },
        uDir: { value: 0 }, ...slot('a'), ...slot('b') };
      s.masks = [canvasTex(THREE.NoColorSpace), canvasTex(THREE.NoColorSpace)];
      s.contents = [null, null];
      o.material = new THREE.ShaderMaterial({ uniforms: s.uni, vertexShader: VERT, fragmentShader: FRAG, toneMapped: false });
      Object.assign(s, { start: -Infinity, dur: LONG, pending: null });
    }
    screens.set(sid, s);
  });
  const swap = s => {                                           // the shown ad becomes the outgoing one
    for (const k of KEYS) [s.uni[k + 'a'], s.uni[k + 'b']] = [s.uni[k + 'b'], s.uni[k + 'a']];
    s.masks.reverse(); s.contents.reverse();
  };

  /* ---------------------------------------------------------------- what a screen shows, and its copy mask */
  const bizName = biz => data.biz?.[biz]?.name || biz;
  /* Copy that Savant wrote itself has no picture of its own. It takes the picture of a pool ad for the same product,
     else of any ad of that business, else the business's backdrop: the words are new, the product is the same. */
  const sameProduct = new Map(), sameBiz = new Map(), productOf = new Map();
  for (const w of ['on', 'off']) for (const r of data.worlds[w]) for (const it of Object.values(r.s)) {
    productOf.set(it[0] + '|' + it[1], it[6]);
    if (it[5]) { sameProduct.set(it[0] + '|' + it[6], it[5]); if (!sameBiz.has(it[0])) sameBiz.set(it[0], it[5]); }
  }
  const artOf = (biz, adId, product) => (adId && art.ads[adId]) || art.ads[sameProduct.get(biz + '|' + product)] || art.ads[sameBiz.get(biz)] || null;
  function plan(s, item) {
    if (!item) return { kind: 'blank' };
    const [biz, , , , , adId, productName] = item, pal = PALETTE[biz] || ['#333333', '#ffffff', '#ffcc66'];
    if (s.wh / s.ww < 0.12) return { kind: 'ribbon', pal };
    // the scene: the ad's own picture in the face's shape if there is one, else the business's backdrop
    const wide = s.aspect >= 1.3, a = artOf(biz, adId, productName), product = a?.product || null;
    const backdrop = (a ? (wide ? a.wide || a.tall : a.tall || a.wide) || a.backdrop : null) || art.backdrops[biz] || null;
    const shape = a && (wide ? (a.wide ? 'wide' : a.tall && 'tall') : (a.tall ? 'tall' : a.wide && 'wide'));
    const meta = shape ? { tone: a.tone, ...(a.scenes[shape] || {}) } : null;      // copy_box, copy_color, copy_contrast_min, tone
    return { kind: product || backdrop ? 'art' : 'type', pal, product, backdrop, wide, scene: !!shape, meta };
  }
  function drawCopy(g, w, h, item, pl) {
    const [biz, head, line, pct] = item, name = bizName(biz);
    g.globalAlpha = 1; g.textAlign = 'left'; g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    const R = a => `rgba(255,0,0,${a})`, ACC = '#00ff00', BGT = '#0000ff';
    if (pl.kind === 'ribbon') {
      g.fillStyle = R(1); g.font = `600 ${h * 0.62}px ${SANS}`; g.textBaseline = 'middle';
      g.fillText(`${name}  ·  ${head} ${line}${pct ? `  ·  −${pct}%` : ''}`, h * 0.6, h / 2);
      return;
    }
    g.textBaseline = 'top';
    const pill = (s, x, top, k) => {                            // the discount: a pill in the accent colour, k its height / s
      const t = `−${pct}%`; g.font = `700 ${s * k * 0.63}px ${SANS}`; const tw = g.measureText(t).width + s * k * 0.6;
      g.fillStyle = ACC; g.beginPath(); g.roundRect(x, top, tw, s * k, s * k / 2); g.fill();
      g.fillStyle = BGT; g.fillText(t, x + s * k * 0.3, top + s * k * 0.185);
    };
    if (pl.kind === 'type') {                                    // the typographic poster (as before the ad art)
      const s = Math.min(w, h * 1.6), x = w * 0.07, cw = w * 0.86;
      g.fillStyle = R(0.8); g.font = `600 ${s * 0.075}px ${SANS}`; g.fillText(name.toUpperCase(), x, h * 0.1, cw);
      g.fillStyle = R(1); g.font = `700 ${s * 0.17}px ${SANS}`; g.fillText(head, x, h * 0.3, cw);
      g.fillStyle = R(0.85); g.font = `500 ${s * 0.075}px ${SANS}`; g.fillText(line, x, h * 0.3 + s * 0.22, cw);
      if (pct) { const t = `−${pct}%`; g.font = `700 ${s * 0.09}px ${SANS}`; const tw = g.measureText(t).width;
        g.fillStyle = ACC; g.beginPath(); g.roundRect(x, h * 0.78, tw + s * 0.08, s * 0.14, s * 0.07); g.fill();
        g.fillStyle = BGT; g.fillText(t, x + s * 0.04, h * 0.78 + s * 0.025); }
      return;
    }
    const wrap = (cw, line) => { let l1 = '', l2 = '';         // the line on one row, or two when it would be squeezed
      for (const wd of String(line).split(' ')) { const t = l1 ? l1 + ' ' + wd : wd; if (!l2 && g.measureText(t).width <= cw) l1 = t; else l2 = l2 ? l2 + ' ' + wd : wd; }
      return [l1, l2]; };
    if (pl.box) {                                                // a scene: the copy fills the room left for it, centred on its height
      const [u0, v0, u1, v1] = pl.box, bw = (u1 - u0) * w, bh = (v1 - v0) * h, pad = Math.min(bw * 0.12, bh * 0.14);
      const x = u0 * w + pad, cw = bw - 2 * pad;
      let s = Math.min(cw * 1.1, (bh - 2 * pad) / (0.455 + (pct ? 0.15 : 0)));
      g.font = `700 ${s * 0.15}px ${SANS}`; const hw = g.measureText(head).width; if (hw > cw) s *= cw / hw;
      g.font = `500 ${s * 0.068}px ${SANS}`; const [l1, l2] = wrap(cw, line);
      const T = s * (0.37 + (l2 ? 0.085 : 0) + (pct ? 0.15 : 0));
      let y = v0 * h + Math.max(pad, (bh - T) / 2);
      g.fillStyle = R(0.8); g.font = `600 ${s * 0.065}px ${SANS}`; g.fillText(name.toUpperCase(), x, y, cw);
      y += s * 0.1; g.fillStyle = R(1); g.font = `700 ${s * 0.15}px ${SANS}`; g.fillText(head, x, y, cw);
      y += s * 0.2; g.fillStyle = R(0.85); g.font = `500 ${s * 0.068}px ${SANS}`; g.fillText(l1, x, y, cw); if (l2) g.fillText(l2, x, y + s * 0.085, cw);
      if (pct) pill(s, x, y + s * (l2 ? 0.085 : 0) + s * 0.1, 0.12);
      return;
    }
    // backdrop and cut-out: copy left of the product on wide faces, above it on tall ones
    const wide = pl.wide, s = wide ? Math.min(w * 0.62, h * 1.6) : w;
    const x = wide ? w * 0.06 : w * 0.08, cw = wide ? w * 0.48 : w * 0.84;
    let y = wide ? h * 0.12 : h * 0.06;
    g.fillStyle = R(0.8); g.font = `600 ${s * 0.065}px ${SANS}`; g.fillText(name.toUpperCase(), x, y, cw);
    y += wide ? h * 0.14 : s * 0.09;
    g.fillStyle = R(1); g.font = `700 ${s * (wide ? 0.15 : 0.14)}px ${SANS}`; g.fillText(head, x, y, cw);
    y += s * (wide ? 0.2 : 0.17);
    g.fillStyle = R(0.85); g.font = `500 ${s * 0.068}px ${SANS}`;
    const [l1, l2] = wrap(cw, line);
    g.fillText(l1, x, y, cw); if (l2) g.fillText(l2, x, y + s * 0.085, cw);
    if (pct) {                                                   // under the copy, never over the product
      const top = y + s * (l2 ? 0.085 : 0) + s * 0.1, limit = wide ? h * 0.95 : h * 0.44;
      pill(s, x, top, Math.max(0.07, Math.min(0.13, (limit - top) / s)));
    }
  }
  /* Fill slot k (0 outgoing, 1 shown) of screen s with an item at the current resolution. */
  function fill(s, k, item, w, h, as) {                        // as: keep a repaint the kind it was (art may arrive meanwhile)
    const sl = k ? 'b' : 'a', U = name => s.uni[name + sl].value, m = s.masks[k], pl = plan(s, item);
    if (as === 'type' && pl.kind === 'art') pl.kind = 'type';
    let bd = null, pr = null;
    if (pl.kind === 'art') {
      bd = pl.backdrop && image(pl.backdrop, Math.max(w, h));
      pr = pl.product && image(pl.product, (pl.wide ? h * 0.86 : h * 0.52) * 1.1);
      if (!bd && !pr) pl.kind = 'type';
    }
    if (m.canvas.width !== w || m.canvas.height !== h) { m.canvas.width = w; m.canvas.height = h; m.tex.dispose(); }
    const g = m.canvas.getContext('2d');
    if (pl.kind === 'blank') { g.fillStyle = '#000'; g.fillRect(0, 0, w, h); U('G').set(0x17171b); U('H').set(0, 0, 0, 0); }
    else {
      const [bg, fg, ac] = pl.pal;
      U('G').set(bg); U('F').set(fg); U('A').set(ac); U('S').set(...U('G').toArray(), 0.7);   // brand-colour scrim
      s.uni['B' + sl].value = bd?.tex || blank; s.uni['P' + sl].value = pr?.tex || blank;
      if (bd) { const ia = bd.aspect, a = s.aspect;
        if (ia > a) U('X').set(a / ia, 1, (1 - a / ia) / 2, 0); else U('X').set(1, ia / a, 0, (1 - ia / a) / 2);
        // a tight crop (roof-b1 shows 60 % of a 2.5:1 scene) breathes and drifts less: the scenes keep the product within
        // 22.5-77.5 % of the height, and at peak zoom (1.042) plus drift the roof still shows 21.5-78.5 %
        if (k) s.uni.uZoom.value.set(...(Math.min(U('X').x, U('X').y) < 0.8 ? [1.03, 0.012, 0.6] : [1.06, 0.025, 1])); }
      pl.box = null;
      if (pl.scene && bd) {                                      // a photographic scene, made with room for the copy
        const X = U('X'), b = pl.meta.copy_box || (pl.wide ? [0, 0.195, 0.45, 0.805] : [0, 0.6, 1, 1]);
        const u = v => Math.min(1, Math.max(0, v));
        pl.box = [u((b[0] - X.z) / X.x), u((b[1] - X.w) / X.y), u((b[2] - X.z) / X.x), u((b[3] - X.w) / X.y)];
        // the copy colour: the brand colour that reads best on what the copy area really is, else a near-black or warm white
        const { mean, std } = area(bd, [X.z + pl.box[0] * X.x, X.w + pl.box[1] * X.y, X.z + pl.box[2] * X.x, X.w + pl.box[3] * X.y]);
        const by = cs => cs.map(c => [c, contrast(rgb(c), mean)]).sort((p, q) => q[1] - p[1])[0];
        let [ink, cr] = by([fg, bg]); if (cr < 4.5) [ink, cr] = by([ink, '#1d1813', '#fffaf3']);
        U('F').set(ink);
        // a scrim of the area's own colour evens out its texture; more where the copy has less contrast
        const sc = new THREE.Color().setRGB(...mean.map(v => v / 255), THREE.SRGBColorSpace);
        U('S').set(sc.r, sc.g, sc.b, Math.min(0.55, 0.15 + std * 2.5 + Math.max(0, 7 - cr) * 0.04));
      }
      if (pr) {                                                  // product rect: right of the copy, or above it on tall faces
        let ph = pl.wide ? 0.86 : 0.5, pw = ph * pr.aspect / s.aspect;
        const maxW = pl.wide ? 0.4 : 0.8; if (pw > maxW) { ph *= maxW / pw; pw = maxW; }
        U('R').set(pl.wide ? 0.76 : 0.5, pl.wide ? 0.5 : 0.95 - ph / 2, pw, ph);   // seated on the bottom on tall faces
      }
      const disc = pl.kind === 'type';
      U('H').set(bd ? 1 : 0, pr ? 1 : 0, disc ? 1 : 0, pl.kind === 'ribbon' ? 2 : pl.box ? (pl.box[0] < 0.05 && pl.box[2] < 0.7 ? 0 : 3) : pl.wide ? 0 : 1);
      if (disc) U('C').set(0.84, 0.3, 0.22 * Math.min(s.aspect, 1.6));
      drawCopy(g, w, h, item, pl);
    }
    m.tex.needsUpdate = true; s.uni['M' + sl].value = m.tex;
    s.contents[k] = { item, kind: pl.kind, urls: [bd && pl.backdrop, pr && pl.product].filter(Boolean) };
  }
  const ready = (s, item) => {                                // starts loading the art; true once it is there (or failed)
    const pl = plan(s, item); if (pl.kind !== 'art') return true;
    for (const u of [pl.backdrop, pl.product]) if (u) image(u, 256);
    return !waiting(pl.backdrop) && !waiting(pl.product);
  };

  function board(g, w, h, t, minute) {
    g.fillStyle = '#10131c'; g.fillRect(0, 0, w, h);
    const every = t.train_every_min, late = t.line_status !== 'good service';
    const next = k => Math.max(1, Math.round(every - ((minute + k * 3.7) % every)));
    g.font = `600 ${h * 0.3}px ${SANS}`; g.textBaseline = 'middle'; g.fillStyle = '#ffd27a';
    g.fillText(`Westbound  ${next(0)} min`, h * 0.25, h * 0.3); g.fillText(`Eastbound  ${next(1)} min`, h * 0.25, h * 0.72);
    if (late) { g.fillStyle = '#ff8a5c'; g.textAlign = 'right'; g.fillText(t.line_status === 'severe delays' ? 'Severe delays' : 'Delays', w - h * 0.25, h * 0.5); g.textAlign = 'left'; }
  }

  /* ---------------------------------------------------------------- per frame */
  // texture resolution follows the zoom, in half-octave steps, so text is redrawn sharp instead of magnified
  const pxPerUnit = () => renderer.domElement.height / ((camera.top - camera.bottom) / camera.zoom);
  const rows = { on: new Map(data.worlds.on.map(r => [r.t, r])), off: new Map(data.worlds.off.map(r => [r.t, r])) };
  let lastI = -1, lastP = null, lastNow = null, rate = 0, hash = 1;   // rate: ticks per ms of the playhead, smoothed
  const rand = () => (hash = (hash * 16807) % 2147483647) / 2147483647;

  function prefetch(i) {                                        // art for the next two ticks, both worlds
    for (let j = i + 1; j <= i + 2 && j < data.ticks.length; j++) for (const w of ['on', 'off']) {
      const r = rows[w].get(data.ticks[j].tick); if (!r) continue;
      for (const it of Object.values(r.s)) { const a = it[5] && art.ads[it[5]]; if (!a) continue;
        for (const u of [a.product, a.wide, a.tall, a.backdrop || art.backdrops[it[0]]]) if (u) image(u, 256); }
    }
  }
  function begin(s, c, delay, dur) {                            // the shown ad goes out; c comes in after `delay` ms
    swap(s); fill(s, 1, c.item, c.w, c.h);
    s.key = c.key; s.start = clock() + delay; s.dur = dur; s.uni.uP.value = 0; s.uni.uDir.value = rand() * Math.PI * 2;
  }

  function update(i, f, world, row) {
    const t = data.ticks[i], minute = +t.time.slice(0, 2) * 60 + +t.time.slice(3), now = clock();
    const p = i + f;                                             // how fast the replay runs, to fit the changes between ticks
    if (lastNow !== null && now > lastNow) rate = Math.abs(p - lastP) > 0.3 ? 0 : rate + (Math.max(0, (p - lastP) / (now - lastNow)) - rate) * 0.1;   // a seek is not speed
    lastP = p; lastNow = now;
    const tickMs = rate > 1e-6 ? 1 / rate : Infinity;
    const dur = Math.max(SHORT, Math.min(LONG, tickMs * 0.5)), spread = Math.min(SPREAD, tickMs * 0.3);
    sweep(now);
    if (i !== lastI) { lastI = i; hash = (t.tick * 7919 + (world === 'on' ? 1 : 2)) % 2147483646 + 1; prefetch(i); }

    const k = Math.pow(2, Math.round(Math.log2(pxPerUnit()) * 2) / 2);
    const changing = [];
    for (const [id, s] of screens) {
      const w = Math.min(4096, Math.max(64, Math.round(s.ww * k))), h = Math.min(4096, Math.max(16, Math.round(s.wh * k)));
      const size = `${w}x${h}`;
      if (s.dep) {
        const key = t.tick + t.line_status;
        if (key !== s.key || size !== s.size) {
          s.key = key; s.size = size; const L = s.layer;
          if (L.canvas.width !== w || L.canvas.height !== h) { L.canvas.width = w; L.canvas.height = h; L.tex.dispose(); }
          board(L.canvas.getContext('2d'), w, h, t, minute + (id === 'dep-2' ? 2 : 0)); L.tex.needsUpdate = true;
        }
        continue;
      }
      if (!artSettled) continue;
      const item = row?.s[id] ?? null, key = JSON.stringify(item) + plan(s, item).kind;   // art arriving later is a change too
      const prog = Math.min(1, Math.max(0, (now - s.start) / s.dur));
      s.uni.uT.value = now / 1000; s.uni.uP.value = prog;
      if (size !== s.size) {                                     // zoom: repaint the shown copy (and an outgoing one) sharp
        s.size = size;
        if (s.contents[1]) fill(s, 1, s.contents[1].item, w, h, s.contents[1].kind);
        if (s.contents[0] && prog < 1) fill(s, 0, s.contents[0].item, w, h, s.contents[0].kind);
      }
      if (key === s.key) { s.pending = null; continue; }
      if (!ready(s, item)) continue;                             // its art is loading: keep the ad on screen a moment longer
      if (s.key === null) { fill(s, 1, item, w, h); s.key = key; continue; }                     // first paint: no change
      if (prog < 1) { s.pending = { item, key, w, h }; continue; }                               // after the running change
      changing.push({ s, item, key, w, h });
    }
    // the screens that change now go one after another, in an order of their own
    for (let j = changing.length - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); [changing[j], changing[r]] = [changing[r], changing[j]]; }
    const jitter = Math.min(80, tickMs * 0.1);
    changing.forEach((c, j) => begin(c.s, c, (changing.length > 1 ? (j / (changing.length - 1)) * spread : 0) + rand() * jitter, dur));
    for (const s of screens.values()) {                          // a change that waited for the last one goes straight on
      if (s.dep || !s.pending || now - s.start < s.dur) continue;
      const c = s.pending; s.pending = null; if (c.key !== s.key) { begin(s, c, 0, dur); s.size = ''; }   // (repainted at today's zoom next frame)
    }
  }

  /* A small picture of an ad for the interface (panel.js): thumb(screen, business, headline, { w, h, dpr }) gives a
     data URL (cached per ad and size, cheap to ask again) or null while its art loads or if it has none. The ad is found
     by business + headline in the replay; the picture is its scene cropped to w:h (or backdrop + cut-out), no text. */
  const byCopy = new Map(), thumbs = new Map();
  for (const w of ['on', 'off']) for (const r of data.worlds[w]) for (const it of Object.values(r.s)) if (it[5]) byCopy.set(it[0] + '|' + it[1], it[5]);
  function thumb(screen, business, headline, { w = 44, h = 26, dpr = devicePixelRatio || 1 } = {}) {
    const a = artOf(business, byCopy.get(business + '|' + headline), productOf.get(business + '|' + headline)), id = a && Object.keys(art.ads).find(k => art.ads[k] === a);
    if (!a) return null;
    const key = `${id}|${w}x${h}@${dpr}`; if (thumbs.has(key)) return thumbs.get(key);
    const sceneUrl = w / h >= 1.3 ? a.wide || a.tall : a.tall || a.wide, bdUrl = sceneUrl || a.backdrop || art.backdrops[business];
    const bd = bdUrl && load(bdUrl), pr = !sceneUrl && a.product ? load(a.product) : null;
    if (!bd?.img || (pr && !pr.img && !pr.failed)) return null;
    const c = document.createElement('canvas'), W = c.width = Math.round(w * dpr), H = c.height = Math.round(h * dpr), g = c.getContext('2d');
    const iw = bd.img.naturalWidth, ih = bd.img.naturalHeight, k = Math.max(W / iw, H / ih);          // cover, leaning to the product
    const ax = sceneUrl && bd.aspect > 1.3 ? 0.7 : 0.5, ay = sceneUrl && bd.aspect < 0.8 ? 0.35 : 0.5;
    const ox = Math.min(0, Math.max(W - iw * k, W / 2 - ax * iw * k)), oy = Math.min(0, Math.max(H - ih * k, H / 2 - ay * ih * k));
    g.drawImage(bd.img, ox, oy, iw * k, ih * k);
    if (pr?.img) { const ph = H * 0.86, pw = ph * pr.aspect; g.drawImage(pr.img, W * 0.76 - pw / 2, H * 0.5 - ph / 2, pw, ph); }
    const url = c.toDataURL('image/webp', 0.85);
    thumbs.set(key, url); return url;
  }

  return { update, count: screens.size, screens, art, thumb };
}
