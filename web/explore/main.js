// The journey: Earth, a launch site, a world, every possible route, and the flight.
// Numbers come from pykep (physics/explore_data.py); this file only chooses, draws and tells the story.
import { AU_ER, clamp, closestToSun, conicAt, conicParam, decodeMission, encodeMission, explain, latLonToVec, mix, mjdDate, mjdNow, orbitTilt, outcome, siderealAngle, smooth, spinSpeed, swing, vecToLatLon } from "./lib.js";
import { createRoutes, loadField } from "./routes.js";
import { createSpace, draw } from "./space.js";
import { createTerrain } from "./terrain.js";
import { sound } from "./sound.js";
import { sf4 } from "../lib.js";

const $ = (id) => document.getElementById(id), all = (q) => document.querySelectorAll(q), canvas = $("stage"), body = document.body;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (m) => { const d = mjdDate(m); return `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const day = (m) => `${mjdDate(m).getUTCDate()} ${month(m)}`;
const isoToMjd = (iso) => Date.parse(iso) / 864e5 - 10957;
const years = (d) => (d < 700 ? `${Math.round(d)} ${Math.round(d) === 1 ? "day" : "days"}` : `${(d / 365.25).toFixed(1)} years`);
const kms = (v) => `${sf4(v)} km/s`;
const text = (id, s) => { const e = $(id); if (e.textContent !== s) e.textContent = s; };
const json = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };
/** Rows of [name, value, engineerOnly]. */
function facts(id, rows) {
  $(id).replaceChildren(...rows.filter(Boolean).flatMap(([k, v, deep]) => {
    const a = document.createElement("dt"), b = document.createElement("dd");
    a.textContent = k; b.textContent = v; if (deep) a.className = b.className = "deep";
    return [a, b];
  }));
}

const m = { site: null, planet: null, k: -1, push: 6.5, dep: null, tof: null };   // the mission
let act = "", field = null, swarm = null, token = 0, grow = 1, flight = null;
const fields = {};
let dateMove = null, deaf = 0;                                    // the calendar easing to a new day; no clicks until
const easeDate = (to, secs) => { dateMove = { from: rig.mjd, to, t: 0, secs: S.still ? 0.01 : secs }; };

// ---------------------------------------------------------------- start
let system, positions, siteList;
try {
  [system, siteList, positions] = await Promise.all([json("data/system.json"), json("sites.json"),
    fetch("data/system.bin").then((r) => r.arrayBuffer()).then((b) => new Float32Array(b))]);
} catch (e) {
  text("loading", "The route data hasn't been built yet. Run: pixi run explore-data");
  $("loading").style.animation = "none"; throw e;
}
const sites = siteList.sites, worlds = Object.keys(system.routes);
const S = await createSpace(canvas, system, positions), T = createTerrain(S.renderer), rig = S.rig;
rig.mjd = mjdNow();

// ---------------------------------------------------------------- views
const ER = 1 / AU_ER, OBL = 23.4392911 * Math.PI / 180, SUN = () => [0, 0, 0];
const earthAt = () => S.at("earth", rig.mjd), radiusOf = (p) => Math.hypot(...S.at(p, rig.mjd)), wide = () => innerWidth > 860;
/** A place on the ground as a direction in the scene, and back. */
function groundDir(lat, lon, mjd = rig.mjd) {
  const [x, y, z] = latLonToVec(lat, lon), a = siderealAngle(mjd), X = x * Math.cos(a) + z * Math.sin(a), Z = -x * Math.sin(a) + z * Math.cos(a);
  return [X, y * Math.cos(OBL) + Z * Math.sin(OBL), -y * Math.sin(OBL) + Z * Math.cos(OBL)];
}
function groundFrom(d, mjd = rig.mjd) {
  const y = d[1] * Math.cos(OBL) - d[2] * Math.sin(OBL), Z = d[1] * Math.sin(OBL) + d[2] * Math.cos(OBL), a = siderealAngle(mjd);
  return vecToLatLon([d[0] * Math.cos(a) - Z * Math.sin(a), y, d[0] * Math.sin(a) + Z * Math.cos(a)]);
}
const sunAz = () => { const p = earthAt(); return Math.atan2(p[2], -p[0]); };
const VIEWS = {
  earth: () => ({ focus: earthAt, az: sunAz() + 1.05, el: 0.2, dist: 3.5 * ER, ox: wide() ? 0.2 : 0, oy: wide() ? 0 : 0.2 }),
  site: () => {
    const { lat, lon } = m.site;                                 // stand off to the equator side and look across the pad to the horizon
    const g = groundDir(lat, lon), s = groundDir(lat + (lat >= 0 ? -90 : 90), lon), a = S.anglesOf(g.map((x, i) => x * 0.66 + s[i] * 0.75));
    return { focus: () => { const d = groundDir(lat, lon); return earthAt().map((x, i) => x + d[i] * ER); }, az: a.az, el: a.el, dist: 0.5 * ER, ox: wide() ? 0.17 : 0, oy: wide() ? -0.08 : 0.16 };
  },
  system: (p = "mars") => ({ focus: SUN, az: rig.az + 0.35, el: 0.62, dist: Math.max(radiusOf(p) * 3.5, 4.4), ox: 0, oy: 0.1 }),
  field: () => ({ focus: SUN, az: rig.az + 0.2, el: 0.86, dist: Math.max(radiusOf(m.planet), 1) * (wide() ? 5.6 : 7.5), ox: wide() ? -0.16 : 0, oy: wide() ? 0.262 : 0.3 }),
};
const LIMITS = { earth: [1.3 * ER, 9 * ER], site: [0.2 * ER, 3 * ER], system: [0.8, 110], field: [0.8, 160], flight: [1e-10, 200], end: [1e-10, 200] };

function show(name) {
  act = name; body.dataset.act = name;
  for (const e of all(".act")) {
    const on = e.id === "act-" + name; e.classList.toggle("on", on); e.inert = !on;
    [...e.children].forEach((c, i) => c.style.setProperty("--i", i));
  }
  const step = { earth: 0, site: 0, system: 1, field: 2, flight: 2, end: 2 }[name];
  all("#rail button").forEach((b, i) => { b.classList.toggle("now", i === step); b.classList.toggle("set", i < step); b.disabled = i === 1 ? !m.site : i === 2 ? !m.planet : false; });
  text("r-from", m.site ? m.site.name : "Earth"); text("r-to", m.planet ? cap(m.planet) : "Not chosen");
  text("r-route", m.k >= 0 && m.planet ? `${day(m.dep)}, ${years(m.tof)}` : "Not chosen");
  if (body.classList.contains("ready")) ({ earth: $("h-earth"), site: $("site-name"), system: $("h-system"), field: $("field-title"), flight: $("act-flight"), end: $("end-title") })[name].focus({ preventScroll: true });
  T.state.want = name === "field" ? 1 : 0;
  rig.idle = name === "earth" ? 0.012 : name === "system" || name === "field" ? 0.006 : 0;
  const mine = ["field", "flight", "end"].includes(name);
  for (const n of S.names) S.orbits[n].want = name === "system" ? 0.55 : !mine ? 0 : n === "earth" || n === m.planet ? 0.5 : 0.07;
}

async function enter(name, secs) {
  const mine = ++token; flight = null; hurry = null; dateMove = null; deaf = performance.now() + 650; pins.hot = -1; S.craft.visible = false; body.classList.remove("counting"); text("count", "");
  if (name === "site" && !m.site) name = "earth";
  if (name === "field" && !m.planet) name = "system";
  const home = name === "earth" || name === "site";
  if (name !== "field") { S.setSwarm(null); S.setRoute(null); }
  if (home) rig.mjd = mjdNow(); else if (name === "system") easeDate(mjdNow(), 1.4);
  secs ??= (rig.ld < -2) === home ? 3.2 : 4.4; body.style.setProperty("--lead", `${S.still ? 0 : Math.round(secs * 330)}ms`);
  show(name); pins.want = name === "earth" ? 1 : name === "site" ? 1 : 0; sound.sweep(secs, !home); remember();
  if (name === "site") fillSite();
  if (name === "system") text("system-line", `Every planet is where it is today, ${day(mjdNow())}.`);
  if (name === "field") { await openField(mine); if (mine !== token) return false; }
  return S.go(VIEWS[name](), secs);
}
function remember() { history.replaceState(null, "", "#" + encodeMission({ ...m, dep: m.k >= 0 ? m.dep : null })); }

// ---------------------------------------------------------------- launch sites: light standing on the ground
function label(a, b) {
  const e = document.createElement("div"); e.className = "lab"; e.append(document.createElement("i"), a);
  if (b) { const s = document.createElement("small"); s.textContent = b; e.append(s); }
  $("labels").append(e); return e;
}
const pins = { on: 0, want: 0, hot: -1, els: sites.map((s) => label(s.name, s.country)) };
const pinCanvas = document.createElement("canvas"), pen = pinCanvas.getContext("2d");
Object.assign(pinCanvas.style, { position: "fixed", inset: 0, width: "100%", height: "100%", zIndex: 1, pointerEvents: "none" }); canvas.after(pinCanvas);

function drawPins(dt) {
  const dpr = Math.min(devicePixelRatio || 1, 2), { w, h } = S.size, pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (pinCanvas.width !== pw || pinCanvas.height !== ph) { pinCanvas.width = pw; pinCanvas.height = ph; }
  pins.on = mix(pins.on, pins.want, 1 - Math.exp(-dt * 3));
  pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h); pen.globalCompositeOperation = "lighter";
  sites.forEach((s, i) => { s.xy = null; pins.els[i].classList.remove("on", "hot"); });
  if (pins.on < 0.01) return;
  const c = earthAt(), view = [0, 1, 2].map((i) => (rig.cam[i] - c[i]) * AU_ER), d = Math.hypot(...view);
  for (const s of act === "site" && m.site ? [m.site] : sites) {
    const g = groundDir(s.lat, s.lon), up = smooth(1 / d, 1 / d + 0.12, (g[0] * view[0] + g[1] * view[1] + g[2] * view[2]) / d);
    if (up <= 0) continue;                                       // over the horizon
    const tall = act === "site" ? 0.07 : 0.012 + 0.016 * Math.log10(1 + (s.launches || 0));
    const a = S.project(c.map((x, i) => x + g[i] * ER)), b = S.project(c.map((x, i) => x + g[i] * ER * (1 + tall * pins.on)));
    if (!a || !b) continue;
    const i = sites.indexOf(s), hot = (i >= 0 && i === pins.hot) || act === "site", o = pins.on * up; s.xy = a;
    const l = pen.createLinearGradient(...a, ...b); l.addColorStop(0, `rgba(255,${hot ? 150 : 205},${hot ? 90 : 150},${o})`); l.addColorStop(1, "rgba(255,190,130,0)");
    pen.strokeStyle = l; pen.lineWidth = hot ? 2.4 : 1.4; pen.beginPath(); pen.moveTo(...a); pen.lineTo(...b); pen.stroke();
    const r = hot ? 15 : 7, q = pen.createRadialGradient(...a, 0, ...a, r);
    q.addColorStop(0, `rgba(255,236,208,${o})`); q.addColorStop(0.22, `rgba(255,150,80,${o * 0.75})`); q.addColorStop(1, "rgba(255,110,50,0)");
    pen.fillStyle = q; pen.beginPath(); pen.arc(...a, r, 0, 7); pen.fill();
    if (i >= 0 && i === pins.hot && act === "earth") { const e = pins.els[i]; e.style.transform = `translate(${a[0] + 36}px, ${a[1] - 12}px)`; e.classList.add("on", "hot"); }
  }
}
function nearestPin(x, y) {
  let best = -1, d = 18;
  sites.forEach((s, i) => { if (s.xy) { const r = Math.hypot(s.xy[0] - x, s.xy[1] - y); if (r < d) { d = r; best = i; } } });
  return best;
}
function groundAt(x, y) {
  const d = S.aim(x, y), c = earthAt(), o = rig.cam.map((v, i) => (v - c[i]) * AU_ER), b = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
  const q = b * b - (o[0] ** 2 + o[1] ** 2 + o[2] ** 2 - 1); if (q < 0) return null;
  return groundFrom(o.map((v, i) => v + d[i] * (-b - Math.sqrt(q))));
}
for (const s of sites) {
  const li = document.createElement("li"), b = document.createElement("button"); b.type = "button"; b.textContent = s.name;
  let wait; b.onclick = () => pickSite(s);
  b.onpointerenter = b.onfocus = () => {
    pins.hot = sites.indexOf(s); sound.tick(0.3); clearTimeout(wait);
    wait = setTimeout(() => { if (act === "earth" && pins.hot === sites.indexOf(s)) { const a = S.anglesOf(groundDir(s.lat, s.lon)); S.go({ ...VIEWS.earth(), az: a.az, el: clamp(a.el, -1, 1) }, 1.6); } }, 140);
  };
  b.onpointerleave = b.onblur = () => { clearTimeout(wait); pins.hot = -1; };
  li.append(b); $("sites").append(li);
}
$("more").textContent = `All ${sites.length} sites`;
$("more").onclick = () => { const on = $("sites").classList.toggle("all"); text("more", on ? "Fewer sites" : `All ${sites.length} sites`); $("more").setAttribute("aria-expanded", String(on)); if (!on) $("sites").scrollTop = 0; };
function pickSite(s) { m.site = s; pins.hot = -1; enter("site"); }

let sharp = null; const sharpen = (s) => { if (s && s !== sharp) { sharp = s; S.earth.loadNear(s.lat, s.lon); } };
function fillSite() {
  sharpen(m.site); const s = m.site, mine = token, dir = (v, a, b) => `${Math.abs(v).toFixed(2)}° ${v >= 0 ? a : b}`;
  text("site-name", s.name); text("site-where", s.country || (S.earth.isSea(s.lat, s.lon) ? "Your own sea platform" : "Your own pad"));
  const rows = { weather: ["On the pad now", "Asking the weather service"], next: s.id ? ["Next real launch", "Checking the schedule"] : null };
  const put = () => {
    if (mine !== token) return;
    facts("site-facts", [["Where", `${dir(s.lat, "N", "S")}, ${dir(s.lon, "E", "W")}`], s.launches != null && ["Launches so far", s.launches.toLocaleString("en")],
      rows.weather, rows.next, ["Head start", `${Math.round(spinSpeed(s.lat) * 3600).toLocaleString("en")} km/h from Earth's spin`]]);
  };
  put();
  text("site-why", Math.abs(s.lat) < 12 ? "Close to the equator: the best free push on Earth, and almost any direction is open."
    : Math.abs(s.lat) > 50 ? "Far from the equator: less help from Earth's spin, and some departures need a steeper orbit."
      : "A good all-rounder. Earth's spin helps, and most departures are within reach.");
  json(`https://api.open-meteo.com/v1/forecast?latitude=${s.lat.toFixed(2)}&longitude=${s.lon.toFixed(2)}&current=temperature_2m,wind_speed_10m,cloud_cover`)
    .then(({ current: c }) => { rows.weather = ["On the pad now", `${Math.round(c.temperature_2m)} °C, wind ${Math.round(c.wind_speed_10m)} km/h, ${c.cloud_cover < 20 ? "clear sky" : c.cloud_cover < 70 ? "some cloud" : "overcast"}`]; })
    .catch(() => { rows.weather = ["On the pad now", "Weather unavailable"]; }).finally(put);
  if (s.id) schedule().then((list) => { const n = list.find((l) => l.site === s.id); rows.next = ["Next real launch", n ? `${n.name}, ${day(isoToMjd(n.net))}` : "None on the public schedule"]; })
    .catch(() => { rows.next = ["Next real launch", "Schedule unavailable"]; }).finally(put);
}
let plan = null;
/** The public launch schedule, kept for an hour: the service allows 15 requests an hour. */
function schedule() {
  plan ??= (async () => {
    try { const c = JSON.parse(localStorage.getItem("mc-launches") || "null"); if (c && Date.now() - c.at < 36e5) return c.list; } catch { /* storage may be blocked */ }
    const r = await json("https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=60&mode=normal&hide_recent_previous=true");
    const list = r.results.map((l) => ({ name: l.name.split(" | ")[0], net: l.net, site: l.pad?.location?.id }));
    try { localStorage.setItem("mc-launches", JSON.stringify({ at: Date.now(), list })); } catch { /* fine without it */ }
    return list;
  })().catch((e) => { plan = null; throw e; });
  return plan;
}
$("site-go").onclick = () => enter("system");

