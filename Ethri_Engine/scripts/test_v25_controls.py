"""End-to-end Playwright + Python backend test for v25 Control & Controller Systems."""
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
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p
PORT = int(os.environ.get("PORT") or _free_port())
URL = f"http://127.0.0.1:{PORT}/"
SHOT = os.environ.get("SHOT", "/workspace/ethri/controls_preview.png")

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
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode())


def start_server() -> None:
    log = Path("/tmp/ethri_v25_controls.log")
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
        # 1. Python HTTP API checks
        st = api_json("/api/controls/state")
        check("Backend GET /api/controls/state returns 3 built-in profiles",
              st.get("ok") and set(st["profiles"].keys()) >= {"pc", "phone", "gamepad"})

        fr_pc = api_json("/api/controls/resolve", {"profile": "pc", "raw": {"keys": ["w", "d", " "]}})
        check("Backend resolve PC WASD + Space",
              fr_pc["moveX"] > 0.5 and fr_pc["moveZ"] < -0.5 and fr_pc["jump"] is True)

        fr_gp = api_json("/api/controls/resolve", {"profile": "gamepad", "raw": {"gamepadAxes": [0.8, -0.6], "gamepadButtons": [True, False]}})
        check("Backend resolve Gamepad axes + button 0 jump",
              fr_gp["moveX"] > 0.5 and fr_gp["moveZ"] < -0.4 and fr_gp["jump"] is True)

        fr_ph = api_json("/api/controls/resolve", {"profile": "phone", "raw": {"touchStick": {"x": 0.0, "y": -0.9}, "touchButtons": ["touch_btn_interact"]}})
        check("Backend resolve Phone touch stick + button",
              fr_ph["moveZ"] < -0.8 and fr_ph["interact"] is True)

        api_json("/api/controls/bind", {"profile": "pc", "action": "jump", "bindings": ["k"]})
        fr_remap = api_json("/api/controls/resolve", {"profile": "pc", "raw": {"keys": ["k"]}})
        check("Backend remap persists and resolves", fr_remap["jump"] is True)
        api_json("/api/controls/reset", {})

        # 2. Browser Playwright checks
        page_errors: list[str] = []
        console_errors: list[str] = []
        with sync_playwright() as pw:
            br = pw.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), headless=True, args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            pg = br.new_page(viewport={"width": 1360, "height": 840})
            pg.on("pageerror", lambda e: page_errors.append(str(e)))
            pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

            pg.goto(URL, wait_until="domcontentloaded", timeout=30000)
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.controls && window.MeshForge.actions)", timeout=20000)
            pg.evaluate(DISMISS)
            pg.wait_for_timeout(300)

            # Controls button & logo
            btn = pg.locator("#controlsBtn")
            check("Controls button mounted in Content Browser header", btn.is_visible())
            logo_ok = pg.evaluate("""() => {
              const img = document.querySelector('#controlsBtn img.ethri-logo');
              return !!(img && img.dataset.ethriLogo === 'controls' && img.complete && img.naturalWidth > 0);
            }""")
            check("Controls logo loaded on #controlsBtn", logo_ok)

            # Open panel & check tabs
            btn.click()
            pg.wait_for_selector("#controlsPanel:not([hidden])", timeout=5000)
            check("Controls panel opens", pg.locator("#controlsPanel").is_visible())

            # Switch to Phone profile + preview touch overlay
            pg.evaluate("() => window.MeshForge.actions.controlsSetProfile('phone')")
            pg.wait_for_timeout(200)
            st_phone = pg.evaluate("() => window.MeshForge.actions.controlsState()")
            check("Manual switch to phone profile works", st_phone["effectiveProfile"] == "phone")

            pg.evaluate("() => window.MeshForge.controls.updateSettings({ showTouchPreview: true })")
            pg.wait_for_timeout(200)
            check("Phone/Touch virtual controller overlay visible", pg.locator("#ethriTouchOverlay").is_visible())
            check("Controller logo loaded in touch pill", pg.evaluate("""() => {
              const img = document.querySelector('#ethriTouchOverlay img.ethri-logo');
              return !!(img && img.dataset.ethriLogo === 'controller' && img.complete && img.naturalWidth > 0);
            }"""))

            # Take screenshot showing Controls panel + Touch virtual controller overlay
            pg.locator(".ctrl-tabs button[data-tab='bindings']").click()
            pg.wait_for_timeout(200)
            Path(SHOT).parent.mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=SHOT)
            check("Screenshot captured", Path(SHOT).is_file() and Path(SHOT).stat().st_size > 5000, SHOT)

            # Remap jump on PC via agent action & verify frame
            pg.evaluate("() => window.MeshForge.actions.controlsSetProfile('pc')")
            pg.evaluate("() => window.MeshForge.actions.controlsBind('pc', 'jump', ['j'])")
            pg.evaluate("() => window.MeshForge.actions.controlsAddAction('dash', 'Dash', 'button', { pc: ['q'] })")
            pg.wait_for_timeout(200)
            frame_j = pg.evaluate("() => window.MeshForge.controls.readFrame(new Set(['j', 'q']))")
            check("Remapped jump ('j') and custom action ('dash' -> 'q') resolve in frontend",
                  frame_j["jump"] is True and frame_j["actions"].get("dash") is True)

            # Gamepad simulation
            pg.evaluate("() => window.MeshForge.actions.controlsSetProfile('gamepad')")
            pg.evaluate("() => window.MeshForge.controls.simulateGamepad({ name: 'TestPad', axes: [0.9, 0, 0, 0], buttons: [true] })")
            frame_gp = pg.evaluate("() => window.MeshForge.controls.readFrame(new Set())")
            check("Gamepad profile resolves simulated gamepad input",
                  frame_gp["moveX"] > 0.8 and frame_gp["jump"] is True)
            pg.evaluate("() => window.MeshForge.controls.simulateGamepad(null)")

            # Content Browser Control Profile asset
            cb_entry = pg.evaluate("() => window.MeshForge.contentBrowser.addControlProfileAsset('pc', 'Arena Controls')")
            check("Control Profile asset added to Content Browser", bool(cb_entry and cb_entry.get("type") == "controlprofile"))

            # Save & Load .mfproj roundtrip
            pg.evaluate("() => window.MeshForge.actions.addPrimitive('cube')")
            pg.wait_for_timeout(150)
            b64 = pg.evaluate(SAVE)
            pg.evaluate("() => window.MeshForge.actions.controlsReset()")
            pg.wait_for_timeout(150)
            st_reset = pg.evaluate("() => window.MeshForge.actions.controlsState()")
            check("Reset restores default jump binding", st_reset["profiles"]["pc"]["bindings"]["jump"] == [" "])

            pg.evaluate(OPEN_B64, b64)
            pg.wait_for_timeout(300)
            st_loaded = pg.evaluate("() => window.MeshForge.actions.controlsState()")
            check(".mfproj roundtrip restores remapped jump and custom dash action",
                  st_loaded["profiles"]["pc"]["bindings"]["jump"] == ["j"] and
                  any(a["id"] == "dash" for a in st_loaded["actions"]))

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
