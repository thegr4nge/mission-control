"""Figures for the PDF study, in the same palette and colour map as the web app (web/palette.json).

Every curve and point is drawn from tool results: window-search grids, pykep Lambert arcs and
Kepler-propagated coasts, planet ephemerides."""

from __future__ import annotations

import datetime as dt
import math
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from physics.bodies import PLANETS, to_mjd2000  # noqa: E402
from physics.visual import planet_orbits, planet_position_au  # noqa: E402
from reports.style import CMAP, GRID, INK, LEGS, PLANET, month, sf4  # noqa: E402

MJD2000_EPOCH = dt.datetime(2000, 1, 1)
plt.rcParams.update({"font.family": "DejaVu Sans", "axes.titleweight": "bold"})


def _dates(mjd) -> list[dt.datetime]:
    return [MJD2000_EPOCH + dt.timedelta(days=float(d)) for d in np.atleast_1d(mjd)]


def _style(ax):
    ax.tick_params(colors=INK, labelsize=8)
    for s in ax.spines.values():
        s.set_color(GRID)
    ax.grid(color=GRID, lw=0.5)


def _grid(search):
    return np.array([[v if v is not None and math.isfinite(v) else np.nan for v in row] for row in search.grid_values])


def porkchop_figure(search, path: Path, title: str) -> None:
    """Total delta-v over departure date and time of flight, cropped to the useful band."""
    deps, tofs, z = np.array(search.grid_departures), np.array(search.grid_tofs), _grid(search).T
    best = search.best.dv_total_km_s
    top = best * 1.6
    # crop the time-of-flight axis to rows that have any value under the top contour
    rows = np.where(np.nanmin(np.where(np.isnan(z), np.inf, z), axis=1) <= top)[0]
    if len(rows):
        lo, hi = max(rows[0] - 2, 0), min(rows[-1] + 3, len(tofs))
        tofs, z = tofs[lo:hi], z[lo:hi]
    fig, ax = plt.subplots(figsize=(7.0, 4.0), dpi=170)
    x = mdates.date2num(_dates(deps))
    levels = np.linspace(best, top, 13)
    cmap = matplotlib.colormaps[CMAP].with_extremes(over="#eef1f5")  # above the top contour: a pale wash
    cf = ax.contourf(x, tofs, z, levels=levels, cmap=cmap, extend="max")
    cs = ax.contour(x, tofs, z, levels=levels[::3], colors="white", linewidths=0.5, alpha=0.8)
    ax.clabel(cs, fmt=lambda v: f"{v:.2f}", fontsize=6, inline_spacing=2)
    ax.plot(mdates.date2num(_dates(search.best.depart_mjd2000)), search.best.tof_days, marker="*", ms=13,
            color="white", mec=INK, mew=0.8, ls="none", label=f"minimum {sf4(best, 'km/s')}")
    ax.xaxis.set_major_locator(mdates.MonthLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%b\n%Y"))
    ax.set_xlabel("Departure date (UTC)", fontsize=8, color=INK)
    ax.set_ylabel("Time of flight (days)", fontsize=8, color=INK)
    ax.set_title(title, fontsize=9, color=INK, loc="left")
    cb = fig.colorbar(cf, ax=ax, pad=0.02)
    cb.set_label("Total delta-v (km/s)", fontsize=8, color=INK)
    cb.ax.tick_params(labelsize=7)
    ax.legend(fontsize=7, loc="upper right", framealpha=0.9)
    _style(ax)
    ax.grid(False)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def launch_period_figure(search, period: dict, path: Path) -> None:
    deps = np.array(search.grid_departures)
    row_best = np.nanmin(np.where(np.isnan(_grid(search)), np.inf, _grid(search)), axis=1)
    fig, ax = plt.subplots(figsize=(7.0, 2.4), dpi=170)
    ax.plot(_dates(deps), np.where(np.isfinite(row_best), row_best, np.nan), color=INK, lw=1.4)
    ax.axhline(period["dv_limit_km_s"], color=LEGS[1], lw=0.9, ls="--",
               label=f"minimum + {period['tolerance_percent']:g} % = {sf4(period['dv_limit_km_s'], 'km/s')}")
    ax.axvspan(_dates(to_mjd2000(period["opens_utc"]))[0], _dates(to_mjd2000(period["closes_utc"]))[0],
               color=LEGS[0], alpha=0.15, label=f"launch period, {period['length_days']:g} days")
    finite = row_best[np.isfinite(row_best)]
    ax.set_ylim(finite.min() * 0.97, min(finite.max(), finite.min() * 1.8))
    ax.xaxis.set_major_locator(mdates.MonthLocator())
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%b\n%Y"))
    ax.set_ylabel("Best total delta-v (km/s)", fontsize=8, color=INK)
    ax.legend(fontsize=7, loc="upper center", framealpha=0.9)
    _style(ax)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def route_events(legs: list[dict], route: dict[str, Any] | None, kind: str) -> list[dict]:
    """Markers for a route figure: launch, flybys, deep-space burns and arrival, labelled from tool results."""
    enc = (route or {}).get("encounters") or []
    dsms = {m["leg"]: m for m in (route or {}).get("deep_space_manoeuvres", [])}
    out = []
    for i, leg in enumerate(legs):
        e = enc[i] if i < len(enc) else {}
        if i == 0:
            out.append({"kind": "launch", "body": leg["from"], "t": leg["depart_mjd2000"], "pos": leg["points_au"][0],
                        "label": f"Launch {short_date_mjd(leg['depart_mjd2000'])}"})
        else:
            peri = e.get("periapsis_altitude_km")
            out.append({"kind": "flyby", "body": leg["from"], "t": leg["depart_mjd2000"], "pos": leg["points_au"][0],
                        "label": f"{leg['from'].capitalize()} flyby {short_date_mjd(leg['depart_mjd2000'])}"
                                 + (f"\n{sf4(peri, 'km')} altitude" if peri is not None else "")})
        m = dsms.get(i + 1)
        if "dsm_index" in leg and m and m["dv_km_s"] >= 1e-3:
            out.append({"kind": "dsm", "t": leg["dsm_mjd2000"], "pos": leg["points_au"][leg["dsm_index"]],
                        "label": f"Burn {sf4(m['dv_km_s'], 'km/s')}"})
    last = legs[-1]
    out.append({"kind": "arrival", "body": last["to"], "t": last["arrive_mjd2000"], "pos": last["points_au"][-1],
                "label": f"Arrive {last['to'].capitalize()} {short_date_mjd(last['arrive_mjd2000'])}"})
    return out


def short_date_mjd(mjd: float) -> str:
    return (MJD2000_EPOCH + dt.timedelta(days=float(mjd))).strftime("%d %b %Y")


def _orbit_radius(name: str) -> float:
    pts = np.array(planet_orbits(names=[name])[name])
    return float(np.hypot(pts[:, 0], pts[:, 1]).mean())


def route_figure(legs: list[dict], events: list[dict], path: Path, title: str, ephemeris: str,
                 size_in: float = 5.6) -> None:
    """Top-down ecliptic view of a route with its events marked."""
    reach = max(max(math.hypot(p[0], p[1]) for p in leg["points_au"]) for leg in legs)
    names = [n for n in PLANETS if _orbit_radius(n) <= reach * 1.15]
    for ev in events:
        if ev.get("body") and ev["body"] not in names:
            names.append(ev["body"])
    fig, ax = plt.subplots(figsize=(size_in, size_in), dpi=170)
    for n, pts in planet_orbits(legs[0]["depart_mjd2000"], names=names).items():
        a = np.array(pts)
        ax.plot(a[:, 0], a[:, 1], color=PLANET[n], lw=0.7, alpha=0.45)
        ax.annotate(n.capitalize(), (a[0, 0], a[0, 1]), fontsize=6, color=PLANET[n], alpha=0.9)
    ax.plot(0, 0, marker="o", ms=8, color="#f5b041", mec="#b9770e")
    for i, leg in enumerate(legs):
        a = np.array(leg["points_au"])
        ax.plot(a[:, 0], a[:, 1], color=LEGS[i % len(LEGS)], lw=1.8,
                label=f"{leg['from'].capitalize()} to {leg['to'].capitalize()}")
    style = {"launch": ("o", 7), "flyby": ("D", 6), "dsm": ("^", 7), "arrival": ("s", 7)}
    for k, ev in enumerate(events):
        m, ms = style[ev["kind"]]
        colour = PLANET.get(ev.get("body"), INK) if ev["kind"] != "dsm" else INK
        if ev.get("body") and ev["kind"] != "dsm":
            p = planet_position_au(ev["body"], ev["t"], ephemeris)
        else:
            p = ev["pos"]
        ax.plot(p[0], p[1], marker=m, ms=ms, color=colour, mec="white", mew=0.9, ls="none", zorder=5)
        dx, dy = (8, 8) if k % 2 == 0 else (8, -16)
        ax.annotate(ev["label"], (p[0], p[1]), textcoords="offset points", xytext=(dx, dy), fontsize=6.5, color=INK,
                    bbox={"boxstyle": "round,pad=0.2", "fc": "white", "ec": GRID, "alpha": 0.85}, zorder=6)
    lim = reach * 1.22
    ax.set_xlim(-lim, lim)
    ax.set_ylim(-lim, lim)
    ax.set_aspect("equal")
    ax.set_xlabel("x (AU, ecliptic J2000)", fontsize=8, color=INK)
    ax.set_ylabel("y (AU)", fontsize=8, color=INK)
    ax.set_title(title, fontsize=9, color=INK, loc="left")
    ax.legend(fontsize=6.5, loc="lower left", framealpha=0.9)
    _style(ax)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def make_figures(study, outdir: Path) -> dict[str, Path]:
    """porkchop, launch_period, and one route figure per study route (route0, route1, ...)."""
    from reports.study import _deref, route_geometry  # late import: study imports this module

    spec, data = study.spec, study.data
    figs: dict[str, Path] = {}
    i = data["best_direct_index"]
    w, s = data["windows"][i], study.searches[i]
    figs["porkchop"] = outdir / "porkchop.png"
    porkchop_figure(s, figs["porkchop"], f"{spec.origin.capitalize()} to {spec.destination.capitalize()}: "
                                         f"total delta-v, {month(w['departure_utc'])} window")
    figs["launch_period"] = outdir / "launch_period.png"
    launch_period_figure(s, w["launch_period"], figs["launch_period"])
    for k, r in enumerate(data["routes"]):
        legs = route_geometry(study, r)["legs"]
        route = _deref(data, r["ref"])
        events = route_events(legs, route if r["kind"] != "direct" else None, r["kind"])
        figs[f"route{k}"] = outdir / f"route{k}.png"
        route_figure(legs, events, figs[f"route{k}"], r["name"], spec.ephemeris)
    return figs
