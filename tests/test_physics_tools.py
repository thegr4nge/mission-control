"""Propagation, delta-v budget and flyby physics against references."""

import numpy as np
import pytest

from physics.bodies import G0, to_iso, to_mjd2000
from physics.budget import check_budget
from physics.flyby import MgaProblem, candidate_sequences, optimise_sequence
from physics.lambert_check import pct_error
from physics.propagation import propagate
from physics.references import MARINER_10, PROPAGATION_CASES
from physics.transfers import solve_transfer


@pytest.mark.parametrize("case", PROPAGATION_CASES, ids=lambda c: c.name)
def test_propagation_matches_reference(case):
    res = propagate(case.r0_km, case.v0_km_s, case.duration_s, case.central_body)
    assert pct_error(res.r_km, case.r_ref_km) < case.max_pct_error
    assert pct_error(res.v_km_s, case.v_ref_km_s) < case.max_pct_error


def test_propagation_conserves_energy_and_round_trips():
    r0, v0 = (1131.340, -2282.343, 6672.423), (-5.64305, 4.30333, 2.42879)
    out = propagate(r0, v0, 5000.0, "earth")
    back = propagate(out.r_km, out.v_km_s, -5000.0, "earth")
    assert np.allclose(back.r_km, r0, atol=1e-6) and np.allclose(back.v_km_s, v0, atol=1e-9)
    assert out.initial.a_km == pytest.approx(out.final.a_km, rel=1e-10)


def test_budget_rocket_equation():
    """Wet/dry mass ratio e gives dv = Isp g0 exactly (Tsiolkovsky, g0 = 9.80665 m/s^2)."""
    dry = 1000.0
    b = check_budget({"burn": 1.0}, isp_s=300.0, dry_mass_kg=dry, propellant_mass_kg=dry * (np.e - 1.0))
    assert b.available_km_s == pytest.approx(300.0 * G0 / 1e3, rel=1e-12)
    assert G0 == 9.80665
    # Propellant needed for exactly the available dv is the propellant carried.
    exact = check_budget({"burn": b.available_km_s}, 300.0, dry, dry * (np.e - 1.0))
    assert exact.propellant_needed_kg == pytest.approx(dry * (np.e - 1.0), rel=1e-12)
    margin = check_budget({"a": 2.0, "b": 1.0}, 300.0, dry, 100.0, margin_percent=10.0)
    assert margin.required_with_margin_km_s == pytest.approx(3.3) and not margin.feasible


def test_budget_rejects_bad_input():
    with pytest.raises(ValueError):
        check_budget({}, 300.0, 1000.0, 100.0)
    with pytest.raises(ValueError):
        check_budget({"x": 1.0}, -1.0, 1000.0, 100.0)


def test_transfer_rejects_bad_input():
    with pytest.raises(ValueError):
        solve_transfer("earth", "earth", 9000.0, 200.0)
    with pytest.raises(ValueError):
        solve_transfer("earth", "pluto", 9000.0, 200.0)
    with pytest.raises(ValueError):
        solve_transfer("earth", "mars", 9000.0, -5.0)


def test_mariner_10_venus_flyby_is_free_at_flown_dates():
    """Mariner 10 flew Earth - Venus - Mercury ballistically (NASA NSSDCA 1973-085A).

    With launch on its recorded day and the first Mercury encounter at its recorded
    time, the Venus flyby time that best patches the two Lambert legs must be the
    recorded 1974-02-05 17:01 UT, and the patch must be essentially free (an
    unpowered gravity assist). Measured: 1.1e-5 km/s at the recorded time.
    """
    t_launch_day = to_mjd2000(MARINER_10["launch_date"])
    t_venus = to_mjd2000(MARINER_10["venus_flyby_utc"])
    t_mercury = to_mjd2000(MARINER_10["mercury_1_utc"])
    prob = MgaProblem(["earth", "venus", "mercury"], 0.0, 1.0, [(0.0, 1.0), (0.0, 1.0)], arrival_mode="flyby")

    best = None
    for t0 in np.arange(t_launch_day, t_launch_day + 1.0 + 1e-9, 0.05):
        for tv in np.arange(t_venus - 5.0, t_venus + 5.0, 0.02):
            dv = prob.evaluate([t0, tv - t0, t_mercury - tv]).encounters[1].dv_km_s
            if best is None or dv < best[0]:
                best = (dv, tv)
    dv, tv = best
    assert dv < 0.01, f"Venus flyby needs {dv:.4g} km/s"
    assert abs(tv - t_venus) < 0.1, f"best Venus flyby at {to_iso(tv)}"


