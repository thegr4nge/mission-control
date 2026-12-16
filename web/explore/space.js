// The world: one camera from sixty metres behind a spacecraft out to Neptune, without a cut.
// Two scenes share the view. `far` is in AU (Sun, orbits, routes); `near` is in Earth radii (planets, craft).
// Both are drawn relative to the camera, which stays at the origin, so nothing jitters at any scale.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { createEarth } from "./earth.js";
import { AU_ER, EARTH_KM, clamp, conicAt, conicParam, glide, mix, siderealAngle, smooth, trackAt } from "./lib.js";

export const draw = (p) => [p[0], p[2], -p[1]];            // ecliptic to the scene's y-up axes
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const LOOK = {                                              // beacon colour, then two surface tones and banding
  mercury: ["#c9bfb2", "#8d8378", "#4b443e", 0.1], venus: ["#f3d9a2", "#e9cf9a", "#b98a4a", 0.5], earth: ["#7db8ff"],
  mars: ["#ff8a5c", "#c1683f", "#6d2f1d", 0.1], jupiter: ["#ecc99b", "#d9b48a", "#8d5a3c", 1], saturn: ["#f0dca6", "#e3cc98", "#a98a5c", 0.8],
  uranus: ["#a9ecef", "#a5dfe4", "#6fb3c4", 0.25], neptune: ["#7f9bff", "#5f7ff0", "#2a3fae", 0.4],
};
const RAD = Math.PI / 180;

