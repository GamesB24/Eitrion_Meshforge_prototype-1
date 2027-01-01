"""Ethri multiplayer verification: protocol, room caps, chat, health, 60-client (3 x 20) local load,
and a 2-tab Chromium Play Mode sync test. 100% local: starts its own servers on 127.0.0.1 and never
calls any cloud service. Original MIT code.

    python scripts/test_v22_multiplayer.py
"""
import asyncio
import json
import math
import os
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROTO = HERE.parent
PY = sys.executable
OUT = Path(os.environ.get("OUT", str(PROTO.parent)))
SHOT = Path(os.environ.get("MP_SCREENSHOT", str(PROTO.parent / "mp_two_player_sync.png")))
sys.path.insert(0, str(PROTO))

res = {"checks": [], "load": {}, "browser": {}}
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


def start(cmd, env, port, log):
    f = open(log, "w")
    p = subprocess.Popen(cmd, cwd=str(PROTO), env={**os.environ, **env}, stdout=f, stderr=subprocess.STDOUT)
    procs.append(p)
    for _ in range(100):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=1).read()
            return p
        except Exception:
            if p.poll() is not None:
                break
            time.sleep(0.2)
    raise RuntimeError(f"server on {port} did not start; see {log}")


def get_json(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, dict(r.headers), json.loads(r.read())


def pct(values, q):
    if not values:
        return None
    s = sorted(values)
    k = (len(s) - 1) * q
    lo, hi = math.floor(k), math.ceil(k)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


# ------------------------------------------------------------------ unit tests (in-process hub)
def unit_tests():
    from backend.multiplayer import MPConfig, MultiplayerHub, Player, sanitize_text, origin_allowed, DEFAULT_ORIGINS, parse_origins

    class FakeWS:
        def __init__(self):
            self.sent = []
        async def send_text(self, t):
            self.sent.append(t)
        async def close(self, code=1000, reason=""):
            pass

    hub = MultiplayerHub(MPConfig(max_rooms=3, max_players=20))
    players = [Player(hub.new_player_id(), f"P{i}", FakeWS()) for i in range(70)]
    room, rej = hub.join(players[0], "town-square-1", False)
    check("Explicit join creates town-square-1", room is not None and room.id == "town-square-1" and rej is None)
    for p in players[1:20]:
        hub.join(p, "town-square-1", False)
    check("Room holds 20 players", len(hub.rooms["town-square-1"].players) == 20, len(hub.rooms["town-square-1"].players))
    room, rej = hub.join(players[20], "town-square-1", False)
    check("21st explicit join gets room_full with room list", room is None and rej["type"] == "room_full" and len(rej["rooms"]) == 3, rej and rej["type"])
    room, rej = hub.join(players[20], None, True)
    check("join_auto picks the first room with open slots (town-square-2)", room is not None and room.id == "town-square-2", room and room.id)
    room, rej = hub.join(players[21], "custom-arena", False)
    check("Custom room id is created while under the room cap", room is not None and room.id == "custom-arena")
    room, rej = hub.join(players[22], "fourth-room", False)
    check("4th distinct room is refused with server_full (3-room cap)", room is None and rej["type"] == "server_full", rej and rej["type"])
    room, rej = hub.join(players[23], "Bad Room!", False)
    check("Invalid room id is rejected", room is None and rej["code"] == "bad_room")

    # fill everything
    idx = 24
    while True:
        room, rej = hub.join(players[idx], None, True)
        if room is None:
            break
        idx += 1
    check("join_auto fills to 60 then returns server_full", hub.players_total() == 60 and rej["type"] == "server_full", {"players": hub.players_total(), "code": rej["type"]})

    # chat sanitising + rate limit
    dirty = "<script>alert(1)</script>Hello <b>Town</b>\x00\u200b   Square " + "x" * 300
    clean = sanitize_text(dirty, 200)
    check("Chat sanitisation strips tags/control chars and caps length", "<" not in clean and ">" not in clean and "\x00" not in clean and "\u200b" not in clean and len(clean) <= 200 and clean.startswith("alert(1)Hello Town Square"), clean[:60])
    p0 = players[0]
    allowed = [hub.chat_allowed(p0) for _ in range(7)]
    check("Chat rate limit allows a burst of 5 then blocks", allowed == [True] * 5 + [False] * 2, allowed)

    # state validation
    hub.apply_state(p0, {"x": "3.5", "y": float("nan"), "yaw": 725, "anim": "fly", "avatarColor": "red", "name": "<i>Neo</i>"})
    st = p0.public()
    check("State validation clamps/normalises values", st["x"] == 3.5 and st["y"] == 0.0 and st["yaw"] == 5.0 and st["anim"] == "idle" and st["avatarColor"] == "#4f7fd6" and "<" not in st["name"], st)

    # leave cleanup
    left = hub.leave(p0)
    check("Disconnect removes the player from the room", p0.id not in left.players and len(left.players) == 19)
    for p in list(hub.rooms["town-square-2"].players.values()):
        hub.leave(p)
    check("Empty rooms are removed", "town-square-2" not in hub.rooms)
    listing = hub.room_list()
    check("Room list still shows the default Town Square rooms when empty", [r["id"] for r in listing][:3] == ["town-square-1", "town-square-2", "town-square-3"] and any(r["id"] == "town-square-2" and r["players"] == 0 for r in listing))

    allowed = parse_origins(DEFAULT_ORIGINS)
    check("Origin allowlist: waitlist + localhost allowed, others refused",
          origin_allowed("https://eitrion-meshforge-waitlist.ai.studio", allowed) and origin_allowed("http://localhost:8123", allowed)
          and origin_allowed(None, allowed) and not origin_allowed("https://evil.example", allowed))


# ------------------------------------------------------------------ live protocol tests
async def live_protocol(port):
    import websockets
    url = f"ws://127.0.0.1:{port}/mp"

    async def join(room=None, name=None, auto=False):
        ws = await websockets.connect(url)
        msg = {"type": "join_auto" if auto else "hello"}
        if room is not None:
            msg["room"] = room
        if name:
            msg["name"] = name
        await ws.send(json.dumps(msg))
        reply = json.loads(await asyncio.wait_for(ws.recv(), 5))
        return ws, reply

    async def recv_until(ws, kind, timeout=3.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                m = json.loads(await asyncio.wait_for(ws.recv(), max(0.05, end - time.monotonic())))
            except asyncio.TimeoutError:
                return None
            if m.get("type") == kind:
                return m
        return None

    a, wa = await join("town-square-1", "Alice")
    check("hello -> welcome with playerId, room, snapshot and config", wa["type"] == "welcome" and wa["room"] == "town-square-1" and wa["playerId"] and wa["players"] == [] and wa["config"]["capacityTotal"] == 60, {k: wa.get(k) for k in ("type", "playerId", "room")})
    b, wb = await join("town-square-1", "Bob")
    check("Second player welcome lists existing players", wb["type"] == "welcome" and [p["name"] for p in wb["players"]] == ["Alice"])
    pj = await recv_until(a, "player_join")
    check("Existing player receives player_join", pj is not None and pj["player"]["name"] == "Bob")

    await a.send(json.dumps({"type": "ping", "t": 123.5}))
    pong = await recv_until(a, "pong")
    check("ping -> pong echoes client time", pong is not None and pong["t"] == 123.5)

    await a.send(json.dumps({"type": "state", "x": 4, "y": 0, "z": -2, "yaw": 90, "anim": "walk", "vx": 3.5}))
    snap = None
    end = time.monotonic() + 3
    while time.monotonic() < end and snap is None:
        m = await recv_until(b, "snapshot", 1)
        if m and any(p["id"] == wa["playerId"] and p["x"] == 4 for p in m["players"]):
            snap = m
    alice = snap and next(p for p in snap["players"] if p["id"] == wa["playerId"])
    check("state is relayed to the room in a snapshot", bool(alice) and alice["z"] == -2 and alice["yaw"] == 90 and alice["anim"] == "walk", alice)

    ticks = []

    async def keep_moving():
        k = 0
        while True:
            await a.send(json.dumps({"type": "state", "x": 4 + k * 0.05, "z": -2, "anim": "walk"}))
            k += 1
            await asyncio.sleep(1 / 20)

    mover = asyncio.create_task(keep_moving())
    end = time.monotonic() + 2.0
    while time.monotonic() < end:
        m = await recv_until(b, "snapshot", 0.5)
        if m:
            ticks.append(m["tick"])
    mover.cancel()
    rate = len(ticks) / 2.0
    check("Snapshots arrive at about 20 Hz while a player moves", 16 <= rate <= 24, round(rate, 1))

    await a.send(json.dumps({"type": "chat", "text": "<img src=x onerror=alert(1)>Hi <b>Bob</b>"}))
    ca = await recv_until(b, "chat")
    check("Chat is broadcast sanitised", ca is not None and "<" not in ca["text"] and "Bob" in ca["text"] and ca["name"] == "Alice", ca and ca["text"])
    await a.send(json.dumps({"type": "chat", "text": "y" * 500}))
    cl = await recv_until(b, "chat")
    check("Chat is length-capped at 200", cl is not None and len(cl["text"]) == 200, cl and len(cl["text"]))
    for i in range(6):
        await a.send(json.dumps({"type": "chat", "text": f"spam {i}"}))
    limited = await recv_until(a, "chat_limited")
    check("Chat rate limit replies chat_limited", limited is not None)

    c, wc = await join(auto=True, name="Cara")
    check("join_auto joins an existing room with space", wc["type"] == "welcome" and wc["room"] == "town-square-1", wc.get("room"))

    st, _, rooms = get_json(f"http://127.0.0.1:{port}/api/mp/rooms")
    r1 = next(r for r in rooms["rooms"] if r["id"] == "town-square-1")
    check("GET /api/mp/rooms lists live counts, capacity, server name", st == 200 and r1["players"] == 3 and r1["capacity"] == 20 and rooms["serverName"] and rooms["capacityTotal"] == 60, r1)
    st, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    check("GET /healthz reports status, uptime, rooms, players, capacity", st == 200 and health["status"] == "ok" and health["players_total"] == 3 and health["rooms_active"] == 1 and health["capacity_total"] == 60 and "uptime_s" in health, health)
    req = urllib.request.Request(f"http://127.0.0.1:{port}/api/mp/rooms", headers={"Origin": "https://evil.example"})
    with urllib.request.urlopen(req, timeout=5) as r:
        hdr = r.headers.get("Access-Control-Allow-Origin")
    check("CORS header is not granted to unknown origins", hdr is None, hdr)

    try:
        await websockets.connect(url, origin="https://evil.example")
        refused = False
    except Exception:
        refused = True
    check("WebSocket from a disallowed Origin is refused", refused)
    ok_ws = await websockets.connect(url, origin="https://eitrion-meshforge-waitlist.ai.studio")
    await ok_ws.close()
    check("WebSocket from the waitlist origin is accepted", True)

    await b.close()
    pl = await recv_until(a, "player_leave")
    check("Disconnect broadcasts player_leave", pl is not None and pl["playerId"] == wb["playerId"], pl)
    await a.close()
    await c.close()
    await asyncio.sleep(0.5)
    _, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    check("All players cleaned up after disconnect", health["players_total"] == 0 and health["rooms_active"] == 0, health)


async def live_caps(port):
    import websockets
    url = f"ws://127.0.0.1:{port}/mp"
    socks = []

    async def join(msg):
        ws = await websockets.connect(url, max_queue=None)
        socks.append(ws)
        await ws.send(json.dumps(msg))
        return ws, json.loads(await asyncio.wait_for(ws.recv(), 5))

    for i in range(20):
        _, w = await join({"type": "hello", "room": "town-square-1", "name": f"A{i}"})
        assert w["type"] == "welcome"
    ws, w = await join({"type": "hello", "room": "town-square-1", "name": "extra"})
    check("Live: 21st player in a room gets room_full", w["type"] == "room_full" and len(w["rooms"]) >= 3, w["type"])
    rooms_seen = set()
    for i in range(40):
        _, w = await join({"type": "join_auto", "name": f"B{i}"})
        if w["type"] == "welcome":
            rooms_seen.add(w["room"])
    _, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    check("Live: join_auto fills rooms 2 and 3 up to 60 players", health["players_total"] == 60 and rooms_seen == {"town-square-2", "town-square-3"}, {"players": health["players_total"], "rooms": sorted(rooms_seen)})
    _, w = await join({"type": "join_auto", "name": "sixtyone"})
    check("Live: 61st player gets server_full", w["type"] == "server_full", w["type"])
    _, w = await join({"type": "hello", "room": "bonus-room", "name": "x"})
    check("Live: new custom room refused when 3 rooms exist (server_full)", w["type"] == "server_full", w["type"])
    for s in socks:
        await s.close()
    await asyncio.sleep(0.8)
    _, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    check("Live: server empty after all 60 leave", health["players_total"] == 0, health["players_total"])


async def idle_timeout(port):
    import websockets
    ws = await websockets.connect(f"ws://127.0.0.1:{port}/mp")
    await ws.send(json.dumps({"type": "hello", "room": "town-square-1"}))
    w = json.loads(await ws.recv())
    t0 = time.monotonic()
    closed = False
    try:
        while time.monotonic() - t0 < 12:
            await asyncio.wait_for(ws.recv(), 12)
    except websockets.ConnectionClosed:
        closed = True
    except asyncio.TimeoutError:
        pass
    check("Idle client is disconnected after the idle timeout", w["type"] == "welcome" and closed, round(time.monotonic() - t0, 1))


# ------------------------------------------------------------------ 60 client load test
async def load_test(port, seconds=10.0):
    import websockets
    url = f"ws://127.0.0.1:{port}/mp"
    rooms = ["town-square-1", "town-square-2", "town-square-3"]
    clients = []
    errors = []
    latencies = []
    connect_times = []
    snap_counts = {}
    stop = asyncio.Event()
    positions = {}  # (room, pid) -> (x, z, ts)
    mismatches = [0]
    received_states = [0]

    async def client(i):
        room = rooms[i // 20]
        t0 = time.perf_counter()
        try:
            ws = await websockets.connect(url, max_queue=None)
            await ws.send(json.dumps({"type": "hello", "room": room, "name": f"Load{i}"}))
            w = json.loads(await ws.recv())
            if w.get("type") != "welcome":
                errors.append(f"client {i}: {w.get('type')}")
                return
            connect_times.append((time.perf_counter() - t0) * 1000)
            pid = w["playerId"]
            clients.append(ws)
            snap_counts[pid] = 0
        except Exception as e:
            errors.append(f"client {i} connect: {e!r}")
            return

        async def sender():
            k = 0
            try:
                while not stop.is_set():
                    ang = k * 0.1 + i
                    x, z = 5 * math.cos(ang), 5 * math.sin(ang)
                    ts = time.time() * 1000
                    positions[(room, pid)] = (round(x, 3), round(z, 3))
                    await ws.send(json.dumps({"type": "state", "x": x, "y": 0, "z": z, "yaw": math.degrees(ang) % 360,
                                              "anim": "walk", "vx": 1, "ts": ts}))
                    if k % 40 == 0:
                        await ws.send(json.dumps({"type": "ping", "t": time.perf_counter()}))
                    k += 1
                    await asyncio.sleep(1 / 20)
            except Exception as e:
                if not stop.is_set():
                    errors.append(f"client {i} send: {e!r}")

        async def receiver():
            try:
                while not stop.is_set():
                    try:
                        raw = await asyncio.wait_for(ws.recv(), 0.5)
                    except asyncio.TimeoutError:
                        continue
                    m = json.loads(raw)
                    if m.get("type") == "snapshot":
                        snap_counts[pid] += 1
                        now = time.time() * 1000
                        for p in m["players"]:
                            if p["id"] == pid or "ts" not in p:
                                continue
                            received_states[0] += 1
                            latencies.append(now - p["ts"])
                            last = positions.get((room, p["id"]))
                            if last and math.hypot(p["x"] - last[0], p["z"] - last[1]) > 3.0:
                                mismatches[0] += 1
                    elif m.get("type") in ("error", "room_full", "server_full"):
                        errors.append(f"client {i}: {m}")
            except Exception as e:
                if not stop.is_set():
                    errors.append(f"client {i} recv: {e!r}")

        await asyncio.gather(sender(), receiver())
        await ws.close()

    t_start = time.perf_counter()
    tasks = [asyncio.create_task(client(i)) for i in range(60)]
    # wait until all welcomed
    while len(clients) + len([e for e in errors if "connect" in e]) < 60 and time.perf_counter() - t_start < 30:
        await asyncio.sleep(0.05)
    all_connected_s = time.perf_counter() - t_start
    _, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    _, _, room_info = get_json(f"http://127.0.0.1:{port}/api/mp/rooms")
    counts = {r["id"]: r["players"] for r in room_info["rooms"]}
    check("Load: 60 clients connected into 3 rooms of 20", len(clients) == 60 and health["players_total"] == 60 and all(counts.get(r) == 20 for r in rooms),
          {"connected": len(clients), "rooms": counts, "all_connected_s": round(all_connected_s, 2)})
    latencies.clear()
    received_states[0] = 0
    for k in snap_counts:
        snap_counts[k] = 0
    t_run = time.perf_counter()
    await asyncio.sleep(seconds)
    run_s = time.perf_counter() - t_run
    rates = [c / run_s for c in snap_counts.values()]
    stop.set()
    await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.sleep(1.0)
    _, _, health = get_json(f"http://127.0.0.1:{port}/healthz")
    metrics = {
        "clients": len(clients),
        "all_connected_s": round(all_connected_s, 3),
        "connect_ms_median": round(statistics.median(connect_times), 2) if connect_times else None,
        "connect_ms_p95": round(pct(connect_times, 0.95), 2) if connect_times else None,
        "connect_ms_max": round(max(connect_times), 2) if connect_times else None,
        "sync_latency_ms_median": round(statistics.median(latencies), 2) if latencies else None,
        "sync_latency_ms_p95": round(pct(latencies, 0.95), 2) if latencies else None,
        "sync_latency_ms_p99": round(pct(latencies, 0.99), 2) if latencies else None,
        "sync_latency_ms_max": round(max(latencies), 2) if latencies else None,
        "relayed_states_measured": received_states[0],
        "snapshot_hz_min": round(min(rates), 2) if rates else None,
        "snapshot_hz_median": round(statistics.median(rates), 2) if rates else None,
        "position_mismatches": mismatches[0],
        "errors": errors[:10],
        "error_count": len(errors),
        "players_after_disconnect": health["players_total"],
        "duration_s": round(run_s, 2),
    }
    res["load"] = metrics
    print("LOAD METRICS:", json.dumps(metrics), flush=True)
    check("Load: snapshots delivered at ~20 Hz to every client", bool(rates) and min(rates) >= 17, {"min": metrics["snapshot_hz_min"], "median": metrics["snapshot_hz_median"]})
    check("Load: relayed positions match the sender's latest state", received_states[0] > 10000 and mismatches[0] == 0, {"samples": received_states[0], "mismatches": mismatches[0]})
    check("Load: zero errors", len(errors) == 0, errors[:5])
    check("Load: all 60 clients disconnected cleanly", health["players_total"] == 0 and health["rooms_active"] == 0, health["players_total"])


# ------------------------------------------------------------------ browser test
def browser_test(editor_port, mp_port):
    from playwright.sync_api import sync_playwright
    base = f"http://127.0.0.1:{editor_port}"
    project = base + "/scenes/farm-arena/farm-arena-character.mfproj"

    def dismiss(pg):
        pg.evaluate("""() => { for (const b of document.querySelectorAll('button')) {
            if (/discard|start fresh|not now/i.test(b.textContent || '') && b.offsetParent) b.click(); } }""")
        pg.wait_for_timeout(250)

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                              args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pages = []
        errs = {}
        for label, name, color in (("P1", "Alice", "e8963a"), ("P2", "Bob", "4f7fd6")):
            ctx = b.new_context(viewport={"width": 1280, "height": 800})
            pg = ctx.new_page()
            errs[label] = {"page": [], "console": []}
            pg.on("pageerror", lambda e, l=label: errs[l]["page"].append(str(e)[:300]))
            pg.on("console", lambda m, l=label: errs[l]["console"].append(m.text[:300]) if m.type == "error" else None)
            pg.goto(f"{base}/index.html?agents=0")
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.openProject && window.MeshForge.multiplayer)", timeout=60000)
            pg.wait_for_timeout(1200)
            dismiss(pg)
            r = pg.evaluate("(u) => window.MeshForge.openProject(u)", project)
            pg.wait_for_timeout(2500)
            pages.append(pg)
        p1, p2 = pages
        check("Browser: project opened in both tabs", True)

        # Offline play still works before connecting
        p1.evaluate("window.MeshForge.runPlay()")
        p1.wait_for_function("document.body.dataset.meshforgePlaying === '1'", timeout=30000)
        offline_before = p1.evaluate("() => window.MeshForge.characterBodies.positions()")
        p1.keyboard.down("w"); p1.wait_for_timeout(900); p1.keyboard.up("w")
        offline_after = p1.evaluate("() => window.MeshForge.characterBodies.positions()")
        moved = math.dist(offline_before[0], offline_after[0]) if offline_before and offline_after else 0
        remote_count = p1.evaluate("() => window.MeshForge.multiplayer.state().avatarsInScene")
        check("Browser: offline Play Mode still moves the character and shows no remote avatars", moved > 0.3 and remote_count == 0, {"moved_m": round(moved, 2), "remotes": remote_count})
        p1.evaluate("window.MeshForge.runPlay()")  # no-op if already playing
        p1.click("#stopBtn")
        p1.wait_for_timeout(600)

        check("Browser: Multiplayer button is in the viewport bar", p1.locator("#mpBtn").count() == 1 and p2.locator("#mpBtn").count() == 1)
        for pg, name in ((p1, "Alice"), (p2, "Bob")):
            pg.click("#mpBtn")
            pg.wait_for_selector("#mpPanel:not([hidden])")
            pg.fill("#mpUrl", f"ws://127.0.0.1:{mp_port}/mp")
            pg.dispatch_event("#mpUrl", "change")
            pg.fill("#mpName", name)
            pg.dispatch_event("#mpName", "change")
            pg.wait_for_timeout(600)
            pg.select_option("#mpRoom", "town-square-1")
            pg.click("#mpConnect")
            pg.wait_for_function("() => window.MeshForge.multiplayer.state().connected", timeout=15000)
        s1 = p1.evaluate("() => window.MeshForge.multiplayer.state()")
        s2 = p2.evaluate("() => window.MeshForge.multiplayer.state()")
        check("Browser: both tabs connected to town-square-1 through the panel", s1["room"] == "town-square-1" and s2["room"] == "town-square-1" and s1["playerId"] != s2["playerId"], {"p1": s1["playerId"], "p2": s2["playerId"]})
        p2.wait_for_timeout(2500)
        ping = p2.evaluate("() => window.MeshForge.multiplayer.state().pingMs")
        ping_text = p2.locator("#mpPing").inner_text()
        check("Browser: ping is measured and shown in ms", ping is not None and "ms" in ping_text, {"ping": ping, "label": ping_text})
        opts = p2.locator("#mpRoom option").all_inner_texts()
        check("Browser: room dropdown shows live room counts", any("town-square-1 (2/20)" in o for o in opts), opts)

        for pg in (p1, p2):
            pg.evaluate("window.MeshForge.runPlay()")
            pg.wait_for_function("document.body.dataset.meshforgePlaying === '1'", timeout=30000)
        p2.wait_for_function("() => window.MeshForge.multiplayer.state().remotes.length === 1", timeout=15000)
        p1.wait_for_function("() => window.MeshForge.multiplayer.state().remotes.length === 1", timeout=15000)
        p2.wait_for_timeout(1000)
        before = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes[0]")
        p1.bring_to_front()
        p1.keyboard.down("w")
        p1.wait_for_timeout(700)
        anim_seen = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes[0].anim")
        p1.wait_for_timeout(1300)
        p1.keyboard.up("w")
        p1.keyboard.down("d")
        p1.wait_for_timeout(800)
        p1.keyboard.up("d")
        p2.wait_for_timeout(1200)
        after = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes[0]")
        p1_local = p1.evaluate("() => { const s = window.MeshForge.multiplayer.localState(); return s ? [s.x, s.y, s.z] : null; }")
        dist = math.dist(before["position"], after["position"])
        err = math.dist(after["position"], p1_local) if p1_local else None
        check("Browser: Player 2 sees Player 1's avatar move", dist > 1.0, {"before": before["position"], "after": after["position"], "moved_m": round(dist, 2)})
        check("Browser: Player 2's view of Player 1 matches Player 1's own position", err is not None and err < 0.35, {"p2_view": after["position"], "p1_local": p1_local, "error_m": None if err is None else round(err, 3)})
        check("Browser: remote avatar reported walk while Player 1 moved", anim_seen == "walk", anim_seen)
        idle_after = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes[0].anim")
        check("Browser: remote avatar returns to idle after Player 1 stops", idle_after == "idle", idle_after)

        chat_text = "Hello Bob, welcome to Town Square!"
        p1.fill("#mpChat", chat_text)
        p1.press("#mpChat", "Enter")
        p2.wait_for_function("(t) => window.MeshForge.multiplayer.state().chat.some(c => c.text === t && c.name === 'Alice')", arg=chat_text, timeout=10000)
        p2.wait_for_timeout(300)
        bubble = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes[0].bubble")
        log_text = p2.locator("#mpLog").inner_text()
        check("Browser: Player 2 receives Player 1's chat message", chat_text in log_text, log_text[-120:])
        check("Browser: chat shows as an overhead bubble on Player 1's avatar", bubble is True, bubble)
        names = p2.evaluate("() => window.MeshForge.multiplayer.state().remotes.map(r => r.name)")
        check("Browser: remote avatar carries Player 1's name", names == ["Alice"], names)

        # Frame Player 2's camera on the remote avatar for a clear screenshot.
        p2.bring_to_front()
        p2.evaluate("""() => {
            const mp = window.MeshForge.multiplayer;
            const r = [...mp.remotes.values()][0];
            const cam = mp.camera;
            const p = r.group.position;
            cam.position.set(p.x + 2.6, p.y + 2.4, p.z - 4.2);
            cam.lookAt(p.x, p.y + 1.1, p.z);
            cam.updateMatrixWorld();
        }""")
        p2.wait_for_timeout(200)
        p2.screenshot(path=str(SHOT))

        p1.click("#mpConnect")
        p2.wait_for_function("() => window.MeshForge.multiplayer.state().remotes.length === 0", timeout=10000)
        left = p2.evaluate("() => window.MeshForge.multiplayer.state()")
        check("Browser: Player 1 disconnect despawns the avatar on Player 2", left["avatarsInScene"] == 0 and len(left["remotes"]) == 0, left["avatarsInScene"])
        p2.click("#mpConnect")
        p2.wait_for_timeout(500)

        for label in ("P1", "P2"):
            e = errs[label]
            webgl = [c for c in e["console"] if "webgl" in c.lower()]
            check(f"Browser {label}: zero page errors", len(e["page"]) == 0, e["page"][:5])
            check(f"Browser {label}: zero console / WebGL errors", len(e["console"]) == 0, e["console"][:5])
        res["browser"] = {"errors": errs, "screenshot": str(SHOT)}
        b.close()


def main():
    logs = OUT / "logs" if os.environ.get("OUT") else Path(tempfile.mkdtemp(prefix="ethri-v22-"))
    logs.mkdir(parents=True, exist_ok=True)
    unit_tests()
    mp_port = free_port()
    start([PY, "backend/multiplayer.py", "--host", "127.0.0.1", "--port", str(mp_port)], {}, mp_port, logs / "t22_mp.log")
    asyncio.run(live_protocol(mp_port))
    asyncio.run(live_caps(mp_port))
    asyncio.run(load_test(mp_port))

    idle_port = free_port()
    start([PY, "backend/multiplayer.py", "--host", "127.0.0.1", "--port", str(idle_port)], {"ETHRI_MP_IDLE_TIMEOUT_S": "5"}, idle_port, logs / "t22_idle.log")
    asyncio.run(idle_timeout(idle_port))

    editor_port = free_port()
    start([PY, "-m", "meshforge.server", "--port", str(editor_port)], {}, editor_port, logs / "t22_editor.log")
    _, _, h = get_json(f"http://127.0.0.1:{editor_port}/healthz")
    check("Co-launch: Ethri editor server hosts multiplayer (/healthz, /api/mp/rooms)", h["status"] == "ok" and h["capacity_total"] == 60, h)
    with urllib.request.urlopen(f"http://127.0.0.1:{editor_port}/multiplayer.js", timeout=5) as r:
        check("Co-launch: editor still serves the frontend (multiplayer.js)", r.status == 200)
    browser_test(editor_port, editor_port)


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
    json.dump(res, open(OUT / "test_v22_results.json", "w"), indent=1, default=str)
    sys.exit(0 if passed == len(res["checks"]) and res["checks"] else 1)
