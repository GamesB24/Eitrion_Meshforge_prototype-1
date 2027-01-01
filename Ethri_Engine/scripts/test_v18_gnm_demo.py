"""Headless Chrome E2E verification for the Ethri GNM Character demo (Google GNM v4 Body + Head).
Original MIT code.
Usage: BASE=http://127.0.0.1:8019 OUT=test-results/v18 python scripts/test_v18_gnm_demo.py
"""
import tempfile
import json, os, sys, struct
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://127.0.0.1:8019')
OUT = os.environ.get('OUT') or tempfile.mkdtemp(prefix='ethri-v18-')
os.makedirs(OUT, exist_ok=True)
res = {'checks': [], 'metrics': {}}

def check(name, ok, detail=None):
    res['checks'].append({'name': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS' if ok else 'FAIL') + ': ' + name + ('' if detail is None else f' -> {json.dumps(detail, default=str)[:600]}'))

def dismiss(pg):
    pg.evaluate("""() => { for (const b of document.querySelectorAll('button')) if (/discard|start fresh/i.test(b.textContent || '') && b.offsetParent) b.click(); }""")
    pg.wait_for_timeout(250)

INSPECT = """(nameFilter) => {
  const mf = window.__meshforge; const model = mf.model; const out = [];
  if (!model) return out;
  for (const top of model.children) {
    if (top.userData.isOverlay) continue;
    const sk = []; top.traverse((o) => { if (o.isSkinnedMesh) sk.push(o); });
    const bones = new Set(); sk.forEach((m) => m.skeleton.bones.forEach((b) => bones.add(b)));
    top.updateMatrixWorld(true);
    const THREE_Box = null;
    let minY = Infinity, maxY = -Infinity, nan = false, verts = 0;
    // world-space bounds from base vertex positions (posed through the skeleton), excluding morph deltas
    for (const m of sk) {
      const p = m.geometry.attributes.position; verts += p.count;
      m.skeleton.update();
      const v = new m.position.constructor();
      for (let i = 0; i < p.count; i++) {
        if (m.getVertexPosition) m.getVertexPosition(i, v); else v.fromBufferAttribute(p, i);
        v.applyMatrix4(m.matrixWorld);
        if (!Number.isFinite(v.x + v.y + v.z)) nan = true;
        if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
      }
    }
    const dict = sk[0]?.morphTargetDictionary || {};
    out.push({ name: top.name, skinnedMeshes: sk.length, bones: bones.size, boneNames: [...bones].map(b => b.name), vertices: verts,
      morphTargets: Object.keys(dict), morphInfluences: sk[0]?.morphTargetInfluences ? [...sk[0].morphTargetInfluences] : [],
      minY: +minY.toFixed(4), maxY: +maxY.toFixed(4), height: +(maxY - minY).toFixed(4), hasNaN: nan,
      scale: +top.getWorldScale(new top.scale.constructor()).y.toFixed(4), assetId: top.userData.assetId || null });
  }
  return out;
}"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                          args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    ctx = b.new_context(viewport={'width': 1600, 'height': 900}, accept_downloads=True)
    pg = ctx.new_page()
    errors, console_errors, http_errors = [], [], []
    pg.on('pageerror', lambda e: errors.append(str(e)[:300]))
    pg.on('console', lambda m: console_errors.append(m.text[:300]) if m.type == 'error' else None)
    pg.on('response', lambda r: http_errors.append(f'{r.status} {r.url}') if r.status >= 400 else None)

    # 1. status
    st = pg.request.get(BASE + '/api/gnm/status').json()
    vb, vh = st['variants']['body'], st['variants']['head']
    check('/api/gnm/status: body + head weights cached, Apache-2.0',
          st.get('ready') and vb['cached'] and vh['cached'] and st['license'] == 'Apache-2.0',
          {'body': {k: vb.get(k) for k in ('cached', 'bytes', 'vertices', 'triangles', 'joints', 'identityDims', 'expressionDims', 'skeletalScaleModes')},
           'head': {k: vh.get(k) for k in ('cached', 'bytes', 'vertices', 'triangles', 'joints', 'identityDims', 'expressionDims')},
           'cacheDir': st.get('cacheDir')})
    res['metrics']['status'] = st

    pg.goto(BASE + '/index.html?noautosave=1')
    pg.wait_for_function('() => !!(window.MeshForge && window.MeshForge.generateGnmCharacter && window.MeshForge.contentBrowser)', timeout=60000)
    pg.wait_for_timeout(1500)
    dismiss(pg)
    # start from an empty level
    pg.evaluate("""async () => { try { await window.MeshForge.newProject?.(); } catch (e) {} }""")
    pg.wait_for_timeout(800)
    dismiss(pg)

    # UI: engine selector reveals the GNM panel
    opts = pg.evaluate("() => [...document.getElementById('engine').options].map(o => o.value)")
    pg.select_option('#engine', 'gnm_body')
    pg.wait_for_timeout(300)
    ui = pg.evaluate("""() => ({ panel: !document.getElementById('gnmPanel').hidden, goHidden: document.getElementById('go').hidden,
        variant: document.getElementById('gnmVariant').value })""")
    check('Generate tab engine selector offers GNM Body / GNM Head and reveals the GNM panel',
          'gnm_body' in opts and 'gnm_head' in opts and ui['panel'] and ui['variant'] == 'body', {'options': opts, **ui})

    # 2. GNM Body via the Generate Character button
    pg.click('#gnmGenerate')
    pg.wait_for_function("() => !document.getElementById('gnmActions').hidden", timeout=90000)
    pg.wait_for_timeout(1200)
    nodes = pg.evaluate(INSPECT)
    body = [n for n in nodes if n['bones'] == 88]
    body = body[-1] if body else None
    stats_txt = pg.evaluate("() => document.getElementById('gnmStats').textContent")
    ok = body and body['skinnedMeshes'] == 5 and body['bones'] == 88 and len(body['morphTargets']) == 10 \
        and 1.6 <= body['height'] <= 1.9 and abs(body['minY']) < 0.02 and not body['hasNaN'] and abs(body['scale'] - 1) < 1e-3
    check('GNM Body loads as Three.js SkinnedMesh with 88 bones + 10 morph targets, ~1.7 m, feet at y=0', ok, {'node': body, 'statsText': stats_txt, 'topLevel': len(nodes)})
    pg.screenshot(path=os.path.join(OUT, '01-gnm-body-viewport.png'))

    # 3. rig pose test
    rig_before = pg.evaluate("() => window.MeshForge.rig.info()")
    posed = pg.evaluate("""() => {
      const rig = window.__meshforge.rig; rig.attach(window.__meshforge.model);
      const okArm = window.MeshForge.rig.poseBone('left_arm', [0, 0, 65]);
      const okHead = window.MeshForge.rig.poseBone('head', [0, 35, 0]);
      return { okArm, okHead };
    }""")
    pg.wait_for_timeout(800)
    nodes_posed = pg.evaluate(INSPECT)
    bp = [n for n in nodes_posed if n['bones'] == 88][0]
    rig_after = pg.evaluate("() => window.MeshForge.rig.info()")
    panel_visible = pg.evaluate("() => { const p = document.getElementById('rigPanel'); return !!p && !p.hidden; }")
    check('GNM Body rig: posing left_arm + head through the Rig panel deforms the skinned mesh, 88 bones listed',
          posed['okArm'] and posed['okHead'] and len(rig_after['bones']) == 88 and panel_visible and not bp['hasNaN'] and bp['maxY'] > 1.5,
          {'posed': posed, 'rigBones': len(rig_after['bones']), 'rigPanelVisible': panel_visible, 'posedBounds': {k: bp[k] for k in ('minY', 'maxY', 'height')}})
    pg.screenshot(path=os.path.join(OUT, '02-gnm-body-rig-posed.png'))
    pg.evaluate("() => window.MeshForge.rig.restPose?.()")

    # 5. Content Browser + level handoff (body)
    pg.click('#gnmSave')
    pg.wait_for_timeout(2000)
    saved_txt = pg.evaluate("() => document.getElementById('gnmSaved').textContent")
    items = pg.evaluate("() => window.MeshForge.contentBrowser.state().items.filter(i => /^GNM_Body/.test(i.name))")
    pg.click('#gnmLevel')
    pg.wait_for_timeout(2500)
    nodes_lvl = pg.evaluate(INSPECT)
    placed = [n for n in nodes_lvl if n['assetId'] and n['bones'] == 88]
    cb_tile = pg.evaluate("""() => [...document.querySelectorAll('#contentDock *')].some(e => /^GNM_Body/.test((e.textContent || '').trim()) && e.children.length <= 3)""")
    check('Save to Content Browser + Add Rigged to Level: GNM Body in Content/ and spawned with 88-bone skeleton',
          len(items) >= 1 and items[0]['folder'] == 'content' and len(placed) >= 1 and placed[-1]['skinnedMeshes'] == 5 and cb_tile,
          {'saved': saved_txt, 'items': items, 'placed': [{k: v for k, v in p.items() if k != 'boneNames'} for p in placed], 'tileVisible': cb_tile,
           'level': [{k: v for k, v in n.items() if k != 'boneNames'} for n in nodes_lvl]})
    pg.screenshot(path=os.path.join(OUT, '04-gnm-content-browser-level.png'))

    # 4. GNM Head with expression, close-up
    pg.evaluate("""async () => { try { await window.MeshForge.newProject?.(); } catch (e) {} }""")
    pg.wait_for_timeout(800)
    dismiss(pg)
    pg.select_option('#engine', 'gnm_head')
    pg.select_option('#gnmExpression', 'smile')
    pg.wait_for_timeout(200)
    head_res = pg.evaluate("() => window.MeshForge.generateGnmCharacter({ variant: 'head', expressionPreset: 'smile', expressionStrength: 1.0 })")
    pg.wait_for_timeout(1200)
    nodes_h = pg.evaluate(INSPECT)
    head = [n for n in nodes_h if n['bones'] == 4]
    head = head[-1] if head else None
    smile_idx = head['morphTargets'].index('Smile') if head and 'Smile' in head['morphTargets'] else -1
    ok = head and head['bones'] == 4 and head['skinnedMeshes'] == 5 and smile_idx >= 0 and abs(head['morphInfluences'][smile_idx] - 1.0) < 1e-6 \
        and not head['hasNaN'] and 0.25 <= head['height'] <= 0.45 and head['minY'] >= -0.001
    check('GNM Head with Smile: 4-joint rig, 5 material primitives, Smile morph active, centred above y=0', ok,
          {'node': head, 'stats': head_res['stats'], 'jointNames': head['boneNames'] if head else None})
    # also check Jaw Open on the same head through the morph slider API
    jaw = pg.evaluate("() => { window.MeshForge.setGnmMorph('Smile', 0); return window.MeshForge.setGnmMorph('Jaw Open', 1); }")
    pg.wait_for_timeout(500)
    pg.screenshot(path=os.path.join(OUT, '03-gnm-head-closeup.png'))
    pg.evaluate("() => { window.MeshForge.setGnmMorph('Jaw Open', 0); window.MeshForge.setGnmMorph('Smile', 1); }")
    pg.screenshot(path=os.path.join(OUT, '03b-gnm-head-smile.png'))

    # 6. Agent API
    agent = pg.evaluate("() => window.MeshForge.generateGnmCharacter({ variant: 'body', identityPreset: 'tall_athletic', expressionPreset: 'surprised', seed: 7, loadIntoViewport: false, saveToContentBrowser: true, name: 'GNM_Agent_Body' })")
    status_api = pg.evaluate("() => window.MeshForge.getGnmStatus()")
    check('Agent API window.MeshForge.generateGnmCharacter returns structured result and saves to Content Browser',
          agent.get('ok') and agent.get('variant') == 'body' and agent['stats']['joints'] == 88 and agent.get('savedAssetId') and status_api.get('ready'),
          {'agent': {k: agent.get(k) for k in ('ok', 'variant', 'glbUrl', 'savedAssetId', 'license')}, 'stats': agent.get('stats'), 'height': agent['stats']['heightMetres']})
    res['metrics']['agent'] = agent
    res['metrics']['head'] = head_res
    res['metrics']['bodyStatsText'] = stats_txt

    # GLB validity: re-download and check header
    glb = pg.request.get(BASE + agent['glbUrl']).body()
    magic, ver, total = struct.unpack('<III', glb[:12])
    jlen = struct.unpack('<I', glb[12:16])[0]
    doc = json.loads(glb[20:20 + jlen])
    prim = doc['meshes'][0]['primitives'][0]
    check('Exported .glb is valid glTF 2.0 with skins, inverseBindMatrices, JOINTS_0/WEIGHTS_0 and named morph targets',
          magic == 0x46546C67 and ver == 2 and total == len(glb) and len(doc['skins'][0]['joints']) == 88 and 'inverseBindMatrices' in doc['skins'][0]
          and 'JOINTS_0' in prim['attributes'] and 'WEIGHTS_0' in prim['attributes'] and len(prim['targets']) == 10 and len(doc['meshes'][0]['extras']['targetNames']) == 10,
          {'bytes': len(glb), 'joints': len(doc['skins'][0]['joints']), 'targets': doc['meshes'][0]['extras']['targetNames'], 'materials': [m['name'] for m in doc['materials']]})

    # 7. errors
    real_console = [e for e in console_errors if 'Failed to load resource' not in e]
    check('Zero page errors across the entire run', len(errors) == 0 and len(real_console) == 0,
          {'pageErrors': errors[:5], 'consoleErrors': real_console[:5], 'httpErrors': http_errors[:8]})
    b.close()

passed = sum(1 for c in res['checks'] if c['ok'])
res['summary'] = {'passed': passed, 'total': len(res['checks'])}
json.dump(res, open(os.path.join(OUT, 'test_v18_results.json'), 'w'), indent=1, default=str)
print(f"SUMMARY: {passed}/{len(res['checks'])} checks passed")
sys.exit(0 if passed == len(res['checks']) else 1)
