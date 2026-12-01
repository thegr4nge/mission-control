// Mission Control front end. Draws what the physics server computed; computes no physics itself.
// Positions arrive in AU, ecliptic J2000 (x, y in the ecliptic, z north); three.js is y-up, so
// ecliptic (x, y, z) is drawn at (x, z, -y).

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import palette from "./palette.json" with { type: "json" };

const hex = (s) => parseInt(s.slice(1), 16);
const PLANET_COLORS = Object.fromEntries(Object.entries(palette.planets).map(([k, v]) => [k, hex(v)]));
const LEG_COLORS = palette.legs.map(hex);
const MS_PER_DAY = 86400000;
const J2000_MS = Date.UTC(2000, 0, 1, 0, 0, 0); // pykep MJD2000 day 0

const $ = (id) => document.getElementById(id);
const toVec = (p) => new THREE.Vector3(p[0], p[2], -p[1]);
const mjdToDate = (mjd) => new Date(J2000_MS + mjd * MS_PER_DAY);
const dateToMjd = (d) => (d.getTime() - J2000_MS) / MS_PER_DAY;
const isoDay = (mjd) => mjdToDate(mjd).toISOString().slice(0, 10);
const isoMinute = (mjd) => mjdToDate(mjd).toISOString().slice(0, 16).replace("T", " ");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const niceDay = (mjd) => { const d = mjdToDate(mjd); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const niceIso = (iso) => (iso ? niceDay(dateToMjd(new Date(String(iso).slice(0, 16) + "Z"))) : "");
const cap = (s) => String(s || "").replace(/^./, (c) => c.toUpperCase());
// The server rounds to 4 significant figures; JSON drops trailing zeros (2.700 -> 2.7), so put them back.
const sf4 = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return v === null || v === undefined ? "n/a" : String(v);
  const a = Math.abs(v);
  if (a < 5e-5) return "0.000";                           // optimiser noise below 0.1 m/s
  if (a >= 1e3 && a < 1e6 && Number.isInteger(Math.round(v))) return Math.round(v).toLocaleString("en-US");
  if (a >= 1e-3 && a < 1e3) return v.toPrecision(4);
  return v.toExponential(3);
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const u = (v, unit) => `<b>${esc(sf4(v))}</b> ${unit}`;

// ---------------------------------------------------------------- scene
const container = $("scene");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
container.appendChild(renderer.domElement);
const labels = new CSS2DRenderer();
Object.assign(labels.domElement.style, { position: "absolute", inset: "0", pointerEvents: "none" });
container.appendChild(labels.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1000);
camera.position.set(0, 2.2, 2.6);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.listenToKeyEvents(window);
let dirty = true;
controls.addEventListener("change", () => { dirty = true; });

// Labels, in priority order for decluttering: a lower number wins an overlap.
const labelList = [];
function addLabel(obj, text, cls = "", dy = 0.04, priority = 5) {
  const div = document.createElement("div");
  div.className = "label " + cls;
  div.textContent = text;
  const l = new CSS2DObject(div);
  l.position.set(0, dy, 0);
  obj.add(l);
  labelList.push({ div, priority, obj: l });
  return l;
}

const sun = new THREE.Mesh(new THREE.SphereGeometry(0.03, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffd27a }));
scene.add(sun);
addLabel(sun, "Sun", "sun", -0.05, 9);
scene.add(new THREE.GridHelper(80, 80, 0x16203a, 0x0e1526)); // 1 AU squares in the ecliptic

const orbitGroup = new THREE.Group();
const planetGroup = new THREE.Group();
const missionGroup = new THREE.Group();
const markerGroup = new THREE.Group();
scene.add(orbitGroup, planetGroup, missionGroup, markerGroup);

const planetMarkers = {};
for (const [name, color] of Object.entries(PLANET_COLORS)) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 12), new THREE.MeshBasicMaterial({ color }));
  m.visible = false;
  m.userData.label = addLabel(m, cap(name), "", 0.045, 4);
  planetGroup.add(m);
  planetMarkers[name] = m;
}
const craft = new THREE.Mesh(new THREE.OctahedronGeometry(0.024), new THREE.MeshBasicMaterial({ color: 0xffffff }));
craft.visible = false;
addLabel(craft, "spacecraft", "craft", -0.055, 1);
scene.add(craft);

/** Hide labels that overlap a higher-priority label (screen space, after each render). */
function declutter() {
  const shown = [];
  const items = labelList.filter((x) => x.div.style.display !== "none" && x.obj.parent?.visible !== false)
    .sort((a, b) => a.priority - b.priority);
  for (const it of items) it.div.style.visibility = "";
  for (const it of items) {
    const r = it.div.getBoundingClientRect();
    if (!r.width) continue;
    const hit = shown.some((s) => r.left < s.right && r.right > s.left && r.top < s.bottom && r.bottom > s.top);
    if (hit) it.div.style.visibility = "hidden"; else shown.push(r);
  }
}

function resize() {
  const w = container.clientWidth, h = container.clientHeight;
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  labels.setSize(w, h);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
  dirty = true;
  if (state.porkchop) drawPorkchop(state.porkchop);
}
window.addEventListener("resize", resize);

