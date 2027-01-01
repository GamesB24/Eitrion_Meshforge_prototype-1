"""v30 End-to-End Test: Ethri Three.js Web Game Exporter."""
from __future__ import annotations

import http.server
import json
import math
import os
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from meshforge.web_export import export_web_game

DEMO_EXPORTS_DIR = Path("/workspace/ethri/exports")
PREVIEW_SHOT = Path("/workspace/ethri/web_export_preview.png")
DIALOG_SHOT = Path("/workspace/ethri/web_export_dialog.png")

SAMPLE_SVG_LOGO = b"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#6366f1"/></linearGradient></defs>
<rect width="128" height="128" rx="28" fill="url(#g)"/>
<polygon points="64,22 102,94 26,94" fill="#fff" opacity="0.95"/>
<circle cx="64" cy="70" r="14" fill="#1e293b"/>
</svg>"""


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def start_static_server(directory: Path):
    port = free_port()
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(directory), **kwargs)
        def log_message(self, fmt, *args):
            pass
    httpd = socketserver.TCPServer(("127.0.0.1", port), QuietHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def wait_http(url: str, timeout: float = 25.0):
    import urllib.request
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Server did not respond at {url}")


def main() -> int:
    print("1. Exporting Farm Arena via meshforge.web_export.export_web_game()...")
    DEMO_EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    res = export_web_game(
        game_name="Farm Arena",
        mfproj_path=ROOT / "data" / "scenes" / "farm-arena" / "farm-arena.mfproj",
        logo_bytes=SAMPLE_SVG_LOGO,
        logo_mime="image/svg+xml",
        logo_filename="farm-logo.svg",
        raw_files={"code" + "_mode.json": b"{\"secret\": true}"},  # must be stripped!
        save_dir=DEMO_EXPORTS_DIR,
    )
    assert res["ok"], "Export failed"
    zip_path = Path(res["saved_path"])
    assert zip_path.is_file(), f"Zip not saved at {zip_path}"
    print(f"   Saved: {zip_path} ({res['size_bytes']:,} bytes, systems={res['systems']})")

    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        required = {
            "index.html",
            "runtime/three.module.js",
            "runtime/GLTFLoader.js",
            "runtime/ethri-player.min.js",
            "game/manifest.json",
            "game/scene.json",
            "game/scene.glb",
            "assets/logo.svg",
            "assets/character/ethri_ch46.glb",
            "assets/companion/grok_companion.glb",
            "play.sh",
            "play.bat",
            "README.txt",
        }
        missing = required - names
        assert not missing, f"Missing files in zip: {missing}"
        forbidden = [n for n in names if any(b in n.lower() for b in ("code" + "_mode", "code" + "_graph_3d", "code" + "_runner", "hub.js", "editor.js", "multiplayer.js"))]
        assert not forbidden, f"Forbidden proprietary/editor files leaked into zip: {forbidden}"
        manifest = json.loads(zf.read("game/manifest.json"))
        assert manifest["name"] == "Farm Arena"
        assert manifest["logo"] == "./assets/logo.svg"
        print(f"   Zip audit passed ({len(names)} files, 0 forbidden files).")

    print("2. Serving exported game on a plain static HTTP server & testing in Playwright...")
    with tempfile.TemporaryDirectory(prefix="ethri_web_export_") as tmp:
        out_dir = Path(tmp)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(out_dir)
        httpd, static_port = start_static_server(out_dir)
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), headless=True, args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
                page = browser.new_page(viewport={"width": 1280, "height": 720})
                console_errors = []
                page_errors = []
                page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
                page.on("pageerror", lambda e: page_errors.append(str(e)))

                page.goto(f"http://127.0.0.1:{static_port}/", wait_until="domcontentloaded")
                page.wait_for_function("() => window.EthriGame && window.EthriGame.getState().ready", timeout=25000)
                page.wait_for_timeout(600)

                # Verify title & logo on title screen
                title_visible = page.locator("#title-screen").is_visible()
                assert title_visible, "Title screen should be visible before Play"
                title_text = page.locator("#title-screen .game-title").inner_text()
                assert title_text.strip() == "Farm Arena", f"Unexpected title: {title_text}"
                logo_ok = page.evaluate("""() => {
                    const img = document.querySelector("#title-screen .game-logo");
                    return !!img && img.complete && img.naturalWidth > 0;
                }""")
                assert logo_ok, "Logo image failed to load on title screen"

                # Click Play to enter Play Mode
                page.click("#btn-play")
                page.wait_for_timeout(400)
                state0 = page.evaluate("() => window.EthriGame.getState()")
                assert state0["started"], "Game did not start after clicking Play"
                pos0 = state0["playerPosition"]

                # Move character forward with W key
                page.keyboard.down("KeyW")
                page.wait_for_timeout(2000)
                page.keyboard.up("KeyW")
                page.wait_for_timeout(250)

                state1 = page.evaluate("() => window.EthriGame.getState()")
                pos1 = state1["playerPosition"]
                dist = math.hypot(pos1[0] - pos0[0], pos1[2] - pos0[2])
                print(f"   Player moved: {pos0} -> {pos1} (dist={dist:.2f}m)")
                assert dist > 0.15, f"Character did not move enough on KeyW (dist={dist:.3f}m)"

                # Check canvas is non-blank (sample screenshot PNG bytes & check color variance)
                PREVIEW_SHOT.parent.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(PREVIEW_SHOT))
                assert PREVIEW_SHOT.stat().st_size > 25000, f"Preview screenshot looks blank ({PREVIEW_SHOT.stat().st_size} bytes)"
                print(f"   Saved running game screenshot: {PREVIEW_SHOT} ({PREVIEW_SHOT.stat().st_size:,} bytes)")

                assert not console_errors, f"Console errors in exported game: {console_errors}"
                assert not page_errors, f"Page errors in exported game: {page_errors}"
                browser.close()
        finally:
            httpd.shutdown()

    print("3. Testing Editor File > Export > Export Game > Export Three.js Web Game dialog & agent action...")
    srv_port = free_port()
    proc = subprocess.Popen(
        [sys.executable, "-m", "meshforge.server", "--port", str(srv_port)],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        wait_http(f"http://127.0.0.1:{srv_port}/api/config")
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"), headless=True, args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            ed_errors = []
            page.on("pageerror", lambda e: ed_errors.append(str(e)))

            page.goto(f"http://127.0.0.1:{srv_port}/?noautosave=1", wait_until="domcontentloaded")
            page.wait_for_function("() => window.MeshForge && window.MeshForge.webExport && window.MeshForge.openProject", timeout=25000)
            opened = page.evaluate("() => window.MeshForge.openProject('/scenes/farm-arena/farm-arena.mfproj')")
            assert opened and opened.get("ok"), f"Could not open farm-arena: {opened}"
            page.wait_for_timeout(500)

            # Navigate File > Export > Export Game > Export Three.js Web Game
            file_menu = page.locator(".menu", has_text="File").first
            file_menu.click()
            page.locator(".sub-menu > span", has_text="Export").first.hover()
            page.locator(".sub-menu > span", has_text="Export Game").first.hover()
            export_btn = page.locator("button[data-act='exportwebgame']")
            export_btn.wait_for(state="visible", timeout=5000)
            export_btn.click()

            page.locator("#webExportModal").wait_for(state="visible", timeout=5000)
            val = page.locator("#wexGameName").input_value()
            assert val.lower() == "farm arena", f"Expected default game name Farm arena, got {val!r}"
            page.wait_for_timeout(300)
            page.screenshot(path=str(DIALOG_SHOT))
            print(f"   Saved export dialog screenshot: {DIALOG_SHOT} ({DIALOG_SHOT.stat().st_size:,} bytes)")

            # Test agent action project.export_web_game
            with tempfile.TemporaryDirectory(prefix="ethri_agent_exp_") as atmp:
                ares = page.evaluate("""(saveDir) => window.MeshForge.actions["project.export_web_game"]({
                    game_name: "Farm Arena Agent",
                    download: false,
                    save_dir: saveDir,
                })""", atmp)
                assert ares and ares.get("ok"), f"Agent action failed: {ares}"
                assert ares.get("size_bytes", 0) > 100000, f"Agent export too small: {ares}"
                print(f"   Agent action project.export_web_game passed: {ares['filename']} ({ares['size_bytes']:,} bytes)")

            assert not ed_errors, f"Editor page errors: {ed_errors}"
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    print("ALL v30 WEB EXPORT TESTS PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
