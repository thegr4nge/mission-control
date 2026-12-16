import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { conicAt, conicParam, decodeMission, encodeMission, explain, latLonToVec, orbitTilt, outcome, poleVec, siderealAngle, spinSpeed, swing, trackAt, vecToLatLon } from "../explore/lib.js";

test("the craft is where pykep's propagator puts it, before, at and after arrival", () => {
  for (const k of JSON.parse(readFileSync(new URL("./conics.fixture.json", import.meta.url))))
    for (const { f, r } of k.points) {
      const p = conicAt(k, conicParam(k, f));
      const miss = Math.hypot(p[0] - r[0], p[1] - r[1], p[2] - r[2]);
      assert.ok(miss < 1e-7, `f=${f} hyperbolic=${k.hyperbolic}: ${miss} AU`);
    }
});
test("track interpolation follows a circle to better than 1e-6", () => {
  const n = 120, data = new Float32Array(3 * n), b = { start_mjd2000: 0, step_days: 1, count: n, offset: 0 };
  for (let i = 0; i < n; i++) data.set([Math.cos(i * 2 * Math.PI / 120), Math.sin(i * 2 * Math.PI / 120), 0], 3 * i);
  const p = trackAt(b, data, 40.5), a = 40.5 * 2 * Math.PI / 120;
  assert.ok(Math.hypot(p[0] - Math.cos(a), p[1] - Math.sin(a)) < 2e-6);
});
test("Earth's turn and the pad's share of it", () => {
  assert.ok(Math.abs(siderealAngle(0.5) * 180 / Math.PI - 280.46061837) < 1e-6);   // J2000 noon
  assert.ok(Math.abs(spinSpeed(0) - 0.4651) < 1e-4 && Math.abs(spinSpeed(60) - 0.23255) < 1e-4);
  assert.equal(orbitTilt(28.5, -9), 28.5); assert.equal(orbitTilt(-5, -29.3), 29.3);
});
test("latitude and longitude survive the round trip", () => {
  for (const [a, o] of [[28.5, -80.6], [-39.26, 177.87], [0, 0], [62.9, 40.6]]) {
    const [x, y] = vecToLatLon(latLonToVec(a, o)); assert.ok(Math.abs(x - a) < 1e-9 && Math.abs(y - o) < 1e-9);
  }
});
test("the ship never passes through a planet, and rejoins the computed path away from it", () => {
  const rest = [0, 1, 0];
  for (const dir of [[0, -1, 0], [1, 0, 0], [0.3, -0.9, 0.1], [0, 1, 0]]) {
    for (let l = 0; l < 200; l += 0.25) assert.ok(Math.hypot(...swing(dir.map((x) => x * l), rest, 1.07)) >= 1.0699);
    const d = dir.map((x) => x * 200), s = swing(d, rest, 1.07); assert.ok(Math.hypot(...s.map((x, i) => x - d[i])) < 0.02 * 200);
  }
  assert.deepEqual(swing([0, 0, 0], rest, 1.07), [0, 1.07, 0]);
});
test("outcomes follow the fuel", () => {
  assert.equal(outcome(3, 3.6, 2.2), "stranded"); assert.equal(outcome(4, 3.6, 2.2), "flyby"); assert.equal(outcome(5.9, 3.6, 2.2), "orbit");
});
test("a mission survives its link, and a bad link is ignored", () => {
  const m = { site: { lat: 28.524, lon: -80.651, name: "Kennedy Space Center" }, planet: "mars", dep: 10554, tof: 300, push: 6.5 };
  assert.deepEqual(decodeMission("#" + encodeMission(m), ["mars"]), m);
  assert.deepEqual(decodeMission("#from=999,4&to=pluto&leave=x&days=-1", ["mars"]), {});
});
test("every kind of route gets an explanation", () => {
  const b = { ratio: 2, angleDeg: 120, tof: 300, bestTof: 300, planet: "Mars" };
  const said = new Set([{ ...b, ratio: 1 }, { ...b, ratio: 1.2 }, { ...b, angleDeg: 178 }, { ...b, tof: 100 }, { ...b, tof: 470 }, { ...b, ratio: 4 }, { ...b, ratio: 9, closest: 0.1 }, b].map(explain));
  assert.equal(said.size, 8);
});

test("every Explorer script parses as a module", () => {
  const dir = new URL("../explore/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const r = spawnSync(process.execPath, ["--input-type=module", "--check", "-"], { input: readFileSync(new URL(f, dir)) });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test("planet poles: Earth's leans 23.44 degrees off the ecliptic, Saturn's 28.05", () => {
  const off = (ra, dec) => Math.acos(poleVec(ra, dec)[1]) * 180 / Math.PI;
  assert.ok(Math.abs(off(0, 90) - 23.4393) < 1e-3); assert.ok(Math.abs(off(40.589, 83.537) - 28.05) < 0.05);
});
