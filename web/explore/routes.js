// Thousands of computed routes in one draw call. Each instance is a conic, C + A cos s + B sin s
// (cosh, sinh when hyperbolic), from physics/routefield.py; the vertex shader walks s0 to s1.
import * as THREE from "three";

const VERT = `
attribute float u; attribute vec3 C; attribute vec3 A; attribute vec3 B; attribute vec3 S; attribute vec2 cost;
uniform float grow, focusMix, budget, width; uniform vec2 focus; uniform vec2 grid; varying vec4 vCol;
vec3 ramp(float t){ vec3 a = vec3(0.16, 0.95, 0.86), b = vec3(0.24, 0.45, 1.0), c = vec3(0.72, 0.20, 0.85), d = vec3(0.95, 0.16, 0.22);
  return t < 0.33 ? mix(a, b, t * 3.0) : t < 0.66 ? mix(b, c, (t - 0.33) * 3.0) : mix(c, d, min((t - 0.66) * 3.0, 1.0)); }
void main(){
  float i = float(gl_InstanceID); vec2 cell = vec2(floor(i / grid.y), mod(i, grid.y)) / (grid - 1.0);
  float order = cost.x, s = mix(S.x, S.y, min(u, clamp(grow * 1.9 - order * 0.9, 0.0, 1.0)));
  vec3 p = S.z > 0.5 ? C + A * cosh(s) + B * sinh(s) : C + A * cos(s) + B * sin(s);
  float near = exp(-dot((cell - focus) * vec2(9.0, 9.0), (cell - focus) * vec2(9.0, 9.0)));
  float a = mix(0.030 * exp(-order * 3.4) + 0.0016, near * 0.016 + 0.0007, focusMix);
  a *= step(cost.y, budget) * smoothstep(0.0, 0.05, grow);
  vCol = vec4(ramp(order), a);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, p.z, -p.y, 1.0);
  if (a <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

export async function loadField(url) {
  const [meta, buf] = await Promise.all([fetch(url + ".json").then((r) => r.json()), fetch(url + ".bin").then((r) => r.arrayBuffer())]);
  const data = new Float32Array(buf), n = meta.fields.length;
  const f = Object.fromEntries(meta.fields.map((k, i) => [k, i]));
  const count = meta.departures * meta.tofs;
  if (data.length !== count * n) throw new Error("route data does not match its description");
  const total = new Float32Array(count);
  let best = 0;
  for (let i = 0; i < count; i++) { total[i] = data[i * n + f.dv_departure_km_s] + data[i * n + f.dv_capture_km_s]; if (total[i] < total[best]) best = i; }
  const get = (i, key) => data[i * n + f[key]];
  return { meta, data, n, f, count, total, best, get };
}

export function createRoutes(field, segments = 64) {
  const { data, n, f, count, total, best, meta } = field;
  const g = new THREE.InstancedBufferGeometry();
  const u = new Float32Array(segments); for (let i = 0; i < segments; i++) u[i] = i / (segments - 1);
  g.setAttribute("u", new THREE.BufferAttribute(u, 1));
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segments * 3), 3));
  const ib = new THREE.InstancedInterleavedBuffer(data, n);
  const at = (name, size, key) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(ib, size, f[key]));
  at("C", 3, "cx"); at("A", 3, "ax"); at("B", 3, "bx"); at("S", 3, "s0");
  const cost = new Float32Array(count * 2), lo = total[best];
  for (let i = 0; i < count; i++) { cost[2 * i] = Math.min(Math.log(total[i] / lo) / Math.log(6), 1.2); cost[2 * i + 1] = total[i]; }
  g.setAttribute("cost", new THREE.InstancedBufferAttribute(cost, 2));
  g.instanceCount = count;
  const uniforms = { grow: { value: 1 }, focusMix: { value: 0 }, focus: { value: new THREE.Vector2(0.5, 0.5) },
    budget: { value: 1e9 }, width: { value: 1 }, grid: { value: new THREE.Vector2(meta.departures, meta.tofs) } };
  const line = new THREE.Line(g, new THREE.ShaderMaterial({ vertexShader: VERT, uniforms,
    fragmentShader: "varying vec4 vCol; void main(){ gl_FragColor = vec4(vCol.rgb * vCol.a, 1.0); }",
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }));
  line.frustumCulled = false;
  return { line, uniforms };
}
