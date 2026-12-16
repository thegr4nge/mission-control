// Planets up close, in Earth radii: real maps, true axis tilts and flattening, soft air, and Saturn's rings
// laid out at their measured radii. Until a map arrives (or if it can't), the planet is painted.
import * as THREE from "three";
import { poleVec } from "./lib.js";

const WIKI = "https://upload.wikimedia.org/wikipedia/commons/";
// pole: right ascension and declination of the north pole (IAU); flat: 1 - polar / equatorial radius; wrap: how far light creeps past dusk
const KIND = {
  mercury: { pole: [281.01, 61.45], map: "9/92/Solarsystemscope_texture_2k_mercury.jpg", wrap: 0, air: 0, gain: 2 },
  venus: { pole: [272.76, 67.16], map: "5/57/Solarsystemscope_texture_4k_venus_atmosphere.jpg", wrap: 0.16, air: 1, gain: 1.35, glow: "#ffe2a8", halo: 0.006 },
  mars: { pole: [317.68, 52.89], wrap: 0.03, air: 0.45, gain: 2.1, glow: "#ffb893", halo: 0.0035 },
  jupiter: { pole: [268.06, 64.5], flat: 0.0649, map: "5/5e/Solarsystemscope_texture_8k_jupiter.jpg", wrap: 0.06, air: 0.35, gain: 1.25, glow: "#ffd9b0", gas: 1 },
  saturn: { pole: [40.59, 83.54], flat: 0.098, map: "1/1e/Solarsystemscope_texture_8k_saturn.jpg", wrap: 0.07, air: 0.4, gain: 1.15, glow: "#ffe6b8", gas: 1 },
  uranus: { pole: [257.31, -15.18], flat: 0.0229, map: "9/95/Solarsystemscope_texture_2k_uranus.jpg", wrap: 0.1, air: 0.9, gain: 1.5, glow: "#c9fbff", gas: 0.3 },
  neptune: { pole: [299.36, 43.46], flat: 0.0171, map: "1/1e/Solarsystemscope_texture_2k_neptune.jpg", wrap: 0.1, air: 0.9, gain: 1.7, glow: "#8fb4ff", gas: 0.5 },
};

const NOISE = `float h(vec3 p){ return fract(sin(dot(p, vec3(17.1, 113.5, 71.7))) * 43758.5453); }
  float n3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec2 e = vec2(0.0, 1.0);
    return mix(mix(mix(h(i), h(i + e.yxx), f.x), mix(h(i + e.xyx), h(i + e.yyx), f.x), f.y), mix(mix(h(i + e.xxy), h(i + e.yxy), f.x), mix(h(i + e.xyy), h(i + e.yyy), f.x), f.y), f.z); }
  float fbm(vec3 p){ float s = 0.0, w = 0.5; for (int i = 0; i < 5; i++) { s += w * n3(p); p *= 2.07; w *= 0.5; } return s; }`;
// How much light a ring stops, by distance from the centre in Saturn radii: C, B, the Cassini Division, A and the Encke gap.
const RINGS = `float r1(float x){ float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(fract(sin(i * 91.7) * 4375.5), fract(sin((i + 1.0) * 91.7) * 4375.5), f); }
  float band(float x, float a, float b, float w){ return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x)); }
  float rings(float x, float w){ w = max(w, 0.0008); float g = 0.0, k = 0.5, f = 42.0; for (int i = 0; i < 5; i++) { g += k * mix(r1(x * f), 0.5, smoothstep(0.25, 0.9, f * w)); f *= 2.3; k *= 0.5; }
    float c = band(x, 1.239, 1.527, w) * (0.06 + 0.22 * g), b = band(x, 1.527, 1.951, w) * clamp(0.62 + 0.75 * (g - 0.3), 0.5, 0.97), d = band(x, 1.951, 2.027, w) * (0.05 + 0.1 * g), a = band(x, 2.027, 2.269, w) * (0.52 + 0.22 * g);
    return c + b + d + a * (1.0 - 0.9 * band(x, 2.2138, 2.2192, w)); }`;
const PLACE = "varying vec3 vP; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }";

