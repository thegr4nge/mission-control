// The spacecraft: a generic deep-space probe, drawn from simple solids. One unit is twenty metres.
// It flies along +y. The wings turn about x to face the Sun, as real ones do.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const canvas = (w, h, paint) => { const c = document.createElement("canvas"); c.width = w; c.height = h; paint(c.getContext("2d"), w, h); return c; };
const dice = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const texture = (c, srgb) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };

/** Creased foil: every facet is a flat tilt, as a normal map that tiles. */
function foil(n = 256, count = 110) {
  const rnd = dice(11), P = Array.from({ length: count }, () => [rnd() * n, rnd() * n, (rnd() - 0.5) * 1.1, (rnd() - 0.5) * 1.1]);
  return texture(canvas(n, n, (x) => {
    const im = x.createImageData(n, n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let best = 1e9, next = 1e9, p = P[0], q = P[0];
      for (const c of P) {
        let dx = Math.abs(i - c[0]), dy = Math.abs(j - c[1]); dx = Math.min(dx, n - dx); dy = Math.min(dy, n - dy); const d = Math.sqrt(dx * dx + dy * dy);
        if (d < best) { next = best; q = p; best = d; p = c; } else if (d < next) { next = d; q = c; }
      }
      const w = Math.min((next - best) / 5, 1) * 0.5 + 0.5, a = p[2] * w + q[2] * (1 - w), b = p[3] * w + q[3] * (1 - w), l = Math.hypot(a, b, 1);
      im.data.set([(a / l * 0.5 + 0.5) * 255, (b / l * 0.5 + 0.5) * 255, (1 / l * 0.5 + 0.5) * 255, 255], 4 * (j * n + i));
    }
    x.putImageData(im, 0, 0);
  }));
}
/** Solar cells with clipped corners, fingers and bus bars. */
const solar = () => texture(canvas(512, 512, (x, w) => {
  const rnd = dice(5), n = 8, s = w / n; x.fillStyle = "#8d949c"; x.fillRect(0, 0, w, w);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const a = i * s + 2, b = j * s + 2, e = s - 4, c = 9, v = rnd(); x.fillStyle = `rgb(${8 + v * 8},${16 + v * 14},${44 + v * 30})`;
    x.beginPath(); [[c, 0], [e - c, 0], [e, c], [e, e - c], [e - c, e], [c, e], [0, e - c], [0, c]].forEach(([p, q], k) => (k ? x.lineTo(a + p, b + q) : x.moveTo(a + p, b + q))); x.fill();
    x.fillStyle = "rgba(170,185,205,0.16)"; for (let f = 4; f < e; f += 5) x.fillRect(a + f, b + 1, 1, e - 2);
    x.fillStyle = "rgba(200,208,218,0.75)"; x.fillRect(a, b + e * 0.3, e, 1.6); x.fillRect(a, b + e * 0.7, e, 1.6);
  }
}), true);
/** Painted panels: seams, rivets, hatches and louvres. */
const plating = () => texture(canvas(1024, 512, (x, w, h) => {
  const rnd = dice(23), pw = w / 8, ph = h / 3; x.fillStyle = "#7d8186"; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) {
    const a = i * pw, b = j * ph, g = 200 + rnd() * 38; x.fillStyle = `rgb(${g},${g},${g - 3})`; x.fillRect(a + 1.5, b + 1.5, pw - 3, ph - 3);
    x.fillStyle = "rgba(60,62,66,0.55)"; for (let r = 10; r < pw; r += 15) { x.fillRect(a + r, b + 6, 2, 2); x.fillRect(a + r, b + ph - 8, 2, 2); }
    const k = rnd();
    if (k > 0.72) { x.strokeStyle = "#63676c"; x.lineWidth = 2; x.strokeRect(a + 26, b + 38, 74, 84); } else if (k < 0.2) { x.fillStyle = "#2b2e33"; for (let r = 0; r < 9; r++) x.fillRect(a + 22, b + 36 + r * 11, 84, 6); }
  }
}), true);