function drawOrbits(orbits) {
  disposeGroup(orbitGroup);
  for (const [name, pts] of Object.entries(orbits)) {
    const g = new THREE.BufferGeometry().setFromPoints(pts.map(toVec));
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ color: PLANET_COLORS[name], transparent: true, opacity: 0.35 }));
    line.name = name;
    orbitGroup.add(line);
  }
  dirty = true;
}

// ---------------------------------------------------------------- time and tracks
const state = {
  tracks: null,          // {times_mjd2000, positions_au: {planet: [[x,y,z]]}}
  legs: [],              // [{from, to, depart_mjd2000, arrive_mjd2000, points_au, times_mjd2000?, dsm_index?}]
  trails: [],            // bright line per leg, drawn up to the spacecraft
  events: [],            // markers of the shown mission: [{kind, t, pos, label, detail}]
  t0: dateToMjd(new Date()) - 30, t1: dateToMjd(new Date()) + 3 * 365,
  t: dateToMjd(new Date()),
  playing: false,
  selected: null,        // the event whose mission is on screen
  pinned: false,         // the user chose a mission: live results stop taking over the view
  porkchop: null,
  groups: new Map(),     // group id -> {el, list, status, bar, started, stage, stages, done}
};

function interp(times, series, t) {
  if (!times || times.length === 0) return null;
  if (t <= times[0]) return series[0];
  const n = times.length - 1;
  if (t >= times[n]) return series[n];
  let lo = 0, hi = n;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid; else hi = mid; }
  const f = (t - times[lo]) / (times[hi] - times[lo]);
  const a = series[lo], b = series[hi];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** Fractional index of time t along a leg: by the server's per-point times when given (DSM legs, whose
 * two coasts differ in length), else points are evenly spaced in time (Lambert arcs). */
function legIndex(leg, t) {
  const n = leg.points_au.length - 1;
  const ts = leg.times_mjd2000;
  if (ts && ts.length === n + 1) {
    if (t <= ts[0]) return 0;
    if (t >= ts[n]) return n;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ts[mid] <= t) lo = mid; else hi = mid; }
    return lo + (t - ts[lo]) / (ts[hi] - ts[lo]);
  }
  return Math.min(Math.max((t - leg.depart_mjd2000) / (leg.arrive_mjd2000 - leg.depart_mjd2000), 0), 1) * n;
}

function craftPosition(t) {
  for (const leg of state.legs) {
    if (t >= leg.depart_mjd2000 && t <= leg.arrive_mjd2000) {
      const f = legIndex(leg, t), pts = leg.points_au;
      const i = Math.min(Math.floor(f), pts.length - 2), w = f - i;
      return { pos: pts[i].map((v, k) => v + (pts[i + 1][k] - v) * w), leg };
    }
  }
  return null;
}

function setTime(t) {
  state.t = Math.min(Math.max(t, state.t0), state.t1);
  $("time").value = String(Math.round(1000 * (state.t - state.t0) / (state.t1 - state.t0)));
  $("date").textContent = isoMinute(state.t) + " UTC";
  if (state.tracks) {
    for (const [name, series] of Object.entries(state.tracks.positions_au)) {
      const p = interp(state.tracks.times_mjd2000, series, state.t);
      if (p) { planetMarkers[name].position.copy(toVec(p)); planetMarkers[name].visible = true; }
    }
  }
  const c = craftPosition(state.t);
  craft.visible = !!c;
  if (c) craft.position.copy(toVec(c.pos));
  state.legs.forEach((leg, i) => {
    const tr = state.trails[i];
    if (!tr) return;
    const n = state.t >= leg.arrive_mjd2000 ? leg.points_au.length : state.t <= leg.depart_mjd2000 ? 0
      : Math.floor(legIndex(leg, state.t)) + 2;
    tr.geometry.setDrawRange(0, Math.min(n, leg.points_au.length));
  });
  $("phase").textContent = phaseText(c);
  dirty = true;
}

function phaseText(c) {
  const first = state.legs[0], last = state.legs[state.legs.length - 1];
  if (!first) return "";
  const span = state.t1 - state.t0;
  const near = state.events.find((e) => Math.abs(e.t - state.t) < span * 0.012);
  if (near) return near.label + (near.detail ? ` · ${near.detail}` : "");
  if (state.t < first.depart_mjd2000) return `Launch in ${(first.depart_mjd2000 - state.t).toFixed(0)} days`;
  if (c) return `Cruise to ${cap(c.leg.to)} · day ${(state.t - first.depart_mjd2000).toFixed(0)} of ` +
    `${(last.arrive_mjd2000 - first.depart_mjd2000).toFixed(0)}`;
  return `Arrived at ${cap(last.to)}`;
}