def test_flyby_optimiser_finds_free_venus_assist():
    """The optimiser alone, given a 4 month window, finds the Venus-assisted route to Mercury
    with a free flyby, and it beats the direct transfer."""
    t0 = to_mjd2000("1973-10-01")
    via_venus = optimise_sequence(["earth", "venus", "mercury"], t0, t0 + 120.0, arrival_mode="flyby")
    direct = optimise_sequence(["earth", "mercury"], t0, t0 + 120.0, arrival_mode="flyby")
    assert via_venus.encounters[1].dv_km_s < 0.01
    assert via_venus.dv_total_km_s < direct.dv_total_km_s


def test_mga_with_no_flyby_equals_lambert_transfer():
    """A two-body sequence must give the same numbers as solve_transfer."""
    prob = MgaProblem(["earth", "mars"], 0.0, 1.0, [(0.0, 1.0)], arrival_mode="capture")
    t0, tof = to_mjd2000("2026-10-31"), 292.0
    seq = prob.evaluate([t0, tof])
    tr = solve_transfer("earth", "mars", t0, tof)
    assert seq.dv_total_km_s == pytest.approx(tr.dv_total_km_s, rel=1e-12)
    assert seq.c3_km2_s2 == pytest.approx(tr.c3_km2_s2, rel=1e-12)


def test_candidate_sequences():
    seqs = candidate_sequences("earth", "mars", ("venus", "earth"), max_flybys=1)
    assert seqs == [("earth", "mars"), ("earth", "venus", "mars")]
    with pytest.raises(ValueError):
        optimise_sequence(["earth", "venus", "venus", "mars"], 0.0, 10.0)


def test_orbital_elements_match_curtis_4_3():
    from physics.references import CURTIS_4_3 as ref
    el = propagate(ref["r_km"], ref["v_km_s"], 0.0, "earth").initial
    assert el.a_km == pytest.approx(ref["a_km"], rel=1e-3)
    assert el.e == pytest.approx(ref["e"], rel=1e-3)
    for key in ("i_deg", "raan_deg", "argp_deg", "true_anomaly_deg"):
        assert getattr(el, key) == pytest.approx(ref[key], rel=1e-3), key
    assert el.period_days * 24.0 == pytest.approx(ref["period_hours"], rel=1e-3)


def test_window_search_flags_an_optimum_on_the_box_edge():
    """2026 Earth-Mars optimum is 31 Oct; a window ending 15 Oct must say its answer is on the edge."""
    from physics.transfers import find_launch_window
    clipped = find_launch_window("earth", "mars", to_mjd2000("2026-09-01"), to_mjd2000("2026-10-15"), 100, 450, "c3")
    assert clipped.departure_at_edge
    full = find_launch_window("earth", "mars", to_mjd2000("2026-09-01"), to_mjd2000("2027-03-01"), 100, 450, "c3")
    assert not full.departure_at_edge and not full.tof_at_edge


def test_hohmann_vis_viva_and_vallado_6_1():
    """Closed form against an independent vis-viva calculation, and against Vallado Example 6-1 (recalled)."""
    import math
    from physics.hohmann import hohmann
    from physics.references import VALLADO_6_1 as ref
    mu, r1, r2 = 398600.4418, ref["r1_km"], ref["r2_km"]
    a = (r1 + r2) / 2
    dv1 = math.sqrt(mu * (2 / r1 - 1 / a)) - math.sqrt(mu / r1)
    dv2 = math.sqrt(mu / r2) - math.sqrt(mu * (2 / r2 - 1 / a))
    h = hohmann(r1, r2, "earth")
    assert h.dv1_km_s == pytest.approx(dv1, rel=1e-6) and h.dv2_km_s == pytest.approx(dv2, rel=1e-6)
    for got, want in ((h.dv1_km_s, ref["dv1_km_s"]), (h.dv2_km_s, ref["dv2_km_s"]),
                      (h.dv_total_km_s, ref["dv_total_km_s"]), (h.tof_s / 3600, ref["tof_hours"])):
        assert got == pytest.approx(want, abs=2e-6)
    down = hohmann(r2, r1, "earth")  # inward transfer costs the same
    assert down.dv_total_km_s == pytest.approx(h.dv_total_km_s, rel=1e-12)
    with pytest.raises(ValueError):
        hohmann(7000.0, 7000.0)
    with pytest.raises(ValueError):
        hohmann(-1.0, 7000.0)
    with pytest.raises(ValueError, match="add the body's radius"):
        hohmann(191.34411, 35781.34857, "earth")  # altitudes passed as radii


def test_dates():
    assert to_mjd2000("2026-10-31T12:00:00Z") == to_mjd2000("2026-10-31T12:00") == 9800.5
    assert to_iso(9800.5 - 0.1 / 86400.0) == "2026-10-31T12:00"  # rounds, does not truncate
    with pytest.raises(ValueError):
        to_mjd2000("31/10/2026")


