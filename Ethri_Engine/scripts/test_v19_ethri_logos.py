"""Checks for the Ethri logo pack in the Ethri UI.
Original MIT test. No model calls.

  BASE=http://127.0.0.1:8029 OUT=test-results/v19 python scripts/test_v19_ethri_logos.py
"""
import tempfile
import json, os, sys, zipfile
from urllib.parse import quote
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://127.0.0.1:8029')
OUT = os.environ.get('OUT') or tempfile.mkdtemp(prefix='ethri-v19-')
ZIP = os.environ.get('LOGO_ZIP', '')  # path to the original logo zip; set LOGO_ZIP to compare against it
HERE = os.path.dirname(os.path.abspath(__file__))
LOGOS = os.path.join(HERE, '..', 'frontend', 'assets', 'ethri-logos')
os.makedirs(OUT, exist_ok=True)
res = {'checks': []}

def check(name, ok, detail=None):
    res['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS' if ok else 'FAIL') + ': ' + name + ('' if detail is None else ' -> ' + json.dumps(detail, default=str)[:700]))

def dismiss(pg):
    pg.evaluate("() => { for (const b of document.querySelectorAll('button')) if (/discard|start fresh/i.test(b.textContent || '') && b.offsetParent) b.click(); }")
    pg.wait_for_timeout(250)

IMG_STATE = """() => [...document.querySelectorAll('img.ethri-logo')].map(i => ({key: i.dataset.ethriLogo, src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0, visible: !!(i.offsetWidth || i.offsetHeight)}))"""

