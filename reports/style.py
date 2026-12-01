"""Shared look for every study output: the palette (from web/palette.json, which the web app also
reads) and the number format (four significant figures, trailing zeros kept, as the web app shows)."""

from __future__ import annotations

import datetime as dt
import json
import math
from pathlib import Path

PALETTE = json.loads((Path(__file__).resolve().parents[1] / "web" / "palette.json").read_text(encoding="utf-8"))
PLANET = PALETTE["planets_print"]
LEGS = PALETTE["legs_print"]
INK, MUTED, GRID = PALETTE["ink_print"], PALETTE["muted_print"], PALETTE["grid_print"]
ACCENT, OK, BAD = PALETTE["accent_print"], PALETTE["ok_print"], PALETTE["bad_print"]
CMAP = PALETTE["colormap"]

NEGLIGIBLE_KM_S = 1e-4  # burns under 0.1 m/s are optimiser noise: shown as 0, left out of budgets


def sf4(x: float | None, unit: str = "") -> str:
    """A tool result at four significant figures, trailing zeros kept: 10.8 -> "10.80", 0 -> "0.000".

    Values from 1e4 to 1e6 that are whole stay whole with thousands separators (300,000 km)."""
    if x is None or (isinstance(x, float) and not math.isfinite(x)):
        s = "n/a"
    else:
        a = abs(x)
        if a < NEGLIGIBLE_KM_S / 2:
            s = "0.000"
        elif a >= 1e4 and a < 1e6 and float(x).is_integer():
            s = f"{x:,.0f}"
        elif 1e-3 <= a < 1e4:
            s = f"{x:#.4g}".rstrip(".")
            if "e" in s:
                s = f"{x:.3e}"
            elif a >= 1e3:  # 1234.0 -> "1,234"
                s = f"{x:,.0f}"
        else:
            s = f"{x:.3e}"
    return f"{s} {unit}".strip() if s != "n/a" else s


def whole(x: float, unit: str = "") -> str:
    """A spec input (mass, altitude), shown exactly as given: 1200 -> "1,200"."""
    s = f"{x:,.0f}" if float(x).is_integer() else f"{x:,g}"
    return f"{s} {unit}".strip()


def short_date(iso: str) -> str:
    return dt.datetime.fromisoformat(iso).strftime("%d %b %Y")


def month(iso: str) -> str:
    return dt.datetime.fromisoformat(iso).strftime("%b %Y")
