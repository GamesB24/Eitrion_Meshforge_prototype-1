"""Ethri multiplayer server: Town Square rooms over JSON WebSockets.

Runs standalone for cloud hosting:
    python backend/multiplayer.py            (reads PORT / ETHRI_MP_* from the environment)
or co-launched inside Ethri's local server (meshforge/server.py mounts it at /mp, /healthz, /api/mp/rooms).

Default capacity: ETHRI_MP_MAX_ROOMS=3 x ETHRI_MP_MAX_PLAYERS_PER_ROOM=20 = 60 concurrent players.
Original MIT code. Dependencies: fastapi + uvicorn (already Ethri dependencies).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import re
import sys
import time
import unicodedata
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response

PROTO_VERSION = 1
ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"

DEFAULT_ORIGINS = (
    "http://localhost,http://127.0.0.1,https://localhost,https://127.0.0.1,"
    "https://eitrion-meshforge-waitlist.ai.studio"
)
ANIMS = ("idle", "walk", "run", "jump")
ROOM_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
DEFAULT_ROOM_PREFIX = "town-square-"
MAX_MESSAGE_BYTES = 4096


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    try:
        value = int(os.environ.get(name, default))
    except (TypeError, ValueError):
        value = default
    return max(lo, min(hi, value))


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    try:
        value = float(os.environ.get(name, default))
    except (TypeError, ValueError):
        value = default
    return max(lo, min(hi, value))


def parse_origins(raw: str) -> list[str]:
    return [o.strip().rstrip("/").lower() for o in str(raw).split(",") if o.strip()]


def default_room_ids(max_rooms: int) -> list[str]:
    return [f"{DEFAULT_ROOM_PREFIX}{i}" for i in range(1, max_rooms + 1)]


class MPConfig:
    def __init__(self, **overrides: Any) -> None:
        env = os.environ
        self.max_rooms = _env_int("ETHRI_MP_MAX_ROOMS", 3, 1, 64)
        self.max_players = _env_int("ETHRI_MP_MAX_PLAYERS_PER_ROOM", 20, 1, 200)
        self.tick_hz = _env_int("ETHRI_MP_TICK_HZ", 20, 1, 60)
        self.idle_timeout = _env_float("ETHRI_MP_IDLE_TIMEOUT_S", 30.0, 5.0, 3600.0)
        self.chat_max_len = _env_int("ETHRI_MP_CHAT_MAX_LEN", 200, 1, 1000)
        self.chat_burst = _env_int("ETHRI_MP_CHAT_BURST", 5, 1, 50)
        self.chat_window = _env_float("ETHRI_MP_CHAT_WINDOW_S", 5.0, 0.5, 120.0)
        self.name_max_len = _env_int("ETHRI_MP_NAME_MAX_LEN", 24, 1, 64)
        self.server_name = (env.get("ETHRI_MP_SERVER_NAME") or "Ethri Town Square").strip()[:64]
        self.region = (env.get("ETHRI_MP_REGION") or "local").strip()[:32]
        self.allowed_origins = parse_origins(env.get("ETHRI_MP_ALLOWED_ORIGINS") or DEFAULT_ORIGINS)
        self.serve_client = (env.get("ETHRI_MP_SERVE_CLIENT") or "1").strip().lower() not in ("0", "false", "no")
        for key, value in overrides.items():
            if value is not None and hasattr(self, key):
                setattr(self, key, value)

    @property
    def capacity(self) -> int:
        return self.max_rooms * self.max_players

    def public(self) -> dict:
        return {
            "protocol": PROTO_VERSION,
            "serverName": self.server_name,
            "region": self.region,
            "maxRooms": self.max_rooms,
            "maxPlayersPerRoom": self.max_players,
            "capacityTotal": self.capacity,
            "tickHz": self.tick_hz,
            "chatMaxLen": self.chat_max_len,
            "defaultRooms": default_room_ids(self.max_rooms),
        }


def origin_allowed(origin: str | None, allowed: list[str]) -> bool:
    """No Origin header (non-browser clients) is allowed. Browser origins must match the
    allowlist; any localhost port matches a localhost entry with the same scheme."""
    if not origin:
        return True
    if "*" in allowed:
        return True
    o = origin.strip().rstrip("/").lower()
    if o in allowed:
        return True
    m = re.match(r"^(https?)://(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$", o)
    if m:
        for entry in allowed:
            em = re.match(r"^(https?)://(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$", entry)
            if em and em.group(1) == m.group(1):
                return True
    return False


_TAG_RE = re.compile(r"<[^>]*>")


def sanitize_text(raw: Any, max_len: int) -> str:
    text = raw if isinstance(raw, str) else ("" if raw is None else str(raw))
    text = unicodedata.normalize("NFC", text)
    text = "".join(ch for ch in text if ch in "\t " or unicodedata.category(ch)[0] != "C")
    text = _TAG_RE.sub("", text)
    text = text.replace("<", "").replace(">", "")
    text = re.sub(r"\s+", " ", text).strip()
    return text[:max_len].strip()


def sanitize_name(raw: Any, max_len: int, fallback: str) -> str:
    name = sanitize_text(raw, max_len * 2)
    name = re.sub(r"[^\w \-.']", "", name, flags=re.UNICODE).strip()
    return (name or fallback)[:max_len]


def _num(value: Any, default: float = 0.0, lo: float = -1e6, hi: float = 1e6) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(v):
        return default
    return round(max(lo, min(hi, v)), 3)


def _wrap_deg(v: float) -> float:
    return round((v + 180.0) % 360.0 - 180.0, 2)


class Player:
    __slots__ = ("id", "name", "ws", "room", "state", "version", "sent_version", "last_seen",
                 "chat_times", "joined_at", "send_lock", "stamp")

    def __init__(self, pid: str, name: str, ws: Any) -> None:
        self.id = pid
        self.name = name
        self.ws = ws
        self.room: Room | None = None
        self.state = {
            "x": 0.0, "y": 0.0, "z": 0.0, "yaw": 0.0, "pitch": 0.0,
            "vx": 0.0, "vy": 0.0, "vz": 0.0,
            "anim": "idle", "expression": "neutral", "avatarColor": "#4f7fd6",
        }
        self.stamp: Any = None
        self.version = 1
        self.sent_version = 0
        self.last_seen = time.monotonic()
        self.chat_times: deque[float] = deque()
        self.joined_at = time.time()
        self.send_lock = asyncio.Lock()

    def public(self) -> dict:
        out = {"id": self.id, "name": self.name, **self.state}
        if self.stamp is not None:
            out["ts"] = self.stamp
        return out

    async def send(self, payload: dict) -> bool:
        try:
            async with self.send_lock:
                await self.ws.send_text(json.dumps(payload, separators=(",", ":")))
            return True
        except Exception:
            return False


class Room:
    def __init__(self, room_id: str) -> None:
        self.id = room_id
        self.players: dict[str, Player] = {}
        self.tick = 0
        self.created_at = time.time()
        self.full_every = 20  # a full snapshot about once per second at 20 Hz

    def info(self, capacity: int) -> dict:
        return {"id": self.id, "players": len(self.players), "capacity": capacity,
                "full": len(self.players) >= capacity}


class MultiplayerHub:
    def __init__(self, config: MPConfig | None = None) -> None:
        self.config = config or MPConfig()
        self.rooms: dict[str, Room] = {}
        self.started_at = time.monotonic()
        self._next_id = 1
        self._ticker: asyncio.Task | None = None
        self.stats = {"connections": 0, "joins": 0, "rejected": 0, "chat": 0, "ticks": 0, "errors": 0}

    async def start(self) -> None:
        if self._ticker is None or self._ticker.done():
            self._ticker = asyncio.create_task(self._tick_loop())

    async def stop(self) -> None:
        if self._ticker is not None:
            self._ticker.cancel()
            try:
                await self._ticker
            except (asyncio.CancelledError, Exception):
                pass
            self._ticker = None

    # ---------- rooms ----------
    def players_total(self) -> int:
        return sum(len(r.players) for r in self.rooms.values())

    def _room_order(self) -> list[str]:
        ids = list(default_room_ids(self.config.max_rooms))
        for rid in self.rooms:
            if rid not in ids:
                ids.append(rid)
        return ids

    def room_list(self) -> list[dict]:
        cap = self.config.max_players
        out = []
        for rid in self._room_order():
            room = self.rooms.get(rid)
            out.append(room.info(cap) if room else {"id": rid, "players": 0, "capacity": cap, "full": False})
        return out

    def join(self, player: Player, requested: Any, auto: bool) -> tuple[Room | None, dict | None]:
        cfg = self.config
        if auto or requested in (None, "", "auto"):
            for rid in self._room_order():
                room = self.rooms.get(rid)
                if room is not None and len(room.players) < cfg.max_players:
                    return self._admit(room, player), None
            for rid in self._room_order():
                if rid not in self.rooms and len(self.rooms) < cfg.max_rooms:
                    return self._admit(self._create(rid), player), None
            self.stats["rejected"] += 1
            return None, {"type": "server_full", "code": "server_full",
                          "message": f"All rooms are full ({self.players_total()}/{cfg.capacity} players).",
                          "rooms": self.room_list()}
        rid = str(requested).strip().lower()
        if not ROOM_ID_RE.match(rid):
            return None, {"type": "error", "code": "bad_room",
                          "message": "Room ids use 1-32 lowercase letters, digits, '-' or '_'.",
                          "rooms": self.room_list()}
        room = self.rooms.get(rid)
        if room is None:
            if len(self.rooms) >= cfg.max_rooms:
                self.stats["rejected"] += 1
                return None, {"type": "server_full", "code": "server_full",
                              "message": f"The server already hosts its maximum of {cfg.max_rooms} rooms.",
                              "rooms": self.room_list()}
            room = self._create(rid)
        if len(room.players) >= cfg.max_players:
            self.stats["rejected"] += 1
            return None, {"type": "room_full", "code": "room_full", "room": rid,
                          "message": f"Room {rid} is full ({cfg.max_players}/{cfg.max_players}).",
                          "rooms": self.room_list()}
        return self._admit(room, player), None

    def _create(self, rid: str) -> Room:
        room = Room(rid)
        self.rooms[rid] = room
        return room

    def _admit(self, room: Room, player: Player) -> Room:
        room.players[player.id] = player
        player.room = room
        player.sent_version = 0
        self.stats["joins"] += 1
        return room

    def leave(self, player: Player) -> Room | None:
        room = player.room
        if room is None:
            return None
        room.players.pop(player.id, None)
        player.room = None
        if not room.players:
            self.rooms.pop(room.id, None)
        return room

    def new_player_id(self) -> str:
        pid = f"p{self._next_id}"
        self._next_id += 1
        return pid

    # ---------- tick ----------
    async def _tick_loop(self) -> None:
        interval = 1.0 / self.config.tick_hz
        next_at = time.monotonic()
        while True:
            next_at += interval
            delay = next_at - time.monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            else:
                next_at = time.monotonic()
            try:
                await self.tick_once()
            except Exception:
                self.stats["errors"] += 1

    async def tick_once(self) -> None:
        self.stats["ticks"] += 1
        now = time.monotonic()
        for room in list(self.rooms.values()):
            room.tick += 1
            for player in list(room.players.values()):
                if now - player.last_seen > self.config.idle_timeout:
                    try:
                        await player.ws.close(code=4000, reason="idle timeout")
                    except Exception:
                        pass
                    left = self.leave(player)
                    if left is not None and left.players:
                        await self.broadcast(left, {"type": "player_leave", "playerId": player.id,
                                                    "room": left.id, "reason": "timeout"})
            if not room.players:
                continue
            full = room.tick % room.full_every == 0
            changed = [p for p in room.players.values() if full or p.version != p.sent_version]
            if not changed:
                continue
            payload = {
                "type": "snapshot",
                "room": room.id,
                "tick": room.tick,
                "full": full,
                "t": round(time.time() * 1000),
                "players": [p.public() for p in changed],
            }
            for p in changed:
                p.sent_version = p.version
            await self.broadcast(room, payload)

    async def broadcast(self, room: Room, payload: dict, exclude: str | None = None) -> None:
        targets = [p for p in room.players.values() if p.id != exclude]
        if targets:
            await asyncio.gather(*(p.send(payload) for p in targets), return_exceptions=True)

    # ---------- messages ----------
    def apply_state(self, player: Player, msg: dict) -> None:
        s = player.state
        for key in ("x", "y", "z"):
            if key in msg:
                s[key] = _num(msg[key], s[key])
        for key in ("vx", "vy", "vz"):
            if key in msg:
                s[key] = _num(msg[key], s[key], -500, 500)
        if "yaw" in msg:
            s["yaw"] = _wrap_deg(_num(msg["yaw"], s["yaw"], -1e6, 1e6))
        if "pitch" in msg:
            s["pitch"] = _num(msg["pitch"], s["pitch"], -90, 90)
        if "anim" in msg:
            anim = str(msg["anim"])
            s["anim"] = anim if anim in ANIMS else "idle"
        if "expression" in msg:
            s["expression"] = sanitize_text(msg["expression"], 24).lower() or "neutral"
        if "avatarColor" in msg and isinstance(msg["avatarColor"], str) and COLOR_RE.match(msg["avatarColor"]):
            s["avatarColor"] = msg["avatarColor"].lower()
        if "name" in msg:
            player.name = sanitize_name(msg["name"], self.config.name_max_len, player.name)
        ts = msg.get("ts")
        if isinstance(ts, (int, float)) and math.isfinite(ts):
            player.stamp = ts
        player.version += 1

    def chat_allowed(self, player: Player) -> bool:
        now = time.monotonic()
        while player.chat_times and now - player.chat_times[0] > self.config.chat_window:
            player.chat_times.popleft()
        if len(player.chat_times) >= self.config.chat_burst:
            return False
        player.chat_times.append(now)
        return True

    def health(self) -> dict:
        return {
            "status": "ok",
            "uptime_s": round(time.monotonic() - self.started_at, 1),
            "rooms_active": len(self.rooms),
            "players_total": self.players_total(),
            "capacity_total": self.config.capacity,
            "server_name": self.config.server_name,
            "region": self.config.region,
        }


# ---------------------------------------------------------------- FastAPI wiring

def install_multiplayer(app: FastAPI, hub: MultiplayerHub | None = None, manage_lifecycle: bool = True) -> MultiplayerHub:
    hub = hub or MultiplayerHub()
    app.state.mp_hub = hub
    cfg = hub.config

    def cors_headers(request: Request) -> dict:
        origin = request.headers.get("origin")
        if origin and origin_allowed(origin, cfg.allowed_origins):
            return {"Access-Control-Allow-Origin": origin, "Vary": "Origin",
                    "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "*"}
        return {}

    if manage_lifecycle:
        app.router.add_event_handler("startup", hub.start)
        app.router.add_event_handler("shutdown", hub.stop)

    @app.get("/healthz")
    async def healthz(request: Request):
        return JSONResponse(hub.health(), headers=cors_headers(request))

    @app.get("/api/mp/rooms")
    async def rooms(request: Request):
        return JSONResponse({
            "serverName": cfg.server_name,
            "region": cfg.region,
            "rooms": hub.room_list(),
            "playersTotal": hub.players_total(),
            "capacityTotal": cfg.capacity,
            "config": cfg.public(),
        }, headers=cors_headers(request))

    @app.get("/api/mp/config")
    async def mp_config(request: Request):
        return JSONResponse(cfg.public(), headers=cors_headers(request))

    @app.options("/api/mp/{rest:path}")
    @app.options("/healthz")
    async def preflight(request: Request, rest: str = ""):
        return Response(status_code=204, headers=cors_headers(request))

    @app.websocket("/mp")
    async def mp_socket(ws: WebSocket):
        if not origin_allowed(ws.headers.get("origin"), cfg.allowed_origins):
            await ws.close(code=4403, reason="origin not allowed")
            return
        await hub.start()
        await ws.accept()
        hub.stats["connections"] += 1
        player = Player(hub.new_player_id(), "", ws)
        try:
            await _session(hub, player, ws)
        except WebSocketDisconnect:
            pass
        except Exception:
            hub.stats["errors"] += 1
        finally:
            room = hub.leave(player)
            if room is not None and room.players:
                await hub.broadcast(room, {"type": "player_leave", "playerId": player.id, "room": room.id,
                                           "reason": "disconnect"})

    return hub


async def _session(hub: MultiplayerHub, player: Player, ws: WebSocket) -> None:
    cfg = hub.config
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=10.0)
    except asyncio.TimeoutError:
        await player.send({"type": "error", "code": "hello_timeout", "message": "Send hello first."})
        await ws.close(code=4001)
        return
    hello = _parse(raw)
    if not hello or hello.get("type") not in ("hello", "join_auto"):
        await player.send({"type": "error", "code": "expected_hello", "message": "First message must be hello."})
        await ws.close(code=4002)
        return
    player.name = sanitize_name(hello.get("name"), cfg.name_max_len, f"Player {player.id[1:]}")
    if isinstance(hello.get("avatarColor"), str) and COLOR_RE.match(hello["avatarColor"]):
        player.state["avatarColor"] = hello["avatarColor"].lower()
    auto = hello.get("type") == "join_auto" or bool(hello.get("auto")) or hello.get("room") in (None, "", "auto")
    room, rejection = hub.join(player, hello.get("room"), auto)
    if room is None:
        await player.send(rejection or {"type": "error", "code": "join_failed"})
        await ws.close(code=4003)
        return
    others = [p.public() for p in room.players.values() if p.id != player.id]
    await player.send({
        "type": "welcome",
        "playerId": player.id,
        "name": player.name,
        "room": room.id,
        "players": others,
        "rooms": hub.room_list(),
        "config": cfg.public(),
        "serverTime": round(time.time() * 1000),
    })
    await hub.broadcast(room, {"type": "player_join", "room": room.id, "player": player.public()}, exclude=player.id)

    while True:
        message = await ws.receive()
        if message.get("type") == "websocket.disconnect":
            return
        raw = message.get("text")
        if raw is None:
            continue
        player.last_seen = time.monotonic()
        if len(raw) > MAX_MESSAGE_BYTES:
            await player.send({"type": "error", "code": "too_large", "message": "Message too large."})
            continue
        msg = _parse(raw)
        if not msg:
            await player.send({"type": "error", "code": "bad_json", "message": "Expected a JSON object."})
            continue
        kind = msg.get("type")
        if kind == "state":
            if player.room is not None:
                hub.apply_state(player, msg)
        elif kind == "chat":
            await _handle_chat(hub, player, msg)
        elif kind == "ping":
            await player.send({"type": "pong", "t": msg.get("t"), "serverTime": round(time.time() * 1000)})
        elif kind in ("hello", "join_auto"):
            await player.send({"type": "error", "code": "already_joined", "message": "Already in a room."})
        elif kind == "leave":
            await ws.close(code=1000)
            return
        elif kind == "rooms":
            await player.send({"type": "rooms", "rooms": hub.room_list()})
        else:
            await player.send({"type": "error", "code": "unknown_type",
                               "message": f"Unknown message type {str(kind)[:32]}."})


async def _handle_chat(hub: MultiplayerHub, player: Player, msg: dict) -> None:
    room = player.room
    if room is None:
        return
    text = sanitize_text(msg.get("text"), hub.config.chat_max_len)
    if not text:
        await player.send({"type": "error", "code": "empty_chat", "message": "Chat message is empty."})
        return
    if not hub.chat_allowed(player):
        await player.send({"type": "chat_limited", "code": "rate_limited",
                           "message": "You are sending messages too quickly. Wait a moment."})
        return
    hub.stats["chat"] += 1
    await hub.broadcast(room, {"type": "chat", "room": room.id, "playerId": player.id, "name": player.name,
                               "text": text, "t": round(time.time() * 1000)})


def _parse(raw: Any) -> dict | None:
    if not isinstance(raw, str):
        return None
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def create_app(config: MPConfig | None = None) -> FastAPI:
    """Standalone multiplayer app (cloud hosting). Optionally serves the Ethri web client."""
    cfg = config or MPConfig()
    app = FastAPI(title="Ethri Multiplayer", version=str(PROTO_VERSION))
    hub = install_multiplayer(app, MultiplayerHub(cfg))

    @app.get("/mp-info")
    async def root():
        return {"service": "ethri-multiplayer", **hub.health(), "websocket": "/mp"}

    if cfg.serve_client and FRONTEND.is_dir():
        from fastapi.staticfiles import StaticFiles
        app.mount("/", StaticFiles(directory=str(FRONTEND), html=True), name="frontend")
    else:
        @app.get("/")
        async def info():
            return {"service": "ethri-multiplayer", **hub.health(), "websocket": "/mp"}
    return app


def main(argv: list[str] | None = None) -> None:
    import uvicorn
    parser = argparse.ArgumentParser(description="Ethri multiplayer server (Town Square rooms)")
    parser.add_argument("--host", default=os.environ.get("ETHRI_MP_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int,
                        default=int(os.environ.get("PORT") or os.environ.get("ETHRI_MP_PORT") or 8765))
    args = parser.parse_args(argv)
    cfg = MPConfig()
    print(f"Ethri multiplayer on {args.host}:{args.port}  rooms={cfg.max_rooms} x {cfg.max_players} players "
          f"= {cfg.capacity}  tick={cfg.tick_hz} Hz", flush=True)
    uvicorn.run(create_app(cfg), host=args.host, port=args.port, log_level="info",
                ws_max_size=MAX_MESSAGE_BYTES * 4, timeout_keep_alive=30)


if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))
    main()