$("time").addEventListener("input", (e) => setTime(state.t0 + (state.t1 - state.t0) * Number(e.target.value) / 1000));
$("play").addEventListener("click", () => {
  state.playing = !state.playing;
  $("play").innerHTML = state.playing ? "&#10074;&#10074;" : "&#9654;";
  $("play").setAttribute("aria-label", state.playing ? "Pause" : "Play");
  if (state.playing && state.t >= state.t1) setTime(state.t0);
});

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  if (state.playing) {
    setTime(state.t + (state.t1 - state.t0) * dt / 20); // the whole span in 20 s
    if (state.t >= state.t1) { state.playing = false; $("play").innerHTML = "&#9654;"; }
  }
  if (controls.update()) dirty = true;
  if (dirty) {                       // render only when something changed: idle costs nothing
    renderer.render(scene, camera);
    labels.render(scene, camera);
    declutter();
    dirty = false;
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- missions
function disposeGroup(group) {
  for (const o of [...group.children]) {
    o.traverse?.((x) => { if (x.isCSS2DObject) x.element.remove(); });
    o.geometry?.dispose(); o.material?.dispose();
  }
  group.clear();
}

/** The detailed result behind the shown route: a verdict carries it, a flyby ranking shows its best. */
function routeResult(ev) {
  const r = ev.result || {};
  if (ev.kind === "study_verdict") return r.route_detail || {};
  if (ev.kind === "propose_flyby_sequence") return (r.ranked || [])[0] || {};
  return r;
}

/** Launch, flybys, deep-space burns and arrival, from the legs and the tool result. */
function missionEvents(ev, legs) {
  const r = routeResult(ev);
  const enc = r.encounters || [];
  const dsms = r.deep_space_manoeuvres || [];
  const out = [];
  legs.forEach((leg, i) => {
    if (i === 0) {
      const c3 = r.c3_km2_s2 ?? ev.result?.c3_km2_s2;
      out.push({ kind: "launch", t: leg.depart_mjd2000, pos: leg.points_au[0], body: leg.from,
        label: `Launch from ${cap(leg.from)}`, detail: c3 != null ? `C3 ${sf4(c3)} km²/s²` : niceDay(leg.depart_mjd2000) });
    } else {
      const e = enc[i] || {};
      const bits = [];
      if (e.periapsis_altitude_km != null) bits.push(`periapsis ${sf4(e.periapsis_altitude_km)} km`);
      if (e.dv_km_s != null && e.dv_km_s >= 1e-3) bits.push(`burn ${sf4(e.dv_km_s)} km/s`);
      const nth = legs.slice(1, i + 1).filter((l) => l.from === leg.from).length;
      const multi = legs.slice(1).filter((l) => l.from === leg.from).length > 1;
      out.push({ kind: "flyby", t: leg.depart_mjd2000, pos: leg.points_au[0], body: leg.from,
        label: `${cap(leg.from)} flyby${multi ? " " + nth : ""}`, detail: bits.join(", ") || niceDay(leg.depart_mjd2000) });
    }
    const m = dsms[i];
    if (leg.dsm_index != null && m && m.dv_km_s >= 1e-3) {
      out.push({ kind: "dsm", t: leg.dsm_mjd2000, pos: leg.points_au[leg.dsm_index],
        label: "Deep-space burn", detail: `${sf4(m.dv_km_s)} km/s` });
    }
  });
  const last = legs[legs.length - 1];
  if (last) {
    const capture = r.dv_capture_km_s ?? enc[enc.length - 1]?.dv_km_s;
    out.push({ kind: "arrival", t: last.arrive_mjd2000, pos: last.points_au[last.points_au.length - 1], body: last.to,
      label: `Arrive at ${cap(last.to)}`, detail: capture != null ? `capture ${sf4(capture)} km/s` : niceDay(last.arrive_mjd2000) });
  }
  return out;
}

function showMission(ev) {
  disposeGroup(missionGroup);
  disposeGroup(markerGroup);
  for (let i = labelList.length - 1; i >= 0; i--) if (labelList[i].event) labelList.splice(i, 1);
  state.legs = ev.legs || [];
  state.trails = [];
  state.legs.forEach((leg, i) => {
    const color = LEG_COLORS[i % LEG_COLORS.length];
    const pts = leg.points_au.map(toVec);
    missionGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35 })));
    const trail = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color }));
    missionGroup.add(trail);
    state.trails.push(trail);
  });
  state.events = missionEvents(ev, state.legs);
  for (const e of state.events) {
    const holder = new THREE.Object3D();
    holder.position.copy(toVec(e.pos));
    const div = document.createElement("div");
    div.className = `evmark ${e.kind}`;
    div.innerHTML = `<i></i><span>${esc(e.label)}</span>`;
    const l = new CSS2DObject(div);
    holder.add(l);
    markerGroup.add(holder);
    labelList.push({ div, priority: e.kind === "dsm" ? 2 : 3, obj: l, event: true });
  }
  if (ev.tracks) {
    state.tracks = ev.tracks;
    state.t0 = ev.tracks.times_mjd2000[0];
    state.t1 = ev.tracks.times_mjd2000[ev.tracks.times_mjd2000.length - 1];
  }
  const bodies = new Set(state.legs.flatMap((l) => [l.from, l.to]));
  for (const line of orbitGroup.children) line.material.opacity = bodies.size === 0 || bodies.has(line.name) ? 0.6 : 0.15;
  drawTicks();
  fitCamera();
  setTime(state.t0);
  $("mission-title").textContent = title(ev);
  if (ev.porkchop) drawPorkchop(ev.porkchop); else clearPorkchop();
  legend();
  $("empty").hidden = true;
}

function drawTicks() {
  const box = $("ticks");
  box.innerHTML = "";
  for (const e of state.events) {
    const b = document.createElement("b");
    b.className = e.kind;
    b.style.left = `${100 * (e.t - state.t0) / (state.t1 - state.t0)}%`;
    b.title = `${e.label}: ${niceDay(e.t)}${e.detail ? " · " + e.detail : ""}`;
    b.addEventListener("click", () => setTime(e.t));
    box.append(b);
  }
}