// ---------------------------------------------------------------- worlds
const tags = Object.fromEntries(S.names.map((n) => [n, label(cap(n))])); let hotWorld = "";
for (const n of worlds) {
  const r = system.routes[n], li = document.createElement("li"), b = document.createElement("button"), s = document.createElement("small");
  b.type = "button"; b.dataset.world = n; b.append(cap(n)); s.textContent = `from ${kms(r.best_dv_total_km_s)}, ${years(r.best_tof_days)}`; b.append(s);
  let wait;
  b.onpointerenter = b.onfocus = () => { hoverWorld(n); clearTimeout(wait); wait = setTimeout(() => { if (act === "system" && hotWorld === n) S.go({ ...VIEWS.system(n), az: rig.az }, 2); }, 160); };
  b.onpointerleave = b.onblur = () => { clearTimeout(wait); hoverWorld(""); };
  b.onclick = () => pickWorld(n); li.append(b); $("worlds").append(li);
}
function hoverWorld(n) {
  if (n === hotWorld || act !== "system") return;
  hotWorld = n; if (n) sound.tick(0.2);
  for (const b of all("#worlds button")) b.classList.toggle("hot", b.dataset.world === n);
  for (const x of S.names) S.orbits[x].want = !n ? 0.55 : x === n ? 1.5 : x === "earth" ? 0.6 : 0.2;
}
function pickWorld(n) { if (m.planet !== n) { m.planet = n; m.k = -1; m.dep = null; } hotWorld = ""; enter("field"); }
function drawTags() {
  for (const n of S.names) {
    const e = tags[n], mine = n === "earth" || n === m.planet, shown = (rig.dist > 0.05 || act === "flight") && (act === "system" ? rig.dist < radiusOf(n) * 14 : (act === "field" && (n === "earth" || !meet.at) || act === "flight" && S.apparent[n] < 60) && mine);
    const p = shown && S.project(S.at(n, rig.mjd)), low = innerHeight * (act === "system" ? 0.8 : 0.96);
    const on = !!p && p[0] > 0 && p[0] < innerWidth - 60 && p[1] > 60 && p[1] < low;
    e.classList.toggle("on", on); e.classList.toggle("hot", n === hotWorld); e.xy = on ? p : null;
    if (p) e.style.transform = `translate(${p[0] + 34}px, ${p[1] - 10}px)`;
  }
}
const meet = { el: label("", " "), at: null };                    // where the planet will be on arrival
function drawMeet() {
  const p = act === "field" && m.k >= 0 && meet.at && S.project(meet.at); meet.el.classList.toggle("on", !!p && grow > 0.75);
  if (p) meet.el.style.transform = `translate(${p[0] + 34}px, ${p[1] + 14}px)`;
}
const shipTag = label("Your ship");
function drawShip() {
  const p = act === "flight" && flight?.run && rig.dist > 6e-8 && S.project(flight.at()); shipTag.classList.toggle("on", !!p); shipTag.classList.toggle("hot", !!p);
  if (!p) return;
  const near = worlds.concat("earth").map((n) => tags[n]?.xy).find((q) => q && Math.abs(q[0] - p[0]) < 90 && Math.abs(q[1] - p[1]) < 20);   // step clear of a planet's name
  shipTag.style.transform = `translate(${p[0] + 34}px, ${p[1] - 10 + (near ? 22 - (p[1] - near[1]) : 0)}px)`;
}
const worldAt = (x, y) => worlds.find((n) => tags[n].xy && Math.hypot(tags[n].xy[0] - x, tags[n].xy[1] - y) < 24) || "";

