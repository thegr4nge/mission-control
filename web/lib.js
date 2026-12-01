// Pure helpers of the Mission Control front end: no DOM, no three.js, so `node --test web/tests` checks them.

// The server rounds to 4 significant figures; JSON drops trailing zeros (2.700 -> 2.7), so put them back.
export const sf4 = (v) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return v === null || v === undefined ? "n/a" : String(v);
  const a = Math.abs(v);
  if (a < 5e-5) return "0.000";                           // optimiser noise below 0.1 m/s
  if (a >= 1e3 && a < 1e6 && Number.isInteger(Math.round(v))) return Math.round(v).toLocaleString("en-US");
  if (a >= 1e-3 && a < 1e3) return v.toPrecision(4);
  return v.toExponential(3);
};

export function interp(times, series, t) {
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
export function legIndex(leg, t) {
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

/** Spacecraft position at time t on a list of legs: {pos, leg}, or null outside the mission. */
export function craftAt(legs, t) {
  for (const leg of legs) {
    if (t >= leg.depart_mjd2000 && t <= leg.arrive_mjd2000) {
      const f = legIndex(leg, t), pts = leg.points_au;
      const i = Math.min(Math.floor(f), pts.length - 2), w = f - i;
      return { pos: pts[i].map((v, k) => v + (pts[i + 1][k] - v) * w), leg };
    }
  }
  return null;
}

/** Contour segments of a cell-centred grid at one level (marching squares). */
export function contour(vals, level, X, Y) {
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

export function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * p;
}