function fitCamera() {
  let r = 1.2;
  for (const leg of state.legs) for (const p of leg.points_au) r = Math.max(r, Math.hypot(p[0], p[1], p[2]) * 1.15);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.set(0, 0, 0);
  camera.position.copy(dir.multiplyScalar(r * 2.4));
  dirty = true;
}

function legend() {
  const legs = state.legs.map((l, i) =>
    `<span style="color:${palette.legs[i % palette.legs.length]}">━</span> ${esc(cap(l.from))} → ${esc(cap(l.to))}`);
  $("legend").innerHTML = (legs.length ? legs.join("<br>") + "<br>" : "") +
    "Bright: flown so far. Grid: 1 AU squares, ecliptic J2000. Arcs and planets from pykep.";
}

const route = (seq) => seq.map(cap).join(" → ");

function title(ev) {
  const r = ev.result || {};
  switch (ev.kind) {
    case "study_verdict": return `${r.title}: ${r.route}`;
    case "propose_flyby_sequence": return r.ranked?.[0] ? `Best gravity-assist route: ${route(r.ranked[0].sequence)}` : "Gravity-assist routes";
    case "design_dsm_trajectory": return `${route(r.sequence || [])} with deep-space burns`;
    case "next_launch_opportunities": return `${cap(r.origin)} → ${cap(r.destination)}: next windows`;
    case "find_launch_window": return `${cap(r.origin)} → ${cap(r.destination)}, best launch ${niceIso(r.departure_utc)}`;
    case "solve_transfer": return `${cap(r.origin)} → ${cap(r.destination)}, launch ${niceIso(r.departure_utc)}`;
    default: return cardTitle(ev);
  }
}

function cardTitle(ev) {
  const r = ev.result || {};
  switch (ev.kind) {
    case "study_verdict": return "Recommendation";
    case "next_launch_opportunities": return `Launch windows, ${cap(r.origin)} to ${cap(r.destination)}`;
    case "find_launch_window": {
      const d = String(r.departure_utc);
      return `Best transfer in the ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)} window`;
    }
    case "solve_transfer": return `Transfer on fixed dates`;
    case "propose_flyby_sequence": return "Gravity-assist routes, ranked";
    case "design_dsm_trajectory": return `Route with deep-space burns`;
    case "check_delta_v_budget": return "Spacecraft delta-v budget";
    case "hohmann_transfer": return "Hohmann transfer";
    case "propagate": return "Orbit propagation";
    default: return ev.kind;
  }
}

const pill = (ok, yes = "FEASIBLE", no = "NOT FEASIBLE") => `<span class="pill ${ok ? "ok" : "bad"}">${ok ? yes : no}</span>`;

function facts(ev) {
  const r = ev.result || {};
  const join = (...xs) => xs.filter(Boolean).join(" · ");
  switch (ev.kind) {
    case "study_verdict": {
      const b = r.budget;
      const kpi = (label, v) => `<div class="kpi"><small>${label}</small><b>${v}</b></div>`;
      return `<div class="route">${esc(r.route)}</div>` +
        `<div class="kpis">${kpi("Launch", esc(niceIso(r.departure_utc)))}${kpi("Arrive", esc(niceIso(r.arrival_utc)))}` +
        `${kpi("Time of flight", esc(sf4(r.time_of_flight_days)) + " d")}${kpi("Launch C3", esc(sf4(r.c3_km2_s2)) + " km²/s²")}` +
        `${kpi("Total Δv", esc(sf4(r.dv_total_km_s)) + " km/s")}` +
        (b ? kpi("Spacecraft Δv", `${esc(sf4(b.required_with_margin_km_s))} / ${esc(sf4(b.available_km_s))}`) : "") + `</div>` +
        (b ? `${pill(b.feasible)} ${b.feasible ? `spare ${u(b.surplus_km_s, "km/s")}` :
          `short ${u(Math.abs(b.surplus_km_s), "km/s")}: needs ${u(b.propellant_needed_kg, "kg")} propellant, ` +
          `${u(b.propellant_available_kg, "kg")} loaded`}` : "") +
        (r.any_feasible === false ? `<div class="warn">No route examined closes the budget.</div>` : "") +
        ((r.alternatives || []).length ? `<div class="csub" style="margin-top:6px">Also examined: ` +
          r.alternatives.map((a) => `${esc(a.route)} ${esc(sf4(a.dv_total_km_s))} km/s` +
            (a.feasible === undefined ? "" : a.feasible ? " ✓" : " ✗")).join("; ") + `</div>` : "") +
        (r.pdf ? `<div style="margin-top:6px"><a href="${esc(r.pdf)}" target="_blank" rel="noopener">Open the PDF report</a></div>` : "");
    }
    case "solve_transfer":
    case "find_launch_window":
      return join(`${esc(niceIso(r.departure_utc))} → ${esc(niceIso(r.arrival_utc))}`, u(r.time_of_flight_days, "d"),
        `C3 ${u(r.c3_km2_s2, "km²/s²")}`) + "<br>" +
        join(`depart ${u(r.dv_departure_km_s, "km/s")}`, `capture ${u(r.dv_capture_km_s, "km/s")}`,
          `total ${u(r.dv_total_km_s, "km/s")}`);
    case "propose_flyby_sequence":
      return (r.ranked || []).map((s, i) => `${i + 1}. ${esc(route(s.sequence))}: ${u(s.dv_total_km_s, "km/s")}, ` +
        `launch ${esc(niceIso(s.encounters?.[0]?.date_utc))}`).join("<br>") +
        (r.skipped?.length ? `<br><span class="csub">Not evaluated: ${r.skipped.map((s) => esc(route(s.sequence))).join(", ")}</span>` : "");
    case "design_dsm_trajectory":
      return join(`total ${u(r.dv_total_km_s, "km/s")}`, `deep-space burns ${u(r.dv_deep_space_total_km_s, "km/s")}`,
        `C3 ${u(r.c3_km2_s2, "km²/s²")}`, u(r.time_of_flight_days, "d")) + "<br>" +
        (r.encounters || []).map((e) => `${esc(cap(e.body))} ${esc(e.role)} ${esc(niceIso(e.date_utc))}` +
          (e.periapsis_altitude_km != null ? `, periapsis ${esc(sf4(e.periapsis_altitude_km))} km` : "")).join("<br>");
    case "next_launch_opportunities":
      return (r.opportunities || []).map((o, i) => {
        const b = o.best_c3 || {};
        return `${i + 1}. ${esc(niceIso(b.departure_utc))}: C3 ${u(b.c3_km2_s2, "km²/s²")}, ${u(b.time_of_flight_days, "d")}` +
          (o.note ? ` <span class="pill bad">past its best</span>` : "");
      }).join("<br>") + `<br><span class="csub">windows every ${esc(sf4(r.synodic_period_days))} days</span>`;
    case "hohmann_transfer":
      return join(`burn 1 ${u(r.dv_first_burn_km_s, "km/s")}`, `burn 2 ${u(r.dv_second_burn_km_s, "km/s")}`,
        `total ${u(r.dv_total_km_s, "km/s")}`, u(r.time_of_flight_hours, "h"));
    case "check_delta_v_budget":
      return `${pill(r.feasible)} needs ${u(r.required_with_margin_km_s, "km/s")} with ${esc(String(r.margin_percent))} % margin, ` +
        `has ${u(r.available_km_s, "km/s")}`;
    case "propagate": {
      const e = r.final_elements || {};
      return join(`a ${u(e.semi_major_axis_km, "km")}`, `e ${u(e.eccentricity, "")}`, `i ${u(e.inclination_deg, "°")}`,
        `about ${esc(r.central_body)}`);
    }
    default:
      return "";
  }
}

