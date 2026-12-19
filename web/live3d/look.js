/* Halden Cross, live: the look. Everything about light and colour lives here, so it can be tuned on its own:
   the display transform (AgX with Blender's "Medium High Contrast" look), the key light (Blender's sun as a SpotLight),
   the two baked lightmaps mixed in the shader, glowing materials, the glow, the studio floor, and how a tick's
   weather, daylight and time become a blend of looks. live3d.js calls weightsFor(tick) and apply(weights) every frame.

   Why the display transform is done here, not by three's OutputPass:
   - three's AgX is Blender's "AgX Base"; the Blender renders use "AgX - Medium High Contrast" (contrast 1.2 in AgX log
     space). Without it the clay reads flat and washed out.
   - Blender's glow (a post step on the rendered stills) works on the finished image: only what is already near white glows, by
     a bounded amount. A bloom on scene-linear light grows with the light's strength, so lamps and strips at night
     turned into a haze.
   - The floor and the screens are meant in display colours: the floor is set to the Blender stills' measured colours
     (inverted through the same transform), and the screens (marked alpha 0 by screens.js) skip the transform.
   Every look is a set of parameters (state); a blend of looks blends those in scene-linear light, floor included, so
   the floor, the background and the model change together. */
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/* The studio floor as Blender rendered it: the four corners of the frame and the key's shadow, sRGB 0-255, measured on the
   raw 2560×1600 still of each look (corners are 300×100 px boxes). */
const FLOOR = {
  sunny:    { tl: [195, 184, 189], tr: [168, 156, 163], bl: [206, 197, 201], br: [178, 166, 173], shadow: [53, 59, 72], soft: [0.5, 0.5, 0] },
  overcast: { tl: [164, 156, 164], tr: [150, 143, 152], bl: [173, 165, 173], br: [158, 151, 161], shadow: [138, 132, 145], soft: [0, 0.3, 0.7] },
  rain:     { tl: [143, 132, 144], tr: [131, 120, 134], bl: [153, 142, 153], br: [139, 129, 142], shadow: [123, 115, 128], soft: [0, 0.2, 0.8] },
  dusk:     { tl: [164, 133, 140], tr: [119, 94, 110], bl: [182, 154, 160], br: [133, 109, 127], shadow: [52, 53, 79], soft: [0.4, 0.5, 0.1] },
  night:    { tl: [33, 43, 73], tr: [24, 33, 59], bl: [41, 53, 85], br: [28, 38, 66], shadow: [14, 21, 45], soft: [0.2, 0.5, 0.3] },
};   // shadow: the darkest floor next to the model; soft: weights of the floor shadow's 0.6 m, 2.5 m and 6 m blurs
const NIGHT_LM = { sunny: 0, overcast: 0, rain: 0.35, dusk: 0.6, night: 1 };     // share of the night lightmap
const LM_SCALE = { sunny: 1, overcast: 1.35, rain: 1.25, dusk: 0.9, night: 1 };      // overcast/rain: more sky than the sunny bake holds
const AMBIENT = { overcast: 0.4, rain: 0.38 };                                      // and from every side (flatter than the sunny bake)
const KEY_K = { overcast: 0.12, rain: 0.1, dusk: 1.25 };   // a 150-170 m key is mostly sky: less direct sun, more of the lightmap (LM_SCALE)
const GLOW = { sunny: 0, overcast: 0, rain: 0.25, dusk: 0.45, night: 0.6 };       // the stills' glow

