# Sparrow

Self-hosted, privacy-first chat and voice for communities. Your people, your conversations, your freedom.

Sparrow is an independent, self-hosted communications platform: a privacy-focused alternative to Discord, Slack and TeamSpeak. The first deployment is Crafting For Christ; every instance runs on its owner's own box, with its own accounts and data, and nothing phones home.

This is a monorepo. See the architecture and MVP spec for the full design.

## Words we use

- **Nest**: one community, with its own channels, members, roles and rules. One Sparrow can hold many. Everyone who signs up joins the home nest.
- **Flock**: the members of a nest.
- **The Aviary**: where the people running this Sparrow look after every nest.
- **Keeper**: runs the whole Sparrow. Can do everything in the Aviary, including deleting nests, seeing email addresses and choosing keepers and wardens.
- **Warden**: moderates the whole Sparrow. Can read any channel, handle reports, remove messages, close nests, and mute or suspend people.

A nest's owner and staff have power in that nest only. A nest ban keeps someone out of that nest; a suspension, from the Aviary, locks the account out of everything.

## Status

Sparrow is at 0.1: text chat is live and in day-to-day use by Crafting For Christ. It runs self-hosted via Docker with real accounts, mandatory MFA, channels, moderation and owner analytics. Voice, video, screen sharing, end-to-end encryption and native clients are not implemented yet. Do not claim E2EE, voice, anonymity or audited security until those features exist and are verified.

## Roadmap

A living list. Order within each group is rough, not a commitment. Deferred items are deliberate scope decisions, not oversights.

### Shipped in 0.1.0

See [CHANGELOG.md](CHANGELOG.md) for the short version.

The basics:

- Accounts: register and login, email verification, self-service password reset
- Mandatory multi-factor auth: emailed codes or an authenticator app (TOTP), with single-use recovery codes
- Usernames (unique, case-insensitive, 30-day change lock) and free-form display names
- Realtime text channels with persisted history and message grouping
- Channels: create, switch, admin rename and delete (general protected)
- Live presence (who is online)
- Moderation and safety: report a message, mute, ban, delete message, staff panel
- Owner analytics: aggregate members, messages, per-channel and 14-day activity
- Unread badges per channel and @username mentions
- Public marketing homepage, with login at /login
- Self-hosted Docker stack, Cloudflare tunnel, installable PWA

Talking and moderating:

- Message editing and author deletion
- Message formatting: markdown, links, emoji
- Reactions and typing indicators
- Message search and pinned messages
- Channel categories and private or staff-only channels
- Moderator role between member and admin, with a staff alert when reports come in
- Ignore a member: hide their messages in your own view
- Slow mode

Files, history and profiles:

- Replies with an optional ping, and threads that live under their channel
- Image, video, audio and file attachments on your own disk (`UPLOAD_DIR`), served by signed links, with location data removed from JPEG, PNG and WebP pictures and MP4 and MOV videos
- Profile pictures, statuses (online, idle, do not disturb, invisible) and a custom status line
- Unread markers, mention badges, @everyone and @here (by permission), and notifications, including while Sparrow is closed
- Full history: scroll back, jump to any message, search with `from:`, `in:`, `has:`, `before:` and `after:`
- Member list grouped by role with role colours, a channel settings dialog, topics and ordering
- Quick channel switcher (Ctrl+K), mention and emoji suggestions, multi-line messages, drafts kept per channel
- Staff audit log

Nests, the Aviary and Songbird:

- Nests: many communities on one Sparrow, each with its own owner, channels, roles, rules, word filter and audit log
- Invite links with an expiry and a limit on uses, and a preview card in Discord and other apps
- The Aviary: overview, reports from every nest, nest and people management, a system list of blocked words and sites for every nest, and a log of everything keepers and wardens do
- Remove a member from a nest without banning them
- Modules for each nest: a word filter that also catches disguised spellings, and a link filter, both on by default, plus shouting and spam checks, with an optional mute for people who keep going
- Per-channel permissions: choose which roles can see a channel and which can post in it
- Songbird membership by the month, paid through Stripe or given by keepers, which unlocks longer messages (3,000 words instead of 1,000), profile banners, owning more than one nest (up to 10), and more emojis and stickers
- Emojis and stickers that members upload to their nests: 5 of each per person for free, 50 with Songbird
- Pip as the default profile picture, in a colour of your own
- Polls in channels, with one or several choices and an end time
- Events with replies, shown in each person's own time zone, and a reminder 15 minutes before
- A way for keepers and wardens to remove someone's pictures
- Your devices: see where you are signed in, sign out one or all of the others, and have a password reset sign out everything
- Warnings: staff give a reason, the member has to say they have read it, and staff can see the history or withdraw it

