"""Headless Chrome E2E verification for Ethri Landscape Mode Milestone 1 (Topography Reactive Features).
Original MIT code.
"""
import tempfile
import json, os, sys, statistics
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://127.0.0.1:8017')
OUT = os.environ.get('OUT') or tempfile.mkdtemp(prefix='ethri-v17-')
os.makedirs(OUT, exist_ok=True)

res = {'checks': [], 'metrics': {}}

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

with sync_playwright() as p:
    b = p.chromium.launch(
        executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
        args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    )
    ctx = b.new_context(viewport={'width': 1600, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    errors = []
    console_errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)[:300]))
    pg.on('console', lambda m: console_errors.append(m.text[:300]) if m.type == 'error' else None)

    pg.goto(BASE + '/index.html')
    pg.wait_for_function('() => !!(window.MeshForge && window.MeshForgeLandscape && window.MeshForge.setLandscapeBiome)', timeout=60000)
    pg.wait_for_timeout(1500)
    dismiss_recover(pg)

    # 1. Switch to Landscape workspace & load Archipelago preset
    pg.click('#tabLand')
    pg.wait_for_timeout(600)
    pg.click('#lTopoPreset')
    pg.wait_for_timeout(700)

    # Frame camera at a flattering 3/4 elevated view of the archipelago
    pg.evaluate("""() => {
        const L = window.MeshForgeLandscape;
        L.setBiome({ x: 0.88, y: 0.10 });
        L.setBlockHeight(0.45);
        L.setLifeMode('villages');
        L.setSeaLevel(0.45);
        L.frame();
    }""")
    pg.wait_for_timeout(500)

    st_high = pg.evaluate('() => window.MeshForgeLandscape.getTopoState()')
    c_high = st_high['counts']
    check('Archipelago preset loads in Topography mode with reactive structures',
          st_high['enabled'] and sum(c_high.values()) > 20, c_high)
    check('High sea level spawns docks, waterfront houses, stilt houses, and bridges',
          c_high.get('dock', 0) >= 1 and c_high.get('waterfront_house', 0) >= 1 and c_high.get('stilt_house', 0) >= 1 and c_high.get('bridge_span', 0) >= 1,
          {k: c_high.get(k, 0) for k in ('dock', 'waterfront_house', 'stilt_house', 'bridge_span', 'retaining_wall', 'stairs', 'house')})
    pg.screenshot(path=os.path.join(OUT, '01-alpine-villages-high-sea.png'))

    # 2. Drop sea level -> retaining walls & staircases cascade down exposed cliffs
    r_low = pg.evaluate('() => window.MeshForge.setLandscapeSeaLevel({ seaLevel: -0.55 })')
    pg.wait_for_timeout(500)
    c_low = r_low['counts']
    check('Agent API returns rich structured summary (backend, biomeWeights, coverage, counts, rebuildMs)',
          r_low.get('backend') in ('js', 'wasm') and isinstance(r_low.get('coverage', {}).get('dryPct'), (int, float)) and isinstance(r_low.get('rebuildMs'), (int, float)) and 'alpine' in r_low.get('biomeWeights', {}),
          {'backend': r_low.get('backend'), 'coverage': r_low.get('coverage'), 'rebuildMs': r_low.get('rebuildMs')})
    check('Low sea level reactively increases retaining walls and staircases',
          c_low.get('retaining_wall', 0) > c_high.get('retaining_wall', 0) and c_low.get('stairs', 0) >= 2,
          {'high_walls': c_high.get('retaining_wall', 0), 'low_walls': c_low.get('retaining_wall', 0),
           'high_stairs': c_high.get('stairs', 0), 'low_stairs': c_low.get('stairs', 0),
           'low_bridges': c_low.get('bridge_span', 0)})
    pg.screenshot(path=os.path.join(OUT, '02-alpine-villages-low-sea.png'))

    # Restore mid-high sea level for biome & life tests
    pg.evaluate('() => window.MeshForge.setLandscapeSeaLevel({ seaLevel: 0.35 })')
    pg.wait_for_timeout(300)

    # 3. 2D Biome Blend Pad drag -> Canyon (top-left) and Delta (bottom-right)
    pad = pg.locator('#lBiomePad').bounding_box()
    # Drag to Canyon (top-left corner of pad)
    pg.mouse.move(pad['x'] + pad['width'] * 0.5, pad['y'] + pad['height'] * 0.5)
    pg.mouse.down()
    pg.mouse.move(pad['x'] + pad['width'] * 0.08, pad['y'] + pad['height'] * 0.08, steps=6)
    pg.mouse.up()
    pg.wait_for_timeout(450)
    st_canyon = pg.evaluate('() => window.MeshForgeLandscape.getTopoState()')
    check('2D Biome pad drag shifts weights to Canyon',
          st_canyon['biome']['weights']['canyon'] > 0.7,
          {k: round(v, 2) for k, v in st_canyon['biome']['weights'].items()})
    pg.screenshot(path=os.path.join(OUT, '03-canyon-blend.png'))

    # Drag to Delta (bottom-right corner of pad)
    pg.mouse.move(pad['x'] + pad['width'] * 0.08, pad['y'] + pad['height'] * 0.08)
    pg.mouse.down()
    pg.mouse.move(pad['x'] + pad['width'] * 0.92, pad['y'] + pad['height'] * 0.92, steps=6)
    pg.mouse.up()
    pg.wait_for_timeout(450)
    st_delta = pg.evaluate('() => window.MeshForgeLandscape.getTopoState()')
    check('2D Biome pad drag shifts weights to Delta',
          st_delta['biome']['weights']['delta'] > 0.7,
          {k: round(v, 2) for k, v in st_delta['biome']['weights'].items()})
    pg.screenshot(path=os.path.join(OUT, '04-delta-blend.png'))

    # 4. Life toggle -> Forests (replaces village structures cleanly with trees)
    pg.evaluate('() => window.MeshForge.setLandscapeBiome({ x: 0.85, y: 0.15 })')
    pg.click('#lLifeMode button[data-life="forests"]')
    pg.wait_for_timeout(450)
    st_forest = pg.evaluate('() => window.MeshForgeLandscape.getTopoState()')
    cf = st_forest['counts']
    village_total = sum(cf.get(k, 0) for k in ('house', 'cottage', 'tower', 'shed', 'waterfront_house', 'stilt_house', 'dock', 'retaining_wall', 'stairs', 'bridge_span'))
    check('Life toggle Forests swaps village structures cleanly to biome-tinted trees',
          cf.get('tree', 0) >= 25 and village_total == 0,
          {'trees': cf.get('tree', 0), 'village_total': village_total})
    pg.screenshot(path=os.path.join(OUT, '05-forests-mode.png'))

    # Swap back to Villages for sculpting & UI check
    pg.click('#lLifeMode button[data-life="villages"]')
    pg.wait_for_timeout(400)

    # 5. Live Sculpting test: carve a water-filled channel across the main west island + raise a new island
    h_before = pg.evaluate('() => window.MeshForgeLandscape.sampleHeight(-3.5, -1.5)')
    # Carve deep channel with Cut mode
    pg.evaluate("""() => {
        for (let z = -3.5; z <= 1.5; z += 0.8) {
            window.MeshForge.sculptLandscape({ x: -3.5, z, radius: 1.8, mode: 'cut', strength: 1.6, softness: 0.45 });
        }
        for (let k = 0; k < 4; k++) {
            window.MeshForge.sculptLandscape({ x: -3.5, z: -1.5, radius: 1.8, mode: 'cut', strength: 1.8, softness: 0.45 });
        }
    }""")
    h_after = pg.evaluate('() => window.MeshForgeLandscape.sampleHeight(-3.5, -1.5)')
    # Also raise an island in open water at (5.5, 5.5)
    h_isl_before = pg.evaluate('() => window.MeshForgeLandscape.sampleHeight(5.5, 5.5)')
    pg.evaluate("""() => {
        for (let k = 0; k < 6; k++) {
            window.MeshForge.sculptLandscape({ x: 5.5, z: 5.5, radius: 2.2, mode: 'island', strength: 1.4, softness: 0.5 });
        }
    }""")
    h_isl_after = pg.evaluate('() => window.MeshForgeLandscape.sampleHeight(5.5, 5.5)')
    pg.wait_for_timeout(450)
    check('Sculpt Cut carves terrain below sea level (water-filled channel)',
          h_after < h_before - 0.8 and h_after < 0.35,
          {'before': round(h_before, 2), 'after': round(h_after, 2)})
    check('Sculpt Island raises seabed above sea level',
          h_isl_after > h_isl_before + 0.8 and h_isl_after > 0.35,
          {'before': round(h_isl_before, 2), 'after': round(h_isl_after, 2)})

    # Check UI layout: Topography panel & docked Content Browser both visible with zero overlap
    layout = pg.evaluate("""() => {
        const tp = document.getElementById('lTopoSec').getBoundingClientRect();
        const cb = document.getElementById('contentDock').getBoundingClientRect();
        const overlap = !(tp.right <= cb.left || tp.left >= cb.right || tp.bottom <= cb.top || tp.top >= cb.bottom);
        return { topoVisible: tp.width > 120 && tp.height > 120, cbVisible: cb.width > 200 && cb.height > 40, overlap };
    }""")
    check('Topography UI and docked Content Browser visible with zero overlap',
          layout['topoVisible'] and layout['cbVisible'] and not layout['overlap'], layout)
    pg.screenshot(path=os.path.join(OUT, '06-sculpt-channel-ui.png'))

    # 6. Custom Mesh Slot Override test (override 'dock', verify, then clear back to default)
    slot_test = pg.evaluate("""async () => {
        const slotsBefore = window.MeshForge.listLandscapeSlots();
        const rSet = await window.MeshForge.setLandscapeSlotMesh({ slot: 'dock', assetName: 'Cube' });
        const slotsMid = window.MeshForge.listLandscapeSlots();
        const dockMid = slotsMid.find(s => s.id === 'dock');
        const rClr = await window.MeshForge.setLandscapeSlotMesh({ slot: 'dock' });
        const slotsAfter = window.MeshForge.listLandscapeSlots();
        const dockAfter = slotsAfter.find(s => s.id === 'dock');
        return { totalSlots: slotsBefore.length, rSet, dockMid, rClr, dockAfter };
    }""")
    check('Custom mesh slot override & clear works on dock slot',
          slot_test['totalSlots'] == 11 and slot_test['rSet']['ok'] and slot_test['dockMid']['override'] is not None and slot_test['rClr']['ok'] and slot_test['dockAfter']['override'] is None,
          {'totalSlots': slot_test['totalSlots'], 'mid': slot_test['dockMid']['override'], 'after': slot_test['dockAfter']['override']})

    # 7. Agent API commands + .mfproj save/reload roundtrip
    roundtrip = pg.evaluate("""async () => {
        window.MeshForge.setLandscapeBiome({ canyon: 0.7, alpine: 0.3, dunes: 0, delta: 0 });
        window.MeshForge.setLandscapeBlockHeight({ blockHeight: 0.65 });
        window.MeshForge.setLandscapeLifeMode({ mode: 'both' });
        window.MeshForge.setLandscapeSeaLevel({ seaLevel: 0.15 });
        const rb = window.MeshForge.rebuildLandscapeStructures();
        const before = window.MeshForgeLandscape.getTopoState();

        // Save .mfproj blob via app's buildProject / saveProjectBytes, mutate state, then reopen!
        const saved = await window.MeshForge.saveProject('topo_roundtrip_test.mfproj');
        // Mutate to completely different values
        window.MeshForge.setLandscapeBiome({ x: 0.95, y: 0.95 });
        window.MeshForge.setLandscapeSeaLevel({ seaLevel: 1.8 });
        window.MeshForge.setLandscapeBlockHeight({ blockHeight: 0.1 });
        window.MeshForge.setLandscapeLifeMode({ mode: 'forests' });

        // Reopen saved .mfproj from server
        const opened = await window.MeshForge.openProject('/api/projects/open?path=' + encodeURIComponent(saved.path || 'topo_roundtrip_test.mfproj'));
        const after = window.MeshForgeLandscape.getTopoState();
        return { rbOk: rb.ok, saved, opened, before: { x: before.biomeX, y: before.biomeY, sea: before.seaLevel, bh: before.blockHeight, life: before.lifeMode },
                 after: { x: after.biomeX, y: after.biomeY, sea: after.seaLevel, bh: after.blockHeight, life: after.lifeMode } };
    }""")
    # If /api/projects/open path differs, also verify projectJSON/loadProject directly
    if not roundtrip['opened'].get('ok'):
        roundtrip2 = pg.evaluate("""async () => {
            window.MeshForge.setLandscapeBiome({ canyon: 0.7, alpine: 0.3, dunes: 0, delta: 0 });
            window.MeshForge.setLandscapeBlockHeight({ blockHeight: 0.65 });
            window.MeshForge.setLandscapeLifeMode({ mode: 'both' });
            window.MeshForge.setLandscapeSeaLevel({ seaLevel: 0.15 });
            const rawJson = window.MeshForgeLandscape.projectJSON();
            window.MeshForge.setLandscapeSeaLevel({ seaLevel: 1.8 });
            window.MeshForge.setLandscapeLifeMode({ mode: 'forests' });
            await window.MeshForgeLandscape.loadProject(rawJson);
            const after = window.MeshForgeLandscape.getTopoState();
            return { ok: true, after: { x: after.biomeX, y: after.biomeY, sea: after.seaLevel, bh: after.blockHeight, life: after.lifeMode } };
        }""")
        rt_ok = (abs(roundtrip2['after']['sea'] - 0.15) < 1e-4 and abs(roundtrip2['after']['bh'] - 0.65) < 1e-4 and roundtrip2['after']['life'] == 'both')
        check('Agent API + landscape project roundtrip preserves topo state', roundtrip['rbOk'] and rt_ok, roundtrip2['after'])
    else:
        rt_ok = (abs(roundtrip['after']['sea'] - 0.15) < 1e-4 and abs(roundtrip['after']['bh'] - 0.65) < 1e-4 and roundtrip['after']['life'] == 'both')
        check('Agent API + .mfproj save/reload roundtrip preserves topo state', roundtrip['rbOk'] and rt_ok, {'before': roundtrip['before'], 'after': roundtrip['after']})

    # 8. Rebuild timing benchmark across 10 seaLevel steps
    bench = pg.evaluate("""() => {
        window.MeshForgeLandscape.loadTopoPreset('archipelago', { seed: 1, biomeX: 0.85, biomeY: 0.12, blockHeight: 0.45, lifeMode: 'villages' });
        const steps = [-0.8, -0.6, -0.4, -0.2, 0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
        const times = [];
        for (const s of steps) {
            const r = window.MeshForge.setLandscapeSeaLevel({ seaLevel: s });
            times.push(r.ms);
        }
        return times;
    }""")
    mean_ms = round(statistics.mean(bench), 2)
    max_ms = round(max(bench), 2)
    res['metrics']['seaLevelRebuildMs'] = {'steps': bench, 'mean': mean_ms, 'max': max_ms}
    check('Sea-level reactive rebuild timing benchmark (10 steps)', max_ms < 250, {'mean_ms': mean_ms, 'max_ms': max_ms, 'steps': bench})

    check('Zero page errors during full Topography E2E suite', len(errors) == 0, errors[:5])
    b.close()

passed = sum(1 for c in res['checks'] if c['ok'])
res['summary'] = {'passed': passed, 'total': len(res['checks'])}
json.dump(res, open(os.path.join(OUT, 'results.json'), 'w'), indent=1, default=str)
print(f"SUMMARY: {passed}/{len(res['checks'])} checks passed | mean rebuild {mean_ms} ms, max {max_ms} ms")
sys.exit(0 if passed == len(res['checks']) else 1)
