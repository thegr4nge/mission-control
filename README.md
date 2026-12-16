# Mission Control

A 3D solar system in the browser, running on real orbital mechanics. A crew of AI agents designs
space missions from a plain-English goal, then briefs you on what they tried and why the final
route won.

![Mission Control: an Earth-Venus-Venus-Mercury route with deep-space burns, its events marked, beside the study recommendation](docs/media/shot-hero.jpg)

To make the 72-second demo video from the real app, run `pixi run python -m scripts.make_demo_video`. It needs Chrome or Edge and ffmpeg.

The rule that shapes everything: **agents orchestrate, pykep computes.** Every number an agent
states must come from a physics tool call. A grounding check enforces this by tracing each number
and date in a report back to a tool result. Reports that fail go back to the agent; if they still
fail, they are shown with the untraced numbers marked.

Physics is [pykep](https://esa.github.io/pykep/) (ESA Advanced Concepts Team). Licence: Apache-2.0.

## What is here

| Path | What it does |
|---|---|
| `physics/` | Lambert transfers, launch-window search, Kepler propagation, Hohmann transfers, Δv budgets, gravity-assist sequences, deep-space manoeuvres (MGA-1DSM), and the geometry for the 3D view |
| `mcp_server/` | The physics as MCP tools: `next_launch_opportunities`, `find_launch_window`, `solve_transfer`, `propose_flyby_sequence`, `design_dsm_trajectory`, `propagate`, `hohmann_transfer`, `check_delta_v_budget`. Each result is also pushed to the browser |
| `bridge/` | Loopback-only server for the web app and a websocket relay |
| `web/` | three.js scene with a time slider, porkchop plot, mission log and crew chat |
| `agents/` | Crew roles (flight director, navigator, propulsion), one model adapter for free-tier models, and the tool-calling loop |
| `evals/` | Ten mission tasks with published answers, used to score models |
| `reports/` | Mission feasibility studies: runs the tools for a TOML spec and writes a PDF report plus the raw tool outputs |

## Setup (Windows; the pixi environment is pinned to win-64, Linux and macOS are untested)

pykep has no Windows pip wheel, so the environment comes from conda-forge through [pixi](https://pixi.sh):

```
pixi install
pixi run test          # about 140 physics, server and study tests; about 5 minutes
node --test "web/tests/*.test.mjs"   # the 3D view's pure helpers (Node 22+)
```

## Use it

### The explorer

```
pixi run explore-data  # once: solves about 124,000 routes to seven planets, under a minute
pixi run bridge        # then open http://localhost:8765/explore/
```

Pick a launch site on a live Earth, pick a world, then choose among every direct route on a landscape of date, flight time and cost, and fly it. Short of fuel, you miss or never leave. Every route is a pykep Lambert solution drawn as its exact conic. Close to a planet the ship is drawn passing beside it, for the eye only; no number comes from that. Cloud photos come from NASA GIBS, launches from Launch Library 2 and weather from Open-Meteo, so those need a connection. Planet maps come from NASA (Mars, and the city lights) and [Solar System Scope](https://www.solarsystemscope.com/textures/) (the others, CC BY 4.0, via Wikimedia Commons; Neptune's colour is toned down here); without them the planets are painted. The ship is a generic probe, not a real one. Desktop first.

### The workspace and the crew


**Watch missions in 3D.** Start the bridge, then open http://127.0.0.1:8765/. An empty page offers sample studies to run; each study streams into the page as it runs and ends with a recommendation card. Markers show launch, flybys, deep-space burns and arrival, with matching ticks on the timeline. Click any porkchop cell to solve and draw that transfer.

```
pixi run bridge
```

**Ask the crew.** The crew runs on free tiers only: Groq by default, or Gemini or a local Ollama.
Put keys in a `.env` file in the repo root. It is gitignored; never commit keys.

```
GROQ_API_KEY=...
GEMINI_API_KEY=...
```

```
pixi run crew "Send an orbiter with 1500 kg dry mass, 4000 kg of propellant and a 320 s engine to Mars in the next window. Can it make it?"
pixi run crew --model gemini --model-name gemini-3.1-flash-lite "..."
```

Crew chat and every tool result appear live in the browser. Each mission is saved to `missions/` as a
JSON transcript and a readable markdown log. Two real runs on Groq's free tier are in
[`docs/example-missions/`](docs/example-missions/):
- a Mars orbiter, where the crew finds the 2028 window and confirms the spacecraft can make the capture burn (the launcher provides C3);
- a Saturn flyby, comparing direct against a Jupiter assist.

**Use the tools from Claude.** `.mcp.json` registers the physics server for Claude Code in this folder.
For Claude Desktop, add this to `claude_desktop_config.json`, changing the path to your checkout:

```json
{"mcpServers": {"mission-control-physics": {"command": "pixi",
  "args": ["run", "--manifest-path", "C:\\path\\to\\mission-control\\pixi.toml", "mcp-server"]}}}
```

**Write a feasibility study.** Describe the mission in a TOML file (see [`studies/`](studies/)), then:

```
pixi run study studies/mars-orbiter.toml     # writes studies/out/mars-orbiter.pdf and .json
```

The PDF has launch windows, a porkchop plot, the launch period, the recommended transfer, gravity-assist and
deep-space-manoeuvre alternatives, a spacecraft Δv budget, and the verification table. Every number comes from a
tool result, and the JSON beside it holds those results. The text is templated; no model writes it. Builds take
about 10 s for a direct study and about 4 to 6 minutes with flybys and deep-space manoeuvres at thorough effort.
Samples: [Mars](docs/samples/mars-orbiter.pdf), [Venus](docs/samples/venus-orbiter.pdf),
[Mercury](docs/samples/mercury-orbiter.pdf), [Jupiter, elliptical capture](docs/samples/jupiter-orbiter.pdf).

**Score models.** See [`evals/README.md`](evals/README.md) and the latest [`evals/RESULTS.md`](evals/RESULTS.md).

```
pixi run eval --model groq
pixi run eval --model claude      # through the Claude Code CLI on your own plan
```

## What has been checked, and against what

Every reference names its source in `physics/references.py`, with a note on how it was verified.

| Check | Reference | Result |
|---|---|---|
| Lambert solver | Curtis, *Orbital Mechanics for Engineering Students* 3rd ed., Ex. 5.2; Vallado 4th ed., Ex. 7-5 (short and long way) | within 0.1 % |
| Earth to Mars transfers | NASA/TM-2010-216764, Tables 2 and 3 (7 transfers, both ephemerides) | within 0.10 % |
| Launch-window optima | NASA/TM-2010-216764, Table 1: 2026 C3 9.144, 2028 C3 8.928 km²/s² | 9.139 and 8.929, departure within 2 days |
| Next launch opportunities | same table, found by scanning a synodic period | same dates and C3 |
| Kepler propagation | Curtis Ex. 3.7 | 0.014 % (the book rounds its working) |
| Orbital elements | Curtis Ex. 4.3 † | all elements at 4 s.f. |
| Hohmann transfer | closed-form vis-viva; Vallado Ex. 6-1 † | exact; all 7 recalled digits |
| Gravity assist, inner | Mariner 10, NASA NSSDCA 1973-085A | Venus flyby free (1e-5 km/s) at the flown time |
| Gravity assist, outer | Voyager 2, NASA NSSDCA 1977-076A | Jupiter, Saturn and Uranus flybys need under 2 % of v∞ on the flown days; Saturn moved by 60 days costs 2.7-11 % |
| Deep-space manoeuvres (MGA-1DSM) | ESA GTOP Cassini2 best, Schlueter et al. 2009 (MIDACO), scored on GTOP's own planet model (`tests/gtop.py`) | 8.385 against 8.383 km/s published |
| DSM optimiser | Earth to Mars 2028 with one DSM allowed against the Lambert optimum | same 5.884 km/s, DSM 0 |
| Launch asymptote (DLA, RLA) | NASA/TM-2010-216764, Tables 2 and 3 (5 rows; a sixth prints a doubtful DLA) | within 0.2 deg (DLA) and 0.4 deg (RLA) |
| Elliptical capture | vis-viva; the resulting orbit checked with pykep `ic2par`; reduces to the circular case | periapsis and apoapsis exact |
| Rocket equation | Tsiolkovsky, g0 = 9.80665 m/s² | exact |

† Recalled from the book, not yet checked against the printed page. pykep matches every recalled digit,
which rules out a garbled memory but not a wrong example number.

**Model limits.** The model is patched conics with impulsive burns, single-revolution Lambert arcs,
and flybys as an instant turn of v∞. Deep-space manoeuvres use pykep's MGA-1DSM (one burn per leg);
its optimiser is stochastic, repeated runs on a 2-flyby route differ by up to about 15 %, and with
4 or more flybys it often misses the best route (it does not find the 8.383 km/s Cassini2 solution
from scratch). Capture is a single burn at periapsis into a circular or elliptical orbit; no plane
changes at the planets, no launch-site limits beyond reporting DLA and RLA, no launch-vehicle performance
curves, no multi-revolution transfers, no Moon or small bodies, no low thrust.
`jpl_lp` ephemerides cover 1800-2050; `de440s` covers 1849-2150.
