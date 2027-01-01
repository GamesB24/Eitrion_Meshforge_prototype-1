"""Ethri Hub: hive-mind state and @mention routing for multiple AI agents.

Mounted on Ethri's FastAPI server (meshforge/server.py):
    GET    /api/hub/state
    GET    /api/hub/events?since=N          poll for mentions / abort signals (external agents)
    POST   /api/hub/agents                  register / spawn an agent {name, color?, task?, external?}
    DELETE /api/hub/agents/{id}
    POST   /api/hub/agents/{id}/task        {task}
    POST   /api/hub/agents/{id}/progress    {progress, done?, status?}
    POST   /api/hub/agents/{id}/abort       {reason?, pivot?}
    POST   /api/hub/lead/{id}               make an agent in charge
    POST   /api/hub/chat                    {text, from?}
    POST   /api/hub/demo                    load the sample hive
    POST   /api/hub/reset                   back to Lead only
    WS     /hub                             live push: state, mention, abort, pivot, chat

Everything is deterministic and local: no AI provider, no network calls. Original MIT code.
"""
from __future__ import annotations

import asyncio
import re
import time
from typing import Any

from fastapi import Body, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse

LEAD_COLOR = "#f59e0b"
PALETTE = {
    "terrain": "#3b82f6",
    "gameplay": "#22c55e",
    "assets": "#a855f7",
    "lighting": "#eab308",
    "audio": "#ec4899",
    "code": "#06b6d4",
    "ui": "#f97316",
    "qa": "#84cc16",
}
FALLBACK_COLORS = ["#3b82f6", "#22c55e", "#a855f7", "#eab308", "#ec4899", "#06b6d4", "#f97316", "#84cc16", "#ef4444", "#14b8a6"]
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
STATUSES = ("idle", "working", "completed", "aborted")
MAX_TEXT = 500
MAX_MESSAGES = 200
MAX_EVENTS = 500
MENTION_RE = re.compile(r"@([A-Za-z0-9_][A-Za-z0-9_\-]*)")


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(name).strip().lower()).strip("-")
    return s or "agent"


def _clean_name(name: Any) -> str:
    s = re.sub(r"\s+", " ", str(name or "")).strip().lstrip("@")
    s = re.sub(r"[^A-Za-z0-9_ \-]", "", s).strip()
    return s[:24]


def _clean_text(text: Any, limit: int = MAX_TEXT) -> str:
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(text or ""))
    return s.strip()[:limit]


def _clamp_progress(v: Any) -> int:
    try:
        p = float(v)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="progress must be a number 0-100")
    if p != p:  # NaN
        p = 0
    return int(max(0, min(100, round(p))))


class Agent:
    def __init__(self, aid: str, name: str, color: str, role: str = "worker", external: bool = False) -> None:
        self.id = aid
        self.name = name
        self.color = color
        self.role = role
        self.external = external
        self.active = True
        self.current_task = ""
        self.progress = 0
        self.status = "idle"
        self.completed_tasks: list[str] = []
        self.aborted_tasks: list[str] = []
        self.note = ""

    def public(self, in_charge_id: str) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "color": self.color,
            "role": self.role,
            "external": self.external,
            "active": self.active,
            "inCharge": self.id == in_charge_id,
            "currentTask": self.current_task,
            "progress": self.progress,
            "status": self.status,
            "completedTasks": list(self.completed_tasks),
            "completedCount": len(self.completed_tasks),
            "abortedTasks": list(self.aborted_tasks),
            "note": self.note,
        }