export async function createSpace(canvas, system, positions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.autoClear = false;
  const far = new THREE.Scene(), near = new THREE.Scene(), sys = new THREE.Group();
  far.add(sys);
  const farCam = new THREE.PerspectiveCamera(38, 1, 1e-4, 900), nearCam = new THREE.PerspectiveCamera(38, 1, 1e-6, 1e5);
  const loader = new THREE.TextureLoader(); loader.setCrossOrigin("anonymous");
  const bodies = system.bodies, at = (name, mjd) => draw(trackAt(bodies[name], positions, mjd));

  // ---- stars: thickest along the Milky Way (galactic pole at ecliptic longitude 180.02, latitude 29.81)
  {
    const pole = new THREE.Vector3(...draw([Math.cos(29.81 * RAD) * -1, 0, Math.sin(29.81 * RAD)])), n = 11000;
    const pos = new Float32Array(n * 3), mag = new Float32Array(n * 2), v = new THREE.Vector3();
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      do { v.set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); } while (v.lengthSq() > 1 || v.lengthSq() < 0.01 || rnd() > 0.2 + Math.exp(-Math.abs(v.clone().normalize().dot(pole)) * 5));
      v.normalize().multiplyScalar(300); v.toArray(pos, 3 * i);
      mag[2 * i] = Math.pow(rnd(), 7) * 1.0 + 0.06; mag[2 * i + 1] = rnd();
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("mag", new THREE.BufferAttribute(mag, 2));
    const stars = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { px: { value: 1 } },
      vertexShader: `attribute vec2 mag; uniform float px; varying vec3 c; void main(){ gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        gl_PointSize = (1.1 + mag.x * 2.6) * px; c = mix(vec3(1.0, 0.82, 0.66), vec3(0.72, 0.84, 1.0), mag.y) * (0.16 + mag.x * 1.5); }`,
      fragmentShader: "varying vec3 c; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(c * smoothstep(1.0, 0.1, d), 1.0); }" }));
    stars.frustumCulled = false; far.add(stars); far.userData.stars = stars;
  }

  // ---- Sun
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { core: { value: 0.01 } }, vertexShader: "varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform float core; varying vec2 p; void main(){ float r = length(p); if (r > 1.0) discard;
      float disc = smoothstep(core * 1.15, core * 0.85, r), g = core / max(r, core);
      vec3 c = vec3(1.0, 0.93, 0.80) * disc * 2.2 + vec3(1.0, 0.70, 0.40) * (g * g * 0.75 + g * 0.20) * pow(max(1.0 - r, 1e-4), 2.5);
      gl_FragColor = vec4(c, 1.0); }` }));
  sys.add(sun);

  // ---- orbits: a bright wake behind each planet, fading round the loop
  const orbits = {};
  for (const [name, b] of Object.entries(bodies)) {
    const n = 360, pos = new Float32Array(n * 3), ph = new Float32Array(n);
    const k = b.ellipse, ecc = k && Math.hypot(...k.C) / Math.hypot(...k.A), M = (E) => E - ecc * Math.sin(E);
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1), E = k && k.E0 + f * 2 * Math.PI;      // a year longer than the track is drawn from its ellipse
      new THREE.Vector3(...(k ? draw(conicAt(k, E)) : at(name, b.start_mjd2000 + b.period_days * f))).toArray(pos, 3 * i); ph[i] = k ? (M(E) - M(k.E0)) / (2 * Math.PI) : f;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("ph", new THREE.BufferAttribute(ph, 1));
    const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      uniforms: { now: { value: 0 }, gain: { value: 0 }, col: { value: new THREE.Color(LOOK[name][0]) } },
      vertexShader: "attribute float ph; varying float v; void main(){ v = ph; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "uniform float now, gain; uniform vec3 col; varying float v; void main(){ float behind = fract(now - v); gl_FragColor = vec4(col * gain * (0.07 + 0.75 * pow(max(1.0 - behind, 1e-4), 5.0)), 1.0); }" });
    const l = new THREE.Line(g, m); l.frustumCulled = false; sys.add(l); orbits[name] = { line: l, gain: 0.0, want: 0.0 };
  }

  // ---- beacons: a planet too small to see is a steady point of light, never a blown-up ball
  const names = Object.keys(bodies), bPos = new Float32Array(names.length * 3), bCol = new Float32Array(names.length * 3), bSize = new Float32Array(names.length), apparent = {};
  names.forEach((n, i) => new THREE.Color(LOOK[n][0]).toArray(bCol, 3 * i));
  const bg = new THREE.BufferGeometry(); bg.setAttribute("position", new THREE.BufferAttribute(bPos, 3)); bg.setAttribute("color", new THREE.BufferAttribute(bCol, 3)); bg.setAttribute("size", new THREE.BufferAttribute(bSize, 1));
  const beacons = new THREE.Points(bg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, uniforms: { px: { value: 1 } },
    vertexShader: "attribute float size; attribute vec3 color; uniform float px; varying vec3 c; void main(){ c = color; gl_PointSize = size * px; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "varying vec3 c; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; float core = smoothstep(0.24, 0.16, d); gl_FragColor = vec4(mix(c, vec3(1.0), 0.5) * core * 0.95 + c * pow(max(1.0 - d, 1e-4), 3.0) * 0.5, 1.0); }" }));
  beacons.frustumCulled = false; sys.add(beacons);
  const dg = new THREE.BufferGeometry(); dg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3)); dg.setAttribute("color", new THREE.BufferAttribute(new Float32Array([1, 0.86, 0.7]), 3)); dg.setAttribute("size", new THREE.BufferAttribute(new Float32Array(1), 1));
  const shipDot = new THREE.Points(dg, beacons.material); shipDot.frustumCulled = false; far.add(shipDot);   // placed relative to the camera, so it holds still at any range

  // ---- planets up close
  const earth = createEarth(loader); near.add(earth.group);
  const globes = { earth: { group: earth.group, radius: 1 } };
  for (const n of names) if (n !== "earth") {
    const radius = bodies[n].radius_km / EARTH_KM, [, a, b, band] = LOOK[n], group = new THREE.Group(), u = { sun: { value: new THREE.Vector3(1, 0, 0) }, map: { value: null }, hasMap: { value: 0 },
      a: { value: new THREE.Color(a) }, b: { value: new THREE.Color(b) }, band: { value: band } };
    const ball = new THREE.Mesh(new THREE.SphereGeometry(radius, 128, 96), new THREE.ShaderMaterial({ uniforms: u,
      vertexShader: "varying vec3 vN, vP, vO; varying vec2 vUv; void main(){ vUv = uv; vO = normalize(position); vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: `uniform vec3 sun, a, b; uniform float band, hasMap; uniform sampler2D map; varying vec3 vN, vP, vO; varying vec2 vUv;
        float h(vec3 p){ return fract(sin(dot(p, vec3(17.1, 113.5, 71.7))) * 43758.5453); }
        float n3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec2 e = vec2(0.0, 1.0);
          return mix(mix(mix(h(i), h(i + e.yxx), f.x), mix(h(i + e.xyx), h(i + e.yyx), f.x), f.y), mix(mix(h(i + e.xxy), h(i + e.yxy), f.x), mix(h(i + e.xyy), h(i + e.yyy), f.x), f.y), f.z); }
        float fbm(vec3 p){ float s = 0.0, w = 0.5; for (int i = 0; i < 5; i++) { s += w * n3(p); p *= 2.07; w *= 0.5; } return s; }
        void main(){ vec3 n = normalize(vN), v = normalize(cameraPosition - vP); float l = dot(n, sun);
          vec3 q = vO * mix(5.0, 2.0, band); q.y *= mix(1.0, 9.0, band); float t = fbm(q + fbm(q * 1.7) * 0.9);
          vec3 c = mix(b, a, smoothstep(0.28, 0.72, t)); if (hasMap > 0.5) { c = texture2D(map, vUv).rgb; float g = dot(c, vec3(0.35, 0.5, 0.15)); c = mix(vec3(g), c, 0.55) * vec3(1.62, 0.98, 0.62); }
          float rim = pow(clamp(1.0 - dot(n, v), 1e-4, 1.0), 3.5);
          gl_FragColor = vec4(c * (max(l, 0.0) * 2.1 + 0.004) + mix(a, vec3(1.0, 0.75, 0.6), 0.4) * rim * smoothstep(-0.15, 0.5, l) * 0.65, 1.0); }` }));
    group.add(ball);
    if (n === "saturn") {
      const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 1.24, radius * 2.27, 256, 1), new THREE.ShaderMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false, uniforms: { r: { value: radius } },
        vertexShader: "varying float d; void main(){ d = length(position.xy); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "uniform float r; varying float d; void main(){ float x = d / r; float a = 0.55 + 0.35 * sin(x * 90.0) * sin(x * 37.0); a *= smoothstep(1.24, 1.34, x) * smoothstep(2.27, 2.2, x) * (1.0 - smoothstep(0.03, 0.0, abs(x - 1.98)) * 0.9); gl_FragColor = vec4(vec3(0.92, 0.82, 0.64) * a, a); }" }));
      ring.rotation.x = -Math.PI / 2; group.add(ring); group.rotation.set(26.7 * RAD, 0, 0.1);
    }
    group.visible = false; near.add(group); globes[n] = { group, radius, u };
  }
  async function loadMars() {                              // NASA Mars Trek: the Viking colour mosaic, 8 by 4 tiles
    const c = document.createElement("canvas"); c.width = 2048; c.height = 1024; const x = c.getContext("2d");
    await Promise.all(Array.from({ length: 32 }, (_, k) => new Promise((ok, no) => { const i = new Image(), col = k % 8, row = k >> 3; i.crossOrigin = "anonymous";
      i.onload = () => { x.drawImage(i, col * 256, row * 256); ok(); }; i.onerror = no; i.src = `https://trek.nasa.gov/tiles/Mars/EQ/Mars_Viking_MDIM21_ClrMosaic_global_232m/1.0.0/default/default028mm/2/${row}/${col}.jpg`; })));
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; globes.mars.u.map.value = t; globes.mars.u.hasMap.value = 1;
  }

  // ---- the craft: bus, dish, wings, engine. One unit is twenty metres.
  const craft = new THREE.Group(), UNIT = 0.02 / EARTH_KM;
  const sunlight = new THREE.DirectionalLight(0xfff1dc, 3.4), fill = new THREE.HemisphereLight(0x9db8e0, 0x1a1410, 0.55), rim = new THREE.DirectionalLight(0x8fb4ff, 1.5), fire = new THREE.PointLight(0xffb070, 0, 0, 0); near.add(sunlight, sunlight.target, fill, rim, rim.target);
  const flame = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.2, 2.1, 48, 24, true).translate(0, -1.05, 0), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { on: { value: 0 }, t: { value: 0 } },
    vertexShader: "varying float y; varying vec3 n, e; void main(){ y = -position.y / 2.1; vec4 m = modelViewMatrix * vec4(position, 1.0); n = normalize(normalMatrix * normal); e = normalize(-m.xyz); gl_Position = projectionMatrix * m; }",
    fragmentShader: `uniform float on, t; varying float y; varying vec3 n, e; void main(){ float soft = pow(abs(dot(normalize(n), normalize(e))) + 1e-4, 2.4), knots = 0.78 + 0.22 * sin(y * 46.0 - t * 30.0), k = clamp(1.0 - y, 0.0, 1.0), fade = k * k * sqrt(k);
      gl_FragColor = vec4((mix(vec3(0.55, 0.68, 1.0), vec3(0.9, 0.45, 0.25), smoothstep(0.0, 0.55, y)) * 0.7 + vec3(1.0, 0.9, 0.75) * pow(k + 1e-4, 12.0)) * soft * fade * knots * on, 1.0); }` }));
  {
    const gold = new THREE.MeshStandardMaterial({ color: 0xc08a3a, metalness: 0.9, roughness: 0.34 }), white = new THREE.MeshStandardMaterial({ color: 0xe9ecef, metalness: 0.15, roughness: 0.5 }),
      dark = new THREE.MeshStandardMaterial({ color: 0x23262b, metalness: 0.8, roughness: 0.4 }), cell = new THREE.MeshStandardMaterial({ color: 0x1b3d86, emissive: 0x071536, metalness: 0.5, roughness: 0.28, side: THREE.DoubleSide });
    const put = (g, m, x = 0, y = 0, z = 0, r) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); if (r) o.rotation.set(...r); craft.add(o); return o; };
    put(new THREE.BoxGeometry(0.42, 0.62, 0.42), gold); put(new THREE.CylinderGeometry(0.1, 0.2, 0.16, 8), dark, 0, 0.39, 0);
    const dish = new THREE.SphereGeometry(0.46, 48, 20, 0, 6.2832, 0, 0.82); put(dish, Object.assign(white.clone(), { side: THREE.DoubleSide }), 0, 0.9, 0, [Math.PI, 0, 0]); put(new THREE.CylinderGeometry(0.012, 0.012, 0.36), dark, 0, 0.74, 0);
    put(new THREE.CylinderGeometry(0.06, 0.13, 0.2, 24, 1, true), Object.assign(dark.clone(), { side: THREE.DoubleSide }), 0, -0.4, 0);
    for (const s of [-1, 1]) { put(new THREE.CylinderGeometry(0.014, 0.014, 0.3), dark, s * 0.34, 0, 0, [0, 0, Math.PI / 2]);
      for (let k = 0; k < 3; k++) { put(new THREE.BoxGeometry(0.5, 0.62, 0.012), cell, s * (0.74 + k * 0.52), 0, 0); for (let j = -2; j <= 2; j++) put(new THREE.BoxGeometry(0.5, 0.006, 0.016), dark, s * (0.74 + k * 0.52), j * 0.122, 0); } }
    flame.position.y = -0.48; fire.position.y = -0.8; craft.add(flame, fire);
  }
  craft.scale.setScalar(UNIT); craft.visible = false; near.add(craft);

  // ---- the chosen route, and the part already flown
  const N = 220, path = () => { const g = new LineGeometry(); g.setPositions(new Float32Array(N * 3)); return g; };
  const pathMat = (color, w, o) => new LineMaterial({ color, linewidth: w, transparent: true, opacity: o, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
  const route = new Line2(path(), pathMat(0xfff2dc, 2.4, 1)), flown = new Line2(path(), pathMat(0xffb37a, 3, 1));
  for (const l of [route, flown]) { l.frustumCulled = false; l.visible = false; l.renderOrder = 4; sys.add(l); }
  function setRoute(k, extend = 1) {
    if (!k) { route.visible = flown.visible = false; return; }
    const p = []; for (let i = 0; i < N; i++) p.push(...draw(conicAt(k, conicParam(k, extend * i / (N - 1)))));
    for (const l of [route, flown]) { l.geometry.dispose(); l.geometry = path(); l.geometry.setPositions(p); }
    route.visible = true; route.material.opacity = 1; flown.visible = false; flown.userData.extend = extend;
  }
  const setFlown = (f) => { flown.visible = f > 0; route.material.opacity = f > 0 ? 0.28 : 1; flown.geometry.instanceCount = Math.max(1, Math.round((N - 1) * f / (flown.userData.extend || 1))); };

  // ---- thousands of routes, drawn at half size and reused while nothing moves
  const glow = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }), glowScene = new THREE.Scene(), glowHold = new THREE.Group(); glowScene.add(glowHold);
  const glowQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { t: { value: glow.texture }, gain: { value: 1 } }, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: "uniform sampler2D t; uniform float gain; varying vec2 v; void main(){ gl_FragColor = vec4(texture2D(t, v).rgb * gain, 1.0); }" }));
  glowQuad.frustumCulled = false; glowQuad.visible = false; glowQuad.renderOrder = 3; far.add(glowQuad);
  let swarm = null, glowKey = "";
  function setSwarm(s) { glowHold.clear(); swarm = s; glowKey = ""; if (s) glowHold.add(s.line); glowQuad.visible = !!s; }

  // ---- drawing
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 2 }), composer = new EffectComposer(renderer, target);
  const p1 = new RenderPass(far, farCam), p2 = new RenderPass(near, nearCam); p2.clear = false; p2.clearDepth = true;
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.30, 0.7, 0.86);
  composer.addPass(p1); composer.addPass(p2); composer.addPass(bloom); composer.addPass(new OutputPass());
  const size = { w: 1, h: 1, q: 1 };
  function resize(q = size.q) {
    size.w = canvas.clientWidth || innerWidth; size.h = canvas.clientHeight || innerHeight; size.q = q;
    const pr = Math.min(devicePixelRatio || 1, 1.5) * q; renderer.setPixelRatio(pr); renderer.setSize(size.w, size.h, false); composer.setPixelRatio(pr); composer.setSize(size.w, size.h);
    bloom.setSize(size.w * pr / 2, size.h * pr / 2); glow.setSize(Math.round(size.w * pr / 2), Math.round(size.h * pr / 2)); glowKey = "";
    for (const l of [route, flown]) l.material.resolution.set(size.w, size.h);
    far.userData.stars.material.uniforms.px.value = beacons.material.uniforms.px.value = pr;
  }
  addEventListener("resize", () => resize()); resize();

  // ---- the camera rig. Everything that moves, moves through here, with the same weight.
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rig = { mjd: 0, focus: () => [0, 0, 0], from: null, az: 0, el: 0.3, ld: -3.8, ox: 0, oy: 0, vaz: 0, vel: 0, move: null, limits: [-4, 1.5], idle: 0, cam: [0, 0, 0] };
  const near2pi = (a, b) => b + Math.round((a - b) / (2 * Math.PI)) * 2 * Math.PI;
  /** Glide to a new view. to: {focus, az, el, dist, ox, oy}; resolves when it lands, or false if overtaken. */
  function go(to, secs = 3) {
    return new Promise((done) => {
      rig.move?.done(false);
      const a = { focus: rig.focus, az: rig.az, el: rig.el, ld: rig.ld, ox: rig.ox, oy: rig.oy };
      const b = { focus: to.focus || rig.focus, az: to.az == null ? rig.az : near2pi(rig.az, to.az) === to.az ? to.az : to.az + Math.round((rig.az - to.az) / (2 * Math.PI)) * 2 * Math.PI, el: to.el ?? rig.el, ld: to.dist ? Math.log10(to.dist) : rig.ld, ox: to.ox ?? rig.ox, oy: to.oy ?? rig.oy };
      rig.vaz = rig.vel = 0; rig.wantLd = null; rig.move = { a, b, t: 0, secs: still ? Math.min(secs, 0.35) : secs, done };
    });
  }
  const dirOf = (az, el) => [Math.cos(el) * Math.cos(az), Math.sin(el), -Math.cos(el) * Math.sin(az)];
  const anglesOf = (d) => { const r = Math.hypot(...d); return { az: Math.atan2(-d[2], d[0]), el: Math.asin(d[1] / r) }; };
  function stepRig(dt) {
    const m = rig.move; let focus;
    if (m) {
      m.t = Math.min(m.t + dt / m.secs, 1); const g = glide(m.t), { a, b } = m;
      for (const k of ["az", "el", "ld", "ox", "oy"]) rig[k] = mix(a[k], b[k], g);
      const d = 10 ** rig.ld, d0 = 10 ** a.ld, d1 = 10 ** b.ld;        // hand over the focus as the distance grows, so the subject never slides off
      const w = Math.abs(b.ld - a.ld) < 0.6 ? g : d1 > d0 ? smooth(0, 1, (d - d0) / (d1 - d0)) : 1 - smooth(0, 1, (d - d1) / (d0 - d1));
      const p = a.focus(), q = b.focus(); focus = [0, 1, 2].map((i) => mix(p[i], q[i], w)); rig.focusNow = focus;
      if (m.t >= 1) { rig.move = null; rig.focus = b.focus; m.done(true); }
    } else {
      rig.az += rig.vaz * dt; rig.el = clamp(rig.el + rig.vel * dt, -1.35, 1.35); const drag = Math.exp(-dt * 3.2); rig.vaz *= drag; rig.vel *= drag; rig.az += rig.idle * dt;
      if (rig.wantLd != null) { rig.ld = mix(rig.ld, rig.wantLd, 1 - Math.exp(-dt * 6)); if (Math.abs(rig.ld - rig.wantLd) < 1e-4) rig.wantLd = null; }
      focus = rig.focus();
    }
    const dist = 10 ** rig.ld; rig.dist = dist; rig.cam = add(focus, dirOf(rig.az, rig.el), dist); rig.focusNow = focus;
    if (m && m.a.ld > -6 && m.b.ld > -6) {                        // a move between two views of Earth goes round it, never through
      const e = at("earth", rig.mjd), o = add(rig.cam, e, -1), r = Math.hypot(...o) * AU_ER, near = 1.34, floor = 1.04;
      if (r < near && r > 0) rig.cam = add(e, o, (floor + (near - floor) * (r / near) ** (near / (near - floor))) / r);
    }
    for (const c of [farCam, nearCam]) { c.position.set(0, 0, 0); c.up.set(0, 1, 0); c.lookAt(...dirOf(rig.az, rig.el).map((x) => -x)); c.aspect = size.w / size.h; c.setViewOffset(size.w, size.h, -rig.ox * size.w, rig.oy * size.h, size.w, size.h); }
    farCam.near = clamp(dist * 0.05, 1e-10, 1e-3); nearCam.near = Math.max(dist * AU_ER * 0.12, 4e-7); nearCam.far = Math.max(nearCam.near * 1e7, 60); nearCam.updateProjectionMatrix(); farCam.updateProjectionMatrix();
  }
  const v4 = new THREE.Vector3();
  /** Screen position (CSS px) of a scene point in AU; null when behind the camera. */
  function project(p) { v4.set(...add(p, rig.cam, -1)).applyMatrix4(farCam.matrixWorldInverse); if (v4.z > 0) return null; v4.applyMatrix4(farCam.projectionMatrix); return [(v4.x + 1) / 2 * size.w, (1 - v4.y) / 2 * size.h]; }
  const ray = new THREE.Raycaster();
  /** Direction from the camera through a screen point. */
  function aim(x, y) { ray.setFromCamera(new THREE.Vector2(x / size.w * 2 - 1, 1 - y / size.h * 2), farCam); return ray.ray.direction.toArray(); }

  const yearPart = (b, mjd) => { const k = b.ellipse, t = k ? (mjd - k.epoch_mjd2000) / k.period_days : (mjd - b.start_mjd2000) / b.period_days; return t - Math.floor(t); };
  let clock = 0; const onFrame = [], dist = () => rig.dist;
  function frame(dt) {
    clock += dt; for (const f of onFrame) f(dt);
    stepRig(dt); const { cam, mjd } = rig, neg = cam.map((x) => -x);
    sys.position.set(...neg); glowHold.position.set(...neg); farCam.updateMatrixWorld(); nearCam.updateMatrixWorld();
    const sd = Math.hypot(...cam); sun.quaternion.copy(farCam.quaternion); sun.scale.setScalar(sd * 0.5); sun.material.uniforms.core.value = Math.max(0.00465 / sd / 0.5, 0.0075);
    names.forEach((n, i) => {
      const p = at(n, mjd), rel = add(p, cam, -1), d = Math.hypot(...rel), g = globes[n], px = g.radius / (d * AU_ER) / Math.tan(19 * RAD) * size.h; apparent[n] = px;
      bPos.set(p, 3 * i); bSize[i] = 30 * (1 - smooth(3, 9, px)) * (orbits[n].gain > 0.02 || n === "earth" ? 1 : 0);
      g.group.visible = px > 1.5; if (g.group.visible) { g.group.position.set(...rel.map((x) => x * AU_ER)); const s = p.map((x) => -x / Math.hypot(...p)); if (n === "earth") earth.sun.set(...s); else g.u.sun.value.set(...s); }
      const o = orbits[n]; o.gain = mix(o.gain, o.want, 1 - Math.exp(-dt * 2.6)); o.line.material.uniforms.gain.value = o.gain * smooth(2e-3, 3e-2, rig.dist); o.line.visible = o.gain > 0.004; o.line.material.uniforms.now.value = yearPart(bodies[n], mjd);
    });
    for (const k of ["position", "size"]) bg.attributes[k].needsUpdate = true;
    earth.centre.value.copy(earth.group.position); earth.spin.rotation.y = siderealAngle(mjd);
    if (craft.visible) { const p = craft.userData.at(); craft.position.set(...add(p, cam, -1).map((x) => x * AU_ER)); sunlight.position.copy(craft.position).addScaledVector(v4.set(...p).normalize(), -1); sunlight.target.position.copy(craft.position); sunlight.target.updateMatrixWorld(); flame.material.uniforms.t.value = clock; fire.intensity = flame.material.uniforms.on.value * 3;
      const e = at("earth", mjd), out = add(p, e, -1), el = Math.hypot(...out), shade = el * AU_ER < 30 && (out[0] * p[0] + out[1] * p[1] + out[2] * p[2]) / el / Math.hypot(...p) > 0.15 ? 0.06 : 1; sunlight.intensity = mix(sunlight.intensity, 3.4 * shade, 1 - Math.exp(-dt * 1.5));
      const side = dirOf(rig.az + 2.3, 0.5); rim.position.copy(craft.position).add(v4.set(...side)); rim.target.position.copy(craft.position); rim.target.updateMatrixWorld();
      shipDot.position.set(...add(p, cam, -1)); dg.attributes.size.array[0] = 26 * smooth(4e-9, 6e-8, rig.dist); dg.attributes.size.needsUpdate = true; }
    shipDot.visible = craft.visible; const rl = smooth(2e-3, 3e-2, dist()); route.material.opacity = (flown.visible ? 0.28 : 1) * rl; flown.material.opacity = rl;
    if (swarm) {
      const u = swarm.uniforms, key = [rig.az, rig.el, rig.ld, rig.ox, rig.oy, ...cam, u.grow.value, u.focusMix.value, u.focus.value.x, u.focus.value.y, u.budget.value].map((x) => x.toFixed(5)).join();
      if (key !== glowKey) { glowKey = key; renderer.setRenderTarget(glow); renderer.setClearColor(0, 1); renderer.clear(); renderer.render(glowScene, farCam); renderer.setRenderTarget(null); }
    }
    renderer.setClearColor(0, 1); renderer.clear(); composer.render(dt);
  }
  /** Build every shader before it is needed, without blocking: no hitch when a planet first appears. */
  const warm = () => Promise.all([renderer.compileAsync(near, nearCam), renderer.compileAsync(far, farCam)]);
  const probe = new Uint8Array(4), gl = renderer.getContext();
  /** Milliseconds one frame really costs this machine, display timing aside (it waits for the GPU once). */
  function cost() { const t = performance.now(); frame(0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, probe); return performance.now() - t; }
  return { apparent, cost, warm, renderer, size, resize, rig, go, frame, onFrame, project, aim, anglesOf, dirOf, at, earth, globes, orbits, craft, flame, setRoute, setFlown, setSwarm, glowQuad, loadMars, bodies, names, look: LOOK, UNIT, still };
}
