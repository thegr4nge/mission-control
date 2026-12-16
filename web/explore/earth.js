// Earth, in Earth radii, on ecliptic J2000 axes drawn y-up like the rest of the scene.
// Surface: day, night lights, clouds with shadows, sea glint. Air: single-scattering ray march.
import * as THREE from "three";

const TEX = "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/textures/planets/";

const SURFACE_VERT = `
varying vec2 vUv; varying vec3 vN; varying vec3 vP;
void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

const SURFACE_FRAG = `
uniform sampler2D dayMap, nightMap, packMap, liveMap, dayPatch, nightPatch; uniform vec4 box; uniform vec2 patchMix; uniform vec3 sun; uniform float reveal, liveMix;
varying vec2 vUv; varying vec3 vN; varying vec3 vP;
void main(){
  vec3 n = normalize(vN), v = normalize(cameraPosition - vP);
  vec3 pack = texture2D(packMap, vUv).rgb;                     // relief, roughness, cloud
  float lat = (vUv.y - 0.5) * 3.14159265;
  // relief: tilt the normal by the height slope along east and north
  vec3 north = normalize(cross(n, normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-4, 0.0, 0.0))));
  float h0 = pack.r, hx = texture2D(packMap, vUv + vec2(0.0005, 0.0)).r, hy = texture2D(packMap, vUv + vec2(0.0, 0.001)).r;
  vec3 east = normalize(cross(north, n));
  vec3 nb = normalize(n - (east * (hx - h0) + north * (hy - h0)) * 1.6);
  float flatLight = dot(n, sun), light = dot(nb, sun);
  float cloud = smoothstep(0.18, 0.95, pack.b);
  vec2 shadowUv = vUv - vec2(dot(sun, east) / max(cos(lat), 0.2), dot(sun, north)) * 0.0016;
  float shade = 1.0 - 0.5 * smoothstep(0.2, 0.95, texture2D(packMap, shadowUv).b);
  vec3 ground = texture2D(dayMap, vUv).rgb;
  float sea = 1.0 - smoothstep(0.25, 0.65, pack.g);
  vec3 halfv = normalize(sun + v);
  float glint = sea * (1.0 - cloud) * (pow(max(dot(n, halfv), 1e-4), 120.0) * 0.5 + pow(max(dot(n, halfv), 1e-4), 18.0) * 0.06);
  float day = smoothstep(-0.08, 0.22, flatLight);
  vec3 warm = mix(vec3(1.0, 0.42, 0.18), vec3(1.0), smoothstep(0.0, 0.32, flatLight)); // low sun through air
  vec3 lit = ground * shade * max(light, 0.0) * 1.3 * warm + glint * vec3(1.0, 0.86, 0.66);
  lit = mix(lit, vec3(0.96, 0.98, 1.0) * max(flatLight * 1.25, 0.0) * warm, cloud * 0.92);
  vec2 at = (vUv - box.xy) / (box.zw - box.xy), edge = smoothstep(vec2(0.0), vec2(0.12), at) * smoothstep(vec2(0.0), vec2(0.12), 1.0 - at); float inside = edge.x * edge.y;   // the sharp picture round the launch site
  vec3 lights = texture2D(nightMap, vUv).rgb; lights = pow(lights + 1e-5, vec3(1.35)) * vec3(1.6, 1.12, 0.62) * 1.9;
  if (inside * patchMix.y > 0.0) { vec3 s = texture2D(nightPatch, at).rgb; float g = max(dot(s, vec3(0.4, 0.4, 0.2)) - 0.10, 0.0) / 0.9; lights = mix(lights, mix(vec3(1.0, 0.50, 0.17), vec3(1.0, 0.80, 0.54), g) * pow(g + 1e-5, 1.7) * 2.3, inside * patchMix.y); }
  // NASA's photo of the last full day, where the satellite had daylight; the drawn map fills the polar night
  vec3 live = texture2D(liveMap, vUv).rgb; if (inside * patchMix.x > 0.0) live = mix(live, texture2D(dayPatch, at).rgb, inside * patchMix.x);
  float seen = liveMix * smoothstep(0.004, 0.03, max(live.r, max(live.g, live.b))) * (1.0 - smoothstep(1.02, 1.12, lat));
  float liveCloud = smoothstep(0.22, 0.75, min(live.r, min(live.g, live.b)));
  vec3 photo = live * warm * (max(mix(light, flatLight, liveCloud), 0.0) * 1.25) + glint * (1.0 - liveCloud) * vec3(0.7, 0.6, 0.45);
  lit = mix(lit, photo, seen); cloud = mix(cloud, liveCloud, seen);
  vec3 c = lit * day + lights * (1.0 - cloud * 0.75) * (1.0 - smoothstep(-0.16, 0.04, flatLight));
  c += vec3(0.010, 0.018, 0.035) * (1.0 - day);
  gl_FragColor = vec4(c * reveal, 1.0);
}`;

// Rayleigh and Mie scattering along the view ray, with the planet's shadow. Lengths in Earth radii.
const AIR_FRAG = `
uniform vec3 sun, centre; uniform float reveal; varying vec3 vP;
const float RG = 1.0, RT = 1.022, HR = 0.0034, HM = 0.0011;
const vec3 BR = vec3(13.7, 32.0, 78.0); const float BM = 14.0;
vec2 hit(vec3 o, vec3 d, float r){ float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c;
  if (q < 0.0) return vec2(1e9, -1e9); q = sqrt(q); return vec2(-b - q, -b + q); }
