"""Data files for the explorer page (web/explore): planet tracks and a route field for every planet.

Run:  pixi run explore-data      (about a minute; writes web/explore/data/, which is not committed)
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

from physics.bodies import PERIOD_DAYS, PLANETS, physical, to_mjd2000
from physics.routefield import write
from physics.visual import planet_position_au

OUT = Path(__file__).resolve().parents[1] / "web" / "explore" / "data"
# destination: first and last launch, launch step, then shortest, longest and step of the flight, in days.
# jpl_lp ends in 2050, which caps the flights to Uranus and Neptune.
FIELDS = {
    "mercury": ("2028-01-01", "2028-12-31", 2.0, 50.0, 320.0, 3.0),
    "venus": ("2028-01-01", "2029-09-01", 4.0, 50.0, 400.0, 3.0),
    "mars": ("2028-06-01", "2029-06-01", 2.0, 90.0, 480.0, 3.0),
    "jupiter": ("2028-06-01", "2029-12-01", 4.0, 400.0, 2200.0, 15.0),
    "saturn": ("2028-06-01", "2029-12-01", 4.0, 800.0, 4400.0, 30.0),
    "uranus": ("2028-06-01", "2029-12-01", 4.0, 2000.0, 7200.0, 45.0),
    "neptune": ("2028-06-01", "2029-12-01", 4.0, 2600.0, 7200.0, 40.0),
}
# Giant planets: a long ellipse (periapsis, apoapsis altitude in km), as Juno used, not a tight circle.
CAPTURE = {p: (4200.0, 8.0e6) for p in ("jupiter", "saturn", "uranus", "neptune")}
TRACK_START, TRACK_END = "2026-06-01", "2049-12-20"
SAMPLES_PER_ORBIT = 120


def tracks() -> dict:
    """Planet positions (AU, ecliptic J2000) at even steps, for cubic interpolation in the page."""
    t0, t1 = to_mjd2000(TRACK_START), to_mjd2000(TRACK_END)
    bodies, blocks, offset = {}, [], 0
    for name in PLANETS:
        step = min(PERIOD_DAYS[name] / SAMPLES_PER_ORBIT, 40.0)
        n = int((t1 - t0) // step) + 1
        xyz = np.array([planet_position_au(name, t0 + k * step) for k in range(n)], dtype="<f4")
        bodies[name] = {"start_mjd2000": t0, "step_days": step, "count": n, "offset": offset,
                        "radius_km": physical(name)[1] / 1e3, "period_days": PERIOD_DAYS[name]}
        blocks.append(xyz.ravel())
        offset += xyz.size
    np.concatenate(blocks).tofile(OUT / "system.bin")
    return bodies


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    t = time.time()
    system = {"bodies": tracks(), "routes": {}}
    for dest, (first, last, dep_step, tof0, tof1, tof_step) in FIELDS.items():
        m = write(OUT, f"earth-{dest}", "earth", dest, first, last, dep_step, tof0, tof1, tof_step,
                  *CAPTURE.get(dest, ()))
        rows = np.fromfile(OUT / f"earth-{dest}.bin", dtype="<f4").reshape(-1, len(m["fields"]))
        col = {k: i for i, k in enumerate(m["fields"])}
        total = rows[:, col["dv_departure_km_s"]] + rows[:, col["dv_capture_km_s"]]
        k = int(np.argmin(total))
        system["routes"][dest] = {"count": len(rows), "best_dv_total_km_s": float(total[k]),
                                  "best_tof_days": m["tof_start_days"] + (k % m["tofs"]) * tof_step}
        print(f"{dest:8s} {len(rows):6d} routes, cheapest {total[k]:.4g} km/s", flush=True)
    (OUT / "system.json").write_text(json.dumps(system), encoding="utf-8")
    size = sum(f.stat().st_size for f in OUT.iterdir()) / 1e6
    print(f"{sum(r['count'] for r in system['routes'].values())} routes, {size:.1f} MB, {time.time() - t:.0f} s")


if __name__ == "__main__":
    main()
