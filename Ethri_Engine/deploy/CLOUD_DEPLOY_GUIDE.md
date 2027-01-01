# Ethri Multiplayer: easy cloud setup

The multiplayer server hosts **Town Square** rooms: **3 rooms x 20 players = 60 concurrent players** by default
(`ETHRI_MP_MAX_ROOMS`, `ETHRI_MP_MAX_PLAYERS_PER_ROOM`). It speaks JSON over WebSocket at `/mp`, answers
`GET /healthz` and `GET /api/mp/rooms`, and can also serve the Ethri web client itself.

> Status: built and tested **locally only**. Nothing in this folder has been deployed, and no cloud account,
> CLI or API was used. Deploying to any host below may need an account and can cost money or use free-tier
> limits, so check the host's current pricing first.

All commands run from the `meshforge-proto` folder (the one that contains `backend/`, `frontend/` and `deploy/`).

## 0. Run it locally first (no account needed)

```bash
# Standalone multiplayer server on http://127.0.0.1:8765 (also serves the web client)
python backend/multiplayer.py

# Or the normal Ethri editor server, which now also hosts multiplayer on the same port:
python -m meshforge.server          # ws://127.0.0.1:8000/mp
```

Open `http://127.0.0.1:8765/?mp=1`, press **Multiplayer**, then **Connect**. Check health:

```bash
curl http://127.0.0.1:8765/healthz
curl http://127.0.0.1:8765/api/mp/rooms
```

## 1. Docker (local or any VPS)

```bash
docker compose -f deploy/docker-compose.yml up --build
# open http://localhost:8080/?mp=1
```

On a VPS, put a TLS reverse proxy (Caddy, nginx or Traefik) in front so browsers can use `wss://`.
Caddy example (`/etc/caddy/Caddyfile`), which proxies WebSockets automatically:

```
play.example.com {
    reverse_proxy localhost:8080
}
```

## 2. Render (Blueprint)

1. Push the repository to GitHub (only when you are ready).
2. Copy `deploy/render.yaml` to the repository root as `render.yaml` (Render reads Blueprints from the root).
   It sets `rootDir: meshforge-proto` and `dockerfilePath: ./deploy/Dockerfile`.
3. In the Render dashboard choose **New > Blueprint**, pick the repository, and confirm.
4. After the deploy, Render shows a URL such as `https://ethri-town-square.onrender.com`.
   The WebSocket URL is the same host with `wss://`: `wss://ethri-town-square.onrender.com/mp`.

The free plan may sleep when idle, so the first connection after a pause can take a while.

## 3. Fly.io (London `lhr`)

```bash
cp deploy/fly.toml ./fly.toml
fly launch --no-deploy --copy-config --name ethri-town-square --region lhr
fly deploy
fly status
```

The config enables HTTPS, WebSockets (Fly proxies them by default), `/healthz` checks, and
auto stop/start so machines stop when nobody is connected. URL: `wss://ethri-town-square.fly.dev/mp`.

## 4. Railway

1. Create a new project from the GitHub repository.
2. Set the service **Root Directory** to `meshforge-proto`.
3. Railway reads `railway.json`; if it does not find `deploy/railway.json`, set the Dockerfile path to
   `deploy/Dockerfile` in the service settings.
4. Generate a public domain. The WebSocket URL is `wss://<your-domain>/mp`.

## 5. Settings

See `deploy/.env.example`. The main ones:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` in Docker, `8765` standalone | Listen port (cloud hosts set this) |
| `ETHRI_MP_MAX_ROOMS` | `3` | Maximum rooms |
| `ETHRI_MP_MAX_PLAYERS_PER_ROOM` | `20` | Players per room |
| `ETHRI_MP_TICK_HZ` | `20` | Snapshot rate |
| `ETHRI_MP_IDLE_TIMEOUT_S` | `30` | Drop silent clients |
| `ETHRI_MP_ALLOWED_ORIGINS` | localhost + the waitlist site | Browser origins allowed to connect |
| `ETHRI_MP_SERVER_NAME`, `ETHRI_MP_REGION` | `Ethri Town Square`, `local` | Shown in `/api/mp/rooms` |
| `ETHRI_MP_SERVE_CLIENT` | `1` | Also serve the Ethri web client |

If the published Town Square build is hosted on another domain (for example a GitHub Pages or itch.io page),
add that origin to `ETHRI_MP_ALLOWED_ORIGINS`, comma separated, e.g.
`https://eitrion-meshforge-waitlist.ai.studio,https://your-town-square-site.example`.

## 6. Connect the published Town Square build and the waitlist site

Once a server is deployed and you have its `wss://.../mp` URL:

- **Direct link:** share `https://<server-host>/?mp=1&room=town-square-1` (the server serves the client), or
  `https://<client-host>/?mp=wss://<server-host>/mp&room=town-square-1&name=Guest`.
  `room=auto` (or no room) joins the first room with space.
- **In the editor / Play Mode:** open **Multiplayer** in the viewport bar, paste the `wss://` URL into
  **Server URL**, pick a name and room, and press **Connect**. The URL is remembered in the browser.
- **Waitlist site** (`https://eitrion-meshforge-waitlist.ai.studio`): add a "Enter Town Square" button that links
  to the direct link above. The waitlist origin is already in the default allowlist, so a future embedded
  lobby on the waitlist can read `https://<server-host>/api/mp/rooms` to show live player counts.

## 7. Protocol summary (JSON over WebSocket `/mp`)

| Direction | Message |
| --- | --- |
| client -> server | `hello` `{room?, name?, avatarColor?}` or `join_auto` `{name?}` (first message) |
| server -> client | `welcome` `{playerId, room, players, rooms, config}`; or `room_full` / `server_full` `{message, rooms}` then close |
| client -> server | `state` `{x, y, z, yaw, pitch, vx, vy, vz, anim: idle/walk/run/jump, expression, avatarColor, name}` |
| server -> room | `snapshot` at 20 Hz: changed players (delta), plus a full snapshot once per second |
| both | `chat` `{text}`; server broadcasts `{playerId, name, text}`; `chat_limited` when rate limited |
| client <-> server | `ping` `{t}` / `pong` `{t, serverTime}` |
| server -> room | `player_join` `{player}`, `player_leave` `{playerId, reason}` |
