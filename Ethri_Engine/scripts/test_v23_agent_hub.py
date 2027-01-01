"""Ethri Hub verification: hive-mind REST API + /hub WebSocket, @mention routing, and the
Hub mode UI in headless Chromium. 100% local: starts its own server on 127.0.0.1 and never calls
any cloud or AI service. Original MIT code.

    python scripts/test_v23_agent_hub.py
"""
import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROTO = HERE.parent
PY = sys.executable
OUT = Path(os.environ.get("OUT", str(PROTO.parent)))
SHOT = Path(os.environ.get("HUB_SCREENSHOT", str(PROTO.parent / "hub_mode_preview.png")))
sys.path.insert(0, str(PROTO))

res = {"checks": [], "browser": {}}
procs = []


def check(name, ok, detail=None):
    res["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("PASS" if ok else "FAIL") + ": " + name + ("" if detail is None else f" -> {detail}"), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def start(port, log):
    f = open(log, "w")
    p = subprocess.Popen([PY, "-m", "meshforge.server", "--port", str(port), "--no-fallback"], cwd=str(PROTO),
                         env=dict(os.environ), stdout=f, stderr=subprocess.STDOUT)
    procs.append(p)
    for _ in range(150):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/hub/state", timeout=1).read()
            return p
        except Exception:
            if p.poll() is not None:
                break
            time.sleep(0.2)
    raise RuntimeError(f"server on {port} did not start; see {log}")


def call(port, method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, None


def names(state):
    return [a["name"] for a in state["agents"]]


def agent(state, name):
    return next((a for a in state["agents"] if a["name"] == name), None)


def chat(port, text):
    return call(port, "POST", "/api/hub/chat", {"text": text})[1]


def api_tests(port):
    st, s = call(port, "POST", "/api/hub/reset", {})
    check("POST /api/hub/reset returns state", st == 200 and "agents" in s["state"])
    st, s = call(port, "GET", "/api/hub/state")
    check("Active-only: default Hub shows only the Lead coordinator", st == 200 and names(s) == ["Lead"], names(s))
    lead = agent(s, "Lead")
    check("Lead has amber dot #f59e0b and is in charge", lead["color"] == "#f59e0b" and lead["inCharge"] and s["inChargeId"] == "lead", lead)

    st, r = call(port, "POST", "/api/hub/agents", {"name": "Terrain", "task": "Sculpt heightmap"})
    t = r["agent"]
    check("POST /api/hub/agents registers Terrain with blue dot and a task", st == 200 and t["name"] == "Terrain" and t["color"] == "#3b82f6" and t["status"] == "working" and t["currentTask"] == "Sculpt heightmap", t)
    call(port, "POST", "/api/hub/agents", {"name": "Gameplay"})
    st, r = call(port, "POST", "/api/hub/agents", {"name": "QA Bot", "color": "#14b8a6", "external": True, "task": "Smoke tests"})
    check("Custom external agent registers with its own colour", r["agent"]["color"] == "#14b8a6" and r["agent"]["external"] is True, r["agent"])
    st, s = call(port, "GET", "/api/hub/state")
    check("Spawned agents appear on the Hub", set(names(s)) == {"Lead", "Terrain", "Gameplay", "QA Bot"}, names(s))

    st, r = call(port, "POST", "/api/hub/agents/terrain/progress", {"progress": 40, "done": "Base noise"})
    check("Progress update tracks percent and completed items", r["agent"]["progress"] == 40 and r["agent"]["completedTasks"] == ["Base noise"] and r["agent"]["status"] == "working", r["agent"])
    st, r = call(port, "POST", "/api/hub/agents/terrain/progress", {"progress": 100})
    check("Progress 100 marks the task completed and records it", r["agent"]["status"] == "completed" and "Sculpt heightmap" in r["agent"]["completedTasks"], r["agent"])
    st, r = call(port, "POST", "/api/hub/agents/terrain/progress", {"progress": 250})
    check("Progress is clamped to 0-100", r["agent"]["progress"] == 100, r["agent"]["progress"])
    st, r = call(port, "POST", "/api/hub/agents/terrain/task", {"task": "Build plaza"})
    check("Assigning a new task resets progress and sets working", r["agent"]["currentTask"] == "Build plaza" and r["agent"]["progress"] == 0 and r["agent"]["status"] == "working", r["agent"])
    st, _ = call(port, "POST", "/api/hub/agents/nobody/task", {"task": "x"})
    check("Unknown agent returns 404", st == 404, st)
    st, _ = call(port, "POST", "/api/hub/agents", {"name": "Bad", "color": "red"})
    check("Invalid colour is rejected", st == 400, st)

    st, r = call(port, "POST", "/api/hub/agents/terrain/abort", {"reason": "lighting first"})
    check("Abort records the aborted task and sets status aborted", r["agent"]["status"] == "aborted" and r["agent"]["abortedTasks"] == ["Build plaza"] and r["event"]["type"] == "abort", r["agent"])
    st, r = call(port, "POST", "/api/hub/agents/gameplay/task", {"task": "Lobby flow"})
    st, r = call(port, "POST", "/api/hub/agents/gameplay/abort", {"pivot": "Sync spawn points"})
    check("Abort with pivot reassigns the agent to the new task", r["agent"]["status"] == "working" and r["agent"]["currentTask"] == "Sync spawn points" and r["agent"]["abortedTasks"] == ["Lobby flow"] and "pivoted" in r["agent"]["note"], r["agent"])

    st, r = call(port, "POST", "/api/hub/lead/gameplay")
    s = r["state"]
    check("POST /api/hub/lead/{id} changes who is in charge", s["inChargeId"] == "gameplay" and agent(s, "Gameplay")["inCharge"] and not agent(s, "Lead")["inCharge"] and s["agents"][0]["name"] == "Gameplay", s["inChargeId"])
    d = chat(port, "status please")
    check("Plain text routes to whoever is in charge", d["routedTo"] == "gameplay" and d["replies"][0]["from"] == "Gameplay", d["routedTo"])
    call(port, "POST", "/api/hub/lead/lead")

    d = chat(port, "@Terrain how is it going?")
    check("@Worker routes directly to that worker with a status reply", d["routedTo"] == "terrain" and d["replies"][0]["from"] == "Terrain" and "Terrain" in d["replies"][0]["text"], d["replies"])
    d = chat(port, "@terrain work on river bank")
    st, s = call(port, "GET", "/api/hub/state")
    check("@Worker accepts a new task (case-insensitive mention)", agent(s, "Terrain")["currentTask"] == "river bank" and "river bank" in d["replies"][0]["text"], agent(s, "Terrain"))
    d = chat(port, "@Lead spawn Lighting")
    st, s = call(port, "GET", "/api/hub/state")
    check("@Lead spawn adds a worker agent", "Lighting" in names(s) and "Spawned @Lighting" in d["replies"][0]["text"], names(s))
    call(port, "POST", "/api/hub/agents/lighting/task", {"task": "Night lighting pass"})
    d = chat(port, "@Lead abort @Lighting and move to plaza")
    st, s = call(port, "GET", "/api/hub/state")
    li = agent(s, "Lighting")
    check("@Lead abort & pivot command aborts and reassigns the worker", li["currentTask"] == "plaza" and li["abortedTasks"] == ["Night lighting pass"] and any(e["type"] == "pivot" for e in d["events"]), li)
    d = chat(port, "@Lead progress")
    check("@Lead reports overall hive progress", d["routedTo"] == "lead" and "Hive progress" in d["replies"][0]["text"], d["replies"][0]["text"])
    d = chat(port, "@Lead put @Terrain in charge")
    check("@Lead can hand charge to another agent", d["state"]["inChargeId"] == "terrain", d["replies"][0]["text"])
    d = chat(port, "@Lead make @Lead in charge")
    check("@Lead can take charge back", d["state"]["inChargeId"] == "lead", d["replies"][0]["text"])
    d = chat(port, "spawn Audio: Add town ambience")
    st, s = call(port, "GET", "/api/hub/state")
    check("Plain text hive command to Lead in charge spawns and assigns", agent(s, "Audio") is not None and agent(s, "Audio")["currentTask"] == "Add town ambience", names(s))
    d = chat(port, "@all status")
    st, s = call(port, "GET", "/api/hub/state")
    check("@all broadcasts and every active agent replies", d["routedTo"] == "all" and len(d["replies"]) == len(s["agents"]), [r["from"] for r in d["replies"]])
    d = chat(port, "@Nobody hi")
    check("Unknown @mention gets a helpful Hub reply", d["routedTo"] is None and d["replies"][0]["from"] == "Hub", d["replies"])
    st, s = call(port, "GET", "/api/hub/state")
    check("Chat log keeps the @ exchanges", len(s["messages"]) >= 10 and any(m["from"] == "You" for m in s["messages"]), len(s["messages"]))

    st, ev = call(port, "GET", "/api/hub/events?since=0&agent=Lighting")
    kinds = {e["type"] for e in ev["events"]}
    check("External agents can poll /api/hub/events for mentions and abort/pivot signals", "mention" in kinds and "pivot" in kinds, sorted(kinds))

    st, r = call(port, "DELETE", "/api/hub/agents/qa-bot")
    check("DELETE removes a worker from the Hub", st == 200 and "QA Bot" not in names(r["state"]), names(r["state"]))
    st, _ = call(port, "DELETE", "/api/hub/agents/lead")
    check("Lead coordinator cannot be deleted", st == 400, st)

    st, r = call(port, "POST", "/api/hub/demo", {})
    s = r["state"]
    check("POST /api/hub/demo loads Lead + Terrain, Gameplay, Assets", names(s) == ["Lead", "Terrain", "Gameplay", "Assets"], names(s))
    check("Demo matches the concept: Lead 60% / 2 completed, Terrain 75%, Gameplay 50%, Assets 100%",
          agent(s, "Lead")["progress"] == 60 and agent(s, "Lead")["completedCount"] == 2 and agent(s, "Terrain")["progress"] == 75
          and agent(s, "Gameplay")["progress"] == 50 and agent(s, "Assets")["progress"] == 100
          and [agent(s, n)["color"] for n in ("Terrain", "Gameplay", "Assets")] == ["#3b82f6", "#22c55e", "#a855f7"])
    call(port, "POST", "/api/hub/reset", {})


async def ws_tests(port):
    import websockets
    call(port, "POST", "/api/hub/reset", {})
    async with websockets.connect(f"ws://127.0.0.1:{port}/hub") as ui, websockets.connect(f"ws://127.0.0.1:{port}/hub") as ext:
        first = json.loads(await asyncio.wait_for(ui.recv(), 5))
        await asyncio.wait_for(ext.recv(), 5)
        check("WS /hub sends the current state on connect", first["type"] == "state" and names(first["state"]) == ["Lead"])
        await ext.send(json.dumps({"type": "subscribe", "agent": "Lead", "since": 0}))

        async def wait_for(ws, pred, timeout=5):
            end = time.time() + timeout
            got = []
            while time.time() < end:
                try:
                    m = json.loads(await asyncio.wait_for(ws.recv(), max(0.1, end - time.time())))
                except asyncio.TimeoutError:
                    break
                got.append(m)
                if pred(m):
                    return m, got
            return None, got

        call(port, "POST", "/api/hub/agents", {"name": "Lighting", "external": True, "task": "Bake lighting"})
        m, _ = await wait_for(ui, lambda m: m.get("type") == "state" and "Lighting" in names(m["state"]))
        check("WS /hub pushes state live when an agent is spawned", m is not None)

        await ui.send(json.dumps({"type": "chat", "text": "@Lighting status?", "from": "You"}))
        m, got = await wait_for(ext, lambda m: m.get("type") == "mention" and m.get("name") == "Lighting")
        check("WS /hub delivers @mention messages to subscribed external agents", m is not None and m.get("text") == "status?", m)

        call(port, "POST", "/api/hub/agents/lighting/abort", {"pivot": "Plaza lamps"})
        m, _ = await wait_for(ext, lambda m: m.get("type") == "pivot" and m.get("name") == "Lighting")
        check("WS /hub pushes abort/pivot signals to external agents", m is not None and m.get("abortedTask") == "Bake lighting" and m.get("pivot") == "Plaza lamps", m)

        await ext.send(json.dumps({"type": "progress", "agent": "Lighting", "progress": 35}))
        m, _ = await wait_for(ui, lambda m: m.get("type") == "state" and (agent(m["state"], "Lighting") or {}).get("progress") == 35)
        check("External agent can report progress over WS /hub and the UI state updates", m is not None)
    call(port, "POST", "/api/hub/reset", {})


def browser_test(port):
    from playwright.sync_api import sync_playwright
    base = f"http://127.0.0.1:{port}"

    def dismiss(pg):
        pg.evaluate("""() => { for (const b of document.querySelectorAll('button')) {
            if (/discard|start fresh|not now/i.test(b.textContent || '') && b.offsetParent) b.click(); } }""")
        pg.wait_for_timeout(250)

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                              args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        ctx = b.new_context(viewport={"width": 1280, "height": 720})
        pg = ctx.new_page()
        errs = {"page": [], "console": []}
        pg.on("pageerror", lambda e: errs["page"].append(str(e)[:300]))
        pg.on("console", lambda m: errs["console"].append(m.text[:300]) if m.type == "error" else None)
        pg.goto(base + "/", wait_until="load")
        pg.wait_for_selector("#tabHub", timeout=30000)
        pg.wait_for_selector("#pluginTab-ai-agent", timeout=30000)
        pg.wait_for_timeout(1500)
        dismiss(pg)

        order = pg.evaluate("() => [...document.querySelectorAll('.tabs .tab')].map(t => t.textContent.trim())")
        ai = order.index("Agent") if "Agent" in order else -1
        check("UI: Hub button exists right after Agent in the top horizontal bar", ai >= 0 and ai + 1 < len(order) and order[ai + 1] == "Hub", order)

        pg.click("#tabHub")
        pg.wait_for_timeout(600)
        vis = pg.evaluate("""() => { const s = document.getElementById('hubScreen'); const cs = getComputedStyle(s);
            return { hidden: s.hidden, bg: cs.backgroundColor, on: document.getElementById('tabHub').classList.contains('on') }; }""")
        check("UI: clicking Hub shows the plain flat dark Hub screen (#1a1c20)", not vis["hidden"] and vis["bg"] == "rgb(26, 28, 32)" and vis["on"], vis)
        initial = pg.evaluate("() => [...document.querySelectorAll('#hubStage [data-agent]')].map(e => e.dataset.agent)")
        check("UI: default Hub shows only the Lead (active-only visibility)", initial == ["lead"], initial)

        pg.click("#hubDemo")
        pg.wait_for_timeout(500)
        cards = pg.evaluate("""() => [...document.querySelectorAll('#hubStage [data-agent]')].map(e => ({
            id: e.dataset.agent, name: e.querySelector('.hub-name').textContent, dot: getComputedStyle(e.querySelector('.hub-dot')).backgroundColor,
            radius: getComputedStyle(e.querySelector('.hub-dot')).borderRadius, pill: !!e.querySelector('.hub-pill'),
            box: e.querySelector('.hub-box').innerText.replace(/\\s+/g, ' '), bg: getComputedStyle(e.querySelector('.hub-box')).backgroundColor }))""")
        by = {c["id"]: c for c in cards}
        check("UI: demo hive renders Lead (In charge) plus Terrain, Gameplay, Assets", [c["id"] for c in cards] == ["lead", "terrain", "gameplay", "assets"] and by["lead"]["pill"], [c["id"] for c in cards])
        check("UI: agents are plain single-color 2D circle dots",
              by["lead"]["dot"] == "rgb(245, 158, 11)" and by["terrain"]["dot"] == "rgb(59, 130, 246)" and by["gameplay"]["dot"] == "rgb(34, 197, 94)"
              and by["assets"]["dot"] == "rgb(168, 85, 247)" and all(c["radius"] == "50%" for c in cards), {k: v["dot"] for k, v in by.items()})
        check("UI: plain task/progress boxes show task, progress and completed items",
              "Coordinating Town Square" in by["lead"]["box"] and "60%" in by["lead"]["box"] and "2 completed" in by["lead"]["box"]
              and "Building plaza & river bank" in by["terrain"]["box"] and "Progress: 75%" in by["terrain"]["box"] and "Done: Heightmap" in by["terrain"]["box"]
              and "Done: Blockout kit" in by["assets"]["box"] and by["lead"]["bg"] == "rgb(35, 38, 44)", {k: v["box"] for k, v in by.items()})

        pg.click("#hubInput")
        pg.keyboard.type("@")
        pg.wait_for_timeout(300)
        ac = pg.evaluate("""() => { const a = document.getElementById('hubAc'); return { hidden: a.hidden,
            items: [...a.querySelectorAll('button')].map(b => b.textContent.trim()), dots: [...a.querySelectorAll('.hub-dot')].map(d => getComputedStyle(d).backgroundColor) }; }""")
        check("UI: typing @ opens the mention autocomplete with @Lead, @Terrain, @Gameplay, @Assets, @all",
              not ac["hidden"] and ac["items"] == ["@Lead", "@Terrain", "@Gameplay", "@Assets", "@all"], ac)
        check("UI: autocomplete entries show each agent's single-color dot", ac["dots"][:4] == ["rgb(245, 158, 11)", "rgb(59, 130, 246)", "rgb(34, 197, 94)", "rgb(168, 85, 247)"], ac["dots"])
        pg.screenshot(path=str(SHOT))

        pg.keyboard.press("ArrowDown")
        pg.keyboard.press("Enter")
        val = pg.input_value("#hubInput")
        check("UI: Up/Down + Enter picks an agent from the autocomplete", val == "@Terrain ", repr(val))
        pg.keyboard.type("how is it going?")
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(500)
        log = pg.evaluate("() => { const l = document.getElementById('hubLog'); return { hidden: l.hidden, text: l.innerText }; }")
        check("UI: sending @Terrain shows the exchange and Terrain's reply in the message log",
              not log["hidden"] and "@Terrain how is it going?" in log["text"] and "Progress" not in log["text"][:0] and "75%" in log["text"], log["text"])

        pg.click("#hubStage [data-mention='Gameplay']")
        val = pg.input_value("#hubInput")
        check("UI: clicking an agent's dot/name pre-fills @Name in the chat box", val == "@Gameplay ", repr(val))
        pg.fill("#hubInput", "")

        # Abort & pivot from the Lead via chat, pushed live over the WebSocket.
        pg.fill("#hubInput", "@Lead abort @Gameplay and move to plaza spawn sync")
        pg.click("#hubSend")
        pg.wait_for_timeout(600)
        g = pg.evaluate("() => document.querySelector('#hubStage [data-agent=gameplay] .hub-box').innerText")
        log = pg.evaluate("() => document.getElementById('hubLog').innerText")
        check("UI: Lead abort & pivot updates the worker box live", "plaza spawn sync" in g and "pivoted" in g, g)
        check("UI: abort & pivot reply appears in the message log", "Aborted @Gameplay" in log and "pivoted" in log, log[-300:])

        # Inline Abort button
        pg.click("#hubStage [data-abort='terrain']")
        pg.wait_for_timeout(500)
        tb = pg.evaluate("() => document.querySelector('#hubStage [data-agent=terrain] .hub-box').innerText")
        check("UI: inline Abort button aborts a working agent", "Aborted" in tb, tb)

        # Live update from an external tool through the REST API
        call(port, "POST", "/api/hub/agents/assets/progress", {"progress": 80, "status": "working"})
        pg.wait_for_timeout(700)
        ab = pg.evaluate("() => document.querySelector('#hubStage [data-agent=assets] .hub-box').innerText")
        check("UI: external progress update arrives live over the WebSocket", "Progress: 80%" in ab, ab)

        pg.screenshot(path=str(SHOT.with_name("hub_mode_after_pivot.png")))

        # restore demo look for the preview screenshot
        pg.click("#hubDemo")
        pg.wait_for_timeout(400)
        pg.evaluate("() => { document.getElementById('hubLog').hidden = true; }")

        for tab, label in (("#tabGen", "Generate"), ("#tabLand", "Landscape"), ("#pluginTab-ai-agent", "Agent"), ("#tabShader", "Shader")):
            pg.click("#tabHub")
            pg.wait_for_timeout(300)
            pg.click(tab)
            pg.wait_for_timeout(600)
            st = pg.evaluate("""(tab) => ({ hubHidden: document.getElementById('hubScreen').hidden, hubOn: document.getElementById('tabHub').classList.contains('on'),
                canvas: !!document.getElementById('c') && document.getElementById('c').getBoundingClientRect().width > 0, tabOn: document.querySelector(tab).classList.contains('on') })""", tab)
            check(f"UI: switching to {label} hides Hub and restores the workspace", st["hubHidden"] and not st["hubOn"] and st["canvas"] and st["tabOn"], st)

        gl = pg.evaluate("""() => { const c = document.getElementById('c'); const gl = c.getContext('webgl2') || c.getContext('webgl');
            return gl ? { lost: gl.isContextLost() } : { lost: null }; }""")
        check("UI: WebGL context is alive after leaving Hub", gl["lost"] is False, gl)
        webgl = [c for c in errs["console"] if "webgl" in c.lower()]
        check("UI: zero page errors", len(errs["page"]) == 0, errs["page"][:5])
        check("UI: zero console / WebGL errors", len(errs["console"]) == 0, errs["console"][:5] + webgl[:3])
        res["browser"] = {"errors": errs, "screenshot": str(SHOT)}
        b.close()


def main():
    logs = OUT / "logs" if os.environ.get("OUT") else Path(tempfile.mkdtemp(prefix="ethri-v23-"))
    logs.mkdir(parents=True, exist_ok=True)
    port = free_port()
    start(port, logs / "t23_editor.log")
    api_tests(port)
    asyncio.run(ws_tests(port))
    browser_test(port)


if __name__ == "__main__":
    code = 1
    try:
        main()
    except Exception as e:
        import traceback
        traceback.print_exc()
        check("Test run completed without exceptions", False, repr(e))
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        for p in procs:
            try:
                p.wait(10)
            except Exception:
                p.kill()
    passed = sum(c["ok"] for c in res["checks"])
    print(f"{passed}/{len(res['checks'])} checks passed")
    OUT.mkdir(parents=True, exist_ok=True)
    json.dump(res, open(OUT / "test_v23_results.json", "w"), indent=1, default=str)
    sys.exit(0 if passed == len(res["checks"]) and res["checks"] else 1)
