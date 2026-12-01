// node --test "web/tests/*.test.mjs"   (Node 22+; no dependencies)
import assert from "node:assert/strict";
import { test } from "node:test";

import { contour, craftAt, interp, legIndex, niceStep, sf4 } from "../lib.js";

test("sf4 keeps four significant figures and trailing zeros", () => {
  assert.equal(sf4(5.884), "5.884");
  assert.equal(sf4(2.7), "2.700");
  assert.equal(sf4(320), "320.0");
  assert.equal(sf4(10.8), "10.80");
  assert.equal(sf4(1443.2), "1,443");
  assert.equal(sf4(300000), "300,000");
  assert.equal(sf4(7.141e-7), "0.000");  // optimiser noise
  assert.equal(sf4(null), "n/a");
  assert.equal(sf4(Number.NaN), "NaN");
});

test("interp clamps at the ends and is linear between samples", () => {
  const times = [0, 10], series = [[0, 0, 0], [10, 20, 30]];
  assert.deepEqual(interp(times, series, -5), [0, 0, 0]);
  assert.deepEqual(interp(times, series, 15), [10, 20, 30]);
  assert.deepEqual(interp(times, series, 5), [5, 10, 15]);
  assert.equal(interp([], [], 1), null);
});

// A DSM leg as the server sends it: 3 points before the burn over 20 days, 3 after over 180 days,
// sharing the burn point, with one epoch per point. Uniform spacing would put day 100 on the burn.
const dsmLeg = {
  depart_mjd2000: 0, arrive_mjd2000: 200, dsm_mjd2000: 20, dsm_index: 2,
  times_mjd2000: [0, 10, 20, 110, 200],
  points_au: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0], [4, 0, 0]],
};

test("legIndex follows the server's per-point times on deep-space-manoeuvre legs", () => {
  assert.equal(legIndex(dsmLeg, 20), 2);        // exactly at the burn
  assert.equal(legIndex(dsmLeg, 110), 3);
  assert.equal(legIndex(dsmLeg, 65), 2.5);
  assert.equal(legIndex(dsmLeg, 100), 2 + 80 / 90);
});

test("legIndex spaces Lambert legs evenly in time", () => {
  const leg = { depart_mjd2000: 100, arrive_mjd2000: 300, points_au: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] };
  assert.equal(legIndex(leg, 200), 1);
  assert.equal(legIndex(leg, 50), 0);
  assert.equal(legIndex(leg, 999), 2);
});

test("craftAt puts the spacecraft on the burn at the burn's time, and nowhere outside the mission", () => {
  assert.deepEqual(craftAt([dsmLeg], 20).pos, [2, 0, 0]);
  assert.deepEqual(craftAt([dsmLeg], 65).pos, [2.5, 0, 0]);
  assert.equal(craftAt([dsmLeg], 250), null);
});

test("contour finds the crossing of a level between grid cells", () => {
  const vals = [[0, 0], [2, 2]];  // the level 1 lies halfway between columns 0 and 1
  const segs = contour(vals, 1, (i) => i, (j) => j);
  assert.equal(segs.length, 1);
  for (const [x] of segs[0]) assert.equal(x, 0.5);
  assert.deepEqual(contour([[0, null], [2, 2]], 1, (i) => i, (j) => j), []);  // gaps are skipped
});

test("niceStep picks 1, 2 or 5 times a power of ten", () => {
  assert.equal(niceStep(0.37), 0.5);
  assert.equal(niceStep(1.2), 1);
  assert.equal(niceStep(2.4), 2);
  assert.equal(niceStep(45), 50);
  assert.equal(niceStep(73), 100);
});
