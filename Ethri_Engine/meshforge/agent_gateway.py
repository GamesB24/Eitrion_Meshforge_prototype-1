"""Agent Link gateway. Dev tokens live in memory. The page and external agents meet here.

Localhost only. No OAuth in this slice. Original MIT code.
"""
from __future__ import annotations

import json
import secrets
import time
from urllib.parse import urlparse

from fastapi import APIRouter, Body, HTTPException, Request, WebSocket, WebSocketDisconnect

router = APIRouter()

MAX_BYTES = 64 * 1024
TOKEN_TTL = 8 * 3600
LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}
# Any local agent may open Agent Link under its own name (Antigravity, Claude, a script).
# A missing name falls back to this label. Build / admin still need a token minted with allowBuilder.
DEFAULT_AGENT_NAME = "External Agent"
CENTRAL_AGENT_NAME = "Grok Bot"  # kept for older callers; no longer required in hello
# Close code sent to a page tab that another MeshForge tab replaced as the Agent Link host.
HOST_SUPERSEDED = 4001

# token string -> record. Never written to disk and never logged.
_tokens: dict[str, dict] = {}
_host: WebSocket | None = None
_links: dict[str, WebSocket] = {}
_buckets: dict[str, "Bucket"] = {}
_host_tab: str | None = None
_host_since: float | None = None
_host_state: dict = {}
_link_info: dict[str, dict] = {}


class Bucket:
    def __init__(self, rate: float = 20.0, capacity: float = 20.0):
        self.rate = rate
        self.capacity = capacity
        self.tokens = capacity
        self.updated = time.monotonic()

    def allow(self) -> bool:
        now = time.monotonic()
        self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
        self.updated = now
        if self.tokens < 1:
            return False
        self.tokens -= 1
        return True


def is_local_host(host: str | None) -> bool:
    return (host or "") in LOCAL_HOSTS


def _origin_ok(websocket: WebSocket) -> bool:
    origin = websocket.headers.get("origin")
    if not origin:
        return True
    parsed = urlparse(origin)
    return parsed.scheme in ("http", "https") and (parsed.hostname or "") in {"127.0.0.1", "localhost"}


def _clean_scopes(raw, allow_builder: bool, name: str) -> list[str]:
    if not raw:
        return ["world:read", "play"]
    wanted = [str(s) for s in raw if str(s) in {"world:read", "play", "build", "admin", "generate", "script"}]
    if not wanted:
        wanted = ["world:read", "play"]
    blocked = [s for s in wanted if s in {"build", "admin"}]
    if blocked and not allow_builder:
        raise HTTPException(403, "build and admin need the world owner to tick 'Let agents place things' (allowBuilder)")
    return wanted


@router.post("/api/agent/tokens")
def mint_token(request: Request, body: dict = Body(default_factory=dict)):
    host = request.client.host if request.client else ""
    if not is_local_host(host):
        raise HTTPException(403, "Dev tokens are minted on localhost only")
    allow_builder = bool(body.get("allowBuilder"))
    name = str(body.get("name") or "agent")[:80]
    scopes = _clean_scopes(body.get("scopes"), allow_builder, name)
    token = secrets.token_urlsafe(32)
    expires = time.time() + TOKEN_TTL
    _tokens[token] = {"scopes": scopes, "expires": expires, "id": "agent_" + secrets.token_hex(4), "name": name}
    return {"token": token, "scopes": scopes, "expires": expires}


async def _read(websocket: WebSocket):
    message = await websocket.receive()
    if message.get("type") == "websocket.disconnect":
        return None
    text = message.get("text")
    if text is None and message.get("bytes") is not None:
        blob = message["bytes"]
        if len(blob) > MAX_BYTES:
            await websocket.send_json({
                "t": "error", "ok": False, "code": "INVALID",
                "message": "Message is over 64 KB.",
                "hint": "send a smaller frame",
            })
            return {"_drop": True}
        text = blob.decode("utf-8", "replace")
    if text is None:
        return {"_drop": True}
    if len(text.encode("utf-8")) > MAX_BYTES:
        await websocket.send_json({
            "t": "error", "ok": False, "code": "INVALID",
            "message": "Message is over 64 KB.",
            "hint": "send a smaller frame",
        })
        return {"_drop": True}
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        await websocket.send_json({
            "t": "error", "ok": False, "code": "INVALID",
            "message": "The frame was not JSON.",
            "hint": "send a JSON text frame",
        })
        return {"_drop": True}


def _lookup(token: str):
    rec = _tokens.get(token or "")
    if not rec or rec["expires"] < time.time():
        return None
    return rec


def _tab_of(websocket: WebSocket) -> str:
    return str(websocket.query_params.get("tab") or "")[:64]


async def _supersede(previous: WebSocket) -> None:
    """Tell the older tab it lost Agent Link, then close it with a code it will not reconnect from."""
    try:
        await previous.send_json({
            "t": "host.superseded", "ok": False, "code": "SUPERSEDED",
            "message": "Another MeshForge tab took Agent Link control.",
            "hint": "use this tab's Take Agent Link control button to bring it back",
        })
    except Exception:
        pass
    try:
        await previous.close(code=HOST_SUPERSEDED)
    except Exception:
        pass


