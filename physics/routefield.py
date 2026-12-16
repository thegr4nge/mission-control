"""Every direct route between two planets over a grid of launch dates and flight times.

The explorer page draws thousands of these at once, so each route is stored as its exact conic, not
as a list of points: position(s) = C + A cos(s) + B sin(s) for an ellipse (cosh and sinh for a
hyperbola), s running from s0 to s1. C, A, B come from the pykep Lambert solution, so the curve the
graphics card evaluates is the computed trajectory.

Run:  pixi run python -m physics.routefield     (writes web/explore/data/earth-mars.bin and .json)
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pykep as pk

from physics.bodies import MU_SUN, check_planet, physical, planet, to_iso, to_mjd2000
from physics.transfers import (DEFAULT_ARRIVAL_ALT_KM, DEFAULT_DEPARTURE_ALT_KM, burn_from_circular,
                               capture_burn, launch_asymptote)

# One row of float32 per route. Positions in AU (ecliptic J2000), s in radians, speeds in km/s.
FIELDS = ("cx", "cy", "cz", "ax", "ay", "az", "bx", "by", "bz", "s0", "s1", "hyperbolic",
          "c3_km2_s2", "dv_departure_km_s", "dv_capture_km_s", "vinf_arrival_km_s", "dla_deg")
AU = 149597870700.0


def conic(r, v, r_end, mu: float = MU_SUN) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, float, bool]:
    """(C, A, B, s0, s1, hyperbolic) of the arc from state (r, v) to position r_end, in the units of r."""
    r, v, r_end = (np.asarray(x, dtype=float) for x in (r, v, r_end))
    h = np.cross(r, v)
    ecc = np.cross(v, h) / mu - r / np.linalg.norm(r)
    e = float(np.linalg.norm(ecc))
    p_hat = ecc / e if e > 1e-12 else r / np.linalg.norm(r)
    q_hat = np.cross(h / np.linalg.norm(h), p_hat)
    a = 1.0 / (2.0 / np.linalg.norm(r) - float(v @ v) / mu)
    hyperbolic = e > 1.0
    b = abs(a) * math.sqrt(abs(1.0 - e * e))
    centre = -a * e * p_hat
    axis_a, axis_b = a * p_hat, b * q_hat

    def parameter(x):
        # invert position = C + A c(s) + B s(s) along the two axes
        if hyperbolic:
            return math.asinh(float(x @ q_hat) / b)
        return math.atan2(float(x @ q_hat) / b, float((x - centre) @ p_hat) / a)

    s0, s1 = parameter(r), parameter(r_end)
    if not hyperbolic and s1 <= s0:
        s1 += 2.0 * math.pi
    return centre, axis_a, axis_b, s0, s1, hyperbolic


def route_field(origin: str, destination: str, dep_start: float, dep_end: float, dep_step: float,
                tof_min: float, tof_max: float, tof_step: float,
                departure_alt_km: float = DEFAULT_DEPARTURE_ALT_KM,
                arrival_alt_km: float = DEFAULT_ARRIVAL_ALT_KM, ephemeris: str = "jpl_lp",
                arrival_apo_alt_km: float | None = None):
    """(departures, tofs, rows): rows[i, j] holds FIELDS for launch date i and time of flight j."""
    origin, destination = check_planet(origin), check_planet(destination)
    deps = np.arange(dep_start, dep_end + 1e-9, dep_step)
    tofs = np.arange(tof_min, tof_max + 1e-9, tof_step)
    if origin == destination or len(deps) < 2 or len(tofs) < 2 or tof_min <= 0:
        raise ValueError("need two different planets and at least two launch dates and positive flight times")
    p1, p2 = planet(origin, ephemeris), planet(destination, ephemeris)
    mu1, rad1, _ = physical(origin)
    mu2, rad2, _ = physical(destination)
    rows = np.empty((len(deps), len(tofs), len(FIELDS)), dtype=np.float32)
    for i, d in enumerate(deps):
        r1, vp1 = p1.eph(pk.epoch(float(d)))
        for j, t in enumerate(tofs):
            r2, vp2 = p2.eph(pk.epoch(float(d + t)))
            lp = pk.lambert_problem(r1, r2, float(t) * pk.DAY2SEC, MU_SUN, False, 0)
            v1, v2 = np.array(lp.v0[0]), np.array(lp.v1[0])
            c, a, b, s0, s1, hyp = conic(r1, v1, r2)
            dep = v1 - np.array(vp1)
            v_dep, v_arr = float(np.linalg.norm(dep)), float(np.linalg.norm(v2 - np.array(vp2)))
            rows[i, j] = (*(c / AU), *(a / AU), *(b / AU), s0, s1, hyp, (v_dep / 1e3) ** 2,
                          burn_from_circular(v_dep, mu1, rad1 + departure_alt_km * 1e3) / 1e3,
                          capture_burn(v_arr, mu2, rad2 + arrival_alt_km * 1e3,
                                       None if arrival_apo_alt_km is None else rad2 + arrival_apo_alt_km * 1e3) / 1e3,
                          v_arr / 1e3, launch_asymptote(dep)[0])
    return deps, tofs, rows


def write(out: Path, name: str, origin: str, destination: str, first: str, last: str, dep_step: float,
          tof_min: float, tof_max: float, tof_step: float, arrival_alt_km: float = DEFAULT_ARRIVAL_ALT_KM,
          arrival_apo_alt_km: float | None = None) -> dict:
    deps, tofs, rows = route_field(origin, destination, to_mjd2000(first), to_mjd2000(last), dep_step,
                                   tof_min, tof_max, tof_step, arrival_alt_km=arrival_alt_km,
                                   arrival_apo_alt_km=arrival_apo_alt_km)
    out.mkdir(parents=True, exist_ok=True)
    rows.astype("<f4").tofile(out / f"{name}.bin")
    meta = {"origin": origin, "destination": destination, "fields": FIELDS, "ephemeris": "jpl_lp",
            "departure_start_mjd2000": float(deps[0]), "departure_step_days": dep_step, "departures": len(deps),
            "tof_start_days": float(tofs[0]), "tof_step_days": tof_step, "tofs": len(tofs),
            "first_departure_utc": to_iso(float(deps[0])), "last_departure_utc": to_iso(float(deps[-1])),
            "departure_orbit_km": DEFAULT_DEPARTURE_ALT_KM, "capture_periapsis_km": arrival_alt_km,
            "capture_apoapsis_km": arrival_apo_alt_km,
            "model": "pykep Lambert arcs, patched conics, impulsive burns at departure and arrival"}
    (out / f"{name}.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    return meta


def main() -> None:
    import time
    t = time.time()
    out = Path(__file__).resolve().parents[1] / "web" / "explore" / "data"
    m = write(out, "earth-mars", "earth", "mars", "2028-06-01", "2029-06-01", 2.0, 90.0, 480.0, 3.0)
    n = m["departures"] * m["tofs"]
    print(f"{n} routes ({m['departures']} x {m['tofs']}) in {time.time() - t:.1f} s, "
          f"{(out / 'earth-mars.bin').stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
