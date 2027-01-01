# Smart UI System (v28)

Ethri's Smart UI turns a plain-English description into a live, editable HTML/CSS **Game UI** HUD overlay wired directly to the **Control & Controller System**. The rule/template generator lives in Python (`meshforge/smart_ui.py`) with zero paid AI calls, and renders through a thin browser overlay (`frontend/smart_ui.js`). Original MIT code.

## Where it lives

- **Smart UI button**: in the Content Browser header (`#smartUiBtn`). Opens the **Smart UI** panel (*Describe*, *HTML / CSS*, *Controls Link*).
- **Content Browser**: save generated UIs as *Game UI* assets (`gameui`) in your project folder.
- **Play Mode**: the active Game UI automatically renders over the viewport during Play Mode (or can be previewed in the editor).

## Controls & Controller Integration

- Every generated button carries `data-smart-action="<action_id>"` and triggers `MeshForge.controls.triggerAction(...)`.
- Switching to the **Phone / Touch** profile automatically activates `.smart-ui-mobile` touch-sized button layout.
- Buttons carry `data-focusable="1"` for **Gamepad D-pad / stick focus navigation** and confirm activation.

## Python API & HTTP Endpoints

Python module: `meshforge.smart_ui` (`get_state`, `generate_ui`, `update_ui`, `set_active_ui`, `delete_ui`, `export_dict`, `load_dict`).

- `GET /api/smart-ui/state`
- `POST /api/smart-ui/generate`, `POST /api/smart-ui/update`, `POST /api/smart-ui/activate`, `POST /api/smart-ui/delete`, `POST /api/smart-ui/load`

## Agent Actions & Save/Load

Agent actions: `smartUiState`, `smartUiGenerate`, `smartUiUpdate`, `smartUiSetActive`, `smartUiPreview`, `smartUiDelete`.
Saved as `smart_ui.json` inside `.mfproj` (backward compatible with older projects).
