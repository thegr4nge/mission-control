"""The study PDF: the answer first, then the recommended route, the alternatives, the launch windows,
and the method. Every number is a tool result formatted by reports.style.sf4 (four significant figures)."""

from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

from physics.references import VERIFICATION
from reports.style import ACCENT, BAD, GRID, INK, MUTED, OK, month, sf4, short_date, whole


LIMITS = [
    "Patched conics: Sun-centred Lambert arcs between planets treated as points; impulsive burns.",
    "Departure and capture are single impulsive burns at periapsis, from a circular parking orbit and into the "
    "stated capture orbit; plane changes at the planets and launch-site declination limits are not modelled.",
    "Launch vehicle performance is not modelled: the launcher must deliver the quoted C3.",
    "Gravity-assist and deep-space-manoeuvre routes come from a stochastic optimiser: best found, not proven optimal.",
    "No navigation, finite-burn, gravity-loss or operations margins beyond the stated delta-v margin.",
    "Suitable for concept studies, proposals and trade-offs; not for flight operations.",
]

def capture_orbit_text(spec) -> str:
    D = spec.destination.capitalize()
    if spec.capture_apoapsis_altitude_km and spec.capture_apoapsis_altitude_km > spec.capture_altitude_km:
        return (f"a {whole(spec.capture_altitude_km, 'km')} by {whole(spec.capture_apoapsis_altitude_km, 'km')} "
                f"altitude {D} orbit (periapsis by apoapsis)")
    return f"a {whole(spec.capture_altitude_km, 'km')} circular {D} orbit"


CRITERION = {
    "spacecraft_dv": "feasible routes first, then the least delta-v the spacecraft itself must supply",
    "total_dv": "feasible routes first, then the least total delta-v (launch plus spacecraft)",
    "c3": "feasible routes first, then the lowest launch energy",
}