@router.websocket("/agent/host")
async def agent_host(websocket: WebSocket):
    global _host, _host_tab, _host_since, _host_state
    if not _origin_ok(websocket):
        await websocket.accept()
        await websocket.send_json({
            "t": "error", "ok": False, "code": "SCOPE",
            "message": "This origin is not the MeshForge page.",
            "hint": "connect from 127.0.0.1",
        })
        await websocket.close(code=1008)
        return
    await websocket.accept()
    tab = _tab_of(websocket)
    previous = _host
    # The newest page connection owns Agent Link. The tab it replaces is told so (close code 4001)
    # and stops reconnecting until the person clicks "Take Agent Link control" in that tab.
    _host = websocket
    _host_tab = tab or None
    _host_since = time.time()
    _host_state = {}
    try:
        await websocket.send_json({"t": "host.welcome", "tab": tab})
    except Exception:
        pass
    if previous is not None and previous is not websocket:
        await _supersede(previous)
    try:
        while True:
            msg = await _read(websocket)
            if msg is None:
                break
            if msg.get("_drop"):
                continue
            if msg.get("t") == "host.state":
                if _host is websocket:
                    state = msg.get("state")
                    _host_state = state if isinstance(state, dict) else {}
                continue
            session = msg.get("session")
            link = _links.get(session) if session else None
            if link is None and len(_links) == 1:
                link = next(iter(_links.values()))
            if link is not None:
                try:
                    await link.send_json(msg)
                except Exception:
                    pass
    except WebSocketDisconnect:
        pass
    finally:
        if _host is websocket:
            _host = None
            _host_tab = None
            _host_since = None
            _host_state = {}


@router.websocket("/agent/link")
async def agent_link(websocket: WebSocket):
    if not _origin_ok(websocket):
        await websocket.accept()
        await websocket.send_json({
            "t": "error", "ok": False, "code": "SCOPE",
            "message": "This origin is not the MeshForge page.",
            "hint": "connect from 127.0.0.1",
        })
        await websocket.close(code=1008)
        return
    await websocket.accept()
    hello = await _read(websocket)
    if not hello or hello.get("_drop") or hello.get("t") != "hello":
        await websocket.send_json({
            "t": "error", "ok": False, "code": "INVALID",
            "message": "The first message must be hello.",
            "hint": "send {t:hello, token, agent:{name}, proto:1}",
        })
        await websocket.close()
        return
    rec = _lookup(str(hello.get("token") or ""))
    if not rec:
        await websocket.send_json({
            "t": "error", "ok": False, "code": "SCOPE",
            "message": "The token was refused.",
            "hint": "mint a dev token on this computer. Tokens stay on localhost.",
        })
        await websocket.close()
        return
    agent = hello.get("agent") if isinstance(hello.get("agent"), dict) else {}
    agent_name = str(agent.get("name") or "").strip()[:80]
    if not agent_name:
        minted = str(rec.get("name") or "").strip()
        agent_name = minted if minted and minted != "agent" else DEFAULT_AGENT_NAME
    session = "s_" + secrets.token_hex(4)
    _links[session] = websocket
    _buckets[session] = Bucket()
    _link_info[session] = {"name": agent_name, "scopes": list(rec["scopes"]), "connectedAt": time.time()}
    await websocket.send_json({
        "t": "welcome",
        "agent": agent_name,
        "session": "local",
        "scopes": list(rec["scopes"]),
        "v": 0,
        "link": session,
    })
    try:
        while True:
            msg = await _read(websocket)
            if msg is None:
                break
            if not msg or msg.get("_drop"):
                continue
            if not _buckets[session].allow():
                await websocket.send_json({
                    "t": "result", "id": msg.get("id"), "ok": False, "code": "RATE",
                    "message": "Too many messages.",
                    "hint": "stay under 20 messages per second",
                })
                continue
            if _host is None:
                await websocket.send_json({
                    "t": "result", "id": msg.get("id"), "ok": False, "code": "NOT_PLAYING",
                    "message": "The MeshForge page is not connected.",
                    "hint": "open MeshForge and turn on Allow agents",
                })
                continue
            forwarded = {k: v for k, v in msg.items() if k != "token"}
            forwarded["session"] = session
            forwarded["principal"] = {
                "id": rec["id"],
                "kind": "agent",
                "role": "central",
                "scopes": list(rec["scopes"]),
                "name": agent_name,
            }
            try:
                await _host.send_json(forwarded)
            except Exception:
                await websocket.send_json({
                    "t": "result", "id": msg.get("id"), "ok": False, "code": "NOT_PLAYING",
                    "message": "The page socket closed.",
                    "hint": "reload MeshForge and turn on Allow agents",
                })
    except WebSocketDisconnect:
        pass
    finally:
        _links.pop(session, None)
        _buckets.pop(session, None)
        _link_info.pop(session, None)


def _server_port(request: Request) -> int | None:
    try:
        from .server import RUNTIME
        if RUNTIME.get("port"):
            return int(RUNTIME["port"])
    except Exception:
        pass
    return request.url.port


@router.get("/api/agent/status")
def agent_status(request: Request):
    """What an external agent needs before connecting: port, page host, project, play state, agents."""
    port = _server_port(request)
    state = dict(_host_state) if _host is not None else {}
    base = f"ws://127.0.0.1:{port}" if port else ""
    projects = []
    try:
        from .server import _project_files
        projects = [{"name": p["name"], "id": p["id"], "url": p["url"]} for p in _project_files()]
    except Exception:
        projects = []
    return {
        "ok": True,
        "port": port,
        "hostConnected": _host is not None,
        "hostTab": _host_tab,
        "hostSince": _host_since,
        "activeProject": state.get("project"),
        "playing": bool(state.get("playing")),
        "mode": "play" if state.get("playing") else ("editor" if _host is not None else None),
        "playMode": state.get("mode"),
        "allowAgents": state.get("allowAgents"),
        "companionId": state.get("companionId"),
        "characterId": state.get("characterId"),
        "actors": state.get("actors") or [],
        "agents": [{"session": k, **v} for k, v in _link_info.items()],
        "projects": projects,
        "wsHost": base + "/agent/host" if base else None,
        "wsLink": base + "/agent/link" if base else None,
    }
