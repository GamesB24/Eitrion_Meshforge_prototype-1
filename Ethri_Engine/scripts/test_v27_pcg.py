"""End-to-end Playwright + Rust/Python backend test for v27 PCG (Procedural Content Generation)."""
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
SHOT = os.environ.get("SHOT", "/workspace/ethri/pcg_preview.png")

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
    log = Path("/tmp/ethri_v27_pcg.log")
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
        pr = api_json("/api/pcg/presets")
        check("Backend lists forest, city, scatter presets",
              pr.get("ok") and {p["id"] for p in pr["presets"]} == {"forest", "city", "scatter"})

        rf = api_json("/api/pcg/generate", {"preset": "forest", "seed": 55, "exclusions": [[0, 0, 8.0]]})
        lf = rf["layer"]
        pts = lf["points"]
        in_excl = any((pts[i] ** 2 + pts[i + 2] ** 2) < 7.9 ** 2 for i in range(0, len(pts), 6))
        check("Rust PCG Forest generates instances and respects exclusion zone",
              rf.get("ok") and lf["engine"] == "rust" and lf["count"] > 100 and not in_excl,
              f"engine={lf['engine']} count={lf['count']} genMs={lf['genMs']}")

        # Heightmap slope filtering check (steep cliff on right half should be filtered out)
        gn = 16
        hm = [0.0 if (ix < 8) else (ix - 7) * 6.0 for iz in range(gn) for ix in range(gn)]
        r_slope = api_json("/api/pcg/generate", {
            "preset": "forest", "seed": 55, "halfExtents": [20, 20], "spacing": 2.5,
            "maxSlopeDeg": 15.0, "heightmap": hm, "gridN": gn, "hmBounds": [-20, 20, -20, 20], "exclusions": [],
        })
        spts = r_slope["layer"]["points"]
        right_pts = sum(1 for i in range(0, len(spts), 6) if spts[i] > 3.0)
        left_pts = sum(1 for i in range(0, len(spts), 6) if spts[i] < -3.0)
        check("Rust PCG filters steep terrain slopes (>15 deg)", left_pts > 10 and right_pts == 0,
              f"left={left_pts} right={right_pts}")

        rd = api_json("/api/pcg/describe", {"prompt": "dense city blocks with wide plaza seed 88"})
        check("Backend plain-English describe builds city preset",
              rd.get("ok") and rd["layer"]["preset"] == "city" and rd["layer"]["seed"] == 88 and rd["layer"]["count"] > 20,
              f"count={rd['layer']['count']}")
        api_json("/api/pcg/clear", {})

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
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.pcg && window.MeshForge.actions)", timeout=20000)
            pg.evaluate(DISMISS)
            pg.wait_for_timeout(300)

            btn = pg.locator("#pcgBtn")
            check("PCG button mounted in Content Browser header", btn.is_visible())
            check("PCG Systems logo loaded on #pcgBtn", pg.evaluate("""() => {
              const img = document.querySelector('#pcgBtn img.ethri-logo');
              return !!(img && img.dataset.ethriLogo === 'pcg' && img.complete && img.naturalWidth > 0);
            }"""))

            btn.click()
            pg.wait_for_selector("#pcgPanel:not([hidden])", timeout=5000)
            check("PCG panel opens", pg.locator("#pcgPanel").is_visible())

            # Generate Forest + City via agent actions
            g_forest = pg.evaluate("() => window.MeshForge.actions.pcgGenerate({ preset: 'forest', seed: 101, halfExtents: [28, 28], spacing: 3.0 })")
            pg.wait_for_timeout(250)
            check("Frontend renders Forest PCG layer with Rust backend",
                  g_forest.get("ok") and g_forest.get("count", 0) > 100 and g_forest.get("engine") == "rust",
                  str(g_forest))

            # Screenshot of procedural forest + PCG panel
            Path(SHOT).parent.mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=SHOT)
            check("Screenshot captured", Path(SHOT).is_file() and Path(SHOT).stat().st_size > 5000, SHOT)

            # Describe city & bake to actors
            g_city = pg.evaluate("() => window.MeshForge.actions.pcgDescribe('city blocks with central plaza')")
            check("Frontend pcgDescribe builds city layer", g_city.get("ok") and g_city.get("count", 0) > 20)
            bake_res = pg.evaluate("() => window.MeshForge.actions.pcgBake(null, 12)")
            check("Bake to Actors creates scene meshes", bake_res.get("ok") and bake_res.get("baked") == 12, str(bake_res))

            # .mfproj roundtrip
            pg.evaluate("() => window.MeshForge.actions.addPrimitive('cube')")
            pg.wait_for_timeout(150)
            b64 = pg.evaluate(SAVE)
            pg.evaluate("() => window.MeshForge.actions.pcgClear()")
            pg.wait_for_timeout(150)
            check("Clear empties PCG layers", pg.evaluate("() => window.MeshForge.actions.pcgState().totalInstances") == 0)

            pg.evaluate(OPEN_B64, b64)
            pg.wait_for_timeout(450)
            restored = pg.evaluate("() => window.MeshForge.actions.pcgState()")
            check(".mfproj roundtrip restores PCG layers deterministically",
                  len(restored["layers"]) == 2 and restored["totalInstances"] > 120)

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
