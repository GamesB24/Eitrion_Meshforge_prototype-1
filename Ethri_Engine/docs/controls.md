# Control & Controller Systems (v25)

Ethri's Control and Controller Systems provide a unified input-mapping layer across **PC (Keyboard + Mouse)**, **Phone / Touch** (on-screen virtual joystick and buttons), and **Gamepad** (Gamepad API). The core state, binding validation, and frame resolver live in Python (`meshforge/controls.py`) with a thin browser layer (`frontend/controls.js`) for live input capture and UI. Original MIT code.

## Where it lives

- **Controls button**: in the Content Browser header (`#controlsBtn`), next to *Audio* and *Save level*. Opens the **Controls & Controllers** panel (*Profiles*, *Bindings*, *Controller* tabs).
- **Content Browser**: right-click > *Control Profile* creates a profile asset in the project.
- **Play Setup**: includes a *Controls* profile selector (`Auto`, `PC`, `Phone / Touch`, `Gamepad`, or custom profiles).
- **Play Mode**: `runtime/input.js` and `gameplay.js` read actions from the active profile.

## Profiles & Switching

- **Auto** (default): switches automatically when the player touches the screen (`phone`), presses a key (`pc`), or connects/uses a gamepad (`gamepad`).
- **Manual switch**: switch instantly from the Controls panel, Play Setup, the on-screen profile pill, scripts, or agent actions.
- **Custom profiles**: clone any built-in profile and remap bindings independently.

## Default Actions

`move_forward`, `move_back`, `move_left`, `move_right`, `look_x`, `look_y`, `jump`, `sprint`, `interact`, `toggle_view`, `chat`, `stop`, plus any custom actions added by users or AI agents.

## Python API & HTTP Endpoints

Python module: `meshforge.controls` (`get_state`, `set_profile`, `create_profile`, `delete_profile`, `bind_action`, `add_action`, `remove_action`, `update_settings`, `reset`, `resolve_frame`, `export_dict`, `load_dict`).

- `GET /api/controls/state`
- `POST /api/controls/profile`
- `POST /api/controls/bind`
- `POST /api/controls/action`
- `POST /api/controls/settings`
- `POST /api/controls/reset`
- `POST /api/controls/resolve`
- `POST /api/controls/load`

## Agent Actions

Mirrored on `MeshForge.actions` and in `docs/agent-actions.json`: `controlsState`, `controlsSetProfile`, `controlsBind`, `controlsAddAction`, `controlsReset`, `controlsReadFrame`.

## Save / Load

Saved as `controls.json` inside `.mfproj`. Older projects without `controls.json` load cleanly with default profiles and bindings.
