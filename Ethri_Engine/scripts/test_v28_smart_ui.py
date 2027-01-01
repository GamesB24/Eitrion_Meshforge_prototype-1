"""End-to-end Playwright + Python backend test for v28 Smart UI System."""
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
SHOT = os.environ.get("SHOT", "/workspace/ethri/smart_ui_preview.png")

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
    log = Path("/tmp/ethri_v28_smart_ui.log")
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
        # 1. Python backend checks
        r = api_json("/api/smart-ui/generate", {
            "prompt": "Neon sci-fi shooter HUD with health bar, stamina, score, minimap, timer and pause menu",
            "name": "Cyber HUD",
        })
        u = r["ui"]
        check("Backend generates neon-arcade HUD with requested widgets",
              r.get("ok") and u["theme"] == "neon-arcade" and {"health_bar", "stamina_bar", "score", "minimap", "timer", "pause_menu"} <= set(u["widgets"]),
              f"theme={u['theme']} widgets={u['widgets']}")
        check("Generated HTML wires data-smart-action buttons to Controls",
              'data-smart-action="jump"' in u["html"] and 'data-smart-action="interact"' in u["html"])

        r_upd = api_json("/api/smart-ui/update", {"id": u["id"], "html": u["html"] + "<!-- edited -->"})
        check("Backend HTML/CSS update persists", "<!-- edited -->" in r_upd["ui"]["html"])
        api_json("/api/smart-ui/load", {})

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
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.smartUi && window.MeshForge.controls && window.MeshForge.actions)", timeout=20000)
            pg.evaluate(DISMISS)
            pg.wait_for_timeout(300)

            btn = pg.locator("#smartUiBtn")
            check("Smart UI button mounted in Content Browser header", btn.is_visible())
            check("Smart UI logo loaded on #smartUiBtn", pg.evaluate("""() => {
              const img = document.querySelector('#smartUiBtn img.ethri-logo');
              return !!(img && img.dataset.ethriLogo === 'smartUi' && img.complete && img.naturalWidth > 0);
            }"""))

            btn.click()
            pg.wait_for_selector("#smartUiPanel:not([hidden])", timeout=5000)
            check("Smart UI panel opens", pg.locator("#smartUiPanel").is_visible())

            # Generate HUD via agent action and preview overlay
            gen = pg.evaluate("""() => window.MeshForge.actions.smartUiGenerate({
              prompt: 'Neon sci-fi shooter HUD with health bar, stamina, score, minimap, objective and pause menu',
              name: 'Arena HUD'
            })""")
            pg.evaluate("() => window.MeshForge.actions.smartUiPreview(true)")
            pg.wait_for_timeout(250)
            check("Smart UI overlay renders generated HUD",
                  gen.get("ok") and pg.locator("#ethriSmartUiOverlay").is_visible() and pg.locator("#ethriSmartUiOverlay .sui-minimap").is_visible())

            # Screenshot showing live HUD overlay + Smart UI panel
            Path(SHOT).parent.mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=SHOT)
            check("Screenshot captured", Path(SHOT).is_file() and Path(SHOT).stat().st_size > 5000, SHOT)

            # Click a Smart UI button -> triggers Controls action!
            pg.locator('#ethriSmartUiOverlay button[data-smart-action="jump"]').click()
            pg.wait_for_timeout(100)
            st_after = pg.evaluate("() => window.MeshForge.actions.smartUiState()")
            check("Smart UI button triggers wired Control action", st_after["lastActionTriggered"] == "jump")

            # Pause menu toggle button works
            pg.locator('#ethriSmartUiOverlay button[data-smart-action="pause_toggle"]').first.click()
            pg.wait_for_timeout(100)
            check("Smart UI pause button opens pause menu overlay",
                  pg.locator('#ethriSmartUiOverlay [data-smart-pause="1"]').is_visible())
            pg.locator('#ethriSmartUiOverlay [data-smart-pause="1"] button[data-smart-action="pause_toggle"]').click()

            # Switching Controls to Phone profile activates mobile touch layout
            pg.evaluate("() => window.MeshForge.actions.controlsSetProfile('phone')")
            pg.wait_for_timeout(150)
            check("Phone profile activates .smart-ui-mobile layout",
                  pg.evaluate("() => window.MeshForge.actions.smartUiState().mobileLayout") is True)
            pg.evaluate("() => window.MeshForge.actions.controlsSetProfile('pc')")

            # Gamepad focus navigation moves focus & activates button
            mv = pg.evaluate("() => window.MeshForge.smartUi.moveFocus(1)")
            act = pg.evaluate("() => window.MeshForge.smartUi.activateFocused()")
            check("Gamepad focus navigation moves and activates HUD buttons",
                  mv.get("ok") and act.get("ok") and act.get("action") == mv.get("action"), str((mv, act)))

            # Content Browser Game UI asset
            cb_entry = pg.evaluate("() => window.MeshForge.contentBrowser.addGameUiAsset(window.MeshForge.actions.smartUiState().activeId, 'Arena HUD')")
            check("Game UI asset added to Content Browser", bool(cb_entry and cb_entry.get("type") == "gameui"))

            # .mfproj save/load roundtrip
            pg.evaluate("() => window.MeshForge.actions.addPrimitive('cube')")
            pg.wait_for_timeout(150)
            b64 = pg.evaluate(SAVE)
            uid = gen["ui"]["id"]
            pg.evaluate("(id) => window.MeshForge.actions.smartUiDelete(id)", uid)
            pg.wait_for_timeout(150)
            check("Delete removes Game UI", len(pg.evaluate("() => window.MeshForge.actions.smartUiState().uis")) == 0)

            pg.evaluate(OPEN_B64, b64)
            pg.wait_for_timeout(400)
            restored = pg.evaluate("() => window.MeshForge.actions.smartUiState()")
            check(".mfproj roundtrip restores Game UI asset and activeId",
                  len(restored["uis"]) == 1 and restored["activeId"] == uid)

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
