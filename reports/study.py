"""Mission feasibility study: run the physics tools for a mission spec, write a PDF and the raw results.

Every number in the report is a physics tool result: the MCP server's own tool functions, or
for the porkchop grid the window search those tools wrap. Differences and launch-period widths
are plain arithmetic on those results, done here in code. The prose is templated; no language
model writes any of it.

Run:  pixi run study studies/mars-2028.toml        (writes studies/out/mars-2028.pdf and .json)
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import tomllib
from xml.sax.saxutils import escape
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from mcp_server import server  # noqa: E402
from physics.bodies import PLANETS, check_planet, to_iso, to_mjd2000  # noqa: E402
from physics.dsm import coast_points_au, optimise_dsm  # noqa: E402
from physics.transfers import EPHEMERIS_RANGE, find_launch_window  # noqa: E402
from physics.visual import planet_orbits, planet_position_au, transfer_path  # noqa: E402

MJD2000_EPOCH = dt.datetime(2000, 1, 1)
NEGLIGIBLE_KM_S = 1e-4  # burns under 0.1 m/s are optimiser noise; reported as 0, left out of budgets
INK, ACCENT, MUTED, GRID = "#1b2a41", "#c8553d", "#6b7a8f", "#d9dee5"
PLANET_COLOURS = {"mercury": "#8c8c8c", "venus": "#c9a227", "earth": "#2e86de", "mars": "#c0392b",
                  "jupiter": "#b9770e", "saturn": "#a0855b", "uranus": "#48c9b0", "neptune": "#2e4053"}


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
    capture_altitude_km: float = 300.0
    ephemeris: str = "jpl_lp"
    launch_period_tolerance_percent: float = 5.0
    spacecraft: Spacecraft | None = None
    flybys: FlybyStudy | None = None
    dsm: DsmStudy | None = None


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
                                 spec.departure_altitude_km, spec.capture_altitude_km, spec.ephemeris)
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


def run_study(spec: StudySpec, log=print) -> Study:
    data: dict[str, Any] = {
        "spec": asdict(spec),
        "generated_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M"),
        "model": server.MODEL_NOTE,
    }
    log(f"scanning {spec.windows} launch window(s) after {spec.after}")
    opps = server.next_launch_opportunities(spec.origin, spec.destination, spec.after, spec.windows, spec.ephemeris)
    data["opportunities"] = opps
    if not opps["opportunities"]:
        raise ValueError(f"no launch window found after {spec.after}")

    windows, searches = [], []
    for k, opp in enumerate(opps["opportunities"], 1):
        log(f"window {k}: minimum total dv search")
        w, res = _window(spec, opp, opps["synodic_period_days"])
        windows.append(w)
        searches.append(res)
    data["windows"] = windows
    if any(w["dv_total_km_s"] is None for w in windows):
        raise ValueError("a window search returned no finite delta-v")
    best_direct = min(range(len(windows)), key=lambda i: windows[i]["dv_total_km_s"])
    data["best_direct_index"] = best_direct

    routes = [{"kind": "direct", "name": f"Direct, {_month(windows[best_direct]['departure_utc'])}",
               "dv_total_km_s": windows[best_direct]["dv_total_km_s"],
               "time_of_flight_days": windows[best_direct]["time_of_flight_days"],
               "c3_km2_s2": windows[best_direct]["c3_km2_s2"], "ref": ["windows", best_direct]}]

    if spec.flybys:
        f = spec.flybys
        log("ranking gravity-assist sequences")
        fly = server.propose_flyby_sequence(
            spec.origin, spec.destination, f.earliest_departure, f.latest_departure,
            flyby_candidates=f.candidates, max_flybys=f.max_flybys, sequences=f.sequences, arrival="capture",
            departure_orbit_altitude_km=spec.departure_altitude_km, capture_orbit_altitude_km=spec.capture_altitude_km,
            ephemeris=spec.ephemeris)
        data["flybys"] = fly
        for i, r in enumerate(fly["ranked"]):
            # The optimiser's direct transfer covers the whole flyby span, so it can beat every
            # window searched above; then it is a route of its own, not a contradiction.
            if len(r["sequence"]) == 2 and r["dv_total_km_s"] is not None                     and r["dv_total_km_s"] < routes[0]["dv_total_km_s"] - 1e-3:
                routes.append({"kind": "flyby", "name": f"Direct, {_month(r['encounters'][0]['date_utc'])}",
                               "dv_total_km_s": r["dv_total_km_s"], "time_of_flight_days": r["time_of_flight_days"],
                               "c3_km2_s2": r["c3_km2_s2"], "ref": ["flybys", "ranked", i]})
        for i, r in enumerate(fly["ranked"]):
            if len(r["sequence"]) > 2:
                routes.append({"kind": "flyby", "name": "-".join(b.capitalize() for b in r["sequence"]) + " (powered flybys)",
                               "dv_total_km_s": r["dv_total_km_s"], "time_of_flight_days": r["time_of_flight_days"],
                               "c3_km2_s2": r["c3_km2_s2"], "ref": ["flybys", "ranked", i]})
                break  # best gravity-assist route only; the table in the report shows the rest

    traj = None
    if spec.dsm:
        d = spec.dsm
        log(f"optimising {'-'.join(d.sequence)} with deep-space manoeuvres ({d.effort})")
        if d.sequence[0] != spec.origin or d.sequence[-1] != spec.destination:
            raise ValueError(f"[dsm] sequence must run from {spec.origin} to {spec.destination}")
        traj = optimise_dsm(d.sequence, to_mjd2000(d.earliest_departure), to_mjd2000(d.latest_departure),
                            arrival_mode="capture", vinf_bounds_km_s=(0.5, d.max_launch_vinf_km_s),
                            departure_alt_km=spec.departure_altitude_km, arrival_alt_km=spec.capture_altitude_km,
                            ephemeris=spec.ephemeris, effort=d.effort)
        data["dsm"] = server.dsm_dict(traj, "capture", spec.ephemeris)
        server.publish("design_dsm_trajectory", data["dsm"],
                       lambda: {"legs": coast_points_au(traj),
                                "tracks": server.planet_tracks(PLANETS, traj.encounters[0].mjd2000,
                                                               traj.encounters[-1].mjd2000, ephemeris=spec.ephemeris)})
        routes.append({"kind": "dsm", "name": "-".join(b.capitalize() for b in d.sequence) + " (deep-space manoeuvres)",
                       "dv_total_km_s": data["dsm"]["dv_total_km_s"],
                       "time_of_flight_days": data["dsm"]["time_of_flight_days"],
                       "c3_km2_s2": data["dsm"]["c3_km2_s2"], "ref": ["dsm"]})

    bad = [r["name"] for r in routes if r["dv_total_km_s"] is None]
    if bad:
        raise ValueError(f"the physics tools returned no finite delta-v for: {', '.join(bad)}")
    rec = min(range(len(routes)), key=lambda i: routes[i]["dv_total_km_s"])
    data["routes"] = routes
    data["recommended_route_index"] = rec

    if spec.spacecraft:
        sc = spec.spacecraft
        for r in routes:
            route = _deref(data, r["ref"])
            burns = spacecraft_burns(route, r["kind"], spec)
            log(f"delta-v budget: {r['name']}")
            r["budget"] = server.check_delta_v_budget(burns, sc.isp_s, sc.dry_mass_kg, sc.propellant_kg,
                                                      sc.margin_percent)
    return Study(spec, data, searches, traj)


def _deref(data, ref):
    out = data
    for k in ref:
        out = out[k]
    return out


# ---------------------------------------------------------------------------
# Figures
# ---------------------------------------------------------------------------


def _dates(mjd) -> list[dt.datetime]:
    return [MJD2000_EPOCH + dt.timedelta(days=float(d)) for d in np.atleast_1d(mjd)]


def _style(ax):
    ax.tick_params(colors=INK, labelsize=8)
    for s in ax.spines.values():
        s.set_color(GRID)
    ax.grid(color=GRID, lw=0.5)


def porkchop_figure(search, path: Path, title: str) -> None:
    deps = np.array(search.grid_departures)
    tofs = np.array(search.grid_tofs)
    z = np.array([[v if v is not None and math.isfinite(v) else np.nan for v in row] for row in search.grid_values]).T
    best = search.best.dv_total_km_s
    top = best * 1.6
    fig, ax = plt.subplots(figsize=(7.0, 4.2), dpi=160)
    x = mdates.date2num(_dates(deps))
    levels = np.linspace(best, top, 13)
    cf = ax.contourf(x, tofs, np.clip(z, None, top), levels=levels, cmap="Blues_r", extend="max")
    cs = ax.contour(x, tofs, z, levels=levels[::2], colors=INK, linewidths=0.4)
    ax.clabel(cs, fmt="%.2f", fontsize=6)
    ax.plot(mdates.date2num(_dates(search.best.depart_mjd2000)), search.best.tof_days, marker="*", ms=12,
            color=ACCENT, mec="white", mew=0.8, ls="none", label=f"minimum {server.sig4(best)} km/s")
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%d %b\n%Y"))
    ax.set_xlabel("Departure date (UTC)", fontsize=8, color=INK)
    ax.set_ylabel("Time of flight (days)", fontsize=8, color=INK)
    ax.set_title(title, fontsize=9, color=INK, loc="left")
    cb = fig.colorbar(cf, ax=ax, pad=0.02)
    cb.set_label("Total delta-v (km/s)", fontsize=8, color=INK)
    cb.ax.tick_params(labelsize=7)
    ax.legend(fontsize=7, loc="upper right", framealpha=0.9)
    _style(ax)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def launch_period_figure(search, period: dict, path: Path) -> None:
    deps = np.array(search.grid_departures)
    vals = np.array([[v if v is not None and math.isfinite(v) else np.inf for v in row] for row in search.grid_values])
    row_best = vals.min(axis=1)
    fig, ax = plt.subplots(figsize=(7.0, 2.6), dpi=160)
    x = _dates(deps)
    ax.plot(x, np.where(np.isfinite(row_best), row_best, np.nan), color=INK, lw=1.4)
    ax.axhline(period["dv_limit_km_s"], color=ACCENT, lw=0.9, ls="--",
               label=f"minimum + {period['tolerance_percent']:g} % = {period['dv_limit_km_s']} km/s")
    ax.axvspan(_dates(to_mjd2000(period["opens_utc"]))[0], _dates(to_mjd2000(period["closes_utc"]))[0],
               color=ACCENT, alpha=0.12, label=f"launch period, {period['length_days']:g} days")
    finite = row_best[np.isfinite(row_best)]
    ax.set_ylim(finite.min() * 0.97, min(finite.max(), finite.min() * 1.8))
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%d %b\n%Y"))
    ax.set_ylabel("Best total delta-v (km/s)", fontsize=8, color=INK)
    ax.legend(fontsize=7, loc="upper center", framealpha=0.9)
    _style(ax)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def trajectory_figure(legs: list[list[list[float]]], events: list[tuple[str, float, str]], path: Path,
                      title: str, ephemeris: str) -> None:
    """Top-down ecliptic view. legs: polylines in AU. events: (planet, mjd2000, label) markers."""
    reach = max(max(math.hypot(p[0], p[1]) for p in leg) for leg in legs)
    names = [n for n in PLANETS if _orbit_radius(n) <= reach * 1.15]
    for b, _, _ in events:
        if b not in names:
            names.append(b)
    fig, ax = plt.subplots(figsize=(5.6, 5.6), dpi=160)
    orbits = planet_orbits(events[0][1], names=names)
    for n, pts in orbits.items():
        a = np.array(pts)
        ax.plot(a[:, 0], a[:, 1], color=PLANET_COLOURS[n], lw=0.6, alpha=0.5)
    ax.plot(0, 0, marker="o", ms=7, color="#f5b041", mec="#b9770e")
    for leg in legs:
        a = np.array(leg)
        ax.plot(a[:, 0], a[:, 1], color=ACCENT, lw=1.6)
    for body, t, label in events:
        p = planet_position_au(body, t, ephemeris)
        ax.plot(p[0], p[1], marker="o", ms=6, color=PLANET_COLOURS[body], mec="white", mew=0.8)
        ax.annotate(label, (p[0], p[1]), textcoords="offset points", xytext=(6, 6), fontsize=6.5, color=INK)
    lim = reach * 1.2
    ax.set_xlim(-lim, lim)
    ax.set_ylim(-lim, lim)
    ax.set_aspect("equal")
    ax.set_xlabel("x (AU, ecliptic J2000)", fontsize=8, color=INK)
    ax.set_ylabel("y (AU)", fontsize=8, color=INK)
    ax.set_title(title, fontsize=9, color=INK, loc="left")
    _style(ax)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def _orbit_radius(name: str) -> float:
    pts = np.array(planet_orbits(names=[name])[name])
    return float(np.hypot(pts[:, 0], pts[:, 1]).mean())


def _month(iso: str) -> str:
    return dt.datetime.fromisoformat(iso).strftime("%b %Y")


def _short(iso: str) -> str:
    return dt.datetime.fromisoformat(iso).strftime("%d %b %Y")


def make_figures(study: Study, outdir: Path) -> dict[str, Path]:
    spec, data = study.spec, study.data
    figs: dict[str, Path] = {}
    i = data["best_direct_index"]
    w, s = data["windows"][i], study.searches[i]
    figs["porkchop"] = outdir / "porkchop.png"
    porkchop_figure(s, figs["porkchop"], f"{spec.origin.capitalize()} to {spec.destination.capitalize()}: "
                                         f"total delta-v, {_month(w['departure_utc'])} window")
    figs["launch_period"] = outdir / "launch_period.png"
    launch_period_figure(s, w["launch_period"], figs["launch_period"])

    t0, t1 = to_mjd2000(w["departure_utc"]), to_mjd2000(w["arrival_utc"])
    legs = [leg["points_au"] for leg in transfer_path([spec.origin, spec.destination], [t0, t1], spec.ephemeris)]
    figs["direct"] = outdir / "direct.png"
    trajectory_figure(legs, [(spec.origin, t0, f"depart {_short(w['departure_utc'])}"),
                             (spec.destination, t1, f"arrive {_short(w['arrival_utc'])}")],
                      figs["direct"], "Direct transfer", spec.ephemeris)

    if "flybys" in data:
        top = next((r for r in data["flybys"]["ranked"] if len(r["sequence"]) > 2), None)
        if top:
            ts = [to_mjd2000(e["date_utc"]) for e in top["encounters"]]
            legs = [leg["points_au"] for leg in transfer_path(top["sequence"], ts, spec.ephemeris)]
            figs["flyby"] = outdir / "flyby.png"
            trajectory_figure(legs, [(e["body"], t, f"{e['body'].capitalize()} {_short(e['date_utc'])}")
                                     for e, t in zip(top["encounters"], ts)],
                              figs["flyby"], "Best gravity-assist route", spec.ephemeris)
    if study.dsm_trajectory is not None:
        d = data["dsm"]
        legs = [seg["points_au"] for seg in coast_points_au(study.dsm_trajectory)]
        figs["dsm"] = outdir / "dsm.png"
        trajectory_figure(legs, [(e["body"], to_mjd2000(e["date_utc"]), f"{e['body'].capitalize()} {_short(e['date_utc'])}")
                                 for e in d["encounters"]], figs["dsm"], "Route with deep-space manoeuvres",
                          spec.ephemeris)
    return figs


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def num(x: float | None, unit: str = "") -> str:
    if x is None:
        return "n/a"
    if abs(x) < NEGLIGIBLE_KM_S / 2 and unit in ("", "km/s"):
        x = 0.0
    if abs(x) >= 1e4 or (abs(x) >= 1e3 and float(x).is_integer()):
        s = f"{x:,.0f}"
    else:
        s = f"{x:.4g}"
    return f"{s} {unit}".strip()


VERIFICATION = [
    ("Lambert solver", "Curtis 3rd ed. Ex. 5.2; Vallado 4th ed. Ex. 7-5", "within 0.1 %"),
    ("Earth to Mars transfers", "NASA/TM-2010-216764, Tables 2 and 3 (7 transfers)", "within 0.10 %"),
    ("Launch-window optima", "NASA/TM-2010-216764, Table 1: C3 9.144 and 8.928 km²/s²", "9.139 and 8.929"),
    ("Gravity assist, inner", "Mariner 10 Venus flyby, NASA NSSDCA 1973-085A", "free to 1e-5 km/s"),
    ("Gravity assist, outer", "Voyager 2, NASA NSSDCA 1977-076A", "flybys need < 2 % of v-infinity"),
    ("Deep-space manoeuvres", "ESA GTOP Cassini2 best (Schlueter et al. 2009)", "8.385 vs 8.383 km/s"),
    ("Rocket equation", "Tsiolkovsky, g0 = 9.80665 m/s²", "exact"),
]

LIMITS = [
    "Patched conics: Sun-centred Lambert arcs between planets treated as points; impulsive burns.",
    "Departure and capture are single burns from and into circular orbits at the stated altitudes; "
    "no plane changes at the planets, no launch-site latitude or declination limits.",
    "Launch vehicle performance is not modelled: the launcher must deliver the quoted C3.",
    "Gravity-assist and deep-space-manoeuvre routes come from a stochastic optimiser: best found, not proven optimal.",
    "No navigation, finite-burn, gravity-loss or operations margins beyond the stated delta-v margin.",
    "Suitable for concept studies, proposals and trade-offs; not for flight operations.",
]


def write_pdf(study: Study, figs: dict[str, Path], path: Path) -> None:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_LEFT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import (Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table,
                                    TableStyle)

    spec, data = study.spec, study.data
    ink, accent, muted, grid = (colors.HexColor(c) for c in (INK, ACCENT, MUTED, GRID))
    ss = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=ss["BodyText"], fontName="Helvetica", fontSize=9.5, leading=13.5,
                          textColor=ink, alignment=TA_LEFT, spaceAfter=5)
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=10.5, textColor=muted)
    h1 = ParagraphStyle("h1", parent=body, fontName="Helvetica-Bold", fontSize=20, leading=24, spaceAfter=4)
    h2 = ParagraphStyle("h2", parent=body, fontName="Helvetica-Bold", fontSize=12.5, leading=16, spaceBefore=10,
                        spaceAfter=6)
    cell = ParagraphStyle("cell", parent=body, fontSize=8.5, leading=11, spaceAfter=0)
    cellb = ParagraphStyle("cellb", parent=cell, fontName="Helvetica-Bold")

    def table(rows, widths, header=True, zebra=True):
        t = Table([[Paragraph(str(c), cellb if (header and r == 0) else cell) for c in row]
                   for r, row in enumerate(rows)], colWidths=widths, repeatRows=1 if header else 0)
        st = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.4, grid),
              ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
        if header:
            st += [("LINEBELOW", (0, 0), (-1, 0), 0.9, ink)]
        if zebra:
            st += [("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1), [colors.white, colors.HexColor("#f4f6f9")])]
        t.setStyle(TableStyle(st))
        return t

    def img(p: Path, width_mm: float):
        from reportlab.lib.utils import ImageReader
        w, h = ImageReader(str(p)).getSize()
        return Image(str(p), width=width_mm * mm, height=width_mm * mm * h / w)

    O, D = spec.origin.capitalize(), spec.destination.capitalize()
    routes, rec = data["routes"], data["routes"][data["recommended_route_index"]]
    rec_route = _deref(data, rec["ref"])
    wi = data["best_direct_index"]
    w = data["windows"][wi]
    lp = w["launch_period"]
    story: list = []

    story += [Paragraph("PRELIMINARY MISSION DESIGN STUDY", ParagraphStyle("kick", parent=small, textColor=accent,
                                                                           fontName="Helvetica-Bold")),
              Paragraph(escape(spec.title), h1),
              Paragraph(f"Prepared for: {escape(spec.prepared_for)} &nbsp;·&nbsp; Issued {data['generated_utc'][:10]} "
                        f"&nbsp;·&nbsp; Mission Control (pykep, ESA Advanced Concepts Team)", small),
              Spacer(1, 8),
              Paragraph(f"<b>Goal.</b> {escape(spec.goal)}", body)]

    # Answer box
    if rec["kind"] == "direct":
        dep, arr = w["departure_utc"], w["arrival_utc"]
    else:
        dep, arr = rec_route["encounters"][0]["date_utc"], rec_route["encounters"][-1]["date_utc"]
    answer = [["Recommended route", rec["name"]],
              ["Departure", _short(dep)], [f"Arrival at {D}", _short(arr)],
              ["Time of flight", num(rec["time_of_flight_days"], "days")],
              ["Total delta-v", num(rec["dv_total_km_s"], "km/s") + f" (from a {spec.departure_altitude_km:g} km "
                                f"parking orbit into a {spec.capture_altitude_km:g} km {D} orbit)"],
              ["Launch energy C3", num(rec["c3_km2_s2"], "km²/s²")]]
    if "budget" in rec:
        b = rec["budget"]
        verdict = "FEASIBLE" if b["feasible"] else "NOT FEASIBLE"
        answer.append(["Spacecraft budget", f"<b>{verdict}</b>: {num(b['available_km_s'], 'km/s')} available, "
                                            f"{num(b['required_with_margin_km_s'], 'km/s')} needed with "
                                            f"{b['margin_percent']:g} % margin"])
    t = table(answer, [42 * mm, 128 * mm], header=False, zebra=False)
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1.0, ink), ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#eef1f5")),
                           ("LEFTPADDING", (0, 0), (-1, -1), 6)]))
    story += [Spacer(1, 4), t, Spacer(1, 8)]

    # Summary prose
    para = (f"The cheapest route found from {O} to {D} is <b>{rec['name']}</b>, departing {_short(dep)} and arriving "
            f"{_short(arr)} after {num(rec['time_of_flight_days'], 'days')}. It needs "
            f"{num(rec['dv_total_km_s'], 'km/s')} in total and a launch energy of C3 = {num(rec['c3_km2_s2'], 'km²/s²')}.")
    story.append(Paragraph(para, body))
    alts = [r for r in routes if r is not rec]
    if alts:
        story.append(Paragraph("Alternatives: " + "; ".join(
            f"{r['name']} needs {num(r['dv_total_km_s'], 'km/s')} "
            f"({num(r['dv_total_km_s'] - rec['dv_total_km_s'], 'km/s')} more) over {num(r['time_of_flight_days'], 'days')}"
            for r in alts) + ".", body))
    if len(data["windows"]) > 1:
        others = [x for k, x in enumerate(data["windows"]) if k != wi]
        bits = [f"the {_month(x['departure_utc'])} window costs {num(x['dv_total_km_s'], 'km/s')} "
                f"({num(x['dv_total_km_s'] - w['dv_total_km_s'], 'km/s')} more)" for x in others]
        story.append(Paragraph(f"Of the {len(data['windows'])} direct launch windows examined, the "
                               f"{_month(w['departure_utc'])} window is cheapest at {num(w['dv_total_km_s'], 'km/s')}; "
                               + "; ".join(bits) + ".", body))
    if lp["narrower_than_grid"]:
        story.append(Paragraph(
            f"Within {lp['tolerance_percent']:g} % of the minimum, the direct launch period is shorter than the "
            f"{lp['grid_step_days']:g} day search grid: depart on or near {_short(w['departure_utc'])}.", body))
    else:
        story.append(Paragraph(
            f"Within {lp['tolerance_percent']:g} % of the minimum, a direct launch can depart from {_short(lp['opens_utc'])} to "
            f"{_short(lp['closes_utc'])}: a launch period of {lp['length_days']:g} days"
            + (" (at least; it runs to the edge of the search)" if lp["runs_into_search_edge"] else "") + ".", body))
    if "budget" in rec:
        b = rec["budget"]
        sc = spec.spacecraft
        story.append(Paragraph(
            f"With {num(sc.dry_mass_kg, 'kg')} dry mass, {num(sc.propellant_kg, 'kg')} of propellant and an engine of "
            f"Isp {num(sc.isp_s, 's')}, the spacecraft can supply {num(b['available_km_s'], 'km/s')}. Its own burns need "
            f"{num(b['required_with_margin_km_s'], 'km/s')} including {b['margin_percent']:g} % margin, so the mission is "
            f"<b>{'feasible' if b['feasible'] else 'not feasible'}</b> with a {'surplus' if b['feasible'] else 'shortfall'} of "
            f"{num(abs(b['surplus_km_s']), 'km/s')} ("
            + f"{num(b['propellant_needed_kg'], 'kg')} of propellant needed including margin, {num(sc.propellant_kg, 'kg')} loaded). "
            + ("The departure burn is assumed to be made by the launch vehicle's upper stage."
               if not sc.performs_departure_burn else "The spacecraft also makes the departure burn."), body))

    # Section 1: windows
    story += [PageBreak(), Paragraph("1. Launch windows", h2),
              Paragraph(f"Launch opportunities from {O} to {D} recur every {num(data['opportunities']['synodic_period_days'], 'days')} "
                        f"(the synodic period). Each window below was searched for the minimum total delta-v.", body)]
    rows = [["Window", "Depart", "Arrive", "TOF (days)", "C3 (km²/s²)", "Depart dv (km/s)", "Capture dv (km/s)", "Total (km/s)"]]
    for x in data["windows"]:
        rows.append([_month(x["departure_utc"]) + (" *" if x["window_past_its_best"] else ""), _short(x["departure_utc"]),
                     _short(x["arrival_utc"]), num(x["time_of_flight_days"]), num(x["c3_km2_s2"]),
                     num(x["dv_departure_km_s"]), num(x["dv_capture_km_s"]), f"<b>{num(x['dv_total_km_s'])}</b>"])
    story.append(table(rows, [16 * mm, 23 * mm, 23 * mm, 18 * mm, 19 * mm, 23 * mm, 24 * mm, 20 * mm]))
    notes = []
    if any(x["window_past_its_best"] for x in data["windows"]):
        notes.append(f"* This window was already open on {_short(spec.after)} but past its best day; its cost rises with every day of delay.")
    if any(x["departure_at_search_edge"] or x["time_of_flight_at_search_edge"] for x in data["windows"]):
        notes.append("A minimum on the edge of its search range may improve slightly with a wider search.")
    for n in notes:
        story.append(Paragraph(n, small))
    story += [Spacer(1, 6), img(figs["porkchop"], 165),
              Paragraph("Porkchop plot: total delta-v (departure burn plus capture burn) for every departure date and "
                        "time of flight on the search grid. The star marks the refined minimum.", small),
              KeepTogether([Paragraph("Launch period", ParagraphStyle("h3", parent=h2, fontSize=10.5)),
                            img(figs["launch_period"], 165),
                            Paragraph(f"Best total delta-v for each departure date. The shaded band is the launch period "
                                      f"within {lp['tolerance_percent']:g} % of the minimum, resolved to the "
                                      f"{lp['grid_step_days']:g} day search grid.", small)])]

    # Section 2: recommended direct transfer
    story += [PageBreak(), Paragraph(f"2. Direct transfer, {_month(w['departure_utc'])} window", h2)]
    rows = [["Quantity", "Value"],
            ["Departure (UTC)", w["departure_utc"].replace("T", " ")], ["Arrival (UTC)", w["arrival_utc"].replace("T", " ")],
            ["Time of flight", num(w["time_of_flight_days"], "days")],
            ["Trajectory type", f"{w['trajectory_type']} (transfer angle {num(w['transfer_angle_deg'], 'deg')})"],
            ["Departure v-infinity", num(w["vinf_departure_km_s"], "km/s")], ["Launch energy C3", num(w["c3_km2_s2"], "km²/s²")],
            ["Departure burn", num(w["dv_departure_km_s"], "km/s") + f" from a {spec.departure_altitude_km:g} km "
                                                                       f"circular {O} orbit"],
            ["Arrival v-infinity", num(w["vinf_arrival_km_s"], "km/s")],
            ["Capture burn", num(w["dv_capture_km_s"], "km/s") + f" into a {spec.capture_altitude_km:g} km circular {D} orbit"],
            ["Total delta-v", f"<b>{num(w['dv_total_km_s'], 'km/s')}</b>"],
            ["Window minimum C3", num(w["minimum_c3_of_window_km2_s2"], "km²/s²") + " (lowest launch energy, a different day)"]]
    story += [table(rows, [55 * mm, 115 * mm]), Spacer(1, 8), img(figs["direct"], 120),
              Paragraph("Transfer arc drawn by propagating the Lambert solution; planet orbits in the ecliptic plane.", small)]

    # Section 3: alternatives
    if "flybys" in data or "dsm" in data:
        story += [PageBreak(), Paragraph("3. Alternative routes", h2)]
    if "flybys" in data:
        fly = data["flybys"]
        story.append(Paragraph("Gravity-assist sequences, each optimised over departure date and leg times. Flybys are "
                               "powered: any mismatch at a planet is paid for as delta-v, so a flyby cost near zero is "
                               "a free gravity assist.", body))
        rows = [["Route", "Depart", "TOF (days)", "C3 (km²/s²)", "Total dv (km/s)"]]
        for r in fly["ranked"]:
            rows.append([" - ".join(b.capitalize() for b in r["sequence"]), _short(r["encounters"][0]["date_utc"]),
                         num(r["time_of_flight_days"]), num(r["c3_km2_s2"]), num(r["dv_total_km_s"])])
        story.append(table(rows, [62 * mm, 28 * mm, 24 * mm, 26 * mm, 30 * mm]))
        story.append(Paragraph(
            f"Departures searched: {_short(spec.flybys.earliest_departure)} to {_short(spec.flybys.latest_departure)}. "
            f"A direct row here comes from the same optimiser over that whole span, so it can differ from Section 1, "
            f"which searches each launch window on its own.", small))
        if fly.get("skipped"):
            story.append(Paragraph("Not evaluated: " + "; ".join(f"{'-'.join(s['sequence'])} ({s['reason']})"
                                                                 for s in fly["skipped"]), small))
        if "flyby" in figs:
            story += [Spacer(1, 8), img(figs["flyby"], 110)]
    if "dsm" in data:
        d = data["dsm"]
        if "flybys" in data:
            story.append(PageBreak())
        story += [Paragraph("Route with deep-space manoeuvres", ParagraphStyle("h3b", parent=h2, fontSize=10.5)),
                  Paragraph(f"{' - '.join(b.capitalize() for b in d['sequence'])}, unpowered flybys with one burn allowed "
                            f"in deep space on each leg: total {num(d['dv_total_km_s'], 'km/s')}, of which "
                            f"{num(d['dv_deep_space_total_km_s'], 'km/s')} in deep space; C3 {num(d['c3_km2_s2'], 'km²/s²')}, "
                            f"time of flight {num(d['time_of_flight_days'], 'days')}.", body)]
        rows = [["Event", "Date", "v-infinity (km/s)", "Burn (km/s)", "Flyby periapsis altitude"]]
        for e in d["encounters"]:
            rows.append([f"{e['body'].capitalize()} {e['role']}", _short(e["date_utc"]), num(e["vinf_km_s"]),
                         num(e["dv_km_s"]), num(e.get("periapsis_altitude_km"), "km") if "periapsis_altitude_km" in e else "-"])
        for m in d["deep_space_manoeuvres"]:
            rows.append([f"Deep-space burn, leg {m['leg']}", _short(m["date_utc"]), "-", num(m["dv_km_s"]), "-"])
        story.append(table(rows, [45 * mm, 28 * mm, 30 * mm, 25 * mm, 42 * mm]))
        if "dsm" in figs:
            story += [Spacer(1, 8), img(figs["dsm"], 110)]

    # Section 4: comparison and budget
    n = 4 if ("flybys" in data or "dsm" in data) else 3
    story += [PageBreak(), Paragraph(f"{n}. Route comparison" + (" and spacecraft budget" if spec.spacecraft else ""), h2)]
    head = ["Route", "TOF (days)", "C3 (km²/s²)", "Total dv (km/s)"]
    if spec.spacecraft:
        head += ["Spacecraft burns (km/s)", "Budget"]
    rows = [head]
    for r in routes:
        row = [("<b>%s</b>" % r["name"]) if r is rec else r["name"], num(r["time_of_flight_days"]),
               num(r["c3_km2_s2"]), num(r["dv_total_km_s"])]
        if spec.spacecraft:
            b = r["budget"]
            row += [f"{num(b['required_km_s'])} (+{b['margin_percent']:g} % = {num(b['required_with_margin_km_s'])})",
                    ("feasible, spare " if b["feasible"] else "short by ") + num(abs(b["surplus_km_s"]), "km/s")]
        rows.append(row)
    widths = [52 * mm, 20 * mm, 22 * mm, 24 * mm] + ([30 * mm, 26 * mm] if spec.spacecraft else [])
    story.append(table(rows, widths))
    if spec.spacecraft:
        sc = spec.spacecraft
        b = rec["budget"]
        story += [Spacer(1, 6), Paragraph(
            f"Spacecraft: {num(sc.dry_mass_kg, 'kg')} dry, {num(sc.propellant_kg, 'kg')} propellant, Isp {num(sc.isp_s, 's')} "
            f"(exhaust velocity {num(b['exhaust_velocity_km_s'], 'km/s')}), single stage, {sc.margin_percent:g} % delta-v margin. "
            + ("The launch vehicle provides the departure (C3). " if not sc.performs_departure_burn else "")
            + "Burns on the recommended route:", body)]
        rows = [["Burn", "delta-v (km/s)"]] + [[k, num(v)] for k, v in b["maneuvers_km_s"].items()]
        rows += [["Total with margin", f"<b>{num(b['required_with_margin_km_s'])}</b>"],
                 ["Available from propellant load", num(b["available_km_s"])],
                 ["Propellant needed", num(b["propellant_needed_kg"], "kg") + f" of {num(b['propellant_available_kg'], 'kg')}"]]
        story.append(table(rows, [100 * mm, 50 * mm]))

    # Method, verification, limits
    story += [PageBreak(), Paragraph(f"{n + 1}. Method, verification and limits", h2),
              Paragraph("All trajectories were computed with pykep 3 (ESA Advanced Concepts Team): Lambert arcs for transfers, "
                        f"pygmo optimisers for gravity-assist and deep-space-manoeuvre routes, the {spec.ephemeris} planetary "
                        "ephemeris, and the Tsiolkovsky rocket equation for budgets. Numbers are quoted to four significant "
                        "figures. The tools are checked against published reference cases by the project's automated test suite, "
                        "rerun before every release; the results below are from that suite, not from this study:", body),
              table([["Check", "Reference", "Result"]] + [list(r) for r in VERIFICATION], [42 * mm, 88 * mm, 40 * mm]),
              Spacer(1, 8), Paragraph("Limits of this study", ParagraphStyle("h3c", parent=h2, fontSize=10.5))]
    for line in LIMITS:
        story.append(Paragraph("• " + line, body))
    story += [Spacer(1, 6), Paragraph(f"Raw tool outputs for every number in this report: {path.with_suffix('.json').name}. "
                                      f"Model: {data['model']}", small)]

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(muted)
        canvas.drawString(18 * mm, 10 * mm, f"{spec.title} · preliminary design study · not for flight operations")
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm,
                            bottomMargin=18 * mm, title=spec.title, author="Mission Control")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def build(spec_path: str | Path, outdir: str | Path | None = None, log=print) -> Path:
    spec_path = Path(spec_path)
    spec = load_spec(spec_path)
    outdir = Path(outdir) if outdir else spec_path.parent / "out"
    figdir = outdir / f"{spec_path.stem}_figures"
    figdir.mkdir(parents=True, exist_ok=True)
    study = run_study(spec, log)
    figs = make_figures(study, figdir)
    pdf = outdir / f"{spec_path.stem}.pdf"
    pdf.with_suffix(".json").write_text(json.dumps(study.data, indent=1, allow_nan=False), encoding="utf-8")
    write_pdf(study, figs, pdf)
    log(f"wrote {pdf}")
    return pdf


def main() -> None:
    ap = argparse.ArgumentParser(description="Build a mission feasibility study PDF from a TOML spec.")
    ap.add_argument("spec", nargs="+", help="study spec file(s), e.g. studies/mars-2028.toml")
    ap.add_argument("--out", help="output folder (default: <spec folder>/out)")
    args = ap.parse_args()
    # Tool results and progress stream to the 3D view when the bridge is running (pixi run bridge);
    # set MISSION_CONTROL_BRIDGE=off to build quietly.
    from mcp_server.push import flush, publish_chat

    for s in args.spec:
        def log(msg: str, _name=Path(s).stem) -> None:
            print(msg, flush=True)
            publish_chat(f"study: {_name}", msg)
        build(s, args.out, log)
    flush()


if __name__ == "__main__":
    main()
