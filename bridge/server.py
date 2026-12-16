"""Local bridge between the physics MCP server and the browser.

One port, loopback only:
  GET /            the web app (web/)
  WS  /ws          publishers (the MCP server, the crew) send {"type": "publish", "event": {...}};
                   browsers receive every event, plus the recent history when they connect, and can
                   ask {"type": "request", "id": n, "what": ...}: "planets" and "tracks" (geometry),
                   "solve" (the transfer under a porkchop cell), "samples" and "run_study" (start one of
                   the studies/*.toml builds; only those files, one at a time).
  GET /studies/x.pdf  finished study reports from studies/out

Run:  pixi run bridge          then open http://127.0.0.1:8765/
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import mimetypes
import os
from collections import deque
from functools import lru_cache
from http import HTTPStatus
from pathlib import Path

from websockets.asyncio.server import ServerConnection, broadcast, serve
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

log = logging.getLogger("mission_control.bridge")

WEB_ROOT = (Path(__file__).resolve().parents[1] / "web").resolve()
HISTORY = 200  # events replayed to a browser that connects
FULL_GEOMETRY = 5  # of those, only the latest few keep their arcs, tracks and porkchop
MAX_MESSAGE = 2**22  # 4 MiB; a launch-window event with porkchop and tracks is about 215 kB
GEOMETRY_KEYS = ("legs", "tracks", "porkchop")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


@lru_cache(maxsize=1)
def _orbits() -> dict:
    from physics.visual import planet_orbits
    return planet_orbits()


def _tracks(t0: float, t1: float) -> dict:
    from physics.bodies import PLANETS
    from physics.visual import planet_tracks
    return planet_tracks(PLANETS, t0, t1)


def _solve(msg: dict) -> dict:
    """The transfer under a clicked porkchop cell, as a solve_transfer event (result plus geometry)."""
    from mcp_server.server import scene, transfer_dict
    from physics.transfers import solve_transfer

    t0, tof = float(msg["depart_mjd2000"]), float(msg["tof_days"])
    if not 0 < tof < 20000:
        raise ValueError("time of flight must be positive")
    tr = solve_transfer(str(msg["origin"]), str(msg["destination"]), t0, tof, float(msg["departure_alt_km"]),
                        float(msg["arrival_alt_km"]), str(msg["ephemeris"]))
    return {"type": "mission", "kind": "solve_transfer", "label": "Picked on the porkchop plot",
            "result": transfer_dict(tr), **scene([tr.origin, tr.destination], [t0, t0 + tof], tr.ephemeris)}


REPO = WEB_ROOT.parent
STUDY_OUT = (REPO / "studies" / "out").resolve()


def sample_studies() -> dict[str, str]:
    """Spec files the page may run, by name: only the TOML files in studies/ (never a path from the page)."""
    import tomllib
    out = {}
    for p in sorted((REPO / "studies").glob("*.toml")):
        try:
            out[p.stem] = tomllib.loads(p.read_text(encoding="utf-8")).get("title", p.stem)
        except (OSError, ValueError):
            continue
    return out


class Bridge:
    def __init__(self, history: int = HISTORY):
        self.browsers: set[ServerConnection] = set()
        self.history: deque[dict] = deque(maxlen=history)
        self.study: asyncio.subprocess.Process | None = None  # at most one study build at a time
        self.port = 8765

    @staticmethod
    def allowed_hosts(connection: ServerConnection) -> set[str]:
        port = connection.local_address[1]
        return {f"{h}:{port}" for h in ("127.0.0.1", "localhost", "[::1]")}

    @classmethod
    def allowed_origins(cls, connection: ServerConnection) -> set[str]:
        return {f"http://{h}" for h in cls.allowed_hosts(connection)}

    def replay(self) -> list[dict]:
        """History for a new browser: every event, but geometry only on the latest FULL_GEOMETRY missions
        (older entries still show in the log; their arcs are dropped to keep the replay small)."""
        out, kept = [], 0
        for ev in reversed(self.history):
            if any(k in ev for k in GEOMETRY_KEYS) and ev.get("kind") != "study_verdict":  # answers keep their route
                if kept >= FULL_GEOMETRY:
                    ev = {k: v for k, v in ev.items() if k not in GEOMETRY_KEYS}
                kept += 1
            out.append(ev)
        return out[::-1]

    def static(self, connection: ServerConnection, request: Request) -> Response | None:
        """Serve files from web/ for plain HTTP requests; let /ws through to the websocket handler."""
        # DNS rebinding: a hostile domain resolving to 127.0.0.1 arrives with its own Host header.
        if request.headers.get("Host") not in self.allowed_hosts(connection):
            return _response(HTTPStatus.MISDIRECTED_REQUEST, b"unexpected Host", "text/plain")
        path = request.path.split("?", 1)[0]
        if path == "/ws":
            # Browsers send Origin on websocket upgrades: refuse any page but our own, so a website open
            # in another tab cannot drive or read the bridge. Non-browser clients (the MCP server) send none.
            origin = request.headers.get("Origin")
            if origin is not None and origin not in self.allowed_origins(connection):
                return _response(HTTPStatus.FORBIDDEN, b"origin not allowed", "text/plain")
            return None
        if path.startswith("/studies/"):  # finished study PDFs, read-only, from studies/out only
            target = (STUDY_OUT / path[len("/studies/"):]).resolve()
            if target.parent != STUDY_OUT or target.suffix != ".pdf" or not target.is_file():
                return _response(HTTPStatus.NOT_FOUND, b"not found", "text/plain")
            return _response(HTTPStatus.OK, target.read_bytes(), "application/pdf")
        rel = path.lstrip("/") + ("index.html" if path.endswith("/") or not path else "")
        target = (WEB_ROOT / rel).resolve()
        if WEB_ROOT not in target.parents and target != WEB_ROOT or not target.is_file():
            return _response(HTTPStatus.NOT_FOUND, b"not found", "text/plain")
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        return _response(HTTPStatus.OK, target.read_bytes(), ctype)

    async def handler(self, ws: ServerConnection) -> None:
        role = "browser"
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    msg = None
                if not isinstance(msg, dict):
                    await ws.send(json.dumps({"type": "error", "error": "messages must be JSON objects"}))
                    continue
                kind = msg.get("type")
                if kind == "hello":
                    role = msg.get("role", "browser")
                    if role == "browser":
                        self.browsers.add(ws)
                        await ws.send(json.dumps({"type": "history", "events": self.replay()}))
                elif kind == "publish":
                    event = msg.get("event")
                    if not isinstance(event, dict):
                        continue
                    self.history.append(event)
                    self.broadcast(json.dumps(event))
                elif kind == "request":
                    await ws.send(json.dumps(await self.answer(msg)))
                elif kind == "clear":
                    self.history.clear()
                    self.broadcast(json.dumps({"type": "cleared"}))
        except ConnectionClosed:
            pass
        finally:
            self.browsers.discard(ws)

    def broadcast(self, text: str) -> None:
        """Send without waiting on any browser: a stalled tab must not stall the publisher."""
        broadcast(self.browsers, text)

    async def answer(self, msg: dict) -> dict:
        rid, what = msg.get("id"), msg.get("what")
        try:
            if what == "planets":
                data = await asyncio.to_thread(_orbits)
            elif what == "tracks":
                t0, t1 = float(msg["t0_mjd2000"]), float(msg["t1_mjd2000"])
                if not t1 > t0 or t1 - t0 > 200 * 365.25:
                    raise ValueError("need t0 < t1 and a span under 200 years")
                data = await asyncio.to_thread(_tracks, t0, t1)
            elif what == "solve":
                data = await asyncio.to_thread(_solve, msg)
                self.history.append(data)
            elif what == "samples":
                data = {"studies": sample_studies(), "running": self.study is not None and self.study.returncode is None}
            elif what == "run_study":
                data = await self.run_study(str(msg.get("name", "")))
            else:
                raise ValueError(f"unknown request {what!r}")
            return {"type": "response", "id": rid, "what": what, "data": data}
        except (KeyError, TypeError, ValueError, RuntimeError) as exc:
            return {"type": "response", "id": rid, "what": what, "error": str(exc)}

    async def run_study(self, name: str) -> dict:
        """Start `python -m reports.study studies/<name>.toml`; its results stream back through this bridge."""
        import sys
        if name not in sample_studies():
            raise ValueError(f"no study named {name!r} in studies/")
        if self.study is not None and self.study.returncode is None:
            raise ValueError("a study is already running; wait for it to finish")
        STUDY_OUT.mkdir(parents=True, exist_ok=True)
        logf = open(STUDY_OUT / f"{name}.log", "wb")  # noqa: SIM115 - handed to the child process
        env = {**os.environ, "MISSION_CONTROL_BRIDGE": f"ws://127.0.0.1:{self.port}/ws"}
        self.study = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "reports.study", str(REPO / "studies" / f"{name}.toml"), cwd=str(REPO),
            stdout=logf, stderr=asyncio.subprocess.STDOUT, env=env)
        logf.close()
        return {"started": name}


def _response(status: HTTPStatus, body: bytes, ctype: str) -> Response:
    headers = Headers([("Content-Type", ctype), ("Content-Length", str(len(body))),
                       ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")])
    return Response(status.value, status.phrase, headers, body)


async def run(host: str = "127.0.0.1", port: int = 8765, ready: asyncio.Event | None = None) -> None:
    if host not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("the bridge serves loopback only")
    bridge = Bridge()
    bridge.port = port
    async with serve(bridge.handler, host, port, process_request=bridge.static, max_size=MAX_MESSAGE) as server:
        log.info("Mission Control bridge on http://%s:%d/", host, port)
        print(f"Mission Control on http://{host}:{port}/", flush=True)
        if ready is not None:
            ready.set()
        await server.serve_forever()


def main() -> None:
    ap = argparse.ArgumentParser(description="Mission Control browser bridge (loopback only)")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO)
    asyncio.run(run(port=a.port))


if __name__ == "__main__":
    main()
