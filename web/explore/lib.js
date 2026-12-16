// Pure helpers of the explorer: no DOM, no three.js. Checked by web/tests/explore.test.mjs against pykep.

export const AU_KM = 149597870.7, EARTH_KM = 6378.137, AU_ER = AU_KM / EARTH_KM;
const J2000_MS = Date.UTC(2000, 0, 1);
export const mjdNow = () => (Date.now() - J2000_MS) / 864e5;
export const mjdDate = (m) => new Date(J2000_MS + m * 864e5);
export const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** The one easing used by every move: starts and stops without a jolt, and spreads the travel across the whole move. */
export const glide = (t) => { t = clamp(t, 0, 1); return t * t * t * (10 - 15 * t + 6 * t * t); };

/** Position (AU, ecliptic) at curve parameter s. conic: {C, A, B, s0, s1, hyperbolic}. */
export function conicAt(k, s) {
  const c = k.hyperbolic ? Math.cosh(s) : Math.cos(s), n = k.hyperbolic ? Math.sinh(s) : Math.sin(s);
  return [0, 1, 2].map((i) => k.C[i] + k.A[i] * c + k.B[i] * n);
}

/** Curve parameter after a fraction f of the flight time (f > 1 keeps coasting past the destination).
 *  Kepler's equation: M = s - e sin s, or e sinh s - s; the time of flight fixes the scale of M. */
export function conicParam(k, f) {
  const e = Math.hypot(...k.C) / Math.hypot(...k.A);
  const M = k.hyperbolic ? (s) => e * Math.sinh(s) - s : (s) => s - e * Math.sin(s);
  const dM = k.hyperbolic ? (s) => e * Math.cosh(s) - 1 : (s) => 1 - e * Math.cos(s);
  const m0 = M(k.s0), target = m0 + f * (M(k.s1) - m0);
  let lo = k.s0 - 1e-9, hi = k.s1, width = Math.max(k.s1 - k.s0, 1e-6);
  while (M(hi) < target) { hi += width; width *= 1.5; }
  let s = k.s0 + (hi - k.s0) * 0.5;
  for (let i = 0; i < 60; i++) {
    const d = M(s) - target;
    if (Math.abs(d) < 1e-13) break;
    if (d > 0) hi = s; else lo = s;
    const next = s - d / dM(s);
    s = next > lo && next < hi ? next : 0.5 * (lo + hi);
  }
  return s;
}

/** Closest approach to the Sun (AU) along the flight. */
export function closestToSun(k) { let d = Infinity; for (let i = 0; i <= 80; i++) d = Math.min(d, Math.hypot(...conicAt(k, k.s0 + (k.s1 - k.s0) * i / 80))); return d; }

/** Planet position (AU) at mjd by cubic interpolation of evenly spaced samples. */
export function trackAt(b, data, mjd) {
  const x = clamp((mjd - b.start_mjd2000) / b.step_days, 0, b.count - 1.000001), i = Math.floor(x), t = x - i;
  const p = (j, c) => data[b.offset + 3 * clamp(j, 0, b.count - 1) + c];
  return [0, 1, 2].map((c) => {
    const p0 = p(i - 1, c), p1 = p(i, c), p2 = p(i + 1, c), p3 = p(i + 2, c);
    return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  });
}

/** Earth's rotation angle (radians) at mjd2000, counted from the J2000 equinox (IAU 1982 mean sidereal time). */
export const siderealAngle = (mjd) => { const d = mjd - 0.5; return (((280.46061837 + 360.98564736629 * d) % 360 + 360) % 360) * Math.PI / 180; };

/** Eastward speed (km/s) the turning Earth gives a pad at this latitude: 2 pi R / sidereal day, times cos(lat). */
export const spinSpeed = (latDeg) => 2 * Math.PI * EARTH_KM / 86164.0905 * Math.cos(latDeg * Math.PI / 180);
/** Lowest parking-orbit tilt (deg) that both the pad and the departure direction allow. */
export const orbitTilt = (latDeg, dlaDeg) => Math.max(Math.abs(latDeg), Math.abs(dlaDeg));

export function latLonToVec(lat, lon) { const a = lat * Math.PI / 180, o = lon * Math.PI / 180; return [Math.cos(a) * Math.cos(o), Math.sin(a), -Math.cos(a) * Math.sin(o)]; }
export function vecToLatLon([x, y, z]) { const r = Math.hypot(x, y, z); return [Math.asin(y / r) * 180 / Math.PI, Math.atan2(-z, x) * 180 / Math.PI]; }