def test_non_finite_inputs_rejected():
    with pytest.raises(ValueError):
        solve_transfer("earth", "mars", 9800.0, 300.0, departure_alt_km=float("nan"))
    with pytest.raises(ValueError):
        propagate((7000.0, 0.0, 0.0), (0.0, float("nan"), 0.0), 60.0, "earth")
    with pytest.raises(ValueError):
        check_budget({"x": float("inf")}, 300.0, 1000.0, 100.0)


def test_next_launch_opportunities_match_nasa_handbook():
    """NASA/TM-2010-216764 Table 1 optimal C3: 2026 is 9.144 (31 Oct), 2028 is 8.928 (2 Dec)."""
    from physics.transfers import launch_opportunities, synodic_period_days
    from physics.references import NASA_OPTIMA
    scan = launch_opportunities("earth", "mars", to_mjd2000("2026-06-01"), 2)
    opps, synodic = scan.opportunities, scan.synodic_days
    assert not scan.truncated and not any(o.minimum_before_start for o in opps)
    assert synodic == pytest.approx(780.0, rel=2e-3)  # Earth-Mars synodic period, 2.135 years
    assert len(opps) == len(NASA_OPTIMA)
    for opp, (_year, _start, _end, c3, date) in zip(opps, NASA_OPTIMA):
        assert abs(opp.best.c3_km2_s2 - c3) / c3 < 2e-3
        assert abs(opp.best.depart_mjd2000 - to_mjd2000(date)) <= 2.0
        assert opp.search_start_mjd2000 < opp.best.depart_mjd2000 < opp.search_end_mjd2000


def test_next_launch_opportunities_skip_a_window_that_has_closed():
    """From 2026-11-23 the 2026 window (best 31 Oct) has passed; the next is December 2028."""
    from physics.transfers import launch_opportunities
    opps = launch_opportunities("earth", "mars", to_mjd2000("2026-11-23"), 1).opportunities
    assert to_iso(opps[0].best.depart_mjd2000).startswith("2028-12-0")


def test_opportunity_just_past_its_best_day_is_flagged():
    """Earth to Mercury: from 2026-11-15 the window's best day (2026-11-25) lies ahead; from 2026-11-29 it has
    just passed, the window is still the cheapest, and it must be flagged as past its best (review finding)."""
    from physics.transfers import launch_opportunities
    ahead = launch_opportunities("earth", "mercury", to_mjd2000("2026-11-15"), 1).opportunities[0]
    assert to_iso(ahead.best.depart_mjd2000).startswith("2026-11-2") and not ahead.minimum_before_start
    passed = launch_opportunities("earth", "mercury", to_mjd2000("2026-11-29"), 2).opportunities
    assert passed[0].minimum_before_start and passed[0].best.c3_km2_s2 > ahead.best.c3_km2_s2
    assert not passed[1].minimum_before_start and passed[1].best.depart_mjd2000 > to_mjd2000("2027-01-01")


def test_outer_planet_scans_respect_the_ephemeris_range():
    from physics.transfers import launch_opportunities
    # jpl_lp ends in 2050: Earth to Neptune transfers take decades, so the scan is cut short and says so.
    scan = launch_opportunities("earth", "neptune", to_mjd2000("2026-11-23"), 2)
    assert scan.truncated and scan.opportunities
    for o in scan.opportunities:
        assert o.best.arrive_mjd2000 <= 18262.0
    # Jupiter to Saturn on jpl_lp from 2049 cannot fit at all (the shortest flight is about 3.5 years):
    # a clear error naming de440s.
    with pytest.raises(ValueError, match="de440s"):
        launch_opportunities("jupiter", "saturn", to_mjd2000("2049-01-01"), 1)
    # de440s runs to 2150 and handles it.
    far = launch_opportunities("jupiter", "saturn", to_mjd2000("2045-01-01"), 1, ephemeris="de440s")
    assert far.opportunities and far.opportunities[0].best.arrive_mjd2000 <= 54780.0


def _voyager_flybys(shift_saturn_days=0.0):
    from physics.references import VOYAGER_2
    bodies = list(VOYAGER_2)
    t = [to_mjd2000(VOYAGER_2[b] + "T12:00") for b in bodies]
    t[2] += shift_saturn_days
    x = [t[0]] + [t[i + 1] - t[i] for i in range(len(t) - 1)]
    seq = MgaProblem(bodies, 0.0, 1.0, [(0.0, 1.0)] * 4, arrival_mode="flyby").evaluate(x)
    return seq.encounters[1:-1]


