Rebuild frontend/assets/character/ethri_ch46.glb from the source FBX files (not in the repo, ~29 MB each):

    CHAR_SRC="/path/to/Build zip for Ethri 17 Dec 2026" python3 scripts/character_asset/serve.py . 8765 &
    python3 scripts/character_asset/build_asset.py

Uses the engine's FBX importer (frontend/fbx_import.js) in headless Chrome (Playwright). Clips: idle (first frame of the
right-hand pickup), walk (Walking.fbx, in place), pickup_right, pickup_left. Textures are cut to 1024 px JPEG.
