"""Checks for the Windows / Antigravity connection fixes (branch feature/antigravity-windows-fixes).
Original MIT test. No model calls.

  python3 scripts/test_v15_antigravity_fixes.py [OUT_DIR]

Starts its own servers from this folder with the current Python interpreter (use the venv python
that has the core requirements). The browser part needs Playwright and Chrome.
"""
from __future__ import annotations

import importlib
import json
import mimetypes
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "test-results-v15")
OUT.mkdir(parents=True, exist_ok=True)
PY = sys.executable
results: list[dict] = []
procs: list[subprocess.Popen] = []


def check(name, ok, detail=None):
    results.append({"name": name, "ok": bool(ok), "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + ("" if detail is None else " " + json.dumps(detail, default=str)[:400]), flush=True)


def get(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def get_json(url):
    return json.loads(get(url)[2].decode())


def wait_http(url, timeout=30):
    end = time.time() + timeout
    while time.time() < end:
        try:
            if get(url)[0] == 200:
                return True
        except Exception:
            pass
        time.sleep(0.3)
    return False


def occupy(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", port))
    s.listen(1)
    return s


def port_is_free(port):
    try:
        s = occupy(port)
        s.close()
        return True
    except OSError:
        return False


def free_port_from(start):
    for port in range(start, start + 40):
        if port_is_free(port):
            return port
    raise RuntimeError("no free port")


def start_server(args, log_name):
    log = open(OUT / log_name, "w")
    p = subprocess.Popen([PY, "-m", "meshforge.server", *args], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    procs.append(p)
    return p


def runtime_port(proc, timeout=40):
    rf = ROOT / ".meshforge-runtime.json"
    end = time.time() + timeout
    while time.time() < end:
        if proc.poll() is not None:
            return None
        if rf.is_file():
            try:
                info = json.loads(rf.read_text())
                if info.get("pid") == proc.pid and wait_http(info["url"] + "/api/config", 2):
                    return info["port"]
            except Exception:
                pass
        time.sleep(0.3)
    return None


# ---------------------------------------------------------------- 1. port fallback + server start
was_free = port_is_free(8000)
hold = None if not was_free else occupy(8000)
main = start_server([], "server_main.log")
main_port = runtime_port(main)
check("server starts (python -m meshforge.server)", main_port is not None, {"port": main_port})
if was_free:
    check("automatic port fallback: port 8000 occupied, server moves to the next free port", main_port is not None and main_port > 8000, {"port": main_port})
else:
    check("automatic port fallback: 8000 was already taken on this box, server did not use it", main_port != 8000, {"port": main_port})
BASE = f"http://127.0.0.1:{main_port}"
log_text = (OUT / "server_main.log").read_text()
check("server prints the exact live URL", f"running at {BASE}" in log_text, [l for l in log_text.splitlines() if "running at" in l])

# ---------------------------------------------------------------- 2. MIME types + cache headers
sys.path.insert(0, str(ROOT))
from meshforge import server as srv  # noqa: E402

for ext in [".mjs", ".js", ".wasm"]:
    mimetypes.add_type("text/plain", ext, strict=True)
bad = {ext: mimetypes.guess_type("x" + ext)[0] for ext in [".mjs", ".js", ".wasm"]}
importlib.reload(srv)
fixed = {ext: mimetypes.guess_type("x" + ext)[0] for ext in [".mjs", ".js", ".wasm"]}
check("Windows simulation: a registry-style text/plain for .mjs/.js/.wasm is overridden when the server loads",
      all(v == "text/plain" for v in bad.values()) and fixed == {".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"},
      {"before": bad, "after": fixed})

expect = {
    "/vendor/rapier/rapier.mjs": "text/javascript",
    "/vendor/three.module.js": "text/javascript",
    "/app.js": "text/javascript",
    "/style.css": "text/css",
    "/": "text/html",
    "/index.html": "text/html",
}
for pattern, mime in [("*.wasm", "application/wasm"), ("*.glb", "model/gltf-binary"), ("*.gltf", "model/gltf+json"), ("*.fbx", "application/octet-stream")]:
    found = next((p for p in (ROOT / "frontend").rglob(pattern)), None)
    if found:
        expect["/" + found.relative_to(ROOT / "frontend").as_posix()] = mime
    else:
        ext = pattern[1:]
        check(f"Content-Type {ext}: no {ext} file in frontend, registered type checked in-process",
              mimetypes.guess_type("x" + ext)[0] == mime, mimetypes.guess_type("x" + ext)[0])
for path, mime in expect.items():
    st, hd, _ = get(BASE + path)
    ct = hd.get("content-type", "")
    check(f"Content-Type {path} is {mime}, Cache-Control: no-cache",
          st == 200 and ct.split(";")[0].strip() == mime and hd.get("cache-control") == "no-cache",
          {"status": st, "contentType": ct, "cacheControl": hd.get("cache-control")})
st, hd, body = get(BASE + "/scenes/farm-arena/farm-arena-character.mfproj")
check(".mfproj under /scenes is application/zip with Cache-Control: no-cache",
      st == 200 and hd.get("content-type", "").startswith("application/zip") and hd.get("cache-control") == "no-cache", hd.get("content-type"))
st, hd, _ = get(BASE + "/vendor/rapier/rapier.mjs", headers={"If-None-Match": '"stale-etag"', "If-Modified-Since": "Wed, 09 Dec 2026 00:00:00 GMT"})
check("conditional request for rapier.mjs gets a full 200 (never 304), so a stale cached MIME cannot survive",
      st == 200 and hd.get("content-type", "").startswith("text/javascript"), {"status": st, "contentType": hd.get("content-type")})

# ---------------------------------------------------------------- 3. rapierPromise reset
hook = OUT / "hook.mjs"
hook.write_text("""export async function resolve(specifier, context, next) {
  if (specifier === '@dimforge/rapier3d-compat') return { url: 'mf-rapier:main', shortCircuit: true };
  if (specifier.endsWith('vendor/rapier/rapier.mjs')) return { url: 'mf-rapier:fallback', shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith('mf-rapier:')) {
    if (url.endsWith('main')) globalThis.__rapierLoads = (globalThis.__rapierLoads || 0) + 1;
    if ((globalThis.__rapierLoads || 0) <= 1) throw new Error('simulated MIME failure');
    return { format: 'module', shortCircuit: true, source: 'export default { init: async () => {}, World: class {} };' };
  }
  return next(url, context);
}
""")
runner = OUT / "rapier_retry.mjs"
runner.write_text("""const { loadRapier } = await import(process.argv[2]);
let first = 'no error';
try { await loadRapier(); } catch (e) { first = e.message; }
let second = 'ok';
try { await loadRapier(); } catch (e) { second = 'failed: ' + e.message; }
console.log(JSON.stringify({ firstAttempt: first, secondAttempt: second }));
""")
if shutil.which("node"):
    r = subprocess.run(["node", "--no-warnings", "--loader", str(hook), str(runner), (ROOT / "frontend/runtime/physics.js").as_uri()], capture_output=True, text=True, timeout=60)
    try:
        d = json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        d = {"stdout": r.stdout, "stderr": r.stderr[-500:]}
    check("rapierPromise: a failed physics load is not cached, the next Play retries and succeeds", d.get("firstAttempt") != "no error" and d.get("secondAttempt") == "ok", d)
else:
    check("rapierPromise retry (node not installed)", False)

# ---------------------------------------------------------------- 4. --port fallback + --project
extra = Path(tempfile.mkdtemp(prefix="mf-cli-")) / "my level.mfproj"
shutil.copy(ROOT / "data/scenes/farm-arena/farm-arena.mfproj", extra)
p2_start = free_port_from(8100)
hold2 = occupy(p2_start)
p2 = start_server(["--port", str(p2_start), "--project", str(extra)], "server_cli.log")
p2_port = runtime_port(p2)
log2 = (OUT / "server_cli.log").read_text()
check("--port N occupied: server falls back to N+1 and prints the live URL",
      p2_port == p2_start + 1 and f"running at http://127.0.0.1:{p2_port}" in log2 and f"Port {p2_start} is not available" in log2,
      {"requested": p2_start, "actual": p2_port})
if p2_port:
    plist = get_json(f"http://127.0.0.1:{p2_port}/api/projects")
    cli = [x for x in plist if x.get("source") == "cli"]
    st, hd, body = get(f"http://127.0.0.1:{p2_port}/api/projects/my%20level.mfproj")
    check("--project file outside data/scenes is listed by /api/projects and downloadable by name", bool(cli) and st == 200 and body[:2] == b"PK", {"cli": cli, "status": st})
    p3 = subprocess.run([PY, "-m", "meshforge.server", "--port", str(p2_start), "--no-fallback"], cwd=ROOT, capture_output=True, text=True, timeout=30)
    check("--no-fallback exits with a clear message when the port is taken", p3.returncode != 0 and "No free port" in (p3.stdout + p3.stderr), (p3.stdout + p3.stderr).strip()[-200:])
hold2.close()
if p2.poll() is None:
    p2.terminate()
    p2.wait(timeout=10)

# ---------------------------------------------------------------- 5. /api/projects and /api/agent/status
plist = get_json(BASE + "/api/projects")
names = sorted(x["name"] for x in plist)
check("GET /api/projects lists the farm arena .mfproj files", "farm-arena-character.mfproj" in names and "farm-arena.mfproj" in names, names)
st, hd, body = get(BASE + "/api/projects/farm-arena-character.mfproj")
check("GET /api/projects/<name> returns the .mfproj bytes", st == 200 and body[:2] == b"PK", {"status": st, "bytes": len(body)})
st, _, _ = get(BASE + "/api/projects/..%2F..%2Frequirements.txt")
check("project fetch refuses paths outside the project folders", st == 404, {"status": st})
st0 = get_json(BASE + "/api/agent/status")
check("GET /api/agent/status reports the port and no page before a browser opens", st0.get("port") == main_port and st0.get("hostConnected") is False,
      {k: st0.get(k) for k in ("port", "hostConnected", "playing", "agents")})

# ---------------------------------------------------------------- 6. browser
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

if sync_playwright is None:
    check("Playwright available", False, "run with a python that has Playwright")
else:
    with sync_playwright() as pw:
        chrome = os.environ.get("CHROME", "/usr/bin/google-chrome")
        gl_args = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
        console: list[str] = []
        rapier_responses: list[dict] = []

        def watch(page, tag):
            page.on("console", lambda m: console.append(f"{tag} {m.type}: {m.text[:300]}"))
            page.on("pageerror", lambda e: console.append(f"{tag} pageerror: {str(e)[:300]}"))
            page.on("response", lambda r: rapier_responses.append({"url": r.url, "status": r.status, "type": r.headers.get("content-type"), "fromCache": r.from_service_worker}) if "rapier.mjs" in r.url else None)

        # Windows cache simulation: a Chromium profile whose disk cache holds rapier.mjs as text/plain.
        profile = tempfile.mkdtemp(prefix="mf-profile-")
        pctx = pw.chromium.launch_persistent_context(profile, executable_path=chrome, args=gl_args, viewport={"width": 1280, "height": 720})
        poison = pctx.new_page()
        poison.route("**/vendor/rapier/rapier.mjs", lambda route: route.fulfill(status=200, body="export default {};", headers={
            "Content-Type": "text/plain", "Last-Modified": "Wed, 09 Dec 2026 00:00:00 GMT"}))
        poison.goto(BASE + "/?noautosave=1")
        poison.evaluate("() => fetch('/vendor/rapier/rapier.mjs').then(r => r.text())")
        poison.wait_for_timeout(800)
        poison.close()
        cached = pctx.new_page()
        watch(cached, "cached")
        cached.goto(BASE + "/?project=farm-arena-character.mfproj&autoplay=1&agents=1")
        cached.wait_for_function("window.MeshForge && window.MeshForge.urlBoot", timeout=90000)
        cached.wait_for_timeout(2500)
        boot = cached.evaluate("window.MeshForge.urlBoot")
        playing = cached.evaluate("document.body.dataset.meshforgePlaying === '1'")
        mime_errors = [c for c in console if "MIME" in c or "Failed to load module script" in c]
        check("a stale text/plain copy of rapier.mjs in Chromium's disk cache no longer breaks Play (same browser profile)",
              bool(boot and (boot.get("playing") or {}).get("ok")) and playing and not mime_errors,
              {"playing": playing, "mimeErrors": mime_errors, "rapierResponses": rapier_responses[-3:]})
        cached.screenshot(path=str(OUT / "01_cached_profile_autoplay.png"))
        pctx.close()

        console.clear()
        browser = pw.chromium.launch(executable_path=chrome, args=gl_args)
        ctx = browser.new_context(viewport={"width": 1280, "height": 720})
        page = ctx.new_page()
        watch(page, "tab1")
        host_sockets: list[str] = []
        page.on("websocket", lambda ws: host_sockets.append(ws.url) if "/agent/host" in ws.url else None)
        page.goto(BASE + "/?project=farm-arena-character.mfproj&agents=1")
        page.wait_for_function("window.MeshForge && window.MeshForge.urlBoot", timeout=90000)
        page.wait_for_timeout(1500)
        boot = page.evaluate("window.MeshForge.urlBoot")
        st1 = get_json(BASE + "/api/agent/status")
        check("?project=farm-arena-character.mfproj loads the project", bool(boot and (boot.get("opened") or {}).get("ok")), boot and boot.get("opened"))
        check("/agent/host connects on page load in Editor mode (before Play)",
              len(host_sockets) >= 1 and st1.get("hostConnected") is True and st1.get("playing") is False and st1.get("mode") == "editor",
              {"sockets": host_sockets, "status": {k: st1.get(k) for k in ("hostConnected", "mode", "playing", "activeProject")}})
        check("status shows the active project loaded from the URL", st1.get("activeProject") == "farm-arena-character.mfproj", st1.get("activeProject"))
        pill = page.evaluate("document.getElementById('agentLinkPill')?.innerText")
        check("Agent Link status pill shows the page is connected", bool(pill) and "connected" in pill, pill)

        houses = page.evaluate("() => window.__meshforge.sceneObjects().filter(o => o.name === 'House').map(o => ({id: o.userData.sceneId, group: o.isGroup, parts: o.children.length}))")
        loose = page.evaluate(r"() => window.__meshforge.sceneObjects().filter(o => /^mesh(_\d+)?$/.test(o.name)).length")
        check("reopened .mfproj keeps the 6 house groups, no loose mesh_N parts", len(houses) == 6 and all(h["group"] and h["parts"] == 2 for h in houses) and loose == 0,
              {"houses": houses, "loose": loose})

        cli = [PY, str(ROOT / "scripts/agent_client.py"), "--url", BASE, "--name", "Antigravity"]

        def run_client(*args, timeout=120):
            r = subprocess.run(cli + list(args), capture_output=True, text=True, timeout=timeout, cwd=ROOT)
            try:
                return r.returncode, json.loads(r.stdout)
            except Exception:
                return r.returncode, {"stdout": r.stdout[-500:], "stderr": r.stderr[-500:]}

        rc, out = run_client("play")
        page.wait_for_timeout(2500)
        playing = page.evaluate("document.body.dataset.meshforgePlaying === '1'")
        check("agent 'Antigravity' starts Play over Agent Link while the page was in Editor mode", rc == 0 and playing,
              {"rc": rc, "playing": playing, "play": (out.get("play") or {}).get("ok")})
        st2 = get_json(BASE + "/api/agent/status")
        check("status reports Play running, with companion and character ids",
              st2.get("playing") is True and st2.get("companionId") == "capsule_2" and st2.get("characterId") == "capsule",
              {k: st2.get(k) for k in ("playing", "mode", "companionId", "characterId", "allowAgents")})

        holder = subprocess.Popen([PY, "-c", """
import asyncio, json, sys, urllib.request
base, name = sys.argv[1], sys.argv[2]
async def main():
    from websockets.asyncio.client import connect
    req = urllib.request.Request(base + '/api/agent/tokens', data=json.dumps({'name': name, 'scopes': ['world:read', 'play']}).encode(), headers={'Content-Type': 'application/json'})
    tok = json.loads(urllib.request.urlopen(req).read())['token']
    async with connect(base.replace('http', 'ws', 1) + '/agent/link') as ws:
        await ws.send(json.dumps({'t': 'hello', 'token': tok, 'agent': {'name': name}, 'proto': 1}))
        print(await ws.recv(), flush=True)
        await asyncio.sleep(10)
asyncio.run(main())
""", BASE, "Antigravity"], stdout=subprocess.PIPE, text=True)
        time.sleep(3)
        st3 = get_json(BASE + "/api/agent/status")
        pill = page.evaluate("document.getElementById('agentLinkPill')?.innerText")
        check("connected agent appears in /api/agent/status with its own name 'Antigravity'", any(a.get("name") == "Antigravity" for a in st3.get("agents", [])), st3.get("agents"))
        check("status pill shows the connected agent name", bool(pill) and "Antigravity" in pill, pill)
        page.screenshot(path=str(OUT / "02_play_agent_connected.png"))
        holder.wait(timeout=30)

        rc, out = run_client("connect")
        check("agent_client connect with custom name is welcomed as 'Antigravity'", rc == 0 and out.get("agent") == "Antigravity", out.get("agent"))
        rc, out = run_client("world")
        check("agent_client world: summary + perceive succeed", rc == 0 and (out.get("summary") or {}).get("ok") and (out.get("perceive") or {}).get("ok"), {"agent": out.get("agent")})
        rc, out = run_client("say", "--text", "Hello from Antigravity")
        check("agent_client say: binds the companion and the say intent finishes", rc == 0 and (out.get("say") or {}).get("ok") is True,
              {"bind": (out.get("bind") or {}).get("ok"), "say": ((out.get("say") or {}).get("event") or {}).get("name")})
        rc, out = run_client("move", "--to=-6,0,-4")
        mv = out.get("move") or {}
        check("agent_client move: companion walks to (-6, 0, -4)", rc == 0 and mv.get("ok") is True,
              {"event": (mv.get("event") or {}).get("name"), "bind": (out.get("bind") or {}).get("code") or (out.get("bind") or {}).get("ok")})
        page.screenshot(path=str(OUT / "03_after_agent_move.png"))

        page.bring_to_front()
        page.keyboard.press("Escape")
        page.wait_for_timeout(1500)
        st4 = get_json(BASE + "/api/agent/status")
        check("Agent Link stays connected after Play stops (back in Editor mode)", st4.get("hostConnected") is True and st4.get("playing") is False,
              {k: st4.get(k) for k in ("hostConnected", "playing", "mode")})

        # physics failure hint
        page2 = ctx.new_page()
        watch(page2, "nophysics")
        page2.route("**/vendor/rapier/rapier.mjs", lambda route: route.fulfill(status=200, body="not a module", headers={"Content-Type": "text/plain"}))
        page2.goto(BASE + "/?project=farm-arena-character.mfproj&autoplay=1&agents=1")
        page2.wait_for_function("window.MeshForge && window.MeshForge.urlBoot", timeout=90000)
        page2.wait_for_timeout(1500)
        msg = page2.evaluate("document.getElementById('progMsg')?.textContent")
        check("physics load failure shows a clear hint in the status bar", bool(msg) and "Physics did not start" in msg and "rapier" in msg.lower(), msg)
        page2.unroute("**/vendor/rapier/rapier.mjs")
        retry = page2.evaluate("() => window.MeshForge.runPlay()")
        page2.wait_for_timeout(2500)
        playing2 = page2.evaluate("document.body.dataset.meshforgePlaying === '1'")
        check("after the failure is gone, pressing Play again starts physics (no sticky rejected promise)", bool(retry and retry.get("ok")) and playing2,
              {"retry": retry and retry.get("ok"), "playing": playing2})
        page2.close()
        page.wait_for_timeout(1000)

        # multi-tab
        tab1_host: list[str] = []
        page.on("websocket", lambda ws: tab1_host.append(ws.url) if "/agent/host" in ws.url else None)
        tab2 = ctx.new_page()
        tab2_host: list[str] = []
        tab2.on("websocket", lambda ws: tab2_host.append(ws.url) if "/agent/host" in ws.url else None)
        tab2.goto(BASE + "/?agents=1&noautosave=1")
        tab2.wait_for_function("window.MeshForge && window.MeshForge.agentLink", timeout=90000)
        tab2.wait_for_timeout(2000)
        s_tab1 = page.evaluate("window.MeshForge.agentLink.status()")
        s_tab2 = tab2.evaluate("window.MeshForge.agentLink.status()")
        pill1 = page.evaluate("document.getElementById('agentLinkPill')?.innerText")
        take_visible = page.evaluate("() => { const b = document.getElementById('agentLinkTake'); return !!b && getComputedStyle(b).display !== 'none'; }")
        check("second tab takes Agent Link; first tab is superseded and shows 'Take Agent Link control'",
              s_tab1 == "superseded" and s_tab2 == "connected" and take_visible, {"tab1": s_tab1, "tab2": s_tab2, "pill1": pill1})
        n1, n2 = len(tab1_host), len(tab2_host)
        tab2.wait_for_timeout(12000)
        check("no reconnect storm: neither tab opens new /agent/host sockets over 12 s", len(tab1_host) == n1 and len(tab2_host) == n2,
              {"tab1Sockets": [n1, len(tab1_host)], "tab2Sockets": [n2, len(tab2_host)]})
        page.screenshot(path=str(OUT / "04_tab1_superseded.png"))
        page.evaluate("window.MeshForge.agentLink.takeControl()")
        page.wait_for_timeout(1500)
        s_tab1 = page.evaluate("window.MeshForge.agentLink.status()")
        s_tab2 = tab2.evaluate("window.MeshForge.agentLink.status()")
        check("'Take Agent Link control' in the first tab takes the link back; second tab becomes superseded",
              s_tab1 == "connected" and s_tab2 == "superseded", {"tab1": s_tab1, "tab2": s_tab2})
        tab2.close()
        page.wait_for_timeout(1500)
        st6 = get_json(BASE + "/api/agent/status")
        check("closing the superseded tab leaves the controlling tab connected",
              st6.get("hostConnected") is True and page.evaluate("window.MeshForge.agentLink.status()") == "connected", st6.get("hostConnected"))

        mime_errors = [c for c in console if ("MIME" in c or "Failed to load module script" in c) and not c.startswith("nophysics")]
        page_errors = [c for c in console if "pageerror" in c and not c.startswith("nophysics")]
        check("no module MIME errors in the browser console", not mime_errors, mime_errors)
        check("no uncaught page errors", not page_errors, page_errors)
        browser.close()

for p in procs:
    if p.poll() is None:
        p.terminate()
for p in procs:
    try:
        p.wait(timeout=10)
    except Exception:
        p.kill()
if hold is not None:
    hold.close()

failed = [r for r in results if not r["ok"]]
(OUT / "results.json").write_text(json.dumps(results, indent=2, default=str))
print(f"{len(results)} checks, {len(failed)} failed")
sys.exit(1 if failed else 0)