// ---------------------------------------------------------------- every route
const conicOf = (k) => { const g = (a) => field.get(k, a); return { C: [g("cx"), g("cy"), g("cz")], A: [g("ax"), g("ay"), g("az")], B: [g("bx"), g("by"), g("bz")], s0: g("s0"), s1: g("s1"), hyperbolic: g("hyperbolic") > 0.5 }; };
const depOf = (k) => field.meta.departure_start_mjd2000 + Math.floor(k / field.meta.tofs) * field.meta.departure_step_days;
const tofOf = (k) => field.meta.tof_start_days + (k % field.meta.tofs) * field.meta.tof_step_days;
/** Degrees travelled round the Sun. */
function swept(c) {
  const a = conicAt(c, c.s0), b = conicAt(c, c.s1), d = Math.acos(clamp((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b), -1, 1)) * 180 / Math.PI;
  return a[0] * b[1] - a[1] * b[0] < 0 ? 360 - d : d;
}
async function openField(mine) {
  const p = m.planet; S.globes[p].loadMap(); text("field-title", `Every way to ${cap(p)}`); text("why", "Laying out the routes."); $("facts").replaceChildren(); text("fate", "");
  fields[p] ??= loadField(`./data/earth-${p}`);
  let f; try { f = await fields[p]; } catch (e) { delete fields[p]; text("why", "The routes didn't load. Choose the planet again to retry."); throw e; }
  if (mine !== token) return;
  field = f; const { meta, total, best, count } = field, r = $("push");
  swarm = createRoutes(field, 56); swarm.uniforms.grow.value = 0; S.setSwarm(swarm); T.load(field); grow = 0;
  text("field-title", `${count.toLocaleString("en")} ways to ${cap(p)}`);
  r.min = Math.floor(total[best] * 0.5); r.max = Math.ceil(total[best] * 4);
  text("ax-dep", `Leave ${month(meta.departure_start_mjd2000)}`); text("ax-dep2", month(depOf(count - 1)));
  text("ax-tof", `${years(meta.tof_start_days)} flight`); text("ax-tof2", years(tofOf(count - 1)));
  if (m.k < 0 && m.dep != null) {                                // from a link: the nearest computed route
    const i = Math.round((m.dep - meta.departure_start_mjd2000) / meta.departure_step_days), j = Math.round((m.tof - meta.tof_start_days) / meta.tof_step_days);
    m.k = clamp(i, 0, meta.departures - 1) * meta.tofs + clamp(j, 0, meta.tofs - 1);
    asked = Math.abs(depOf(m.k) - m.dep) > meta.departure_step_days || Math.abs(tofOf(m.k) - m.tof) > meta.tof_step_days ? `${day(m.dep)}, ${years(m.tof)}` : null;
  } else if (m.k < 0) asked = null, m.push = Math.ceil(total[best] * 11.5) / 10;
  setPush(m.push); choose(m.k < 0 ? best : m.k, true);
}
let picked = -1, asked = null;                                    // the route that flies; the date a link wanted but we don't have
/** Show a route. peek: only a preview, so the chosen one comes back when the pointer leaves. */
function choose(k, quiet, peek) {
  if (!(k >= 0) || !field) return;
  if (!peek) { picked = k; if (!quiet) asked = null; }
  const { meta, total, best } = field, was = m.k, c = conicOf(k), ratio = total[k] / total[best], g = (a) => field.get(k, a);
  Object.assign(m, { k, dep: depOf(k), tof: tofOf(k) }); meet.at = draw(conicAt(c, c.s1)); meet.el.lastChild.textContent = `${cap(m.planet)} when you arrive, ${month(m.dep + m.tof)}`; easeDate(m.dep, quiet ? 1.6 : 0.3); T.mark(k, picked); S.setRoute(c);
  swarm.uniforms.focus.value.set(Math.floor(k / meta.tofs) / (meta.departures - 1), (k % meta.tofs) / (meta.tofs - 1));
  text("why", explain({ ratio, angleDeg: swept(c), tof: m.tof, bestTof: tofOf(best), planet: cap(m.planet), closest: closestToSun(c) }));
  facts("facts", [["Leave", day(m.dep)], ["Arrive", day(m.dep + m.tof)], ["Flight", years(m.tof)], ["Push needed", kms(total[k])],
    ["Against the best", ratio < 1.005 ? "Cheapest there is" : `${ratio.toFixed(ratio < 10 ? 2 : 1)} times the cost`],
    ["Leaving burn", kms(g("dv_departure_km_s")), 1], ["Braking burn", kms(g("dv_capture_km_s")), 1], ["Launch energy C3", `${sf4(g("c3_km2_s2"))} km²/s²`, 1],
    ["Arrival v∞", kms(g("vinf_arrival_km_s")), 1], ["Departure declination", `${g("dla_deg").toFixed(1)}°`, 1],
    m.site && ["Parking orbit tilt", `${orbitTilt(m.site.lat, g("dla_deg")).toFixed(1)}° or more`, 1],
    ["Arrival orbit", meta.capture_apoapsis_km ? `${meta.capture_periapsis_km.toLocaleString("en")} km by ${(meta.capture_apoapsis_km / 1e6)} million km` : `${meta.capture_periapsis_km.toLocaleString("en")} km circle`, 1]]);
  text("state", k !== picked ? "Preview. Click to choose it." : asked ? `The link asked for ${asked}, which isn't computed. This is the nearest route.` : "Your route");
  $("state").classList.toggle("peek", k !== picked);
  fate(); text("r-route", `${day(m.dep)}, ${years(m.tof)}`);
  if (!quiet && was !== k) sound.tick(Math.log(ratio) / 1.8);
  clearTimeout(choose.t); if (!peek) choose.t = setTimeout(remember, 250);
}
function setPush(v) {
  const r = $("push"); r.value = clamp(v, +r.min, +r.max); m.push = +r.value;
  r.style.setProperty("--fill", `${100 * (m.push - r.min) / (r.max - r.min)}%`);
  text("push-out", `${m.push.toFixed(1)} km/s`); T.uniforms.push.value = m.push; if (m.k >= 0) fate();
}
const result = () => outcome(m.push, field.get(m.k, "dv_departure_km_s"), field.get(m.k, "dv_capture_km_s"));
function fate() {
  const p = cap(m.planet), o = result();
  text("fate", o === "orbit" ? `Enough to leave, cross and stop at ${p}.` : o === "flyby" ? `Enough to reach ${p}, but not to stop. You'll sail straight past.` : "Not enough to set off on this path. You can still try.");
}
$("push").oninput = (e) => { setPush(+e.target.value); clearTimeout(choose.t); choose.t = setTimeout(remember, 250); };
$("cheapest").onclick = () => choose(field.best); $("fly").onclick = () => launch();

