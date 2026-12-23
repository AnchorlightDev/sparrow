# Getting Sparrow into the app stores

What Google Play and the App Store need, what is done, and what is left. Checked against both stores' own pages in December 2026. Rules change, so check the links again before submitting.

## How each app is made

| | Google Play | App Store |
| --- | --- | --- |
| Kind of app | A thin Android app that shows app.sparrowapp.au full screen (a Trusted Web Activity) | An iPhone app around the same web app (Capacitor), with Apple's own notifications |
| Suggested ID | `au.sparrowapp.app` (cannot be changed after release) | `au.sparrowapp.app` |
| Notifications | The ones Sparrow already sends | New work: Apple does not pass web notifications to apps like this |
| Built on | GitHub's Linux machines | GitHub's Mac machines, with Xcode 26 or later |
| Main risk | Low | Apple rejects apps that are only a website (rule 4.2), so it needs real phone features |

Build and sign on GitHub, not on a personal PC. Whoever holds the signing keys can publish as Sparrow.

## Rules and where Sparrow stands

| Rule | Apple | Google | Sparrow |
| --- | --- | --- | --- |
| Delete an account inside the app | 5.1.1(v) | Required | Done: Profile, Delete my account |
| A web page for deleting an account | | Required | Done: sparrowapp.au/delete-account |
| Report people and messages | 1.2 | Required | Done |
| Block people | 1.2 | Required | Done |
| Filter for harmful posts | 1.2 | | Done: word and link filters, on by default |
| Agree to terms before posting | | Required | Done: at sign-up |
| Contact details in the app | 1.2 | | Done: in Terms and Privacy |
| Subscriptions sold through the store | 3.1.1 | Required | Songbird is not offered in the store apps. Selling it there means adding store payments |
| Age | Age rating questions | Age screen if not for children | **Decision needed**, see below |
| New personal developer accounts | | 12 testers for 14 days in a row | Not needed for an organisation account |
| Recent Android version | | API level 36 | Set when the app is built |

## Decisions still needed

1. **Minimum age.** The Terms allow under 18s with a parent's permission, and sign-up does not ask for an age. Australia's Social Media Minimum Age rules, both stores' age questions and Google's age screen all depend on this. Get legal advice before choosing.
2. **Developer accounts.** Organisation accounts show the business name and skip Google's 12 tester rule, but need proof of the organisation.
3. **Songbird on phones.** Leave it off, or add store payments, where each store keeps a share.

## Listing text

- **Name:** Sparrow: Community Chat
- **Short description (80 characters at most):** A private home for your community. No ads, no tracking.
- **Category:** Social (Google Play), Social Networking (App Store)
- **Privacy policy:** https://sparrowapp.au/privacy
- **Account deletion:** https://sparrowapp.au/delete-account
- **Support:** hello@sparrowapp.au

**Full description**

> Sparrow is a calm place for your community to talk.
>
> Start a nest for your church, club, class or group of friends, then invite people with a link. Each nest has its own channels, events, polls, emojis and stickers.
>
> - Channels and threads that keep conversations easy to follow
> - Events with replies and reminders
> - Photos, videos and files, with location details removed from most photos and videos
> - Notifications you choose for each nest and channel
> - Reporting, blocking, and word and link filters
> - Two-factor sign-in
> - Download your data or delete your account whenever you like
>
> Sparrow has no ads and does not track you.

## Privacy answers

For Google's Data safety form and Apple's privacy labels:

- **Collected and linked to the person:** email address, name and username, messages, photos, videos, files, and an ID for each device they sign in on.
- **Used for:** running the app, account security and safety. Never advertising.
- **Tracking across other apps:** none. **Sold:** no.
- **Encrypted while being sent:** yes. **Can be deleted:** yes.

## Notes for reviewers

Reviewers need a working account with two-factor put off, in a nest with a few messages. Make it just before submitting, and enter it in each store's review form. Do not keep it in this repository.

## Still to do

- [ ] Decide the minimum age and update sign-up and the Terms
- [ ] Open the developer accounts
- [ ] Android project, signing on GitHub, and `.well-known/assetlinks.json` with the signing key's fingerprint
- [ ] iPhone project, Apple notifications, and `.well-known/apple-app-site-association`
- [ ] Store screenshots
- [ ] Test on a real Android phone and a real iPhone

## Sources

- [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) and [upcoming requirements](https://developer.apple.com/news/upcoming-requirements/)
- Google Play: [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111), [user content](https://support.google.com/googleplay/android-developer/answer/9876937), [testing](https://support.google.com/googleplay/android-developer/answer/14151465), [Android version](https://support.google.com/googleplay/android-developer/answer/11926878), [payments](https://support.google.com/googleplay/android-developer/answer/9858738)
