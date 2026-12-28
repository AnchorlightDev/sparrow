// The Terms and Privacy Policy shown inside the app. The website has its own copies in
// the sparrow-website repository (public/terms and public/privacy): change both together, so they always match.
// This is a starting template, not legal advice. Have an Australian solicitor
// review it, and fill the [bracketed] placeholders, before relying on it.

export interface LegalSection { h: string; body: string[]; }
export interface LegalDoc { title: string; updated: string; intro: string[]; sections: LegalSection[]; }

// Who runs this Sparrow, and how to reach them. Someone hosting their own sets these in .env.
const OPERATOR = (import.meta.env.VITE_OPERATOR as string) || "Anchorlight";
export const CONTACT = (import.meta.env.VITE_CONTACT as string) || "hello@sparrowapp.au";
const UPDATED = "28 December 2026";

export const TERMS: LegalDoc = {
  title: "Terms of Service",
  updated: UPDATED,
  intro: [
    `These Terms govern your use of the ${OPERATOR} community on Sparrow (the "service"). Sparrow is open source software that anyone can host, and this community is operated by ${OPERATOR} ("we", "us"). By creating an account or using the service, you agree to these Terms.`
  ],
  sections: [
    { h: "Who can use the service", body: [
      "The service is a community space that may include children and teenagers. If you are under 18, you must have permission from a parent or guardian to use the service, and they accept these Terms on your behalf. We may set a minimum age or require additional consent for younger members.",
      "You are responsible for keeping your account details secure. Multi-factor authentication is required, and you are responsible for activity that happens under your account."
    ] },
    { h: "Acceptable use", body: [
      "This is meant to be a safe and welcoming space. You agree not to: harass, bully, threaten or abuse others; post hateful, violent, sexual or otherwise harmful content; post content that sexualises, endangers or exploits a child in any way; share illegal content or encourage illegal acts; spam, scam or impersonate others; or attempt to break, probe or bypass the security of the service.",
      "We take the safety of young people seriously. Content or behaviour that grooms, isolates or endangers a minor will be removed and reported to the appropriate authorities."
    ] },
    { h: "Your content", body: [
      "You keep ownership of what you post. By posting, you give us permission to store and display your content within the community so the service can work. You are responsible for what you post, and you confirm you have the right to post it."
    ] },
    { h: "Moderation", body: [
      "To keep the community safe, our staff may remove content, and mute, suspend or ban accounts, at their discretion, including without prior notice where needed to protect members. We may also act on reports from members."
    ] },
    { h: "Availability", body: [
      "The service is provided on an as-is and as-available basis. We do not guarantee it will always be available, uninterrupted or error-free, and we may change or discontinue features."
    ] },
    { h: "Liability", body: [
      "To the maximum extent permitted by law, we are not liable for any loss or damage arising from your use of the service. Nothing in these Terms excludes, restricts or modifies any guarantee, right or remedy you have under the Australian Consumer Law that cannot lawfully be excluded."
    ] },
    { h: "Suspension and termination", body: [
      "You may stop using the service at any time. We may suspend or end your access if you breach these Terms or to protect the community. Some information may be retained as described in our Privacy Policy or as required by law."
    ] },
    { h: "Governing law", body: [
      "These Terms are governed by the laws of New South Wales, Australia, and you submit to the non-exclusive jurisdiction of the courts of that state."
    ] },
    { h: "Changes", body: [
      "We may update these Terms from time to time. We will update the date above, and continued use after a change means you accept the updated Terms."
    ] },
    { h: "Contact", body: [
      `Questions about these Terms can be sent to ${CONTACT}.`
    ] }
  ]
};