/* ------------------------------------------------------------------ the display transform, in GLSL and in JS */
const PIVOT = -2.45, CONTRAST = 1.2;                 // AgX - Medium High Contrast: log2 contrast 1.2 about ~0.18 (pivot -0.2)
const MIN_EV = -12.47393, MAX_EV = 4.026069;
const GLSL_TONE = /* glsl */`
const mat3 SRGB_TO_2020 = mat3(vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
const mat3 R2020_TO_SRGB = mat3(vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 AGX_IN = mat3(vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
  vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903), vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
const mat3 AGX_OUT = mat3(vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
  vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294), vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
vec3 agxCurve(vec3 x) { vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
vec3 srgbEncode(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 srgbDecode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
// scene-linear sRGB -> display-encoded sRGB, as Blender's AgX + Medium High Contrast
vec3 tone(vec3 c, float exposure) {
  c = AGX_IN * (SRGB_TO_2020 * (c * exposure));
  c = log2(max(c, 1e-10));
  c = (c - ${PIVOT.toFixed(4)}) * ${CONTRAST.toFixed(4)} + ${PIVOT.toFixed(4)};
  c = clamp((c - ${MIN_EV}) / (${MAX_EV} - ${MIN_EV}), 0.0, 1.0);
  c = AGX_OUT * agxCurve(c);
  c = R2020_TO_SRGB * pow(max(c, 0.0), vec3(2.2));
  return srgbEncode(c);
}`;
const M = {
  SRGB_TO_2020: [[0.6274, 0.0691, 0.0164], [0.3293, 0.9195, 0.0880], [0.0433, 0.0113, 0.8956]],
  R2020_TO_SRGB: [[1.6605, -0.1246, -0.0182], [-0.5876, 1.1329, -0.1006], [-0.0728, -0.0083, 1.1187]],
  AGX_IN: [[0.856627153315983, 0.137318972929847, 0.11189821299995], [0.0951212405381588, 0.761241990602591, 0.0767994186031903], [0.0482516061458583, 0.101439036467562, 0.811302368396859]],
  AGX_OUT: [[1.1271005818144368, -0.1413297634984383, -0.14132976349843826], [-0.11060664309660323, 1.157823702216272, -0.11060664309660294], [-0.016493938717834573, -0.016493938717834257, 1.2519364065950405]],
};
const mul = (cols, v) => [0, 1, 2].map(r => cols[0][r] * v[0] + cols[1][r] * v[1] + cols[2][r] * v[2]);
const curve = x => { const x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; };
/* scene-linear -> display-linear (before the sRGB encoding), the same maths as tone() */
function toneLinear(c, exposure) {
  let v = mul(M.AGX_IN, mul(M.SRGB_TO_2020, c.map(x => x * exposure)));
  v = v.map(x => Math.min(1, Math.max(0, ((Math.log2(Math.max(x, 1e-10)) - PIVOT) * CONTRAST + PIVOT - MIN_EV) / (MAX_EV - MIN_EV))));
  v = mul(M.AGX_OUT, v.map(curve)).map(x => Math.pow(Math.max(x, 0), 2.2));
  return mul(M.R2020_TO_SRGB, v).map(x => Math.min(1, Math.max(0, x)));
}
const decode = x => (x /= 255) <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
/* The scene-linear colour that the display transform turns into a given sRGB 0-255 colour. */
function untone(srgb, exposure) {
  const want = srgb.map(decode); let c = want.map(x => x / exposure);
  for (let k = 0; k < 40; k++) {
    const got = toneLinear(c, exposure);
    c = c.map((x, i) => x * Math.pow(Math.max(want[i], 1e-5) / Math.max(got[i], 1e-5), 0.9));
  }
  return c;
}