class Hub:
    def __init__(self) -> None:
        self.agents: dict[str, Agent] = {}
        self.in_charge_id = "lead"
        self.messages: list[dict] = []
        self.events: list[dict] = []
        self.sockets: set[WebSocket] = set()
        self.seq = 0
        self.msg_seq = 0
        self.ev_seq = 0
        self.lock = asyncio.Lock()
        self.reset()

    # ---------- state ----------
    def reset(self) -> None:
        self.agents = {}
        lead = Agent("lead", "Lead", LEAD_COLOR, role="lead")
        lead.current_task = "Ready to coordinate"
        self.agents["lead"] = lead
        self.in_charge_id = "lead"
        self.messages = []
        self.seq += 1

    def visible(self) -> list[Agent]:
        out = [a for a in self.agents.values() if a.active]
        out.sort(key=lambda a: (0 if a.id == self.in_charge_id else 1, 0 if a.role == "lead" else 1))
        return out

    def state(self) -> dict:
        return {
            "seq": self.seq,
            "inChargeId": self.in_charge_id,
            "agents": [a.public(self.in_charge_id) for a in self.visible()],
            "messages": list(self.messages[-60:]),
            "eventSeq": self.ev_seq,
        }

    def find(self, key: str) -> Agent | None:
        if key is None:
            return None
        k = str(key).strip().lstrip("@")
        if k in self.agents:
            return self.agents[k]
        kl = k.lower()
        for a in self.agents.values():
            if a.id == kl or a.name.lower() == kl or a.name.lower().replace(" ", "") == kl:
                return a
        return None

    def require(self, key: str) -> Agent:
        a = self.find(key)
        if a is None:
            raise HTTPException(status_code=404, detail=f"Unknown agent: {key}")
        return a

    def _next_color(self) -> str:
        used = {a.color for a in self.agents.values()}
        for c in FALLBACK_COLORS:
            if c not in used:
                return c
        return FALLBACK_COLORS[len(self.agents) % len(FALLBACK_COLORS)]

    # ---------- events / push ----------
    def event(self, kind: str, **data: Any) -> dict:
        self.ev_seq += 1
        ev = {"seq": self.ev_seq, "type": kind, "at": round(time.time(), 3), **data}
        self.events.append(ev)
        del self.events[:-MAX_EVENTS]
        return ev

    async def broadcast(self, payload: dict) -> None:
        dead = []
        for ws in list(self.sockets):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.sockets.discard(ws)

    async def push_state(self, extra: list[dict] | None = None) -> None:
        for ev in extra or []:
            await self.broadcast(ev)
        await self.broadcast({"type": "state", "state": self.state()})

    def add_message(self, sender: str, text: str, color: str, kind: str = "chat", to: str | None = None) -> dict:
        self.msg_seq += 1
        m = {"id": self.msg_seq, "from": sender, "text": text, "color": color, "kind": kind, "to": to}
        self.messages.append(m)
        del self.messages[:-MAX_MESSAGES]
        return m

    # ---------- mutations ----------
    def register(self, name: str, color: str | None = None, task: str | None = None, external: bool = False) -> Agent:
        name = _clean_name(name)
        if not name:
            raise HTTPException(status_code=400, detail="Agent name is required")
        if name.lower() == "all":
            raise HTTPException(status_code=400, detail="'all' is reserved for broadcasts")
        if color is not None and not COLOR_RE.match(str(color)):
            raise HTTPException(status_code=400, detail="color must be #rrggbb")
        existing = self.find(name)
        if existing is not None:
            existing.active = True
            if color:
                existing.color = color
            if external:
                existing.external = True
            a = existing
        else:
            aid = _slug(name)
            base, n = aid, 2
            while aid in self.agents:
                aid = f"{base}-{n}"
                n += 1
            a = Agent(aid, name, color or PALETTE.get(name.lower()) or self._next_color(), external=external)
            self.agents[aid] = a
        if task:
            self.assign(a, task)
        self.seq += 1
        self.event("spawn", agentId=a.id, name=a.name)
        return a

    def assign(self, a: Agent, task: str) -> None:
        task = _clean_text(task, 200)
        if not task:
            raise HTTPException(status_code=400, detail="task is required")
        a.active = True
        a.current_task = task
        a.progress = 0
        a.status = "working"
        a.note = ""
        self.seq += 1

    def progress(self, a: Agent, progress: Any = None, done: str | None = None, status: str | None = None, task: str | None = None) -> None:
        if task:
            a.current_task = _clean_text(task, 200)
        if done:
            d = _clean_text(done, 120)
            if d and d not in a.completed_tasks:
                a.completed_tasks.append(d)
        if progress is not None:
            a.progress = _clamp_progress(progress)
        if status is not None:
            if status not in STATUSES:
                raise HTTPException(status_code=400, detail=f"status must be one of {', '.join(STATUSES)}")
            a.status = status
        elif progress is not None:
            a.status = "completed" if a.progress >= 100 else "working"
        if a.status == "completed" and a.progress < 100 and progress is None:
            a.progress = 100
        if a.status == "completed" and a.current_task and not done and a.current_task not in a.completed_tasks:
            a.completed_tasks.append(a.current_task)
        a.active = True
        self.seq += 1

    def abort(self, a: Agent, reason: str | None = None, pivot: str | None = None, by: str = "Lead") -> dict:
        aborted = a.current_task
        if aborted and a.status != "aborted":
            a.aborted_tasks.append(aborted)
        a.status = "aborted"
        a.active = True
        info = {"agentId": a.id, "name": a.name, "abortedTask": aborted, "reason": _clean_text(reason, 200), "by": by}
        if pivot:
            pivot = _clean_text(pivot, 200)
            a.current_task = pivot
            a.progress = 0
            a.status = "working"
            a.note = f"Aborted {aborted or 'task'}, pivoted to {pivot}"
            info["pivot"] = pivot
        else:
            a.note = f"Aborted {aborted or 'task'}" + (f": {info['reason']}" if info["reason"] else "")
            a.progress = 0
        self.seq += 1
        ev = self.event("pivot" if pivot else "abort", **info)
        return ev

    def set_in_charge(self, a: Agent) -> None:
        a.active = True
        self.in_charge_id = a.id
        self.seq += 1
        self.event("in_charge", agentId=a.id, name=a.name)

    def remove(self, a: Agent) -> None:
        if a.role == "lead":
            raise HTTPException(status_code=400, detail="The Lead coordinator cannot be removed")
        if self.in_charge_id == a.id:
            self.in_charge_id = "lead"
        self.agents.pop(a.id, None)
        self.seq += 1
        self.event("removed", agentId=a.id, name=a.name)

    def load_demo(self) -> None:
        self.reset()
        lead = self.agents["lead"]
        lead.current_task = "Coordinating Town Square · Aborted lighting pass, pivoted @Terrain to plaza"
        lead.progress = 60
        lead.status = "working"
        lead.completed_tasks = ["Level plan", "Agent assignments"]
        lead.aborted_tasks = ["Lighting pass"]
        demo = [
            ("Terrain", "#3b82f6", "Building plaza & river bank", 75, "working", ["Heightmap"]),
            ("Gameplay", "#22c55e", "Syncing 20-player spawn points", 50, "working", ["Lobby"]),
            ("Assets", "#a855f7", "Placing low-poly props", 100, "completed", ["Blockout kit"]),
        ]
        for name, color, task, prog, status, done in demo:
            a = Agent(_slug(name), name, color)
            a.current_task, a.progress, a.status, a.completed_tasks = task, prog, status, list(done)
            self.agents[a.id] = a
        self.seq += 1
        self.event("demo")

    # ---------- chat ----------
    def _status_line(self, a: Agent) -> str:
        task = a.current_task or "no task"
        done = ", ".join(a.completed_tasks) if a.completed_tasks else "none yet"
        st = {"idle": "idle", "working": "working", "completed": "completed", "aborted": "aborted"}[a.status]
        return f"{a.name}: {st} on \"{task}\" at {a.progress}%. Completed: {done}."

    def _overall(self) -> str:
        workers = [a for a in self.visible()]
        parts = [f"@{a.name} {a.progress}% ({a.status})" for a in workers]
        avg = round(sum(a.progress for a in workers) / max(1, len(workers)))
        return f"Hive progress {avg}% across {len(workers)} active agent{'s' if len(workers) != 1 else ''}: " + ", ".join(parts) + "."

    def _strip_target(self, text: str, target: Agent) -> str:
        return text

    def _lead_command(self, lead: Agent, body: str, sender: str) -> tuple[str, list[dict]]:
        """Interpret a message addressed to the Lead. Returns (reply, events)."""
        events: list[dict] = []
        low = body.lower().strip()
        mentions = [m for m in MENTION_RE.findall(body)]
        targets = [self.find(m) for m in mentions]
        targets = [t for t in targets if t is not None]
        workers_mentioned = [t for t in targets if t.id != lead.id]

        # in charge: "put @Terrain in charge" / "@Terrain takes charge"
        if re.search(r"\b(in charge|take charge|takes charge|lead the hive|make .* lead)\b", low) and targets:
            self.set_in_charge(targets[0])
            return f"@{targets[0].name} is now in charge of the hive.", events

        # abort (+ optional pivot): "abort @Lighting and move to plaza", "abort @Terrain, pivot to river bank"
        if re.search(r"\b(abort|stop|cancel)\b", low):
            if not targets:
                # abort the lead's own task? abort named task words: "abort lighting pass"
                m = re.search(r"\b(?:abort|stop|cancel)\s+(?:the\s+)?(.+)$", body, re.I)
                what = (m.group(1).strip(" .") if m else "")
                cand = None
                for a in self.agents.values():
                    if a.id != lead.id and a.active and what and (what.lower() in a.current_task.lower() or a.name.lower() in what.lower()):
                        cand = a
                        break
                if cand is None:
                    names = ", ".join("@" + a.name for a in self.visible() if a.id != lead.id) or "no workers yet"
                    return f"Which agent should I abort? Active workers: {names}.", events
                targets = [cand]
            t = targets[0]
            pivot = None
            pm = re.search(r"\b(?:pivot(?:ed)?(?:\s+(?:it|them|him|her))?\s+to|move(?:\s+(?:it|them|him|her))?\s+to|switch(?:\s+(?:it|them))?\s+to|reassign(?:\s+(?:it|them))?\s+to|then\s+(?:do|start)\s+)\s*(.+)$", body, re.I)
            if pm:
                pivot = pm.group(1).strip(" .")
                pivot = MENTION_RE.sub(lambda mm: mm.group(0), pivot)
            by = self.find(self.in_charge_id)
            ev = self.abort(t, pivot=pivot, by=by.name if by else "Lead")
            events.append(ev)
            if pivot:
                if lead.role == "lead" or True:
                    pass
                return f"Aborted @{t.name}'s task \"{ev['abortedTask'] or 'none'}\" and pivoted @{t.name} to {pivot}.", events
            return f"Aborted @{t.name}'s task \"{ev['abortedTask'] or 'none'}\". @{t.name} is now aborted.", events

        # pivot / reassign without abort keyword
        pm = re.search(r"\b(?:pivot|reassign|move|switch)\b", low)
        if pm and targets:
            tm = re.search(r"\bto\s+(.+)$", body, re.I)
            if tm:
                t = targets[0]
                new_task = tm.group(1).strip(" .")
                ev = self.abort(t, pivot=new_task, by=sender)
                events.append(ev)
                return f"Pivoted @{t.name} from \"{ev['abortedTask'] or 'none'}\" to {new_task}.", events

        # spawn / assign: "spawn Lighting", "add @Audio", "assign Terrain: Build plaza", "assign @Terrain to build plaza"
        sm = re.match(r"^(?:please\s+)?(spawn|add|create|register|assign|give|start)\b\s*(.*)$", body.strip(), re.I)
        if sm:
            verb = sm.group(1).lower()
            rest = sm.group(2).strip()
            name = None
            task = None
            if mentions:
                name = mentions[0]
                after = rest.split("@" + mentions[0], 1)[-1] if ("@" + mentions[0]) in rest else rest
                tm = re.match(r"^\s*(?::|to|on|-)\s*(.+)$", after, re.I)
                if tm:
                    task = tm.group(1)
                elif after.strip() and verb in ("assign", "give"):
                    task = after.strip()
            else:
                m2 = re.match(r"^([A-Za-z][A-Za-z0-9_\-]*)\s*(?:(?::|\bto\b|\bon\b|-)\s*(.+))?$", rest, re.I)
                if m2:
                    name, task = m2.group(1), m2.group(2)
            if name:
                existed = self.find(name)
                a = self.register(name, task=task.strip(" .") if task else None)
                if task:
                    return f"{'Assigned' if existed else 'Spawned'} @{a.name}: {a.current_task}.", events
                return f"{'@' + a.name + ' is already in the hive.' if existed else 'Spawned @' + a.name + '.'} It will show on the Hub while active.", events

        # progress / status
        if re.search(r"\b(progress|status|report|how.*going|overview|summary)\b", low) or not low:
            if targets:
                return " ".join(self._status_line(t) for t in targets), events
            return self._overall(), events

        if targets:
            return f"Noted for {', '.join('@' + t.name for t in targets)}. " + " ".join(self._status_line(t) for t in targets), events
        return f"Lead here. I can spawn or assign agents (\"spawn Lighting\"), abort and pivot (\"abort @Terrain and move to plaza\"), change who is in charge, or report progress. {self._overall()}", events

    def _worker_command(self, a: Agent, body: str, sender: str) -> tuple[str, list[dict]]:
        events: list[dict] = []
        low = body.lower().strip()
        if re.search(r"\b(abort|stop)\b", low) and sender.lower() in ("you", "user", "lead"):
            ev = self.abort(a, by=sender)
            events.append(ev)
            return f"Aborted \"{ev['abortedTask'] or 'my task'}\". Waiting for a new task.", events
        tm = re.match(r"^(?:please\s+)?(?:work on|start|do|build|task:|your task is|switch to|pivot to|move to)\s+(.+)$", body.strip(), re.I)
        if tm:
            task = tm.group(1).strip(" .")
            self.assign(a, task)
            return f"On it: {task}. Progress 0%.", events
        if re.search(r"\b(done|finished|complete)\??$", low) and "?" in body:
            return self._status_line(a), events
        # default: status / progress update
        reply = self._status_line(a)
        if a.note:
            reply += f" Note: {a.note}."
        return reply, events

    def chat(self, text: str, sender: str = "You") -> dict:
        text = _clean_text(text)
        if not text:
            raise HTTPException(status_code=400, detail="Message is empty")
        sender = _clean_name(sender) or "You"
        events: list[dict] = []
        replies: list[dict] = []
        m = MENTION_RE.match(text)
        in_charge = self.agents.get(self.in_charge_id) or self.agents["lead"]
        if m:
            tag = m.group(1)
            body = text[m.end():].strip(" ,:")
            if tag.lower() == "all":
                self.add_message(sender, text, "#d9d9d9", "user", "all")
                for a in self.visible():
                    events.append(self.event("mention", agentId=a.id, name=a.name, text=body, sender=sender, broadcast=True))
                    if a.role == "lead":
                        r, evs = self._lead_command(a, body, sender) if body else (self._overall(), [])
                    else:
                        r, evs = self._worker_command(a, body, sender)
                    events += evs
                    replies.append(self.add_message(a.name, r, a.color, "reply", sender))
                routed = "all"
            else:
                target = self.find(tag)
                if target is None or not target.active:
                    self.add_message(sender, text, "#d9d9d9", "user", tag)
                    names = ", ".join("@" + a.name for a in self.visible())
                    replies.append(self.add_message("Hub", f"No active agent named @{tag}. Active agents: {names}, @all.", "#8f8f8f", "system", sender))
                    routed = None
                else:
                    self.add_message(sender, text, "#d9d9d9", "user", target.name)
                    events.append(self.event("mention", agentId=target.id, name=target.name, text=body, sender=sender, broadcast=False))
                    if target.role == "lead":
                        r, evs = self._lead_command(target, body, sender)
                    else:
                        r, evs = self._worker_command(target, body, sender)
                    events += evs
                    replies.append(self.add_message(target.name, r, target.color, "reply", sender))
                    routed = target.id
        else:
            self.add_message(sender, text, "#d9d9d9", "user", in_charge.name)
            events.append(self.event("mention", agentId=in_charge.id, name=in_charge.name, text=text, sender=sender, broadcast=False, default=True))
            if in_charge.role == "lead":
                r, evs = self._lead_command(in_charge, text, sender)
            else:
                r, evs = self._worker_command(in_charge, text, sender)
            events += evs
            replies.append(self.add_message(in_charge.name, r, in_charge.color, "reply", sender))
            routed = in_charge.id
        self.seq += 1
        return {"routedTo": routed, "replies": replies, "events": events, "state": self.state()}