/** Every field of a result, flattened, so nothing the tool returned is hidden. */
function numbersTable(result) {
  const rows = [];
  const walk = (v, key) => {
    if (key.endsWith("route_detail") || key.endsWith("alternatives")) return;
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${key}[${i + 1}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}.${k}` : k);
    else rows.push([key, typeof v === "number" ? sf4(v) : v === null ? "n/a" : String(v)]);
  };
  walk(result || {}, "");
  return `<details class="more"><summary>All numbers and assumptions (${rows.length})</summary><table>` +
    rows.map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, " "))}</td><td>${esc(v)}</td></tr>`).join("") + `</table></details>`;
}

function groupFor(ev) {
  if (!ev.group) return $("log");
  let g = state.groups.get(ev.group);
  if (!g) {
    const el = document.createElement("li");
    el.className = "group";
    el.innerHTML = `<details open><summary><span class="gtitle"></span><span class="gstatus"></span>` +
      `<span class="bar"><i style="width:0%"></i></span></summary><ol></ol></details>`;
    const d = el.firstChild;
    el.querySelector(".gtitle").textContent = ev.group_title || ev.group;
    g = { el, list: d.querySelector("ol"), status: el.querySelector(".gstatus"), bar: el.querySelector(".bar i"),
      started: (ev.time_unix || Date.now() / 1000) * 1000, stage: 0, stages: 0, text: "", done: false, failed: false };
    state.groups.set(ev.group, g);
    $("log").prepend(el);
  }
  return g.list;
}

function updateGroup(ev) {
  groupFor(ev);
  const g = state.groups.get(ev.group);
  if (ev.stage) { g.stage = ev.stage; g.stages = ev.stages; }
  if (ev.text) g.text = ev.text;
  if (ev.done) { g.done = true; g.ended = ev.time_unix * 1000; g.el.classList.add("done"); }
  if (ev.failed) { g.failed = true; g.ended = ev.time_unix * 1000; g.el.classList.add("failed"); }
  renderGroupStatus(g);
}