void main(){
  vec3 o = cameraPosition - centre, d = normalize(vP - cameraPosition);
  vec2 a = hit(o, d, RT); if (a.y < 0.0) discard; a.x = max(a.x, 0.0);
  vec2 g = hit(o, d, RG); if (g.x > 0.0) a.y = min(a.y, g.x);
  float ds = (a.y - a.x) / float(STEPS), jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); vec3 R = vec3(0.0), M = vec3(0.0); float dr = 0.0, dm = 0.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = o + d * (a.x + (float(i) + 0.2 + 0.6 * jit) * ds); float h = length(p) - RG;
    float er = exp(-h / HR) * ds, em = exp(-h / HM) * ds; dr += er; dm += em;
    vec2 s = hit(p, sun, RG); if (s.x > 0.0) continue;
    float L = hit(p, sun, RT).y / float(LSTEPS), lr = 0.0, lm = 0.0;
    for (int j = 0; j < LSTEPS; j++) { float k = length(p + sun * (float(j) + 0.5) * L) - RG; lr += exp(-k / HR) * L; lm += exp(-k / HM) * L; }
    vec3 t = exp(-(BR * (dr + lr) + BM * 1.1 * (dm + lm))); R += er * t; M += em * t;
  }
  float mu = dot(d, sun), gg = 0.76;
  float pr = 0.0597 * (1.0 + mu * mu), pm = 0.1194 * (1.0 - gg * gg) * (1.0 + mu * mu) / ((2.0 + gg * gg) * pow(max(1.0 + gg * gg - 2.0 * gg * mu, 1e-3), 1.5));
  gl_FragColor = vec4((R * BR * pr + M * BM * pm) * 11.0 * reveal, 1.0);
}`;

export function createEarth(loader, quality = { steps: 12, lightSteps: 3 }) {
  const group = new THREE.Group();
  let land = null;
  /** Whether a place is open water, from the surface map; null until the map has loaded. */
  const isSea = (lat, lon) => {
    const img = surface.material.uniforms.packMap.value.image; if (!img?.width) return null;
    if (!land) { const c = document.createElement("canvas"); c.width = 2048; c.height = 1024; land = c.getContext("2d", { willReadFrequently: true }); land.drawImage(img, 0, 0, 2048, 1024); }
    return land.getImageData(Math.floor((lon + 180) / 360 * 2048) % 2048, Math.min(Math.floor((90 - lat) / 180 * 1024), 1023), 1, 1).data[1] < 90;
  };
  const tex = (f, srgb) => { const t = loader.load(TEX + f); t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; return t; };
  const sun = new THREE.Vector3(1, 0, 0);
  const reveal = { value: 1 }, liveMix = { value: 0 }, centre = { value: new THREE.Vector3() };
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); blank.needsUpdate = true;
  const surface = new THREE.Mesh(new THREE.SphereGeometry(1, 192, 128), new THREE.ShaderMaterial({
    vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG,
    uniforms: { dayMap: { value: tex("earth_day_4096.jpg", true) }, nightMap: { value: tex("earth_night_4096.jpg", true) },
      packMap: { value: tex("earth_bump_roughness_clouds_4096.jpg") }, sun: { value: sun }, reveal, liveMap: { value: blank }, liveMix,
      dayPatch: { value: blank }, nightPatch: { value: blank }, box: { value: new THREE.Vector4(0, 0, 1, 1) }, patchMix: { value: new THREE.Vector2() } },
  }));
  const air = new THREE.Mesh(new THREE.SphereGeometry(1.022, 128, 96), new THREE.ShaderMaterial({
    defines: { STEPS: quality.steps, LSTEPS: quality.lightSteps },
    vertexShader: "varying vec3 vP; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: AIR_FRAG, uniforms: { sun: { value: sun }, centre, reveal },
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }));
  air.renderOrder = 5;
  const spin = new THREE.Group();      // turns with the day
  spin.add(surface);
  const tilt = new THREE.Group();      // equator against the ecliptic
  tilt.rotation.x = -THREE.MathUtils.degToRad(23.4392911);
  tilt.add(spin);
  group.add(tilt, air);
  const GIBS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&CRS=EPSG:4326&FORMAT=image/jpeg";
  let shown = null, spot = 0;
  /** The land round a launch site, about ten times sharper: the same day's photo, and NASA's map of city lights. */
  async function loadNear(lat, lon) {
    const mine = ++spot, U = surface.material.uniforms, dLat = 20, dLon = Math.min(24 / Math.cos(lat * Math.PI / 180), 60), la = Math.min(Math.max(lat, dLat - 90), 90 - dLat), lo = Math.min(Math.max(lon, dLon - 180), 180 - dLon);
    const bbox = [la - dLat, lo - dLon, la + dLat, lo + dLon].map((x) => x.toFixed(3)), h = 3072, w = Math.min(Math.round(h * dLon / dLat), 4096); U.patchMix.value.set(0, 0);
    const get = async (layer) => {
      const r = await fetch(`${GIBS}&LAYERS=${layer}&BBOX=${bbox}&WIDTH=${w}&HEIGHT=${h}`), t = new THREE.Texture(await createImageBitmap(await r.blob(), { imageOrientation: "flipY" }));
      t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t;
    };
    const set = (key, axis) => (t) => {
      if (mine !== spot) { t.dispose(); return; }
      const old = U[key].value, t0 = performance.now(); U[key].value = t; if (old !== blank) old.dispose(); U.box.value.set((lo - dLon + 180) / 360, (la - dLat + 90) / 180, (lo + dLon + 180) / 360, (la + dLat + 90) / 180);
      const rise = () => { if (mine !== spot) return; const k = Math.min((performance.now() - t0) / 1200, 1); U.patchMix.value[axis] = k; if (k < 1) requestAnimationFrame(rise); }; rise();
    };
    const day = await Promise.resolve(shown).catch(() => null); if (mine !== spot) return;
    await Promise.allSettled([get("VIIRS_CityLights_2012").then(set("nightPatch", "y")), day && get(`VIIRS_NOAA20_CorrectedReflectance_TrueColor&TIME=${day}`).then(set("dayPatch", "x"))]);
  }
  /** Yesterday's Earth from NASA GIBS. Tries back a few days; resolves to the date shown, or null. */
  const loadLive = (size) => { const p = fetchLive(size); shown ||= p; return p; };
  async function fetchLive(size = 4096) {
    for (let back = 1; back <= 4; back++) {
      const day = new Date(Date.now() - back * 864e5).toISOString().slice(0, 10);
      const url = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
        "&LAYERS=VIIRS_NOAA20_CorrectedReflectance_TrueColor&CRS=EPSG:4326&BBOX=-90,-180,90,180" +
        `&WIDTH=${size}&HEIGHT=${size / 2}&FORMAT=image/jpeg&TIME=${day}`;
      try {
        const r = await fetch(url); if (!r.ok) continue;        // decoded off the main thread: it is a big picture
        const image = await createImageBitmap(await r.blob(), { imageOrientation: "flipY" });
        if (!mostlyFull(image)) { image.close(); continue; }    // the day's passes are still coming in
        const t = new THREE.Texture(image); t.flipY = false; t.needsUpdate = true;
        t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping;
        surface.material.uniforms.liveMap.value = t;
        return day;
      } catch { /* try the day before */ }
    }
    return null;
  }
  return { group, spin, tilt, surface, air, sun, reveal, liveMix, centre, loadLive, loadNear, isSea };
}

function mostlyFull(img) {
  const c = document.createElement("canvas"); c.width = 72; c.height = 36;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, 72, 36);
  const d = x.getImageData(0, 10, 72, 16).data; let dark = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 12) dark++;
  return dark < d.length / 4 * 0.04;
}
