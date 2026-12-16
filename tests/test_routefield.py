"""The explorer's route field: drawn curves are the Lambert arcs, and the numbers are the tool's numbers."""

import numpy as np
import pytest

from physics.bodies import planet, to_mjd2000
from physics.routefield import AU, FIELDS, conic, route_field
from physics.transfers import solve_transfer


@pytest.fixture(scope="module")
def field():
    return route_field("earth", "mars", to_mjd2000("2028-06-01"), to_mjd2000("2029-06-01"), 45.0, 90.0, 480.0, 65.0)


def point(row, s):
    f = dict(zip(FIELDS, (float(x) for x in row)))
    c, sn = (np.cosh(s), np.sinh(s)) if f["hyperbolic"] else (np.cos(s), np.sin(s))
    return np.array([f["c" + k] + f["a" + k] * c + f["b" + k] * sn for k in "xyz"])


def test_every_drawn_arc_runs_from_planet_to_planet(field):
    import pykep as pk
    deps, tofs, rows = field
    for i, d in enumerate(deps):
        for j, t in enumerate(tofs):
            row = rows[i, j]
            s0, s1 = float(row[FIELDS.index("s0")]), float(row[FIELDS.index("s1")])
            start = np.array(planet("earth").eph(pk.epoch(float(d)))[0]) / AU
            end = np.array(planet("mars").eph(pk.epoch(float(d + t)))[0]) / AU
            assert np.linalg.norm(point(row, s0) - start) < 2e-5
            assert np.linalg.norm(point(row, s1) - end) < 2e-5


def test_numbers_match_solve_transfer(field):
    deps, tofs, rows = field
    for i, j in ((0, 0), (2, 3), (4, 2), (8, 6), (5, 5)):
        tr = solve_transfer("earth", "mars", float(deps[i]), float(tofs[j]))
        got = dict(zip(FIELDS, rows[i, j]))
        for key, want in (("c3_km2_s2", tr.c3_km2_s2), ("dv_departure_km_s", tr.dv_dep_km_s),
                          ("dv_capture_km_s", tr.dv_arr_km_s), ("vinf_arrival_km_s", tr.vinf_arr_km_s),
                          ("dla_deg", tr.dla_deg)):
            assert got[key] == pytest.approx(want, rel=1e-5), key


@pytest.mark.parametrize("speed", [25e3, 31e3, 50e3])  # inside Earth's orbit, outside it, and a hyperbola
def test_conic_midpoint_lies_on_the_propagated_path(speed):
    import pykep as pk
    from physics.bodies import MU_SUN
    r, v = [AU, 0.0, 0.0], [3e3, speed, 1e3]
    end, _ = pk.propagate_lagrangian([r, v], 120 * 86400.0, MU_SUN, False)
    c, a, b, s0, s1, hyp = conic(r, v, end)
    assert hyp == (speed == 50e3)
    path = np.array([pk.propagate_lagrangian([r, v], f * 120 * 86400.0, MU_SUN, False)[0]
                     for f in np.linspace(0, 1, 4001)])
    s = 0.5 * (s0 + s1)
    mid = c + a * (np.cosh(s) if hyp else np.cos(s)) + b * (np.sinh(s) if hyp else np.sin(s))
    # distance to the polyline, not to its samples (they are up to 130,000 km apart)
    seg = path[1:] - path[:-1]
    u = np.clip(np.sum((mid - path[:-1]) * seg, axis=1) / np.sum(seg * seg, axis=1), 0, 1)
    assert np.min(np.linalg.norm(path[:-1] + u[:, None] * seg - mid, axis=1)) < 1e-6 * AU
