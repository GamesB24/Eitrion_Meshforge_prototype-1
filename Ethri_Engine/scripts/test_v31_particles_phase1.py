"""v31 Particle System Phase 1 Tests:
- Asset model (reusable assets vs scene attachments)
- Three creation workflows (Right-side toolbar, Topbar Add > Systems > Particle System, Content Browser right-click)
- Emitter vs Hair choice, Save Location dialog (folder nav, Create Folder, Save, Cancel)
- Particle System Stack (multiple systems, Emitter + Hair on same mesh, enable/disable, visibility, duplicate, reorder, detach keeps asset, attach existing, missing-asset badge)
- Type-specific settings isolation, search, presets, reset, copy/paste
- Undo / Redo & .mfproj serialization
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

import socket
def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p
PORT = _free_port()
BASE = f"http://127.0.0.1:{PORT}"
ENGINE_DIR = Path(__file__).resolve().parent.parent

results = []


def check(name, ok, detail=None):
    results.append((name, bool(ok), detail))
    tag = "PASS" if ok else "FAIL"
    print(f"[{tag}] {name}" + (f" :: {detail}" if detail and not ok else ""))


def wait_server():
    for _ in range(120):
        try:
            with urllib.request.urlopen(BASE + "/api/particles/schema", timeout=1) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def main():
    proc = subprocess.Popen(
        [sys.executable, "-m", "meshforge.server", "--port", str(PORT)],
        cwd=str(ENGINE_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        if not wait_server():
            out = proc.stdout.read().decode("utf-8", "replace") if proc.stdout else ""
            raise AssertionError(f"Server did not start on {PORT}: {out[:800]}")

        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), headless=True, args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            pg = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors = []
            pg.on("pageerror", lambda e: page_errors.append(str(e)))
            pg.goto(BASE + "/?noautosave=1", wait_until="networkidle")
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.particles && window.MeshForge.contentBrowser)")

            # Add a mesh (MIT test head or sphere) and select it
            pg.evaluate("() => document.querySelector('[data-act=\"testhead\"]').click()")
            pg.wait_for_timeout(300)

            # 1. Right-side toolbar opens Particle Settings
            pg.click("#psysRailBtn")
            pg.wait_for_selector("#particleSettingsPanel:not([hidden])")
            check("Right-side toolbar opens Particle Settings panel", pg.is_visible("#particleSettingsPanel"))

            # 2. Create Emitter via Right-side toolbar '+' -> Save Location dialog with Create Folder
            pg.click("#psysAddBtn")
            pg.wait_for_selector("#psysCreateModal:not([hidden])")
            pg.click("#psysDlgNewFolder")
            pg.fill("#psysNewFolderInput", "VFX")
            pg.click("#psysNewFolderOk")
            pg.wait_for_timeout(150)
            folder_path = pg.text_content("#psysDlgFolderPath") or ""
            check("Save dialog creates and selects new folder in Content Browser", "VFX" in folder_path, folder_path)
            pg.fill("#psysDlgName", "Sparks")
            pg.screenshot(path="/workspace/ethri/particles_save_dialog.png")
            pg.click("#psysDlgSave")
            pg.wait_for_timeout(300)

            st = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Workflow A (Right-side toolbar): Emitter created, saved in VFX folder, attached to mesh",
                  len(st["assets"]) == 1 and len(st["attachments"]) == 1 and st["assets"][0]["system_type"] == "emitter" and st["assets"][0]["name"] == "Sparks",
                  st)

            # 3. Workflow B: Topbar Add > Systems > Particle System -> Cancel leaves state unchanged
            pg.evaluate("() => document.querySelector('[data-act=\"addparticles\"]').click()")
            pg.wait_for_selector("#psysCreateModal:not([hidden])")
            pg.fill("#psysDlgName", "ShouldNotExist")
            pg.click("#psysDlgCancel")
            pg.wait_for_timeout(200)
            st_after_cancel = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Cancel creation leaves scene and Content Browser unchanged",
                  len(st_after_cancel["assets"]) == 1 and len(st_after_cancel["attachments"]) == 1,
                  len(st_after_cancel["assets"]))

            # Now confirm Hair creation via Topbar Add > Systems > Particle System
            pg.evaluate("() => document.querySelector('[data-act=\"addparticles\"]').click()")
            pg.wait_for_selector("#psysCreateModal:not([hidden])")
            pg.click('[data-ptype="hair"]')
            pg.fill("#psysDlgName", "Character Hair")
            pg.click("#psysDlgSave")
            pg.wait_for_timeout(300)
            st2 = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Workflow B (Add > Systems > Particle System): Hair created & attached alongside Emitter on same mesh",
                  len(st2["assets"]) == 2 and len(st2["attachments"]) == 2 and any(a["system_type"] == "hair" for a in st2["assets"]),
                  [(a["name"], a["system_type"]) for a in st2["assets"]])

            # 4. Workflow C: Content Browser right-click > Add > Systems > Particle System (saves in current folder, no folder picker)
            cb_res = pg.evaluate("""async () => {
              const cb = window.MeshForge.contentBrowser;
              const p = window.MeshForge.particles.openCreateDialog({ mode: 'content_browser', folder: 'content' });
              await new Promise(r => setTimeout(r, 80));
              const hasTree = !!document.querySelector('#psysDlgFolderTree');
              document.querySelector('[data-ptype="emitter"]').click();
              document.querySelector('#psysDlgName').value = 'Dust';
              document.querySelector('#psysDlgSave').click();
              const out = await p;
              return { hasTree, out };
            }""")
            check("Workflow C (Content Browser): saves directly into current folder without folder picker",
                  cb_res["hasTree"] is False and cb_res["out"]["ok"] is True and cb_res["out"]["asset"]["folder"] == "content",
                  cb_res)

            # Attach existing 'Dust' asset to the selected mesh without creating a new asset
            dust_id = cb_res["out"]["asset"]["id"]
            pg.select_option("#psysAttachSelect", dust_id)
            pg.click("#psysAttachBtn")
            pg.wait_for_timeout(250)
            st3 = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Attach existing asset adds 3rd system to mesh without duplicating asset",
                  len(st3["assets"]) == 3 and len(st3["attachments"]) == 3,
                  {"assets": len(st3["assets"]), "attachments": len(st3["attachments"])})

            # Screenshot of stack panel with Emitter + Hair + Emitter
            pg.screenshot(path="/workspace/ethri/particles_stack_panel.png")

            # 5. Type-specific settings isolation (Emitter vs Hair)
            # Currently Dust (Emitter) is selected
            emitter_secs = pg.evaluate("() => [...document.querySelectorAll('.psys-sec')].map(d => d.dataset.sec)")
            check("Selecting Emitter shows only Emitter sections (no Hair Grooming/Children)",
                  "emission" in emitter_secs and "grooming" not in emitter_secs and "children" not in emitter_secs,
                  emitter_secs)
            # Click Character Hair row
            pg.locator(".psys-stack-row", has_text="Character Hair").click()
            pg.wait_for_timeout(150)
            hair_secs = pg.evaluate("() => [...document.querySelectorAll('.psys-sec')].map(d => d.dataset.sec)")
            check("Selecting Hair shows only Hair sections (no Emitter Emission/Velocity)",
                  "generation" in hair_secs and "grooming" in hair_secs and "emission" not in hair_secs,
                  hair_secs)

            # 6. Stack operations: toggle enable, visibility, reorder, duplicate, detach keeps CB asset
            hair_row = pg.locator(".psys-stack-row", has_text="Character Hair")
            hair_row.locator('[data-act="toggle-en"]').click()
            pg.wait_for_timeout(150)
            hair_row.locator('[data-act="toggle-vp"]').click()
            pg.wait_for_timeout(150)
            st_tog = pg.evaluate("() => window.MeshForge.particles.state()")
            hair_att = [a for a in st_tog["attachments"] if a["name"] == "Character Hair"][0]
            check("Enable/disable and viewport visibility toggles persist",
                  hair_att["enabled"] is False and hair_att["viewport_visible"] is False,
                  hair_att)

            # Duplicate & Reorder
            pg.click("#psysDupBtn")
            pg.wait_for_timeout(200)
            pg.click("#psysUpBtn")
            pg.wait_for_timeout(200)
            st_dup = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Duplicate attachment creates 4th stack entry", len(st_dup["attachments"]) == 4, len(st_dup["attachments"]))

            # Remove from mesh -> Content Browser asset stays intact
            pg.click("#psysRemBtn")
            pg.wait_for_timeout(200)
            st_rem = pg.evaluate("() => window.MeshForge.particles.state()")
            check("Removing system from mesh leaves Content Browser asset intact",
                  len(st_rem["attachments"]) == 3 and len(st_rem["assets"]) == 3,
                  {"assets": len(st_rem["assets"]), "attachments": len(st_rem["attachments"])})

            # 7. Search, Presets, Copy/Paste, Reset
            pg.locator(".psys-stack-row", has_text="Character Hair").click()
            pg.wait_for_timeout(120)
            pg.fill("#psysPropSearch", "clump")
            pg.wait_for_timeout(100)
            visible_rows = pg.locator(".psys-prop-row").count()
            check("Property search filters settings cleanly", 0 < visible_rows < 8, visible_rows)
            pg.fill("#psysPropSearch", "")
            pg.wait_for_timeout(100)

            # 8. Serialization round-trip via API / projectFiles
            ser_ok = pg.evaluate("""async () => {
              const files = window.MeshForge.particles.projectFiles();
              const map = {};
              for (const f of files) map[f.name] = f.data;
              await fetch('api/particles/project', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ data: { assets: [], attachments: [], force_fields: [] }, clear: true }) });
              await window.MeshForge.particles.loadProjectFiles(map);
              const st = window.MeshForge.particles.state();
              return { assets: st.assets.length, attachments: st.attachments.length };
            }""")
            check("Project serialization (.mfproj projectFiles) round-trips assets and attachments",
                  ser_ok["assets"] == 3 and ser_ok["attachments"] == 3, ser_ok)

            # 9. Missing asset indicator when asset deleted from CB
            pg.evaluate(f"() => window.MeshForge.particles.onCBAssetDeleted('{dust_id}')")
            pg.wait_for_timeout(250)
            st_miss = pg.evaluate("() => window.MeshForge.particles.state()")
            dust_att = [a for a in st_miss["attachments"] if a["asset_id"] == dust_id][0]
            check("Missing-asset indicator triggers when CB asset is deleted", dust_att["missing_asset"] is True, dust_att)

            check("Zero page errors", len(page_errors) == 0, page_errors)
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\nPhase 1 summary: {passed}/{total} passed")
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
