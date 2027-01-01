# Play mode

The new play path is a headless world in `frontend/runtime/`. three.js copies transforms out after each tick. Legacy Play still runs when the scene has no valid `game.playConfig`.

## Try it

1. Start the app with `./run.sh` (or `run_windows.bat`). Open http://127.0.0.1:8000.
2. Click **Play Setup**.
3. Step 1: **Explore** (play, no build ops) or **Build**.
4. Step 2: **3rd person** or **1st person**. Leave "Allow switching with V" on.
5. Step 3: **Create default capsule character**, or pick a Character actor.
6. Step 4: **Create default companion**, or pick an AI Agent, or leave None. Driver **reflex only** is free. **Built-in AI panel** spends provider credit. **External agent** shows the Agent Link URL and can mint a dev token.
7. Step 5: **Place spawn point at view centre**, or pick an existing spawn.
8. Press **Play**. The character spawns at that point. The companion, if set, spawns at `spawn.companionOffset` (default `[1.2, 0, -1]`).
9. `WASD` or arrows move, Shift runs, Space jumps, `E` interacts, `V` blends views in 0.25 s. In first person the head mesh is hidden. Escape stops and restores transforms.

If nothing is under the spawn, Play adds a ground collider so a new player does not fall. A static mesh is still just a mesh you placed. It is not a new actor class, and it does not take a session slot.

## Checks done in a browser

On 9 Dec 2026, headless Chrome against the local server:

- Play Setup showed the five steps.
- Creating a character, a companion, and a spawn saved `game.playConfig` and Play started in third person.
- Holding D moved the runtime body and the three.js object.
- `V` switched the view chip to first person and showed the crosshair.
- Escape restored the actor to the pose from before Play and removed the HUD.

A separate millisecond sample of `step()` inside Chrome was not recorded. The headless number is below.

## Headless step timing

`node scripts/bench_runtime.mjs` on this machine (Node 22), one character, one companion, 200 static box colliders, 120 samples after 20 warmup ticks, fixed 30 Hz:

| Measurement | Value |
| --- | --- |
| Median `step()` | 0.159 ms |
| Rapier `initPhysics()` | 72.6 ms |
| Vendored `frontend/vendor/rapier/rapier.mjs` | 4,340,256 bytes |

These are measured. They are not a laptop GPU figure. Browser `step()` milliseconds were not sampled.

## Companion panel, offline

The built-in panel driver subscribes to `owner.said`, `intent.failed`, and `near`. It does not poll. A scripted 5-minute walk with those six events called the mock provider **6 times** (`PANEL_MOCK_CALLS 6` from `node scripts/test_v12_agent_api.mjs`). That is 1.2 calls per minute for that script. Legacy brain polling is about 40 calls per minute at a 1.5 s interval; that rate is the existing interval, not a new live measurement.

The live provider test was not run. It needs the owner's API key and spends credit. To run it: connect a provider in the Agent panel, set the companion driver to **built-in AI panel**, press Play, and trigger `owner.said` (or walk into `near`). The request uses only the four tools `perceive`, `act`, `say`, and `wait`, and it reads `tool_calls` from the provider payload.

## Owner decisions

Recorded 9 Dec 2026.

1. **One body cap.** `MAX_SESSION_BODIES` is 20, defined once in `frontend/runtime/session.js`. Players, companion agents, and the central agent all count. A join or bind that would make 21 returns `{ok:false, code:"FULL"}`. Static meshes do not count.
2. **Who may build.** In this prototype, `build` and `admin` belong only to the world owner (the person at the editor) and the central agent. Scope checks refuse anyone else, even if a token lists those scopes.
3. **Static.** `static` stays a plain mesh placement. It is not a gameplay actor class.
4. **Play modes.** Explore and Build are the only play modes. The editor's object, edit, and sculpt modes are unchanged.
5. **Agent Link.** Until there is sign-in, only the owner's Grok Bot can connect. Dev tokens are minted for localhost only and are not written to disk.
6. **Session server.** It starts in TypeScript (`session/capacity.ts`, which re-exports the same cap). Move that server to Rust only after a measurement shows TypeScript is too slow. Do not guess that number.
7. **People still play.** Play Setup uses plain labels and defaults to Explore, third person, switching with V, and no companion. If the level has no floor under the spawn, Play adds one.

## Tests

```bash
node scripts/test_v12_runtime.mjs
node scripts/test_v12_agent_api.mjs
python -m pytest scripts/test_v12_agent_link.py
```

Agent Link example, with the server running and Allow agents on (or `--self-host`, which answers the socket with the headless runtime and does not call a model):

```bash
curl -s -X POST http://127.0.0.1:8000/api/agent/tokens -H 'Content-Type: application/json' -d '{}'
node scripts/agent_example.mjs --token <dev token> --self-host
```

The token is printed once by curl. It is not written into the repo.
