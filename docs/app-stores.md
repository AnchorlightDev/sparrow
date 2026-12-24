# Getting Sparrow into the app stores

What Google Play and the App Store need, what is done, and what is left. Checked against both stores' own pages in December 2026. Rules change, so check the links again before submitting.

## How each app is made

| | Google Play | App Store |
| --- | --- | --- |
| Kind of app | A thin Android app that shows app.sparrowapp.au full screen (a Trusted Web Activity) | An iPhone app around the same web app (Capacitor), with Apple's own notifications |
| ID | `dev.anchorlight.sparrow` (cannot be changed after the first upload) | `dev.anchorlight.sparrow` |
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
| New personal developer accounts | | 12 testers for 14 days in a row | **Needed**: the Google account is a personal one |
| Trader status | | Declared by 1 February 2027 | To do, in Play Console |
| Recent Android version | | API level 36 | Done |

## Decisions still needed

1. **Minimum age.** The Terms allow under 18s with a parent's permission, and sign-up does not ask for an age. Australia's Social Media Minimum Age rules, both stores' age questions and Google's age screen all depend on this. Get legal advice before choosing.
2. **Apple developer account.** An organisation account shows the business name, but needs proof of the organisation. The Google account stays personal (decided December 2026).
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
- **Encrypted while being sent:** yes. **Can be deleted:** yes. Deleted messages are gone from the server after 30 days.

## Notes for reviewers

Reviewers need a working account with two-factor put off, in a nest with a few messages. Make it just before submitting, and enter it in each store's review form. Do not keep it in this repository.

## Still to do

- [ ] Decide the minimum age and update sign-up and the Terms
- [x] Google developer account
- [ ] Apple developer account
- [x] Android project, in `apps/android`, built by GitHub
- [x] Upload key, saved in GitHub
- [x] First upload to Google Play (build 7, internal testing, 24 December 2026), and Google's fingerprint in `.well-known/assetlinks.json`
- [ ] iPhone project, Apple notifications, and `.well-known/apple-app-site-association`
- [x] Google Play pictures: five phone screenshots, the banner (Google calls it the feature graphic) and the icon, in `docs/store/google-play`. The people in them are made up
- [ ] App Store screenshots, from the iPhone app
- [ ] Test on a real Android phone and a real iPhone

## Putting the Android app on Google Play

The app is only a frame, in `apps/android`. Everything people see comes from the website, so most updates never need a new upload. GitHub builds it when that folder changes: see the Android workflow under Actions. The newest files are on the repository's Releases page, under Android test build.

1. **Make the upload key**, once, from the repository folder. It saves the key in GitHub, shows no secrets, and prints a fingerprint.

   ```powershell
   ./scripts/android-upload-key.ps1
   ```

2. **Run the Android workflow again** with Re-run all jobs on its last run. The Releases page then also has `Sparrow-google-play.aab`, which is signed.
3. **Create the app in Play Console**, and upload the `.aab` to Internal testing.
4. **Copy Google's fingerprint** from App integrity, App signing. Google signs what people install with its own key, so this one is different from the upload key's.
5. **Link the website to the app**: put both fingerprints in `apps/web/public/.well-known/assetlinks.json` and deploy. An app signed with any other key still works, but shows the website's address along the top, and links do not open in it by themselves. Both are there now. Test builds (`Sparrow-test.apk`) have a new key each time, so they show the address.

   ```json
   [{
     "relation": ["delegate_permission/common.handle_all_urls"],
     "target": { "namespace": "android_app", "package_name": "dev.anchorlight.sparrow", "sha256_cert_fingerprints": ["GOOGLE'S", "UPLOAD KEY'S"] }
   }]
   ```

6. **Try it on a phone** from the internal testing link: signing in, a notification with the app closed, tapping it, an invite link, sending a photo, and that Songbird is not offered.
7. **Run a closed test**: at least 12 people opted in for 14 days in a row. Then ask Google for production access from the Dashboard.

## Sources

- [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) and [upcoming requirements](https://developer.apple.com/news/upcoming-requirements/)
- Google Play: [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111), [user content](https://support.google.com/googleplay/android-developer/answer/9876937), [testing](https://support.google.com/googleplay/android-developer/answer/14151465), [Android version](https://support.google.com/googleplay/android-developer/answer/11926878), [payments](https://support.google.com/googleplay/android-developer/answer/9858738)
