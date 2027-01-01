"""Headless Chrome E2E verification for Ethri Real-World Geo Blockout (Landscape Mode) and the Blockout library.
Original MIT code. Uses the built-in offline London preset, so no network and no AI calls are needed.
"""
import tempfile
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://127.0.0.1:8047')
OUT = os.environ.get('OUT') or tempfile.mkdtemp(prefix='ethri-v21-')
os.makedirs(OUT, exist_ok=True)
res = {'checks': []}

def check(name, ok, detail=None):
    res['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS' if ok else 'FAIL') + ': ' + name + ('' if detail is None else f' -> {detail}'))

def dismiss_recover(pg):
    pg.evaluate("""() => {
        for (const b of document.querySelectorAll('button')) {
            if (/discard|start fresh|close|not now/i.test(b.textContent || '') && b.offsetParent) b.click();
        }
    }""")
    pg.wait_for_timeout(250)

BLOCKOUT = ['Blockout Box', 'Blockout Cylinder', 'Blockout Ramp / Wedge', 'Blockout Stairs', 'Blockout Archway',
            'Arch Bridge Span', 'Bridge Pier', 'Tube Tunnel Segment', 'Tube Station Shaft',
            'Building Block (Flat)', 'Building Block (Gabled)', 'Road Segment']
FAKE_KEY = 'TESTKEY_not_a_real_key_1234567890'

