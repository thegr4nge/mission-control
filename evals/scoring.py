"""Score one model transcript against a task.

Four scores, each 0-1:
  tool_use     required tools called successfully (fraction), shown with the call error count
  correctness  answer keys within tolerance of the known answer (fraction)
  grounding    numbers in the final answer and explanation that trace to a tool result or the prompt
  explanation  crude rubric: required concepts mentioned (fraction), zero if no explanation at all

The explanation score is a keyword check, not a judgement of reasoning quality.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import asdict, dataclass, field
from datetime import date
from typing import Any

from evals.tasks import Task

SYSTEM_PROMPT = (
    "You are the navigator on a spacecraft mission design team. You have physics tools computed with ESA's pykep. "
    "Every number you state about an orbit, trajectory, date or delta-v must come from a tool result: never "
    "estimate or calculate one yourself. Call the tools you need, then explain in under 150 words what you "
    "computed and why the answer is what it is."
)


def answer_instructions(task: Task) -> str:
    keys = ", ".join(task.expected)
    return (
        f"{task.prompt}\n\nFinish your reply with one line that starts with ANSWER: followed by a JSON object with "
        f"exactly these keys: {keys}. Dates as YYYY-MM-DD strings, numbers as plain JSON numbers in the units the key "
        "names, booleans as true or false, sequences as lists of lowercase planet names."
    )


@dataclass
class ToolCall:
    name: str
    arguments: dict[str, Any]
    ok: bool
    result_text: str


@dataclass
class Transcript:
    task_id: str
    model: str
    final_text: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    error: str | None = None  # harness or API failure; the task scores zero
    seconds: float = 0.0
    turns: int = 0


@dataclass
class Score:
    task_id: str
    model: str
    tool_use: float
    tool_errors: int
    correctness: float
    grounding: float
    explanation: float
    answer: dict[str, Any] | None
    key_results: dict[str, bool]
    ungrounded_numbers: list[str]
    error: str | None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def parse_answer(text: str) -> dict[str, Any] | None:
    """The JSON object after the last ANSWER: marker, tolerating markdown fences and trailing text."""
    idx = text.rfind("ANSWER:")
    if idx < 0:
        return None
    tail = text[idx + len("ANSWER:"):].strip().strip("`").strip()
    start = tail.find("{")
    if start < 0:
        return None
    depth = 0
    for i, ch in enumerate(tail[start:], start):
        depth += ch == "{"
        depth -= ch == "}"
        if depth == 0:
            try:
                obj = json.loads(tail[start:i + 1])
            except json.JSONDecodeError:
                return None
            return obj if isinstance(obj, dict) else None
    return None


def _to_date(v: Any) -> date | None:
    try:
        return date.fromisoformat(str(v).strip()[:10])
    except ValueError:
        return None


def _type_label(v: Any) -> str:
    s = re.sub(r"[^a-z0-9]", "", str(v).lower()).removeprefix("type")
    return {"1": "i", "2": "ii"}.get(s, s)


def check_key(expect, got: Any) -> bool:
    if got is None:
        return False
    k = expect.kind
    if k == "number" or k == "max":
        if isinstance(got, bool):
            return False
        try:
            x = float(got)
        except (TypeError, ValueError):
            return False
        if not math.isfinite(x):
            return False
        if k == "max":
            return 0.0 <= x <= expect.value
        return abs(x - expect.value) <= expect.tol * abs(expect.value)
    if k == "date":
        d, ref = _to_date(got), _to_date(expect.value)
        return d is not None and abs((d - ref).days) <= expect.tol
    if k == "text":
        return _type_label(got) == _type_label(expect.value)
    if k == "bool":
        return isinstance(got, bool) and got is expect.value
    if k == "sequence":
        return isinstance(got, list) and [str(s).strip().lower() for s in got] == expect.value
    raise ValueError(f"unknown expectation kind {k}")


NUMBER_RE = re.compile(r"(?<![\w.])-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?")
DATE_RE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2})?Z?)?\b")
# Citations are not physics numbers: "Example 4.3", "Table 2", "Eq. 5.28".
CITATION_RE = re.compile(r"\b(?:example|table|eq\.?|equation|section|figure|fig\.?|chapter)\s+[\d.\-]+"
                         r"|\b\d+\s+words?\b|\b(?:19|20)\d{2}\s*[–—-]\s*\d{2}\b(?![–—-]\d)", re.I)  # citations, word counts,
# and year ranges ("1973-74") are not physics

# Geometry constants a correct explanation may quote without a tool (transfer-type boundary, full turn).
GEOMETRIC_CONSTANTS = (90.0, 180.0, 270.0, 360.0)
# Tool inputs that are the model's own choices rather than physics results (search bounds, orbit
# altitudes, durations, margins). Numbers passed in any other argument must already be grounded.
FREE_ARGUMENTS = frozenset({"min_time_of_flight_days", "max_time_of_flight_days", "duration_days", "duration_s",
                            "departure_orbit_altitude_km", "capture_orbit_altitude_km", "margin_percent",
                            "max_flybys", "count"})
_SUPERSCRIPTS = str.maketrans("⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺",
                              "0123456789-+")


def _normalise(text: str) -> str:
    """Models write the minus sign as U+2212 and digits grouped with commas."""
    # Minus signs and hyphens models use in numbers: U+2212 minus, U+2010/U+2011 (non-breaking) hyphens,
    # U+2012 figure dash.
    text = re.sub(r"[−‐‑‒]", "-", text)
    # Digit grouping: 1,234 and 1 234 with a thin, narrow no-break or no-break space.
    text = re.sub(r"(?<=\d)[,   ](?=\d{3}(?!\d))", "", text)
    text = re.sub(r"[   ]", " ", text)
    # 1.3x10^-9, 1.3 × 10⁻⁹ and the like become 1.3e-9.
    text = text.translate(_SUPERSCRIPTS)
    return re.sub(r"(\d(?:\.\d+)?)\s*[x×⋅*]\s*10\s*\^?\s*\(?([-+]?\d+)\)?", r"\1e\2", text)


def _is_rounding(x_text: str, y: float) -> bool:
    """x as written is y rounded to the digits shown (half a unit in x's last place)."""
    x = abs(float(x_text))
    mant = re.sub(r"[eE].*", "", x_text.lstrip("-"))
    exp = int(re.search(r"[eE]([-+]?\d+)", x_text).group(1)) if re.search(r"[eE]", x_text) else 0
    decimals = len(mant.split(".")[1]) if "." in mant else 0
    half = 0.5 * 10.0 ** (exp - decimals)
    return abs(x - y) <= half * (1 + 1e-9) + 1e-12


def _dates(text: str) -> list[date]:
    out = []
    for m in DATE_RE.finditer(_normalise(text)):
        try:
            out.append(date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
        except ValueError:
            pass
    return out


def _arg_dates(args: Any) -> list[date]:
    if isinstance(args, dict):
        return [d for v in args.values() for d in _arg_dates(v)]
    if isinstance(args, list):
        return [d for v in args for d in _arg_dates(v)]
    return _dates(args) if isinstance(args, str) else []


# ---------------------------------------------------------------- grounding: units and precision
# A number traces to a source only through a compatible unit. Each quantity carries a dimension and a
# factor to its canonical unit (speed km/s, C3 km2/s2, time day, length km, mass kg, angle deg, ratio %).
# Tool results name their units in their keys (dv_total_km_s); prompts and replies write them after the
# number ("5.884 km/s"). A number without a unit matches any source by value, in the unit it was written.
KEY_UNITS = (("_km2_s2", "c3", 1.0), ("_km_s", "speed", 1.0), ("_m_s", "speed", 1e-3),
             ("_days", "time", 1.0), ("_hours", "time", 1 / 24), ("_s", "time", 1 / 86400),
             ("_au", "length", 1.495978707e8), ("_km", "length", 1.0), ("_kg", "mass", 1.0),
             ("_deg", "angle", 1.0), ("_percent", "ratio", 1.0))
TEXT_UNITS = re.compile(
    r"\s*(?:(?P<c3>km\s*(?:²|2|\^2)\s*/\s*s\s*(?:²|2|\^2)|km\s*(?:²|2|\^2)\s*s\s*(?:⁻²|-2|\^-2))"
    r"|(?P<kms>km\s*/\s*s|km\s*s\s*(?:⁻¹|-1|\^-1))|(?P<ms>m\s*/\s*s)|(?P<au>au)\b|(?P<km>km)\b|(?P<kg>kg)\b"
    r"|(?P<t>tonnes?|t)\b|(?P<d>days?|d)\b|(?P<h>hours?|hrs?|h)\b|(?P<min>minutes?|mins?)\b"
    r"|(?P<yr>years?|yrs?)\b|(?P<sec>seconds?|secs?|s)\b|(?P<m>m)\b|(?P<deg>°|deg(?:rees?)?\b)|(?P<pct>%))", re.I)
TEXT_UNIT_DIMS = {"c3": ("c3", 1.0), "kms": ("speed", 1.0), "ms": ("speed", 1e-3), "au": ("length", 1.495978707e8),
                  "km": ("length", 1.0), "kg": ("mass", 1.0), "t": ("mass", 1e3), "d": ("time", 1.0),
                  "h": ("time", 1 / 24), "min": ("time", 1 / 1440), "yr": ("time", 365.25), "sec": ("time", 1 / 86400),
                  "m": ("length", 1e-3), "deg": ("angle", 1.0), "pct": ("ratio", 1.0)}


@dataclass(frozen=True)
class Quantity:
    raw: float          # the magnitude as written, in its own unit
    text: str           # as written, for counting significant figures
    dim: str | None     # None: unit unknown
    factor: float = 1.0  # raw * factor = value in the canonical unit of dim


def _key_unit(key: str) -> tuple[str, float] | None:
    for suffix, dim, f in KEY_UNITS:
        if key.endswith(suffix):
            return dim, f
    return None


def _text_unit(text: str, pos: int) -> tuple[str, float] | None:
    m = TEXT_UNITS.match(text, pos)
    if not m:
        return None
    return TEXT_UNIT_DIMS[m.lastgroup]


def _date_parts(text: str) -> list[Quantity]:
    """Year, month, day, hour and minute of each ISO date: a reply may quote "31 Dec 2026" from one."""
    return [Quantity(float(g), g, None) for m in DATE_RE.finditer(_normalise(text)) for g in m.groups() if g]


def _text_quantities(text: str) -> list[Quantity]:
    """Every number in free text, with the unit written after it when there is one."""
    out = _date_parts(text)
    text = DATE_RE.sub(" ", _normalise(text))
    for m in NUMBER_RE.finditer(text):
        u = _text_unit(text, m.end())
        out.append(Quantity(abs(float(m.group(0))), m.group(0).lstrip("-"), *(u or (None, 1.0))))
    return out


def _json_quantities(obj: Any, unit: tuple[str, float] | None = None) -> list[Quantity]:
    """Numbers in a tool result or tool arguments, each with the unit its key (or a parent key) names."""
    if isinstance(obj, dict):
        return [q for k, v in obj.items() for q in _json_quantities(v, _key_unit(str(k)) or unit)]
    if isinstance(obj, list):
        return [q for v in obj for q in _json_quantities(v, unit)]
    if isinstance(obj, (int, float)) and not isinstance(obj, bool) and math.isfinite(obj):
        return [Quantity(abs(float(obj)), f"{abs(float(obj)):.10g}", *(unit or (None, 1.0)))]
    if isinstance(obj, str):  # "200 km circular at earth": numbers and their units inside text fields
        return _text_quantities(obj)
    return []


def _quantities(text: str) -> list[Quantity]:
    try:
        return _json_quantities(json.loads(text))
    except (ValueError, TypeError):
        return _text_quantities(text)


def _sig_figs(s: str) -> int:
    mant = re.sub(r"[eE].*", "", s.lstrip("-+"))
    digits = mant.replace(".", "").lstrip("0")
    return max(len(digits), 1)


def _traces(x: Quantity, sources: list[Quantity], either_way: bool = False) -> bool:
    """x is a rounding of a source in a compatible unit, to at least 3 significant figures (or to the
    source's own precision when it was given with fewer)."""
    for y in sources:
        if x.dim and y.dim:
            if x.dim != y.dim:
                continue
            target = y.raw * y.factor / x.factor
        else:
            target = y.raw
        if _is_rounding(x.text, target) or (either_way and _is_rounding(y.text, x.raw)):
            # precision is not required of effectively-zero values (a flyby dv of 1.3e-9 km/s is noise)
            if _sig_figs(x.text) >= min(3, _sig_figs(y.text)) or either_way or target < 1e-3:
                return True
    return False


GEOMETRIC = [Quantity(v, f"{v:g}", None) for v in GEOMETRIC_CONSTANTS]


def _arg_quantities(args: Any) -> tuple[list[Quantity], list[Quantity]]:
    """(free, constrained) numbers in a tool's arguments: free ones are the model's own choices."""
    free: list[Quantity] = []
    bound: list[Quantity] = []

    def walk(obj, unit, is_free):
        if isinstance(obj, dict):
            for k, v in obj.items():
                walk(v, _key_unit(str(k)) or unit, is_free or k in FREE_ARGUMENTS)
        elif isinstance(obj, list):
            for v in obj:
                walk(v, unit, is_free)
        elif isinstance(obj, str):  # dates the model chose (search bounds) may be quoted back as "31 Dec"
            free.extend(_date_parts(obj))
        else:
            (free if is_free else bound).extend(_json_quantities(obj, unit))
    walk(args, None, False)
    return free, bound


def grounding(final_text: str, tool_texts: list[str], prompt: str,
              tool_args: list[dict] | None = None) -> tuple[float, list[str]]:
    """Fraction of the reply's numbers that trace to a source number in a compatible unit.

    Sources: the prompt, tool results, and the free tool arguments (search bounds and the like).
    tool_texts[i] is the result of the call made with tool_args[i] (successful calls only, in order).
    A reply number must be a rounding of a source, in the same dimension when both have units, to at
    least three significant figures: "6 km/s" for 5.884 km/s, a delta-v traced to a C3 value, or
    "588 m/s" for 5.884 km/s all fail. A call whose constrained inputs are not themselves grounded counts
    as laundering: its result is not a source, and each invented input is reported. An empty reply scores 0.
    """
    if not final_text.strip():
        return 0.0, []
    tool_args = tool_args if tool_args is not None else [{} for _ in tool_texts]
    sources = _text_quantities(prompt) + list(GEOMETRIC)
    known_dates = _dates(prompt)
    bad: list[str] = []
    for text, args in zip(tool_texts, tool_args):
        free, constrained = _arg_quantities(args)
        sources += free
        known_dates += _arg_dates(args)  # search bounds the model chose
        # An input is grounded if it rounds a known number, or a known number rounds it (the model passed
        # full precision where the tool printed 4 s.f.).
        invented = [q for q in constrained if not _traces(q, sources, either_way=True)]
        if invented:
            bad += [f"input:{q.raw:g}" for q in invented]
            continue
        sources += _quantities(text)
        known_dates += _dates(text)
    clean = CITATION_RE.sub(" ", _normalise(final_text))
    # ISO dates must match a source date to within a day (a time near midnight may round either way).
    reply_dates = [(m.group(0)[:10], d) for m, d in zip(DATE_RE.finditer(clean), _dates(clean))]
    bad += [s for s, d in reply_dates if not any(abs((d - k).days) <= 1 for k in known_dates)]
    text = DATE_RE.sub(" ", clean)
    candidates = []
    for m in NUMBER_RE.finditer(text):
        x = m.group(0)
        u = _text_unit(text, m.end())
        # Counts are not physics: small integers without a unit ('2 burns', '4 s.f.') need no source.
        if "." in x or "e" in x.lower() or abs(float(x)) >= 10 or u:
            candidates.append(Quantity(abs(float(x)), x, *(u or (None, 1.0))))
    bad += [q.text for q in candidates if not _traces(q, sources)]
    total = len(candidates) + len(reply_dates) + sum(b.startswith("input:") for b in bad)
    if total == 0:
        return 1.0, []
    return 1.0 - len(bad) / total, bad


def explanation_score(task: Task, final_text: str) -> float:
    prose = final_text[: final_text.rfind("ANSWER:")] if "ANSWER:" in final_text else final_text
    if len(prose.split()) < 15:
        return 0.0
    if not task.concepts:
        return 1.0
    low = prose.lower().replace("-", " ")
    hit = sum(any(alt.lower().replace("-", " ") in low for alt in alts) for alts in task.concepts)
    return hit / len(task.concepts)


def score(task: Task, tr: Transcript) -> Score:
    if tr.error:
        return Score(task.id, tr.model, 0.0, 0, 0.0, 0.0, 0.0, None, {k: False for k in task.expected}, [], tr.error)
    ok_tools = {c.name for c in tr.tool_calls if c.ok}
    tool_use = sum(t in ok_tools for t in task.required_tools) / len(task.required_tools)
    errors = sum(not c.ok for c in tr.tool_calls)
    answer = parse_answer(tr.final_text)
    keys = {k: check_key(e, (answer or {}).get(k)) for k, e in task.expected.items()}
    correctness = sum(keys.values()) / len(keys)
    ok_calls = [c for c in tr.tool_calls if c.ok]
    g, bad = grounding(tr.final_text, [c.result_text for c in ok_calls], answer_instructions(task),
                       [c.arguments for c in ok_calls])
    return Score(task.id, tr.model, tool_use, errors, correctness, g, explanation_score(task, tr.final_text),
                 answer, keys, bad, None)