function renderGroupStatus(g) {
  const secs = Math.max(0, ((g.ended || Date.now()) - g.started) / 1000);
  const clock = `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
  const stage = g.stages ? `step ${g.stage} of ${g.stages}` : "";
  g.status.textContent = g.done ? `Done in ${clock}` : g.failed ? `${g.text} (${clock})` : `${stage}: ${g.text} · ${clock}`;
  g.bar.style.width = g.done ? "100%" : g.stages ? `${Math.min(100, 100 * g.stage / g.stages)}%` : "5%";
}
setInterval(() => { for (const g of state.groups.values()) if (!g.done && !g.failed) renderGroupStatus(g); }, 1000);

function addLog(ev, live) {
  const li = document.createElement("li");
  li.className = "card" + (ev.kind === "study_verdict" ? " verdict" : "");
  const when = ev.time_unix ? new Date(ev.time_unix * 1000).toISOString().slice(11, 16) + " UTC" : "";
  const label = ev.label && ev.kind !== "study_verdict" ? `<div class="csub">${esc(ev.label)}</div>` : "";
  li.innerHTML = `<span class="when">${esc(when)}</span><div class="ctitle">${esc(cardTitle(ev))}` +
    (ev.kind === "study_verdict" ? ` <span class="pill rec">RECOMMENDED</span>` : "") + `</div>${label}` +
    `<div class="facts">${facts(ev)}</div>` +
    (ev.result && ev.result.warning ? `<div class="warn">${esc(ev.result.warning)}</div>` : "") +
    (ev.geometry_error ? `<div class="warn">Could not draw this route: ${esc(ev.geometry_error)}</div>` : "") +
    numbersTable(ev.kind === "study_verdict" ? { ...ev.result } : ev.result);
  li.querySelector("details.more")?.addEventListener("click", (e) => e.stopPropagation());
  if (ev.legs) {
    li.classList.add("selectable");
    li.tabIndex = 0;
    li.setAttribute("role", "button");
    const pick = () => { state.pinned = ev.kind !== "study_verdict"; $("follow").hidden = !state.pinned; select(li, ev); };
    li.addEventListener("click", pick);
    li.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
  }
  const list = groupFor(ev);
  if (ev.kind === "study_verdict") list.prepend(li); else {
    const v = list.querySelector(".verdict");
    v ? v.after(li) : list.prepend(li);
  }
  // A verdict is the answer: it always takes the view. Other live results take it only while the
  // user has not chosen a mission themselves.
  if (live && ev.legs && (ev.kind === "study_verdict" || !state.pinned)) {
    if (ev.kind === "study_verdict") { state.pinned = false; $("follow").hidden = true; }
    select(li, ev);
  }
  return li;
}

function select(li, ev) {
  document.querySelectorAll("#log .card.selected").forEach((x) => x.classList.remove("selected"));
  li.classList.add("selected");
  state.selected = ev;
  showMission(ev);
}

$("follow").addEventListener("click", () => {
  state.pinned = false;
  $("follow").hidden = true;
  const v = document.querySelector("#log .verdict.selectable") || document.querySelector("#log .card.selectable");
  v?.click();
  state.pinned = false; $("follow").hidden = true;
});

// A deliberately small markdown subset for crew messages. Everything is HTML-escaped first, so model
// output can only ever produce the handful of tags generated here.
function markdown(src) {
  const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = String(src).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      out.push("<table>" + body.map((r, k) => "<tr>" + cells(r).map((c) =>
        k === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`).join("") + "</tr>").join("") + "</table>");
    } else if (/^\s*#{1,4}\s/.test(line)) {
      out.push(`<div class="h">${inline(line.replace(/^\s*#+\s*/, ""))}</div>`);
    } else if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      i--;
      out.push("<ul>" + items.map((t) => `<li>${inline(t)}</li>`).join("") + "</ul>");
    } else if (line.trim() === "") out.push("<br>");
    else out.push(`<div>${inline(line)}</div>`);
  }
  return out.join("");
}

function addChat(ev) {
  $("crew-empty").hidden = true;
  const li = document.createElement("li");
  li.innerHTML = `<span class="who">${esc(ev.role || "crew")}</span><div class="text">${markdown(ev.text || "")}</div>`;
  $("crew").append(li);
  li.scrollIntoView({ block: "end" });
}