const land = $("land"); let looking = false;
const landPick = (e) => { const r = land.getBoundingClientRect(); return T.pick((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); };
const letGo = () => { looking = false; if (act === "field" && m.k !== picked) choose(picked, true); };
land.onpointerleave = land.onpointercancel = letGo;
land.onpointerdown = (e) => { const k = landPick(e); if (k >= 0 && act === "field" && performance.now() > deaf) { choose(k); sound.tick(0.6); } };
land.onpointermove = (e) => { if (act !== "field") return; const k = landPick(e); if (k < 0) { letGo(); return; } looking = true; if (k !== m.k) choose(k, false, !e.buttons); };
land.onkeydown = (e) => {
  const s = e.shiftKey ? 10 : 1, d = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key]; if (!d || !field) return;
  const { departures: n, tofs: t } = field.meta; e.preventDefault();
  choose(clamp(Math.floor(m.k / t) + d[0], 0, n - 1) * t + clamp(m.k % t + d[1], 0, t - 1));
};
function placeAxes() {
  const r = land.getBoundingClientRect();
  for (const [id, u, v, dx, dy, top] of [["ax-dep", 0.0, 1, 0, 12], ["ax-dep2", 1, 1, -62, 12], ["ax-tof", 1, 0.02, 30, -8], ["ax-tof2", 1, 0.94, 14, -8], ["ax-push", 0, 0.0, -34, -26, 1]]) {
    const [x, y] = T.place(u, v, top); $(id).style.transform = `translate(${x * r.width + dx}px, ${y * r.height + dy}px)`;
  }
}

