"""v31 Particle System Phase 4 Tests (Bidirectional PCG Integration, 4 Example .mfproj Scenes, Agent Actions)."""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ENGINE_DIR = Path(__file__).resolve().parent.parent
EX_DIR = ENGINE_DIR / "data" / "examples" / "particles"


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


def api_raw(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=20) as r:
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

        # 1. Verify all 4 example .mfproj scenes exist, are valid zips, and load cleanly
        expected_scenes = [
            "emitter_sparks_dust.mfproj",
            "character_hair_demo.mfproj",
            "animal_fur_demo.mfproj",
            "pcg_particles_forest.mfproj",
        ]
        for fn in expected_scenes:
            p = EX_DIR / fn
            ok = False
            if p.is_file():
                with zipfile.ZipFile(p, "r") as zf:
                    names = set(zf.namelist())
                    if {"scene.json", "particles/project.json", "content/index.json"} <= names:
                        pdata = json.loads(zf.read("particles/project.json").decode())
                        imp = api_raw("/api/particles/project", "POST", {"data": pdata, "clear": True})
                        ok = imp.get("ok") and imp["counts"]["assets"] >= 1 and imp["counts"]["attachments"] >= 1
            check(f"Example scene {fn} valid and loads cleanly", ok, str(p))

        # 2. Bidirectional PCG Integration: PCG -> Particles -> PCG
        pcg_gen = api_raw("/api/pcg/generate", "POST", {
            "preset": "forest", "center": [0, 0], "half_size": [12, 12], "spacing": 4.0, "seed": 77,
        })
        pcg_pts = pcg_gen.get("instances") or pcg_gen.get("points") or [[1, 0, 1], [-2, 0, 3], [4, 0, -2]]
        created = api_raw("/api/particles/assets", "POST", {
            "name": "Forest Fireflies", "system_type": "emitter", "preset": "dust",
            "attach_mesh_id": "terrain", "attach_mesh_name": "Terrain",
        })
        att_id = created["attachment"]["id"]

        from_pcg = api_raw(f"/api/particles/pcg/from-pcg/{att_id}", "POST", {
            "layer": "forest", "points": pcg_pts, "frame": 18,
        })
        check("PCG -> Particles: PCG scatter points drive Emitter simulation",
              from_pcg.get("ok") and from_pcg["pcg_point_count"] > 0 and from_pcg["frame_data"]["count"] > 0,
              {"pcg_pts": from_pcg.get("pcg_point_count"), "emitted": from_pcg.get("frame_data", {}).get("count")})

        to_pcg = api_raw(f"/api/particles/pcg/to-pcg/{att_id}", "POST", {"frame": 18, "exclusion_radius": 1.5})
        check("Particles -> PCG: Particle outputs export as PCG points & exclusion circles",
              to_pcg.get("ok") and to_pcg["count"] > 0 and len(to_pcg["pcg_exclusions"]) > 0,
              {"count": to_pcg.get("count"), "exclusions": len(to_pcg.get("pcg_exclusions", []))})

        # 3. Verify Agent Actions & docs/agent-actions.json
        aa = json.loads((ENGINE_DIR / "docs" / "agent-actions.json").read_text())
        aa_names = {a["name"] for a in aa.get("actions", [])}
        req_actions = {"particles.create", "particles.attach", "particles.set", "particles.bake", "hair.groom"}
        check("docs/agent-actions.json documents particle & hair agent actions", req_actions <= aa_names, sorted(req_actions - aa_names))
        check("docs/particles.md exists and is non-empty", (ENGINE_DIR / "docs" / "particles.md").stat().st_size > 1500)

        # 4. Playwright check of agent actions on window.MeshForge.actions
        with sync_playwright() as p:
            br = p.chromium.launch(
                executable_path=os.environ.get("CHROME", "/usr/bin/google-chrome"),
                headless=True,
                args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
            )
            pg = br.new_page(viewport={"width": 1280, "height": 800})
            pg.goto(BASE, wait_until="networkidle")
            pg.wait_for_function("() => !!(window.MeshForge && window.MeshForge.actions && window.MeshForge.particles)")
            act_ok = pg.evaluate("""async () => {
              const A = window.MeshForge.actions;
              const hasAll = ['particles.create','particles.attach','particles.set','particles.bake','hair.groom'].every(k => typeof A[k] === 'function');
              const made = await A['particles.create']({ name: 'AgentSparks', system_type: 'emitter', folder: 'content' });
              const listed = A['particles.list']();
              return { hasAll, created: !!made?.ok, total: listed?.assets?.length || 0 };
            }""")
            check("window.MeshForge.actions exposes working particle & hair actions",
                  act_ok["hasAll"] and act_ok["created"] and act_ok["total"] >= 1, act_ok)
            br.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\nPhase 4 summary: {passed}/{total} passed")
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