// ---------------------------------------------------------------- porkchop
const VIRIDIS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
function viridis(t) {
  t = Math.min(Math.max(t, 0), 1) * (VIRIDIS.length - 1);
  const i = Math.min(Math.floor(t), VIRIDIS.length - 2), w = t - i;
  const c = VIRIDIS[i].map((v, k) => Math.round(v + (VIRIDIS[i + 1][k] - v) * w));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Contour segments of a cell-centred grid at one level (marching squares). */
function contour(vals, level, X, Y) {
  const segs = [];
  for (let i = 0; i < vals.length - 1; i++) for (let j = 0; j < vals[0].length - 1; j++) {
    const c = [vals[i][j], vals[i + 1][j], vals[i + 1][j + 1], vals[i][j + 1]];
    if (c.some((v) => v === null)) continue;
    const p = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
    const cross = [];
    for (let k = 0; k < 4; k++) {
      const a = c[k], b = c[(k + 1) % 4];
      if ((a < level) !== (b < level)) {
        const f = (level - a) / (b - a), pa = p[k], pb = p[(k + 1) % 4];
        cross.push([X(pa[0] + (pb[0] - pa[0]) * f), Y(pa[1] + (pb[1] - pa[1]) * f)]);
      }
    }
    if (cross.length === 2) segs.push(cross);
    else if (cross.length === 4) segs.push([cross[0], cross[1]], [cross[2], cross[3]]);
  }
  return segs;
}

function drawPorkchop(pc) {
  state.porkchop = pc;
  const cv = $("porkchop"), ctx = cv.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const cssW = cv.clientWidth || 400, cssH = cv.clientHeight || 330;
  cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = cssW, H = cssH, L = 52, B = 40, T = 12, R = 58;
  const deps = pc.departures_mjd2000, tofs = pc.tofs_days, vals = pc.values;
  const unit = pc.unit || (pc.objective === "c3" ? "km²/s²" : "km/s");
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
  const flat = vals.flat().filter((v) => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!flat.length) { clearPorkchop("The search returned no finite values to plot."); return; }
  const vmin = flat[0], vmax = Math.min(flat[Math.floor(flat.length * 0.6)], vmin * 1.8 + 1e-9);
  const pw = W - L - R, ph = H - T - B;
  const cw = pw / deps.length, ch = ph / tofs.length;
  for (let i = 0; i < deps.length; i++) for (let j = 0; j < tofs.length; j++) {
    const v = vals[i][j];
    if (v === null) continue;
    ctx.fillStyle = v > vmax ? "#14192a" : viridis((v - vmin) / (vmax - vmin || 1));
    ctx.fillRect(L + i * cw, H - B - (j + 1) * ch, Math.ceil(cw) + 0.5, Math.ceil(ch) + 0.5);
  }
  const X = (fi) => L + (fi + 0.5) * cw, Y = (fj) => H - B - (fj + 0.5) * ch;
  const step = niceStep((vmax - vmin) / 5);
  ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 0.8;
  for (let lev = Math.ceil(vmin / step) * step; lev <= vmax; lev += step) {
    ctx.beginPath();
    for (const [a, b] of contour(vals, lev, X, Y)) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
    ctx.stroke();
  }
  const dStep = deps.length > 1 ? deps[1] - deps[0] : 1, tStep = tofs.length > 1 ? tofs[1] - tofs[0] : 1;
  const x = (mjd) => X((mjd - deps[0]) / dStep), y = (tof) => Y((tof - tofs[0]) / tStep);
  // best point
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x(pc.best.departure_mjd2000), y(pc.best.tof_days), 6, 0, 2 * Math.PI); ctx.stroke();
  // axes: month ticks along departure, nice ticks along time of flight
  ctx.fillStyle = "#b8c2d6"; ctx.font = "11px system-ui"; ctx.textAlign = "center";
  const d0 = mjdToDate(deps[0]), d1 = mjdToDate(deps[deps.length - 1]);
  const months = [];
  for (let d = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + 1, 1)); d <= d1;
    d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d);
  const every = Math.max(1, Math.ceil(months.length / Math.max(2, Math.floor(pw / 55))));
  months.forEach((d, k) => {
    if (k % every) return;
    const px = x(dateToMjd(d));
    ctx.fillRect(px, H - B, 1, 4);
    ctx.fillText(MONTHS[d.getUTCMonth()], px, H - B + 15);
    if (d.getUTCMonth() === 0 || k === 0) ctx.fillText(String(d.getUTCFullYear()), px, H - B + 27);
  });
  ctx.textAlign = "right";
  const ts = niceStep((tofs[tofs.length - 1] - tofs[0]) / 5);
  for (let t = Math.ceil(tofs[0] / ts) * ts; t <= tofs[tofs.length - 1]; t += ts) ctx.fillText(`${t}`, L - 6, y(t) + 4);
  ctx.save(); ctx.translate(13, T + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center";
  ctx.fillText("Time of flight (days)", 0, 0); ctx.restore();
  ctx.textAlign = "center"; ctx.fillText("Launch date (UTC)", L + pw / 2, H - 2);
  // colour bar
  const bx = W - R + 12, bw = 10;
  for (let k = 0; k < ph; k++) { ctx.fillStyle = viridis(1 - k / ph); ctx.fillRect(bx, T + k, bw, 1.5); }
  ctx.textAlign = "left";
  for (let lev = Math.ceil(vmin / step) * step; lev <= vmax; lev += step) {
    const py = T + ph * (1 - (lev - vmin) / (vmax - vmin || 1));
    ctx.fillStyle = "#b8c2d6"; ctx.fillText(lev.toFixed(step < 1 ? 1 : 0), bx + bw + 4, py + 4);
  }
  ctx.save(); ctx.translate(W - 6, T + ph / 2); ctx.rotate(Math.PI / 2); ctx.textAlign = "center";
  ctx.fillText(`${pc.objective === "c3" ? "C3" : "Total Δv"} (${unit})`, 0, 0); ctx.restore();
  const objective = pc.objective === "c3" ? "Launch energy C3" : pc.objective === "vinf_arrival" ? "Arrival v∞" : "Total Δv";
  $("porkchop-caption").innerHTML = `${objective} for every launch date and time of flight searched. Contours every ` +
    `${esc(sf4(step))} ${unit}; dark grey is above ${esc(sf4(vmax))}. Circle: the refined minimum ` +
    `(grid minimum ${esc(sf4(flat[0]))} ${unit}).`;

  const cell = (e) => {
    const rect = cv.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const i = Math.floor((px - L) / cw), j = Math.floor((H - B - py) / ch);
    return (i < 0 || j < 0 || i >= deps.length || j >= tofs.length) ? null : { i, j, px, py };
  };
  cv.onmousemove = (e) => {
    const c = cell(e), tip = $("porkchop-tip");
    if (!c) { tip.hidden = true; return; }
    const v = vals[c.i][c.j], dep = deps[c.i], tof = tofs[c.j];
    tip.innerHTML = `Launch <b>${niceDay(dep)}</b>, arrive ${niceDay(dep + tof)}<br>` +
      `${tof.toFixed(0)} days · ${objective} <b>${v === null ? "n/a" : esc(sf4(v)) + " " + unit}</b>`;
    tip.hidden = false;
    tip.style.left = `${Math.min(c.px + 12, cssW - 200)}px`; tip.style.top = `${c.py + 12}px`;
  };
  cv.onmouseleave = () => { $("porkchop-tip").hidden = true; };
  cv.onclick = async (e) => {
    const c = cell(e);
    if (!c || !pc.problem || vals[c.i][c.j] === null) return;
    try {
      const ev = await request("solve", { ...pc.problem, depart_mjd2000: deps[c.i], tof_days: tofs[c.j] });
      ev.time_unix = Date.now() / 1000;
      ev.porkchop = pc;
      state.pinned = true; $("follow").hidden = false;
      const li = addLog(ev, false);
      select(li, ev);
    } catch (err) { $("porkchop-caption").textContent = `Could not solve that cell: ${err.message}`; }
  };
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}

