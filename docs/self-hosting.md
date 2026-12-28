# Host your own Sparrow

Sparrow is open source. Anchorlight runs a public one at [app.sparrowapp.au](https://app.sparrowapp.au), and you can run your own on your own server, at your own address. It is the same app, with nothing held back.

This guide takes a Linux server from nothing to a working Sparrow with HTTPS.

## Before you start

**Hosting your own is right for you if** you want your community's messages, files and accounts on a server you control. In return, you look after updates, email and backups, and you are the one who answers reports and requests about people's data.

**If you would rather not run a server,** use the public Sparrow instead. You still get a nest of your own, with your own channels, roles and rules.

You need:

- A Linux server with [Docker](https://docs.docker.com/engine/install/) and its Compose plugin (version 2.24 or newer). 2 GB of memory is enough to build and run it.
- A domain name, such as `chat.example.com`, pointing at the server.
- Ports 80 and 443 open to the internet. Sparrow gets and renews its own HTTPS certificate through them.
- A [Resend](https://resend.com) account for sending email. People confirm their address from an emailed link, so nobody can post without it.

## 1. Download Sparrow

```
git clone https://github.com/AnchorlightDev/sparrow.git
cd sparrow
cp .env.example .env
```

The `master` branch holds released versions.

## 2. Fill in your settings

Open `.env` and set these. Everything else in the file can stay as it is.

| Setting | What to put |
| --- | --- |
| `SPARROW_DOMAIN` | The address people will use, without `https://`. For example `chat.example.com` |
| `SPARROW_OPERATOR` | Who runs this Sparrow: your name, or your group's. Shown in the Terms and Privacy Policy |
| `SPARROW_CONTACT` | An email address people can reach you at. Shown in the same places, and to anyone whose account is suspended |
| `GATEWAY_TOKEN_SECRET` | A long random value of your own. It signs every sign-in. Make one with `openssl rand -hex 32` |
| `RESEND_API_KEY` | The key from your Resend account |
| `EMAIL_FROM` | The address email comes from, on a domain you have confirmed with Resend |

Keep `.env` private. Anyone with `GATEWAY_TOKEN_SECRET` can sign in as anyone.

## 3. Start it

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
```

The first start takes a few minutes while it builds. After that, open `https://` followed by your domain.

Only ports 80 and 443 are opened. The database and the services behind them can only be reached from inside Docker.

## 4. Create the first account

Sign up straight away. **The first person to sign up becomes the keeper**, who runs the whole Sparrow, so do this before you share the address.

Keepers must set up two-factor sign-in when they first log in. After that you land in the home nest, which everyone who signs up joins. Rename it and add a picture under Nest settings.

To make someone else a keeper later, use the Aviary, or put their email address in `ADMIN_EMAILS` in `.env` and restart.

## Looking after it

### Updates

```
git pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
```

The database is brought up to date by itself each time the API starts. Read [CHANGELOG.md](../CHANGELOG.md) first: before version 1.0, an update may change how something works.

### Backups

Sparrow does not make backups for you yet. Two things hold everything: the database, and the folder of uploaded files.

```
docker compose exec -T postgres pg_dump -U sparrow sparrow > sparrow-backup.sql
docker compose cp api:/data/uploads ./uploads-backup
```

Run both on a schedule and keep the copies on another computer. Try restoring one before you need to.

### Logs

```
docker compose logs -f api
```

The logs never hold the words people search for or the codes in emailed links.

## Things that are yours to decide

- **Terms and Privacy Policy.** The ones built in name you as the operator, using `SPARROW_OPERATOR` and `SPARROW_CONTACT`. They were written for a community in New South Wales, Australia, and are a starting point only. Check them against the law where you and your members are. The text is in `apps/web/src/legal.ts`.
- **Young people.** Sparrow is built with families in mind, but you set the rules for your own. Decide who may join, and say so in your rules.
- **Reports.** Keepers and wardens are told when something is reported and nest staff cannot deal with it. Make sure someone is watching.
- **Selling Songbird.** Optional, through your own Stripe account. See [the README](../README.md#selling-songbird).

## How it fits together

Caddy answers on your domain and passes each request to the right service:

| Address | Goes to |
| --- | --- |
| `/api/...` | The API |
| `/ws` | The gateway, which carries live messages |
| Everything else | The web app |

To use something other than Caddy, send those three paths to ports 3001, 3002 and 8080 on the `api`, `gateway` and `web` services, and remove `/api` from the front of the path before it reaches the API. [infra/Caddyfile](../infra/Caddyfile) shows how.

Sparrow also works with separate addresses: the app at `app.example.com`, the API at `api.example.com` and the gateway at `ws.example.com`. The app works those out from its own address, so leave `VITE_API_URL` and `VITE_GATEWAY_URL` empty when you build it. This is how the public Sparrow runs.

## The licence, and your changes

Sparrow is under the [GNU Affero General Public License, version 3](../LICENSE). You may use it, change it and share it. If you change the code and let people use your version over a network, you must offer them the source of your version.

The sign-in screen has a Source code link for this. It points at the original code. If you have changed yours, set `SPARROW_SOURCE_URL` in `.env` to where your version can be found, and rebuild.

## What Sparrow does not do yet

No voice, video or screen sharing, no private messages between two people, no end-to-end encryption, and no iPhone app. Its security has not been audited by an outside party. The README keeps [the full list](../README.md#status).

## Getting help

Open an issue on [GitHub](https://github.com/AnchorlightDev/sparrow/issues). Please do not post secrets or anyone's personal details there.
