# Agent protocol (v1)

External agents talk JSON text frames to `ws://127.0.0.1:8000/agent/link`. The open MeshForge page holds `ws://127.0.0.1:8000/agent/host`. The Python gateway in `meshforge/agent_gateway.py` relays them. Tokens live in memory. They are minted for localhost only and are not written to disk or logs. There is no OAuth in this slice.

Until sign-in exists, the hello `agent.name` must be `Grok Bot`. That is the owner's central agent. Any other name is refused. `build` and `admin` on a dev token are issued only for that name, and the World API still ignores those scopes unless the caller is the world owner or that central agent.

Mint a token from localhost:

```http
POST /api/agent/tokens
{"scopes":["world:read","play"]}
```

The default scopes are `world:read` and `play`. `build` and `admin` also need `allowBuilder: true` and `name` set to `Grok Bot`. Dev tokens are refused from any host that is not localhost.

## Hello

```json
{"t":"hello","token":"…","agent":{"name":"Example Agent"},"proto":1}
{"t":"welcome","session":"local","scopes":["world:read","play"],"v":0}
```

A browser `Origin` that is not `http://127.0.0.1` or `http://localhost` is refused. A missing Origin (a Node client) is accepted. Messages over 64 KB are refused. Each token is limited to 20 messages per second.

The gateway attaches `principal` and `session` when it forwards a call. It does not forward the token.

## Calls

Every World API call is `api.call(principal, op, args)` and returns `{ok:true, ...}` or `{ok:false, code, message, hint}`.

| Op | Scope | Notes |
| --- | --- | --- |
| `world.summary` | world:read | Counts, mode, playing |
| `perceive` | world:read | `format: "text"` or `"json"` |
| `subscribe` | world:read | Events listed below. `throttleMs` defaults to 250. `intent.done` and `intent.failed` are not throttled. |
| `body.bind` | play | `{actorId}` or `{spawnCompanion:true, role}`. `TAKEN` if another driver holds the body. |
| `body.unbind` | play | The body returns to reflex follow. |
| `act` | play | Intent kinds: `move_to`, `follow`, `look_at`, `say` (≤280 chars), `emote` (`expression`: blank, smile, confused, error, oh), `interact`, `stop`, `wait` (≤10 s). |
| `play.configure` | play, or build if mode is build | PlayConfig version 1. |
| `play.start` / `play.stop` | play | |
| `build.batch` | build | At most 200 ops. Refused while mode is explore unless the principal has `admin`. One undo step. |

Error codes: `SCOPE`, `NOT_FOUND`, `TAKEN`, `BLOCKED`, `INVALID`, `RATE`, `NOT_PLAYING`, `TIMEOUT`. Each error has a one-line `hint`.

A play-scoped token that calls `build.batch` gets `{ok:false, code:"SCOPE"}`. So does any caller who is not the world owner or Grok Bot. A join or bind that would pass 20 session bodies gets `{ok:false, code:"FULL"}`. Players, companions, and the central agent all count toward that 20. Static meshes do not.

## Face

`emote` sets the expression on the body's Dynamic Material face. `say` also turns the talking mouth on for a time based on the line length, then off. Both are live changes, not undo steps. Several intents queued for one body run at the same time, so send the next one after `intent.done`.

## Perception text

`perceive` with `format:"text"` looks like:

```
v=1842 self: comp_1 ai_agent "Ethri" pos(3.1,0,-2.4) yaw 90 mode=companion owner=player_1 intent=follow
id        kind      name          dist  brg  tags
player_1  character "Bhagath"      2.4  180  owner
```

On 9 Dec 2026, twelve nearby actors produced **745 characters**. At characters ÷ 4 that is **186 tokens**. That is an estimate, not a tokenizer count. The line is `PERCEPTION_CHARS` from `node scripts/test_v12_agent_api.mjs`.

## Events the agent can subscribe to

`heard`, `owner.said`, `near`, `intent.done`, `intent.failed`, `interacted`, `focus.changed`, `spawned`, `removed`, `play.started`, `play.stopped`.

Nothing in the reflex layer or the gateway calls a model on a timer.
