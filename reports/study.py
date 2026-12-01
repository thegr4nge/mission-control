"""Mission feasibility study: run the physics tools for a mission spec, write a PDF and the raw results.

Every number in the report is a physics tool result: the MCP server's own tool functions, or
for the porkchop grid the window search those tools wrap. Differences and launch-period widths
are plain arithmetic on those results, done here in code. The prose is templated; no language
model writes any of it.

Run:  pixi run study studies/mars-orbiter.toml   (writes studies/out/mars-orbiter.pdf and .json)

Modules: this one parses the spec and runs the tools; reports.figures draws, reports.pdf writes the
report, reports.style holds the shared palette and number format.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import tomllib
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from mcp_server import server
from mcp_server.push import set_context
from physics.bodies import PLANETS, check_planet, to_iso, to_mjd2000
from physics.dsm import coast_points_au, optimise_dsm
from physics.transfers import EPHEMERIS_RANGE, find_launch_window
from reports.figures import make_figures  # noqa: F401  (re-exported for callers and tests)
from reports.pdf import write_pdf  # noqa: F401
from reports.style import NEGLIGIBLE_KM_S, month as _month, sf4  # noqa: F401

# ---------------------------------------------------------------------------
# Spec
# ---------------------------------------------------------------------------


@dataclass
class Spacecraft:
    dry_mass_kg: float
    propellant_kg: float
    isp_s: float
    margin_percent: float = 10.0
    performs_departure_burn: bool = False  # False: the launcher's upper stage does it (the usual case)


@dataclass
class FlybyStudy:
    earliest_departure: str
    latest_departure: str
    max_flybys: int = 1
    candidates: list[str] | None = None
    sequences: list[list[str]] | None = None


@dataclass
class DsmStudy:
    sequence: list[str]
    earliest_departure: str
    latest_departure: str
    effort: str = "standard"
    max_launch_vinf_km_s: float = 12.0


@dataclass
class StudySpec:
    title: str
    goal: str
    origin: str
    destination: str
    after: str  # look for launch windows after this date
    windows: int = 2
    prepared_for: str = "Sample study"
    departure_altitude_km: float = 200.0
    capture_altitude_km: float = 300.0  # capture orbit periapsis altitude
    capture_apoapsis_altitude_km: float | None = None  # None: circular capture orbit
    ephemeris: str = "jpl_lp"
    launch_period_tolerance_percent: float = 5.0
    spacecraft: Spacecraft | None = None
    flybys: FlybyStudy | None = None
    dsm: DsmStudy | None = None
    recommend_by: str | None = None  # spacecraft_dv (default with a spacecraft), total_dv, or c3


def _build(cls, raw: dict, where: str):
    names = set(cls.__dataclass_fields__)
    unknown = set(raw) - names
    if unknown:
        raise ValueError(f"{where}: unknown key(s) {', '.join(sorted(unknown))}; allowed: {', '.join(sorted(names))}")
    try:
        return cls(**raw)
    except TypeError as exc:
        raise ValueError(f"{where}: {exc}") from exc


def parse_spec(raw: dict) -> StudySpec:
    raw = dict(raw)
    sub = {"spacecraft": Spacecraft, "flybys": FlybyStudy, "dsm": DsmStudy}
    for key, cls in sub.items():
        if key in raw:
            raw[key] = _build(cls, raw[key], f"[{key}]")
    spec = _build(StudySpec, raw, "study")
    spec.origin, spec.destination = check_planet(spec.origin), check_planet(spec.destination)
    if spec.dsm:
        spec.dsm.sequence = [check_planet(b) for b in spec.dsm.sequence]
    if spec.flybys:
        if spec.flybys.candidates is not None:
            spec.flybys.candidates = [check_planet(b) for b in spec.flybys.candidates]
        if spec.flybys.sequences is not None:
            spec.flybys.sequences = [[check_planet(b) for b in seq] for seq in spec.flybys.sequences]
    if spec.origin == spec.destination:
        raise ValueError("origin and destination must differ")
    if not 1 <= spec.windows <= 5:
        raise ValueError("windows must be 1 to 5")
    if not 0 < spec.launch_period_tolerance_percent <= 50:
        raise ValueError("launch_period_tolerance_percent must be in (0, 50]")
    if spec.recommend_by is not None and spec.recommend_by not in RECOMMEND_BY:
        raise ValueError(f"recommend_by must be one of {', '.join(RECOMMEND_BY)}")
    to_mjd2000(spec.after)  # fail early on a bad date
    return spec


def load_spec(path: str | Path) -> StudySpec:
    with open(path, "rb") as fh:
        return parse_spec(tomllib.load(fh))


# ---------------------------------------------------------------------------
# Physics runs
# ---------------------------------------------------------------------------


@dataclass
class Study:
    spec: StudySpec
    data: dict[str, Any]  # everything the PDF quotes, JSON-safe
    searches: list[Any] = field(default_factory=list)  # WindowSearch per window (porkchop grids)
    dsm_trajectory: Any = None


def launch_period(search, tolerance_percent: float) -> dict[str, Any]:
    """Contiguous departure dates around the optimum whose best transfer stays within tolerance.

    Uses the window search's coarse grid (the best time of flight for each departure date), so
    the edges are good to one grid step. Flags a period that runs into the edge of the search.
    """
    deps = np.array(search.grid_departures)
    vals = np.array([[v if v is not None and math.isfinite(v) else np.inf for v in row] for row in search.grid_values])
    row_best = vals.min(axis=1)
    limit = search.best.dv_total_km_s * (1.0 + tolerance_percent / 100.0)
    i = int(np.argmin(row_best))
    lo = hi = i
    # The coarse grid can sit above a tight limit even at its best row: then the period is
    # narrower than one grid step, and is reported as such rather than as a zero-length window.
    narrow = bool(row_best[i] > limit)
    while lo > 0 and row_best[lo - 1] <= limit:
        lo -= 1
    while hi < len(deps) - 1 and row_best[hi + 1] <= limit:
        hi += 1
    return {
        "tolerance_percent": tolerance_percent,
        "dv_limit_km_s": server.sig4(limit),
        "opens_utc": to_iso(deps[lo]),
        "closes_utc": to_iso(deps[hi]),
        "length_days": server.sig4(float(deps[hi] - deps[lo])),
        "grid_step_days": server.sig4(search.grid_step_days),
        "runs_into_search_edge": bool(not narrow and (lo == 0 or hi == len(deps) - 1)),
        "narrower_than_grid": narrow,
    }


def _window(spec: StudySpec, opp: dict[str, Any], synodic_days: float):
    """Minimum total-dv search around one opportunity.

    The search spans a quarter synodic period either side of the window's minimum-C3 day (never
    before spec.after), wide enough to show the whole launch period on the porkchop. If the
    minimum still lands on an edge that is not spec.after, the span is shifted and searched again.
    """
    after = to_mjd2000(spec.after)
    centre = to_mjd2000(opp["best_c3"]["departure_utc"])
    half = 0.25 * synodic_days
    half = float(round(half))  # whole days, so the dates reported below reproduce the search exactly
    tof_lo, tof_hi = opp["suggested_min_time_of_flight_days"], opp["suggested_max_time_of_flight_days"]
    last = EPHEMERIS_RANGE[spec.ephemeris][1] - tof_hi  # latest departure whose arrivals stay in the ephemeris

    def span(a, b):
        a, b = max(after, a), min(last, b)
        if b <= a:
            b = min(last, a + 2 * half)
        if b <= a:
            raise ValueError(f"no departure dates left inside the {spec.ephemeris} ephemeris for this window")
        return a, b

    lo, hi = span(float(math.floor(centre - half)), float(math.floor(centre + half)))
    for _ in range(4):
        used = (lo, hi)
        res = find_launch_window(spec.origin, spec.destination, lo, hi, tof_lo, tof_hi, "dv_total",
                                 spec.departure_altitude_km, spec.capture_altitude_km, spec.ephemeris,
                                 spec.capture_apoapsis_altitude_km)
        if not res.departure_at_edge:
            break
        d = res.best.depart_mjd2000
        if d - lo < hi - d:
            if lo <= after:
                break  # the window opened before the study date; its true minimum is in the past
            lo, hi = span(lo - half, hi - half)
        else:
            if hi >= last:
                break  # the ephemeris ends here
            lo, hi = span(lo + half, hi + half)
    out = server.transfer_dict(res.best)
    out.update({
        "searched_departures": [to_iso(used[0]), to_iso(used[1])],
        "search": f"{res.evaluations} Lambert solves on a {res.grid_step_days:.3g} day grid, refined to {res.refine_step_days:.3g} days",
        "departure_at_search_edge": res.departure_at_edge,
        "time_of_flight_at_search_edge": res.tof_at_edge,
        "minimum_c3_of_window_km2_s2": opp["best_c3"]["c3_km2_s2"],
        "window_past_its_best": "note" in opp,
        "launch_period": launch_period(res, spec.launch_period_tolerance_percent),
    })
    b = res.best
    server.publish("find_launch_window", out,
                   lambda: {**server.scene([spec.origin, spec.destination], [b.depart_mjd2000, b.arrive_mjd2000],
                                           spec.ephemeris), "porkchop": server.porkchop(res)})
    return out, res


def spacecraft_burns(route: dict[str, Any], kind: str, spec: StudySpec) -> dict[str, float]:
    """The burns the spacecraft itself makes on a route, by name, in km/s (from tool results)."""
    sc = spec.spacecraft
    dest = spec.destination.capitalize()
    burns: dict[str, float] = {}
    if kind == "direct":
        if sc and sc.performs_departure_burn:
            burns["departure burn"] = route["dv_departure_km_s"]
        burns[f"{dest} orbit insertion"] = route["dv_capture_km_s"]
        return burns
    for e in route["encounters"]:
        name = e["body"].capitalize()
        if e["role"] == "departure":
            if sc and sc.performs_departure_burn:
                burns["departure burn"] = e["dv_km_s"]
        elif e["role"] == "arrival":
            burns[f"{dest} orbit insertion"] = e["dv_km_s"]
        elif e["dv_km_s"] >= NEGLIGIBLE_KM_S:
            burns[f"{name} flyby trim ({e['date_utc'][:10]})"] = e["dv_km_s"]
    for m in route.get("deep_space_manoeuvres", []):
        if m["dv_km_s"] >= NEGLIGIBLE_KM_S:
            burns[f"deep-space manoeuvre, leg {m['leg']}"] = m["dv_km_s"]
    return burns


RECOMMEND_BY = ("spacecraft_dv", "total_dv", "c3")


def study_stages(spec: StudySpec) -> int:
    """How many progress messages run_study and build send, for an n-of-N progress display."""
    return 1 + spec.windows + bool(spec.flybys) + bool(spec.dsm) + bool(spec.spacecraft) + 2


def _route_value(r: dict[str, Any], by: str) -> float:
    if by == "spacecraft_dv":
        return r["budget"]["required_km_s"] if "budget" in r else r["dv_total_km_s"]
    if by == "c3":
        return r["c3_km2_s2"]
    return r["dv_total_km_s"]


def run_study(spec: StudySpec, log=print) -> Study:
    data: dict[str, Any] = {
        "spec": asdict(spec),
        "generated_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M"),
        "model": server.MODEL_NOTE,
    }
    log(f"Scanning {spec.windows} launch window(s) after {spec.after}")
    opps = server.next_launch_opportunities(spec.origin, spec.destination, spec.after, spec.windows, spec.ephemeris)
    data["opportunities"] = opps
    if not opps["opportunities"]:
        raise ValueError(f"no launch window found after {spec.after}")

    found = []
    for k, opp in enumerate(opps["opportunities"], 1):
        log(f"Window {k}: searching for the minimum total delta-v")
        found.append(_window(spec, opp, opps["synodic_period_days"]))
    if any(w["dv_total_km_s"] is None for w, _ in found):
        raise ValueError("a window search returned no finite delta-v")
    # Two launch-energy windows can share one total-delta-v minimum (total dv keeps falling towards
    # the cheaper window): keep the cheaper and drop any other within half a synodic period of it.
    kept, merged = [], []
    for w, res in sorted(found, key=lambda x: x[0]["dv_total_km_s"]):
        d = to_mjd2000(w["departure_utc"])
        if any(abs(d - to_mjd2000(k[0]["departure_utc"])) < 0.5 * opps["synodic_period_days"] for k in kept):
            merged.append(w["departure_utc"])
        else:
            kept.append((w, res))
    kept.sort(key=lambda x: x[0]["departure_utc"])
    windows, searches = [w for w, _ in kept], [r for _, r in kept]
    data["windows"] = windows
    data["windows_merged"] = merged
    best_direct = min(range(len(windows)), key=lambda i: windows[i]["dv_total_km_s"])
    data["best_direct_index"] = best_direct

    routes = [{"kind": "direct", "name": f"Direct, {_month(windows[best_direct]['departure_utc'])}",
               "dv_total_km_s": windows[best_direct]["dv_total_km_s"],
               "time_of_flight_days": windows[best_direct]["time_of_flight_days"],
               "c3_km2_s2": windows[best_direct]["c3_km2_s2"], "ref": ["windows", best_direct]}]

    if spec.flybys:
        f = spec.flybys
        log("Ranking gravity-assist sequences")
        fly = server.propose_flyby_sequence(
            spec.origin, spec.destination, f.earliest_departure, f.latest_departure,
            flyby_candidates=f.candidates, max_flybys=f.max_flybys, sequences=f.sequences, arrival="capture",
            departure_orbit_altitude_km=spec.departure_altitude_km, capture_orbit_altitude_km=spec.capture_altitude_km,
            capture_apoapsis_altitude_km=spec.capture_apoapsis_altitude_km,
            ephemeris=spec.ephemeris)
        data["flybys"] = fly
        for i, r in enumerate(fly["ranked"]):
            # The optimiser's direct transfer covers the whole flyby span, so it can beat every
            # window searched above; then it is a route of its own, not a contradiction.
            if (len(r["sequence"]) == 2 and r["dv_total_km_s"] is not None
                    and r["dv_total_km_s"] < routes[0]["dv_total_km_s"] - 1e-3):
                routes.append({"kind": "flyby", "name": f"Direct, {_month(r['encounters'][0]['date_utc'])}",
                               "dv_total_km_s": r["dv_total_km_s"], "time_of_flight_days": r["time_of_flight_days"],
                               "c3_km2_s2": r["c3_km2_s2"], "ref": ["flybys", "ranked", i]})
        for i, r in enumerate(fly["ranked"]):
            if len(r["sequence"]) > 2:
                routes.append({"kind": "flyby",
                               "name": "-".join(b.capitalize() for b in r["sequence"]) + " (powered flybys)",
                               "dv_total_km_s": r["dv_total_km_s"], "time_of_flight_days": r["time_of_flight_days"],
                               "c3_km2_s2": r["c3_km2_s2"], "ref": ["flybys", "ranked", i]})
                break  # best gravity-assist route only; the table in the report shows the rest

    traj = None
    if spec.dsm:
        d = spec.dsm
        log(f"Optimising {'-'.join(b.capitalize() for b in d.sequence)} with deep-space manoeuvres "
            f"({d.effort} effort, a few minutes)")
        if d.sequence[0] != spec.origin or d.sequence[-1] != spec.destination:
            raise ValueError(f"[dsm] sequence must run from {spec.origin} to {spec.destination}")
        traj = optimise_dsm(d.sequence, to_mjd2000(d.earliest_departure), to_mjd2000(d.latest_departure),
                            arrival_mode="capture", vinf_bounds_km_s=(0.5, d.max_launch_vinf_km_s),
                            departure_alt_km=spec.departure_altitude_km, arrival_alt_km=spec.capture_altitude_km,
                            ephemeris=spec.ephemeris, effort=d.effort,
                            arrival_apo_alt_km=spec.capture_apoapsis_altitude_km)
        data["dsm"] = server.dsm_dict(traj, "capture", spec.ephemeris)
        server.publish("design_dsm_trajectory", data["dsm"], lambda: dsm_geometry(traj, spec.ephemeris))
        routes.append({"kind": "dsm", "name": "-".join(b.capitalize() for b in d.sequence) + " (deep-space manoeuvres)",
                       "dv_total_km_s": data["dsm"]["dv_total_km_s"],
                       "time_of_flight_days": data["dsm"]["time_of_flight_days"],
                       "c3_km2_s2": data["dsm"]["c3_km2_s2"], "ref": ["dsm"]})

    bad = [r["name"] for r in routes if r["dv_total_km_s"] is None]
    if bad:
        raise ValueError(f"the physics tools returned no finite delta-v for: {', '.join(bad)}")

    if spec.spacecraft:
        sc = spec.spacecraft
        log("Checking the spacecraft delta-v budget on every route")
        for r in routes:
            route = _deref(data, r["ref"])
            burns = spacecraft_burns(route, r["kind"], spec)
            set_context(label=r["name"])
            try:
                r["budget"] = server.check_delta_v_budget(burns, sc.isp_s, sc.dry_mass_kg, sc.propellant_kg,
                                                          sc.margin_percent)
            finally:
                set_context(label=None)

    # Feasible routes first, then by the criterion: what the spacecraft itself must burn when a spacecraft
    # is given (the launcher pays for C3), otherwise total delta-v.
    by = spec.recommend_by or ("spacecraft_dv" if spec.spacecraft else "total_dv")
    feasible = lambda r: r.get("budget", {}).get("feasible", True)  # noqa: E731
    rec = min(range(len(routes)), key=lambda i: (not feasible(routes[i]), _route_value(routes[i], by)))
    data["routes"] = routes
    data["recommended_route_index"] = rec
    data["recommend_by"] = by
    data["any_feasible"] = any(feasible(r) for r in routes) if spec.spacecraft else None
    return Study(spec, data, searches, traj)


def dsm_geometry(traj, ephemeris: str) -> dict[str, Any]:
    return {"legs": coast_points_au(traj),
            "tracks": server.planet_tracks(PLANETS, traj.encounters[0].mjd2000, traj.encounters[-1].mjd2000,
                                           ephemeris=ephemeris)}


def route_geometry(study: "Study", r: dict[str, Any]) -> dict[str, Any]:
    """3D geometry of one study route, the same arcs the tools drew when they ran."""
    spec, data = study.spec, study.data
    route = _deref(data, r["ref"])
    if r["kind"] == "dsm":
        return dsm_geometry(study.dsm_trajectory, spec.ephemeris)
    if r["kind"] == "direct":
        bodies = [spec.origin, spec.destination]
        epochs = [to_mjd2000(route["departure_utc"]), to_mjd2000(route["arrival_utc"])]
    else:
        bodies = route["sequence"]
        epochs = [to_mjd2000(e["date_utc"]) for e in route["encounters"]]
    return server.scene(bodies, epochs, spec.ephemeris)

def _deref(data, ref):
    out = data
    for k in ref:
        out = out[k]
    return out


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def verdict(study: Study, pdf_name: str | None = None) -> dict[str, Any]:
    """The study's answer as one event result: the recommended route, its costs and the budget verdict."""
    data = study.data
    r = data["routes"][data["recommended_route_index"]]
    route = _deref(data, r["ref"])
    dep = route["departure_utc"] if r["kind"] == "direct" else route["encounters"][0]["date_utc"]
    arr = route["arrival_utc"] if r["kind"] == "direct" else route["encounters"][-1]["date_utc"]
    out = {"title": study.spec.title, "origin": study.spec.origin, "destination": study.spec.destination,
           "route": r["name"], "route_kind": r["kind"], "departure_utc": dep, "arrival_utc": arr,
           "time_of_flight_days": r["time_of_flight_days"], "c3_km2_s2": r["c3_km2_s2"],
           "dv_total_km_s": r["dv_total_km_s"], "recommend_by": data["recommend_by"],
           "route_detail": route,  # the tool result for this route, for markers and the numbers table
           "alternatives": [{"route": a["name"], "dv_total_km_s": a["dv_total_km_s"],
                             "time_of_flight_days": a["time_of_flight_days"],
                             **({"feasible": a["budget"]["feasible"]} if "budget" in a else {})}
                            for a in data["routes"] if a is not r]}
    if "budget" in r:
        b = r["budget"]
        out["budget"] = {k: b[k] for k in ("feasible", "required_with_margin_km_s", "available_km_s", "surplus_km_s",
                                           "propellant_needed_kg", "propellant_available_kg", "margin_percent")}
        out["any_feasible"] = data["any_feasible"]
    if pdf_name:
        out["pdf"] = f"/studies/{pdf_name}"
    return out


