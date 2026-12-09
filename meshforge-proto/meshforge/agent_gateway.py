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
# Until sign-in exists, only the owner's Grok Bot may open Agent Link.
CENTRAL_AGENT_NAME = "Grok Bot"

# token string -> record. Never written to disk and never logged.
_tokens: dict[str, dict] = {}
_host: WebSocket | None = None
_links: dict[str, WebSocket] = {}
_buckets: dict[str, "Bucket"] = {}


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
        raise HTTPException(403, "build and admin need the world owner to allow Grok Bot to place things")
    if blocked and name != CENTRAL_AGENT_NAME:
        raise HTTPException(403, "build and admin go only to the world owner and the central agent")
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


@router.websocket("/agent/host")
async def agent_host(websocket: WebSocket):
    global _host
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
    previous = _host
    _host = websocket
    if previous is not None and previous is not websocket:
        try:
            await previous.close()
        except Exception:
            pass
    try:
        while True:
            msg = await _read(websocket)
            if msg is None:
                break
            if msg.get("_drop"):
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
    if str(agent.get("name") or "") != CENTRAL_AGENT_NAME:
        await websocket.send_json({
            "t": "error", "ok": False, "code": "SCOPE",
            "message": "Only the owner's Grok Bot can use Agent Link until sign-in exists.",
            "hint": "connect as Grok Bot from this computer",
        })
        await websocket.close()
        return
    session = "s_" + secrets.token_hex(4)
    _links[session] = websocket
    _buckets[session] = Bucket()
    await websocket.send_json({
        "t": "welcome",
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
                "name": CENTRAL_AGENT_NAME,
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
