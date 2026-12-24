# Google Play listing

Ready to paste into Play Console. Limits and rules checked on Google's help pages on 24 December 2026.

## Main store listing

**App name** (30 characters at most)

```text
Sparrow: Community Chat
```

**Short description** (80 characters at most)

```text
A private home for your community. No ads, no tracking.
```

**Full description** (4,000 characters at most)

```text
Sparrow is a calm place for your community to talk.

Start a nest for your church, club, class or group of friends, and bring people in with an invite link. Each nest has its own channels, events, roles and rules.

Talk

- Channels, replies and threads that keep conversations easy to follow
- Photos, videos and files
- Polls, reactions, and emojis and stickers your members add
- Search, pinned messages and announcement channels

Get together

- Events with replies, so you know who is coming
- Events that repeat every week, two weeks or month
- A calendar of what is on
- A reminder 15 minutes before

Hear only what you want

- All messages, only mentions, or nothing, for each nest and channel
- Your other devices stay quiet while you read on one

Look after each other

- Report a message or a person, and block anyone
- Filters for bad language and harmful links, on from the start
- Approve new members before they join
- Roles, slow mode, warnings and bans for the people who run a nest

Your account, your data

- Two-factor sign-in, and an email when a new device signs in
- Location details are removed from photos and videos in common formats
- Download your data or delete your account in the app

Sparrow has no ads, does not track you, and does not sell your information.

Made by Anchorlight, an independent software company: anchorlight.dev

Questions or ideas: hello@sparrowapp.au
```

**What's new** (500 characters at most)

```text
- Events can repeat, with a calendar to see what is on
- Choose your notifications for each nest and channel
- A new look, with bigger buttons
- Approve new members before they join
- Report or block a person, download your data, or delete your account
```

## Pictures

All in this folder. The people and messages in them are made up.

| File | Use | Description for screen readers (140 characters at most) |
| --- | --- | --- |
| `icon.png` | App icon, 512 x 512 | |
| `banner.png` | Feature graphic, 1024 x 500 | Sparrow: a private home for your community. Channels, events and polls. No ads, no tracking. |
| `1-chat.png` | Phone screenshot 1 | A chat about a picnic, with replies, a reaction and a poll about the time |
| `2-conversations.png` | Phone screenshot 2 | The list of conversations in a nest, with the latest message in each |
| `3-events.png` | Phone screenshot 3 | A month calendar with events marked, and a weekly music practice below |
| `4-notifications.png` | Phone screenshot 4 | Choosing all messages, only mentions or nothing for a nest and each channel |
| `5-report.png` | Phone screenshot 5 | The form for reporting a person, with reasons to pick from |

## Store settings

| Question | Answer |
| --- | --- |
| App or game | App |
| Category | **Communication** is the closer match, as Sparrow is for talking with people you know |
| Email | hello@sparrowapp.au |
| Website | https://sparrowapp.au |
| Privacy policy | https://sparrowapp.au/privacy/ |

Choosing **Social** instead also brings in Google's Child Safety Standards: a public page, a named contact and a declaration. The page is worth having either way. A draft is written, but not published yet.

## App content forms

The wording of the questions can differ a little in Play Console.

| Form | Answer |
| --- | --- |
| Ads | No ads |
| Sign-in details | Needed: everything is behind a login. See "For reviewers" |
| Government app | No |
| Financial features | None |
| Health | No health features |
| News | No |
| Advertising ID | Not used |
| Target audience | **Waiting on the minimum age**, see below |
| Content rating | Answer as below |

**Target audience.** The Terms allow under 18s with a parent's permission. Whatever is ticked here has to match the Terms and sign-up, so all three wait for the minimum age decision. Ticking any group under 13 brings in Google's Families rules.

**Content rating.** For a communication or social app:

- People can talk to each other and share pictures, videos and files: yes
- People can block others, and report people and messages: yes
- Messages are moderated: yes, by filters and by the staff of each nest
- Shares a person's location with others: no
- Sells digital goods in the app: no
- Violence, sexual content, drugs or gambling supplied by the app itself: none

## Data safety form

Internal testing does not need this form. A closed test does.

- Collects data: **yes**. Shares data with other companies: **no**. Resend (email), Cloudflare (network) and the notification services only work on our behalf.
- Encrypted while being sent: **yes**
- People can ask for their data to be deleted: **yes**, at https://sparrowapp.au/delete-account/

| Type of data | What it is in Sparrow | Required or optional | Why |
| --- | --- | --- | --- |
| Name | Display name | Required | App functionality, account management |
| Email address | For signing in and account emails | Required | App functionality, account management, security |
| User IDs | Username and account number | Required | App functionality, account management |
| Other info | Bio, time zone, status line | Optional | App functionality |
| Other in-app messages | Messages and replies | Required | App functionality, security (reports) |
| Photos, Videos | Uploads, profile and nest pictures | Optional | App functionality |
| Audio files | Sound files people upload | Optional | App functionality |
| Files and docs | Files people upload | Optional | App functionality |
| Other user-generated content | Polls, events, reactions, emojis and stickers | Optional | App functionality |
| In-app search history | Search words, which the server's own log records for now | Optional | App functionality |
| Other actions | What has been read, votes and event replies | Required | App functionality |
| Device or other IDs | A random code for each browser, and the address notifications are sent to | Required | Security, app functionality |

Not collected: location, contacts, phone number, payment details, health, browsing history, crash logs, or anything for advertising or analytics. None of it is "processed ephemerally".

## For reviewers

Paste into the sign-in details once the account exists. Keep the password out of this repository.

```text
Sparrow is a community chat app. Log in with the email address and password given here.

The account is already in a nest with sample messages. From there you can:
- open a channel and send a message
- open Events
- hold a message, or tap a person's name, to report or block them
- open your picture in the top corner, then Profile, to download data or delete the account

Please do not delete the account, as other reviewers use it.
```

**To solve first:** setting up two-factor can only be put off three times, so a reviewer could be locked out on their fourth sign-in, and codes sent by email will not reach them.