with sync_playwright() as p:
    b = p.chromium.launch(
        executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
        args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    )
    ctx = b.new_context(viewport={'width': 1600, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    errors, console_errors, requests = [], [], []
    pg.on('pageerror', lambda e: errors.append(str(e)[:300]))
    pg.on('console', lambda m: console_errors.append(m.text[:300]) if m.type == 'error' else None)
    pg.on('request', lambda r: requests.append(r.url + ' ' + (r.post_data or '')))

    pg.goto(BASE + '/index.html')
    pg.wait_for_function('() => !!(window.MeshForge && window.MeshForgeLandscape && window.MeshForge.generateGeoBlockout && window.MeshForge.contentBrowser)', timeout=60000)
    pg.wait_for_timeout(1500)
    dismiss_recover(pg)

    # 1. Blockout library preloaded in Beginner content
    cb = pg.evaluate('() => window.MeshForge.contentBrowser.state()')
    beg = [i for i in cb['items'] if i['folder'] == 'beginner']
    names = [i['name'] for i in beg]
    missing = [n for n in BLOCKOUT if n not in names]
    check('Blockout library (12 pieces) is preloaded by default in Beginner content', not missing and 'Cube' in names, {'missing': missing, 'beginner_count': len(names)})
    thumbs = pg.evaluate("""() => {
        window.MeshForge.contentBrowser.openFolder('beginner');
        return null; }""")
    pg.wait_for_timeout(500)
    thumb_info = pg.evaluate("""() => [...document.querySelectorAll('#contentDock .cb-tile.cb-asset')].map(t => ({name: t.querySelector('.cb-name').textContent, img: (t.querySelector('.cb-thumb').style.backgroundImage || '').startsWith('url("data:image') || (t.querySelector('.cb-thumb').style.backgroundImage || '').startsWith('url(data:image')}))""")
    blk_thumbs = [t for t in thumb_info if t['name'] in BLOCKOUT]
    check('Blockout tiles are visible in Beginner content with shape thumbnails', len(blk_thumbs) == len(BLOCKOUT) and all(t['img'] for t in blk_thumbs), {'tiles': len(blk_thumbs), 'with_thumb': sum(t['img'] for t in blk_thumbs)})
    pg.screenshot(path=os.path.join(OUT, 'geo_blockout_library_beginner_content.png'))

    # spawn blockout assets into the scene by double-click
    before = pg.evaluate('() => window.MeshForge.exportScene().objects.length')
    spawned = []
    for n in ['Arch Bridge Span', 'Tube Tunnel Segment', 'Blockout Stairs']:
        tile = pg.locator('#contentDock .cb-tile.cb-asset', has=pg.locator('.cb-name', has_text=n)).first
        tile.dblclick()
        pg.wait_for_timeout(700)
        spawned.append(n)
    scene = pg.evaluate('() => window.MeshForge.exportScene().objects.map(o => ({name: o.name, label: o.label}))')
    labels = json.dumps(scene)
    check('Double-clicking Blockout assets places them into the scene', len(scene) >= before + 3 and all(n in labels for n in spawned), {'before': before, 'after': len(scene)})
    pg.goto(BASE + '/index.html')
    pg.wait_for_function('() => !!(window.MeshForge && window.MeshForge.generateGeoBlockout && window.MeshForge.contentBrowser)', timeout=60000)
    pg.wait_for_timeout(1500)
    dismiss_recover(pg)

    # 2. Landscape Mode -> Geo Blockout panel
    pg.click('#tabLand')
    pg.wait_for_timeout(700)
    panel_ok = pg.evaluate("""() => {
        const s = document.querySelector('#landPanel #lGeoSec');
        const m = document.querySelector('#gMap');
        return { visible: !!(s && s.offsetParent), map: !!(m && m.offsetParent), presets: [...document.querySelectorAll('#gPreset option')].map(o => o.textContent), keyType: document.querySelector('#gKey')?.type };
    }""")
    check('Landscape Mode shows the Real-World Geo Blockout panel with the interactive mini-map', panel_ok['visible'] and panel_ok['map'], panel_ok)
    check('City presets include London Westminster, Canary Wharf, Guildford / Farnham and Manhattan', all(any(k in p for p in panel_ok['presets']) for k in ['Westminster', 'Canary Wharf', 'Guildford', 'Manhattan']), panel_ok['presets'])
    check('Google API key field is a masked password input', panel_ok['keyType'] == 'password', panel_ok['keyType'])

    pg.select_option('#gPreset', 'london-westminster')
    pg.wait_for_timeout(200)
    box0 = json.loads(pg.evaluate("() => document.querySelector('#gMap').dataset.box"))
    cfg0 = pg.evaluate('() => window.MeshForge.getGeoBlockoutConfig()')
    # drag the selection box
    mb = pg.locator('#gMap').bounding_box()
    sx = mb['width'] / 296
    cx = mb['x'] + box0['cx'] * sx
    cy = mb['y'] + box0['cy'] * sx
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 14, cy + 8, steps=6); pg.mouse.up()
    pg.wait_for_timeout(200)
    cfg1 = pg.evaluate('() => window.MeshForge.getGeoBlockoutConfig()')
    check('Dragging the mini-map selection box moves the selected area (lat/lon change)', abs(cfg1['lat'] - cfg0['lat']) > 1e-5 or abs(cfg1['lon'] - cfg0['lon']) > 1e-5, {'before': [cfg0['lat'], cfg0['lon']], 'after': [cfg1['lat'], cfg1['lon']]})
    bounds_txt = pg.evaluate("() => document.querySelector('#gBounds').textContent")
    check('Mini-map shows live lat/lon bounds', 'S ' in bounds_txt and 'E ' in bounds_txt, bounds_txt)
    pg.select_option('#gPreset', 'london-westminster')
    pg.wait_for_timeout(200)

    # 3. API key stays in localStorage only
    pg.fill('#gKey', FAKE_KEY)
    pg.dispatch_event('#gKey', 'change')
    pg.wait_for_timeout(200)
    stored = pg.evaluate("() => localStorage.getItem('ethri_google_geo_api_key')")
    check('Google API key is stored only in browser localStorage (ethri_google_geo_api_key)', stored == FAKE_KEY, 'stored' if stored else None)

    # 4. Generate London blockout (offline preset)
    r = pg.evaluate("async () => await window.MeshForge.generateGeoBlockout({ preset: 'london-westminster', source: 'offline', sizeM: 1100 })")
    pg.wait_for_timeout(800)
    check('London offline blockout generates with buildings, roads, water, arch bridges and tube tunnels', r.get('ok') and r['buildings'] >= 20 and r['roads'] >= 5 and r['water'] >= 1 and r['bridges'] >= 2 and r['tunnels'] >= 3, {k: r.get(k) for k in ['source', 'buildings', 'roads', 'water', 'parks', 'bridges', 'bridgeSpans', 'tunnels', 'stationShafts', 'tunnelDepthM', 'ms']})
    check('Generation reports the offline London source and default 18 m tunnel depth', r.get('source') == 'offline-london' and r.get('tunnelDepthM') == 18, {'source': r.get('source'), 'depth': r.get('tunnelDepthM')})
    insp = pg.evaluate('() => window.MeshForge.inspectGeoBlockout()')
    lc = insp['landscape']
    check('Geo terrain + semantic classes feed Landscape Mode (height map, river, parks, roads, urban)', lc['hasHeightmap'] and lc['size'] == 1100 and lc['classCounts']['water'] > 1000 and lc['classCounts']['roads'] > 100 and lc['classCounts']['parks'] > 100 and not lc['scatter'], lc)

    # bridges: open arches, multiple spans and piers
    brs = insp['bridges']
    check('Arch bridges have multiple spans, piers between spans and open-arch vault geometry', len(brs) >= 2 and all(x['spans'] == 5 and x['piers'] == x['spans'] + 1 and x['vaultTriangles'] > 200 and x['pierTriangles'] >= 12 * (x['spans'] + 1) and x['openArch'] for x in brs), [{k: x[k] for k in ['name', 'spans', 'piers', 'vaultTriangles', 'pierTriangles']} for x in brs])
    pg.evaluate('() => window.MeshForge.setGeoBlockoutConfig({ bridge: { archSpans: 7 } })')
    pg.wait_for_timeout(400)
    brs7 = pg.evaluate('() => window.MeshForge.inspectGeoBlockout().bridges')
    check('Changing Arch Spans to 7 rebuilds every bridge with 7 spans and 8 piers', all(x['spans'] == 7 and x['piers'] == 8 for x in brs7), [(x['name'], x['spans'], x['piers']) for x in brs7])
    pg.evaluate('() => window.MeshForge.setGeoBlockoutConfig({ bridge: { archSpans: 5 } })')
    pg.wait_for_timeout(400)

    # tunnels depth
    t18 = {t['name']: t for t in pg.evaluate('() => window.MeshForge.inspectGeoBlockout().tunnels') if not t['name'].endswith('bore') and t['name'] != 'Station Shafts'}
    rd = pg.evaluate("() => window.MeshForge.setGeoBlockoutConfig({ tunnel: { depthM: 28 } })")
    pg.wait_for_timeout(400)
    insp28 = pg.evaluate('() => window.MeshForge.inspectGeoBlockout()')
    t28 = {t['name']: t for t in insp28['tunnels'] if not t['name'].endswith('bore') and t['name'] != 'Station Shafts'}
    shifts = {n: round(t28[n]['yMid'] - t18[n]['yMid'], 3) for n in t18 if n in t28}
    check('Tunnel depth 18 m -> 28 m lowers every Tube tunnel by 10 m', insp28['tunnelDepthM'] == 28 and len(shifts) >= 3 and all(abs(v + 10) < 0.05 for v in shifts.values()), shifts)
    check('Tube tunnels sit below the terrain (negative Y) at the configured depth', all(t['yMax'] < 0 for t in t28.values()), {n: t['yMax'] for n, t in t28.items()})

    # screenshots: overview
    pg.evaluate('() => window.MeshForgeLandscape.frame()')
    pg.evaluate("() => window.MeshForge.setCamera({position:[560, 470, 700], target:[0, 0, 0]})")
    pg.wait_for_timeout(600)
    pg.screenshot(path=os.path.join(OUT, 'geo_london_overview.png'))

    # bridge close-up
    wb = [x for x in brs if 'Westminster' in x['name']] or brs
    wb = pg.evaluate('() => window.MeshForge.inspectGeoBlockout().bridges')
    w = ([x for x in wb if 'Westminster' in x['name']] or wb)[0]
    cx0, cz0 = w['centre']; dx, dz = w['dir']
    px, pz = -dz, dx
    pg.evaluate(f"() => window.MeshForge.setCamera({{position:[{cx0 + px * 105 + dx * 25}, 16, {cz0 + pz * 105 + dz * 25}], target:[{cx0}, 1.5, {cz0}]}})")
    pg.wait_for_timeout(600)
    pg.screenshot(path=os.path.join(OUT, 'geo_arch_bridge_closeup.png'))

    # cutaway
    c0 = pg.evaluate('() => window.MeshForge.inspectGeoBlockout().terrain')
    c1 = pg.evaluate('() => window.MeshForge.setGeoBlockoutCutaway(true)')
    pg.wait_for_timeout(300)
    ci = pg.evaluate('() => window.MeshForge.inspectGeoBlockout()')
    vis_tunnels = [t for t in ci['tunnels'] if t['visible']]
    check('Underground cutaway / X-ray makes terrain transparent while Tube tunnels stay visible', (not c0['transparent']) and ci['terrain']['transparent'] and ci['terrain']['opacity'] < 0.5 and len(vis_tunnels) >= 3 and pg.evaluate("() => document.querySelector('#gCut').checked"), {'before': c0, 'after': ci['terrain'], 'visible_tunnel_meshes': len(vis_tunnels)})
    pg.evaluate("() => window.MeshForge.setCamera({position:[520, 330, 640], target:[0, -12, 0]})")
    pg.wait_for_timeout(600)
    pg.screenshot(path=os.path.join(OUT, 'geo_underground_tunnels.png'))
    pg.evaluate("() => window.MeshForge.setCamera({position:[380, -70, 470], target:[0, -14, 0]})")
    pg.wait_for_timeout(600)
    pg.screenshot(path=os.path.join(OUT, 'geo_underground_tunnels_from_below.png'))
    pg.evaluate('() => window.MeshForge.setGeoBlockoutCutaway(false)')

    # layer toggle
    pg.evaluate("() => { const el = document.querySelector('#gLayers input[data-layer=buildings]'); el.checked = false; el.dispatchEvent(new Event('change')); }")
    pg.wait_for_timeout(200)
    bvis = pg.evaluate("() => window.MeshForgeLandscape.geo.built.layerGroups.buildings.visible")
    pg.evaluate("() => { const el = document.querySelector('#gLayers input[data-layer=buildings]'); el.checked = true; el.dispatchEvent(new Event('change')); }")
    check('Layer toggle hides and shows the Buildings layer', bvis is False and pg.evaluate("() => window.MeshForgeLandscape.geo.built.layerGroups.buildings.visible"), bvis)

    # 5. key isolation in project files
    pj = pg.evaluate('() => window.MeshForgeLandscape.projectJSON()')
    check('Landscape project JSON does not contain the Google API key', FAKE_KEY not in pj and 'ethri_google_geo_api_key' not in pj, None)
    cfg_json = pg.evaluate('() => JSON.stringify(window.MeshForge.getGeoBlockoutConfig())')
    check('Geo Blockout config exposed to agents does not contain the Google API key', FAKE_KEY not in cfg_json, None)
    sent = pg.evaluate('async () => await window.MeshForge.sendLandscapeToScene({})')
    pg.wait_for_timeout(1200)
    sc = pg.evaluate("""() => { const s = window.MeshForge.exportScene(); const names = []; return { json: JSON.stringify(s), names }; }""")
    print('sent', sent)
    names = pg.evaluate("""() => { const out = []; const m = window.__meshforge.model; if (m) m.traverse(o => out.push(o.name || '')); return out; }""")
    check('Sent scene contains the Geo Blockout group (buildings, bridges, tunnels) for Play Mode', 'Geo Blockout' in names and 'Arch Bridges' in names and 'Underground Tunnels' in names, sorted(set(n for n in names if n))[:40])

    proj = pg.evaluate("""async () => {
        const blob = await window.__meshforge.buildProject();
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { size: buf.length, text: bin };
    }""")
    check('Saved .mfproj project bytes do not contain the Google API key', proj['size'] > 100 and FAKE_KEY not in proj['text'] and FAKE_KEY not in __import__('base64').b64decode('').decode(), {'bytes': proj['size']})
    pg.click('#playBtn')
    pg.wait_for_timeout(1500)
    pg.wait_for_timeout(500)
    playing = pg.evaluate("() => document.body.classList.contains('playing') || !document.querySelector('#stopBtn')?.disabled")
    pg.click('#stopBtn')
    pg.wait_for_timeout(800)
    check('Play Mode starts and stops on the scene containing the geo blockout', bool(playing), {'playing': playing})


    # ---- v2: dense real OSM polygons, vector water/roads, game-scale chunked landscape ----
    pg.reload()
    pg.wait_for_function('() => !!(window.MeshForge && window.MeshForgeLandscape && window.MeshForge.generateGeoBlockout)', timeout=60000)
    pg.wait_for_timeout(1200)
    dismiss_recover(pg)
    pg.click('#tabLand', force=True)
    pg.wait_for_timeout(700)
    ui2 = pg.evaluate("""() => ({
        attrib: document.querySelector('#gAttrib')?.textContent || '',
        sourceDefault: window.MeshForge.getGeoBlockoutConfig().source,
        sourceLabel: document.querySelector('#gSource option[value=auto]')?.textContent || '',
        presets: [...document.querySelectorAll('#lSizePresets button')].map(b => b.textContent.trim()),
        sizeMax: document.querySelector('#lTerrain input[type=range]') ? [...document.querySelectorAll('#lTerrain input[type=range]')].map(i => i.max) : [],
    })""")
    check('Geo Blockout panel shows the OpenStreetMap attribution (ODbL)', 'OpenStreetMap contributors' in ui2['attrib'] and 'ODbL' in ui2['attrib'], ui2['attrib'])
    check('OpenStreetMap (Live) is the default geo source', ui2['sourceDefault'] == 'auto' and 'Live' in ui2['sourceLabel'], ui2)
    check('Landscape Mode offers game-scale world presets up to 4 km', any('4 km' in x for x in ui2['presets']) and any('2 km' in x for x in ui2['presets']) and '4000' in ui2['sizeMax'], ui2)

    dense = pg.evaluate("""async () => {
        const r = await window.MeshForge.generateGeoBlockout({ preset: 'london-westminster', source: 'offline', sizeM: 1200 });
        const g = window.MeshForgeLandscape.geo.built;
        const bs = g.buildings;
        const heights = new Set(bs.map(b => Math.round(b.height)));
        const water = g.layerGroups.water.children.find(m => m.name === 'River / Water');
        const roads = g.layerGroups.roads.children.find(m => m.name === 'Roads');
        const wp = water.geometry.attributes.position; let flat = true; const y0 = wp.getY(0);
        for (let i = 0; i < wp.count; i++) if (Math.abs(wp.getY(i) - y0) > 0.01) flat = false;
        const tunnelsVisible = g.layerGroups.tunnels.visible;
        const t = window.MeshForgeLandscape.terrain;
        return { r, footprints: g.layerGroups.buildings.userData.footprints, distinctHeights: heights.size,
                 nonRect: bs.filter(b => b.vertices !== 4).length, courtyards: bs.filter(b => b.holes > 0).length,
                 buildingMeshes: g.layerGroups.buildings.children.length,
                 waterVerts: wp.count, waterFlat: flat, waterTransparent: water.material.transparent, embankments: g.layerGroups.water.children.map(m => m.name),
                 roadVerts: roads.geometry.attributes.position.count, roadVector: !!roads.userData.vectorRoads, roadColours: !!roads.geometry.attributes.color,
                 tunnelsVisible, terrainChunks: t.children.length, bridges: g.bridges.map(b => b.name) };
    }""")
    pg.wait_for_timeout(800)
    check('London Westminster offline blockout uses the real OSM snapshot with >= 250 polygon buildings', dense['r'].get('buildings', 0) >= 250 and dense['r'].get('source') == 'offline-london', {'buildings': dense['r'].get('buildings'), 'source': dense['r'].get('source')})
    check('Building footprints are real varied polygons (many non-rectangular, courtyard holes) with varied real heights', dense['footprints']['nonRectangular'] >= 100 and dense['courtyards'] >= 5 and dense['distinctHeights'] >= 8, {'footprints': dense['footprints'], 'distinctHeights': dense['distinctHeights'], 'courtyards': dense['courtyards']})
    check('Buildings are merged into a handful of vertex-coloured meshes', dense['buildingMeshes'] <= 4, dense['buildingMeshes'])
    check('River / water is a crisp triangulated vector polygon mesh (flat, opaque when cutaway is off)', dense['waterFlat'] and dense['waterVerts'] >= 100 and not dense['waterTransparent'] and 'River Embankments' in dense['embankments'], {k: dense[k] for k in ['waterVerts', 'waterFlat', 'waterTransparent', 'embankments']})
    check('Roads are clean vector ribbon meshes with per-class colours', dense['roadVector'] and dense['roadColours'] and dense['roadVerts'] > 5000, {k: dense[k] for k in ['roadVector', 'roadColours', 'roadVerts']})
    check('Underground Tube tunnels are hidden (no bleed-through water) while cutaway is OFF', dense['tunnelsVisible'] is False, dense['tunnelsVisible'])
    check('Dual carriageways of Waterloo Bridge form one arch bridge', dense['bridges'].count('Waterloo Bridge') == 1 and 'Westminster Bridge' in dense['bridges'], dense['bridges'])

    live = pg.evaluate("""async () => {
        const r = await window.MeshForge.generateGeoBlockout({ preset: 'london-westminster', source: 'auto', sizeM: 1200 });
        return { source: r.source, buildings: r.buildings, notes: r.notes };
    }""")
    check('Default Auto source loads live OpenStreetMap (or falls back to the OSM snapshot when offline)', live['source'] in ('osm', 'offline-london-fallback') and live['buildings'] >= 250, live)

    scales = {}
    for size in (2000, 4000):
        pg.evaluate("() => window.MeshForge.clearGeoBlockout && window.MeshForge.clearGeoBlockout()")
        pg.click(f'#lSizePresets button[data-size="{size}"]', force=True)
        pg.wait_for_timeout(1500)
        scales[size] = pg.evaluate("""() => {
            const t = window.MeshForgeLandscape.terrain;
            const lods = t.children.map(c => c.levels ? c.levels.length : 0);
            const cs = window.MeshForgeLandscape.chunkStats ? window.MeshForgeLandscape.chunkStats() : null;
            return { size: window.MeshForgeLandscape.state.params.size, chunks: t.children.length, lodLevels: Math.min(...lods), far: window.MeshForge.getCamera().far, stats: cs, hud: document.querySelector('#vpInfo, #info')?.textContent || '' };
        }""")
    check('Game-scale Landscape Mode builds 2,000 m and 4,000 m worlds with multi-chunk LOD terrain (>= 16 chunks, 3 LOD levels)', all(scales[s]['size'] == s and scales[s]['chunks'] >= 16 and scales[s]['lodLevels'] == 3 for s in (2000, 4000)), scales)
    check('Camera far plane scales for game-size worlds (far >= 8000)', all(scales[s]['far'] >= 8000 for s in (2000, 4000)), {s: scales[s]['far'] for s in scales})

    pg.evaluate("() => window.MeshForge.sendLandscapeToScene({})")
    pg.wait_for_timeout(1500)
    ground = pg.evaluate("() => { const a = window.MeshForge.getGroundHeight(100, 100); const b = window.MeshForge.getGroundHeight(-900, 600); return [a, b]; }")
    pg.click('#playBtn')
    pg.wait_for_timeout(2000)
    playing4k = pg.evaluate("() => document.body.classList.contains('playing') || !document.querySelector('#stopBtn')?.disabled")
    pg.click('#stopBtn')
    pg.wait_for_timeout(800)
    check('Play Mode starts and stops on a 4 km chunked landscape with ground height sampling', bool(playing4k) and all(isinstance(v, (int, float)) for v in ground), {'playing': playing4k, 'ground': ground})

    check('No request URL carried the Google API key', not any(FAKE_KEY in u.split(' ')[0] for u in requests), None)

    check('Zero page errors', len(errors) == 0, errors[:5])
    webgl = [e for e in console_errors if 'webgl' in e.lower() or 'three' in e.lower()]
    check('Zero console / WebGL errors', len(console_errors) == 0, console_errors[:5])
    b.close()

passed = sum(c['ok'] for c in res['checks'])
print(f"{passed}/{len(res['checks'])} checks passed")
json.dump(res, open(os.path.join(OUT, 'test_v21_results.json'), 'w'), indent=1)
sys.exit(0 if passed == len(res['checks']) else 1)
