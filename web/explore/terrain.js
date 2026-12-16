// Every route as land: launch date runs across, shorter flights lie further back, height is cost.
// Valleys are cheap. The lit part is what the ship's fuel can reach.
import * as THREE from "three";
import { clamp, mix } from "./lib.js";

const W = 2.5, D = 1.3, H = 0.36;

export function createTerrain(renderer) {
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(26, 1, 0.1, 20), state = { mesh: null, field: null, rect: null, rise: 0, tilt: 0, want: 0 };
  const uniforms = { rise: { value: 0 }, push: { value: 10 }, cursor: { value: new THREE.Vector2(-9, -9) }, lo: { value: 1 } };
  const mat = new THREE.ShaderMaterial({ uniforms, transparent: true, side: THREE.DoubleSide,
    vertexShader: `attribute vec3 cost; varying vec3 c; varying vec2 g; varying vec3 vN; varying float depth; uniform float rise;
      void main(){ c = cost; g = uv; vec3 p = position; float wave = smoothstep(0.0, 1.0, clamp(rise * 1.7 - distance(uv, vec2(0.5, 1.0)) * 0.7, 0.0, 1.0)); p.y *= wave; vN = normal; vec4 m = modelViewMatrix * vec4(p, 1.0); depth = -m.z; gl_Position = projectionMatrix * m; }`,
    fragmentShader: `varying vec3 c; varying vec2 g; varying vec3 vN; varying float depth; uniform float push, rise; uniform vec2 cursor;
      vec3 ramp(float t){ vec3 a = vec3(0.16, 0.95, 0.86), b = vec3(0.24, 0.45, 1.0), k = vec3(0.72, 0.20, 0.85), d = vec3(0.95, 0.16, 0.22);
        return t < 0.33 ? mix(a, b, t * 3.0) : t < 0.66 ? mix(b, k, (t - 0.33) * 3.0) : mix(k, d, min((t - 0.66) * 3.0, 1.0)); }
      float ruled(float x, float w){ float f = fwidth(x); float e = abs(fract(x - 0.5) - 0.5) / max(f, 1e-5); return (1.0 - smoothstep(w, w + 1.0, e)) * (1.0 - smoothstep(0.25, 0.6, f)); }
      void main(){
        vec3 n = normalize(vN); float sun = 0.35 + 0.75 * max(dot(n, normalize(vec3(-0.5, 0.75, 0.35))), 0.0);
        float ok = smoothstep(0.06, -0.06, (c.y - push) / max(fwidth(c.y) * 2.0, 0.02)), reach = smoothstep(0.06, -0.06, (c.z - push) / max(fwidth(c.z) * 2.0, 0.02));
        vec3 col = ramp(c.x); float line = ruled(c.x * 16.0, 0.35);
        vec3 lit = col * (0.16 + 0.44 * sun) + col * line * 0.6, mid = col * (0.06 + 0.12 * sun) + col * line * 0.25, off = vec3(0.16, 0.18, 0.24) * (0.16 + 0.2 * sun) + vec3(0.30, 0.33, 0.42) * line * 0.28;
        vec3 o = mix(off, mix(mid, lit, ok), reach);
        float shore = 1.0 - smoothstep(0.8, 2.0, abs(c.y - push) / max(fwidth(c.y), 1e-4)); o += vec3(1.0, 0.78, 0.5) * shore * 0.9;
        vec2 q = abs(g - cursor) / fwidth(g); float cross = max(1.0 - smoothstep(0.4, 1.4, q.x), 1.0 - smoothstep(0.4, 1.4, q.y)); o += vec3(1.0, 0.95, 0.85) * cross * 0.35;
        float edge = smoothstep(0.0, 0.03, min(min(g.x, 1.0 - g.x), min(g.y, 1.0 - g.y)));
        gl_FragColor = vec4(pow(o, vec3(0.4545)), (0.3 + 0.7 * edge) * smoothstep(0.0, 0.25, rise) * 0.97); }` });
  const over = (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true });   // the markers are never hidden by the land
  const pin = new THREE.Group(), stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.0026, 0.0026, 1, 8).translate(0, 0.5, 0), over(0xfff0d8)), bead = new THREE.Mesh(new THREE.SphereGeometry(0.021, 20, 14), over(0xff7a3d)),
    ghost = new THREE.Mesh(new THREE.SphereGeometry(0.013, 16, 12), over(0xfff0d8)); stalk.renderOrder = ghost.renderOrder = 2; bead.renderOrder = 3; ghost.visible = false; scene.add(ghost);
  pin.add(stalk, bead); scene.add(pin); pin.visible = false;

  function load(field) {
    const { meta, total, best } = field, nx = meta.departures, ny = meta.tofs, n = nx * ny, lo = total[best];
    // the rim, walked once round, is repeated at ground level so the land stands as a solid block
    const rim = []; for (let i = 0; i < nx; i++) rim.push(i * ny + ny - 1); for (let j = ny - 2; j >= 0; j--) rim.push((nx - 1) * ny + j); for (let i = nx - 2; i >= 0; i--) rim.push(i * ny); for (let j = 1; j < ny; j++) rim.push(j);
    const all = n + rim.length, pos = new Float32Array(all * 3), uv = new Float32Array(all * 2), cost = new Float32Array(all * 3), idx = new Uint32Array((nx - 1) * (ny - 1) * 6 + (rim.length - 1) * 6);
    const raw = Float32Array.from(total, (v) => clamp(Math.log(v / lo) / Math.log(6), 0, 1));
    // The half-turn ridge is sharper than the grid, so its drawn height is averaged; the numbers never are.
    const blur = (src) => Float32Array.from(src, (_, k) => { const i = Math.floor(k / ny), j = k % ny; let s = 0, w = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= nx || y >= ny) continue; const q = a || b ? 1 : 2; s += src[x * ny + y] * q; w += q; } return s / w; }), once = blur(raw), drawn = blur(blur(blur(once)));
    for (let i = 0, k = 0; i < nx; i++) for (let j = 0; j < ny; j++, k++) {
      const t = drawn[k], u = i / (nx - 1), v = j / (ny - 1);
      pos.set([(u - 0.5) * W, Math.pow(t, 0.85) * H, (v - 0.5) * D], 3 * k); uv.set([u, v], 2 * k); const far = lo * Math.exp(once[k] * Math.log(6)) / total[k]; cost.set([t, total[k] * far, field.get(k, "dv_departure_km_s") * far], 3 * k);   // the shoreline is evened the same way
    }
    let q = 0; for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) { const a = i * ny + j, b = a + ny; idx.set([a, a + 1, b, b, a + 1, b + 1], q); q += 6; }
    rim.forEach((k, r) => { const s = n + r; pos.set([pos[3 * k], -0.05, pos[3 * k + 2]], 3 * s); uv.set([uv[2 * k], uv[2 * k + 1]], 2 * s); cost.set(cost.slice(3 * k, 3 * k + 3), 3 * s); if (r) { idx.set([s - 1, s, rim[r - 1], rim[r - 1], s, k], q); q += 6; } });
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2)); g.setAttribute("cost", new THREE.BufferAttribute(cost, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
    if (state.mesh) { scene.remove(state.mesh); state.mesh.geometry.dispose(); }
    state.mesh = new THREE.Mesh(g, mat); state.field = field; state.pos = pos; scene.add(state.mesh); state.rise = 0; pin.visible = false; uniforms.lo.value = lo;
  }
  const ray = new THREE.Raycaster();
  /** The route under a point of the panel (0..1 from its top left), or -1. Marches the height field, so it is cheap. */
  function pick(x, y) {
    if (!state.mesh) return -1;
    ray.setFromCamera(new THREE.Vector2(x * 2 - 1, 1 - y * 2), cam); const o = ray.ray.origin, d = ray.ray.direction, { meta } = state.field;
    for (let s = 1.5; s < 8; s += 0.008) {
      const px = o.x + d.x * s, py = o.y + d.y * s, pz = o.z + d.z * s, u = px / W + 0.5, v = pz / D + 0.5;
      if (py < -0.02) return -1; if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const k = Math.round(u * (meta.departures - 1)) * meta.tofs + Math.round(v * (meta.tofs - 1)); if (py <= state.pos[3 * k + 1] * state.rise) return k;
    }
    return -1;
  }
  /** Cross-hairs on route k; the pin stands on the chosen route. */
  function mark(k, chosen = k) {
    const { meta } = state.field, u = Math.floor(k / meta.tofs) / (meta.departures - 1), v = (k % meta.tofs) / (meta.tofs - 1); uniforms.cursor.value.set(u, v);
    const spot = (n) => [state.pos[3 * n], state.pos[3 * n + 1], state.pos[3 * n + 2]]; state.pinAt = spot(chosen); state.ghostAt = k === chosen ? null : spot(k); pin.visible = true; state.tilt = (u - 0.5) * 0.12;
  }
  const v = new THREE.Vector3();
  /** Where the foot of the land at (u, v in 0..1) falls in the panel, as fractions. */
  function place(u, w, top) { v.set((u - 0.5) * W, top ? H : -0.05, (w - 0.5) * D).project(cam); return [(v.x + 1) / 2, (1 - v.y) / 2]; }
  let az = 0;
  function frame(dt, rect, pixelRatioOf) {
    state.rise = mix(state.rise, state.want, 1 - Math.exp(-dt * 2.1)); if (state.want === 1 && state.rise > 0.998) state.rise = 1; uniforms.rise.value = state.rise;
    if (!state.mesh || state.rise < 0.004 || !rect.width) return false;
    az = mix(az, state.tilt, 1 - Math.exp(-dt * 3)); cam.aspect = rect.width / rect.height; const r = 2.55 * Math.max(1, 2.1 / cam.aspect); cam.position.set(Math.sin(az) * r, r * 0.98, Math.cos(az) * r); cam.lookAt(0, 0.1, 0.03); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    if (state.pinAt) { const t = 1 - Math.exp(-dt * 16), p = state.pinAt; pin.position.x = mix(pin.position.x, p[0], t); pin.position.y = mix(pin.position.y, p[1] * state.rise, t); pin.position.z = mix(pin.position.z, p[2], t); const up = 0.2 * state.rise; stalk.scale.y = Math.max(up, 1e-4); bead.position.y = up; pin.visible = state.rise > 0.5 || state.want === 1; const g = state.ghostAt; ghost.visible = !!g && pin.visible; if (g) ghost.position.set(g[0], g[1] * state.rise, g[2]); }
    const h = pixelRatioOf; renderer.setViewport(rect.left, h - rect.bottom, rect.width, rect.height); renderer.setScissor(rect.left, h - rect.bottom, rect.width, rect.height); renderer.setScissorTest(true);
    const tone = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping; renderer.clearDepth(); renderer.render(scene, cam); renderer.toneMapping = tone;
    renderer.setScissorTest(false); renderer.setViewport(0, 0, innerWidth, innerHeight); return true;
  }
  return { load, pick, mark, place, frame, state, uniforms };
}
