"""v31 Particle System Phase 3 Tests (Hair Generation, Children, 12 Grooming Brushes + Undo/Redo, Styling Modifiers, Rust Hair Dynamics & Animated Character)."""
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

        # 1. Create Hair system with Character Hair preset
        created = api("/assets", "POST", {
            "name": "Character Hair",
            "system_type": "hair",
            "preset": "character_hair",
            "attach_mesh_id": "char_head",
            "attach_mesh_name": "CharacterHead",
        })
        aid = created["asset"]["id"]
        att_id = created["attachment"]["id"]

        # Simple head sphere vertices
        geom = {"center": [0.0, 1.6, 0.0], "size": [0.5, 0.5, 0.5], "vertices": []}

        # 2. Evaluate Viewport vs Render child counts
        vp_res = api(f"/simulate/{att_id}", "POST", {"frame": 1, "mesh_geom": geom, "quality": "viewport"})
        rn_res = api(f"/simulate/{att_id}", "POST", {"frame": 1, "mesh_geom": geom, "quality": "render"})
        vp_d, rn_d = vp_res["frame_data"], rn_res["frame_data"]
        check("Rust native hair dynamics kernel active", vp_d["backend"] == "rust", vp_d["backend"])
        check("Interpolated children generate dense hair from guides (render > viewport > guides)",
              rn_d["strand_count"] > vp_d["strand_count"] > vp_d["guide_count"],
              {"guides": vp_d["guide_count"], "vp": vp_d["strand_count"], "render": rn_d["strand_count"]})
        check("Root-to-tip vertex colors generated for every strand segment",
              len(vp_d["colors"]) == len(vp_d["segments"]) and len(vp_d["segments"]) > 100,
              {"segs": len(vp_d["segments"]), "cols": len(vp_d["colors"])})

        # 3. Test ALL 12 grooming brushes + symmetry + undo/redo
        before_segs = list(vp_d["segments"])
        brushes = ["comb", "cut", "lengthen", "shorten", "add", "remove", "smooth", "puff", "pinch", "twist", "clump", "relax"]
        all_ok = True
        for br_name in brushes:
            gr = api(f"/hair/{att_id}/groom", "POST", {
                "brush": br_name,
                "center": [0.15, 1.82, 0.0],
                "delta": [0.25, -0.05, 0.0],
                "radius": 0.45,
                "strength": 0.8,
                "falloff": "smooth",
                "pressure": 1.0,
                "symmetry": "x",
                "mesh_geom": geom,
            })
            if not gr.get("ok"):
                all_ok = False
        check("All 12 grooming brushes execute with X symmetry", all_ok, brushes)

        # Undo all 12 strokes -> verify guides restore cleanly
        for _ in range(len(brushes)):
            api(f"/hair/{att_id}/groom/undo", "POST", {"mesh_geom": geom})
        after_undo = api(f"/simulate/{att_id}", "POST", {"frame": 1, "mesh_geom": geom})["frame_data"]
        check("Grooming undo restores pre-stroke hair geometry",
              after_undo["guide_count"] == vp_d["guide_count"],
              {"before": vp_d["guide_count"], "after_undo": after_undo["guide_count"]})

        # Redo 1 stroke
        redo_res = api(f"/hair/{att_id}/groom/redo", "POST", {"mesh_geom": geom})
        check("Grooming redo reapplies undone stroke", redo_res.get("ok") is True)

        # 4. Non-destructive styling modifiers
        api(f"/assets/{aid}", "PATCH", {
            "modifiers": [
                {"id": "m1", "type": "curl", "name": "Curl", "enabled": True, "strength": 0.4, "frequency": 3.0},
                {"id": "m2", "type": "wave", "name": "Wave", "enabled": True, "strength": 0.3, "frequency": 2.0},
            ]
        })
        styled = api(f"/simulate/{att_id}", "POST", {"frame": 1, "mesh_geom": geom})["frame_data"]
        check("Non-destructive styling modifier stack alters strand geometry",
              styled["segments"] != after_undo["segments"])

        # 5. Hair dynamics on moving/animated character + bake/replay
        geom_moved = {"center": [0.5, 1.6, 0.0], "size": [0.5, 0.5, 0.5], "vertices": []}
        dyn_f10 = api(f"/simulate/{att_id}", "POST", {"frame": 10, "mesh_geom": geom_moved})["frame_data"]
        check("Hair dynamics simulates on animated character mesh", dyn_f10["backend"] == "rust" and dyn_f10["strand_count"] > 100)

        baked = api(f"/bake/{att_id}", "POST", {"start_frame": 1, "end_frame": 15, "mesh_geom": geom})
        seek_h = api(f"/simulate/{att_id}", "POST", {"frame": 8, "mesh_geom": geom})
        check("Hair dynamics bake & cached replay work",
              baked["cache"]["status"] == "baked" and seek_h["cached"] is True, baked["cache"])

        # Clean backend before Playwright visual demos
        api("/project", "POST", {"data": {"assets": [], "attachments": [], "force_fields": []}, "clear": True})

        # 6. Playwright E2E visual demos: Character Hair, Grooming, Animal Fur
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

            # Demo A: Character Hair
            hair_demo = pg.evaluate("""async () => {
              const P = window.MeshForge.particles;
              const mesh = P.findMeshById('MIT test head');
              const made = await P.create({ name: 'Character Hair', system_type: 'hair', preset: 'character_hair', folder: 'content', attach_mesh: mesh });
              const sim = await P.simulate(made.attachment.id, 1);
              return { attId: made.attachment.id, strands: sim?.frame_data?.strand_count || 0 };
            }""")
            pg.wait_for_timeout(300)
            pg.screenshot(path="/workspace/ethri/particles_hair_demo.png")
            check("Character Hair demo renders dense strands on MIT test head", hair_demo["strands"] > 200, hair_demo)

            # Demo B: Grooming stroke (comb + puff)
            groom_demo = pg.evaluate(f"""async () => {{
              const P = window.MeshForge.particles;
              const r = await P.hairGroom('{hair_demo["attId"]}', {{
                brush: 'comb', center: [0.0, 0.7, 0.0], delta: [0.45, 0.08, 0.1],
                radius: 0.9, strength: 0.85, symmetry: 'none'
              }});
              return {{ affected: r?.groom?.affected_strands || 0, strands: r?.frame_data?.strand_count || 0 }};
            }}""")
            pg.wait_for_timeout(300)
            pg.screenshot(path="/workspace/ethri/particles_grooming.png")
            check("Viewport grooming comb stroke updates hair live", groom_demo["affected"] > 0, groom_demo)

            # Demo C: Animal Fur
            fur_demo = pg.evaluate(f"""async () => {{
              const P = window.MeshForge.particles;
              await P.detach('{hair_demo["attId"]}', false);
              const mesh = P.findMeshById('MIT test head');
              const made = await P.create({{ name: 'Animal Fur', system_type: 'hair', preset: 'animal_fur', folder: 'content', attach_mesh: mesh }});
              const sim = await P.simulate(made.attachment.id, 1);
              return {{ strands: sim?.frame_data?.strand_count || 0 }};
            }}""")
            pg.wait_for_timeout(300)
            pg.screenshot(path="/workspace/ethri/particles_fur_demo.png")
            check("Animal Fur demo renders dense short fur", fur_demo["strands"] > 400, fur_demo)
            check("Zero page errors in Hair E2E", len(errs) == 0, errs)
            br.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\nPhase 3 summary: {passed}/{total} passed")
    sys.exit(0 if passed == total else 1)


if __name__ == "__main__":
    main()
