# Ethri Three.js Web Game Exporter

Export any Ethri project into a self-contained static Three.js web game `.zip` that can be uploaded directly to **itch.io**, **Netlify**, **Vercel**, **GitHub Pages**, your own website, or played locally.

## Menu Path

**File → Export → Export Game → Export Three.js Web Game…**

In the dialog:
1. Enter the **Game Name** (defaults to the current project/level name).
2. Choose a **Game Logo** (upload a PNG, SVG, JPG, or WebP, or pick from your project's Content Browser assets / Ethri icons). The logo is used as the browser favicon, loading splash screen, and title screen.
3. Click **Export Three.js Web Game (.zip)**. The `.zip` downloads immediately in your browser and is also saved server-side in the `exports/` folder (configurable via `ETHRI_EXPORTS_DIR`).

## What Is Included in the `.zip`

- `index.html` — Entry point with favicon, loading splash, title screen, Play button, pause menu, Smart UI HUD container, and Phone Touch overlay.
- `runtime/three.module.js` + `runtime/GLTFLoader.js` — Bundled Three.js r170.
- `runtime/ethri-player.min.js` — Slim, minified standalone Ethri Play Mode runtime (no editor UI).
- `game/manifest.json`, `game/scene.json`, `game/scene.glb`, `game/materials.json` — Scene, level, and Play Setup config.
- `game/scripts.json` — Actor scripts & blueprints (runs in a lightweight sandbox).
- `game/controls.json` — Controls System (PC keyboard/mouse, Phone virtual touch joystick & buttons, Gamepad API).
- `game/audio.json` — Audio System (procedural Web Audio synths + Content Browser audio files + bus mixer).
- `game/crowd.json` — Baked Crowd instances with lightweight client-side wander.
- `game/pcg.json` — Baked PCG layers rendered with GPU `InstancedMesh`.
- `game/smart_ui.json` — Smart UI HUD overlay wired to Controls.
- `game/landscape.json` — Landscape metadata.
- `assets/logo.<ext>` — Chosen logo.
- `assets/character/ethri_ch46.glb` & `assets/companion/grok_companion.glb` — Character + animations and Companion bodies when present in the scene.
- `assets/content/...` — Project Content Browser assets.
- `play.sh`, `play.bat`, `README.txt` — One-click local static server scripts for playing on your machine without browser `file://` CORS errors.

## What Is Excluded

- **Editor UI, Agent Hub, Sculpt/UV tools, and Plugins** are never included.
- **Multiplayer** is out of scope for static web exports; exported games run in single-player mode.

## Python API & Agent Action

- **HTTP Endpoint**: `POST /api/export/web-game` (`meshforge/web_export.py`)
  - `GET /api/export/web-game/list` — list saved exports
  - `GET /api/export/web-game/download/{filename}` — download a saved `.zip`
- **Agent Action**: `project.export_web_game` (also `MeshForge.actions.exportWebGame(opts)`)
  - Parameters: `{ game_name?, mfproj_path?, logo_base64?, logo_mime?, save_dir?, download? }`