HUB = Hub()


def install_hub(app: FastAPI, hub: Hub | None = None) -> Hub:
    hub = hub or HUB
    app.state.agent_hub = hub

    @app.get("/api/hub/state")
    async def hub_state():
        return hub.state()

    @app.get("/api/hub/events")
    async def hub_events(since: int = 0, agent: str | None = None):
        evs = [e for e in hub.events if e["seq"] > since]
        if agent:
            a = hub.find(agent)
            aid = a.id if a else agent
            evs = [e for e in evs if e.get("agentId") in (aid, None) or e["type"] in ("state",)]
        return {"events": evs, "eventSeq": hub.ev_seq}

    @app.post("/api/hub/agents")
    async def hub_register(payload: dict = Body(default={})):
        async with hub.lock:
            a = hub.register(payload.get("name"), payload.get("color"), payload.get("task"), bool(payload.get("external")))
            st = hub.state()
        await hub.push_state()
        return {"agent": a.public(hub.in_charge_id), "state": st}

    @app.delete("/api/hub/agents/{agent_id}")
    async def hub_delete(agent_id: str):
        async with hub.lock:
            a = hub.require(agent_id)
            hub.remove(a)
        await hub.push_state()
        return {"ok": True, "state": hub.state()}

    @app.post("/api/hub/agents/{agent_id}/task")
    async def hub_task(agent_id: str, payload: dict = Body(default={})):
        async with hub.lock:
            a = hub.require(agent_id)
            hub.assign(a, payload.get("task"))
        await hub.push_state()
        return {"agent": a.public(hub.in_charge_id), "state": hub.state()}

    @app.post("/api/hub/agents/{agent_id}/progress")
    async def hub_progress(agent_id: str, payload: dict = Body(default={})):
        async with hub.lock:
            a = hub.require(agent_id)
            hub.progress(a, payload.get("progress"), payload.get("done"), payload.get("status"), payload.get("task"))
        await hub.push_state()
        return {"agent": a.public(hub.in_charge_id), "state": hub.state()}

    @app.post("/api/hub/agents/{agent_id}/abort")
    async def hub_abort(agent_id: str, payload: dict = Body(default={})):
        async with hub.lock:
            a = hub.require(agent_id)
            by = _clean_name(payload.get("by")) or (hub.agents.get(hub.in_charge_id).name if hub.in_charge_id in hub.agents else "Lead")
            ev = hub.abort(a, payload.get("reason"), payload.get("pivot"), by=by)
        await hub.push_state([ev])
        return {"event": ev, "agent": a.public(hub.in_charge_id), "state": hub.state()}

    @app.post("/api/hub/lead/{agent_id}")
    async def hub_lead(agent_id: str):
        async with hub.lock:
            a = hub.require(agent_id)
            hub.set_in_charge(a)
        await hub.push_state()
        return {"state": hub.state()}

    @app.post("/api/hub/chat")
    async def hub_chat(payload: dict = Body(default={})):
        async with hub.lock:
            res = hub.chat(payload.get("text"), payload.get("from") or "You")
        await hub.push_state(res["events"])
        return res

    @app.post("/api/hub/demo")
    async def hub_demo():
        async with hub.lock:
            hub.load_demo()
        await hub.push_state()
        return {"state": hub.state()}

    @app.post("/api/hub/reset")
    async def hub_reset():
        async with hub.lock:
            hub.reset()
        await hub.push_state()
        return {"state": hub.state()}

    @app.websocket("/hub")
    async def hub_socket(ws: WebSocket):
        await ws.accept()
        hub.sockets.add(ws)
        try:
            await ws.send_json({"type": "state", "state": hub.state()})
            while True:
                msg = await ws.receive_json()
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("type")
                try:
                    async with hub.lock:
                        if kind == "chat":
                            res = hub.chat(msg.get("text"), msg.get("from") or "You")
                            extra = res["events"]
                        elif kind == "subscribe":
                            a = hub.find(msg.get("agent"))
                            if a is not None:
                                a.external = True
                            extra = []
                            since = int(msg.get("since") or 0)
                            await ws.send_json({"type": "events", "events": [e for e in hub.events if e["seq"] > since]})
                        elif kind == "progress":
                            a = hub.require(msg.get("agent"))
                            hub.progress(a, msg.get("progress"), msg.get("done"), msg.get("status"), msg.get("task"))
                            extra = []
                        elif kind == "ping":
                            await ws.send_json({"type": "pong"})
                            continue
                        else:
                            extra = []
                    await hub.push_state(extra)
                except HTTPException as err:
                    await ws.send_json({"type": "error", "detail": err.detail})
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            hub.sockets.discard(ws)

    return hub
