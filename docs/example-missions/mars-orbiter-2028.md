# Mission log

**Goal:** Send an orbiter with 1500 kg dry mass, 4000 kg of propellant and a 320 s engine from Earth to Mars in the next launch window. Can it make it, and what is the best route?

Model groq:openai/gpt-oss-120b · started 2026-12-01T04:09:22+00:00 · 215 s · status **grounded** · 1 report(s) sent back for unverified numbers

## Briefing

**Navigator Brief – Earth‑to‑Mars Orbiter (1500 kg dry, 4000 kg prop, 320 s Isp)**  

**Recommended trajectory – Option 1 (Direct Type II)**  
- Departure UTC 2028‑11‑23 16:48 from a 200 km circular Earth parking orbit.  
- Arrival UTC 2029‑09‑19 19:11 into a 300 km circular Mars orbit.  
- Time‑of‑flight 300.1 days.  
- C₃ 9.117 km² s⁻² (launch‑energy requirement).  
- Δv depart 3.631 km s⁻¹, Δv capture 2.253 km s⁻¹, Δv total 5.884 km s⁻¹.  

**Propulsion check (dry 1500 kg, prop 4000 kg, Isp 320 s)**  
- Capture Δv 2.253 km s⁻¹ → required with 10 % margin 2.478 km s⁻¹.  
- Available Δv 4.077 km s⁻¹ → surplus 1.599 km s⁻¹.  
- Propellant needed 1804.0 kg → well within the 4000 kg budget.  
- Feasibility ✅.  

**Alternatives evaluated**  

| Option | Type | TOF (days) | C₃ (km² s⁻²) | Δv total (km s⁻¹) | Capture Δv (km s⁻¹) | Required + margin (km s⁻¹) | Surplus (km s⁻¹) | Feasibility |
|--------|------|------------|--------------|-------------------|----------------------|----------------------------|------------------|-------------|
| 2 – Direct I | I | 200.0 | 19.64 | 7.238 | 3.155 | 3.47 | 0.6068 | ✅ |
| 3 – Earth‑Venus‑Mars assist | – | 637.7 | 114.9 | 14.39 | 6.813 | 7.494 | –3.417 | ❌ |

Option 2 meets the propellant budget but demands a higher launch C₃ (19.64) and a larger total Δv (7.238). Option 3 offers a very long flight (637.7 days) but exceeds the Δv budget (surplus –3.417 km s⁻¹) and would require >14 000 kg propellant.

**Why Option 1 wins**  
- Lowest total Δv (5.884 km s⁻¹) gives the largest Δv surplus (1.599 km s⁻¹).  
- Moderate flight time (300.1 days) versus a 200‑day but higher‑Δv Option 2, and far shorter than the 637.7‑day assist.  
- Launch energy (C₃ 9.117) is well within typical launch‑vehicle capability, unlike the 114.9 km² s⁻² needed for the assist.  

**Vehicle capability** – The spacecraft can execute the recommended burn sequence with ample propellant margin; all burns are modeled as impulsive Δv’s in a patched‑conic framework. The analysis does not include low‑thrust or non‑impulsive effects, and assumes ideal circular parking and capture orbits.

## Flight director

**Navigator Brief – Earth‑to‑Mars Orbiter**

- **Origin / Destination:** Earth (parking orbit) → Mars orbit insertion.  
- **Launch Timing:** Find the next viable launch windows after today (2026‑12‑01) using `next_launch_opportunities`.  
- **Mission Objective:** Determine if the spacecraft (1500 kg dry mass, 4000 kg propellant, 320 s Isp) can reach Mars and identify the optimal trajectory.  
- **Optimization Targets:**  
  1. Minimum total Δv (to stay within propellant budget).  
  2. Shortest time‑of‑flight that still meets the Δv constraint.  
- **Comparative Options:**  
  - **Type I (Hohmann) transfer** vs. **Type II (long‑duration) transfer**.  
  - **Gravity‑assist alternative** (e.g., Earth‑Venus‑Mars) for potential Δv savings.  
- **Propulsion Check:** Provide the Δv budget for each candidate trajectory so the propulsion engineer can verify it against the 4000 kg propellant at 320 s Isp.  

Deliver feasibility assessment and recommend the best route based on the above criteria.

## Navigator

**Mission data (from the goal)**  
- Dry mass: 1500 kg  
- Propellant mass: 4000 kg  
- Engine Isp: 320 s  

