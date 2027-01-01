"""End-to-end Playwright + Python backend test for v29 Content Browser Systems (right-click > Add > Systems)."""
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
SHOT = os.environ.get("SHOT", "/workspace/ethri/systems_menu_preview.png")

EXPECTED = ["game", "controls", "controllers", "audio", "crowd", "pcg", "smart_ui", "multiplayer", "landscape"]
PANEL = {
    "controls": "#controlsPanel", "controllers": "#controlsPanel", "audio": "#audioPanel", "crowd": "#crowdPanel",
    "pcg": "#pcgPanel", "smart_ui": "#smartUiPanel", "multiplayer": "#mpPanel",
}

checks: list[tuple[str, bool, str]] = []
procs: list[subprocess.Popen] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    checks.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}: {name}" + (f" -> {detail}" if detail else ""))


def api_json(path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"http://127.0.0.1:{PORT}{path}", data=data,
        headers={"Content-Type": "application/json"} if data is not None else {},
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def start_server() -> None:
    log = Path("/tmp/ethri_v29_systems_menu.log")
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
RIGHT_CLICK = """() => { const el = document.querySelector('#contentDock .cb-main'); const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.right - 40, clientY: r.top + 40 })); }"""


def right_click_empty(pg) -> None:
    pg.keyboard.press("Escape")
    hit = pg.evaluate("""() => { const el = document.querySelector('#contentDock .cb-main'); const r = el.getBoundingClientRect();
      for (let y = r.bottom - 12; y > r.top + 4; y -= 12) for (let x = r.right - 12; x > r.left + 4; x -= 24) {
        const t = document.elementFromPoint(x, y); if (t && el.contains(t) && !t.closest('.cb-tile')) return [x, y]; } return null; }""")
    pg.mouse.click(hit[0], hit[1], button="right")
    pg.wait_for_timeout(200)


def items(pg) -> list[dict]:
    return pg.evaluate("() => window.MeshForge.contentBrowser.state().items")


def main() -> int:
    start_server()
    try:
        cat = api_json("/api/systems/catalog")
        ids = [s["id"] for s in cat.get("systems", [])]
        check("Python catalogue lists every built system", cat.get("ok") and all(k in ids for k in EXPECTED), str(ids))
        plan = api_json("/api/systems/plan", {"system": "procedural generation", "name": "Forest"})
        check("Python plan resolves aliases and names", plan.get("ok") and plan["system"] == "pcg" and plan["name"] == "Forest", str(plan))
        bad = api_json("/api/systems/plan", {"system": "teleporter"})
        check("Python plan rejects unknown systems", bad.get("ok") is False and "crowd" in bad.get("systems", []))

        page_errors: list[str] = []
        console_errors: list[str] = []
        with sync_playwright() as pw:
            br = pw.chromium.launch(
                executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                headless=True,
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            )
            pg = br.new_page(viewport={"width": 1440, "height": 900})
            pg.on("pageerror", lambda e: page_errors.append(str(e)))
            pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            pg.on("dialog", lambda d: d.accept("x"))
            pg.goto(URL, wait_until="domcontentloaded", timeout=30000)
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.contentBrowser && window.MeshForge.actions && window.MeshForge.crowd && window.MeshForge.pcg && window.MeshForge.smartUi)", timeout=30000)
            pg.evaluate(DISMISS)
            pg.evaluate("() => window.MeshForge.contentBrowser.ready")
            pg.evaluate("() => window.MeshForge.contentBrowser.systemsCatalogReady")
            pg.evaluate("() => window.MeshForge.contentBrowser.openFolder('content')")
            pg.wait_for_timeout(400)

            # Right-click menu: Add > Systems
            right_click_empty(pg)
            heads = pg.evaluate("() => [...document.querySelectorAll('#cbMenu .cb-menu-head')].map(h => h.textContent)")
            top = pg.evaluate("() => [...document.querySelectorAll('#cbMenu > button')].map(b => b.dataset.cb)")
            check("Right-click menu has an Add section with Actor Class Blueprint and Systems", "Add" in heads and "blueprint" in top and "systems" in top, str((heads, top)))
            pg.locator('#cbMenu button[data-cb="systems"]').hover()
            pg.wait_for_timeout(400)
            sub = pg.evaluate("""() => [...document.querySelectorAll('#cbMenu button[data-cb="systems"] .cb-submenu button')].map(b => [b.dataset.cb, b.textContent.trim(),
                (b.querySelector(':scope > img.ethri-logo') || {}).dataset?.ethriLogo || null,
                (() => { const i = b.querySelector(':scope > img.ethri-logo'); return !!i && i.complete && i.naturalWidth > 0; })()])""")
            check("Systems submenu lists every built system", all(("sys-" + k) in [s[0] for s in sub] for k in EXPECTED), str([s[0] for s in sub]))
            check("Every Systems entry shows its Ethri logo", all(s[3] for s in sub) and dict((s[0], s[2]) for s in sub).get("sys-multiplayer") == "multiplayer", str(sub))
            Path(SHOT).parent.mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=SHOT)
            check("Screenshot of Add > Systems captured", Path(SHOT).is_file() and Path(SHOT).stat().st_size > 5000, SHOT)

            # Create each system through the menu, like a character blueprint
            for k in EXPECTED:
                right_click_empty(pg)
                pg.locator('#cbMenu button[data-cb="systems"]').hover()
                pg.wait_for_timeout(200)
                pg.locator(f'#cbMenu button[data-cb="sys-{k}"]').click()
                pg.wait_for_timeout(200)
            pg.keyboard.press("Escape")
            pg.wait_for_timeout(300)
            its = [i for i in items(pg) if i["folder"] == "content"]
            sys_assets = {i["systemKind"]: i for i in its if i["type"] == "system"}
            gs = [i for i in its if i["type"] == "gamesystem"]
            check("Add > Systems creates a system asset per system in Content",
                  set(sys_assets) == set(EXPECTED) - {"game"} and len(gs) == 1, str([(i["name"], i["type"], i["systemKind"]) for i in its]))
            tiles = pg.evaluate("""() => [...document.querySelectorAll('#contentDock .cb-tile.cb-asset[data-type="system"]')].map(t => {
                const i = t.querySelector('.cb-thumb img.ethri-logo');
                return [t.dataset.system, t.querySelector('.cb-type').textContent, i ? i.dataset.ethriLogo : null, !!i && i.complete && i.naturalWidth > 0]; })""")
            check("System tiles show the system name and its logo", len(tiles) == len(EXPECTED) - 1 and all(t[2] and t[3] for t in tiles), str(tiles))

            # Double-click opens the system's panel
            for k, sel in PANEL.items():
                pg.evaluate("""(k) => { for (const s of ['#controlsPanel', '#audioPanel', '#crowdPanel', '#pcgPanel', '#smartUiPanel']) { const p = document.querySelector(s); if (p) p.hidden = true; }
                    const m = document.getElementById('mpPanel'); if (m && !m.hidden) document.getElementById('mpBtn').click(); }""", k)
                pg.locator(f'#contentDock .cb-tile.cb-asset[data-type="system"][data-system="{k}"]').dblclick()
                pg.wait_for_timeout(300)
                vis = pg.evaluate("(s) => { const p = document.querySelector(s); return !!p && !p.hidden; }", sel)
                check(f"Double-click {k} system asset opens {sel}", vis)
            pg.evaluate("""() => { for (const s of ['#controlsPanel', '#audioPanel', '#crowdPanel', '#pcgPanel', '#smartUiPanel']) { const p = document.querySelector(s); if (p) p.hidden = true; }
                const m = document.getElementById('mpPanel'); if (m && !m.hidden) document.getElementById('mpBtn').click(); }""")
            pg.locator('#contentDock .cb-tile.cb-asset[data-type="system"][data-system="controllers"]').dblclick()
            pg.wait_for_timeout(200)
            check("Controller System asset opens the Controller tab",
                  pg.evaluate("() => !!document.querySelector('#controlsPanel .ctrl-tabs button[data-tab=\"controller\"].on')"))
            pg.evaluate("() => { const p = document.querySelector('#controlsPanel'); if (p) p.hidden = true; }")
            pg.locator('#contentDock .cb-tile.cb-asset[data-type="system"][data-system="landscape"]').dblclick()
            pg.wait_for_timeout(300)
            check("Landscape System asset opens the Landscape workspace", pg.evaluate("() => document.body.classList.contains('ws-land')"))
            pg.evaluate("() => document.getElementById('tabGen').click()")
            pg.wait_for_timeout(200)
            if gs:
                pg.locator(f'#contentDock .cb-tile.cb-asset[data-type="gamesystem"][data-name="{gs[0]["name"]}"]').dblclick()
                pg.wait_for_timeout(300)
                check("Game System from Add > Systems still opens its script editor",
                      pg.evaluate("() => [...document.querySelectorAll('textarea, .cm-editor, [class*=gamesystem], [id*=gameSystem]')].some(e => e.offsetParent)"))
                pg.keyboard.press("Escape")

            # Old entry points still work
            check("Old Content Browser header buttons still present",
                  pg.evaluate("() => ['audioBtn', 'controlsBtn', 'crowdBtn', 'pcgBtn', 'smartUiBtn'].every(id => !!document.getElementById(id))"))
            right_click_empty(pg)
            pg.locator('#cbMenu button[data-cb="gamesystem"]').click()
            pg.wait_for_timeout(200)
            check("Old top-level Game System entry still creates a Game System",
                  len([i for i in items(pg) if i["type"] == "gamesystem" and i["folder"] == "content"]) == 2)
            right_click_empty(pg)
            pg.locator('#cbMenu button[data-cb="blueprint"]').hover()
            pg.wait_for_timeout(200)
            pg.locator('#cbMenu button[data-cb="bp-character"]').click()
            pg.wait_for_timeout(300)
            check("Actor Class Blueprint > Character still works", any(i["type"] == "blueprint" and i["actorType"] == "character" for i in items(pg)))

            # Agent actions
            lst = pg.evaluate("() => window.MeshForge.actions['content.list_systems']()")
            check("Agent content.list_systems lists systems and assets", lst.get("ok") and all(k in [s["id"] for s in lst["systems"]] for k in EXPECTED) and len(lst["assets"]) >= len(EXPECTED))
            made = pg.evaluate("() => window.MeshForge.actions['content.add_system']({ system: 'crowd', name: 'TownCrowd' })")
            check("Agent content.add_system creates a named Crowd System asset", made.get("ok") and made.get("name") == "TownCrowd" and made.get("system") == "crowd", str(made))
            made2 = pg.evaluate("() => window.MeshForge.actions.contentAddSystem('smart ui')")
            check("Agent contentAddSystem accepts aliases", made2.get("ok") and made2.get("system") == "smart_ui", str(made2))
            unk = pg.evaluate("() => window.MeshForge.actions['content.add_system']('teleporter')")
            check("Agent content.add_system rejects unknown systems", unk.get("ok") is False)
            op = pg.evaluate("() => window.MeshForge.actions['content.open_system']('TownCrowd')")
            pg.wait_for_timeout(200)
            check("Agent content.open_system opens the system asset", op.get("ok") and pg.evaluate("() => !document.querySelector('#crowdPanel').hidden"), str(op))
            pg.evaluate("() => { document.querySelector('#crowdPanel').hidden = true; }")

            # Save / load roundtrip keeps system assets
            pg.evaluate("() => window.MeshForge.actions.addPrimitive('cube')")
            pg.wait_for_timeout(200)
            b64 = pg.evaluate(SAVE)
            pg.reload(wait_until="domcontentloaded")
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.contentBrowser && window.MeshForge.actions)", timeout=30000)
            pg.evaluate(DISMISS)
            pg.evaluate(OPEN_B64, b64)
            pg.wait_for_timeout(800)
            back = [i for i in items(pg) if i["type"] == "system"]
            check(".mfproj roundtrip restores System assets", set(i["systemKind"] for i in back) == set(EXPECTED) - {"game"} and any(i["name"] == "TownCrowd" for i in back),
                  str([(i["name"], i["systemKind"]) for i in back]))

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
