"""End-to-end check of the Character actor body, its animation state machine, and FBX import / export.
Runs the real editor in headless Chrome. No model calls. Original MIT test.

  python3 scripts/test_v14_character_e2e.py http://127.0.0.1:8000 OUT_DIR [CHAR_SRC_DIR]

OUT_DIR gets screenshots, results.json, an exported FBX and the raw browser video (.webm).
CHAR_SRC_DIR (optional) holds the source FBX files for the import test (Walking.fbx).
"""
import json, os, sys, time, base64
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip('/')
OUT = sys.argv[2]
SRC = sys.argv[3] if len(sys.argv) > 3 else None
os.makedirs(OUT, exist_ok=True)
res = {'checks': [], 'marks': {}}
T0 = None

def check(name, ok, detail=None):
    res['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + ('' if detail is None else ' ' + json.dumps(detail)[:300]))

def mark(name):
    res['marks'][name] = round(time.time() - T0, 2)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                          args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 720}, record_video_dir=OUT, record_video_size={'width': 1280, 'height': 720}, accept_downloads=True)
    T0 = time.time()
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)[:300]))
    pg.goto(BASE + '/index.html')
    pg.wait_for_function('window.MeshForge && window.MeshForge.openProject && window.MeshForge.characterBodies', timeout=60000)
    r = pg.evaluate("(u) => window.MeshForge.openProject(u)", BASE + '/scenes/farm-arena/farm-arena-character.mfproj')
    pg.wait_for_function('window.MeshForge.characterBodies.count >= 1', timeout=60000)
    pg.wait_for_timeout(1500)
    info = pg.evaluate('window.MeshForge.characterBodies.info()')
    check('character body attached to the Player actor', len(info) == 1 and info[0]['body'] == 'ethri-ch46', info)
    check('body clips: idle, walk, pickup_right, pickup_left', sorted(c['name'] for c in pg.evaluate('window.MeshForge.characterBodies.stats.clips')) == ['idle', 'pickup_left', 'pickup_right', 'walk'])
    pg.screenshot(path=os.path.join(OUT, '01_editor_character_in_level.png'))

    # ---- Play ---- (outliner and content overlays hidden so the recording shows the level)
    pg.evaluate("() => { const o = document.getElementById('explode')?.closest('div[id], aside, section'); if (o) o.style.visibility = 'hidden'; document.querySelectorAll('.content-browser').forEach((e) => ((e.closest('div[id], aside, section') || e).style.visibility = 'hidden')); }")
    mark('play_start')
    pg.evaluate('window.MeshForge.runPlay()')
    pg.wait_for_function("document.body.dataset.meshforgePlaying === '1'", timeout=30000)
    pg.wait_for_timeout(2000)
    pid = info[0]['id']
    getp = "() => { const s = window.MeshForge.characterBodies.info()[0]; return s; }"
    st0 = pg.evaluate(getp)
    check('idle while standing', st0['state'] == 'idle', st0)
    pg.screenshot(path=os.path.join(OUT, '02_play_idle.png'))
    p_before = pg.evaluate("() => window.MeshForge.characterBodies.positions()")
    mark('walk_start')
    pg.keyboard.down('w')
    pg.wait_for_timeout(1200)
    st_walk = pg.evaluate(getp)
    pg.screenshot(path=os.path.join(OUT, '03_play_walk.png'))
    pg.wait_for_timeout(1300)
    pg.keyboard.up('w')
    pg.keyboard.down('d'); pg.wait_for_timeout(900); pg.keyboard.up('d')
    pg.keyboard.down('s'); pg.wait_for_timeout(900); pg.keyboard.up('s')
    p_after = pg.evaluate("() => window.MeshForge.characterBodies.positions()")
    moved = ((p_after[0][0] - p_before[0][0]) ** 2 + (p_after[0][2] - p_before[0][2]) ** 2) ** 0.5
    check('keyboard W/D/S moves the character', moved > 0.5, {'before': p_before[0], 'after': p_after[0], 'moved_m': round(moved, 2)})
    check('walk state while moving', st_walk['state'] == 'walk', st_walk)
    pg.wait_for_timeout(900)
    st_stop = pg.evaluate(getp)
    check('back to idle after stopping', st_stop['state'] == 'idle', st_stop)
    mark('pickup')
    pg.keyboard.press('e')
    pg.wait_for_timeout(450)
    st_pick = pg.evaluate(getp)
    pg.screenshot(path=os.path.join(OUT, '04_play_pickup.png'))
    check('E plays the pickup clip', st_pick['state'].startswith('pickup'), st_pick)
    pg.wait_for_timeout(1300)
    st_after = pg.evaluate(getp)
    check('pickup returns to idle', st_after['state'] == 'idle', st_after)
    pg.keyboard.down('w'); pg.wait_for_timeout(1500); pg.keyboard.up('w')
    pg.wait_for_timeout(600)
    mark('play_end')
    res['transitions'] = pg.evaluate('window.MeshForge.characterBodies.stats.transitions')
    pg.screenshot(path=os.path.join(OUT, '05_play_end.png'))
    pg.keyboard.press('Escape')
    pg.wait_for_timeout(800)

    # ---- FBX export of the character actor (body + clips) ----
    ex = pg.evaluate("""async () => {
      const node = window.MeshForge.characterBodies.nodes()[0];
      const body = node.children.find((c) => c.userData.characterBody);
      const clips = window.MeshForge.characterBodies.clipsOf(node);
      const { bytes, stats } = await window.MeshForge.exportFBX(body, { animations: clips, maxTextureSize: 1024 });
      const back = await window.MeshForge.parseFBX(bytes.buffer.slice(0), { name: 'reimport' });
      let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
      return { stats, back: back.stats, b64: btoa(s) };
    }""")
    open(os.path.join(OUT, 'exported_character_ch46.fbx'), 'wb').write(base64.b64decode(ex.pop('b64')))
    check('FBX export: skinned mesh, 65 bones, 4 clips', ex['stats']['skins'] == 1 and ex['stats']['bones'] == 65 and ex['stats']['clips'] == 4, ex['stats'])
    check('FBX export re-imports with the engine importer', ex['back']['bones'] == 65 and len(ex['back']['clips']) == 4 and ex['back']['triangles'] == ex['stats']['triangles'], ex['back'])
    res['fbx_export'] = ex

    # ---- FBX import through the File > Import rigged character path ----
    if SRC and os.path.exists(os.path.join(SRC, 'Walking.fbx')):
        mark('fbx_import')
        pg.set_input_files('#rigFile', os.path.join(SRC, 'Walking.fbx'))
        pg.wait_for_function('window.MeshForge.rig && window.MeshForge.rig.info && window.MeshForge.rig.info().bones.length > 0', timeout=180000)
        ri = pg.evaluate('(() => { const i = window.MeshForge.rig.info(); return { bones: i.bones.length, clips: i.clips, skinned: i.skinned }; })()')
        check('FBX import (Import rigged character): skeleton and clip in the rig panel', ri['bones'] == 65 and len(ri['clips']) >= 1, ri)
        pg.wait_for_timeout(800)
        pg.screenshot(path=os.path.join(OUT, '06_fbx_import_rig_panel.png'))
        ci = pg.evaluate("""async () => { const m = await import('/content.js'); const f = await (await fetch('/charsrc/Walking.fbx')).blob();
          const a = await m.importFile(new File([f], 'Walking.fbx')); return a ? { name: a.name, rigged: !!(a.size && a.size.rigged), parts: (a.parts || []).length } : null; }""") if '8765' in BASE else None
        if ci is not None: check('FBX import into the content browser', ci and ci['rigged'], ci)
    res['page_errors'] = errors
    check('no page errors', not errors, errors[:5])
    video = pg.video.path()
    ctx.close(); b.close()
    res['video_webm'] = str(video)
json.dump(res, open(os.path.join(OUT, 'results.json'), 'w'), indent=1)
fails = [c for c in res['checks'] if not c['ok']]
print('%d checks, %d failed' % (len(res['checks']), len(fails)))