export function createPlanet(name, radius, look, renderer) {
  const K = KIND[name], flat = 1 - (K.flat || 0), group = new THREE.Group(), pole = new THREE.Vector3(...poleVec(...K.pole)); group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pole);
  const u = { sun: { value: new THREE.Vector3(1, 0, 0) }, centre: { value: new THREE.Vector3() }, pole: { value: pole }, R: { value: radius }, map: { value: null }, mapMix: { value: 0 }, glow: { value: new THREE.Color(K.glow || "#ffffff") },
    a: { value: new THREE.Color(look[1]) }, b: { value: new THREE.Color(look[2]) }, band: { value: look[3] }, wrap: { value: K.wrap }, air: { value: K.air }, gain: { value: K.gain }, gas: { value: K.gas || 0 } };
  group.add(new THREE.Mesh(new THREE.SphereGeometry(radius, 160, 112).scale(1, flat, 1), new THREE.ShaderMaterial({ uniforms: u, defines: { ...(name === "saturn" && { RINGED: 1 }), ...(name === "mars" && { MARS: 1 }), ...(name === "neptune" && { PALE: 1 }) },
    vertexShader: "varying vec3 vN, vP, vO; varying vec2 vUv; void main(){ vUv = uv; vO = normalize(position); vN = normalize(mat3(modelMatrix) * normal); vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `uniform vec3 sun, centre, pole, a, b, glow; uniform float R, band, mapMix, wrap, air, gain, gas; uniform sampler2D map; varying vec3 vN, vP, vO; varying vec2 vUv; ${NOISE} ${RINGS.replace(/\bband\(/g, "zone(")}
      void main(){ vec3 n = normalize(vN), v = normalize(cameraPosition - vP); float l = dot(n, sun), mu = max(dot(n, v), 0.0); vec3 c;
        if (mapMix < 0.5) { vec3 q = vO * mix(5.0, 2.0, band); q.y *= mix(1.0, 9.0, band); c = mix(b, a, smoothstep(0.28, 0.72, fbm(q + fbm(q * 1.7) * 0.9))); }
        else {
          vec2 uv = vUv, gx = dFdx(vUv), gy = dFdy(vUv); float fine = 0.0;
          if (gas > 0.0) { vec3 q = vO * vec3(26.0, 95.0, 26.0); fine = fbm(q + 2.2 * fbm(q * 0.6)) - 0.48; uv += vec2(fine, (fbm(q * 0.8 + 7.0) - 0.48) * 0.3) * 0.0035 * gas; }   // eddies finer than the map holds
          gx.x = abs(gx.x) > 0.5 ? 0.0 : gx.x; gy.x = abs(gy.x) > 0.5 ? 0.0 : gy.x;                  // no seam where longitude wraps
          c = textureGrad(map, uv, gx, gy).rgb * (1.0 + fine * 0.22 * gas);
          #ifdef MARS
          float g = dot(c, vec3(0.35, 0.5, 0.15)); c = mix(vec3(g), c, 0.55) * vec3(1.62, 0.98, 0.62);
          #endif
          #ifdef PALE
          c = mix(vec3(dot(c, vec3(0.3, 0.5, 0.2))) * vec3(1.15, 1.75, 2.0), c, 0.35);                  // Voyager's famous deep blue was a stretched contrast; the true colour is paler
          #endif
        }
        float soft = min(air + gas, 1.0), light = pow(clamp((l + wrap) / (1.0 + wrap), 0.0, 1.0) + 1e-5, 1.0 + wrap * 2.0) * gain;
        light *= mix(1.0, 0.45 + 0.55 * pow(mu + 1e-4, 0.45), soft);                                    // a deep atmosphere darkens to its edge
        vec3 dusk = mix(vec3(1.0, 0.55, 0.32), vec3(1.0), smoothstep(-wrap, 0.12 + wrap * 2.0, l));
        #ifdef RINGED
        vec3 p = (vP - centre) / R; float s = dot(sun, pole), t = -dot(p, pole) / (abs(s) < 1e-4 ? 1e-4 : s); if (t > 0.0) light *= 1.0 - 0.88 * rings(length(p + sun * t), 0.004);   // the rings' shadow
        #endif
        float rim = pow(clamp(1.0 - mu, 1e-4, 1.0), 4.0);
        gl_FragColor = vec4(c * light * mix(vec3(1.0), dusk, soft) + c * 0.003 + glow * rim * air * smoothstep(-wrap - 0.08, 0.45, l) * 0.55, 1.0); }` })));
  if (K.halo) {                                             // the thin shell of air beyond the edge
    const H = K.halo;
    group.add(new THREE.Mesh(new THREE.SphereGeometry(radius * (1 + H * 7), 128, 96), new THREE.ShaderMaterial({ uniforms: { ...u, H: { value: H } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: PLACE,
      fragmentShader: `uniform vec3 sun, centre, glow; uniform float R, H, air, wrap; varying vec3 vP; void main(){ vec3 d = normalize(vP - cameraPosition), o = (cameraPosition - centre) / R, q = o - d * dot(o, d); float b = length(q); if (b < 0.997) discard;
        float l = dot(q / b, sun); gl_FragColor = vec4(glow * air * exp(-max(b - 1.0, 0.0) / H) * smoothstep(-wrap * 1.6 - 0.1, 0.35, l) * 0.8, 1.0); }` })));
  }
  if (name === "saturn") {
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 1.22, radius * 2.29, 360, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: { ...u, squash: { value: 1 / flat - 1 } }, side: THREE.DoubleSide, transparent: true, depthWrite: false, premultipliedAlpha: true, vertexShader: PLACE,
      fragmentShader: `uniform vec3 sun, centre, pole; uniform float R, squash; varying vec3 vP; ${RINGS} void main(){ vec3 p = (vP - centre) / R, v = normalize(cameraPosition - vP); float x = length(p), a = rings(x, fwidth(x));
        vec3 S = sun + pole * dot(sun, pole) * squash; float b = dot(p, S) / dot(S, S), lit = b > 0.0 ? 1.0 : smoothstep(0.985, 1.015, length(p - S * b)); lit = 0.04 + 0.96 * lit;      // the planet's shadow across the rings
        float tilt = dot(v, pole), seen = 1.0 - exp(-a / max(abs(tilt), 0.12) * 2.2); bool front = tilt * dot(sun, pole) > 0.0;
        vec3 c = mix(vec3(0.58, 0.50, 0.42), vec3(0.98, 0.86, 0.68), smoothstep(0.3, 0.95, a)); float light = front ? 0.12 + 0.62 * a * a : 0.5 * a * (1.0 - a) + 0.03;   // from behind, dense rings go dark and thin ones glow
        gl_FragColor = vec4(c * light * lit * 1.15 * seen, seen); }` }));
    ring.renderOrder = 1; group.add(ring);
  }

  let asked = null;
  async function picture() {
    if (name !== "mars") { const r = await fetch(WIKI + K.map); if (!r.ok) throw new Error(r.status); return createImageBitmap(await r.blob(), { imageOrientation: "flipY" }); }
    const c = document.createElement("canvas"); c.width = 4096; c.height = 2048; const x = c.getContext("2d");      // NASA Mars Trek: the Viking colour mosaic, 16 by 8 tiles
    await Promise.all(Array.from({ length: 128 }, (_, k) => new Promise((ok, no) => { const i = new Image(), col = k % 16, row = k >> 4; i.crossOrigin = "anonymous";
      i.onload = () => { x.drawImage(i, col * 256, row * 256); ok(); }; i.onerror = no; i.src = `https://trek.nasa.gov/tiles/Mars/EQ/Mars_Viking_MDIM21_ClrMosaic_global_232m/1.0.0/default/default028mm/3/${row}/${col}.jpg`; })));
    return createImageBitmap(c, { imageOrientation: "flipY" });
  }
  /** Fetch the real map, once. A failure leaves the painted planet and may be tried again. */
  const loadMap = () => asked ||= picture().then((im) => {
    const t = new THREE.Texture(im); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8; t.needsUpdate = true; renderer.initTexture(t); u.map.value = t; u.mapMix.value = 1; return true;
  }).catch(() => { asked = null; return false; });
  group.visible = false;
  return { group, radius, u, loadMap };
}