/** Round the planet instead of through it. The computed path runs between planet centres, so near one the ship is
 *  eased onto a close pass: d is its computed offset from the centre, rest the direction to hold at closest, low the
 *  radius there. Far away (many radii) this returns d itself. For the eye only; no number comes from it. */
export function swing(d, rest, low) {
  const l = Math.hypot(...d), w = smooth(0, 5 * low, l), r = Math.sqrt(low * low + l * l), u = l > 0 ? d.map((x) => x / l) : rest;
  let v = rest.map((x, i) => mix(x, u[i], w)), n = Math.hypot(...v);
  if (n < 0.25) { v = [v[0] + rest[1] * 0.6, v[1] + rest[2] * 0.6, v[2] + rest[0] * 0.6]; n = Math.hypot(...v); }   // straight through the middle: step aside
  return v.map((x) => x / n * r);
}

/** The way a north pole points (right ascension and declination, degrees), on the scene's y-up ecliptic axes. */
export function poleVec(ra, dec) {
  const D = Math.PI / 180, e = 23.4392911 * D, x = Math.cos(dec * D) * Math.cos(ra * D), y = Math.cos(dec * D) * Math.sin(ra * D), z = Math.sin(dec * D);
  return [x, z * Math.cos(e) - y * Math.sin(e), -(y * Math.cos(e) + z * Math.sin(e))];
}

/** What a chosen route does with the push (km/s) the ship carries. */
export function outcome(push, dvDeparture, dvCapture) {
  if (push < dvDeparture) return "stranded";
  return push < dvDeparture + dvCapture ? "flyby" : "orbit";
}

/** Why a route costs what it does, in plain words. */
export function explain({ ratio, angleDeg, tof, bestTof, planet, closest = 1 }) {
  if (ratio < 1.04) return `This is the one. The planets are lined up, and ${planet} will be waiting when you get there.`;
  if (ratio < 1.25) return "A good route. You pay a little extra for the date or the pace you want.";
  if (Math.abs(angleDeg - 180) < 14 && ratio > 1.5) return `The half-turn trap. ${planet}'s orbit is tilted against ours, so a path to the exact far side of the Sun has to climb steeply out of the plane.`;
  if (closest < 0.3) return `Madness, but it's real. This path falls almost into the Sun and swings back out to catch ${planet} on the far side.`;
  if (tof < bestTof * 0.62) return `You're in a hurry. The path is nearly straight, and you must brake from the same wild speed at ${planet}.`;
  if (ratio > 3) return `Wrong side of the sky. ${planet} isn't where you need it, so the ship fights the Sun to get there.`;
  if (tof > bestTof * 1.35) return `The scenic way. You drift far off the direct path and meet ${planet} at a bad angle.`;
  return `It works, but ${planet} is out of step with us on this date, and you pay to make up the difference.`;
}

/** A whole mission in the address bar. */
export function encodeMission(m) {
  const q = new URLSearchParams();
  if (m.site) { q.set("from", `${m.site.lat.toFixed(3)},${m.site.lon.toFixed(3)}`); q.set("pad", m.site.name); }
  if (m.planet) q.set("to", m.planet);
  if (m.dep != null) { q.set("leave", mjdDate(m.dep).toISOString().slice(0, 10)); q.set("days", String(Math.round(m.tof))); q.set("push", m.push.toFixed(1)); }
  return q.toString();
}
export function decodeMission(hash, planets) {
  const q = new URLSearchParams(hash.replace(/^#/, "")), out = {};
  const [lat, lon] = (q.get("from") || "").split(",").map(Number);
  if (q.get("from") && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.site = { lat, lon, name: (q.get("pad") || "Your pad").slice(0, 40) };
  if (planets.includes(q.get("to"))) out.planet = q.get("to");
  const t = Date.parse(q.get("leave") + "T00:00:00Z"), days = Number(q.get("days")), push = Number(q.get("push"));
  if (out.planet && Number.isFinite(t) && days > 0 && push > 0) Object.assign(out, { dep: (t - J2000_MS) / 864e5, tof: days, push: clamp(push, 1, 60) });
  return out;
}
