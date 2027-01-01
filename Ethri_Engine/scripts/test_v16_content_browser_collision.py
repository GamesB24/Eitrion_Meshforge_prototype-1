"""Checks for the v16 Content Browser and Collision Preview fixes.
Original MIT test. No model calls.

  python3 scripts/test_v16_content_browser_collision.py http://127.0.0.1:8000 OUT_DIR [GLB] [FBX]

Needs Playwright and Chrome (CHROME env var, default /usr/bin/google-chrome).
"""
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip('/')
OUT = sys.argv[2]
GLB = sys.argv[3] if len(sys.argv) > 3 else None
FBX = sys.argv[4] if len(sys.argv) > 4 else None
os.makedirs(OUT, exist_ok=True)
res = {'checks': []}

def check(name, ok, detail=None):
    res['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + ('' if detail is None else ' ' + json.dumps(detail, default=str)[:400]), flush=True)

def dismiss_recover(pg):
    btn = pg.locator('.plugin-modal:not([hidden]) [data-no]')
    if btn.count():
        btn.first.click(); pg.wait_for_timeout(300)

def state(pg):
    return pg.evaluate('() => window.MeshForge.contentBrowser.state()')

def folder_names(pg):
    return pg.evaluate("() => [...document.querySelectorAll('#contentDock .cb-folder .cb-fname')].map(e => e.textContent)")

def open_folder(pg, fid):
    pg.evaluate('(id) => window.MeshForge.contentBrowser.openFolder(id)', fid)
    pg.wait_for_timeout(150)

def tiles(pg):
    return pg.evaluate("""() => [...document.querySelectorAll('#contentDock .cb-tile')].map(t => ({name: t.querySelector('.cb-name').textContent, type: t.dataset.type || 'folder', folder: t.dataset.folder || null}))""")

def tile(pg, name, typ=None):
    sel = f'#contentDock .cb-tile[data-name="{name}"]' + (f'[data-type="{typ}"]' if typ else '')
    return pg.locator(sel).first

def close_overlays(pg):
    pg.evaluate("""() => { for (const el of document.querySelectorAll('[id]')) { if (el.hidden || el.id === 'assetEditor' || el.id === 'contentDock') continue; if (!/dyn|prog|program|material/i.test(el.id)) continue; const cs = getComputedStyle(el); if (cs.position !== 'fixed' && cs.position !== 'absolute') continue; const btn = [...el.querySelectorAll('button')].find(b => /^(close|done|\u00d7|x)$/i.test(b.textContent.trim()) || /close/i.test(b.title || '') || /close/i.test(b.id)); if (btn) btn.click(); } }""")
    pg.wait_for_timeout(200)

def menu_click(pg, key):
    pg.locator(f'#cbMenu button[data-cb="{key}"]').first.click()
    pg.wait_for_timeout(200)

def objects(pg):
    return pg.evaluate("() => window.MeshForge.listActors ? window.MeshForge.listActors().length : -1")

def collision_open(pg):
    return pg.evaluate("() => { const e = document.getElementById('assetEditor'); return !!e && !e.hidden; }")

def close_collision(pg):
    if collision_open(pg):
        pg.click('#aeClose'); pg.wait_for_timeout(200)

def align(pg):
    return pg.evaluate('() => window.__mfCollisionPreview()')

def aligned(info, tol_world=1e-4, tol_px=1.5):
    if not info: return False, None
    m, c = info['mesh'], info['collision']
    dw = max(abs(m['world'][k][i] - c['world'][k][i]) for k in ('min', 'max') for i in range(3))
    ds = max(abs(m['screen'][k][i] - c['screen'][k][i]) for k in ('min', 'max') for i in range(2))
    return dw <= tol_world and ds <= tol_px, {'worldDiff': dw, 'screenDiffPx': ds, 'type': info['type']}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                          args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1600, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)[:300]))
    dialogs = []
    def on_dialog(d):
        dialogs.append(d.message)
        if d.type == 'prompt': d.accept(prompt_answer[0])
        else: d.accept()
    prompt_answer = ['Test']
    pg.on('dialog', on_dialog)
    pg.goto(BASE + '/index.html')
    pg.wait_for_function('window.MeshForge && window.MeshForge.contentBrowser', timeout=60000)
    pg.evaluate('() => window.MeshForge.contentBrowser.ready')
    pg.wait_for_timeout(2500)
    dismiss_recover(pg)

    # 1. visible + folder tree
    vis = pg.evaluate("""() => { const d = document.getElementById('contentDock'); const r = d.getBoundingClientRect(); const vp = d.parentElement.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { w: r.width, h: r.height, bottom: r.bottom, vpBottom: vp.bottom, vpWidth: vp.width, shown: getComputedStyle(d).display !== 'none' && r.height > 40, onTop: d.contains(top) }; }""")
    check('Content Browser is visible and docked at the bottom of the viewport', vis['shown'] and vis['onTop'] and abs(vis['bottom'] - vis['vpBottom']) < 2 and vis['w'] > vis['vpWidth'] * 0.95, vis)
    names = folder_names(pg)
    check('Folder tree is Levels, Content, Beginner content, Default Asset Library > Local Library, Downloaded/Cloud Assets',
          names == ['Levels', 'Content', 'Beginner content', 'Default Asset Library', 'Local Library', 'Downloaded/Cloud Assets'], names)
    pg.screenshot(path=os.path.join(OUT, '01-content-browser-visible.png'))
    open_folder(pg, 'beginner')
    beg = [t['name'] for t in tiles(pg)]
    check('Beginner content is pre-populated with starter meshes', len(beg) >= 6 and 'Cube' in beg, beg)
    open_folder(pg, 'library/local')
    lib = tiles(pg)
    check('Default Asset Library > Local Library lists the engine materials', len(lib) >= 5 and all(t['type'] == 'material' for t in lib), len(lib))

    # collapse / expand
    pg.click('#contentDock .cb-fold'); pg.wait_for_timeout(200)
    h1 = pg.evaluate("() => document.getElementById('contentDock').getBoundingClientRect().height")
    pg.click('#contentDock .cb-fold'); pg.wait_for_timeout(200)
    h2 = pg.evaluate("() => document.getElementById('contentDock').getBoundingClientRect().height")
    check('Collapse and expand controls work', h1 < 40 and h2 > 100, {'collapsed': h1, 'expanded': h2})

    # 2. right-click import into Content, then Add to Viewport
    open_folder(pg, 'content')
    pg.locator('#contentDock .cb-main').click(button='right', position={'x': 600, 'y': 60}); pg.wait_for_timeout(200)
    menu_labels = pg.evaluate("() => [...document.querySelectorAll('#cbMenu > button')].map(b => b.dataset.cb)")
    subs = pg.evaluate("() => [...document.querySelectorAll('#cbMenu .cb-submenu button')].map(b => b.dataset.cb)")
    check('Right-click empty space offers Import Asset, New Folder, Actor Class Blueprint, Game System, Material',
          all(k in menu_labels for k in ['import', 'newfolder', 'blueprint', 'gamesystem', 'material']), menu_labels)
    check('Actor Class Blueprint submenu: Character, AI Agent, Normal NPC, Static Mesh Actor, Camera',
          all(k in subs for k in ['bp-character', 'bp-ai_agent', 'bp-npc', 'bp-static', 'bp-camera']), subs)
    check('Material submenu: Default, Dynamic, Smart', all(k in subs for k in ['mat-default', 'mat-dynamic', 'mat-smart']), subs)
    pg.locator('#cbMenu button[data-cb="blueprint"]').hover(); pg.wait_for_timeout(300)
    pg.screenshot(path=os.path.join(OUT, '02-content-browser-right-click-menu.png'))
    src = GLB or (BASE + '/assets/companion/grok_companion.glb')
    if GLB:
        local = GLB
    else:
        local = os.path.join(OUT, 'companion_import.glb')
        pg.request.get(src)
        open(local, 'wb').write(pg.request.get(src).body())
    with pg.expect_file_chooser() as fc:
        menu_click(pg, 'import')
    fc.value.set_files(local)
    pg.wait_for_timeout(2500)
    base = os.path.splitext(os.path.basename(local))[0]
    st = state(pg)
    imported = [i for i in st['items'] if i['type'] == 'mesh' and i['folder'] == 'content' and i['name'] == base]
    n_before = objects(pg)
    check('Right-click > Import Asset imports into the active Content folder', len(imported) == 1, [i['name'] for i in st['items'] if i['folder'] == 'content'])
    check('Right-click import does not add the asset to the viewport yet', objects(pg) == n_before, {'before': n_before, 'after': objects(pg)})
    tile(pg, base, 'mesh').click(button='right'); pg.wait_for_timeout(200)
    item_menu = pg.evaluate("() => [...document.querySelectorAll('#cbMenu > button')].map(b => b.dataset.cb)")
    check('Mesh tile right-click offers Add to Viewport, Edit Collision, Rename, Duplicate, Delete', all(k in item_menu for k in ['add', 'collision', 'rename', 'duplicate', 'delete']), item_menu)
    menu_click(pg, 'add'); pg.wait_for_timeout(800)
    check('Add to Viewport places the imported mesh', objects(pg) > n_before, {'before': n_before, 'after': objects(pg)})

    # 3. File -> Import goes to the viewport and registers Content/<file name>
    fbx_or_glb = FBX or local
    n_before = objects(pg)
    pg.set_input_files('#sceneFile', fbx_or_glb)
    pg.wait_for_timeout(6000)
    base2 = os.path.splitext(os.path.basename(fbx_or_glb))[0]
    st = state(pg)
    f = [x for x in st['folders'] if x['parent'] == 'content' and x['name'] == base2]
    inside = [i for i in st['items'] if f and i['folder'] == f[0]['id']]
    check('File > Import still imports directly into the viewport', objects(pg) > n_before, {'before': n_before, 'after': objects(pg), 'file': os.path.basename(fbx_or_glb)})
    check('File > Import adds the asset to Content in a new folder named after the asset file', len(f) == 1 and len(inside) >= 1, {'folders': [x['name'] for x in st['folders']], 'inside': [i['name'] for i in inside]})

    # 4. create blueprint, game system, materials
    open_folder(pg, 'content')
    for key, typ in [('bp-character', 'blueprint'), ('bp-ai_agent', 'blueprint'), ('bp-npc', 'blueprint'), ('bp-static', 'blueprint'), ('bp-camera', 'blueprint')]:
        pg.locator('#contentDock .cb-main').click(button='right', position={'x': 900, 'y': 170}); pg.wait_for_timeout(150)
        pg.locator('#cbMenu button[data-cb="blueprint"]').hover(); pg.wait_for_timeout(200)
        menu_click(pg, key); pg.wait_for_timeout(200)
    st = state(pg)
    bps = sorted(i['actorType'] for i in st['items'] if i['type'] == 'blueprint' and i['folder'] == 'content')
    check('Right-click > Actor Class Blueprint creates Character, AI Agent, Normal NPC, Static Mesh Actor and Camera blueprints', bps == ['ai_agent', 'camera', 'character', 'npc', 'static'], bps)
    pg.locator('#contentDock .cb-main').click(button='right', position={'x': 900, 'y': 170}); pg.wait_for_timeout(150)
    close_overlays(pg)
    menu_click(pg, 'gamesystem')
    for key in ['mat-default', 'mat-dynamic', 'mat-smart']:
        close_overlays(pg)
        pg.locator('#contentDock .cb-main').click(button='right', position={'x': 900, 'y': 170}); pg.wait_for_timeout(150)
        pg.locator('#cbMenu button[data-cb="material"]').hover(); pg.wait_for_timeout(200)
        menu_click(pg, key); pg.wait_for_timeout(300)
        # the material editors may open; close them if they did
        pg.keyboard.press('Escape')
    st = state(pg)
    cont = [i for i in st['items'] if i['folder'] == 'content']
    check('Right-click > Game System creates a Game System asset', any(i['type'] == 'gamesystem' for i in cont), [i['name'] for i in cont])
    mats = {i['materialId']: i['name'] for i in cont if i['type'] == 'material'}
    kinds = pg.evaluate('(ids) => ids.map(id => (window.MeshForge.materials.get(id) || {}).kind || "default")', list(mats))
    check('Right-click > Material creates Default, Dynamic and Smart materials', len(mats) == 3 and sorted(kinds) == ['default', 'dynamic', 'program'], {'mats': mats, 'kinds': kinds})
    pg.screenshot(path=os.path.join(OUT, '03-content-created-assets.png'))
    # blueprint add to viewport
    bp = next(i for i in cont if i['type'] == 'blueprint' and i['actorType'] == 'static')
    n_before = objects(pg)
    tile(pg, bp['name'], 'blueprint').click(button='right'); pg.wait_for_timeout(200)
    menu_click(pg, 'add'); pg.wait_for_timeout(500)
    check('Blueprint > Add to Viewport places an actor', objects(pg) > n_before, {'before': n_before, 'after': objects(pg)})

    # folders: new / rename
    prompt_answer[0] = 'Props'
    pg.locator('#contentDock .cb-main').click(button='right', position={'x': 900, 'y': 170}); pg.wait_for_timeout(150)
    menu_click(pg, 'newfolder')
    st = state(pg)
    check('New Folder creates a subfolder inside Content', any(x['name'] == 'Props' and x['parent'] == 'content' for x in st['folders']), st['folders'])

    # 5. save level -> Levels -> double-click loads it, no collision modal
    prompt_answer[0] = 'Test level'
    pg.evaluate("() => window.MeshForge.contentBrowser.openFolder('levels')")
    n_level = objects(pg)
    pg.click('#contentDock .cb-savelevel')
    for _ in range(40):
        pg.wait_for_timeout(250)
        if any(i['type'] == 'level' for i in state(pg)['items']): break
    st = state(pg)
    lv = [i for i in st['items'] if i['type'] == 'level' and i['folder'] == 'levels']
    check('Saving a level adds it to Levels', any(i['name'] == 'Test level' for i in lv), [i['name'] for i in lv])
    # change the scene so loading is observable
    pg.evaluate("() => window.MeshForge.actions.addPrimitive('sphere', 'after_save_marker')")
    pg.wait_for_timeout(500)
    n_changed = objects(pg)
    open_folder(pg, 'levels')
    lt = tiles(pg)
    check('Levels shows the saved level tile', any(t['name'] == 'Test level' and t['type'] == 'level' for t in lt), lt)
    tile(pg, 'Test level', 'level').click(button='right'); pg.wait_for_timeout(200)
    lmenu = pg.evaluate("() => [...document.querySelectorAll('#cbMenu > button')].map(b => b.dataset.cb)")
    check('Level right-click offers Open / Load Level and never Edit Collision', 'open' in lmenu and 'collision' not in lmenu, lmenu)
    pg.keyboard.press('Escape'); pg.mouse.click(800, 300)
    tile(pg, 'Test level', 'level').dblclick(); pg.wait_for_timeout(3000)
    names_after = pg.evaluate("() => window.MeshForge.listActors().map(a => a.name)")
    check('Double-clicking a saved level does NOT open the Collision Editor', not collision_open(pg))
    check('Double-clicking a saved level loads that level into the viewport', objects(pg) == n_level and 'after_save_marker' not in names_after,
          {'savedObjects': n_level, 'changedObjects': n_changed, 'afterLoad': objects(pg), 'marker': 'after_save_marker' in names_after})
    pg.screenshot(path=os.path.join(OUT, '04-level-opened-from-levels.png'))

    # persistence in .mfproj + project isolation
    saved = pg.evaluate("""async () => { const blob = await window.MeshForge.contentBrowser.projectFiles(); return blob.map(f => f.name); }""")
    check('Project save packs the project Content Browser data', any(n.endswith('index.json') for n in saved), saved)
    pg.evaluate("() => window.MeshForge.newProject({ name: 'Fresh' })"); pg.wait_for_timeout(500)
    st = state(pg)
    proj = [i for i in st['items'] if i['folder'] in ('content', 'levels') or any(True for _ in [0]) and False]
    proj_folders = [x['name'] for x in st['folders']]
    eng = [i for i in st['items'] if i['folder'] in ('beginner', 'library/local', 'library/cloud')]
    check('New Project clears project Content and Levels', len(proj) == 0 and not proj_folders, {'projectItems': [i['name'] for i in proj], 'folders': proj_folders})
    check('New Project keeps Beginner content and the Default Asset Library', len([i for i in eng if i['folder'] == 'beginner']) >= 6 and len([i for i in eng if i['folder'] == 'library/local']) >= 5, len(eng))

    # reopen the saved project via URL-less openProject of the farm arena? Use the saved level bytes instead.
    # 6. collision preview alignment
    r = pg.evaluate("(u) => window.MeshForge.openProject(u)", BASE + '/scenes/farm-arena/farm-arena-character.mfproj')
    pg.wait_for_timeout(4000)
    target = pg.evaluate("() => { const a = window.MeshForge.listActors().find(x => /fence post/i.test(x.name)) || window.MeshForge.listActors().find(x => x.type !== 'level'); return a && a.id; }")
    pg.evaluate("(id) => window.MeshForge.openAssetCollision ? null : null", target)
    # open via the actor details / object API: use content browser beginner cube instead for a mesh asset
    open_folder(pg, 'beginner')
    tile(pg, 'Cube', 'mesh').click(button='right'); pg.wait_for_timeout(200)
    menu_click(pg, 'collision'); pg.wait_for_timeout(1200)
    check('Edit Collision on a mesh asset opens the Collision Editor', collision_open(pg))
    pg.click('#aeFit'); pg.wait_for_timeout(500)
    info = align(pg)
    ok, d = aligned(info)
    check('Collision wireframe and mesh share one preview transform', bool(info and info['helpersInPivot'] and info['meshInPivot']), info and {'helpersInPivot': info['helpersInPivot'], 'meshInPivot': info['meshInPivot']})
    check('Auto-fit: collision box aligned with the mesh', ok, d)
    pg.screenshot(path=os.path.join(OUT, '05-collision-autofit.png'))
    box = pg.locator('#aeView').bounding_box()
    cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 180, cy + 70, steps=12); pg.mouse.up(); pg.wait_for_timeout(400)
    info2 = align(pg); ok, d = aligned(info2)
    check('After orbiting, the wireframe stays locked to the mesh', ok and info2['pivot']['rotation'] != info['pivot']['rotation'], d)
    pg.screenshot(path=os.path.join(OUT, '06-collision-after-orbit.png'))
    pg.mouse.move(cx, cy); pg.mouse.down(button='right'); pg.mouse.move(cx - 120, cy + 60, steps=12); pg.mouse.up(button='right'); pg.wait_for_timeout(400)
    info3 = align(pg); ok, d = aligned(info3)
    check('After panning, the wireframe stays locked to the mesh', ok and info3['camera']['target'] != info2['camera']['target'], d)
    pg.screenshot(path=os.path.join(OUT, '07-collision-after-pan.png'))
    pg.mouse.move(cx, cy); pg.mouse.wheel(0, -300); pg.wait_for_timeout(400)
    info4 = align(pg); ok, d = aligned(info4)
    check('After zooming, the wireframe stays locked to the mesh', ok and abs(info4['camera']['distance'] - info3['camera']['distance']) > 1e-6, d)
    pg.screenshot(path=os.path.join(OUT, '08-collision-after-zoom.png'))
    pg.click('#aeConvex'); pg.wait_for_timeout(500)
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 140, cy - 60, steps=12); pg.mouse.up(); pg.wait_for_timeout(400)
    info5 = align(pg); ok, d = aligned(info5)
    check('Convex hull stays locked to the mesh while orbiting', ok and info5['type'] == 'convex', d)
    pg.screenshot(path=os.path.join(OUT, '09-collision-convex-orbit.png'))
    pg.select_option('#aeType', 'sphere'); pg.wait_for_timeout(400)
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx - 100, cy + 40, steps=10); pg.mouse.up(); pg.wait_for_timeout(300)
    info6 = align(pg)
    check('Sphere collision preview is drawn and follows the orbit', bool(info6 and info6['type'] == 'sphere' and info6['helpersInPivot']), info6 and info6['type'])
    pg.select_option('#aeType', 'capsule'); pg.wait_for_timeout(400)
    info7 = align(pg)
    check('Capsule collision preview is drawn in the same transform', bool(info7 and info7['type'] == 'capsule' and info7['helpersInPivot']), info7 and info7['type'])
    close_collision(pg)

    check('No page errors', not errors, errors[:5])
    b.close()

passed = sum(1 for c in res['checks'] if c['ok'])
res['summary'] = {'passed': passed, 'total': len(res['checks'])}
json.dump(res, open(os.path.join(OUT, 'results.json'), 'w'), indent=1, default=str)
print(f"{passed}/{len(res['checks'])} checks passed")
sys.exit(0 if passed == len(res['checks']) else 1)
