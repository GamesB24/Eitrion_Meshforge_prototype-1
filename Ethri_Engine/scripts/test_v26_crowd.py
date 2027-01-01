"""End-to-end Playwright + Rust/Python backend test for v26 Procedural Crowd Generator."""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


PORT = int(os.environ.get("PORT") or _free_port())
URL = f"http://127.0.0.1:{PORT}/"
SHOT = os.environ.get("SHOT", "/workspace/ethri/crowd_preview.png")

checks: list[tuple[str, bool, str]] = []
procs: list[subprocess.Popen] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    checks.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}: {name}" + (f" -> {detail}" if detail else ""))


def api_json(path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"http://127.0.0.1:{PORT}{path}",
        data=data,
        headers={"Content-Type": "application/json"} if data is not None else {},
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def start_server() -> None:
    log = Path("/tmp/ethri_v26_crowd.log")
    f = open(log, "w")
    p = subprocess.Popen(
        [sys.executable, "-m", "meshforge.server", "--port", str(PORT), "--no-fallback"],
        cwd=str(ROOT), stdout=f, stderr=subprocess.STDOUT,
    )
    procs.append(p)
    for _ in range(150):
        try:
            urllib.request.urlopen(f"{URL}index.html", timeout=1).read()
            return
        except Exception:
            if p.poll() is not None:
                break
            time.sleep(0.2)
    raise RuntimeError(f"Server did not start on {PORT}; see {log}")


SAVE = """async () => { const b = await window.__meshforge.buildProject(); const u = new Uint8Array(await b.arrayBuffer());
  let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }"""
OPEN_B64 = """async (b) => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return window.MeshForge.openProject(u.buffer); }"""
DISMISS = """() => { for (const b of document.querySelectorAll('button')) {
  if (/discard|start fresh|not now/i.test(b.textContent || '') && b.offsetParent) b.click(); } }"""


def main() -> int:
    start_server()
    try:
        # 1. Rust + Python backend checks
        r1 = api_json("/api/crowd/generate", {
            "name": "Stress1000", "count": 1000, "shape": "rect",
            "halfExtents": [45, 45], "spacing": 1.3, "seed": 77,
            "pawns": ["builtin:humanoid", "builtin:gnm_proxy"],
        })
        c1 = r1["crowd"]
        check("Backend generates 1000 agents via Rust native kernel",
              r1.get("ok") and c1["engine"] == "rust" and c1["placed"] >= 900,
              f"engine={c1['engine']} placed={c1['placed']} genMs={c1['genMs']}")

        # Determinism check
        r1b = api_json("/api/crowd/generate", {
            "id": c1["id"], "name": "Stress1000", "count": 1000, "shape": "rect",
            "halfExtents": [45, 45], "spacing": 1.3, "seed": 77,
            "pawns": ["builtin:humanoid", "builtin:gnm_proxy"],
        })
        check("Crowd generation is deterministic for same seed",
              r1b["crowd"]["agents"][:14] == c1["agents"][:14])

        # Step wandering + avoidance
        st_step = api_json("/api/crowd/step", {"id": c1["id"], "dt": 0.1})
        moved = st_step["crowds"][c1["id"]][0] != c1["agents"][0] or st_step["crowds"][c1["id"]][1] != c1["agents"][1]
        check("Backend Rust step moves wandering agents",
              st_step.get("ok") and st_step["engine"] == "rust" and moved,
              f"stepMs={st_step['stepMs']}")

        # Spline corridor shape
        r_sp = api_json("/api/crowd/generate", {
            "name": "Parade", "count": 120, "shape": "spline",
            "splinePoints": [[-20, 0], [0, 8], [20, 0]], "halfExtents": [20, 3], "spacing": 1.0, "seed": 9,
        })
        check("Spline corridor crowd generates agents", r_sp["crowd"]["placed"] >= 100, str(r_sp["crowd"]["placed"]))
        api_json("/api/crowd/clear", {})

        # 2. Browser Playwright checks
        page_errors: list[str] = []
        console_errors: list[str] = []
        with sync_playwright() as pw:
            br = pw.chromium.launch(
                executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                headless=True,
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            )
            pg = br.new_page(viewport={"width": 1360, "height": 840})
            pg.on("pageerror", lambda e: page_errors.append(str(e)))
            pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            pg.goto(URL, wait_until="domcontentloaded", timeout=30000)
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.crowd && window.MeshForge.actions)", timeout=20000)
            pg.evaluate(DISMISS)
            pg.wait_for_timeout(300)

            btn = pg.locator("#crowdBtn")
            check("Crowd button mounted in Content Browser header", btn.is_visible())
            check("Crowd logo loaded on #crowdBtn", pg.evaluate("""() => {
              const img = document.querySelector('#crowdBtn img.ethri-logo');
              return !!(img && img.dataset.ethriLogo === 'crowd' && img.complete && img.naturalWidth > 0);
            }"""))

            btn.click()
            pg.wait_for_selector("#crowdPanel:not([hidden])", timeout=5000)
            check("Crowd panel opens", pg.locator("#crowdPanel").is_visible())

            # Generate 400-agent instanced crowd via agent action
            res = pg.evaluate("""() => window.MeshForge.actions.crowdGenerate({
              name: 'Plaza Crowd', count: 400, shape: 'circle', center: [0, 0],
              halfExtents: [18, 18], spacing: 1.2, seed: 123, pawns: ['builtin:humanoid', 'builtin:gnm_proxy'], behavior: 'wander'
            })""")
            pg.wait_for_timeout(300)
            check("Frontend renders 400-agent GPU instanced crowd", res.get("ok") and res.get("placed", 0) >= 350, str(res))

            inst_info = pg.evaluate("""() => {
              const st = window.MeshForge.actions.crowdState();
              return { total: st.totalAgents, nativeRust: st.nativeRust, crowds: st.crowds.length };
            }""")
            check("Crowd state reports GPU-instanced agents and Rust backend",
                  inst_info["total"] >= 350 and inst_info["nativeRust"] is True, str(inst_info))

            # Step wander in browser
            step_res = pg.evaluate("() => window.MeshForge.actions.crowdStep(0.1)")
            check("Agent action crowdStep succeeds", step_res.get("ok") and step_res.get("count") == 1)

            # Screenshot
            Path(SHOT).parent.mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=SHOT)
            check("Screenshot captured", Path(SHOT).is_file() and Path(SHOT).stat().st_size > 5000, SHOT)

            # .mfproj save/load roundtrip
            pg.evaluate("() => window.MeshForge.actions.addPrimitive('cube')")
            pg.wait_for_timeout(150)
            b64 = pg.evaluate(SAVE)
            pg.evaluate("() => window.MeshForge.actions.crowdClear()")
            pg.wait_for_timeout(150)
            check("Clear empties crowds", pg.evaluate("() => window.MeshForge.actions.crowdState().totalAgents") == 0)

            pg.evaluate(OPEN_B64, b64)
            pg.wait_for_timeout(400)
            restored = pg.evaluate("() => window.MeshForge.actions.crowdState()")
            check(".mfproj roundtrip regenerates crowd from saved seed",
                  restored["totalAgents"] >= 350 and len(restored["crowds"]) == 1 and restored["crowds"][0]["seed"] == 123)

            check("Zero page errors", len(page_errors) == 0, str(page_errors[:3]))
            check("Zero console errors", len(console_errors) == 0, str(console_errors[:3]))
            br.close()
    finally:
        for p in procs:
            p.terminate()
            try:
                p.wait(timeout=5)
            except Exception:
                p.kill()

    passed = sum(1 for _, ok, _ in checks if ok)
    total = len(checks)
    print(f"SUMMARY: {passed}/{total} passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
