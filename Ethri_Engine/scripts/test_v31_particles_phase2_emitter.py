"""v31 Particle System Phase 2 Tests (Emitter + Rust + Force Fields + Cache/Bake)."""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ENGINE_DIR = Path(__file__).resolve().parent.parent


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


PORT = _free_port()
BASE = f"http://127.0.0.1:{PORT}"
results = []


def check(name, ok, detail=None):
    results.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not ok else ""))


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + "/api/particles" + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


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
        assert wait_server(), "Server did not start"

        # 1. Create Sparks emitter asset & attach to a virtual mesh
        created = api("/assets", "POST", {
            "name": "Sparks",
            "system_type": "emitter",
            "preset": "sparks",
            "attach_mesh_id": "test_mesh",
            "attach_mesh_name": "TestMesh",
        })
        aid = created["asset"]["id"]
        att_id = created["attachment"]["id"]

        geom = {"center": [0.0, 2.0, 0.0], "size": [1.0, 1.0, 1.0], "vertices": [[0.5, 2.0, 0.0], [-0.5, 2.0, 0.0], [0.0, 2.5, 0.5]], "faces": [[0, 1, 2]]}

        # 2. Deterministic simulation + Rust backend check
        r1 = api(f"/simulate/{att_id}", "POST", {"frame": 25, "mesh_geom": geom})
        r2 = api(f"/simulate/{att_id}", "POST", {"frame": 25, "mesh_geom": geom})
        fd1, fd2 = r1["frame_data"], r2["frame_data"]
        check("Rust native emitter kernel active", fd1["backend"] == "rust", fd1["backend"])
        check("Simulation produces live particles with trails", fd1["count"] > 10 and len(fd1["trails"]) > 0, {"count": fd1["count"], "trails": len(fd1["trails"])})
        check("Deterministic simulation: identical seed produces identical positions & velocities",
              fd1["positions"] == fd2["positions"] and fd1["velocities"] == fd2["velocities"])

        # 3. Force field actually deflects particles (+X wind shifts mean X positively)
        mean_x_before = sum(fd1["positions"][0::3]) / max(1, fd1["count"])
        ff = api("/force-fields", "POST", {
            "name": "Strong Wind", "field_type": "wind",
            "position": [0.0, 2.0, 0.0], "direction": [1.0, 0.0, 0.0],
            "strength": 18.0, "falloff": 0.0, "radius": 25.0,
        })
        r_wind = api(f"/simulate/{att_id}", "POST", {"frame": 25, "mesh_geom": geom})
        mean_x_after = sum(r_wind["frame_data"]["positions"][0::3]) / max(1, r_wind["frame_data"]["count"])
        check("Wind force field deflects particle trajectories (+X)", mean_x_after > mean_x_before + 0.5,
              {"before": round(mean_x_before, 3), "after": round(mean_x_after, 3)})

        # 4. Burst, Scheduled, Path, and Keyframed modes all simulate cleanly
        for label, patch in [
            ("Burst emission", {"emission": {"mode": "burst", "burst_frame": 1, "burst_count": 50}}),
            ("Scheduled emission", {"emission": {"mode": "scheduled", "schedule": [{"frame": 1, "count": 20}, {"frame": 5, "count": 30}]}}),
            ("Path physics", {"physics": {"type": "path"}}),
            ("Keyframed physics", {"physics": {"type": "keyframed"}}),
        ]:
            api(f"/assets/{aid}", "PATCH", {"settings": patch})
            rr = api(f"/simulate/{att_id}", "POST", {"frame": 10, "mesh_geom": geom})
            check(f"{label} produces valid particles", rr["frame_data"]["count"] > 0, rr["frame_data"]["count"])

        # Restore sparks preset for baking test
        api(f"/assets/{aid}/preset", "POST", {"preset": "sparks"})
        api(f"/assets/{aid}", "PATCH", {"settings": {"physics": {"type": "newtonian"}}})

        # 5. Bake (with disk cache), Seek cached frame, Invalidate on setting change, Unbake
        baked = api(f"/bake/{att_id}", "POST", {"start_frame": 1, "end_frame": 30, "disk_cache": True, "background": False, "mesh_geom": geom})
        check("Bake completes 30 frames with disk cache file",
              baked["cache"]["status"] == "baked" and baked["cache"]["frame_count"] == 30 and baked["cache"]["disk_path"] and Path(baked["cache"]["disk_path"]).is_file(),
              baked["cache"])

        seek_res = api(f"/simulate/{att_id}", "POST", {"frame": 15, "mesh_geom": geom})
        check("Seeking baked timeline serves from cache (cached=True)", seek_res["cached"] is True, seek_res["cache"])

        # Change a setting -> cache must auto-invalidate
        api(f"/assets/{aid}", "PATCH", {"settings": {"velocity": {"normal": 6.5}}})
        c_inv = api(f"/cache/{att_id}")
        check("Changing settings automatically invalidates cache", c_inv["cache"]["status"] == "invalidated", c_inv["cache"])

        # Unbake resets to unbaked
        c_unb = api(f"/unbake/{att_id}", "POST")
        check("Unbake clears cache back to unbaked", c_unb["cache"]["status"] == "unbaked", c_unb["cache"])

        # Clean up backend state before Playwright demo
        api("/project", "POST", {"data": {"assets": [], "attachments": [], "force_fields": []}, "clear": True})

        # 6. Playwright E2E Emitter visual demo + screenshot
        with sync_playwright() as p:
            br = p.chromium.launch(
                executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                headless=True,
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            )
            pg = br.new_page(viewport={"width": 1440, "height": 900})
            errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.goto(BASE, wait_until="networkidle")
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.particles)")
            pg.evaluate("""() => document.querySelector('[data-act="testhead"]').click()""")
            pg.wait_for_timeout(300)

            demo = pg.evaluate("""async () => {
              const P = window.MeshForge.particles;
              const sel = window.MeshForge.particles.findMeshById('MIT test head') || document.querySelector('#olist li');
              const made = await P.create({ name: 'Sparks', system_type: 'emitter', preset: 'sparks', folder: 'content', attach_mesh: window.MeshForge.particles.findMeshById('MIT test head') });
              await P.addForceField({ name: 'Cross Wind', field_type: 'wind', position: [-1.5, 1.5, 0], direction: [1, 0.2, 0], strength: 8.0, radius: 14.0 });
              const sim = await P.simulate(made.attachment.id, 26);
              await P.bake(made.attachment.id, { start_frame: 1, end_frame: 30, background: false });
              await P.simulate(made.attachment.id, 26);
              return { count: sim?.frame_data?.count || 0, visuals: P.visualMap.size };
            }""")
            pg.wait_for_timeout(350)
            pg.screenshot(path="/workspace/ethri/particles_emitter_demo.png")
            check("Viewport renders live Emitter particles & Force Field gizmo",
                  demo["count"] > 15 and demo["visuals"] >= 1, demo)
            check("Zero page errors in Emitter E2E", len(errs) == 0, errs)
            br.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\nPhase 2 summary: {passed}/{total} passed")
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
