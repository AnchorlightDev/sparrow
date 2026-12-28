# Sparrow

A private home for your community: channels, events and polls, with no ads and no tracking.

Sparrow is community chat for churches, clubs, classes and groups of friends. Each community gets its own space, called a nest, with its own channels, members, roles and rules. It is made by [Anchorlight](https://anchorlight.dev), and it is open source.

There are two ways to use it:

- **Use the one we host.** Anchorlight runs a public Sparrow at [app.sparrowapp.au](https://app.sparrowapp.au). Sign up, start a nest and invite your people. It works in a browser or added to your home screen.
- **Host your own.** Run the same app on your own server and domain, so everything your community says stays with you. See [Host your own Sparrow](https://anchorlight.dev/docs/products/sparrow/self-hosting).

More:

- **Read about it:** [sparrowapp.au](https://sparrowapp.au)
- **See what is new:** [CHANGELOG.md](CHANGELOG.md)
- **Get help:** hello@sparrowapp.au

**Work on the code:** see [Quick start](#quick-start).

## Words we use

- **Nest**: one community, with its own channels, members, roles and rules. One Sparrow can hold many. Everyone who signs up joins the home nest.
- **Flock**: the members of a nest.
- **The Aviary**: where the people running this Sparrow look after every nest.
- **Keeper**: runs the whole Sparrow. Can do everything in the Aviary, including deleting nests, seeing email addresses and choosing keepers and wardens.
- **Warden**: moderates the whole Sparrow. Can read any channel, handle reports, remove messages, close nests, and mute or suspend people.

A nest's owner and staff have power in that nest only. A nest ban keeps someone out of that nest; a suspension, from the Aviary, locks the account out of everything.

## Status

Sparrow is in beta, at version 0.2.0, and Crafting For Christ uses it every day. An Android app is being tested on Google Play. It shows the same web app, so most updates reach it straight away.

**What works today**

- **Talking:** channels, replies, threads, reactions, polls, pinned messages, search, pictures, video, audio and files
- **Getting together:** events with replies and reminders, events that repeat, and a calendar you can follow from Google, Apple or Outlook
- **Apps:** news from GitHub, a game server or anything else that can call a web address, posted into a channel
- **Notifications:** all messages, only mentions, or nothing, for each nest and channel
- **Looking after people:** reports, blocking, warnings, mutes, bans, slow mode, approving new members, and word and link filters
- **Accounts:** email verification, two-factor sign-in, a list of your devices, downloading your data and deleting your account
- **Songbird:** an optional membership with longer messages, profile banners, more nests, and more emojis and stickers. It can be sold through Stripe or given by keepers

**What does not exist yet:** voice, video, screen sharing, private messages between two people, end-to-end encryption, and an iPhone app. Do not say Sparrow has these, or that its security has been audited, until it is true.

## What is planned

The order is rough, and not a promise.

- Reaction roles: people pick a role by reacting to a message
- An age check before joining
- Automatic backups
- Passkeys for signing in
- An iPhone app
- Voice channels, then screen sharing, then video
- An API, so apps can do more than post messages. See [the plan](docs/integrations-plan.md)
- More for people who run their own Sparrow: settings in the app instead of a file, and their own name and colours
- End-to-end encryption for sensitive channels

Private one-to-one messages are left out on purpose for now.

## Privacy and data

Sparrow is built to be a safe space for communities, including families and young people. The rules below are not optional extras; they are how the product is built, and a change that breaks one is a bug.

- First-party only. Every count and feature is worked out on Sparrow's own server, from data already in its database.
- No third-party trackers. No analytics tools, advertising pixels, fingerprinting, or outside error reporting, fonts or scripts. The web app only talks to Sparrow's own services.
- Four outside services see a little, and only what they need. Cloudflare carries traffic to and from sparrowapp.au. The email provider (Resend) sees the address an email goes to. The notification service of someone's browser or phone carries their notifications, which are encrypted so only their device can read them. Stripe handles payments, if Songbird is on sale.
- No ads, ever. Sparrow does not sell ads and does not sell or broker data.
- Owner analytics are aggregate, not surveillance. Server owners can see counts and trends (such as members, messages, and activity over the last 14 days), never per-member behaviour profiles.
- Each owner sees their own. Nest staff see the counts for their own nest, and keepers and wardens see them for the whole install. There is no central Sparrow service collecting anything across installs.
- Aviary access is logged. Keepers and wardens can open any channel in any nest, staff-only ones included. Each time is written to the Aviary log, which every keeper and warden can read. Tell your members this in your privacy policy.

## Security

- Accounts use scrypt-hashed passwords (8 characters minimum) and HMAC-signed session tokens. Each token belongs to a sign-in recorded in the database, so signing out or resetting a password ends it at once. The database keeps only the kind of browser, the hash (a one-way scramble) of a random key the browser made up, and the times. It never keeps a network address.
- The API's log, which is separate from the database, records the path of each request, but never the part after the `?`. That part can hold the words someone searched for or the code from an emailed link. The web server's log leaves it out too.
- Signing in allows 10 wrong passwords per account in 15 minutes, and 50 per network address behind Cloudflare. A browser that has signed in to the account before has its own 10, so guessing cannot lock the owner out. The address is only held in memory. A sign-in from a browser the account has not seen sends an email.
- Email verification on signup and self-service password reset, sent via the owner's configured mail provider.
- Mandatory multi-factor authentication for every account: emailed one-time codes or an authenticator app (TOTP), with single-use recovery codes as a fallback. People can put setting it up off three times, except keepers and wardens. Login is two-step and never issues a session token on a password alone.

## How it is built

- TypeScript everywhere, on Node.js
- **Postgres** stores everything, and also tells the running services when something changes
- **API** (Fastify): accounts, channels, nests, events and uploads
- **Gateway** (WebSocket): delivers messages and shows who is online, live
- **Web app** (React and Vite): also works as an installable app (a PWA)

```
apps/
  api/        The API
  gateway/    The gateway
  web/        The web app
  android/    The Android app: a frame around the web app
packages/
  db/         The database tables, and the script that creates and updates them
  shared/     Code all three services use, such as message types and filters
  tokens/     Colours, fonts and sizes
docs/         Notes for the app stores
infra/        Proxy and tunnel settings
scripts/      Build and signing helpers
```

## Quick start

You need [Node.js](https://nodejs.org) 22, [pnpm](https://pnpm.io) 9 and [Docker](https://www.docker.com).

```
pnpm install
docker compose up -d postgres
pnpm db:push
pnpm dev:app
```

Open http://localhost:5173 and create an account. No email is sent from your computer, so the link to confirm your address is printed in the terminal instead. When asked about two-factor sign-in, use an authenticator app or choose to do it later.

The services start with settings that work on your own computer. To change one, set it as an environment variable. [.env.example](.env.example) lists them all, but only Docker reads a `.env` file by itself.

## Tests

```
pnpm typecheck
pnpm test
```

Some tests need `RUN_DB_TESTS=1` set. They use a temporary database in memory, so they never touch yours. GitHub runs everything on each push.

## Run everything with Docker

```
cp .env.example .env
```

Set `GATEWAY_TOKEN_SECRET` in `.env` to a long random value of your own (for example from `openssl rand -hex 32`). It signs every sign-in, so the API and gateway will not start on the example value. Then:

```
docker compose up --build
```

This is for trying it on one computer. It has no HTTPS, so do not put it on the internet like this.

## Host your own Sparrow

The full guide is at [anchorlight.dev](https://anchorlight.dev/docs/products/sparrow/self-hosting), with the rest of the Sparrow documentation. In short: point a domain at a server with Docker, set `SPARROW_DOMAIN`, `SPARROW_OPERATOR`, `SPARROW_CONTACT`, `GATEWAY_TOKEN_SECRET` and your email settings in `.env`, then:

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
```

That adds Caddy, which serves the app, the API and the gateway on your one domain with HTTPS. The first person to sign up runs the whole Sparrow.

## How the public Sparrow is hosted

sparrowapp.au does not use the files above. It runs on Arcten, Anchorlight's hosting panel, with the app at app.sparrowapp.au, the API at api.sparrowapp.au and the gateway at ws.sparrowapp.au. **A push to the `staging` branch goes live.** `master` holds released versions, and a push to it deploys nothing.

The website at sparrowapp.au is separate from the app. It lives in its own repository, sparrow-website, and runs as its own service.

## Selling Songbird

Optional. Without it, keepers can still give people Songbird in the Aviary.

1. In Stripe, make a product called Songbird with a fixed monthly price. Copy the price ID (`price_...`) to `STRIPE_PRICE_ID`. The price people see comes from Stripe.
2. Add a webhook endpoint at your `API_URL` followed by `/stripe/webhook`, sending `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Copy its signing secret to `STRIPE_WEBHOOK_SECRET`.
3. Turn on the customer portal in Stripe and allow cancelling, so people can change card and cancel themselves.
4. Put your secret key in `STRIPE_SECRET_KEY`. Try everything with Stripe's test keys first.

Changing the price in Stripe only affects new subscribers. If a payment fails, people keep Songbird for 7 days while Stripe tries again. Suspending someone stops their subscription from renewing. Refunds are made in Stripe.

## Share your own computer through Cloudflare Tunnel

A tunnel gives a Sparrow running on your computer a public address, without opening any ports.

**Do not do this with sparrowapp.au.** Those addresses belong to the live Sparrow, and pointing them at a tunnel takes it offline. Use a different domain:

1. Add your domain to Cloudflare, and install the tunnel tool: `winget install Cloudflare.cloudflared`
2. Run `cloudflared tunnel login`, then `cloudflared tunnel create my-sparrow`.
3. Copy [infra/cloudflared/config.yml](infra/cloudflared/config.yml), and put in your own tunnel ID, credentials file and domain. Add the domain to `allowedHosts` in [apps/web/vite.config.ts](apps/web/vite.config.ts) too.
4. Point your domain, and its `api.` and `ws.` subdomains, at the tunnel: `cloudflared tunnel route dns my-sparrow api.example.com`, and so on.
5. Start Sparrow with `pnpm dev:app`, then the tunnel with `cloudflared tunnel --config your-config.yml run my-sparrow`.

The web app finds the API and gateway from the address it is opened on, so nothing needs rebuilding. `pnpm dev` starts Sparrow and the sparrowapp.au tunnel together, so use `pnpm dev:app` instead.

## Licence

Sparrow is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0).

You may use it, change it and share it. If you change the code and let people use your version over a network, you must offer them the source of your version. The sign-in screen has a Source code link for this, and hosts who change the code point it at their own with `SPARROW_SOURCE_URL`.

The name Sparrow, the logo and Pip the mascot belong to Anchorlight. If you host your own, please make clear who runs it, which `SPARROW_OPERATOR` does in the Terms and Privacy Policy.