/* ------------------------------------------------------------------ the grade pass: display transform + glow */
const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
class GradePass extends Pass {
  constructor() {
    super();
    this.exposure = 1; this.glow = 0; this.threshold = 0.72;
    const quad = (fs, uniforms) => new FullScreenQuad(new THREE.ShaderMaterial({ uniforms, vertexShader: VS, fragmentShader: fs, depthTest: false, depthWrite: false }));
    // what glows: the finished image near white (max channel 0.72..1), never a screen
    this.bright = quad(GLSL_TONE + `
      uniform sampler2D tScene; uniform float exposure, threshold; uniform vec2 tap; varying vec2 vUv;
      vec3 b(vec2 uv) { vec4 s = texture2D(tScene, uv); vec3 d = tone(s.rgb, exposure);
        return d * clamp((max(d.r, max(d.g, d.b)) - threshold) / (1.0 - threshold), 0.0, 1.0) * s.a; }
      void main() { gl_FragColor = vec4(0.25 * (b(vUv + tap) + b(vUv - tap) + b(vUv + vec2(tap.x, -tap.y)) + b(vUv - vec2(tap.x, -tap.y))), 1.0); }`,
      { tScene: { value: null }, exposure: { value: 1 }, threshold: { value: 0.72 }, tap: { value: new THREE.Vector2() } });
    this.blur = quad(`
      uniform sampler2D tSrc; uniform vec2 dir; uniform float sigma; varying vec2 vUv;
      void main() { vec3 acc = texture2D(tSrc, vUv).rgb; float wsum = 1.0;
        for (int i = 1; i <= 48; i++) { float x = float(i); if (x > 3.0 * sigma) break;
          float w = exp(-0.5 * x * x / (sigma * sigma)); acc += w * (texture2D(tSrc, vUv + dir * x).rgb + texture2D(tSrc, vUv - dir * x).rgb); wsum += 2.0 * w; }
        gl_FragColor = vec4(acc / wsum, 1.0); }`,
      { tSrc: { value: null }, dir: { value: new THREE.Vector2() }, sigma: { value: 1 } });
    this.final = quad(GLSL_TONE + `
      uniform sampler2D tScene, tSmall, tLarge; uniform float exposure, glow; varying vec2 vUv;
      void main() { vec4 s = texture2D(tScene, vUv);
        vec3 d = mix(srgbEncode(s.rgb), tone(s.rgb, exposure), s.a);          // alpha 0: a screen, shown as painted
        if (glow > 0.0) { vec3 g = texture2D(tSmall, vUv).rgb * 0.6 + texture2D(tLarge, vUv).rgb * 0.4;
          d = 1.0 - (1.0 - d) * (1.0 - clamp(g * glow, 0.0, 1.0)); }
        gl_FragColor = vec4(srgbDecode(d), 1.0); }`,                                    // OutputPass encodes it again
      { tScene: { value: null }, tSmall: { value: null }, tLarge: { value: null }, exposure: { value: 1 }, glow: { value: 0 } });
    const rt = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this.half = [rt(), rt()]; this.quarter = [rt(), rt()]; this.h = 1;
  }
  setSize(w, h) {
    this.h = h;
    for (const t of this.half) t.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    for (const t of this.quarter) t.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
  }
  blurInto(renderer, [a, b], sigma) {          // a -> b (horizontal) -> a (vertical)
    const u = this.blur.material.uniforms; u.sigma.value = sigma;
    u.tSrc.value = a.texture; u.dir.value.set(1 / a.width, 0); renderer.setRenderTarget(b); this.blur.render(renderer);
    u.tSrc.value = b.texture; u.dir.value.set(0, 1 / a.height); renderer.setRenderTarget(a); this.blur.render(renderer);
  }
  render(renderer, writeBuffer, readBuffer) {
    const glow = this.glow > 0.004;
    if (glow) {
      const u = this.bright.material.uniforms; u.tScene.value = readBuffer.texture; u.exposure.value = this.exposure; u.threshold.value = this.threshold;
      for (const [pair, k] of [[this.half, 2], [this.quarter, 4]]) {
        u.tap.value.set(0.25 * k / readBuffer.width, 0.25 * k / readBuffer.height);
        renderer.setRenderTarget(pair[0]); this.bright.render(renderer);
      }
      this.blurInto(renderer, this.half, this.h * 0.006 / 2);       // sigma 0.6 % and 2 % of the height
      this.blurInto(renderer, this.quarter, this.h * 0.02 / 4);
    }
    const f = this.final.material.uniforms;
    f.tScene.value = readBuffer.texture; f.tSmall.value = this.half[0].texture; f.tLarge.value = this.quarter[0].texture;
    f.exposure.value = this.exposure; f.glow.value = glow ? this.glow : 0;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer); this.final.render(renderer);
  }
  dispose() { for (const t of [...this.half, ...this.quarter]) t.dispose(); for (const q of [this.bright, this.blur, this.final]) { q.material.dispose(); q.dispose(); } }
}