/** What polished metal has to reflect: black space, a cool glow on one side and a warm one on the other. */
function surroundings(renderer) {
  const s = new THREE.Scene(), pm = new THREE.PMREMGenerator(renderer);
  s.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.ShaderMaterial({ side: THREE.BackSide,
    vertexShader: "varying vec3 d; void main(){ d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `varying vec3 d; void main(){ vec3 n = normalize(d); gl_FragColor = vec4(vec3(0.012, 0.015, 0.022) + vec3(0.30, 0.44, 0.72) * pow(max(dot(n, normalize(vec3(-0.6, -0.7, 0.4))), 1e-4), 3.0)
      + vec3(1.5, 1.2, 0.85) * pow(max(dot(n, normalize(vec3(0.7, 0.4, 0.6))), 1e-4), 14.0), 1.0); }` })));
  const t = pm.fromScene(s, 0.02).texture; pm.dispose(); return t;
}

export function createCraft(renderer, UNIT) {
  const group = new THREE.Group(), wings = new THREE.Group(), envMap = surroundings(renderer), std = (o) => new THREE.MeshStandardMaterial({ envMap, ...o });
  const crease = foil(), kapton = crease.clone(); kapton.repeat.set(3, 2); kapton.needsUpdate = true;
  const M = {
    gold: std({ color: 0xd79a3c, metalness: 1, roughness: 0.3, normalMap: kapton, normalScale: new THREE.Vector2(0.85, 0.85) }), silver: std({ color: 0xc9ccd0, metalness: 1, roughness: 0.36, normalMap: crease, normalScale: new THREE.Vector2(0.55, 0.55) }),
    paint: std({ map: plating(), metalness: 0.05, roughness: 0.55 }), white: std({ color: 0xe8eaea, metalness: 0.05, roughness: 0.5, side: THREE.DoubleSide }),
    dark: std({ color: 0x2c3036, metalness: 0.75, roughness: 0.42 }), steel: std({ color: 0x9aa0a8, metalness: 1, roughness: 0.28 }), lens: std({ color: 0x05070c, metalness: 0.2, roughness: 0.06 }),
    cells: std({ map: solar(), metalness: 0.3, roughness: 0.36 }), back: std({ color: 0x8c8274, metalness: 0.1, roughness: 0.7 }),
    bell: std({ color: 0x6f6660, metalness: 1, roughness: 0.34, side: THREE.DoubleSide, emissive: 0xff5a1e, emissiveIntensity: 0 }),
  };
  const bins = new Map(), tmp = new THREE.Object3D(), TAU = Math.PI * 2, flat = [Math.PI / 2, 0, 0];
  /** Queue a solid; everything of one material becomes one mesh. */
  const put = (g, m, x = 0, y = 0, z = 0, r = [0, 0, 0], home = group) => {
    tmp.position.set(x, y, z); tmp.rotation.set(...r); tmp.updateMatrix(); if (!bins.has(home)) bins.set(home, {}); ((bins.get(home)[m]) ||= []).push((g.index ? g.toNonIndexed() : g).applyMatrix4(tmp.matrix));
  };
  const tube = (r, a, b, m, home) => {
    const p = new THREE.Vector3(...a), q = new THREE.Vector3(...b), d = q.clone().sub(p), e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())), c = p.add(q).multiplyScalar(0.5);
    put(new THREE.CylinderGeometry(r, r, d.length(), 8), m, c.x, c.y, c.z, [e.x, e.y, e.z], home);
  };
  const lathe = (pts, n) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), n), round = (n, f, off = 0) => { for (let i = 0; i < n; i++) { const a = (i + off) / n * TAU; f(Math.cos(a), Math.sin(a), a, i); } };

  // engine: a bell on a gimbal, fed from a foil-wrapped tank
  put(lathe([[0.034, -0.4], [0.03, -0.42], [0.05, -0.46], [0.085, -0.52], [0.112, -0.59], [0.13, -0.67], [0.134, -0.675]], 56), "bell");
  for (const [y, r] of [[-0.5, 0.078], [-0.56, 0.104], [-0.62, 0.122]]) put(new THREE.TorusGeometry(r, 0.0035, 6, 48), "steel", 0, y, 0, flat);
  put(new THREE.CylinderGeometry(0.05, 0.036, 0.08, 20), "steel", 0, -0.37, 0); put(new THREE.CylinderGeometry(0.17, 0.13, 0.03, 32), "dark", 0, -0.315, 0);
  round(6, (x, z) => tube(0.005, [x * 0.05, -0.39, z * 0.05], [x * 0.15, -0.31, z * 0.15], "steel"));
  put(new THREE.CapsuleGeometry(0.192, 0.2, 12, 48), "gold", 0, -0.09, 0); for (const y of [-0.2, 0.02]) put(new THREE.TorusGeometry(0.194, 0.0045, 6, 64), "steel", 0, y, 0, flat);
  round(4, (x, z, a, i) => { put(new THREE.SphereGeometry(0.062, 24, 16), i % 2 ? "silver" : "dark", x * 0.236, -0.2, z * 0.236); tube(0.005, [x * 0.236, -0.14, z * 0.236], [x * 0.2, 0.12, z * 0.2], "steel"); }, 0.5);
  round(8, (x, z, a) => { const b = a + TAU / 8; tube(0.0055, [x * 0.205, -0.28, z * 0.205], [Math.cos(b) * 0.205, 0.15, Math.sin(b) * 0.205], "dark"); });

  // bus: eight painted sides, thrusters, cameras, a radiator
  put(new THREE.CylinderGeometry(0.225, 0.225, 0.3, 8, 1), "paint", 0, 0.29, 0, [0, TAU / 16, 0]); for (const y of [0.137, 0.443]) put(new THREE.CylinderGeometry(0.232, 0.232, 0.014, 8), "dark", 0, y, 0, [0, TAU / 16, 0]);
  put(new THREE.CylinderGeometry(0.12, 0.215, 0.05, 8), "gold", 0, 0.475, 0, [0, TAU / 16, 0]);
  round(4, (x, z, a) => {
    put(new THREE.BoxGeometry(0.05, 0.05, 0.05), "dark", x * 0.235, 0.4, z * 0.235, [0, -a, 0]);
    for (const s of [-1, 1]) put(new THREE.CylinderGeometry(0.006, 0.015, 0.034, 14, 1, true), "steel", x * 0.25, 0.4 + s * 0.04, z * 0.25, [s > 0 ? Math.PI : 0, 0, 0]);
  }, 0.5);
  for (const [x, r] of [[0.07, 0.032], [-0.06, 0.022], [0, 0.016]]) { put(new THREE.CylinderGeometry(r, r, 0.1, 24), "dark", x, 0.34, 0.255, flat); put(new THREE.CylinderGeometry(r * 0.82, r * 0.82, 0.004, 24), "lens", x, 0.34, 0.306, flat); }
  put(new THREE.BoxGeometry(0.26, 0.3, 0.008), "white", 0, 0.27, -0.262); for (let j = 0; j < 12; j++) put(new THREE.BoxGeometry(0.25, 0.003, 0.012), "steel", 0, 0.14 + j * 0.0235, -0.264);
  tube(0.005, [-0.15, 0.47, -0.12], [-0.55, 0.98, -0.5], "steel"); put(new THREE.BoxGeometry(0.035, 0.05, 0.035), "gold", -0.56, 0.99, -0.51); tube(0.003, [0.15, 0.45, -0.14], [0.36, 0.86, -0.44], "steel");

  // the dish, its ribs and its feed
  const bowl = (r) => 0.585 + r * r * 1.15;
  put(lathe(Array.from({ length: 18 }, (_, i) => { const r = 0.02 + i / 17 * 0.31; return [r, bowl(r)]; }), 72), "white"); put(new THREE.TorusGeometry(0.33, 0.005, 8, 72), "steel", 0, bowl(0.33), 0, flat); put(new THREE.CylinderGeometry(0.035, 0.06, 0.1, 20), "dark", 0, 0.54, 0);
  round(12, (x, z) => { const p = (r) => [x * r, bowl(r) - 0.01, z * r]; tube(0.0035, p(0.05), p(0.19), "steel"); tube(0.0035, p(0.19), p(0.325), "steel"); });
  round(3, (x, z) => tube(0.0035, [x * 0.24, bowl(0.24), z * 0.24], [0, 0.86, 0], "steel")); put(new THREE.CylinderGeometry(0.022, 0.034, 0.05, 20), "dark", 0, 0.855, 0); put(new THREE.CylinderGeometry(0.02, 0.03, 0.05, 20), "gold", 0, 0.62, 0);

  // wings: four hinged panels a side, cells on the front, bare composite behind
  for (const s of [-1, 1]) {
    put(new THREE.CylinderGeometry(0.02, 0.02, 0.07, 16), "steel", s * 0.25, 0.29, 0, [0, 0, Math.PI / 2]);
    for (const y of [-0.19, 0.19]) tube(0.007, [s * 0.28, 0, 0], [s * 0.46, y, 0], "dark", wings);
    for (let k = 0; k < 4; k++) {
      const x = s * (0.67 + k * 0.435); put(new THREE.PlaneGeometry(0.405, 0.5), "cells", x, 0, 0.0068, undefined, wings); put(new THREE.BoxGeometry(0.415, 0.51, 0.011), "back", x, 0, 0, undefined, wings);
      for (const y of [-0.16, 0.16]) { put(new THREE.BoxGeometry(0.03, 0.02, 0.018), "steel", x - s * 0.2175, y, 0, undefined, wings); put(new THREE.BoxGeometry(0.4, 0.012, 0.014), "dark", x, y, -0.011, undefined, wings); }
    }
  }
  wings.position.y = 0.29; group.add(wings);
  for (const [home, kinds] of bins) for (const [m, list] of Object.entries(kinds)) { const mesh = new THREE.Mesh(mergeGeometries(list), M[m]); mesh.castShadow = mesh.receiveShadow = true; home.add(mesh); }

  const flame = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.26, 2.3, 48, 24, true).translate(0, -1.15, 0), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { on: { value: 0 }, t: { value: 0 } },
    vertexShader: "varying float y; varying vec3 n, e; void main(){ y = -position.y / 2.3; vec4 m = modelViewMatrix * vec4(position, 1.0); n = normalize(normalMatrix * normal); e = normalize(-m.xyz); gl_Position = projectionMatrix * m; }",
    fragmentShader: `uniform float on, t; varying float y; varying vec3 n, e; void main(){ float soft = pow(abs(dot(normalize(n), normalize(e))) + 1e-4, 2.4), knots = 0.82 + 0.18 * sin(y * 40.0 - t * 26.0), k = clamp(1.0 - y, 0.0, 1.0), fade = k * k * sqrt(k);
      gl_FragColor = vec4((mix(vec3(0.50, 0.66, 1.0), vec3(0.85, 0.42, 0.26), smoothstep(0.0, 0.6, y)) * 0.6 + vec3(1.0, 0.92, 0.8) * pow(k + 1e-4, 14.0)) * soft * fade * knots * on, 1.0); }` }));
  const fire = new THREE.PointLight(0xffb070, 0, 0, 0); flame.position.y = -0.665; fire.position.y = -0.9; group.add(flame, fire);

  const local = new THREE.Vector3(), inv = new THREE.Quaternion(); let heat = 0;
  /** sun: unit direction to the Sun in the scene. The wings follow it; the bell glows while it fires and cools after. */
  function update(sun, dt, t) {
    const on = flame.material.uniforms.on.value; flame.material.uniforms.t.value = t; fire.intensity = on * 3;
    heat += (on - heat) * (1 - Math.exp(-dt * (on > heat ? 1.6 : 0.5))); M.bell.emissiveIntensity = heat * 0.14;
    local.copy(sun).applyQuaternion(inv.copy(group.quaternion).invert()); const want = Math.atan2(-local.y, local.z), w = wings.rotation; w.x += Math.atan2(Math.sin(want - w.x), Math.cos(want - w.x)) * (1 - Math.exp(-dt * 1.2));
  }
  group.scale.setScalar(UNIT); group.visible = false;
  return { group, flame, update };
}
