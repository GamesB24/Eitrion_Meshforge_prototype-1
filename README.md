# Ethri — public beta

This `beta` branch is the public beta of Ethri. It brings together the systems built so far: the Content Browser Systems menu, Audio, Controls and Controllers, Procedural Crowds, Procedural Generation (PCG), Smart UI, Particle Systems (Emitter and Hair), Jolt Physics, and the Three.js Web Game exporter.

Ethri is ETRION's browser-based, AI-first game engine, running on a local Python server. It grew out of MeshForge, which remains its mesh-creation and editing module. The engine code is in the existing `Ethri_Engine/` folder.

**This is an early development preview.** Expect bugs and changes. It has been developed and tested mainly on Linux; the Windows and macOS launchers have not been verified on those operating systems for this release.

![Viewport](Ethri_Engine/docs/img/ui_viewport.png)

## Quick start

### What you need

- Windows 10/11, macOS or Linux.
- [Python](https://www.python.org/downloads/) 3.10 or newer. **Python 3.11 is recommended**, especially if you want optional image-to-3D generation.
- A current Chrome, Edge or Firefox browser with WebGL.
- An internet connection for the first install and for downloading models on first use.
- No GPU, Node.js or Rust installation is needed for the standard editor install. The standard install does not need an account or cloud service.

Download the repository from GitHub using **Code > Download ZIP** and extract the entire ZIP, or clone it with Git:

```bash
git clone -b beta https://github.com/GamesB24/Eitrion_Meshforge_prototype-1.git
cd Eitrion_Meshforge_prototype-1
```

Run the commands below from the top-level folder, where this README is.

### Windows

1. Install Python 3.11 and tick **Add python.exe to PATH** during installation.
2. Open the extracted folder and double-click **install.bat**, or open Command Prompt in that folder and run:

```bat
install.bat
```

3. Double-click **run.bat**, or run:

```bat
run.bat
```

More Windows troubleshooting is in [Ethri_Engine/WINDOWS.md](Ethri_Engine/WINDOWS.md).

### macOS

Install Python 3.11 from [python.org](https://www.python.org/downloads/macos/), or use Homebrew:

```bash
brew install python@3.11
```

Then open Terminal in the Ethri folder and run:

```bash
bash install.sh
bash run.sh
```

### Linux

On Debian or Ubuntu, install the prerequisites if needed:

```bash
sudo apt update
sudo apt install python3 python3-venv python3-pip
```

Then run:

```bash
bash install.sh
bash run.sh
```

### Start, stop and options

The installer creates a private Python environment in `Ethri_Engine/.venv` and installs the dependencies from [Ethri_Engine/requirements-core.txt](Ethri_Engine/requirements-core.txt). It does not change your system Python packages. Running the start script before installing will install these automatically.

Your browser opens automatically. If it does not, open **http://127.0.0.1:8000**. If that port is busy, the server chooses the next free port and prints the actual address in the terminal. Keep the terminal open while using Ethri, and press **Ctrl+C** to stop it.

```bash
# Use a different port
bash run.sh --port 8001

# Open the included character demo
bash run.sh --project Ethri_Engine/data/scenes/farm-arena/farm-arena-character.mfproj

# Start without opening a browser
bash run.sh --no-browser

# See all server options
bash run.sh --help
```

On Windows, use `run.bat` with the same options, for example `run.bat --port 8001`.

### Optional image-to-3D generation with TripoSR

Install the additional image-to-3D dependencies only if you need to generate meshes from images. This is a large download (allow about 8 GB of free space) and requires Python 3.10, 3.11 or 3.12.

```bash
bash install.sh --full
```

Windows:

```bat
install.bat --full
```

This downloads the [TripoSR source code](https://github.com/VAST-AI-Research/TripoSR) into `Ethri_Engine/third_party/TripoSR` and installs PyTorch. On Windows and Linux it uses CUDA when an NVIDIA driver is detected; otherwise generation runs on the CPU and is much slower. The optional paid cloud adapter is not required.

### Model downloads and offline use

Model weights are not included in this repository.

| Model | When it downloads | Stored in |
|---|---|---|
| Google GNM v4 body and head | On first use in the **Generate** tab. About 130 MB for the full set of body, head and expression data. Runs on the CPU. | `.cache/gnm/models/v4_0/` inside your user home folder: `%USERPROFILE%\.cache\gnm\models\v4_0\` on Windows or `$HOME/.cache/gnm/models/v4_0/` on macOS/Linux. Set `GNM_CACHE_DIR` to use another location. |
| TripoSR | On the first image-to-3D generation after the optional full install. About 1.7–2 GB. | `Ethri_Engine/models/huggingface`, unless `HF_HOME` is set. |
| U-2-Net background removal | During image preprocessing for TripoSR. | `Ethri_Engine/models/u2net`, unless `U2NET_HOME` is set. |

Cached models are reused. To prepare for offline use, download the models by using those features once while online. Live OpenStreetMap Geo Blockout and external AI providers also need internet access; the bundled London Geo Blockout snapshot works offline.

### Manual install

From `Ethri_Engine/`:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-core.txt
.venv/bin/python -m meshforge.server --open
```

On Windows Command Prompt, replace `python3` with `py -3.11` and `.venv/bin/python` with `.venv\Scripts\python.exe`.

### Uninstall

Save any projects you want to keep, then delete the Ethri folder and, if used, the separate GNM cache folder.

## Included features

- **MeshForge**: TripoSR image-to-3D, mesh editing, sculpting, materials, UVs, textures and Chibili toon shading.
- **Characters**: Google GNM v4 body and head demo, animated character actors, rigged imports, binary FBX import and export, and Pose Mode.
- **Content Browser**: project assets, levels, Actor Class blueprints, Game Systems and materials.
- **Landscapes and Geo Blockout**: chunked terrain up to 4 km and real-world blockouts from OpenStreetMap.
- **Play Mode**: playable scenes with physics and character controls.
- **Multiplayer**: local Town Square multiplayer, configured for 3 rooms with 20 players each.
- **Agent Link and Agent Hub**: connect AI agents to the editor and manage multiple agents.
- **Systems menu**: right-click in the Content Browser, then **Add > Systems**, to add a Game, Controls, Controller, Audio, Crowd, Procedural Generation, Smart UI, Multiplayer, Landscape, Particle or Physics system asset, like adding an Actor Class Blueprint.
- **Audio**: audio components, mixer buses, level tracks and Play Mode cues.
- **Controls and Controllers**: PC keyboard/mouse, phone touch controls and gamepads, easy to add and switch between.
- **Procedural Crowds**: generate large crowds from a pawn actor or a collection of pawns.
- **Procedural Generation (PCG)**: scatter forests, cities and other environments from rules.
- **Smart UI**: describe a game HUD and have it built and wired to the Controls and Controller systems.
- **Particle Systems (Emitter and Hair)**: emitters with forces and collisions, hair and fur with guide and child strands, grooming brushes and dynamics, plus baking and timeline playback.
- **Physics**: Jolt Physics rigid bodies, constraints, triggers, ragdolls, raycasts and a character controller.
- **Web Game export**: **File > Export > Export Game > Export Three.js Web Game** names the game, picks a logo and saves a `.zip` that runs in a browser or on itch.io, Netlify or your own site.
- Save, autosave and recover `.mfproj` projects.

External AI providers are optional and may require your own account or API key and incur charges. The multiplayer cloud deployment files in [Ethri_Engine/deploy](Ethri_Engine/deploy/CLOUD_DEPLOY_GUIDE.md) are provided for reference; cloud deployment has not been tested.

## For AI agents

Start with [AGENTS.md](AGENTS.md) and [llms.txt](llms.txt).

| Surface | Where |
|---|---|
| Python / CLI | `meshforge.api.generate_mesh`, `python -m meshforge.api` in `Ethri_Engine/` |
| HTTP | Routes in [Ethri_Engine/docs/openapi.json](Ethri_Engine/docs/openapi.json) |
| Browser | `window.MeshForge` and `MeshForge.actions` on the editor page |
| Action catalog | [Ethri_Engine/docs/agent-actions.json](Ethri_Engine/docs/agent-actions.json) |
| Image-to-3D skill | [skills/meshforge-image-to-3d/SKILL.md](skills/meshforge-image-to-3d/SKILL.md) |

## Plugins

Plugins are trusted local JavaScript and Python. They are not sandboxed. Read [Ethri_Engine/docs/plugins.md](Ethri_Engine/docs/plugins.md). The example plugin is `Ethri_Engine/plugins/_example/`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security reports go through [SECURITY.md](SECURITY.md). Do not open a pull request that contains API keys, tokens or login dumps.

## Licence and credits

- Original MeshForge/Ethri code covered by **[LICENSE-MIT.txt](LICENSE-MIT.txt)** is licensed under the MIT License. Third-party components retain their own licences. See [Ethri_Engine/docs/licensing.md](Ethri_Engine/docs/licensing.md).
- **Google GNM v4** (Generative aNthropometric Model): Copyright 2026 Google LLC, licensed under [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). See [Google GNM](https://github.com/google/GNM) and the [GNM v4 weights](https://huggingface.co/google/gnm-v4). Ethri is an independent project and is not affiliated with Google.
- **OpenStreetMap**: map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/).
- **TripoSR** (Stability AI and VAST-AI-Research): MIT.
- **three.js**: MIT. **Rapier**: Apache-2.0. **Jolt Physics** and **JoltPhysics.js**: MIT. Their bundled files and licence texts are in `Ethri_Engine/frontend/vendor/`; see [Ethri_Engine/THIRD_PARTY_NOTICES.md](Ethri_Engine/THIRD_PARTY_NOTICES.md).