export const PRIVACY: LegalDoc = {
  title: "Privacy Policy",
  updated: "28 December 2026",
  intro: [
    `This policy explains how ${OPERATOR} ("we", "us") handles personal information for our community on Sparrow. We handle personal information in line with the Privacy Act 1988 (Cth) and the Australian Privacy Principles (APPs). Each Sparrow is run by whoever hosts it, so your information is stored on our own server, not on a central Sparrow service.`
  ],
  sections: [
    { h: "What we collect", body: [
      "Account information: your email address, username, display name, and a securely hashed version of your password.",
      "Content you create: messages, reactions, pictures and files, answers to polls and events, and the channels you take part in.",
      "Security information: your two-factor authentication secret and hashed recovery codes (used only to verify your sign-in), the kind of browser you sign in with, a random code your browser keeps so we can recognise a device you have used before and email you about one you have not, and limited technical information such as connection details, used to keep the service secure and prevent abuse.",
      "We collect only what we need to run the community and keep it safe. We do not use advertising trackers, pixels, fingerprinting or third-party analytics."
    ] },
    { h: "How we use it", body: [
      "To create and secure your account, deliver your messages, operate the community, keep members safe through moderation, and send essential emails such as verification and password resets.",
      "We do not sell your personal information, and we do not use it for advertising."
    ] },
    { h: "Who we share it with", body: [
      "We do not share your personal information except as needed to run the service. Some external providers process limited information on our behalf: our email provider (Resend) delivers verification and password-reset emails, which means your email address passes through it; Cloudflare carries network traffic to and from the service; and if you turn on notifications, the company behind your browser or phone (such as Google, Apple, Mozilla or Microsoft) delivers them. Notifications are encrypted so that only your device can read them. If you follow a nest's events from a calendar app, the company behind it (such as Google, Apple or Microsoft) reads the names, times, places and descriptions of those events through your private link, but not who is going. These providers may process information outside Australia (APP 8). We do not disclose your personal information to anyone else, except where required or authorised by law."
    ] },
    { h: "Children and young people", body: [
      "This community may include children and teenagers, and their safety is a priority. We ask that a parent or guardian consents to a young person's use of the service. We minimise the information we collect from everyone. We operate in line with the Online Safety Act 2021 (Cth), act on reports about a young person's safety, and will report serious concerns to the appropriate authorities. The eSafety Commissioner (esafety.gov.au) offers help and reporting options.",
      "Australian law in this area is developing. We are monitoring the Children\u2019s Online Privacy Code, registered by the OAIC in December 2026, which sets additional rules for online services likely to be accessed by children, and the Social Media Minimum Age framework under the Online Safety Act. We will adjust our practices and this policy as those obligations take effect."
    ] },
    { h: "How we protect it", body: [
      "Passwords are stored hashed, accounts are protected with two-factor authentication (setting it up can be put off up to three times), and traffic to the service is encrypted in transit. We restrict who can access member information to what is needed for moderation and support.",
      "Our staff who run Sparrow as a whole, called keepers and wardens, can open any channel in any nest, including private ones, to moderate and to deal with reports. Each time is recorded in a log that only they can read, and the people who run the nest are not told. Keepers can also see the email address on an account."
    ] },
    { h: "Automated decisions and AI", body: [
      "We do not use AI or automated decision-making to make decisions that significantly affect your rights. Our safety tools, such as the word filter and slow mode, apply simple pre-set rules, and moderation decisions (mutes, suspensions, bans and content removal) are made by our staff.",
      "If we ever introduce automated or AI-assisted decision-making that could significantly affect a member, we will update this policy to describe the kinds of personal information used and the nature of those decisions, in line with the automated decision-making transparency obligation that applies under the Privacy Act from 10 December 2026."
    ] },
    { h: "Access and correction", body: [
      `You can ask to see the personal information we hold about you, and to correct it if it is wrong, in line with APPs 12 and 13. Contact us at ${CONTACT}. You can change your profile yourself in the app, and Download my data, in your profile, gives you a copy of your information at any time.`
    ] },
    { h: "Keeping and deleting information", body: [
      "We keep your information while your account is active and for as long as needed to run the community or meet legal obligations.",
      "When you delete a message, it disappears for everyone straight away. Files sent with it are removed after about a day. We keep a hidden copy of the words for 30 days, so staff can act on a report about it, and then remove it for good. If a report about it is still open, we keep it until the report is dealt with.",
      "You can delete your account yourself, with Delete my account in your profile, or ask us to. This removes your messages, files and the other information tied to you straight away. Your username is held for 30 days so nobody can pose as you.",
      "If someone reports a message, the report keeps a copy of what it said, even after the message or an account is deleted. We keep reports to look after the safety of the community."
    ] },
    { h: "Data breaches", body: [
      "We follow the Notifiable Data Breaches scheme. If a data breach is likely to cause serious harm, we will notify the affected members and the Office of the Australian Information Commissioner (OAIC) as required."
    ] },
    { h: "Changes", body: [
      "We may update this policy from time to time and will update the date above."
    ] },
    { h: "Contact and complaints", body: [
      `For any privacy question or concern, contact us at ${CONTACT}. If you are not satisfied with our response, you can complain to the OAIC at oaic.gov.au.`
    ] }
  ]
};
