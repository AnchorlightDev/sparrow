# Sparrow

Self-hosted, privacy-first chat and voice for communities. Your people, your conversations, your freedom.

Sparrow is an independent, single-tenant, self-hosted communications platform: a privacy-focused alternative to Discord, Slack and TeamSpeak. The first deployment is Crafting For Christ; every instance runs on its owner's own box, with its own accounts and data, and nothing phones home.

This is a monorepo. See the architecture and MVP spec for the full design.

## Status

Early scaffold. v1 is text-first. Voice, end-to-end encryption and native clients are later roadmap items and are not implemented yet. Do not claim E2EE, voice, anonymity or audited security until those features exist and are verified.

## Privacy and data

Sparrow is built to be a safe space for communities, including families and young people. The rules below are not optional extras; they are how the product is built, and a change that breaks one is a bug.

- First-party only. Every metric and feature is computed on the owner's own server from data already in Postgres. Nothing about members leaves the box.
- No third-party trackers. No analytics SDKs, no advertising pixels, no fingerprinting, no device IDs, no error reporting that ships user data off-box, no fonts or scripts that phone home. The web client makes outbound calls only to Sparrow's own services. Transactional email is the single deliberate exception: recipient addresses pass through the mail provider the owner configures, and nothing else.
- No ads, ever. Sparrow does not sell ads and does not sell or broker data.
- Owner analytics are aggregate, not surveillance. Server owners can see counts and trends (active members, messages per channel, voice minutes, peak concurrency, new joins), never per-member behaviour profiles.
- Owner-scoped. Because each install is single-tenant and self-hosted, the only person who ever sees stats is that server's owner. There is no central Sparrow service collecting anything across installs.

## Security

- Accounts use scrypt-hashed passwords (8 characters minimum) and HMAC-signed session tokens.
- Email verification on signup and self-service password reset, sent via the owner's configured mail provider.
- Mandatory multi-factor authentication for every account: an authenticator app (TOTP), with emailed one-time codes and single-use recovery codes as fallbacks. Login is two-step and never issues a session token on a password alone.

## Stack

- Node and TypeScript end to end
- Postgres (main datastore), Redis (presence and fan-out)
- Fastify REST API, a dedicated WebSocket gateway, React + Vite PWA client
- LiveKit for voice (phase 2)
- Shipped as a Docker Compose stack for self-hosting

The realtime gateway is a separate service behind a clean protocol, so it can be rewritten in another language (such as Rust) later without touching the rest.

## Layout

```
apps/
  api/        Fastify REST: auth, workspaces, channels, messages (bot API, webhooks)
  gateway/    WebSocket service: live delivery and presence
  web/        React + Vite PWA: web client and installable mobile client
packages/
  db/         Postgres schema and migrations (Drizzle), typed client
  shared/     Shared types and the realtime protocol (api + gateway + web)
  tokens/     Design tokens from the Sparrow brand kit (light and dark)
infra/        Deployment helpers
```

## Quick start (local dev)

```
cp .env.example .env
pnpm install
docker compose up -d postgres redis
pnpm --filter @sparrow/db push
pnpm dev
```

Then open the web client (default http://localhost:5173), create an account, and start chatting. Messages are saved to Postgres and history loads on join. Presence is live.

## Full stack with Docker

```
cp .env.example .env
docker compose up --build
```

## License

TBD.

## Deploying to a domain (sparrowapp.au)

The production overlay adds a Caddy reverse proxy that serves the web app, API and
gateway on one domain over HTTPS, and builds the web client with the public URLs.

Requirements: the domain resolves to the host, and ports 80 and 443 are reachable
from the internet so Caddy can obtain a certificate. Set real secrets in `.env`
(SESSION_SECRET, GATEWAY_TOKEN_SECRET).

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
docker compose exec api pnpm --filter @sparrow/db push
```

Routing (in infra/Caddyfile): `/` serves the web client, `/api/*` goes to the API
(prefix stripped), and `/ws` is the gateway WebSocket. To change the domain, edit
infra/Caddyfile and the VITE_* build args in docker-compose.prod.yml.

## Expose it on sparrowapp.au with a Cloudflare Tunnel (dev from your own machine)

The web client auto-detects its host: on localhost it talks to localhost, on
sparrowapp.au it talks to api.sparrowapp.au and ws.sparrowapp.au. So you can run
the normal dev stack and tunnel it, no rebuild.

One-time setup:

1. Add sparrowapp.au to Cloudflare and switch its nameservers at your registrar to
   the pair Cloudflare gives you. Wait until the domain shows Active.
2. Install cloudflared: `winget install Cloudflare.cloudflared`
3. `cloudflared tunnel login` (pick sparrowapp.au in the browser)
4. `cloudflared tunnel create sparrow` (note the tunnel id)
5. Put the id and credentials path into `infra/cloudflared/config.yml`.
6. Point the hostnames at the tunnel:
   ```
   cloudflared tunnel route dns sparrow sparrowapp.au
   cloudflared tunnel route dns sparrow www.sparrowapp.au
   cloudflared tunnel route dns sparrow api.sparrowapp.au
   cloudflared tunnel route dns sparrow ws.sparrowapp.au
   ```

Run it (with `pnpm dev` already running):

```
cloudflared tunnel --config infra/cloudflared/config.yml run sparrow
```

Then https://sparrowapp.au serves the app, with Cloudflare providing HTTPS. No port
forwarding needed.