def test_voyager_2_grand_tour_flybys_are_nearly_free_on_the_flown_dates():
    """Voyager 2 (NSSDCA 1977-076A) flew Jupiter, Saturn and Uranus as gravity assists. On the recorded
    days (noon UTC assumed), each patched-conic flyby needs under 2 % of its arrival v_inf in powered
    dv: measured 1.6 % at Jupiter, 0.77 % at Saturn, 0.01 % at Uranus. Moving Saturn by 60 days costs
    2.7-11 %, so the check discriminates."""
    flown = _voyager_flybys()
    assert [e.body for e in flown] == ["jupiter", "saturn", "uranus"]
    for e in flown:
        assert e.dv_km_s < 0.02 * e.vinf_in_km_s, (e.body, e.dv_km_s, e.vinf_in_km_s)
    assert flown[2].dv_km_s < 0.01  # Uranus: essentially exact
    shifted = _voyager_flybys(shift_saturn_days=60.0)
    for a, b in zip(flown, shifted):
        assert b.dv_km_s > 5 * a.dv_km_s, (a.body, a.dv_km_s, b.dv_km_s)


def test_optimiser_finds_jupiter_assist_to_saturn():
    """From Voyager's 1977 launch season, Earth-Jupiter-Saturn with a free Jupiter flyby beats the direct
    route (measured 6.700 against 8.118 km/s)."""
    t0, t1 = to_mjd2000("1977-07-01"), to_mjd2000("1977-10-31")
    via = optimise_sequence(["earth", "jupiter", "saturn"], t0, t1, arrival_mode="flyby")
    direct = optimise_sequence(["earth", "saturn"], t0, t1, arrival_mode="flyby")
    assert via.encounters[1].dv_km_s < 0.01 and via.dv_total_km_s < direct.dv_total_km_s - 1.0


def test_default_flyby_candidates_reach_outward():
    from physics.flyby import default_flyby_candidates
    assert "saturn" not in default_flyby_candidates("mars")
    assert set(default_flyby_candidates("neptune")) >= {"jupiter", "saturn", "uranus"}


def test_flyby_optimiser_reports_ephemeris_limits_instead_of_crashing():
    """Earth-Jupiter-Neptune from 2045 cannot arrive before jpl_lp ends in 2050: a clear error, not a
    pykep exception from inside the optimiser."""
    with pytest.raises(ValueError, match="de440s"):
        optimise_sequence(["earth", "jupiter", "neptune"], to_mjd2000("2045-01-01"), to_mjd2000("2045-06-01"),
                          arrival_mode="flyby", seeds=1, generations=50)


def test_flyby_ranking_skips_sequences_outside_the_ephemeris():
    """One sequence that cannot fit before 2050 is reported as skipped; the others are still ranked."""
    from mcp_server.server import propose_flyby_sequence
    # From 2044, Earth-Uranus direct (at least 4.0 years) fits before 2050; Earth-Saturn-Uranus (8.3) cannot.
    r = propose_flyby_sequence("earth", "uranus", "2044-01-01", "2044-12-31",
                               sequences=[["earth", "uranus"], ["earth", "saturn", "uranus"]], arrival="flyby")
    assert [x["sequence"] for x in r["ranked"]] == [["earth", "uranus"]]
    assert r["skipped"][0]["sequence"] == ["earth", "saturn", "uranus"] and "de440s" in r["skipped"][0]["reason"]


def test_de440s_out_of_range_is_a_clear_error_not_a_spice_dump():
    with pytest.raises(ValueError, match="de440s"):
        optimise_sequence(["earth", "jupiter", "neptune"], to_mjd2000("2145-01-01"), to_mjd2000("2145-06-01"),
                          arrival_mode="flyby", ephemeris="de440s", seeds=1, generations=50)


def test_readme_lists_every_verification_check():
    """The PDF prints physics.references.VERIFICATION; the README's table must not drift from it."""
    from pathlib import Path

    from physics.references import VERIFICATION
    readme = (Path(__file__).resolve().parents[1] / "README.md").read_text(encoding="utf-8")
    for check, _, _ in VERIFICATION:
        assert f"| {check}" in readme, check


def test_constants_match_pykep():
    import pykep as pk

    from physics import bodies
    assert (bodies.MU_SUN, bodies.G0, bodies.AU_M) == (pk.MU_SUN, pk.G0, pk.AU)


def test_server_import_does_not_load_pykep():
    """pykep takes seconds to import; loading it before the MCP handshake can exceed a client's timeout."""
    import subprocess
    import sys
    from pathlib import Path
    code = ("import sys, mcp_server.server; "
            "print([m for m in ('heyoka', 'pykep.core', 'matplotlib', 'scipy') if m in sys.modules])")
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120,
                       cwd=Path(__file__).resolve().parents[1])
    assert r.stdout.strip() == "[]", r.stdout + r.stderr