// ---------------------------------------------------------------- the flight
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000 * (S.still ? 0.2 : 1)));
let hurry = null;                                                 // set during the countdown: call it to cut to the flight
const beat = (s) => { if (!hurry) return Promise.resolve(); let t; return Promise.race([wait(s), new Promise((r) => { t = r; hurry.wake = r; })]); };
const CLOSE = 6.2 * S.UNIT * ER, PAST = 1.9;                     // camera distance from the craft; how far a miss is followed

async function launch() {
  const mine = ++token, k = conicOf(m.k), o = result(), site = m.site || sites[0], home = m.dep, up = groundDir(site.lat, site.lon, home), a = S.anglesOf(up);
  S.setSwarm(null); show("flight"); body.classList.add("counting"); deaf = performance.now() + 650; dateMove = null; hurry = () => { const h = hurry; hurry = null; if (rig.move) rig.move.secs = Math.min(rig.move.secs, 0.7); text("count", ""); h.wake?.(); };
  text("pause", "Pause"); $("time").value = 0; $("time").style.setProperty("--fill", "0%"); body.classList.toggle("failing", o === "stranded"); text("phase", ""); text("day", ""); pins.want = 0; rig.mjd = home; remember(); sound.sweep(4);
  const dive = S.go({ ...(m.site ? VIEWS.site() : { focus: earthAt, az: a.az, el: a.el, dist: 1.6 * ER }), ox: 0, oy: -0.06 }, 3.4);
  await beat(1.3); if (mine !== token) return;                    // the count runs over the end of the dive
  for (const n of ["3", "2", "1"]) { if (!hurry) break; text("count", n); $("count").classList.toggle("b"); sound.tick(0.9); await beat(0.75); if (mine !== token) return; }
  if (hurry) await dive; if (mine !== token) return;
  text("count", "");

  // The ship starts in low orbit above the pad, and passes beside the far planet rather than through it.
  const F = flight = { f: 0, u: 0, k, o, dep: home, tof: m.tof, secs: 32, playing: true, scrub: false, burn: 0, run: false };
  const R = S.globes[m.planet].radius, low = R * (o === "flyby" ? 3.4 : m.planet === "saturn" ? 2.7 : 1.6), end = draw(conicAt(k, k.s1)), sunward = end.map((x) => -x / Math.hypot(...end)), side = [sunward[2], 0.35, -sunward[0]], sl = Math.hypot(...side);
  const beside = sunward.map((x, i) => x * 0.72 + side[i] / sl * 0.7), onPath = (f) => draw(conicAt(k, conicParam(k, f)));
  F.at = () => {
    const t = F.dep + F.f * F.tof, home0 = F.f < 0.5, c = S.at(home0 ? "earth" : m.planet, t), d = onPath(F.f).map((x, i) => (x - c[i]) * AU_ER);
    return swing(d, home0 ? up : beside, home0 ? 1.07 : low).map((x, i) => c[i] + x * ER);
  };
  F.near = Math.min(R * 13 * 6378.137 / (field.get(m.k, "vinf_arrival_km_s") * 86400 * m.tof), 0.01);   // share of the trip spent within 13 radii: the flyby is shown at this pace
  F.heading = () => { const p = onPath(F.f + 1e-4), q = onPath(F.f), d = p.map((x, i) => x - q[i]), l = Math.hypot(...d); return d.map((x) => x / l); };
  S.craft.userData.at = F.at; S.craft.visible = true; S.setRoute(o === "stranded" ? null : k, o === "flyby" ? PAST : 1);
  // Look along the horizon toward the daylight, so the ship hangs over the curve of the Earth.
  const p0 = S.at("earth", home), s0 = p0.map((x) => -x / Math.hypot(...p0)), dot = s0[0] * up[0] + s0[1] * up[1] + s0[2] * up[2], flat = s0.map((x, i) => x - up[i] * dot), fl = Math.hypot(...flat) || 1;
  const f0 = flat.map((x) => x / fl), across = [up[1] * f0[2] - up[2] * f0[1], up[2] * f0[0] - up[0] * f0[2], up[0] * f0[1] - up[1] * f0[0]];
  const low0 = S.anglesOf(up.map((x, i) => x * 0.2 - f0[i] * 0.2 + across[i] * 0.96));   // the Sun off to one side, so the hull is lit
  await S.go({ focus: F.at, az: low0.az, el: clamp(low0.el, -1.3, 1.3), dist: CLOSE, ox: 0.12, oy: 0.03 }, hurry ? 2.9 : 1); if (mine !== token) return;
  hurry = null; body.classList.remove("counting"); F.burn = 1; sound.burn(o === "stranded" ? 3 : 5);
  if (o !== "stranded") { F.run = true; return; }
  text("phase", "Engine burning"); await wait(3.4); if (mine === token) finish();
}
/** Flight time as a share of the trip: slow at each end, where there is something to see. */
function pace(u, o, near = 0.002) {
  if (u < 0.17) return 0.004 * (u / 0.17) ** 3;
  const brink = o === "orbit" ? 0.988 : 1 - near;
  if (u < 0.8) { const t = (u - 0.17) / 0.63; return mix(0.004, brink, t * t * (3 - 2 * t) * 0.6 + t * 0.4); }
  if (o === "orbit") return mix(0.988, 1, 1 - (1 - (u - 0.8) / 0.2) ** 2);
  return u < 0.955 ? mix(1 - near, 1 + near, (u - 0.8) / 0.155) : mix(1 + near, PAST, ((u - 0.955) / 0.045) ** 1.6);
}
function orient(F) {
  const v = F.heading(), s = F.o === "orbit" && F.u > 0.93 ? -1 : 1, c = S.craft, up = c.position.clone().set(0, 1, 0), to = c.position.clone().set(v[0] * s, v[1] * s, v[2] * s);
  c.quaternion.slerp(c.quaternion.clone().setFromUnitVectors(up, to), F.set ? 0.035 : 1); F.set = true;
}
function stepFlight(dt) {
  const F = flight; if (!F) return;
  const glow = S.flame.material.uniforms.on; glow.value = mix(glow.value, F.burn, 1 - Math.exp(-dt * 5)); orient(F);
  if (!F.run) return;
  if (F.playing && !F.scrub) F.u = Math.min(F.u + dt / F.secs * (S.still ? 4 : 1), 1);
  F.f = pace(F.u, F.o, F.near); rig.mjd = F.dep + F.f * F.tof;
  const burn = F.u < 0.05 || (F.o === "orbit" && F.u > 0.955) ? 1 : 0; if (burn && !F.burn) sound.burn(4); F.burn = burn;
  if (!rig.move) {                                                // pull back to the whole path mid-trip, close in at each end
    const back = F.o === "orbit" ? smooth(0.74, 0.93, F.u) : smooth(0.7, 0.8, F.u) * (1 - smooth(0.955, 1, F.u)), far = smooth(0.035, 0.19, F.u) * (1 - back);
    const want = mix(Math.log10(CLOSE), Math.log10(Math.max(radiusOf(m.planet), 1) * 2.3), far);
    rig.focus = F.at; rig.ld = F.hand ?? mix(rig.ld, want, 1 - Math.exp(-dt * 7));
    if (!rig.dragging) {
      rig.az += dt * 0.035; rig.el = mix(rig.el, mix(0.22, 0.75, far), dt * 0.8 * smooth(0.04, 0.1, F.u));
      const leaving = smooth(0.04, 0.08, F.u) * (1 - smooth(0.1, 0.2, F.u)), hold = Math.max(back, leaving * 0.4);
      if (hold > 0.05) {                                          // stay on the side where the planet hangs behind the ship
        const g = S.at(leaving > 0 ? "earth" : m.planet, rig.mjd), v = S.anglesOf(F.at().map((x, i) => x - g[i])); let d = v.az + 0.3 - rig.az; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
        rig.az += d * Math.min(hold * 5 * dt, 1); rig.el = mix(rig.el, v.el + 0.08, Math.min(hold * 4 * dt, 1));
      }
    }
  }
  S.setFlown(F.f);
  const p = cap(m.planet), d = F.f * F.tof, r = $("time");
  text("day", F.f > 1.0001 ? `${years(d - F.tof)} past ${p}` : `Day ${Math.round(d).toLocaleString("en")} of ${Math.round(F.tof).toLocaleString("en")}`);
  text("phase", F.u < 0.05 ? "Leaving Earth" : F.u < 0.76 ? `Coasting, engine off. ${day(rig.mjd)}` : F.f >= 1 && F.o === "flyby" ? "No fuel to brake" : burn ? `Braking at ${p}` : `${p} ahead`);
  if (!F.scrub) r.value = F.u * 1000; r.style.setProperty("--fill", `${F.u * 100}%`);
  if (F.u >= 1 && !F.scrub) finish();
}
function finish() {
  const { o } = flight, p = cap(m.planet), g = (a) => field.get(m.k, a), total = field.total[m.k], from = m.site ? m.site.name : "Earth", ox = wide() ? 0.2 : 0;
  flight.run = false; flight.burn = 0; show("end"); sound.chord(o === "orbit");
  if (o === "orbit") {
    text("end-title", `You made it to ${p}.`); text("end-line", `${years(m.tof)} after leaving ${from}, your ship is in ${field.meta.capture_apoapsis_km ? "a long, looping orbit" : "orbit"}.`);
    const sun = S.anglesOf(S.at(m.planet, rig.mjd).map((x) => -x));   // end with the lit side away from the words
    S.go({ focus: () => S.at(m.planet, rig.mjd), az: sun.az - 1.15, el: 0.22, dist: S.globes[m.planet].radius * (m.planet === "saturn" ? 7 : 3.3) * ER, ox: ox + (m.planet === "saturn" && wide() ? 0.05 : 0), oy: wide() ? 0 : 0.2 }, 4.5);
  } else if (o === "flyby") {
    text("end-title", `${p} went by.`);
    text("end-line", `You arrived at ${kms(g("vinf_arrival_km_s"))} with too little left to brake. Ignoring ${p}'s own tug, the ship stays on this path round the Sun.`);
    S.go({ focus: SUN, dist: Math.max(radiusOf(m.planet), 1.6) * 4.6, el: 0.8, ox, oy: 0.04 }, 5);
  } else {
    text("end-title", "You never left."); text("end-line", `This path needs ${kms(g("dv_departure_km_s"))} just to set off. The tank ran dry first, and the ship never joined it.`);
    S.go({ focus: earthAt, dist: 3.2 * ER, ox, oy: 0 }, 4.5);
  }
  facts("end-facts", [["Push carried", `${m.push.toFixed(1)} km/s`], [o === "stranded" ? "Needed to set off" : "Push needed", kms(o === "stranded" ? g("dv_departure_km_s") : total)], o === "orbit" ? ["Left in the tank", kms(m.push - total)] : ["Short by", kms((o === "stranded" ? g("dv_departure_km_s") : total) - m.push)],
    o !== "stranded" && ["Arrival", day(m.dep + m.tof)], ["Leaving burn", kms(g("dv_departure_km_s")), 1], ["Braking burn", kms(g("dv_capture_km_s")), 1]]);
}
$("pause").onclick = () => { if (flight) { flight.playing = !flight.playing; text("pause", flight.playing ? "Pause" : "Play"); } };
$("skip").onclick = () => { const F = flight; if (!F) return; if (!F.run) { if (F.o === "stranded") { ++token; finish(); } return; } F.u = 1; F.f = pace(1, F.o, F.near); rig.mjd = F.dep + F.f * F.tof; S.setFlown(F.f); finish(); };
$("time").oninput = (e) => { if (flight?.run) { flight.scrub = true; flight.u = Math.min(e.target.value / 1000, 0.999); } };
$("time").onchange = () => { if (flight) flight.scrub = false; };
$("again").onclick = () => enter("field");

