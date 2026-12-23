# Changelog

What changed in each release of Sparrow, newest first. Versions follow [semantic versioning](https://semver.org): before 1.0, a minor version may change how things work.

## 0.1.0 (2026-12-24)

The first release. Sparrow is in beta.

### Added

**Accounts**
- Sign up with a confirmed email address, reset a password by email, and pick a unique username that can change every 30 days.
- Two-factor sign-in for everyone, with an authenticator app, emailed codes or recovery codes.
- Your devices: see where you are signed in, and sign out one or all of the others.
- Profiles with a picture, bio, time zone, status and custom status line. Everyone starts with a Pip in their own colour.

**Chat**
- Text channels with full history, replies, threads, reactions, pins, editing, formatting and typing indicators.
- Pictures, video, audio and files, kept on your own server and shared by signed links.
- Polls, and events with replies and a reminder 15 minutes before.
- Search, with filters such as `from:`, `in:` and `has:`, and a quick channel switcher.
- Unread markers, mentions, @everyone and @here, and push notifications while Sparrow is closed.

**Nests**
- Many communities on one Sparrow, each with its own owner, channels, categories, roles, rules and members.
- Custom roles with permissions, and a choice of which roles can see or post in each channel.
- Invite links with an expiry and a limit on uses, and a preview card when posted in Discord and other apps.
- Emojis and stickers that members upload.
- Announcement channels, staff-only channels and slow mode.

**Keeping people safe**
- Reports, warnings, mutes, removals and bans, with a log of what staff do.
- A word filter, and automatic checks for links, shouting and spam.
- Ignore someone to hide their messages.
- The Aviary, where keepers and wardens look after every nest.

**Premium**
- An optional monthly membership through Stripe, or given by keepers: profile banners, more than one nest, and more emojis and stickers. It is off until Stripe is set up.

**Running it**
- Docker images for the API, gateway and website that run without root.
- An installable web app that updates itself, and a public website with terms and a privacy policy.

### Security

- Nobody can give out a permission they do not have themselves.
- Two-factor codes have a limit on wrong guesses. Codes and emailed links work once.
- Confirming an email address needs a button press, so mail scanners cannot do it by opening the link.
- In production, the servers refuse to start without a proper `GATEWAY_TOKEN_SECRET`.
- With Docker Compose, the database can only be reached from the same computer.

### Known issues

- Photo location data is removed from JPEG files only, not PNG or WebP.
- Sign-ins end after 7 days, even for people who use Sparrow every day.
