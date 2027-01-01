"""Agent Link gateway. Tokens stay in memory. No browser origin from another site is accepted."""
from __future__ import annotations

import io
import logging
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["MESHFORGE_DATA"] = tempfile.mkdtemp(prefix="mf-v12-")
os.environ.setdefault("MESHFORGE_HOST", "127.0.0.1")

from fastapi.testclient import TestClient

from meshforge.agent_gateway import is_local_host
from meshforge.server import app


def test_local_helper():
    assert is_local_host("127.0.0.1")
    assert is_local_host("localhost")
    assert is_local_host("::1")
    assert not is_local_host("8.8.8.8")
    assert not is_local_host("")


def test_token_scopes_and_no_log():
    log = io.StringIO()
    handler = logging.StreamHandler(log)
    logging.getLogger().addHandler(handler)
    client = TestClient(app)
    try:
        refused = client.post("/api/agent/tokens", json={"scopes": ["build"]})
        assert refused.status_code == 403, refused.text
        minted = client.post("/api/agent/tokens", json={"scopes": ["world:read", "play"]})
        assert minted.status_code == 200, minted.text
        body = minted.json()
        assert body["scopes"] == ["world:read", "play"]
        assert isinstance(body["token"], str) and len(body["token"]) > 20
        assert body["token"] not in log.getvalue()
        # Agent names are configurable now: any local agent may get build when the owner allows builders.
        stranger = client.post("/api/agent/tokens", json={"name": "Other Bot", "scopes": ["play", "build"], "allowBuilder": True})
        assert stranger.status_code == 200, stranger.text
        no_allow = client.post("/api/agent/tokens", json={"name": "Other Bot", "scopes": ["play", "build"]})
        assert no_allow.status_code == 403, no_allow.text
        builder = client.post("/api/agent/tokens", json={"name": "Grok Bot", "scopes": ["play", "build"], "allowBuilder": True})
        assert builder.status_code == 200
        assert "build" in builder.json()["scopes"]
        assert builder.json()["token"] not in log.getvalue()
    finally:
        logging.getLogger().removeHandler(handler)


def test_origin_and_relay():
    client = TestClient(app)
    token = client.post("/api/agent/tokens", json={}).json()["token"]
    with client.websocket_connect("/agent/link", headers={"origin": "https://evil.example"}) as denied:
        refused = denied.receive_json()
        assert refused["ok"] is False and refused["code"] == "SCOPE"
        assert refused["t"] != "welcome"

    with client.websocket_connect("/agent/host", headers={"origin": "http://127.0.0.1:8000"}) as host:
        with client.websocket_connect("/agent/link", headers={"origin": "http://127.0.0.1:8000"}) as link:
            link.send_json({"t": "hello", "token": token, "agent": {"name": "Grok Bot"}, "proto": 1})
            welcome = link.receive_json()
            assert welcome["t"] == "welcome"
            assert welcome["scopes"] == ["world:read", "play"]
            assert welcome["session"] == "local"
            assert "token" not in welcome
            link.send_json({"t": "call", "id": 1, "op": "body.bind", "args": {"spawnCompanion": True, "role": "companion"}})
            forwarded = host.receive_json()
            if forwarded.get("t") == "host.welcome":
                forwarded = host.receive_json()
            assert forwarded["op"] == "body.bind"
            assert forwarded["principal"]["scopes"] == ["world:read", "play"]
            assert forwarded["principal"]["kind"] == "agent"
            assert forwarded["principal"]["role"] == "central"
            assert forwarded["principal"]["name"] == "Grok Bot"
            assert "token" not in forwarded
            host.send_json({"t": "result", "id": 1, "session": forwarded["session"], "ok": True, "bodyId": "comp_1", "v": 3})
            result = link.receive_json()
            assert result["ok"] is True and result["bodyId"] == "comp_1"
            huge = "x" * (70 * 1024)
            link.send_text(huge)
            err = link.receive_json()
            assert err["code"] == "INVALID"


def test_any_agent_name_can_link():
    # Was test_only_grok_bot_can_link: external agents (Antigravity etc.) now connect under their own name.
    client = TestClient(app)
    token = client.post("/api/agent/tokens", json={}).json()["token"]
    with client.websocket_connect("/agent/link") as link:
        link.send_json({"t": "hello", "token": token, "agent": {"name": "Antigravity"}, "proto": 1})
        msg = link.receive_json()
        assert msg["t"] == "welcome" and msg["agent"] == "Antigravity"
    with client.websocket_connect("/agent/link") as link:
        link.send_json({"t": "hello", "token": token, "proto": 1})
        msg = link.receive_json()
        assert msg["t"] == "welcome" and msg["agent"] == "External Agent"


def test_bad_token():
    client = TestClient(app)
    with client.websocket_connect("/agent/link") as link:
        link.send_json({"t": "hello", "token": "nope", "agent": {"name": "x"}, "proto": 1})
        msg = link.receive_json()
        assert msg["ok"] is False and msg["code"] == "SCOPE"
        assert "hint" in msg