def write_pdf(study, figs: dict[str, Path], path: Path) -> None:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import (CondPageBreak, Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate,
                                    Spacer, Table, TableStyle)

    from reports.study import _deref

    spec, data = study.spec, study.data
    ink, muted, grid, accent = (colors.HexColor(c) for c in (INK, MUTED, GRID, ACCENT))
    ok, bad = colors.HexColor(OK), colors.HexColor(BAD)
    ss = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=ss["BodyText"], fontName="Helvetica", fontSize=9.5, leading=13.5,
                          textColor=ink, spaceAfter=5)
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=10.5, textColor=muted)
    h1 = ParagraphStyle("h1", parent=body, fontName="Helvetica-Bold", fontSize=19, leading=23, spaceAfter=3)
    h2 = ParagraphStyle("h2", parent=body, fontName="Helvetica-Bold", fontSize=12.5, leading=16, spaceBefore=8,
                        spaceAfter=6)
    h3 = ParagraphStyle("h3", parent=h2, fontSize=10.5, spaceBefore=6, spaceAfter=4)
    cell = ParagraphStyle("cell", parent=body, fontSize=8.5, leading=11, spaceAfter=0)
    cellb = ParagraphStyle("cellb", parent=cell, fontName="Helvetica-Bold")
    big = ParagraphStyle("big", parent=body, fontName="Helvetica-Bold", fontSize=15, leading=18, spaceAfter=0)
    kick = ParagraphStyle("kick", parent=small, textColor=accent, fontName="Helvetica-Bold")

    def table(rows, widths, header=True, zebra=True):
        t = Table([[c if not isinstance(c, str) else Paragraph(c, cellb if (header and r == 0) else cell)
                    for c in row] for r, row in enumerate(rows)], colWidths=widths, repeatRows=1 if header else 0)
        st = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.4, grid),
              ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
        if header:
            st.append(("LINEBELOW", (0, 0), (-1, 0), 0.9, ink))
        if zebra:
            st.append(("ROWBACKGROUNDS", (0, 1 if header else 0), (-1, -1), [colors.white, colors.HexColor("#f4f6f9")]))
        t.setStyle(TableStyle(st))
        return t

    def img(p: Path, width_mm: float):
        w, h = ImageReader(str(p)).getSize()
        return Image(str(p), width=width_mm * mm, height=width_mm * mm * h / w)

    def pill(text, good):
        c = OK if good else BAD
        return f'<font color="{c}"><b>{text}</b></font>'

    O, D = spec.origin.capitalize(), spec.destination.capitalize()
    routes = data["routes"]
    rec_i = data["recommended_route_index"]
    rec = routes[rec_i]
    rec_route = _deref(data, rec["ref"])
    if rec["kind"] == "direct":
        dep, arr = rec_route["departure_utc"], rec_route["arrival_utc"]
    else:
        dep, arr = rec_route["encounters"][0]["date_utc"], rec_route["encounters"][-1]["date_utc"]
    sc = spec.spacecraft
    b = rec.get("budget")
    story: list = []

    # ------------------------------------------------------------------ page 1: the answer
    story += [Paragraph("MISSION CONTROL · PRELIMINARY MISSION DESIGN STUDY", kick),
              Paragraph(escape(spec.title), h1),
              Paragraph(f"Prepared for {escape(spec.prepared_for)} · issued {data['generated_utc'][:10]} · "
                        f"computed with pykep (ESA Advanced Concepts Team)", small),
              Spacer(1, 6), Paragraph(f"<b>Goal.</b> {escape(spec.goal)}", body)]

    tiles = [[Paragraph("Recommended route", small), Paragraph("Launch", small), Paragraph("Arrive", small),
              Paragraph("Time of flight", small)],
             [Paragraph(escape(rec["name"]), cellb), Paragraph(short_date(dep), big), Paragraph(short_date(arr), big),
              Paragraph(sf4(rec["time_of_flight_days"], "days"), big)]]
    t = Table(tiles, colWidths=[52 * mm, 38 * mm, 38 * mm, 46 * mm])
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1.0, ink), ("LINEABOVE", (0, 1), (-1, 1), 0, colors.white),
                           ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 7),
                           ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f4f6f9"))]))
    story += [Spacer(1, 4), t]

    cost = [["Paid by", "Requirement", "Value"],
            ["Launch vehicle", "Launch energy C3", f"<b>{sf4(rec['c3_km2_s2'], 'km²/s²')}</b>"]]
    if b:
        verdict = pill("FEASIBLE", True) if b["feasible"] else pill("NOT FEASIBLE", False)
        spare = b["surplus_km_s"]
        cost.append(["Spacecraft", f"Its own burns, with {b['margin_percent']:g} % margin",
                     f"<b>{sf4(b['required_with_margin_km_s'], 'km/s')}</b> of {sf4(b['available_km_s'], 'km/s')} "
                     f"available: {verdict}, {'spare' if b['feasible'] else 'short by'} {sf4(abs(spare), 'km/s')}"])
    cost.append(["Whole mission", f"Total delta-v from a {whole(spec.departure_altitude_km, 'km')} parking orbit",
                 sf4(rec["dv_total_km_s"], "km/s")])
    story += [Spacer(1, 6), table(cost, [32 * mm, 62 * mm, 80 * mm])]

    lines = []
    if b and not b["feasible"]:
        extra = b["propellant_needed_kg"] - b["propellant_available_kg"]
        lines.append(f"<b>To close the gap</b> on this route: {sf4(b['propellant_needed_kg'], 'kg')} of propellant is "
                     f"needed against {whole(sc.propellant_kg, 'kg')} loaded, so add {sf4(extra, 'kg')}, or lower the "
                     f"dry mass, or use a higher-Isp engine.")
        if data.get("any_feasible") is False:
            lines.append("No route examined closes the budget with this spacecraft.")
    elif b and b["feasible"] and b["surplus_km_s"] < 0.05 * b["required_with_margin_km_s"]:
        lines.append(f"The margin is thin: {sf4(b['surplus_km_s'], 'km/s')} spare beyond the "
                     f"{b['margin_percent']:g} % allowance.")
    alts = [r for r in routes if r is not rec]
    if alts:
        lines.append("Also examined: " + "; ".join(
            f"{escape(r['name'])}, {sf4(r['dv_total_km_s'], 'km/s')} total over {sf4(r['time_of_flight_days'], 'days')}"
            + (f" ({'feasible' if r['budget']['feasible'] else 'not feasible'})" if "budget" in r else "")
            for r in alts) + ".")
    lines.append(f"Chosen by: {CRITERION[data['recommend_by']]}.")
    story += [Spacer(1, 4)] + [Paragraph(x, body) for x in lines]
    story += [img(figs[f"route{rec_i}"], 112)]

    # ------------------------------------------------------------------ 1. recommended route
    story += [PageBreak(), Paragraph(f"1. Recommended route: {escape(rec['name'])}", h2)]
    if rec["kind"] == "direct":
        w = rec_route
        rows = [["Event or quantity", "Value"],
                ["Departure (UTC)", w["departure_utc"].replace("T", " ")],
                ["Arrival (UTC)", w["arrival_utc"].replace("T", " ")],
                ["Time of flight", sf4(w["time_of_flight_days"], "days")],
                ["Trajectory type", f"{w['trajectory_type']} (transfer angle {sf4(w['transfer_angle_deg'], 'deg')})"],
                ["Departure v-infinity / C3", f"{sf4(w['vinf_departure_km_s'], 'km/s')} / {sf4(w['c3_km2_s2'], 'km²/s²')}"],
                ["Departure burn", f"{sf4(w['dv_departure_km_s'], 'km/s')} from a {whole(spec.departure_altitude_km, 'km')} "
                                   f"circular {O} orbit"],
                ["Arrival v-infinity", sf4(w["vinf_arrival_km_s"], "km/s")],
                ["Capture burn", f"{sf4(w['dv_capture_km_s'], 'km/s')} into {capture_orbit_text(spec)}"],
                *([["Launch asymptote (DLA, RLA)", f"{sf4(w['launch_asymptote_declination_deg'], 'deg')}, "
                                                   f"{sf4(w['launch_asymptote_right_ascension_deg'], 'deg')} "
                                                   "(Earth mean equator J2000)"]]
                  if "launch_asymptote_declination_deg" in w else []),
                ["Total delta-v", f"<b>{sf4(w['dv_total_km_s'], 'km/s')}</b>"]]
        story.append(table(rows, [55 * mm, 119 * mm]))
    else:
        rows = [["Event", "Date (UTC)", "v-infinity (km/s)", "Burn (km/s)", "Flyby altitude"]]
        for e in rec_route["encounters"]:
            vinf = e.get("vinf_km_s", e.get("vinf_out_km_s") if e["role"] == "departure" else e.get("vinf_in_km_s"))
            rows.append([f"{e['body'].capitalize()} {e['role']}", e["date_utc"].replace("T", " "), sf4(vinf),
                         sf4(e["dv_km_s"]), sf4(e["periapsis_altitude_km"], "km") if "periapsis_altitude_km" in e else "-"])
        for m in rec_route.get("deep_space_manoeuvres", []):
            rows.append([f"Deep-space burn, leg {m['leg']}", m["date_utc"].replace("T", " "), "-", sf4(m["dv_km_s"]), "-"])
        story.append(table(rows, [48 * mm, 36 * mm, 30 * mm, 26 * mm, 34 * mm]))
        story.append(Paragraph(
            "Flyby burns are zero for a free gravity assist." if rec["kind"] == "dsm" else
            "Flybys are powered: a mismatch at a planet is paid for as delta-v, so a flyby burn near zero is a free "
            "gravity assist.", small))
    if b:
        rows = [["Spacecraft burn", "delta-v (km/s)"]] + [[k, sf4(v)] for k, v in b["maneuvers_km_s"].items()]
        rows += [[f"Total with {b['margin_percent']:g} % margin", f"<b>{sf4(b['required_with_margin_km_s'])}</b>"],
                 ["Available from the propellant load", sf4(b["available_km_s"])],
                 ["Propellant needed (with margin)", f"{sf4(b['propellant_needed_kg'], 'kg')} of "
                                                     f"{whole(b['propellant_available_kg'], 'kg')} loaded"]]
        story += [Paragraph("Spacecraft budget", h3),
                  Paragraph(f"{whole(sc.dry_mass_kg, 'kg')} dry, {whole(sc.propellant_kg, 'kg')} propellant, Isp "
                            f"{whole(sc.isp_s, 's')} (exhaust velocity {sf4(b['exhaust_velocity_km_s'], 'km/s')}), single "
                            "stage. " + ("The launch vehicle provides the departure (C3)."
                                         if not sc.performs_departure_burn else "The spacecraft also makes the departure burn."),
                            body),
                  table(rows, [110 * mm, 64 * mm])]

    # ------------------------------------------------------------------ 2. alternatives
    if len(routes) > 1 or "flybys" in data:
        story += [PageBreak(), Paragraph("2. Routes compared", h2)]
        head = ["Route", "Launch", "TOF (days)", "C3 (km²/s²)", "Total dv (km/s)"] + (["Spacecraft"] if sc else [])
        rows = [head]
        for k, r in enumerate(routes):
            route = _deref(data, r["ref"])
            launch = route["departure_utc"] if r["kind"] == "direct" else route["encounters"][0]["date_utc"]
            name = f"<b>{escape(r['name'])}</b> (recommended)" if k == rec_i else escape(r["name"])
            row = [name, month(launch), sf4(r["time_of_flight_days"]), sf4(r["c3_km2_s2"]), sf4(r["dv_total_km_s"])]
            if sc:
                rb = r["budget"]
                row.append(f"{sf4(rb['required_with_margin_km_s'])} km/s: "
                           + (pill("feasible", True) if rb["feasible"] else pill(f"short {sf4(abs(rb['surplus_km_s']))}", False)))
            rows.append(row)
        story.append(table(rows, [52 * mm, 20 * mm, 19 * mm, 22 * mm, 24 * mm] + ([37 * mm] if sc else [])))
        if "flybys" in data:
            fly = data["flybys"]
            rows = [["Gravity-assist sequence", "Launch", "TOF (days)", "C3 (km²/s²)", "Total dv (km/s)"]]
            for r in fly["ranked"]:
                rows.append([" - ".join(x.capitalize() for x in r["sequence"]), short_date(r["encounters"][0]["date_utc"]),
                             sf4(r["time_of_flight_days"]), sf4(r["c3_km2_s2"]), sf4(r["dv_total_km_s"])])
            story += [Paragraph("Every gravity-assist sequence tried", h3),
                      table(rows, [62 * mm, 28 * mm, 24 * mm, 26 * mm, 34 * mm]),
                      Paragraph(f"Launch dates searched {short_date(spec.flybys.earliest_departure)} to "
                                f"{short_date(spec.flybys.latest_departure)}. A direct row here is optimised over that "
                                "whole span, so it can differ from the per-window search in Section 3.", small)]
            if fly.get("skipped"):
                story.append(Paragraph("Not evaluated: " + "; ".join(
                    f"{'-'.join(s['sequence'])} ({escape(s['reason'])})" for s in fly["skipped"]), small))
        others = [k for k in range(len(routes)) if k != rec_i]
        pics = [img(figs[f"route{k}"], 84) for k in others]
        for k in range(0, len(pics), 2):
            row = pics[k:k + 2] + ([""] if len(pics[k:k + 2]) == 1 else [])
            story += [Spacer(1, 6), Table([row], colWidths=[87 * mm, 87 * mm])]

    # ------------------------------------------------------------------ 3. launch windows
    n = 3 if (len(routes) > 1 or "flybys" in data) else 2
    wi = data["best_direct_index"]
    w = data["windows"][wi]
    lp = w["launch_period"]
    story += [PageBreak(), Paragraph(f"{n}. Direct launch windows", h2),
              Paragraph(f"Launch opportunities from {O} to {D} recur every "
                        f"{sf4(data['opportunities']['synodic_period_days'], 'days')} (the synodic period). Each window was "
                        "searched for the minimum total delta-v.", body)]
    rows = [["Window", "Launch", "Arrive", "TOF (days)", "C3 (km²/s²)", "Depart dv", "Capture dv", "Total (km/s)"]]
    for x in data["windows"]:
        rows.append([month(x["departure_utc"]) + (" *" if x["window_past_its_best"] else ""), short_date(x["departure_utc"]),
                     short_date(x["arrival_utc"]), sf4(x["time_of_flight_days"]), sf4(x["c3_km2_s2"]),
                     sf4(x["dv_departure_km_s"]), sf4(x["dv_capture_km_s"]), f"<b>{sf4(x['dv_total_km_s'])}</b>"])
    story.append(table(rows, [20 * mm, 23 * mm, 23 * mm, 18 * mm, 20 * mm, 21 * mm, 23 * mm, 22 * mm]))
    if any(x["window_past_its_best"] for x in data["windows"]):
        story.append(Paragraph(f"* Already open on {short_date(spec.after)} but past its best day; its cost rises with "
                               "every day of delay.", small))
    if data.get("windows_merged"):
        story.append(Paragraph("Merged into a cheaper neighbouring window (no separate total-delta-v minimum): "
                               + ", ".join(short_date(d) for d in data["windows_merged"]) + ".", small))
    if lp["narrower_than_grid"]:
        period = (f"Within {lp['tolerance_percent']:g} % of the minimum the launch period is shorter than the "
                  f"{lp['grid_step_days']:g} day search grid.")
    else:
        period = (f"Within {lp['tolerance_percent']:g} % of the minimum, a direct launch can leave from "
                  f"{short_date(lp['opens_utc'])} to {short_date(lp['closes_utc'])}: a launch period of "
                  f"{lp['length_days']:g} days" + (" (at least; it runs to the edge of the search)"
                                                   if lp["runs_into_search_edge"] else "") + ".")
    story += [Spacer(1, 6), img(figs["porkchop"], 168),
              Paragraph("Porkchop plot: total delta-v (departure burn plus capture burn) for every launch date and time of "
                        "flight on the search grid. The star marks the refined minimum.", small),
              KeepTogether([Paragraph("Launch period", h3), Paragraph(period, body), img(figs["launch_period"], 168)])]

    # ------------------------------------------------------------------ method
    story += [CondPageBreak(90 * mm), Paragraph(f"{n + 1}. Method, verification and limits", h2),
              Paragraph("Trajectories were computed with pykep 3 (ESA Advanced Concepts Team): Lambert arcs for transfers, "
                        f"pygmo optimisers for gravity-assist and deep-space-manoeuvre routes, the {spec.ephemeris} planetary "
                        "ephemeris, and the Tsiolkovsky rocket equation for budgets. Numbers are quoted to four significant "
                        "figures. The project's automated tests check the tools against these published cases:", body),
              table([["Check", "Reference", "Result"]] + [list(r) for r in VERIFICATION], [42 * mm, 90 * mm, 42 * mm]),
              Paragraph("Limits of this study", h3)]
    story += [Paragraph("• " + line, body) for line in LIMITS]
    story += [Spacer(1, 4), Paragraph(f"Every number above is in {path.with_suffix('.json').name}, as the tools "
                                      f"returned it. Model: {escape(data['model'])}", small)]

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(accent)
        canvas.rect(0, A4[1] - 4 * mm, A4[0], 4 * mm, stroke=0, fill=1)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(muted)
        canvas.drawString(18 * mm, 10 * mm, f"Mission Control · {spec.title} · preliminary design, not for flight operations")
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm,
                            bottomMargin=18 * mm, title=spec.title, author="Mission Control")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