def build(spec_path: str | Path, outdir: str | Path | None = None, log=print) -> Path:
    spec_path = Path(spec_path)
    spec = load_spec(spec_path)
    outdir = Path(outdir) if outdir else spec_path.parent / "out"
    figdir = outdir / f"{spec_path.stem}_figures"
    figdir.mkdir(parents=True, exist_ok=True)
    study = run_study(spec, log)
    log("Drawing the figures")
    figs = make_figures(study, figdir)
    pdf = outdir / f"{spec_path.stem}.pdf"
    pdf.with_suffix(".json").write_text(json.dumps(study.data, indent=1, allow_nan=False), encoding="utf-8")
    log("Writing the PDF")
    write_pdf(study, figs, pdf)
    # The answer, with the recommended route's geometry, so the 3D view settles on it.
    data = study.data
    r = data["routes"][data["recommended_route_index"]]

    def geometry():
        g = route_geometry(study, r)
        g["porkchop"] = server.porkchop(study.searches[data["best_direct_index"]])
        return g

    server.publish("study_verdict", verdict(study, pdf.name), geometry)
    return pdf


def main() -> None:
    ap = argparse.ArgumentParser(description="Build a mission feasibility study PDF from a TOML spec.")
    ap.add_argument("spec", nargs="+", help="study spec file(s), e.g. studies/mars-orbiter.toml")
    ap.add_argument("--out", help="output folder (default: <spec folder>/out)")
    args = ap.parse_args()
    # Tool results and progress stream to the 3D view when the bridge is running (pixi run bridge);
    # set MISSION_CONTROL_BRIDGE=off to build quietly.
    import time

    from mcp_server.push import flush, publish_progress

    for s in args.spec:
        spec = load_spec(s)
        group = f"{Path(s).stem}-{int(time.time())}"
        set_context(group=group, group_title=spec.title)
        stages, count = study_stages(spec), [0]

        def log(msg: str) -> None:
            count[0] += 1
            print(msg, flush=True)
            publish_progress(msg, stage=count[0], stages=stages)

        try:
            pdf = build(s, args.out, log)
            print(f"wrote {pdf}", flush=True)
            publish_progress("Done", done=True)
        except Exception as exc:
            publish_progress(f"Failed: {exc}", failed=True)
            raise
        finally:
            flush()
            set_context(group=None, group_title=None)


if __name__ == "__main__":
    main()