### New in 0.2.0

- Events that repeat every week, every two weeks or every month, and a calendar to see them on
- Notification choices for each nest and channel: all messages, only mentions, or nothing
- Staff are notified as soon as someone reports a message or a member, even with Sparrow closed
- Two-factor sign-in by email or with an app, and a page to switch between them or get new recovery codes
- A limit on wrong passwords, and an email when a device someone has not used before signs in to their account

### Community and events

- Reaction roles (members self-assign roles by reacting)

### Safety and moderation

- New-member approval or age gate before access
- Image and attachment safe-mode

### Owner and self-hosting

- Server settings UI: name, logo, theme and rules, in-app instead of .env
- Per-instance branding, so other communities can run their own Sparrow
- A setup wizard and self-hosting docs for new owners
- Automated backups

### Account and security

- Passkeys or WebAuthn as an MFA option, with trusted devices

### Later

- Voice channels (LiveKit), then screen sharing, then video, in that order
- Threaded replies
- A guided join flow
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
- Owner-scoped. Nest staff see the counts for their own nest, and keepers and wardens see them for the whole install. There is no central Sparrow service collecting anything across installs.
- Aviary access is logged. Keepers and wardens can open any channel in any nest, staff-only ones included. Each time is written to the Aviary log, which every keeper and warden can read. Tell your members this in your privacy policy.

## Security

- Accounts use scrypt-hashed passwords (8 characters minimum) and HMAC-signed session tokens. Each token belongs to a sign-in recorded in the database, so signing out or resetting a password ends it at once. Only the kind of browser, the hash of a random key it made up, and the times are kept, never an address.
- Signing in allows 10 wrong passwords per account in 15 minutes, and 50 per network address behind Cloudflare. A browser that has signed in to the account before has its own 10, so guessing cannot lock the owner out. The address is only held in memory. A sign-in from a browser the account has not seen sends an email.
- Email verification on signup and self-service password reset, sent via the owner's configured mail provider.
- Mandatory multi-factor authentication for every account: emailed one-time codes or an authenticator app (TOTP), with single-use recovery codes as a fallback. People can put setting it up off three times, except keepers and wardens. Login is two-step and never issues a session token on a password alone.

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
```

Set `GATEWAY_TOKEN_SECRET` in `.env` to a long random value of your own (for example from `openssl rand -hex 32`). It signs every sign-in, so the API and gateway will not start on the example value. Then:

```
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
```

Routing (in infra/Caddyfile): `/` serves the web client, `/api/*` goes to the API
(prefix stripped), and `/ws` is the gateway WebSocket. To change the domain, edit
infra/Caddyfile and the VITE_* build args in docker-compose.prod.yml.

## Selling Songbird

Optional. Without it, keepers can still give people Songbird in the Aviary.

1. In Stripe, make a product called Songbird with a fixed monthly price. Copy the price ID (`price_...`) to `STRIPE_PRICE_ID`. The price people see comes from Stripe.
2. Add a webhook endpoint at your `API_URL` followed by `/stripe/webhook`, sending `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Copy its signing secret to `STRIPE_WEBHOOK_SECRET`.
3. Turn on the customer portal in Stripe and allow cancelling, so people can change card and cancel themselves.
4. Put your secret key in `STRIPE_SECRET_KEY`. Try everything with Stripe's test keys first.

Changing the price in Stripe only affects new subscribers. If a payment fails, people keep Songbird for 7 days while Stripe tries again. Suspending someone stops their subscription from renewing. Refunds are made in Stripe.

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