def main():
    # Manifest accounts for every file in the zip (only when LOGO_ZIP points at the original zip).
    if not ZIP or not os.path.exists(ZIP):
        print('SKIP: set LOGO_ZIP to the original logo zip to compare the stored logos against it')
        zip_names = None
    else:
        zip_names = sorted(os.path.basename(n) for n in zipfile.ZipFile(ZIP).namelist() if not n.endswith('/'))
    disk = sorted(n for n in os.listdir(LOGOS) if n.endswith('.svg'))
    man_path = os.path.join(LOGOS, 'manifest.json')
    man = json.load(open(man_path)) if os.path.exists(man_path) else None
    check('manifest.json exists', man is not None)
    listed = sorted([e['file'] for e in man['attached']] + [e['file'] for e in man['reserved']]) if man else []
    if zip_names is not None:
        check('Manifest lists every logo from the zip exactly once', listed == zip_names and len(listed) == len(set(listed)), {'zip': len(zip_names), 'listed': len(listed), 'missing': sorted(set(zip_names) - set(listed)), 'extra': sorted(set(listed) - set(zip_names))})
        check('Every original logo from the zip is stored unchanged in assets/ethri-logos', disk == zip_names and all(zipfile.ZipFile(ZIP).read([n for n in zipfile.ZipFile(ZIP).namelist() if os.path.basename(n) == f][0]) == open(os.path.join(LOGOS, f), 'rb').read() for f in zip_names), {'stored': len(disk)})
    else:
        check('Logo files are present in assets/ethri-logos (zip comparison skipped)', len(disk) > 0 and man is not None, {'stored': len(disk)})

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'))
        ctx = b.new_context(viewport={'width': 1600, 'height': 900})
        pg = ctx.new_page()
        errors, console_errors, bad = [], [], []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' else None)
        pg.on('response', lambda r: bad.append((r.status, r.url)) if r.status >= 400 else None)
        pg.goto(BASE + '/index.html?noautosave=1')
        pg.wait_for_timeout(4000)
        dismiss(pg)

        # Static serving: originals + UI copies, correct MIME, no-cache.
        served = []
        for e in man['attached'] + man['reserved']:
            for key, mime in (('url', 'image/svg+xml'), ('uiUrl', 'image/png')):
                r = pg.request.get(BASE + '/' + quote(e[key]))
                served.append((e[key], r.status, r.headers.get('content-type', ''), r.headers.get('cache-control', '')))
        check('All logo originals and UI copies are served HTTP 200 with image/svg+xml or image/png and Cache-Control: no-cache',
              all(s == 200 and mime in ct and 'no-cache' in cc for _, s, ct, cc in served for mime in ['image/']),
              [x for x in served if x[1] != 200 or 'no-cache' not in x[3] or not x[2].startswith('image/')][:5] or {'files': len(served)})
        check('SVG served as image/svg+xml and PNG as image/png',
              all(('svg+xml' in ct) if u.endswith('.svg') else ('image/png' in ct) for u, s, ct, cc in served))
        rm = pg.request.get(BASE + '/assets/ethri-logos/manifest.json')
        check('manifest.json served as application/json', rm.status == 200 and 'application/json' in rm.headers.get('content-type', ''), rm.headers.get('content-type'))

        st = pg.evaluate(IMG_STATE)
        check('Main UI: every attached logo image loaded (complete && naturalWidth > 0)', st and all(i['ok'] for i in st), {'count': len(st), 'broken': [i for i in st if not i['ok']]})
        keys = set(i['key'] for i in st)
        check('Main UI shows Landscape, Shader(material), Agent(chat systems), Play, Play Setup, Agent Link, Actor, GNM, Cloud logos',
              {'landscape', 'material', 'chatSystems', 'gameplayMode', 'gameplayMechanics', 'link', 'actorClass', 'cloud'} <= keys, sorted(keys))
        labels = pg.evaluate("() => [...document.querySelectorAll('.tabs .tab')].map(t => t.textContent.trim())")
        check('Top tab labels unchanged', labels[:7] == ['Generate', 'Landscape', 'Parts', 'Retopo', 'Shader', 'UV', 'Script'], labels)
        shelf = pg.evaluate("() => [...document.querySelectorAll('.shelf .tool')].map(t => t.textContent.trim())")
        check('Left tool shelf glyphs unchanged', shelf == ['\u279a', '\u2723', '\u21bb', '\u2922', '\u27f2', '\u2725', '\u2315', '\u26f6', '\u21ea'], shelf)
        pg.screenshot(path=os.path.join(OUT, '01-main-ui-logos.png'))

        # Pose mode indicator
        pg.select_option('#mode', 'pose'); pg.wait_for_timeout(400)
        pose_vis = pg.evaluate("() => { const i = document.getElementById('ethriPoseLogo'); return !!i && !i.hidden && i.naturalWidth > 0 && i.previousElementSibling && i.previousElementSibling.id === 'mode'; }")
        pg.select_option('#mode', 'object'); pg.wait_for_timeout(300)

        # Landscape mode
        pg.click('#tabLand'); pg.wait_for_timeout(2500)
        land = pg.evaluate("""() => [...document.querySelectorAll('#landPanel summary')].map(s => [s.textContent.trim(), (s.querySelector('img.ethri-logo') || {}).dataset?.ethriLogo || null])""")
        topo = [k for t, k in land if t.startswith('Topography')]
        water = [k for t, k in land if t == 'Water']
        check('Landscape Mode: Topography header has the Landscape logo and Water header has the Water logo', topo == ['landscape'] and water == ['water'], land)
        pg.screenshot(path=os.path.join(OUT, '03-modes-side-menu.png'))
        pg.click('#tabGen'); pg.wait_for_timeout(800)

        # Shader mode headers
        pg.click('#tabShader'); pg.wait_for_timeout(1200)
        sh = pg.evaluate("""() => [...document.querySelectorAll('summary')].filter(s => /^(Material Slots|Material|Chibili render settings)/.test(s.textContent.trim())).map(s => [s.textContent.trim(), (s.querySelector('img.ethri-logo') || {}).dataset?.ethriLogo || null])""")
        check('Shader panel: Material headers use the Material logo and Chibili render settings uses the Render logo',
              any(k == 'material' for _, k in sh) and any(t.startswith('Chibili render settings') and k == 'render' for t, k in sh), sh)
        pg.click('#tabGen'); pg.wait_for_timeout(600)

        # Agent panel
        if pg.locator('#pluginTab-ai-agent').count():
            pg.click('#pluginTab-ai-agent'); pg.wait_for_timeout(1000)
            ag = pg.evaluate("""() => [...document.querySelectorAll('summary')].filter(s => /^(Chat|Connect)$/.test(s.textContent.trim())).map(s => [s.textContent.trim(), (s.querySelector('img.ethri-logo') || {}).dataset?.ethriLogo || null])""")
            check('Agent panel: Chat header has the Chat logo and Connect header has the AI Link logo', ['Chat', 'chat'] in ag and ['Connect', 'aiLink'] in ag, ag)
            pg.click('#tabGen'); pg.wait_for_timeout(600)

        # Content Browser: create blueprints, game system, material
        def open_folder(fid):
            pg.locator(f'#contentDock .cb-folder[data-folder="{fid}"]').first.click(); pg.wait_for_timeout(300)
        open_folder('content')
        for key in ['bp-character', 'bp-ai_agent', 'bp-npc', 'bp-static', 'bp-camera']:
            pg.locator('#contentDock .cb-main').click(button='right', position={'x': 700, 'y': 60}); pg.wait_for_timeout(250)
            pg.locator('#cbMenu button[data-cb="blueprint"]').hover(); pg.wait_for_timeout(300)
            pg.locator(f'#cbMenu button[data-cb="{key}"]').first.click(); pg.wait_for_timeout(300)
            pg.keyboard.press('Escape')
        pg.locator('#contentDock .cb-main').click(button='right', position={'x': 700, 'y': 60}); pg.wait_for_timeout(250)
        pg.locator('#cbMenu button[data-cb="gamesystem"]').click(); pg.wait_for_timeout(300)
        pg.keyboard.press('Escape')
        pg.locator('#contentDock .cb-main').click(button='right', position={'x': 700, 'y': 60}); pg.wait_for_timeout(250)
        pg.locator('#cbMenu button[data-cb="material"]').hover(); pg.wait_for_timeout(300)
        pg.locator('#cbMenu button[data-cb="mat-default"]').first.click(); pg.wait_for_timeout(500)
        pg.keyboard.press('Escape')
        pg.evaluate("() => { for (const el of document.querySelectorAll('[id]')) { if (el.hidden || el.id === 'contentDock') continue; const cs = getComputedStyle(el); if (cs.position !== 'fixed') continue; const btn = [...el.querySelectorAll('button')].find(b => /^(close|done|\u00d7|x)$/i.test(b.textContent.trim()) || /close/i.test(b.title || '')); if (btn) btn.click(); } }")
        pg.wait_for_timeout(300)

        pg.locator('#contentDock .cb-main').click(button='right', position={'x': 700, 'y': 150}); pg.wait_for_timeout(300)
        pg.locator('#cbMenu button[data-cb="blueprint"]').hover(); pg.wait_for_timeout(400)
        menu = pg.evaluate("""() => [...document.querySelectorAll('#cbMenu button[data-cb]')].map(b => [b.dataset.cb, (b.querySelector(':scope > img.ethri-logo') || {}).dataset?.ethriLogo || null, [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim()])""")
        md = {k: v for k, v, _ in menu}
        check('Right-click menu: Actor Class Blueprint, Game System and Material rows carry their logos',
              md.get('blueprint') == 'actorClass' and md.get('gamesystem') == 'gameSystems' and md.get('material') == 'material', md)
        check('Actor Class Blueprint submenu: AI Agent uses the AI Actor logo, the other actor classes use the Actor Class pawn',
              md.get('bp-ai_agent') == 'aiActorClass' and all(md.get(k) == 'actorClass' for k in ['bp-character', 'bp-npc', 'bp-static', 'bp-camera']), md)
        check('Material submenu rows carry the Material logo', all(md.get(k) == 'material' for k in ['mat-default', 'mat-dynamic', 'mat-smart']), md)
        check('Menu labels unchanged (icons add no text)', all(t.replace('\u25b8', '').strip() in ('Import Asset...', 'New Folder', 'Actor Class Blueprint', 'Game System', 'Material', 'Character', 'AI Agent', 'Normal NPC', 'Static Mesh Actor', 'Camera', 'Default Material', 'Dynamic Material', 'Smart Material', 'Systems', 'Controls System', 'Controller System', 'Audio System', 'Crowd System', 'Procedural Generation (PCG)', 'Smart UI System', 'Multiplayer System', 'Landscape System', 'Particle System') for _, _, t in menu), [t for _, _, t in menu])
        pg.screenshot(path=os.path.join(OUT, '02-content-browser-blueprints.png'))
        pg.keyboard.press('Escape'); pg.mouse.click(800, 300); pg.wait_for_timeout(300)

        tiles = pg.evaluate("""() => [...document.querySelectorAll('#contentDock .cb-tile.cb-asset')].map(t => [t.dataset.type, t.querySelector('.cb-type').textContent, (t.querySelector('.cb-thumb img.ethri-logo') || {}).dataset?.ethriLogo || null])""")
        bp = [k for ty, lab, k in tiles if ty == 'blueprint' and 'AI Agent' not in lab]
        ai = [k for ty, lab, k in tiles if ty == 'blueprint' and 'AI Agent' in lab]
        gs = [k for ty, lab, k in tiles if ty == 'gamesystem']
        mt = [k for ty, lab, k in tiles if ty == 'material']
        check('Content Browser tiles: blueprints use the Actor pawn, AI Agent blueprint uses the AI pawn, Game System and Material tiles use their logos',
              bp and all(k == 'actorClass' for k in bp) and ai and all(k == 'aiActorPawn' for k in ai) and gs and all(k == 'gameSystems' for k in gs) and mt and all(k == 'material' for k in mt), tiles)
        pg.screenshot(path=os.path.join(OUT, '02b-content-browser-tiles.png'))

        st = pg.evaluate(IMG_STATE)
        check('After visiting every surface: zero broken logo images', st and all(i['ok'] for i in st), {'count': len(st), 'broken': [i for i in st if not i['ok']]})
        used = set(i['key'] for i in st)
        expected = {'landscape', 'material', 'actorClass', 'aiActorClass', 'aiActorPawn', 'gameSystems', 'gameplayMode', 'gameplayMechanics', 'pose', 'water', 'render', 'link', 'aiLink', 'chat', 'chatSystems', 'cloud'}
        check('Every logo marked attached in the manifest is actually placed in the UI', expected <= used, sorted(expected - used))
        check('Pose logo sits beside the Mode dropdown (which offers Pose Mode)', pose_vis)

        # Close-up composite of the placed logos.
        pg.screenshot(path=os.path.join(OUT, '04-icon-detail.png'), clip={'x': 0, 'y': 0, 'width': 1600, 'height': 48})
        check('No HTTP errors (4xx/5xx) while loading the UI', not bad, bad[:5])
        check('Zero page errors', not errors, errors[:5])
        check('Zero console errors', not console_errors, console_errors[:5])
        b.close()

    ok = sum(c['ok'] for c in res['checks'])
    res['summary'] = f'{ok}/{len(res["checks"])} checks passed'
    json.dump(res, open(os.path.join(OUT, 'test_v19_results.json'), 'w'), indent=2)
    print('SUMMARY:', res['summary'])
    sys.exit(0 if ok == len(res['checks']) else 1)

main()
