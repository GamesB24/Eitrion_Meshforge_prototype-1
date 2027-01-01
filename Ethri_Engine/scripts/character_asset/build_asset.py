import json, base64, os
from playwright.sync_api import sync_playwright
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'frontend', 'assets', 'character', 'ethri_ch46.glb')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'])
    pg = b.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', e))
    pg.goto('http://127.0.0.1:8765/probe/build_asset.html'); pg.wait_for_function('window.ready', timeout=30000)
    print(json.dumps(pg.evaluate('build()')))
    data = pg.evaluate('(() => { let s = ""; const u = window.out; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); })()')
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, 'wb').write(base64.b64decode(data))
    b.close()
