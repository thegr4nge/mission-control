"""Mission feasibility study: spec parsing, numbers traceable to the physics tools, PDF output."""

import json
import math

import pytest

from mcp_server import server
from physics.bodies import to_mjd2000
from reports import study as st

MARS_2028 = {
    "title": "Test study",
    "goal": "Mars orbiter, 2028 window.",
    "origin": "earth",
    "destination": "mars",
    "after": "2028-06-01",
    "windows": 1,
    "spacecraft": {"dry_mass_kg": 1200, "propellant_kg": 1500, "isp_s": 320},
}


@pytest.fixture(scope="module")
def mars_study():
    return st.run_study(st.parse_spec(MARS_2028), log=lambda *_: None)


def test_spec_rejects_unknown_keys_and_bad_values():
    with pytest.raises(ValueError, match="unknown key"):
        st.parse_spec({**MARS_2028, "colour": "red"})
    with pytest.raises(ValueError, match=r"\[spacecraft\]"):
        st.parse_spec({**MARS_2028, "spacecraft": {"dry_mass_kg": 1}})
    with pytest.raises(ValueError, match="must differ"):
        st.parse_spec({**MARS_2028, "destination": "earth"})
    with pytest.raises(ValueError, match="windows"):
        st.parse_spec({**MARS_2028, "windows": 9})
    with pytest.raises(ValueError, match="cannot parse date"):
        st.parse_spec({**MARS_2028, "after": "next week"})


def test_sample_specs_parse():
    from pathlib import Path
    specs = sorted(Path(__file__).resolve().parents[1].joinpath("studies").glob("*.toml"))
    assert specs
    for p in specs:
        st.load_spec(p)


def test_window_matches_tool_and_reference(mars_study):
    """The study's window is the find_launch_window tool's answer over the same range, and the
    2028 minimum matches the verified 5.884 km/s (NASA/TM-2010-216764 checks in test_lambert)."""
    w = mars_study.data["windows"][0]
    lo, hi = w["searched_departures"]
    opp = mars_study.data["opportunities"]["opportunities"][0]
    tool = server.find_launch_window("earth", "mars", lo, hi, opp["suggested_min_time_of_flight_days"],
                                     opp["suggested_max_time_of_flight_days"])
    for key in ("departure_utc", "dv_total_km_s", "c3_km2_s2", "dv_capture_km_s", "time_of_flight_days"):
        assert w[key] == tool[key], key
    assert w["dv_total_km_s"] == pytest.approx(5.884, abs=1e-3)
    assert not w["departure_at_search_edge"]


def test_launch_period_brackets_the_optimum(mars_study):
    w = mars_study.data["windows"][0]
    lp = w["launch_period"]
    best = to_mjd2000(w["departure_utc"])
    assert to_mjd2000(lp["opens_utc"]) <= best <= to_mjd2000(lp["closes_utc"])
    assert lp["dv_limit_km_s"] == pytest.approx(w["dv_total_km_s"] * 1.05, rel=1e-3)
    assert 20 < lp["length_days"] < 120
    assert not lp["runs_into_search_edge"]


def test_budget_is_the_tool_result(mars_study):
    route = mars_study.data["routes"][0]
    w = mars_study.data["windows"][0]
    assert route["kind"] == "direct"
    expected = server.check_delta_v_budget({"Mars orbit insertion": w["dv_capture_km_s"]}, 320, 1200, 1500, 10.0)
    assert route["budget"] == expected
    assert route["budget"]["feasible"]


def test_spacecraft_burns_skip_launcher_burn_and_count_dsms():
    spec = st.parse_spec({**MARS_2028, "destination": "jupiter"})
    route = {"encounters": [
        {"body": "earth", "role": "departure", "date_utc": "2030-01-01T00:00", "dv_km_s": 6.1},
        {"body": "venus", "role": "flyby", "date_utc": "2030-06-01T00:00", "dv_km_s": 0.0},
        {"body": "earth", "role": "flyby", "date_utc": "2031-06-01T00:00", "dv_km_s": 0.2},
        {"body": "jupiter", "role": "arrival", "date_utc": "2033-06-01T00:00", "dv_km_s": 1.5}],
        "deep_space_manoeuvres": [{"leg": 1, "dv_km_s": 0.0}, {"leg": 2, "dv_km_s": 0.4}]}
    burns = st.spacecraft_burns(route, "dsm", spec)
    assert burns == {"Earth flyby trim (2031-06-01)": 0.2, "Jupiter orbit insertion": 1.5,
                     "deep-space manoeuvre, leg 2": 0.4}
    spec.spacecraft.performs_departure_burn = True
    assert st.spacecraft_burns(route, "dsm", spec)["departure burn"] == 6.1


