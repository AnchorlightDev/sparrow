# Changelog

What changed in each release of Sparrow, newest first. Versions follow [semantic versioning](https://semver.org): before 1.0, a minor version may change how things work.

## Unreleased

### Added

- The Android app has its own notification sound, a short and quiet chirp, and new messages pop up on screen. Change or silence it in the phone's settings, under Sparrow, Notifications, Messages and alerts.

### Changed

- Profile is now called Profile and settings, in the menu on your picture. While notifications are off, you can turn them on from that menu, or under Notifications in a nest's menu. The window has more room, with a part each for notifications, your profile and your account, and fills the screen on phones.
- The Android app runs Sparrow by itself, instead of through Chrome or another browser, so the browser's "Running in" notice is gone. You will need to sign in once more, and it asks to turn notifications on after you sign in. If they arrive twice, end the old sign-in under Your devices in your profile.

### Fixed

- A phone that had just installed Sparrow could stop getting notifications for good. Now it keeps trying, and signs up again each time you come back to Sparrow.
- Notifications in the Android app no longer show the web address beside Sparrow's name.

## 0.3.0 (2026-12-30)

### Added

- Sparrow is now open source, under the AGPL-3.0 licence. You can host your own on your own server and domain: see the guide at https://anchorlight.dev/docs/products/sparrow/self-hosting. The sign-in screen has a Source code link.
- Hosting your own needs only a domain and a few settings in `.env`. Set `SPARROW_DOMAIN`, `SPARROW_OPERATOR` and `SPARROW_CONTACT`, and the Terms and Privacy Policy name you as the one who runs it.
- Drag channels and categories with a mouse to rearrange them, or to move a channel into another category. Move up and Move down are still there for phones and keyboards.
- Drag roles into order. A role has authority over the roles below it, and this replaces typing a number.
- Give someone a role from their profile, if you are allowed to give that role.
- Each role has a People tab: see who has it, add people by name, or take it away.
- A Blocked label on people you have blocked, in the member list and on their profile.
- Pictures open and close with a short animation, unless your device asks for less motion.
- Apps: post into a channel from GitHub, a game server or anything else that can call a web address. Staff with the new Manage apps permission add one under Apps in Nest settings and get a secret link for it. Its messages carry an App label, and everyone in the nest can see which apps are there. Up to 10 in a nest.
- Follow a nest's events in Google, Apple or Outlook calendars with your own private link, at the bottom of the Events window. New events, changes and cancellations turn up there by themselves. The link stops working when you leave the nest.
- Wardens and keepers can switch an app off from the Aviary.
- Add an event to Google Calendar, or save a file that phone and computer calendars can open. For a repeating event, each date can be added on its own.
- Hide a picture or video when you send it. It stays covered, and is not downloaded, until someone taps it.
- With Songbird, a nest's owner can add a banner. It shows behind the nest's name and on its invites. Aviary staff can take one down.
- With Songbird, a nest's owner can write a message for the people they invite. It shows on the invite, and in other apps when a link is shared.
- People with Songbird have a mark beside their name in the member list and a Songbird badge on their profile, for everyone in their nests to see.
- Kick someone from the menu on their name. They leave the nest but can come back with an invite. Staff tools already had this, called Remove, and now says Kick too.
- Messages can have headings, bulleted and numbered lists, underlined words and named links, such as `[our rules](https://example.com)`. The site a named link opens is always shown beside it.
- Buttons for formatting. Select some of what you are writing to see them, or choose + then Format text to keep them open. Ctrl+B and Ctrl+I work too, or Command on a Mac.

### Changed

- One Nest settings window holds everything about a nest: overview, roles, invites, rules, filters, emojis and stickers, and apps. Roles, rules and filters moved there from Staff tools, which keeps reports, requests, members, counts and the log.
- A new sign-in screen, with a button to show your password, and it works better with password managers.
- A nest's picture is shown whole in a rounded square, so a wide or tall logo is no longer cut off. Pictures added before this were already cropped, so add yours again to see all of it.
- The Terms say Sparrow is open source software that anyone can host.
- The website moved to its own repository, and the app's web server now serves only the app, at any address.
- The Privacy Policy says that keepers and wardens can open any channel, that each time is logged, and that keepers can see account email addresses. It also covers calendar apps that follow a nest's events.
- The loading, sign-in, Terms and Privacy pages now come in light as well as dark. Until you choose one in Sparrow, it uses whichever your device does.
- The general channel no longer sits in a built-in System category. It starts outside any category, and you can drag it, or file it under a category, like any other channel.
- The channel list, replies, search, pins and notifications show the words of a message without its formatting marks.

### Fixed

- Server logs no longer keep the words people search for, or the codes in emailed links.
- The event form no longer says reminders only arrive while Sparrow is open.
- The screen for a suspended account says who to contact.
- On phones Sparrow opens on your list of conversations. It used to open inside one, and going back before touching anything closed the app, so it had to load again.
- Tapping the back arrow twice no longer loads the whole app again.
- Logging out no longer says you have been signed out, as if it were a surprise.
- Someone kicked while they were offline stayed in everyone's member list until it was reloaded, and kicking them again said "No such member".

## 0.2.0 (2026-12-24)

### Added

- Choose what you are notified about in each nest: all messages, only mentions, or nothing, with a different choice for any channel. It is under Notifications in the nest's menu.
- Nest owners are notified about every message, and when someone joins, unless they choose otherwise. Everyone else still starts on mentions.
- Repeating events: every week, every two weeks, or every month by date or by weekday, such as the first Sunday. The next one appears once the last is over, at the same local time when daylight saving changes. Cancel just one, or all of them.
- A calendar in the Events window: a month at a time, with a dot for each event and the coming dates of repeating ones. Tap a day to see what is on, or to start a new event on it.
- Set up two-factor sign-in with emailed codes, with nothing to install. An authenticator app is still there for people who use one, and can now be opened, or its key copied, on the same phone, with links to install one.
- Setting up two-factor can be put off three times. After that it is needed to log in. Keepers and wardens cannot put it off.
- Staff get a notification when someone reports something, even with Sparrow closed, and tapping it opens the reports. If a nest has nobody else to deal with it, keepers and wardens are told instead.
- A proper report form with reasons to pick from, and you can report a person as well as a message.
- Sign-in security, in your profile: turn two-factor on, switch between email and an app, move to a new app, or get new recovery codes. It asks for your password, and emails you when something changes.
- An email when a device you have not used before signs in to your account.
- A picture for each nest, set in the nest's settings by its owner or anyone who can change them. It shows in the bar along the top and on invites. The Aviary can take one down.
- Download my data, in your profile: a file with your account, messages, links to your files, sign-ins, warnings and more.
- Delete my account, in your profile. It asks for your password, then removes your messages, files and everything else tied to you, and stops Songbird from renewing. Your username is held for 30 days so nobody can pose as you.
- Block someone, from their name, a message or their profile. It replaces Ignore, follows your account to every device, and stops their notifications. Blocked people, in your profile, undoes it.
- Approve new members, in a nest's settings. People with an invite ask to join, with a note if they like, and wait until someone who can manage invites lets them in from Requests in the staff tools. Both sides get a notification.
- A web page that explains how to delete your account, and sign-up says you agree to the Terms and Privacy Policy.
- Modules, in the staff tools of each nest: switch the word filter, link filter, shouting and spam checks on or off, each with its own settings.
- The word and link filters are on in every nest unless its staff turn them off. The word filter comes with a list of slurs and a list of swear words, each with its own switch, and catches disguised spellings such as numbers for letters. It all runs on your own server. The link filter blocks sites that secretly record where people are, plus any the nest adds, or every link except to allowed sites.
- The Aviary's word filter is now the System list: words and sites blocked in every nest, and Sparrow's built-in lists, where any entry can be allowed everywhere.
- Too many wrong passwords stops more guesses for 15 minutes. Devices you have used before are counted on their own, so a stranger guessing cannot lock you out of them.

### Changed

- Notifications are more reliable. A message is no longer missed because a phone was locked a moment earlier, a busy push service is tried again, and a phone given a new address by its browser keeps working while Sparrow is closed.
- Several messages in one channel share a notification that shows the last few, and it goes away once you read them.
- On phones, the bar along the top shows a picture for each nest without its name, so the open nest is never cut off.
- Reading a channel on one device keeps your other devices quiet about it, except for mentions.
- A new look, in forest greens or on warm paper. Your nests and your picture sit in a bar along the top, channels are a list of conversations that shows the latest message in each, and your own messages are on the right.
- On phones, that list is a screen of its own, and the back button takes you to it.
- Your profile, status, and light or dark colours are in one menu, behind your picture. Threads, pinned messages and channel settings are in one menu too.
- Buttons, text boxes, dropdowns, tick boxes and switches share one new look, with bigger buttons on phones. The main thing to do in each window now stands out, and Close and Cancel are easier to press.
- Menus, windows and pop-ups open and close smoothly, and the menu for a message has bigger buttons on phones. Devices set to reduce motion skip this.
- Your time zone is only on your profile if you turn it on, and turning it off removes it from Sparrow. Before, saving your profile added the one your device uses.
- iPhone photos (HEIC) have their location and other hidden details removed, like other photos. When sent from an iPhone they become ordinary pictures that everyone can see, instead of files to download.
- Deleted messages are removed from the server for good after 30 days, unless a report about one is still open. Before, they were hidden but kept.
- The Privacy Policy explains how long deleted messages and reports are kept, and how to download your data or delete your account yourself.
- Premium is now called Songbird.
- Messages can be up to 1,000 words, or 3,000 with Songbird. The limit was 4,000 characters.
- On phones, a longer message gets the full width of the screen, with the buttons underneath.

### Fixed

- A report now stays, without a name on it, when the person who made it deletes their account.
- Location and other hidden details are now removed from PNG and WebP pictures and MP4 and MOV videos too, not only JPEG photos. This applies to files uploaded from now on.
- Holding a message on a phone no longer selects its text behind the menu. Copy text is in the menu.
- The newest messages stay in view while the message box grows.
- On phones, messages that arrive while you are looking at the list of conversations are no longer marked as read, and a mention alerts you.
- On phones, the back button closes the window that is open instead of leaving what is behind it, or Sparrow itself.
- A photo or a message made to waste the server's time can no longer hold everyone up.
- Links to pages such as sparrowapp.au/delete-account work without a slash at the end.
- When only some sites are allowed, a link next to a comma, bracket or bold text is no longer refused, and a blocked site can no longer be disguised.
- Everyday phrases such as "spic and span", and two words found in the Bible, are no longer refused by the built-in word lists.
- Staff see what a reported message said when it was reported, even if it was edited or deleted afterwards.
- Someone whose nest was closed by the Aviary can still delete their account.
- Signing out without a connection stops notifications on that device.
- Someone you blocked no longer adds to your mention count.
- Following a link to a message that is gone shows the channel instead of an empty page.
- Your role and the nest's rules are up to date again after a lost connection.
- Suspending someone, or deleting an account, ends a subscription at once if its last payment failed, so the card is not tried again.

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