// ---------------------------------------------------------------- hands on the world
let drag = null;
canvas.onpointerdown = (e) => {
  drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() };
  canvas.setPointerCapture(e.pointerId); canvas.classList.add("drag"); rig.vaz = rig.vel = 0; rig.dragging = true; if (performance.now() > deaf) hurry?.();
};
canvas.onpointermove = (e) => {
  const x = e.clientX, y = e.clientY;
  if (drag) {
    const now = performance.now(), dt = Math.max((now - drag.t) / 1000, 0.004), k = 0.0044 * (act === "earth" || act === "site" ? clamp(rig.dist * AU_ER - 1, 0.15, 3) * 0.55 : 1), dx = x - drag.x, dy = y - drag.y;
    if (rig.move) for (const v of [rig.move.a, rig.move.b]) { v.az -= dx * k; v.el = clamp(v.el + dy * k, -1.35, 1.35); } else { rig.az -= dx * k; rig.el = clamp(rig.el + dy * k, -1.35, 1.35); rig.vaz = mix(rig.vaz, -dx * k / dt, 0.4); rig.vel = mix(rig.vel, dy * k / dt, 0.4); }
    Object.assign(drag, { x, y, t: now }); return;
  }
  let hot = false;
  if (act === "earth") { const h = nearestPin(x, y); if (h !== pins.hot) { pins.hot = h; if (h >= 0) sound.tick(0.3); } hot = h >= 0; } else if (act === "system") { const w = worldAt(x, y); hoverWorld(w); hot = !!w; }
  canvas.classList.toggle("hot", hot);
};
canvas.onpointerup = (e) => {
  const d = drag, x = e.clientX, y = e.clientY; drag = null; rig.dragging = false; canvas.classList.remove("drag"); if (!d) return;
  if (performance.now() - d.t > 90) rig.vaz = rig.vel = 0;
  if (Math.hypot(x - d.sx, y - d.sy) > 5 || performance.now() < deaf) return;
  if (act === "earth") { const h = nearestPin(x, y); if (h >= 0) { pickSite(sites[h]); return; } const g = groundAt(x, y); if (g) pickSite({ name: "Your pad", lat: g[0], lon: g[1] }); }
  else if (act === "system") { const w = worldAt(x, y); if (w) pickWorld(w); }
};
canvas.onpointercancel = () => { drag = null; rig.dragging = false; canvas.classList.remove("drag"); };
canvas.onpointerleave = () => { if (!drag) { pins.hot = -1; hoverWorld(""); } };
// The second half of a double click lands on the next screen; it must not choose anything there.
addEventListener("click", (e) => { if (e.detail > 0 && performance.now() < deaf) { e.stopPropagation(); e.preventDefault(); } }, true);
addEventListener("keydown", (e) => { if (hurry && ["Enter", " ", "Escape"].includes(e.key) && performance.now() > deaf) { e.preventDefault(); hurry(); } });
addEventListener("hashchange", () => location.reload());          // a mission link pasted into an open tab
addEventListener("wheel", (e) => {
  if (e.target !== canvas || rig.move) return;
  const [lo, hi] = LIMITS[act] || LIMITS.system, ld = clamp((rig.wantLd ?? rig.ld) + clamp(e.deltaY, -120, 120) * 0.0011, Math.log10(lo), Math.log10(hi));
  if (act === "flight" && flight) flight.hand = ld; else rig.wantLd = ld;
}, { passive: true });
all("[data-back]").forEach((b) => { b.onclick = () => enter(b.dataset.back); });
$("mark").onclick = (e) => { e.preventDefault(); enter("earth"); };
all("#depth button").forEach((b) => { b.onclick = () => { body.dataset.depth = b.dataset.v; all("#depth button").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }; });
$("sound").onclick = () => { sound.set(!sound.on); text("sound", sound.on ? "Sound on" : "Sound off"); $("sound").setAttribute("aria-pressed", String(sound.on)); };
$("share").onclick = async () => {
  remember(); try { await navigator.clipboard.writeText(location.href); text("share", "Copied"); } catch { text("share", "Link is in the address bar"); }
  setTimeout(() => text("share", "Copy link"), 2200);
};

