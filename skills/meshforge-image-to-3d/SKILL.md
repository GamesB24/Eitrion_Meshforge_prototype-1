---
name: meshforge-image-to-3d
description: Run MeshForge locally to turn one image into a mesh, call the FastAPI job routes, or drive the open editor through window.MeshForge. Use when the user wants image-to-3D, a GLB or OBJ from a photo, or MeshForge CLI, HTTP, or browser automation.
license: MIT
compatibility: Needs a local MeshForge checkout. Full TripoSR generation needs the project setup and is practical on a GPU. Headless mock mode needs neither a GPU nor API keys.
---

# MeshForge image to 3D

MeshForge is a local MIT image-to-3D app with a browser editor. Work from the repository root. Longer maps are in [AGENTS.md](../../AGENTS.md), [llms.txt](../../llms.txt), and [integration.md](../../meshforge-proto/docs/integration.md).

## When to use which path

- One mesh, no browser: Python `meshforge.api` or `python -m meshforge.api`
- A running server: HTTP on `http://127.0.0.1:8000`
- An open editor tab: `window.MeshForge` and `MeshForge.actions`
- Discover names first: `meshforge-proto/docs/agent-actions.json` and `meshforge-proto/docs/openapi.json`

## Setup

Linux, from `meshforge-proto/`:

```bash
./run.sh --setup
./run.sh
```

Windows: `setup_windows.bat`, then `run_windows.bat`. Override the port with `MESHFORGE_PORT`.

Local TripoSR needs that setup. The first run downloads weights. CPU works and is slow. A GPU is the practical path.

## Headless mock smoke test

This path was verified without a GPU, without TripoSR weights, and without API keys. `MESHFORGE_CLOUD=mock` returns a sample 3-part demo mesh. It does not reconstruct the photo.

```bash
cd meshforge-proto
MESHFORGE_CLOUD=mock python -m meshforge.server
```

Wait for `GET /api/config`. Then:

```bash
MESHFORGE_CLOUD=mock python -m meshforge.api --image cutout.png --out /tmp/mf-out --runner cloud --quiet
```

Or `POST /api/jobs` with `runner=cloud`. Poll `GET /api/jobs/{id}` until `done` or `error`, then download `mesh.glb`.

If `MESHFORGE_CLOUD` is unset, the cloud runner fails. It does not invent a mesh.

## Python and CLI

From `meshforge-proto/`, with the project environment active:

```python
from meshforge.api import generate_mesh
r = generate_mesh("cutout.png", "out/obj1", runner="local", device="auto")
```

```bash
python -m meshforge.api --image cutout.png --out out/obj1 --quiet
```

`generate_mesh` returns a dict and does not raise. CLI stdout is one JSON document.

## HTTP

```bash
curl -s http://127.0.0.1:8000/api/config
```

`POST /api/jobs` is multipart: `image`, `engine` (default `triposr`), `runner` (`local` or `cloud`), `remove_bg`, and `params` as a JSON string. See the OpenAPI file for the other routes.

## Browser

In the MeshForge page:

```js
await MeshForge.loadGLB('/api/jobs/<id>/mesh.glb');
const blob = await MeshForge.exportGLB();
MeshForge.actions.addPrimitive('cube', 'Crate');
```

The AI Agent plugin only runs names in `plugins/ai-agent/tools.js`. There is no `eval`.

## Secrets and limits

- Do not write API keys, tokens, `.env` files, autosaves, user projects, or private meshes into the repo.
- Plugin keys are session-only. Do not log `X-Plugin-Secret-*` headers.
- Do not add a new render engine. Use Chibili and the existing viewport shading modes.
- Original MIT code only. Do not copy GPL or other editor source, names, logos, or assets.