/* ------------------------------------------------------------------ the look */
export async function createLook({ renderer, scene, composer, model, manifest, LOOKS, EXP }) {
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;                 // the grade pass does it; OutputPass only encodes sRGB

  /* The key light: Blender's sun is a 66 m area light 260 m away, so it is a SpotLight here (manifest key_light). */
  const KEY = manifest.key_light.sunny.spot, CD_PER_W = KEY.intensity_cd / LOOKS.sunny.lights.find(l => l.name === 'KeyArea').watts;
  const key = new THREE.SpotLight(0xffffff, 1, 0, KEY.angle_rad, KEY.penumbra, KEY.decay);
  key.position.fromArray(KEY.position_gltf); key.target.position.fromArray(KEY.target_gltf);
  key.castShadow = true; key.shadow.mapSize.set(4096, 4096); key.shadow.bias = -0.00006; key.shadow.normalBias = 0.03;
  key.shadow.radius = 2;                                       // a little softer than one texel (the floor's shadow is softer still, below)
  key.shadow.camera.near = 150; key.shadow.camera.far = 420;
  scene.add(key, key.target);

  const grade = new GradePass();
  composer.addPass(grade);

  const texLoader = new THREE.TextureLoader();
  const lmTex = n => new Promise(res => texLoader.load(EXP + manifest.lightmaps[n].files[innerWidth * devicePixelRatio > 1800 ? '4096' : '2048'].file, t => {
    Object.assign(t, { colorSpace: THREE.SRGBColorSpace, flipY: false, channel: 1 }); t.anisotropy = renderer.capabilities.getMaxAnisotropy(); res(t); }));
  const [lmSunny, lmNight] = await Promise.all([lmTex('sunny'), lmTex('night')]);

  // one uniform set shared by every baked material: the two lightmaps are mixed in the shader
  const LM = { lmNight: { value: lmNight }, lmMix: { value: 0 }, lmSunnyI: { value: manifest.lightmaps.sunny.three.lightMapIntensity },
    lmNightI: { value: manifest.lightmaps.night.three.lightMapIntensity }, lmScale: { value: 1 }, lmAmb: { value: 0 } };
  function bake(mat) {
    mat.lightMap = lmSunny; mat.lightMapIntensity = 1;
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, LM);
      sh.fragmentShader = sh.fragmentShader
        .replace('void main() {', 'uniform sampler2D lmNight; uniform float lmMix, lmSunnyI, lmNightI, lmScale, lmAmb;\nvoid main() {')
        .replace('#include <lights_fragment_maps>', THREE.ShaderChunk.lights_fragment_maps.replace(
          'vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;',
          'vec3 lightMapIrradiance = lmScale * mix(lightMapTexel.rgb * lmSunnyI, texture2D( lmNight, vLightMapUv ).rgb * lmNightI, lmMix) + lmAmb;'));
    };
    mat.customProgramCacheKey = () => 'halden-lm';
  }

  const emissive = new Map();                                  // material name -> [materials]
  model.traverse(o => {
    if (!o.isMesh || o.userData.screen) return;                 // screens are painted by screens.js
    const src = o.material, name = src.name, info = manifest.materials[name] || {};
    if (name === 'glass' || name === 'water') {
      o.material = new THREE.MeshLambertMaterial({ color: src.color, transparent: true, opacity: name === 'glass' ? 0.28 : 0.85, depthWrite: name !== 'glass' });
      o.receiveShadow = true; return;
    }
    const m = new THREE.MeshLambertMaterial({ name, color: src.color });
    if (info.lightmap !== false) bake(m);
    if (name.startsWith('emit-')) {
      const c = LOOKS.sunny.emissive[name]?.color_linear;     // Blender's emission colour (linear)
      if (c) m.emissive.setRGB(...c); else m.emissive.copy(src.emissive.getHex() ? src.emissive : src.color);
      m.emissiveIntensity = 0; (emissive.get(name) || emissive.set(name, []).get(name)).push(m);
    }
    o.material = m; o.castShadow = o.receiveShadow = true;
  });

  /* The studio floor Blender rendered under the model. Its colour is a gradient over the frame, like the stills
     (lit from the left), set so it comes out of the display transform as the measured colours. */
  const FU = { fTL: { value: new THREE.Color() }, fTR: { value: new THREE.Color() }, fBL: { value: new THREE.Color() }, fBR: { value: new THREE.Color() },
    fRes: { value: new THREE.Vector2(1, 1) }, fShadow: { value: new THREE.Color() }, fSoft: { value: new THREE.Vector3(0.5, 0.5, 0) }, fMaskA: { value: null }, fMaskB: { value: null }, fMaskC: { value: null }, fMaskM: { value: new THREE.Matrix4() } };
  const floorMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  floorMat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, FU);
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vFloorW;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFloorW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform vec3 fTL, fTR, fBL, fBR, fShadow, fSoft; uniform vec2 fRes; uniform sampler2D fMaskA, fMaskB, fMaskC; uniform mat4 fMaskM; varying vec3 vFloorW;\nvoid main() {')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
        vec2 fq = clamp(gl_FragCoord.xy / fRes, 0.0, 1.0);
        vec2 mq = (fMaskM * vec4(vFloorW, 1.0)).xy * 0.5 + 0.5;
        float fs = all(greaterThan(mq, vec2(0.0))) && all(lessThan(mq, vec2(1.0))) ? dot(fSoft, vec3(texture2D(fMaskA, mq).r, texture2D(fMaskB, mq).r, texture2D(fMaskC, mq).r)) : 0.0;
        vec4 diffuseColor = vec4(mix(mix(mix(fBL, fBR, fq.x), mix(fTL, fTR, fq.x), fq.y), fShadow, fs), opacity);`);
  };
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.position.y = manifest.static.bounds_blender.min[2] - 0.03; scene.add(floor);
  floor.onBeforeRender = r => r.getDrawingBufferSize(FU.fRes.value);

  /* The key's shadow on the floor, drawn once: the static model flattened onto the floor plane from the key's position
     (a planar shadow), seen from above, blurred three ways (0.6, 2.5 and 6 m): a 33 m sun, or a whole overcast sky. */
  {
    const L = new THREE.Vector3().fromArray(KEY.position_gltf), EXT = 95, N = 1024;
    const flat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { L: { value: L }, y0: { value: floor.position.y } },
      vertexShader: 'uniform vec3 L; uniform float y0; void main() { vec3 w = (modelMatrix * vec4(position, 1.0)).xyz; '
        + 'vec3 p = L + (w - L) * ((y0 - L.y) / min(w.y - L.y, -1e-3)); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }' });
    const ms = new THREE.Scene(); model.updateMatrixWorld(true);
    model.traverse(o => { if (!o.isMesh || o.material.name === 'glass' || o.material.name === 'water') return;
      const m = new THREE.Mesh(o.geometry, flat); m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); m.frustumCulled = false; ms.add(m); });
    const cam = new THREE.OrthographicCamera(-EXT, EXT, EXT, -EXT, 1, 2000);
    cam.position.set(KEY.target_gltf[0] + 20, 1000, KEY.target_gltf[2] - 15); cam.up.set(0, 0, -1); cam.lookAt(cam.position.x, 0, cam.position.z);
    cam.updateMatrixWorld(); FU.fMaskM.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const rt = (n = N) => new THREE.WebGLRenderTarget(n, n, { type: THREE.HalfFloatType, depthBuffer: false });
    const A = [rt(), rt()], B = [rt(), rt()], C = [rt(N / 4), rt(N / 4)], prev = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 1);
    for (const pair of [A, B, C]) { renderer.setRenderTarget(pair[0]); renderer.clear(); renderer.render(ms, cam); }
    grade.blurInto(renderer, A, 0.6 / (2 * EXT / N)); grade.blurInto(renderer, B, 2.5 / (2 * EXT / N)); grade.blurInto(renderer, C, 6 / (8 * EXT / N));
    renderer.setRenderTarget(prev); renderer.setClearColor(prevClear, prevAlpha);
    FU.fMaskA.value = A[0].texture; FU.fMaskB.value = B[0].texture; FU.fMaskC.value = C[0].texture; A[1].dispose(); B[1].dispose(); C[1].dispose(); flat.dispose();
  }
  scene.background = new THREE.Color();

  /* ---------------------------------------------------------------- states: what each look sets */
  function stateOf(n) {
    const L = LOOKS[n], ka = L.lights.find(l => l.name === 'KeyArea'), spot = manifest.key_light[n]?.spot;
    const em = {}; for (const [m, e] of Object.entries(L.emissive)) em[m] = e.strength;
    return { ev: L.view.exposure, cd: (spot ? spot.intensity_cd : ka.watts * CD_PER_W) * (KEY_K[n] ?? 1), key: ka.color_linear.slice(),       // Blender's key colour (the manifest's night fit came out too warm on the roofs)
      mix: NIGHT_LM[n], scale: LM_SCALE[n], amb: AMBIENT[n] ?? 0, glow: GLOW[n], em, soft: FLOOR[n].soft.slice(),
      // the floor in scene-linear light (before exposure), so it blends like the model's light does
      floor: ['tl', 'tr', 'bl', 'br', 'shadow'].map(c => untone(FLOOR[n][c], Math.pow(2, L.view.exposure))) };
  }
  const lerpState = (a, b, k) => {           // a new state k of the way from a to b
    const L = (x, y) => typeof x === 'number' ? x + (y - x) * k : Array.isArray(x) ? x.map((v, i) => L(v, y[i])) : Object.fromEntries(Object.keys(x).map(q => [q, L(x[q], y[q] ?? x[q])]));
    return L(a, b);
  };
  const S = Object.fromEntries(Object.keys(FLOOR).map(n => [n, stateOf(n)]));
  // Dawn: the dusk lights with a cooler, rosier sky and a softer sun.
  S.dawn = lerpState(S.dusk, S.night, 0.3); Object.assign(S.dawn, { key: [1.0, 0.66, 0.68], cd: S.dusk.cd * 0.75, mix: 0.55, glow: 0.4, ev: S.dusk.ev });
  // Nights under cloud: no moon, a paler sky lit by the city; rain adds a little to the glow.
  const nightUnder = (n, k, more) => Object.assign(lerpState(S.night, S[n], k), { mix: 1, scale: 1, amb: 0, ev: S.night.ev, em: S.night.em, soft: S.night.soft }, more);
  S['night-overcast'] = nightUnder('overcast', 0.012, { cd: S.night.cd * 0.5, glow: S.night.glow });
  S['night-rain'] = nightUnder('rain', 0.02, { cd: S.night.cd * 0.3, glow: S.night.glow + 0.08 });

  /* A tick's daylight, time and weather as weights over Blender's five looks. Continuous in daylight, so the
     interpolation between ticks (live3d.js) never steps: night -> twilight -> day and back. The names stay Blender's,
     because movers.js lights its movers by them; which night (clear, cloudy, wet) and which twilight (dawn before
     noon, dusk after) is kept aside here and resolved in apply(), from the first tick of the pair just asked for. */
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let asked = [], variant = { night: 'night', dusk: 'dusk' };
  function weightsFor(t) {
    const d = Math.min(1, Math.max(0, t.daylight)), morning = +t.time.slice(0, 2) < 12;
    const wet = t.weather === 'rain' || t.weather === 'drizzle', cloud = wet || t.weather === 'overcast';
    asked.push({ night: wet ? 'night-rain' : cloud ? 'night-overcast' : 'night', dusk: morning ? 'dawn' : 'dusk' });
    const twi = Math.pow(Math.sin(Math.PI * d), 1.5) * (morning ? 0.6 : 0.8) * (cloud ? 0.55 : 1);
    const rest = 1 - twi, kDay = smooth(0.08, 0.92, d);
    return [['night', rest * (1 - kDay)], ['dusk', twi], [wet ? 'rain' : cloud ? 'overcast' : 'sunny', rest * kDay]].filter(([, k]) => k > 1e-4);
  }

  /* ---------------------------------------------------------------- apply */
  const W = {}; let lastT = 0, sig = '';
  /* weights: { state: weight }, summing to 1. Eased over ~0.3 s, so a scrub or a weather change fades instead of cutting. */
  function apply(weights) {
    if (asked.length) { variant = asked[0]; asked = []; }
    weights = Object.fromEntries(Object.entries(weights).map(([n, k]) => [variant[n] || n, k]));
    const now = performance.now(), dt = (now - lastT) / 1000; lastT = now;
    const a = dt > 1 || dt < 0 ? 1 : 1 - Math.exp(-dt / 0.3);    // a jump of the clock (or a hand-set one) snaps
    for (const n of new Set([...Object.keys(W), ...Object.keys(weights)])) {
      const v = (W[n] || 0) + ((weights[n] || 0) - (W[n] || 0)) * a;
      if (v < 1e-4 && !weights[n]) delete W[n]; else W[n] = Math.abs(v - (weights[n] || 0)) < 1e-4 ? (weights[n] || 0) : v;
    }
    const s = Object.entries(W).map(([n, k]) => n + k.toFixed(4)).join(); if (s === sig) return; sig = s;

    let tot = 0, st = null;
    for (const [n, k] of Object.entries(W)) { if (!S[n] || k <= 0) continue; tot += k; st = st ? lerpState(st, S[n], k / tot) : S[n]; }
    if (!st) return;
    const exposure = Math.pow(2, st.ev);
    grade.exposure = exposure; grade.glow = st.glow;
    key.intensity = st.cd; key.color.setRGB(...st.key);
    LM.lmMix.value = st.mix; LM.lmScale.value = st.scale; LM.lmAmb.value = st.amb;
    for (const [name, mats] of emissive) for (const m of mats) m.emissiveIntensity = st.em[name] ?? 0;
    const [tl, tr, bl, br, sh] = st.floor;
    FU.fTL.value.setRGB(...tl); FU.fTR.value.setRGB(...tr); FU.fBL.value.setRGB(...bl); FU.fBR.value.setRGB(...br);
    FU.fShadow.value.setRGB(...sh); FU.fSoft.value.set(...st.soft);
    scene.background.setRGB(...tl.map((v, i) => (v + tr[i] + bl[i] + br[i]) / 4));
  }

  return { weightsFor, apply, key, grade };
}
