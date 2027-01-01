# Content Browser Systems (v29)

Engine systems are added to the Content Browser the same way as an Actor Class Blueprint:

**Right-click in the Content Browser > Add > Systems > pick a system.**

A system asset appears in the current folder (named like `CrowdSystem`, `CrowdSystem_1`, ...),
with its Ethri system logo. Double-click it (or right-click > Open / Add to Level, or drag it into
the viewport) to open that system's editor or panel. The assets are saved in the project
(`.mfproj`) and in the engine library like any other Content Browser asset, and support
Rename, Duplicate and Delete.

## Systems in the menu

| Menu entry | Asset name | Opens | Logo |
|---|---|---|---|
| Game System | GameSystem | Game System script editor (runs on the Level in Play) | Game Systems logo |
| Controls System | ControlsSystem | Controls & Controllers panel, Profiles tab | Contol_Systems Logo |
| Controller System | ControllerSystem | Controls & Controllers panel, Controller tab (Gamepad, Phone/Touch) | Contoler_Systems Logo |
| Audio System | AudioSystem | Audio panel | Audio_Systems Logo |
| Crowd System | CrowdSystem | Crowd Generator panel | Crowd Systems logo |
| Procedural Generation (PCG) | PCGSystem | PCG Generator panel | Systems logo |
| Smart UI System | SmartUISystem | Smart UI panel | Smart Ui_Systems Logo |
| Multiplayer System | MultiplayerSystem | Multiplayer panel | Multi-Player_Systems Logo |
| Landscape System | LandscapeSystem | Landscape workspace | Landscape mode settings Logo |

The older entry points still work: the top-level **Game System** item in the right-click menu,
the Audio / Controls / Crowd / PCG / Smart UI buttons in the Content Browser header, and the
Multiplayer button in the viewport header. "Add Control Profile to Content Browser" and
"Add Game UI asset to Content Browser" inside those panels still create their own assets.

## Python catalogue

`meshforge/systems_menu.py` is the source of truth for system ids, labels, aliases, default
asset names and logos.

- `GET /api/systems/catalog` lists the systems.
- `POST /api/systems/plan` with `{"system": "crowd", "name": "MyCrowd", "folder": "content", "open": false}`
  validates the request and returns the asset spec. It accepts ids, labels and aliases
  (for example `procedural generation`, `controller`, `smart ui`).

## Agent actions

Available on `window.MeshForge.actions`:

- `content.list_systems` / `contentListSystems()`: the systems that can be added, plus the system assets already in the Content Browser.
- `content.add_system` / `contentAddSystem(system, opts)`: creates a system asset, like choosing it in Add > Systems.
  `system` is an id or alias, or an object `{ system, name, folder, open }`. Returns `{ ok, id, name, folder, type, system }`.
- `content.open_system` / `contentOpenSystem(id)`: opens a system asset by id or name, like double-clicking it.

Example:

```js
await MeshForge.actions['content.add_system']({ system: 'crowd', name: 'TownCrowd' });
await MeshForge.actions['content.add_system']('procedural generation');
```

Original MIT code.