def test_number_format_is_four_significant_figures():
    from reports.style import sf4, whole
    assert sf4(5.884, "km/s") == "5.884 km/s"
    assert sf4(10.8) == "10.80"  # trailing zeros kept, as the PDF promises
    assert sf4(14.2) == "14.20"
    assert sf4(0.17) == "0.1700"
    assert sf4(0) == "0.000"
    assert sf4(7.141e-7) == "0.000"  # optimiser noise below 0.1 m/s
    assert sf4(1443.2) == "1,443"
    assert sf4(300000.0) == "300,000"
    assert sf4(None) == "n/a"
    assert whole(1200, "kg") == "1,200 kg"


def test_recommendation_prefers_feasible_then_spacecraft_dv():
    routes = [{"name": "a", "dv_total_km_s": 5.0, "c3_km2_s2": 9.0, "budget": {"feasible": False, "required_km_s": 2.0}},
              {"name": "b", "dv_total_km_s": 7.0, "c3_km2_s2": 20.0, "budget": {"feasible": True, "required_km_s": 3.0}},
              {"name": "c", "dv_total_km_s": 6.0, "c3_km2_s2": 30.0, "budget": {"feasible": True, "required_km_s": 2.5}}]
    feasible = lambda r: r["budget"]["feasible"]  # noqa: E731
    pick = min(routes, key=lambda r: (not feasible(r), st._route_value(r, "spacecraft_dv")))
    assert pick["name"] == "c"
    assert st._route_value(routes[0], "c3") == 9.0
    with pytest.raises(ValueError, match="recommend_by"):
        st.parse_spec({**MARS_2028, "recommend_by": "cheapest"})


def test_dsm_path_carries_point_times():
    """The browser places the spacecraft by these times; the two coasts of a leg differ in length."""
    from physics.dsm import DsmProblem, coast_points_au
    prob = DsmProblem(["earth", "mars"], to_mjd2000("2028-09-01"), to_mjd2000("2029-01-01"), [(150, 400)], (0.5, 6.0))
    lb, ub = prob.get_bounds()
    x = [lo + 0.5 * (hi - lo) for lo, hi in zip(lb, ub)]
    x[4] = 0.3  # direct encoding [t0, u, v, Vinf, eta, T]: burn 30 % into the leg, so the coasts differ
    leg = coast_points_au(prob.evaluate(x))[0]
    t = leg["times_mjd2000"]
    assert len(t) == len(leg["points_au"])
    assert t[0] == pytest.approx(leg["depart_mjd2000"]) and t[-1] == pytest.approx(leg["arrive_mjd2000"], abs=1e-6)
    assert all(b > a for a, b in zip(t, t[1:]))
    assert t[leg["dsm_index"]] == pytest.approx(leg["dsm_mjd2000"])


def test_pdf_and_json_written(mars_study, tmp_path):
    figs = st.make_figures(mars_study, tmp_path)
    for p in figs.values():
        assert p.stat().st_size > 10_000
    pdf = tmp_path / "study.pdf"
    st.write_pdf(mars_study, figs, pdf)
    head = pdf.read_bytes()[:5]
    assert head == b"%PDF-"
    assert pdf.stat().st_size > 50_000
    text = json.dumps(mars_study.data, allow_nan=False)  # every number finite and serialisable
    assert "5.884" in text
    assert all(math.isfinite(r["dv_total_km_s"]) for r in mars_study.data["routes"])


def test_planet_lists_normalised():
    spec = st.parse_spec({**MARS_2028, "flybys": {"earliest_departure": "2028-01-01", "latest_departure": "2029-01-01",
                                                 "candidates": ["Venus"], "sequences": [["Earth", "VENUS", "mars"]]},
                          "dsm": {"sequence": ["Earth", "Mars"], "earliest_departure": "2028-01-01",
                                  "latest_departure": "2029-01-01"}})
    assert spec.flybys.candidates == ["venus"]
    assert spec.flybys.sequences == [["earth", "venus", "mars"]]
    assert spec.dsm.sequence == ["earth", "mars"]
    with pytest.raises(ValueError):
        st.parse_spec({**MARS_2028, "dsm": {"sequence": ["earth", "pluto"], "earliest_departure": "2028-01-01",
                                            "latest_departure": "2029-01-01"}})


def test_tight_tolerance_is_reported_as_narrow(mars_study):
    s = mars_study.searches[0]
    coarse = min(min(row) for row in s.grid_values)
    best = s.best.dv_total_km_s
    assert coarse > best  # the refinement improved on the grid, so a tight enough limit sits between them
    lp = st.launch_period(s, 50.0 * (coarse - best) / best)  # limit halfway between refined and coarse
    assert lp["narrower_than_grid"] and not lp["runs_into_search_edge"]
    wide = st.launch_period(mars_study.searches[0], 5.0)
    assert not wide["narrower_than_grid"]


def test_markup_in_spec_text_is_escaped(mars_study, tmp_path):
    import copy
    s = copy.copy(mars_study)
    s.spec = copy.copy(mars_study.spec)
    s.spec.title = "R&D <probe> study"
    s.spec.goal = "Check a < b & c"
    figs = st.make_figures(s, tmp_path)
    st.write_pdf(s, figs, tmp_path / "x.pdf")
    assert (tmp_path / "x.pdf").read_bytes()[:5] == b"%PDF-"