// ---------------------------------------------------------------- every frame
let last = performance.now(), nextProbe = last + 4000, slow = 0, quality = 1; const stats = { ms: 16, quality: 1 };
function frame(now) {
  requestAnimationFrame(frame);
  const raw = now - last, dt = Math.min(raw / 1000, 0.05); last = now; stats.ms = mix(stats.ms, raw, 0.05);
  if (now > nextProbe && document.hasFocus()) {                  // soften the picture before dropping frames, by real cost
    nextProbe = now + 1300; stats.cost = S.cost(); slow = stats.cost > 17 ? slow + 1 : stats.cost < 8.5 ? slow - 1 : 0;
    if (stats.ms > 120) slow = 0;                                   // the browser is throttling this tab, so the reading means nothing
    const q = slow >= 2 ? Math.max(0.6, quality - 0.13) : slow <= -3 ? Math.min(1, quality + 0.13) : quality; if (q !== quality) { quality = stats.quality = q; S.resize(q); slow = 0; }
  }
  if (dateMove) { const d = dateMove; d.t = Math.min(d.t + dt / d.secs, 1); rig.mjd = mix(d.from, d.to, smooth(0, 1, d.t)); if (d.t >= 1) dateMove = null; }
  if (act === "field" && swarm) { grow = Math.min(grow + dt / 3.4, 1); swarm.uniforms.grow.value = grow; const f = swarm.uniforms.focusMix; f.value = mix(f.value, smooth(0.7, 1, grow) * (looking ? 0.97 : 0.62), 1 - Math.exp(-dt * 4)); }
  stepFlight(dt); S.frame(dt); T.frame(dt, land.getBoundingClientRect(), innerHeight); if (act === "field") placeAxes(); drawPins(dt); drawTags(); drawMeet(); drawShip();
}
window.__explore = { S, T, m, stats, enter, choose, get act() { return act; }, get flight() { return flight; } };   // for checks from the console

