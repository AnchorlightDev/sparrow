# Sparrow

Self-hosted, privacy-first chat and voice for communities. Your people, your conversations, your freedom.

Sparrow is an independent, single-tenant, self-hosted communications platform: a privacy-focused alternative to Discord, Slack and TeamSpeak. The first deployment is Crafting For Christ; every instance runs on its owner's own box, with its own accounts and data, and nothing phones home.

This is a monorepo. See the architecture and MVP spec for the full design.

## Status

Sparrow is at 0.1: text chat is live and in day-to-day use by Crafting For Christ. It runs self-hosted via Docker with real accounts, mandatory MFA, channels, moderation and owner analytics. Voice, video, screen sharing, end-to-end encryption and native clients are not implemented yet. Do not claim E2EE, voice, anonymity or audited security until those features exist and are verified.

## Roadmap

A living list. Order within each group is rough, not a commitment. Deferred items are deliberate scope decisions, not oversights.

### Shipped (0.1)

- Accounts: register and login, email verification, self-service password reset
- Mandatory multi-factor auth: authenticator app (TOTP), emailed codes, single-use recovery codes
- Usernames (unique, case-insensitive, 30-day change lock) and free-form display names
- Realtime text channels with persisted history and message grouping
- Channels: create, switch, admin rename and delete (general protected)
- Live presence (who is online)
- Moderation and safety: report a message, mute, ban, delete message, staff panel
- Owner analytics: aggregate members, messages, per-channel and 14-day activity
- Unread badges per channel and @username mentions
- Public marketing homepage, with login at /login
- Self-hosted Docker stack, Cloudflare tunnel, installable PWA

### Shipped since (0.2)

- Message editing and author deletion
- Message formatting: markdown, links, emoji
- Reactions and typing indicators
- Message search and pinned messages
- Channel categories and private or staff-only channels
- Moderator role between member and admin, with a staff alert when reports come in
- Ignore a member: hide their messages in your own view
- Slow mode and a configurable word filter

### Building next

- Image and file attachments (self-hosted storage, no third-party CDN)
- Web push notifications (mentions, replies) with per-channel notification preferences
- Per-channel permissions on top of the moderator role
- User profiles: avatar and banner upload, short bio, optional pronouns and timezone
- Timeouts, warnings, kick and restore as named moderation actions

### Community and events

- Events and calendar with RSVPs and reminders
- Announcements channels (read-only, staff post, optional @everyone and @here)
- Polls inside channels
- Reaction roles (members self-assign roles by reacting)
- Cosmetic role badges and coloured names
- Rules and onboarding channel with an agree-to-the-rules gate before posting

### Safety and moderation

- Configurable word and profanity filter
- Slow mode per channel
- Auto-moderation: link filtering, spam and caps detection
- New-member approval or age gate before access
- Timeouts (lighter than a ban) and staff alerts when a report comes in
- Block or ignore a member (hide their messages in your own view)
- Image and attachment safe-mode
- Staff audit log, anti-spam and rate limiting

### Owner and self-hosting

- Server settings UI: name, logo, theme and rules, in-app instead of .env
- Per-instance branding, so other communities can run their own Sparrow
- A setup wizard and self-hosting docs for new owners
- Data export and automated backups

### Account and security

- Account settings page: active sessions, log out other devices, login history
- Passkeys or WebAuthn as an MFA option, with trusted devices

### Later

- Voice channels (LiveKit), then screen sharing, then video, in that order
- Threaded replies
- Invites and a guided join flow
- Bot API and webhooks for community automation
- End-to-end encryption for sensitive channels

### Deferred for now (by decision)

- Direct messages (private one-to-one DMs): not planned for the current phase
- Video chat: deferred until after voice
- Screen sharing: deferred until after voice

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