function clearPorkchop(msg) {
  state.porkchop = null;
  const cv = $("porkchop");
  cv.getContext("2d").clearRect(0, 0, cv.width, cv.height);
  cv.onmousemove = cv.onclick = cv.onmouseleave = null;
  $("porkchop-tip").hidden = true;
  $("porkchop-caption").textContent = msg || "This mission has no launch-window search, so there is no porkchop plot.";
}

// ---------------------------------------------------------------- tabs
document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav button").forEach((x) => { x.classList.toggle("active", x === b); x.setAttribute("aria-selected", String(x === b)); });
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "porkchop" && state.porkchop) drawPorkchop(state.porkchop);
}));

// ---------------------------------------------------------------- bridge
let ws = null, nextId = 1;
const pending = new Map();

function request(what, extra = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ type: "request", id, what, ...extra }));
  });
}

function handle(msg) {
  if (msg.type === "history") {
    let lastGeo = null, verdictLi = null;
    for (const ev of msg.events) {
      try {
        if (ev.type === "chat") addChat(ev);
        else if (ev.type === "progress") updateGroup(ev);
        else {
          const li = addLog(ev, false);
          if (ev.legs) lastGeo = [li, ev];
          if (ev.legs && ev.kind === "study_verdict") verdictLi = [li, ev];
        }
      } catch (e) { console.error("skipped a bad history event", e, ev); }
    }
    const pick = verdictLi || lastGeo;
    if (pick) select(...pick);
    showEmpty();
  } else if (msg.type === "mission") {
    try { addLog(msg, true); } catch (e) { console.error("bad mission event", e, msg); }
  } else if (msg.type === "progress") {
    updateGroup(msg);
    $("empty").hidden = true;
  } else if (msg.type === "chat") {
    addChat(msg);
  } else if (msg.type === "response") {
    const p = pending.get(msg.id);
    if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.data); }
  } else if (msg.type === "cleared") {
    resetView();
    showEmpty();
  }
}

async function showEmpty() {
  const empty = !$("log").children.length;
  $("empty").hidden = !empty;
  if (!empty) return;
  try {
    const { studies, running } = await request("samples");
    const box = $("samples");
    box.innerHTML = "";
    for (const [name, label] of Object.entries(studies)) {
      const b = document.createElement("button");
      b.textContent = `Run: ${label.split(":")[0]}`;
      b.title = label;
      b.disabled = running;
      b.addEventListener("click", async () => {
        box.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        try { await request("run_study", { name }); } catch (e) { b.textContent = e.message; }
      });
      box.append(b);
    }
  } catch (e) { console.error("samples request failed", e); }
}

function resetView() {
  $("log").innerHTML = ""; $("crew").innerHTML = ""; $("crew-empty").hidden = false;
  state.legs = []; state.events = []; state.selected = null; state.pinned = false; state.groups.clear();
  $("follow").hidden = true;
  disposeGroup(missionGroup); disposeGroup(markerGroup);
  for (let i = labelList.length - 1; i >= 0; i--) if (labelList[i].event) labelList.splice(i, 1);
  $("ticks").innerHTML = "";
  craft.visible = false;
  clearPorkchop("A launch-window search draws a porkchop plot here.");
  $("mission-title").textContent = "No mission yet";
  legend();
  dirty = true;
}

function connect() {
  const url = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
  ws = new WebSocket(url);
  ws.onopen = async () => {
    $("status").textContent = "live"; $("status").className = "status on";
    resetView();
    try {
      drawOrbits(await request("planets"));
      if (!state.legs.length) {
        state.tracks = await request("tracks", { t0_mjd2000: state.t0, t1_mjd2000: state.t1 });
        setTime(state.t);
      }
    } catch (e) { console.error("bridge request failed", e); }
    ws.send(JSON.stringify({ type: "hello", role: "browser" }));
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = () => {
    $("status").textContent = "offline"; $("status").className = "status off";
    for (const p of pending.values()) p.reject(new Error("bridge closed"));
    pending.clear();
    setTimeout(connect, 2000);
  };
}

resize();
legend();
setTime(state.t);
requestAnimationFrame(frame);
connect();
// For debugging from the console and for scripted recordings (scripts/make_demo_video.py).
window.__mc = { state, scene, camera, controls, setTime, fitCamera, craftPosition, legIndex };
