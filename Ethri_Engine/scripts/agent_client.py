"""Agent Link client for MeshForge / Ethri, in Python. No Node.js needed. Original MIT code.

Needs only the packages in requirements-core.txt (websockets).

  python scripts/agent_client.py status
  python scripts/agent_client.py world   --name Antigravity
  python scripts/agent_client.py play    --name Antigravity
  python scripts/agent_client.py bind    --name Antigravity [--body capsule_2]
  python scripts/agent_client.py move    --name Antigravity --to -6,0,-4
  python scripts/agent_client.py say     --name Antigravity --text "Hello"
  python scripts/agent_client.py call world.summary
  python scripts/agent_client.py demo    --name Antigravity

The port is found automatically: --url, else .meshforge-runtime.json written by the server,
else 8000..8020 are tried. Every command prints one JSON result.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def http_json(url: str, body: dict | None = None, timeout: float = 5.0):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="GET" if body is None else "POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))


def find_server(url: str | None) -> str:
    if url:
        return url.rstrip("/")
    candidates = []
    runtime = ROOT / ".meshforge-runtime.json"
    if runtime.is_file():
        try:
            candidates.append(json.loads(runtime.read_text())["url"])
        except Exception:
            pass
    candidates += [f"http://127.0.0.1:{p}" for p in range(8000, 8021)]
    for base in candidates:
        try:
            http_json(base + "/api/agent/status", timeout=1.5)
            return base
        except Exception:
            continue
    raise SystemExit("No MeshForge server found on ports 8000-8020. Start it with: python -m meshforge.server")


class Link:
    def __init__(self, base: str, name: str, build: bool = False):
        self.base = base
        self.name = name
        self.build = build
        self.ws = None
        self.seq = 0
        self.events: list[dict] = []
        self.welcome: dict | None = None

    async def __aenter__(self):
        try:
            from websockets.asyncio.client import connect
        except ImportError:  # websockets < 13
            from websockets import connect  # type: ignore
        scopes = ["world:read", "play"] + (["build"] if self.build else [])
        tok = http_json(self.base + "/api/agent/tokens", {"name": self.name, "scopes": scopes, "allowBuilder": self.build})
        self.ws = await connect(self.base.replace("http", "ws", 1) + "/agent/link", max_size=2 ** 20)
        await self.ws.send(json.dumps({"t": "hello", "token": tok["token"], "agent": {"name": self.name}, "proto": 1}))
        first = json.loads(await asyncio.wait_for(self.ws.recv(), 10))
        if first.get("t") != "welcome":
            raise SystemExit(json.dumps({"ok": False, "error": first}))
        self.welcome = first
        return self

    async def __aexit__(self, *exc):
        if self.ws is not None:
            await self.ws.close()

    async def call(self, op: str, args: dict | None = None, timeout: float = 30.0) -> dict:
        self.seq += 1
        cid = self.seq
        await self.ws.send(json.dumps({"t": "call", "id": cid, "op": op, "args": args or {}}))
        deadline = asyncio.get_event_loop().time() + timeout
        while True:
            left = deadline - asyncio.get_event_loop().time()
            if left <= 0:
                return {"ok": False, "code": "TIMEOUT", "message": f"No reply to {op}."}
            msg = json.loads(await asyncio.wait_for(self.ws.recv(), left))
            if msg.get("t") == "event":
                self.events.append(msg)
                continue
            if msg.get("t") in ("result", "error") and (msg.get("id") == cid or msg.get("t") == "error"):
                return msg

    async def wait_intent(self, intent_id: str, timeout: float = 25.0) -> dict:
        for ev in self.events:
            if ev.get("data", {}).get("intentId") == intent_id:
                return ev
        deadline = asyncio.get_event_loop().time() + timeout
        while True:
            left = deadline - asyncio.get_event_loop().time()
            if left <= 0:
                return {"name": "timeout"}
            try:
                msg = json.loads(await asyncio.wait_for(self.ws.recv(), left))
            except asyncio.TimeoutError:
                return {"name": "timeout"}
            if msg.get("t") == "event":
                self.events.append(msg)
                if msg.get("name") in ("intent.done", "intent.failed") and msg.get("data", {}).get("intentId") == intent_id:
                    return msg

    async def act(self, body: str, intent: dict) -> dict:
        await self.call("subscribe", {"events": ["intent.done", "intent.failed"]})
        res = await self.call("act", {"bodyId": body, "intent": intent})
        if not res.get("ok"):
            return res
        done = await self.wait_intent(res["intentId"])
        return {"ok": done.get("name") == "intent.done", "act": res, "event": done}


def pick_body(status: dict, explicit: str | None) -> str | None:
    if explicit:
        return explicit
    if status.get("companionId"):
        return status["companionId"]
    for a in status.get("actors") or []:
        if a.get("type") == "ai_agent":
            return a["id"]
    return None


def parse_vec(text: str) -> list[float]:
    parts = [float(v) for v in text.replace(" ", "").split(",")]
    if len(parts) == 2:
        return [parts[0], 0.0, parts[1]]
    if len(parts) != 3:
        raise SystemExit("--to / --target needs x,y,z or x,z")
    return parts


async def run(args) -> dict:
    base = find_server(args.url)
    if args.cmd == "status":
        return http_json(base + "/api/agent/status")
    if args.cmd == "projects":
        return {"ok": True, "projects": http_json(base + "/api/projects")}
    async with Link(base, args.name, build=args.build) as link:
        out: dict = {"ok": True, "server": base, "agent": link.welcome.get("agent"), "scopes": link.welcome.get("scopes")}
        if args.cmd in ("connect", "ping"):
            out["summary"] = await link.call("world.summary")
            return out
        if args.cmd == "world":
            out["summary"] = await link.call("world.summary")
            out["perceive"] = await link.call("perceive", {"format": args.format})
            return out
        if args.cmd == "play":
            out["play"] = await link.call("play.start")
            return out
        if args.cmd == "stop":
            out["play"] = await link.call("play.stop")
            return out
        if args.cmd == "call":
            out["result"] = await link.call(args.op, json.loads(args.args or "{}"))
            return out
        status = http_json(base + "/api/agent/status")
        body = pick_body(status, args.body)
        if args.cmd == "bind":
            out["bind"] = await link.call("body.bind", {"actorId": body} if body else {"spawnCompanion": True})
            return out
        if not body:
            return {**out, "ok": False, "error": "No companion body found. Pass --body <actor id>."}
        bound = await link.call("body.bind", {"actorId": body})
        out["bind"] = bound
        if args.cmd != "bind" and not bound.get("ok") and bound.get("code") != "TAKEN":
            return {**out, "ok": False}
        body = bound.get("bodyId") or body
        if args.cmd == "move":
            out["move"] = await link.act(body, {"kind": "move_to", "pos": parse_vec(args.to)})
        elif args.cmd == "say":
            out["say"] = await link.act(body, {"kind": "say", "text": args.text})
        elif args.cmd == "demo":
            out["say"] = await link.act(body, {"kind": "say", "text": f"Hello from {args.name}"})
            out["emote"] = await link.act(body, {"kind": "emote", "expression": "smile"})
            if args.to:
                out["move"] = await link.act(body, {"kind": "move_to", "pos": parse_vec(args.to)})
            out["perceive"] = await link.call("perceive", {"format": "text"})
        for key in ("play", "bind", "move", "say", "emote", "result", "summary"):
            if isinstance(out.get(key), dict) and out[key].get("ok") is False and not (key == "bind" and out[key].get("code") == "TAKEN"):
                out["ok"] = False
        return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="Connect a Python agent to MeshForge / Ethri over Agent Link.")
    ap.add_argument("cmd", choices=["status", "projects", "connect", "ping", "world", "play", "stop", "bind", "move", "say", "call", "demo"])
    ap.add_argument("op", nargs="?", help="for 'call': the op name, e.g. world.summary")
    ap.add_argument("--args", default="{}", help="for 'call': JSON args")
    ap.add_argument("--url", default=None, help="server URL, e.g. http://127.0.0.1:8001")
    ap.add_argument("--name", default="External Agent", help="agent name shown in MeshForge")
    ap.add_argument("--body", default=None, help="companion actor id (default: the play config companion)")
    ap.add_argument("--to", default=None, help="move target x,y,z")
    ap.add_argument("--text", default="Hello", help="text for say")
    ap.add_argument("--format", default="text", choices=["text", "json"])
    ap.add_argument("--build", action="store_true", help="ask for the build scope (the project must allow builder agents)")
    args = ap.parse_args(argv)
    if args.cmd == "move" and not args.to:
        raise SystemExit("move needs --to x,y,z")
    result = asyncio.run(run(args))
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result.get("ok", True) else 1


if __name__ == "__main__":
    sys.exit(main())