**Launch‑window search** – `next_launch_opportunities` (after 2026‑12‑01) returned two windows; the first spans departures 2028‑09‑14 to 2029‑02‑17.  

**Optimised ballistic transfers** (`find_launch_window`, objective dv_total)  

| Option | Departure (UTC) | Arrival (UTC) | TOF (days) | Type | C₃ (km² s⁻²) | Δv depart (km s⁻¹) | Δv capture (km s⁻¹) | Δv total (km s⁻¹) |
|--------|------------------|---------------|------------|------|--------------|--------------------|---------------------|-------------------|
| 1 – Direct II | 2028‑11‑23 16:48 | 2029‑09‑19 19:11 | 300.1 | II | 9.117 | 3.631 | 2.253 | **5.884** |
| 2 – Direct I | 2029‑01‑10 09:36 | 2029‑07‑29 09:36 | 200.0 | I | 19.64 | 4.083 | 3.155 | 7.238* |
| 3 – Earth‑Venus‑Mars assist (`propose_flyby_sequence`) | 2028‑09‑14 00:00 | 2030‑06‑13 17:28 | 637.7 | – | 114.9 | 7.582 | 6.813 | 14.39 |

\*Warning from the tool: “The best point lies on the edge of the search box, so the true optimum is probably outside it.”  

**Recommendation**  
Option 1 (direct Type II) has the lowest total Δv (5.884 km s⁻¹) and a moderate 300‑day flight, making it the most efficient ballistic path among the candidates. The direct Type I solution requires higher Δv (7.238 km s⁻¹) and the gravity‑assist option is far less efficient (14.39 km s⁻¹). Further analysis should verify whether the spacecraft’s 4000 kg propellant and 320 s Isp can meet the 5.884 km s⁻¹ requirement for a 300‑km circular Mars orbit.

- `next_launch_opportunities` ok: `{"after_date":"2026-12-01","count":2,"destination":"mars","origin":"earth"}`
- `find_launch_window` ok: `{"destination":"mars","earliest_departure":"2028-09-14","latest_departure":"2029-02-17","max_time_of_flight_days":453,"min_time_of_flight_days":90,"objective":"dv_total","origin":"earth"}`
- `find_launch_window` ok: `{"destination":"mars","earliest_departure":"2028-09-14","latest_departure":"2029-02-17","max_time_of_flight_days":200,"min_time_of_flight_days":90,"objective":"dv_total","origin":"earth"}`
- `propose_flyby_sequence` ok: `{"arrival":"capture","capture_orbit_altitude_km":300,"departure_orbit_altitude_km":200,"destination":"mars","earliest_departure":"2028-09-14","flyby_candidates":["venus"],"latest_departure":"2029-02-17","max_flybys":1,"origin":"earth"}`

## Propulsion

**Delta‑v budget (dry 1500 kg, prop 4000 kg, Isp 320 s, 10 % margin)**  

| Option | Capture Δv (km s⁻¹) | Required + margin (km s⁻¹) | Available (km s⁻¹) | Feasibility | Δv surplus (km s⁻¹) |
|--------|-------------------|----------------------------|-------------------|-------------|-------------------|
| 1 – Direct II | 2.253 | 2.478 | 4.077 | ✅ | **1.60** |
| 2 – Direct I  | 3.155 | 3.470 | 4.077 | ✅ | **0.61** |
| 3 – Earth‑Venus‑Mars assist | 6.813 | 7.494 | 4.077 | ❌ | –3.42 (short) |

The launcher must supply the reported C₃ for each path: 9.117 km² s⁻² (Option 1), 19.64 km² s⁻² (Option 2), 114.9 km² s⁻² (Option 3).  

**Best route:** Option 1 (direct Type II) gives the lowest total Δv, a comfortable margin, and a 300‑day flight. Option 2 is viable but uses more propellant; Option 3 exceeds the spacecraft’s propellant budget.

- `check_delta_v_budget` ok: `{"dry_mass_kg":1500,"isp_s":320,"maneuvers_km_s":{"capture":2.253},"propellant_mass_kg":4000}`
- `check_delta_v_budget` ok: `{"dry_mass_kg":1500,"isp_s":320,"maneuvers_km_s":{"capture":3.155},"propellant_mass_kg":4000}`
- `check_delta_v_budget` ok: `{"dry_mass_kg":1500,"isp_s":320,"maneuvers_km_s":{"capture":6.813},"propellant_mass_kg":4000}`

---
Every number above was checked against the physics tool results (pykep); full tool outputs are in the JSON file beside this one.
