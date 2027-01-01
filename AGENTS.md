# MeshForge agent guide

MeshForge is a local, MIT-licensed image-to-3D tool with a browser editor. Drop a photo in, get a mesh, then edit, sculpt, paint, and lay out a level. The editor is one page of plain JavaScript. The server is FastAPI in `meshforge-proto/meshforge/`.

This file is the short map for coding agents and tool-using agents. Longer notes live in `llms.txt` and `meshforge-proto/docs/`.

## Repo layout

| Path | What it is |
|---|---|
| `README.md` | Human quick start |
| `AGENTS.md` | This guide |
| `llms.txt` | Categorised links for agents |
| `meshforge-proto/meshforge/` | Python server, jobs, engines, runners, `meshforge.api` |
| `meshforge-proto/frontend/` | Browser editor. `window.MeshForge` and `MeshForge.actions` live here |
| `meshforge-proto/plugins/ai-agent/` | Built-in AI Agent plugin. Tools are in `tools.js` |
| `meshforge-proto/docs/` | Feature docs, `agent-actions.json`, `openapi.json` |
| `meshforge-proto/scripts/` | Tests and schema export scripts |
| `skills/meshforge-image-to-3d/SKILL.md` | Reusable Agent Skill for local image-to-3D |

## Setup and run

Linux, from `meshforge-proto/`:

```bash
./run.sh --setup    # first time: venv, torch wheels, TripoSR checkout, requirements
./run.sh            # later launches
```

Windows: double-click `meshforge-proto/setup_windows.bat` once, then `meshforge-proto/run_windows.bat`. Details are in `meshforge-proto/WINDOWS.md`.

The default URL is http://127.0.0.1:8000. If that port is busy:

```bash
MESHFORGE_PORT=8001 ./run.sh
```

```bat
set MESHFORGE_PORT=8001 && run_windows.bat
```

`python -m meshforge.server` is the same process `run.sh` starts. `MESHFORGE_HOST` defaults to `127.0.0.1`.

Without an NVIDIA GPU the editor can still boot. Local TripoSR then runs on CPU and is much slower. First local generation downloads TripoSR weights.

## Tests

From `meshforge-proto/`:

```bash
node scripts/test_v8_logic.mjs
node scripts/test_v8_agent_tools.mjs
node scripts/test_v9_progmat.mjs
node scripts/test_v10_fixes.mjs
node scripts/test_v10_scripts.mjs
node scripts/test_v11_components.mjs
python scripts/test_v8_server.py
node scripts/check_agent_schemas.mjs
```

The browser check needs Chrome and `puppeteer-core`:

```bash
node scripts/test_v8_browser.mjs "http://127.0.0.1:8000/?noautosave=1"
```

Refresh the committed schemas with:

```bash
node scripts/export_agent_schemas.mjs
python scripts/export_openapi.py
```

## Headless smoke test

Verified on Linux without a GPU, without TripoSR weights, and without API keys. `MESHFORGE_CLOUD=mock` is an explicit demo adapter. It returns a sample 3-part mesh. It does not reconstruct the input image. Leave `MESHFORGE_CLOUD` unset for real cloud use; an unset value fails the job and does not invent a mesh.

```bash
cd meshforge-proto
MESHFORGE_CLOUD=mock MESHFORGE_PORT=8000 python -m meshforge.server
```

Wait until `GET http://127.0.0.1:8000/api/config` returns JSON. Then submit a job with `runner=cloud`, or run:

```bash
MESHFORGE_CLOUD=mock python -m meshforge.api --image cutout.png --out /tmp/mf-smoke --runner cloud --quiet
```

CLI stdout is one JSON document. Exit code 0 means the call succeeded.

A full local TripoSR run still needs the setup above, and a GPU is the practical path.

## Hard rules

- Original MIT code only. Do not copy GPL, Blender, ZBrush, Sculptris, Unreal, or Unity code, names, logos, or assets.
- Never store API keys, tokens, credentials, `.env` files, autosaves, user projects, or private meshes or images in the repo. Plugin keys are session-only.
- Never create a new render engine. Use the built-in Chibili look and the existing viewport shading modes.

## Entry points on `main`

| Surface | Where |
|---|---|
| Headless Python / CLI | `meshforge.api.generate_mesh`, `python -m meshforge.api` |
| FastAPI HTTP | http://127.0.0.1:8000 — `POST /api/jobs`, `GET /api/jobs/{id}`, `GET /api/config` |
| Browser page API | `window.MeshForge` and `MeshForge.actions` |
| AI Agent plugin tools | `meshforge-proto/plugins/ai-agent/tools.js` (57 names) |
| Agent index | [`llms.txt`](llms.txt) |
| Action and tool catalog | [`meshforge-proto/docs/agent-actions.json`](meshforge-proto/docs/agent-actions.json) |
| HTTP schema | [`meshforge-proto/docs/openapi.json`](meshforge-proto/docs/openapi.json) |
| Agent Skill | [`skills/meshforge-image-to-3d/SKILL.md`](skills/meshforge-image-to-3d/SKILL.md) |

`MeshForge.actions` is the editor whitelist used by the plugin. The catalog is generated from `frontend/app.js`, `frontend/progmat.js`, `frontend/gameplay.js`, and `plugins/ai-agent/tools.js`.

Python, CLI, and HTTP details are in [`meshforge-proto/docs/integration.md`](meshforge-proto/docs/integration.md). Plugin connection and paid image tools are in [`meshforge-proto/docs/ai-agent.md`](meshforge-proto/docs/ai-agent.md).
