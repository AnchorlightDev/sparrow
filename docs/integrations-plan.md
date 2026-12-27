# Plan: API and app integrations

A plan, not a promise. Steps 1 and 2 are built and planned for 0.3.0. The rest is not started. Written 24 December 2026, updated 27 December.

## What this is for

Let other software work with a nest: post an update, react to something, or keep a calendar in step. A nest's staff choose what is connected and what it may do.

## Rules for every step

1. **A nest's staff are in charge.** An app belongs to one nest and is added by someone with a new **Manage apps** permission.
2. **An app gets as little as possible.** It starts with nothing. Staff pick what it may do and which channels it may use.
3. **People can always tell.** App messages carry an **App** label, and a list everyone in the nest can open shows each app and what it can read.
4. **An app is never a person.** It cannot sign in, use the Aviary, see email addresses, become staff or give itself more power.
5. **Keys are shown once** and only a scrambled copy is kept. Staff can replace or cancel one at once.
6. **The same limits apply.** Word and link filters, slow mode and message length all count. `@everyone` is off unless staff allow it.
7. **Everything staff change is in the audit log.** Keepers can switch any app off everywhere.

## Steps

### Step 1: post into a channel (incoming webhooks) - built

Staff create a secret link for one channel. Anything that can call a web address can then post there.

- Name and picture for each link, with a button to send a test
- `POST /hooks/<id>/<secret>` with a message, and optional title, link and colour
- Accept the format GitHub sends, so a repository works by pasting the link
- 30 posts a minute for each link, and 10 links in a nest

```bash
curl -H 'Content-Type: application/json' -d '{"message": "It was down for 4 minutes.", "title": "The server is back up", "link": "https://example.com", "colour": "#2DA44E"}' 'https://api.sparrowapp.au/hooks/<id>/<secret>'
```

Only `message` or `title` is needed. From GitHub, Sparrow shows pushes to branches, releases, issues, pull requests and failed workflow runs, and skips the rest.

This helps first with: GitHub releases, server up and down alerts, Arcten deploys, Minecraft chat and join messages, and Zander announcements. It can only write, so it cannot leak anything.

### Step 2: a live calendar for each nest - built

A private link that Google, Apple and Outlook calendars can follow. When an event changes or is cancelled, calendars catch up by themselves, usually within a day. Each person gets their own link, which stops working when they leave the nest.

This fixes the main limit of the "Add to your calendar" buttons, whose copies never change.

### Step 3: the API

An app gets a key, and uses `https://api.sparrowapp.au/v1`. The app's own routes stay private, so the web app can keep changing without breaking anyone.

| Group | First version |
|---|---|
| Channels | List the ones the app may use |
| Messages | Send, edit and delete its own. Read only if staff allow it |
| Events | List, create, change and cancel |
| Members | Names, pictures and roles. Never email addresses |
| Roles | Give or take chosen roles, always below the staff ones |

It also needs clear error codes, limits for each key, pages of results, and full reference docs on anchorlight.dev.

### Step 4: tell apps when something happens (outgoing webhooks)

Sparrow calls the app's address when someone joins, an event changes, or a message is posted in a channel it may read. Each call is signed so the app can check it is real, and tried again if it fails. An address that keeps failing is switched off and staff are told.

### Step 5: commands and a directory

- Slash commands, such as `/server`, answered by an app
- **Add to a nest** links, so an app can be used by many nests
- A small directory of apps Anchorlight has checked
- **Sign in with Sparrow**, only if there is a real need

Live bots that stay connected all the time can wait. Steps 3 and 4 cover most uses with far less to keep running.

## Integrations worth making first

| Integration | Needs | What people get |
|---|---|---|
| GitHub | Step 1 | Releases and changes in a channel |
| Minecraft plugin | Step 1, then 4 | Server chat in Sparrow, then Sparrow chat in the game |
| Zander | Steps 1 and 3 | Announcements, events, and matching ranks and roles |
| Gracewave | Steps 1 and 3 | "Service starting soon", and the service as an event |

## How it fits the code

- **Sending.** Today a message can only be sent over the live connection, by `handleSend` in `apps/gateway/src/index.ts`. App messages are checked and saved by `apps/api/src/apps.ts`, which then tells the gateway through the existing Postgres events (`message.posted`), and the gateway shows them to people.
- **Who wrote it.** Apps have their own `apps` table, and a message has either a person or an app, never both. The other way, a hidden user account for each app, looked quicker. But about 40 places read the people and membership tables, and missing one could count an app as a member or let it act as one.
- **Tables.** `apps` and `calendar_links` exist. Later steps add permissions and channels for each app, and `app_deliveries` for retries, cleared after 7 days.
- **Calling other people's addresses.** Step 4 must refuse private and internal addresses, check again after looking the name up, not follow redirects, and give up after 10 seconds. Otherwise an app could use Sparrow to reach things inside the server.
- **Links in the log.** The secret in a webhook link is part of its path. The API log hides it, along with the one in calendar links (`apps/api/src/log.ts`).
- **Privacy.** An app that reads messages sends them outside Sparrow. Before step 3 can read messages, the Privacy Policy has to say so and members have to be able to see it.

## Decisions

1, 3 and 4 were agreed on 27 December 2026. 2 is still to be decided before step 3.

1. **What goes first?** Suggested: steps 1 and 2 as version 0.3.0.
2. **May apps read messages at all?** Suggested: yes, from step 3, off by default, one channel at a time, and shown to everyone in that channel.
3. **Free or Songbird?** Suggested: webhooks and the calendar are free. Decide on limits for the API once people use it.
4. **Who can add one?** Suggested: nest owners and administrators to begin with, through the new permission.

## Not in this plan

Reading private information across nests, apps that act as a person, paid apps, and moving messages in from other chat apps.