const link = decodeMission(location.hash, worlds);
if (link.site) m.site = sites.find((s) => Math.abs(s.lat - link.site.lat) < 0.01 && Math.abs(s.lon - link.site.lon) < 0.01) || link.site;
if (link.planet) Object.assign(m, { planet: link.planet, dep: link.dep ?? null, tof: link.tof ?? null, push: link.push ?? m.push });
const first = VIEWS.earth();
Object.assign(rig, { focus: first.focus, az: first.az - 0.7, el: 0.05, ld: Math.log10(9 * ER), ox: first.ox * 0.4, oy: first.oy });
await S.warm(); requestAnimationFrame(frame); await wait(0.3); $("veil").classList.add("gone"); body.classList.add("ready");
enter(link.planet ? "field" : link.site ? "site" : "earth", 5);

S.earth.loadLive(4096).then((d) => {
  text("earth-note", d ? `Clouds and land photographed by NASA on ${day(isoToMjd(d))}. Day and night are live.` : "NASA's daily photo isn't available, so these clouds are drawn. Day and night are live.");
  if (d) S.onFrame.push((dt) => { S.earth.liveMix.value = Math.min(1, S.earth.liveMix.value + dt / 3); });
  if (d && S.renderer.capabilities.maxTextureSize >= 8192 && innerWidth * devicePixelRatio > 1500) S.earth.loadLive(8192);   // then the sharper one, in place
});
sharpen(m.site);                                                // a link can skip the launch-site step
