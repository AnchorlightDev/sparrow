import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { ClientMessage, NestEmoji, NestEvent, ServerMessage, ChatMessage, PresenceEntry, PresenceStatus } from "@sparrow/shared";
import { hasPerm, isAviaryStaff, isStaff as permIsStaff, MAX_DISPLAY_NAME, MAX_ROLE_NAME, MAX_RULES, PERMISSIONS, stickerLabel } from "@sparrow/shared";
import { canPush, clearNotices, needsHomeScreen, pausePush, pushWanted, showNotice, turnPushOff, turnPushOn } from "./push";
import { answerRequest, listRequests, type JoinRequest, listBlocks, setBlock, downloadMyData, pushTest, verifyEmail, listEmojis, listEvents, type EmojiList, register, login, getMe, updateProfile, getUserProfile, getRules, setRules, acceptRules, getChannels, createThread, changeUsername, changeDisplayName, forgotPassword, resetPassword, resendVerification, mfaSetup, mfaLater, mfaEnable, mfaVerify, mfaEmailCode, reportContent, adminReports, reportsCount, resolveReport, adminMembers, muteMember, unmuteMember, banMember, unbanMember, removeMember, logout, refreshPremium, setBanner, fileHref, myWarnings, acknowledgeWarning, memberWarnings, warnMember, withdrawWarning, setMemberRole, adminStats, adminWords, addWord, removeWord, listMembers, getMessages, setAvatar, uploadFile, getRoles, createRole, updateRole, deleteRole, setNest, listNests, aviary, type Nest, type Role, type Channel, type AuthUser, type AdminReport, type Member, type Stats, type BlockedWord, type RosterMember, type Profile, type PublicProfile, type PendingWarning } from "./api";
import { Composer, clearDrafts, draftFor } from "./Composer";
import { version } from "../package.json";
import { putBack, type Draft } from "./drafts";
import { forgetToken, untilAnswered } from "./session";
import { MessageList } from "./MessageList";
import { CategoryDialog, CreateChannel } from "./Channels";
import { deviceZone, zoneGroups, zoneLabel } from "./timezones";
import { AuditLog, Blocked, ChannelSettings, Devices, MemberPanel, Modules, PinsPopover, QuickSwitcher, SearchDialog, StatusPicker, ThreadDialog, WarningList, WarningNotice, errorText } from "./Panels";
import { Ask, Aviary, type Question } from "./Aviary";
import { AddNest, InviteDialog, NestRail, NestSettings, NoNest } from "./Nests";
import { NotificationsDialog } from "./Notifications";
import { PremiumBox } from "./Premium";
import { store } from "./store";
import { ReportDialog, type ReportTarget } from "./Report";
import { APP_CODE_LABEL, AppKey, DeleteAccount, RecoveryCodes, SecurityDialog } from "./Security";
import { NestEmojis } from "./customEmoji";
import { AppsDialog } from "./Apps";
import { EmojiManager } from "./NestEmojis";
import { EventsDialog, whenText } from "./Events";
import { PollDialog, newPoll, type PollForm } from "./Polls";
import { cropPicture } from "./upload";
import { mentionsMe, agoOf, Avatar, IconBack, IconCalendar, IconChevron, IconFeather, IconLock, IconMegaphone, IconMore, IconPeople, IconPlus, IconSearch, IconShield, IconThread, Spark, whenOf } from "./ui";
import { TERMS, PRIVACY, type LegalDoc } from "./legal";

function resolveGateway(): string {
  if (import.meta.env.VITE_GATEWAY_URL) return import.meta.env.VITE_GATEWAY_URL;
  const { protocol, hostname } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1" || /^[0-9.]+$/.test(hostname);
  if (local) return "ws://localhost:3002";
  return `${protocol === "https:" ? "wss:" : "ws:"}//ws.${hostname.replace(/^app\./, "")}`;
}

const GATEWAY_URL = resolveGateway();

const APP_COMMIT = (import.meta.env.VITE_COMMIT as string) || "dev";
const APP_VERSION = `v${(import.meta.env.VITE_VERSION as string) || version}${APP_COMMIT === "dev" ? "" : ` · ${APP_COMMIT}`}`;

function Bird({ top, duration, delay, scale }: { top: number; duration: number; delay: number; scale: number }) {
  return (
    <div className="bird-path" style={{ top: `${top}%`, animationDuration: `${duration}s`, animationDelay: `${delay}s` }}>
      <svg className="bird" width={40 * scale} height={20 * scale} viewBox="0 0 40 20" aria-hidden="true">
        <path className="wing up" d="M4 12 Q12 4 20 11 Q28 4 36 12" />
        <path className="wing down" d="M4 8 Q12 14 20 9 Q28 14 36 8" />
      </svg>
    </div>
  );
}

function SkyBackground() {
  return (
    <div className="sky" aria-hidden="true">
      <div className="sky-glow" />
      <div className="cloud c1" />
      <div className="cloud c2" />
      <div className="cloud c3" />
      <Bird top={20} duration={26} delay={0} scale={1} />
      <Bird top={36} duration={34} delay={6} scale={0.7} />
      <Bird top={14} duration={30} delay={13} scale={0.5} />
      <Bird top={54} duration={40} delay={3} scale={0.85} />
    </div>
  );
}

// Lives outside MfaFlow: defined inside, it was a new component on every
// keystroke, so the code box kept losing focus.
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">Every voice matters.</h1>
          <p className="hero-sub">Your people. Your conversations. Your freedom.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          {children}
        </div>
      </section>
    </div>
  );
}

function MfaFlow({ stage, mfaToken, email, hasApp, laterLeft, onComplete, onBack }: {
  stage: "mfa" | "enroll";
  laterLeft: number; // times they can still put off setting up
  hasApp: boolean; // false for someone who signs in with emailed codes
  mfaToken: string;
  email: string;
  onComplete: (token: string, who: AuthUser) => Promise<void> | void;
  onBack: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<"totp" | "email" | "recovery">(hasApp ? "totp" : "email");
  const [emailSent, setEmailSent] = useState(false);
  const [way, setWay] = useState<"" | "email" | "app">(""); // how they chose to set up
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<{ token: string; who: AuthUser } | null>(null);

  useEffect(() => {
    if (stage !== "enroll" || way !== "app") return;
    let alive = true;
    (async () => {
      try {
        const s = await mfaSetup(mfaToken);
        if (!alive) return;
        setSetup(s);
      } catch (e) { if (alive) setErr(errorText(e, "Could not start setup")); }
    })();
    return () => { alive = false; };
  }, [stage, mfaToken, way]);

  async function enable() {
    setErr("");
    if (code.replace(/\D/g, "").length !== 6) { setErr(`Enter the 6-digit code from ${way === "email" ? "the email" : "your app"}.`); return; }
    setBusy(true);
    try {
      const res = await mfaEnable(mfaToken, way === "email" ? "email" : "totp", code.trim());
      setRecovery(res.recoveryCodes);
      setSaved({ token: res.token, who: res.user });
    } catch (e) { setErr(errorText(e, "That code did not match")); }
    finally { setBusy(false); }
  }

  async function verify() {
    setErr("");
    if (!code.trim()) { setErr("Enter your code."); return; }
    setBusy(true);
    try {
      const res = await mfaVerify(mfaToken, method, code.trim());
      await onComplete(res.token, res.user);
    } catch (e) { setErr(errorText(e, "That code did not match")); }
    finally { setBusy(false); }
  }

  async function sendEmail() {
    setErr(""); setBusy(true);
    try { await mfaEmailCode(mfaToken); setEmailSent(true); setMethod("email"); setWay("email"); setCode(""); }
    catch (e) { setErr(errorText(e, "Could not send an email code right now")); }
    finally { setBusy(false); }
  }

  async function later() {
    setErr(""); setBusy(true);
    try { const res = await mfaLater(mfaToken); await onComplete(res.token, res.user); }
    catch (e) { setErr(errorText(e, "Could not log you in")); }
    finally { setBusy(false); }
  }

  if (recovery && saved) {
    return (
      <Frame>
        <img className="auth-pip" src="/sparrow/pip/svg/pip-success.svg" alt="" aria-hidden="true" />
        <h2 className="auth-title">Save your recovery codes</h2>
        <RecoveryCodes codes={recovery} byEmail={way === "email"} done="I have saved them, continue" onDone={() => void onComplete(saved.token, saved.who)} />
      </Frame>
    );
  }

  if (stage === "enroll" && !way) {
    return (
      <Frame>
        <h2 className="auth-title">Keep your account safe</h2>
        <p className="auth-lede">When you log in, we ask for a 6-digit code as well as your password. How would you like to get your codes?</p>
        <button className="button block" disabled={busy} onClick={() => void sendEmail()}>{busy ? "Sending..." : "Email me a code"}</button>
        <p className="muted small mfa-why">The easiest choice. There is nothing to install.</p>
        <button className="ghost block" disabled={busy} onClick={() => { setErr(""); setWay("app"); }}>Use an authenticator app</button>
        <p className="muted small mfa-why">For people who already use one, such as Google Authenticator.</p>
        {laterLeft > 0 && <>
          <button className="link center" disabled={busy} onClick={() => void later()}>Do this later</button>
          <p className="muted small mfa-why">{laterLeft === 1 ? "This is the last time you can put it off." : `You can put it off ${laterLeft} more times.`}</p>
        </>}
        {err && <p className="error small">{err}</p>}
        <button className="link center" onClick={onBack}>Back</button>
      </Frame>
    );
  }

  if (stage === "enroll") {
    return (
      <Frame>
        <h2 className="auth-title">{way === "email" ? "Check your email" : "Add Sparrow to your app"}</h2>
        {way === "email" ? <p className="auth-lede">We sent a 6-digit code to <strong>{email}</strong>. If you cannot see it, look in your spam or junk folder.</p>
          : !setup ? <p className="muted small">{err ? "" : "Preparing your key..."}</p> : <AppKey setup={setup} />}
        <label className="field">
          <span>{way === "email" ? "6-digit code from the email" : APP_CODE_LABEL}</span>
          <input className="input" inputMode="numeric" autoComplete="one-time-code" value={code}
            onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && enable()} />
        </label>
        <button className="button block" onClick={enable} disabled={busy || (way === "app" && !setup)}>{busy ? "Please wait..." : "Verify and finish"}</button>
        {err && <p className="error small">{err}</p>}
        {way === "email" && <button className="link center" disabled={busy} onClick={() => void sendEmail()}>Send another code</button>}
        <button className="link center" onClick={() => { setWay(""); setCode(""); setErr(""); }}>Get my codes another way</button>
      </Frame>
    );
  }

  return (
    <Frame>
      <h2 className="auth-title">Two-factor check</h2>
      <p className="auth-lede">
        {method === "email" ? (emailSent ? `Enter the code we sent to ${email}. If you cannot see it, look in your spam or junk folder.` : "We will email you a code to log in with.") : method === "recovery" ? "Enter one of your recovery codes." : "Enter the 6-digit code from your authenticator app."}
      </p>
      {method === "email" && !emailSent ? <button className="button block" onClick={() => void sendEmail()} disabled={busy}>{busy ? "Sending..." : "Email me a code"}</button> : <>
      <label className="field">
        <span>{method === "recovery" ? "Recovery code" : "Code"}</span>
        <input className="input" inputMode={method === "recovery" ? "text" : "numeric"} autoComplete="one-time-code" value={code}
          onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && verify()} />
      </label>
      <button className="button block" onClick={verify} disabled={busy}>{busy ? "Please wait..." : "Verify"}</button>
      </>}
      {err && <p className="error small">{err}</p>}
      <div className="mfa-alt">
        {hasApp && method !== "totp" && <button className="link" onClick={() => { setMethod("totp"); setCode(""); setErr(""); }}>Use authenticator app</button>}
        {(method !== "email" || emailSent) && <button className="link" disabled={busy} onClick={() => void sendEmail()}>{method === "email" ? "Send another code" : "Email me a code"}</button>}
        {method !== "recovery" && <button className="link" onClick={() => { setMethod("recovery"); setCode(""); setErr(""); }}>Use a recovery code</button>}
      </div>
      <button className="link center" onClick={onBack}>Back to login</button>
    </Frame>
  );
}

function RulesGate({ nest, rules, others, onGo, onAgree, onLogout }: { nest: string; rules: string | null; others: Nest[]; onGo: (n: Nest) => void; onAgree: () => Promise<void>; onLogout: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">A safe place to gather.</h1>
          <p className="hero-sub">Please read and agree to the rules of {nest} before you join in.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h2 className="auth-title">Rules of {nest}</h2>
          <div className="rules-box">{rules}</div>
          <button className="button block" disabled={busy} onClick={async () => { setBusy(true); try { await onAgree(); } finally { setBusy(false); } }}>{busy ? "Please wait..." : "I agree and continue"}</button>
          {others.map((n) => <button key={n.id} className="link center" onClick={() => onGo(n)}>Go to {n.name} instead</button>)}
          <button className="link center" onClick={onLogout}>Log out</button>
        </div>
      </section>
    </div>
  );
}

function VerifyWall({ email, onCheck, onResend, onLogout }: {
  email: string;
  onCheck: () => void;
  onResend: () => void;
  onLogout: () => void;
}) {
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">Every voice matters.</h1>
          <p className="hero-sub">Your people. Your conversations. Your freedom.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <img className="auth-pip" src="/sparrow/pip/svg/pip-message.svg" alt="" aria-hidden="true" />
          <h2 className="auth-title">Verify your email</h2>
          <p className="auth-lede">We sent a confirmation link to {email}. Click it, then come back here. You cannot use Sparrow until your email is verified.</p>
          <button className="button block" onClick={onCheck}>I have verified, continue</button>
          <button className="link center" onClick={onResend}>Resend the email</button>
          <button className="link center" onClick={onLogout}>Log out</button>
        </div>
      </section>
    </div>
  );
}

function BannedScreen({ onBack }: { onBack: () => void }) {
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">Every voice matters.</h1>
          <p className="hero-sub">Your people. Your conversations. Your freedom.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-pip" src="/sparrow/moderation/mascot/svg/pip-banned.svg" alt="" aria-hidden="true" />
          <h2 className="auth-title">Your account is suspended</h2>
          <p className="auth-lede">Your account has been suspended by the staff who run Sparrow. If you think this is a mistake, email hello@sparrowapp.au.</p>
          <button className="button block" onClick={onBack}>Back to log in</button>
        </div>
      </section>
    </div>
  );
}

const PHONE = "(max-width: 760px)";
const LOADING_QUIPS = [
  "Not one sparrow falls without the Father knowing. (Matthew 10:29)",
  "You are worth more than many sparrows. (Matthew 10:31)",
  "Even the sparrow finds a home near His altar. (Psalm 84:3)",
  "How good it is when God's people dwell together. (Psalm 133:1)",
  "Where two or three gather, He is there. (Matthew 18:20)",
  "Carry each other's burdens. (Galatians 6:2)",
  "A friend loves at all times. (Proverbs 17:17)",
  "Spur one another on toward love and good deeds. (Hebrews 10:24)",
  "As iron sharpens iron, so one friend sharpens another. (Proverbs 27:17)",
  "Encourage one another and build each other up. (1 Thessalonians 5:11)",
  "Pip is gathering your flock...",
  "Pip is warming up the nest...",
  "Pip is dusting off the perches...",
  "Pip is tuning the chirps...",
  "Every voice matters.",
  "Your people. Your conversations. Your freedom.",
  "No ads. No tracking. Just your community.",
  "Fly safe. Pip has got you."
];

function LoadingScreen({ slow, onLogout }: { slow: boolean; onLogout: () => void }) {
  const [quip, setQuip] = useState(() => LOADING_QUIPS[Math.floor(Math.random() * LOADING_QUIPS.length)]!);
  useEffect(() => {
    const id = setInterval(() => {
      setQuip((cur) => {
        let next = cur;
        while (next === cur) next = LOADING_QUIPS[Math.floor(Math.random() * LOADING_QUIPS.length)]!;
        return next;
      });
    }, 2800);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="loading">
      <div className="loading-sky" aria-hidden="true">
        <div className="cloud c1" />
        <div className="cloud c2" />
        <div className="cloud c3" />
        <div className="pip-flight">
          <img className="pip-fly" src="/sparrow/pip/svg/pip-loading.svg" width="66" height="66" alt="" aria-hidden="true" />
        </div>
      </div>
      <img className="loading-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
      {slow ? <div className="loading-quip"><p>Sparrow is taking a while to answer. You are still signed in, and we will keep trying.</p><button className="link" onClick={onLogout}>Log out</button></div>
        : <p className="loading-quip" key={quip}>{quip}</p>}
    </div>
  );
}

function LegalPage({ doc, onHome, onLogin }: { doc: LegalDoc; onHome: () => void; onLogin: () => void }) {
  return (
    <div className="legal">
      <nav className="mk-nav">
        <img className="mk-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" style={{ cursor: "pointer" }} onClick={onHome} />
        <button className="button mk-login" onClick={onLogin}>Log in</button>
      </nav>
      <div className="legal-body">
        <h1 className="legal-title">{doc.title}</h1>
        <p className="legal-updated">Last updated {doc.updated}</p>
        {doc.intro.map((pp, i) => <p key={`i${i}`} className="legal-p">{pp}</p>)}
        {doc.sections.map((sec, i) => (
          <section key={i} className="legal-section">
            <h2>{sec.h}</h2>
            {sec.body.map((b, j) => <p key={j} className="legal-p">{b}</p>)}
          </section>
        ))}
        <button className="link" onClick={onHome}>Back to Sparrow</button>
      </div>
    </div>
  );
}

function MarketingLanding({ onLogin, onTerms, onPrivacy }: { onLogin: () => void; onTerms: () => void; onPrivacy: () => void }) {
  const features = [
    { t: "Private by design", d: "Your messages are never sold or used for advertising, and you can download or delete your data yourself." },
    { t: "No ads, no tracking", d: "No pixels, no fingerprinting, no analytics SDKs. Nothing about you is sold." },
    { t: "Built for communities", d: "Channels, events, roles and real moderation, designed for people, not engagement metrics." },
    { t: "Yours to run", d: "Each community has its own nest, where its owner picks the channels, roles, rules and staff." }
  ];
  return (
    <div className="mk">
      <nav className="mk-nav">
        <img className="mk-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
        <button className="button mk-login" onClick={onLogin}>Log in</button>
      </nav>
      <header className="mk-hero">
        <SkyBackground />
        <div className="mk-hero-inner">
          <h1 className="mk-title">Every voice matters.</h1>
          <p className="mk-sub">A private home for your community. Your people, your conversations, your freedom.</p>
          <div className="mk-cta">
            <button className="button mk-primary" onClick={onLogin}>Open Sparrow</button>
            <a className="button mk-ghost" href="#features">See what is different</a>
          </div>
          <p className="mk-note">No ads. No trackers. Your data is never sold.</p>
        </div>
      </header>
      <section className="mk-features" id="features">
        {features.map((f) => (
          <div className="mk-feature" key={f.t}>
            <h3>{f.t}</h3>
            <p>{f.d}</p>
          </div>
        ))}
      </section>
      <section className="mk-band">
        <h2>Made to be a safe space</h2>
        <p>Mandatory two-factor sign-in, email verification and staff moderation tools come built in, with a privacy stance that treats the safety of families, children and teenagers as the default, not an afterthought.</p>
        <button className="button mk-primary" onClick={onLogin}>Get started</button>
      </section>
      <footer className="mk-footer">
        <img className="mk-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
        <span className="mk-foot-tag">Your people. Your conversations. Your freedom.</span>
        <span className="mk-foot-links">
          <button className="link" onClick={onTerms}>Terms</button>
          <button className="link" onClick={onPrivacy}>Privacy</button>
        </span>
        <span className="mk-foot-meta">{APP_VERSION} · © {new Date().getFullYear()} Anchorlight</span>
      </footer>
    </div>
  );
}

// A button rather than doing it on arrival, because mail scanners open links too.
function VerifyScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setErr(""); setBusy(true);
    try { await verifyEmail(token); onDone(); }
    catch (e) { setErr(errorText(e, "Could not confirm your email")); setBusy(false); }
  }
  return (
    <Frame>
      <h2 className="auth-title">Confirm your email</h2>
      <p className="auth-lede">Press the button to finish setting up your account. If you did not create one, close this page.</p>
      <button className="button block" onClick={() => void confirm()} disabled={busy}>{busy ? "Please wait..." : "Confirm my email"}</button>
      {err && <p className="error small">{err}</p>}
      <a className="link center" href="/login">Go to login</a>
    </Frame>
  );
}

function ResetScreen({ token }: { token: string }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setErr("");
    if (pw.length < 8) { setErr("Password must be at least 8 characters."); return; }
    if (pw !== pw2) { setErr("Passwords do not match."); return; }
    setBusy(true);
    try { await resetPassword(token, pw); setDone(true); }
    catch (e) { setErr(errorText(e, "Could not reset password")); }
    finally { setBusy(false); }
  }
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">Every voice matters.</h1>
          <p className="hero-sub">Your people. Your conversations. Your freedom.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          {done ? (
            <>
              <img className="auth-pip" src="/sparrow/pip/svg/pip-success.svg" alt="" aria-hidden="true" />
              <h2 className="auth-title">Password updated</h2>
              <p className="auth-lede">You can now log in with your new password.</p>
              <a className="button block" href="/login">Go to login</a>
            </>
          ) : (
            <>
              <h2 className="auth-title">Choose a new password</h2>
              <p className="auth-lede">Enter a new password for your account.</p>
              <label className="field">
                <span>New password (at least 8 characters)</span>
                <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
              </label>
              <label className="field">
                <span>Confirm password</span>
                <input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()} />
              </label>
              <button className="button block" onClick={submit} disabled={busy}>{busy ? "Please wait..." : "Reset password"}</button>
              {err && <p className="error small">{err}</p>}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function barPct(n: number, all: { count: number }[]): number {
  const max = Math.max(1, ...all.map((a) => a.count));
  return Math.round((n / max) * 100);
}

const warnQuestion = (token: string, id: string, name: string): Question => ({
  title: `Warn ${name}?`, body: <p>They will see your reason straight away and have to say they have read it. They are told it came from the staff of this nest, not from you.</p>,
  label: "Reason, shown to them", button: "Send warning", run: (v) => warnMember(token, id, v), done: `Warned ${name}.`
});

function AdminPanel({ token, perms, owner, start, onClose }: { token: string; perms: string[]; owner: boolean; start?: "requests"; onClose: () => void }) {
  const can = (k: string) => hasPerm(perms, k);
  const [tab, setTab] = useState<"reports" | "requests" | "members" | "roles" | "stats" | "filter" | "rules" | "audit">(start ?? (can("view_reports") ? "reports" : "members"));
  const [requests, setRequests] = useState<JoinRequest[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [editingRole, setEditingRole] = useState<null | { id?: string; label: string; color: string; rank: number; permissions: string[]; isSystem: boolean }>(null);
  const [rulesDraft, setRulesDraft] = useState<string | null>(null); // null until loaded, so saving cannot wipe them
  const [reports, setReports] = useState<AdminReport[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [words, setWords] = useState<BlockedWord[]>([]);
  const [newWord, setNewWord] = useState("");
  const [warning, setWarning] = useState<Question | null>(null);
  const [warned, setWarned] = useState("");
  const [msg, setMsg] = useState("");

  async function loadReports() { try { setReports(await adminReports(token)); } catch (e) { setMsg(errorText(e, "Could not load reports")); } }
  async function loadRequests() { try { setRequests(await listRequests(token)); } catch (e) { setMsg(errorText(e, "Could not load requests")); } }
  async function answer(r: JoinRequest, how: "approve" | "decline") {
    if (how === "decline" && !window.confirm(`Turn down ${r.displayName}? They are not told, and cannot ask again for a week.`)) return;
    await act(() => answerRequest(token, r.id, how), how === "approve" ? `${r.displayName} is in.` : `Turned down ${r.displayName}.`); void loadRequests();
  }
  async function loadMembers() { try { setMembers(await adminMembers(token)); } catch { /* ignore */ } }
  async function loadStats() { try { setStats(await adminStats(token)); } catch { /* ignore */ } }
  async function loadWords() { try { setWords(await adminWords(token)); } catch { /* ignore */ } }
  async function loadRoles() { try { setRoles(await getRoles(token)); } catch { /* ignore */ } }

  useEffect(() => {
    if (tab === "reports") loadReports();
    else if (tab === "requests") void loadRequests();
    else if (tab === "members") { loadMembers(); loadRoles(); }
    else if (tab === "roles") loadRoles();
    else if (tab === "stats") loadStats();
    else if (tab === "rules") { getRules(token).then((r) => setRulesDraft(r.rules ?? "")).catch((e) => setMsg(errorText(e, "Could not load the rules"))); }
    else if (tab === "filter") loadWords();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const muted = (m: Member) => !!m.mutedUntil && new Date(m.mutedUntil) > new Date();

  // Says what happened, including when it did not work.
  async function act(work: () => Promise<unknown>, done: string) { try { await work(); setMsg(done); } catch (e) { setMsg(errorText(e, "That did not work")); } }
  async function resolve(id: string) { await act(() => resolveReport(token, id), "Report resolved."); loadReports(); }
  async function mute(m: Member) {
    const mins = askMinutes(m.username ?? m.displayName);
    if (!mins) return;
    await act(() => muteMember(token, m.id, mins), `Muted ${m.username ?? m.displayName}.`); loadMembers();
  }
  const warn = (id: string, name: string) => setWarning(warnQuestion(token, id, name));
  async function unmute(m: Member) { await act(() => unmuteMember(token, m.id), `Unmuted ${m.username ?? m.displayName}.`); loadMembers(); }
  async function ban(m: Member) { if (!window.confirm(`Ban ${m.username ?? m.displayName}? They lose access to this nest, and invites will not let them back in.`)) return; await act(() => banMember(token, m.id), "Member banned."); loadMembers(); }
  async function remove(m: Member) { if (!window.confirm(`Remove ${m.username ?? m.displayName} from this nest? They can come back with a new invite.`)) return; try { await removeMember(token, m.id); setMsg("Member removed."); } catch (e) { setMsg(errorText(e, "Could not remove")); } loadMembers(); }
  async function unban(m: Member) { await act(() => unbanMember(token, m.id), "Member unbanned."); loadMembers(); }
  async function setRole(m: Member, r: string) { try { const res = await setMemberRole(token, m.id, r); const label = roles.find((x) => x.name === res.role)?.label ?? res.role; setMsg(`${m.username ?? m.displayName} is now ${label}.`); loadMembers(); } catch (e) { setMsg(errorText(e, "Could not change role")); } }
  async function saveRole() {
    if (!editingRole) return;
    try {
      const body = { label: editingRole.label.trim(), color: editingRole.color || null, rank: editingRole.rank, permissions: editingRole.permissions };
      if (editingRole.id) await updateRole(token, editingRole.id, body); else await createRole(token, body);
      setEditingRole(null); setMsg("Role saved."); loadRoles();
    } catch (e) { setMsg(errorText(e, "Could not save role")); }
  }
  async function removeRole(r: Role) {
    if (!window.confirm(`Delete the ${r.label} role? Members with it become regular members.`)) return;
    try { await deleteRole(token, r.id); setMsg("Role deleted."); loadRoles(); loadMembers(); } catch (e) { setMsg(errorText(e, "Could not delete role")); }
  }
  function togglePerm(key: string) { setEditingRole((er) => er ? { ...er, permissions: er.permissions.includes(key) ? er.permissions.filter((x) => x !== key) : [...er.permissions, key] } : er); }
  async function addW() { const w = newWord.trim(); if (!w) return; await act(async () => { await addWord(token, w); setNewWord(""); }, "Word blocked."); loadWords(); }
  async function removeW(id: string) { await act(() => removeWord(token, id), "Word removed."); loadWords(); }

  return (
    <>
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal admin" onClick={(e) => e.stopPropagation()}>
        <div className="admin-tabs">
          {can("view_reports") && <button className={tab === "reports" ? "active" : ""} onClick={() => setTab("reports")}>Reports</button>}
          {can("manage_invites") && <button className={tab === "requests" ? "active" : ""} onClick={() => setTab("requests")}>Requests</button>}
          <button className={tab === "members" ? "active" : ""} onClick={() => setTab("members")}>Members</button>
          {can("manage_roles") && <button className={tab === "roles" ? "active" : ""} onClick={() => setTab("roles")}>Roles</button>}
          {can("view_analytics") && <button className={tab === "stats" ? "active" : ""} onClick={() => setTab("stats")}>Analytics</button>}
          {can("manage_words") && <button className={tab === "filter" ? "active" : ""} onClick={() => setTab("filter")}>Modules</button>}
          {can("manage_rules") && <button className={tab === "rules" ? "active" : ""} onClick={() => setTab("rules")}>Rules</button>}
          {can("view_audit_log") && <button className={tab === "audit" ? "active" : ""} onClick={() => setTab("audit")}>Audit log</button>}
        </div>
        {msg && <p className="small">{msg}</p>}
        {tab === "reports" && (reports.length === 0 ? <p className="muted small">No open reports.</p> : (
          <ul className="admin-list">
            {reports.map((r) => (
              <li key={r.id}>
                <div className="admin-row-main">
                  <span className="admin-row-title">{r.reportedName ?? "a member"} <span className="muted">reported by {r.reporterName ?? "someone"}</span></span>
                  <p className="muted small">{r.reason}</p>
                  {r.messageContent && <p className="quote">{r.messageContent}</p>}
                  {r.messageDeleted && <p className="muted small">This message has since been deleted.</p>}
                </div>
                <div className="admin-actions">
                  {can("mute_members") && r.reportedUserId && <button className="ghost" onClick={() => warn(r.reportedUserId!, r.reportedName ?? "this member")}>Warn</button>}
                  <button className="button sm" onClick={() => resolve(r.id)}>Resolve</button>
                </div>
              </li>
            ))}
          </ul>
        ))}
        {tab === "requests" && requests && (requests.length === 0 ? <p className="muted small">Nobody is waiting to join. To approve new members, turn it on in Nest settings.</p> : (
          <ul className="admin-list">
            {requests.map((r) => (
              <li key={r.id}>
                <div className="admin-row-main">
                  <span className="admin-row-title">{r.displayName} {r.username && <span className="muted">@{r.username}</span>}</span>
                  <p className="muted small">Asked {whenOf(r.at)}. On Sparrow since {whenOf(r.joinedAt)}.</p>
                  {r.note && <p className="quote">{r.note}</p>}
                </div>
                <div className="admin-actions">
                  <button className="button sm" onClick={() => void answer(r, "approve")}>Let in</button>
                  <button className="ghost danger" onClick={() => void answer(r, "decline")}>Turn down</button>
                </div>
              </li>
            ))}
          </ul>
        ))}
        {tab === "members" && (
          <ul className="admin-list">
            {members.map((m) => (
              <li key={m.id} className={warned === m.id ? "with-warnings" : undefined}>
                <div className="admin-row-main">
                  <span className="admin-row-title">
                    {m.username ? `@${m.username}` : m.displayName}
                    {m.role !== "member" && <span className="tag" style={m.roleColor ? { background: `${m.roleColor}2e`, color: m.roleColor } : undefined}>{m.roleLabel ?? m.role}</span>}
                    {m.owner && <span className="tag">owner</span>}
                    {m.banned && <span className="tag danger">banned</span>}
                    {muted(m) && <span className="tag">muted</span>}
                  </span>
                  <p className="muted small">{m.displayName}{can("mute_members") && !!m.warnings && <>. <button className="link" aria-expanded={warned === m.id} onClick={() => setWarned(warned === m.id ? "" : m.id)}>{m.warnings} {m.warnings === 1 ? "warning" : "warnings"}</button></>}</p>
                </div>
                {!m.owner && (m.role !== "admin" || owner) && (
                  <div className="admin-actions">
                    {can("mute_members") && !m.banned && <button className="ghost" onClick={() => warn(m.id, m.username ?? m.displayName)}>Warn</button>}
                    {can("mute_members") && (muted(m)
                      ? <button className="ghost" onClick={() => unmute(m)}>Unmute</button>
                      : <button className="ghost" onClick={() => mute(m)}>Mute</button>)}
                    {can("ban_members") && !m.banned && <button className="ghost" onClick={() => remove(m)}>Remove</button>}
                    {can("ban_members") && (m.banned
                      ? <button className="ghost" onClick={() => unban(m)}>Unban</button>
                      : <button className="ghost danger" onClick={() => ban(m)}>Ban</button>)}
                    {can("manage_roles") && (
                      <select className="input role-select" value={m.role} onChange={(e) => setRole(m, e.target.value)}>
                        {roles.map((r) => <option key={r.id} value={r.name}>{r.label}</option>)}
                      </select>
                    )}
                  </div>
                )}
                {warned === m.id && <WarningList key={m.warnings} load={() => memberWarnings(token, m.id)} withdraw={(w) => withdrawWarning(token, m.id, w)} onChanged={() => { setMsg("Warning withdrawn."); if (m.warnings === 1) setWarned(""); void loadMembers(); }} />}
              </li>
            ))}
          </ul>
        )}
        {tab === "roles" && (
          <div className="roles-tab">
            <div className="roles-head">
              <p className="muted small">Roles bundle permissions. A member's role sets what they can do; higher rank means more authority.</p>
              <button className="button sm" onClick={() => setEditingRole({ label: "", color: "#B5CF72", rank: 1, permissions: [], isSystem: false })}>New role</button>
            </div>
            <ul className="role-list">
              {roles.map((r) => (
                <li key={r.id}>
                  <span className="role-chip"><span className="role-dot" style={{ background: r.color ?? "#555" }} />{r.label}</span>
                  <span className="muted small">rank {r.rank} · {r.permissions.includes("administrator") ? "all permissions" : `${r.permissions.length} permission${r.permissions.length === 1 ? "" : "s"}`}{r.isSystem ? " · built-in" : ""}</span>
                  <button className="ghost" onClick={() => setEditingRole({ id: r.id, label: r.label, color: r.color ?? "#B5CF72", rank: r.rank, permissions: r.permissions, isSystem: r.isSystem })}>Edit</button>
                </li>
              ))}
            </ul>
            {editingRole && (
              <div className="role-editor">
                <h4 className="stats-h">{editingRole.id ? "Edit role" : "New role"}</h4>
                <label className="field"><span>Name</span><input className="input" maxLength={MAX_ROLE_NAME} value={editingRole.label} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, label: e.target.value })} /></label>
                <div className="role-editor-row">
                  <label className="field role-color-field"><span>Colour</span><input className="input role-color" type="color" value={editingRole.color} onChange={(e) => setEditingRole({ ...editingRole, color: e.target.value })} /></label>
                  <label className="field"><span>Rank</span><input className="input" type="number" min={0} max={99} value={editingRole.rank} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, rank: Number(e.target.value) })} /></label>
                </div>
                <div className="perm-list">
                  {PERMISSIONS.map((perm) => (
                    <label key={perm.key} className="perm-item">
                      <input type="checkbox" checked={editingRole.permissions.includes(perm.key)} disabled={!can(perm.key) && !roles.find((r) => r.id === editingRole.id)?.permissions.includes(perm.key)} onChange={() => togglePerm(perm.key)} />
                      <span className="perm-main"><span className="perm-label">{perm.label}</span><span className="muted small">{perm.desc}</span></span>
                    </label>
                  ))}
                </div>
                <div className="role-editor-actions">
                  <button className="button" onClick={saveRole}>Save role</button>
                  <button className="link" onClick={() => setEditingRole(null)}>Cancel</button>
                  {editingRole.id && !editingRole.isSystem && <button className="link danger" onClick={() => { const r = roles.find((x) => x.id === editingRole.id); if (r) removeRole(r); setEditingRole(null); }}>Delete role</button>}
                </div>
              </div>
            )}
          </div>
        )}
        {tab === "stats" && stats && (
          <div className="stats">
            <div className="stat-tiles">
              <div className="tile"><span className="tile-n">{stats.members}</span><span className="tile-l">Members</span></div>
              <div className="tile"><span className="tile-n">{stats.messages}</span><span className="tile-l">Messages</span></div>
              <div className="tile"><span className="tile-n">{stats.channels}</span><span className="tile-l">Channels</span></div>
              <div className="tile"><span className="tile-n">{stats.banned}</span><span className="tile-l">Banned</span></div>
            </div>
            <h4 className="stats-h">Messages, last 14 days</h4>
            <Spark data={stats.messagesPerDay} />
            <h4 className="stats-h">Messages per channel</h4>
            <ul className="bar-list">
              {stats.perChannel.map((c) => (
                <li key={c.name}>
                  <span className="bar-label"># {c.name}</span>
                  <span className="bar"><span className="bar-fill" style={{ width: `${barPct(c.count, stats.perChannel)}%` }} /></span>
                  <span className="bar-n">{c.count}</span>
                </li>
              ))}
            </ul>
            <p className="muted small">First-party, aggregate counts from your own database. No third-party tracking.</p>
          </div>
        )}
        {tab === "filter" && (
          <div className="filter-tab">
            <Modules token={token}>
            <div className="field"><label htmlFor="sp-new-word">Word to block</label><div className="inline">
              <input id="sp-new-word" className="input" value={newWord} onChange={(e) => setNewWord(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addW()} />
              <button className="button" onClick={addW}>Add</button>
            </div></div>
            {words.length === 0 ? <p className="muted small">You have not added any words yet.</p> : (
              <ul className="word-list">
                {words.map((w) => (<li key={w.id}><span>{w.word}</span><button className="msg-act danger" onClick={() => removeW(w.id)}>Remove</button></li>))}
              </ul>
            )}
            </Modules>
          </div>
        )}

        {tab === "audit" && <AuditLog token={token} />}
        {tab === "rules" && (
          <div className="filter-tab">
            <p className="muted small">Members must agree to these rules before they can post. Saving changes asks everyone to agree again. Leave blank to turn the gate off.</p>
            <label className="field"><span>Rules of this nest</span><textarea className="input bio-input" rows={10} maxLength={MAX_RULES} disabled={rulesDraft === null} value={rulesDraft ?? ""} onChange={(e) => setRulesDraft(e.target.value)} /></label>
            <button className="button" disabled={rulesDraft === null} onClick={async () => { try { await setRules(token, rulesDraft ?? ""); setMsg("Rules saved."); } catch (e) { setMsg(errorText(e, "Could not save")); } }}>Save rules</button>
          </div>
        )}
        <button className="link center" onClick={onClose}>Close</button>
      </div>
    </div>
    {warning && <Ask q={warning} onDone={(text) => { setWarning(null); setMsg(text); setWarned(""); void loadMembers(); }} onClose={() => setWarning(null)} />}
    </>
  );
}

// How long to mute someone for, or 0 if they changed their mind or did not type a number.
function askMinutes(name: string): number {
  return Math.max(0, Math.floor(Number(window.prompt(`Mute ${name} for how many minutes?`, "60")) || 0));
}

function typingLabel(names: string[]): string {
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return "Several people are typing...";
}

// Keeps a menu on the screen, and grows it from where the finger or pointer is.
function menuPlace(x: number, y: number, items: number) {
  const row = window.matchMedia("(pointer: coarse)").matches ? 44 : 34; // the same as in styles.css
  const left = Math.max(8, Math.min(x, window.innerWidth - 220)), top = Math.max(8, Math.min(y, window.innerHeight - (items * row + 20)));
  return { left, top, transformOrigin: `${x - left}px ${y - top}px` };
}

export function App() {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => { try { return sessionStorage.getItem("sparrow.signed-out") ?? ""; } catch { return ""; } });
  useEffect(() => { try { sessionStorage.removeItem("sparrow.signed-out"); } catch { /* storage is off */ } }, []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [forgotSent, setForgotSent] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState("");
  const [authStage, setAuthStage] = useState<"form" | "mfa" | "enroll">("form");
  const [mfaToken, setMfaToken] = useState("");
  const [mfaEmail, setMfaEmail] = useState("");
  const [mfaApp, setMfaApp] = useState(true);
  const [laterLeft, setLaterLeft] = useState(0);

  const [connected, setConnected] = useState(false);
  const [nests, setNests] = useState<Nest[]>([]);
  const [nestsReady, setNestsReady] = useState(false);
  const [canStartNest, setCanStartNest] = useState(false);
  const [nestId, setNestId] = useState("");
  const [nestMenu, setNestMenu] = useState(false);
  const [addNest, setAddNest] = useState<{ code: string } | null>(null);
  const [nestDialog, setNestDialog] = useState<"invite" | "settings" | "apps" | "emojis" | "events" | "notifications" | null>(null);
  const [events, setEvents] = useState<NestEvent[] | null>(null);
  const [emojis, setEmojis] = useState<EmojiList | null>(null);
  const emojiContext = useMemo(() => ({ items: emojis?.items ?? null, onManage: () => setNestDialog("emojis") }), [emojis]);
  const [aviaryReports, setAviaryReports] = useState(0);
  const [me, setMe] = useState("");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelsError, setChannelsError] = useState(false);
  const [perms, setPerms] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [online, setOnline] = useState<PresenceEntry[]>([]);
  const [roster, setRoster] = useState<RosterMember[]>([]);
  const [theme, setTheme] = useState<"dark" | "light">(() => { try { return localStorage.getItem("sparrow.theme") === "light" ? "light" : "dark"; } catch { return "dark"; } });
  const [categories, setCategories] = useState<string[]>([]);
  const [addMenu, setAddMenu] = useState(false);
  const [adding, setAdding] = useState<{ category: string } | null>(null); // the category it starts in
  const [editCat, setEditCat] = useState<{ name?: string } | null>(null); // no name: a new one
  const [navOpen, setNavOpen] = useState(false);
  const [showAdmin, setShowAdmin] = useState<boolean | "requests">(false);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [openFirst, setOpenFirst] = useState<{ nest: string; what: "reports" | "requests" | "events" } | null>(null); // from a tapped notification
  const [toast, setToast] = useState("");
  const [banned, setBanned] = useState(false);
  const [mutedNotice, setMutedNotice] = useState("");
  const [ignored, setIgnored] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("sparrow.ignored") || "[]"); } catch { return []; } });
  // The copy on this device only hides people until the account's own list loads.
  function keepBlocks(next: string[]) { setIgnored(next); try { localStorage.setItem("sparrow.ignored", JSON.stringify(next)); } catch { /* storage is off */ } }
  async function toggleBlock(uid: string, name = "") {
    const on = !live.current.ignored.includes(uid);
    try {
      await setBlock(tokenRef.current, uid, on);
      keepBlocks(on ? [...live.current.ignored, uid] : live.current.ignored.filter((x) => x !== uid));
      if (on) setToast(`You blocked ${name}. Undo it under Blocked people in your profile.`);
    } catch (e) { setToast(errorText(e, on ? "Could not block them." : "Could not unblock them.")); }
  }
  const [reportCount, setReportCount] = useState(0);
  const [waitingCount, setWaitingCount] = useState(0); // people asking to join
  const [editingId, setEditingId] = useState("");
  const [typing, setTyping] = useState<Record<string, string>>({});
  const [showPins, setShowPins] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [path, setPath] = useState(window.location.pathname);
  const [booting, setBooting] = useState(() => {
    try { return !window.location.pathname.startsWith("/reset") && !!localStorage.getItem("sparrow.token"); } catch { return false; }
  });
  function navigate(to: string) { window.history.pushState({}, "", to); setPath(to); }
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem("sparrow.collapsed") ?? "{}") ?? {}; } catch { return {}; } });
  useEffect(() => { try { localStorage.setItem("sparrow.collapsed", JSON.stringify(collapsedCats)); } catch { /* storage is off, so it only lasts until a reload */ } }, [collapsedCats]);

  const [showSettings, setShowSettings] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [showDevices, setShowDevices] = useState(false);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [gettingData, setGettingData] = useState(false);
  const [dataErr, setDataErr] = useState("");
  async function getMyData() {
    setGettingData(true); setDataErr("");
    try { await downloadMyData(tokenRef.current); setToast("Your data was saved to this device."); } catch (e) { setDataErr(errorText(e, "Could not collect your data")); }
    setGettingData(false);
  }
  const [backFromPaying, setBackFromPaying] = useState(false);
  const [sDisplay, setSDisplay] = useState("");
  const [sUsername, setSUsername] = useState("");
  const [profile, setProfile] = useState<Profile>({ bio: null, timezone: null });
  const [sBio, setSBio] = useState("");
  const [sTz, setSTz] = useState("");
  const [viewProfile, setViewProfile] = useState<PublicProfile | null>(null);
  const [rulesRequired, setRulesRequired] = useState(false);
  const [rulesText, setRulesText] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; items: { label: string; danger?: boolean; onClick: () => void }[] } | null>(null);
  const [settingsMsg, setSettingsMsg] = useState("");
  const [settingsErr, setSettingsErr] = useState("");

  const socketRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<string>("");
  const activeRef = useRef<string>("");
  const [warnings, setWarnings] = useState<PendingWarning[]>([]);
  const [asking, setAsking] = useState<Question | null>(null);
  const nestRef = useRef<{ id: string; closed: boolean }>({ id: "", closed: false });
  const lastChannel = useRef<Record<string, string>>({}); // where you were in each nest
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const lastTypingSent = useRef(0);
  const everConnectedRef = useRef(false);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepaliveRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectAttempts = useRef(0);
  const heard = useRef(0); // when the gateway last said anything
  const checkAlive = useRef(() => {});
  const [connectSlow, setConnectSlow] = useState(false);

  // ---------- reading position ----------
  const [more, setMore] = useState({ older: false, newer: false });
  const moreRef = useRef(more);
  const [divider, setDivider] = useState<string | null>(null);
  const [target, setTarget] = useState<{ id: string; n: number } | null>(null);
  const atBottom = useRef(true);
  const lastAck = useRef("");
  const paging = useRef(false);
  const pendingJump = useRef("");
  const missed = useRef<ChatMessage[]>([]); // arrived while reading older history
  const [pollDraft, setPollDraft] = useState<{ channelId: string; form: PollForm } | null>(null);
  const sendingPolls = useRef(new Map<string, { channelId: string; form: PollForm }>());
  const sending = useRef(new Map<string, { channelId: string; draft: Draft }>());
  const [composerKey, setComposerKey] = useState(0);
  const [status, setStatus] = useState<{ status: PresenceStatus; custom: string | null }>({ status: "online", custom: null });
  const [showStatus, setShowStatus] = useState(false);
  const [meMenu, setMeMenu] = useState(false);
  const [chatMenu, setChatMenu] = useState(false);
  const [showMembers, setShowMembers] = useState(() => window.innerWidth > 1100);
  const [showSwitch, setShowSwitch] = useState(false);
  const [showThreads, setShowThreads] = useState(false);
  const [manage, setManage] = useState<Channel | null>(null);
  const [threadFrom, setThreadFrom] = useState<ChatMessage | null>(null);
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const pushRef = useRef(false); // the socket handler outlives the render
  pushRef.current = pushOn;
  const rosterTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The socket handler outlives the render that made it, so it reads from here.
  const live = useRef({ user, status, channels, ignored, messages, nests, covered: false });
  // On a phone the list of conversations covers the one that is open, and the Aviary covers it anywhere.
  const covered = path === "/aviary" || (navOpen && window.matchMedia(PHONE).matches);
  live.current = { user, status, channels, ignored, messages, nests, covered };

  const wsSend = (msg: ClientMessage): boolean => {
    const s = socketRef.current;
    if (!s || s.readyState !== WebSocket.OPEN) return false;
    s.send(JSON.stringify(msg));
    return true;
  };
  function changeMore(next: { older: boolean; newer: boolean }) { moreRef.current = next; setMore(next); }
  function patchChannel(id: string, patch: (c: Channel) => Partial<Channel>) { setChannels((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch(c) } : c))); }

  function clearView() {
    setMessages([]); setDivider(null); setTarget(null); setTyping({}); setEditingId("");
    changeMore({ older: false, newer: false });
    missed.current = []; lastAck.current = ""; atBottom.current = true;
  }

  // Tell the server we have read this far, but only when we really can see it.
  function markRead() {
    const last = live.current.messages.at(-1);
    if (!last || last.id === lastAck.current || last.channelId !== activeRef.current) return;
    if (live.current.covered || document.hidden || !document.hasFocus() || !atBottom.current || moreRef.current.newer) return;
    if (!wsSend({ type: "channel.ack", channelId: last.channelId, messageId: last.id })) return;
    lastAck.current = last.id;
    void clearNotices(last.channelId).catch(() => { /* none to clear */ });
    patchChannel(last.channelId, () => ({ unread: 0, mentions: 0 }));
  }
  useEffect(() => {
    markRead();
    window.addEventListener("focus", markRead);
    document.addEventListener("visibilitychange", markRead);
    return () => { window.removeEventListener("focus", markRead); document.removeEventListener("visibilitychange", markRead); };
  });

  async function loadPage(where: "before" | "after") {
    const list = live.current.messages;
    const cursor = where === "before" ? list[0] : list.at(-1);
    if (paging.current || !cursor) return;
    paging.current = true;
    const channelId = activeRef.current;
    try {
      const page = await getMessages(tokenRef.current, channelId, where, cursor.id);
      // The view may have changed while this was loading.
      const now = live.current.messages;
      if (activeRef.current !== channelId || (where === "before" ? now[0] : now.at(-1))?.id !== cursor.id) return;
      if (where === "before") { setMessages((prev) => [...page.messages, ...prev]); changeMore({ ...moreRef.current, older: page.hasMore }); }
      else {
        const add = page.hasNewer ? page.messages : [...page.messages, ...missed.current.filter((m) => !page.messages.some((x) => x.id === m.id) && !now.some((x) => x.id === m.id))];
        if (!page.hasNewer) missed.current = [];
        setMessages((prev) => [...prev, ...add]);
        changeMore({ ...moreRef.current, newer: page.hasNewer });
      }
    } catch { setToast("Could not load more messages."); }
    finally { paging.current = false; }
  }

  async function showAround(channelId: string, messageId: string, instead?: () => void) {
    if (live.current.messages.some((m) => m.id === messageId)) { setTarget({ id: messageId, n: Date.now() }); return; }
    try {
      const page = await getMessages(tokenRef.current, channelId, "around", messageId);
      if (activeRef.current !== channelId) return;
      atBottom.current = false;
      missed.current = [];
      setDivider(null);
      setMessages(page.messages);
      changeMore({ older: page.hasMore, newer: page.hasNewer });
      setTarget({ id: messageId, n: Date.now() });
    } catch { if (activeRef.current === channelId) instead?.(); setToast("That message is no longer there."); }
  }
  function openMessage(channelId: string, messageId: string) {
    if (channelId === activeRef.current) return void showAround(channelId, messageId);
    joinChannel(channelId);
    pendingJump.current = messageId;
  }
  function toPresent() { clearView(); wsSend({ type: "channel.join", channelId: activeRef.current }); }

  // While Sparrow is in front of you, unread markers are enough for anything but a mention.
  const worthAlert = (a: Extract<ServerMessage, { type: "channel.activity" }>) => !!a.notify && (a.mention || !document.hasFocus()) && !live.current.ignored.includes(a.authorId);
  function alertUser(title: string, text: string, tag: string, to: { nestId: string; channelId?: string; events?: boolean; reports?: boolean; requests?: boolean }) {
    // Out of view, the server's own notification arrives instead.
    if (live.current.status.status === "dnd" || (pushRef.current && !document.hasFocus())) return;
    void showNotice(title, text, tag, to).catch(() => { /* not allowed here */ });
  }
  async function switchPush(on: boolean) {
    setPushBusy(true);
    try {
      if (on && (await Notification.requestPermission()) !== "granted") { setToast("Notifications are blocked. Allow them for Sparrow in your browser's site settings."); return; }
      await (on ? turnPushOn(tokenRef.current) : turnPushOff(tokenRef.current));
      setPushOn(on);
    } catch (e) { setToast(errorText(e, "Could not change notifications.")); }
    finally { setPushBusy(false); }
  }
  async function testPush() {
    setPushBusy(true);
    try { await pushTest(tokenRef.current); setToast("Sent. It should arrive in a few seconds."); }
    catch (e) { setToast(errorText(e, "Could not send the test.")); }
    finally { setPushBusy(false); }
  }
  // Again on each visit: browsers change these now and then, and it follows the sign-in.
  useEffect(() => {
    if (!connected || !pushWanted()) return;
    turnPushOn(tokenRef.current).then(() => setPushOn(true), () => setPushOn(false));
  }, [connected]);
  // Blocks belong to the account. People hidden back when that was kept on one device are added to it once.
  useEffect(() => {
    if (!connected) return;
    void (async () => {
      try {
        if (!localStorage.getItem("sparrow.blocks-moved")) {
          for (const id of live.current.ignored) await setBlock(tokenRef.current, id, true).catch((e) => { if ((e as { status?: number }).status !== 404) throw e; });
          localStorage.setItem("sparrow.blocks-moved", "1");
        }
        keepBlocks((await listBlocks(tokenRef.current)).map((p) => p.id));
      } catch { /* the copy on this device still hides them */ }
    })();
  }, [connected]);
  // Tapping a notification while Sparrow is open somewhere.
  useEffect(() => {
    const onOpen = (e: MessageEvent) => {
      const to = e.data as { sparrow?: string; nestId?: string; channelId?: string; events?: boolean; reports?: boolean; requests?: boolean } | null;
      if (to?.sparrow !== "open" || !to.nestId) return;
      if (to.channelId) goTo(to.nestId, to.channelId); else if (to.events) void openEvents(to.nestId); else if (to.reports || to.requests) void openReports(to.nestId, to.requests ? "requests" : true); else openNest(to.nestId);
    };
    navigator.serviceWorker?.addEventListener("message", onOpen);
    return () => navigator.serviceWorker?.removeEventListener("message", onOpen);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function refreshRoster() {
    if (rosterTimer.current) clearTimeout(rosterTimer.current);
    rosterTimer.current = setTimeout(() => void loadRoster(), 300);
  }
  async function loadEmojis() {
    const at = nestRef.current.id;
    if (!at) return;
    try { const list = await listEmojis(tokenRef.current); if (nestRef.current.id === at) setEmojis(list); } catch { /* the next change catches up */ }
  }
  async function loadEvents() {
    const at = nestRef.current.id;
    if (!at) return;
    try { const list = await listEvents(tokenRef.current); if (nestRef.current.id === at) setEvents(list); } catch { /* the next change catches up */ }
  }
  async function openEvents(inNest: string) {
    if (window.location.pathname === "/aviary") navigate("/");
    const next = live.current.nests.find((n) => n.id === inNest);
    if (inNest !== nestRef.current.id && next) await enterNest(next);
    setNestDialog("events");
  }
  useEffect(() => { if (nestDialog === "events") void loadEvents(); }, [nestDialog]); // eslint-disable-line react-hooks/exhaustive-deps
  function openNest(id: string) {
    const next = live.current.nests.find((n) => n.id === id);
    if (window.location.pathname === "/aviary") navigate("/");
    if (next && id !== nestRef.current.id) void enterNest(next);
  }
  // Keepers and wardens can be told about a nest they are not in. Theirs open in the Aviary.
  async function openReports(inNest: string, what: true | "requests" = true) {
    const next = live.current.nests.find((n) => n.id === inNest);
    if (!next) return navigate("/aviary");
    if (window.location.pathname === "/aviary") navigate("/");
    if (inNest !== nestRef.current.id) await enterNest(next);
    setShowAdmin(what);
  }
  async function loadRoster() {
    const at = nestRef.current.id;
    if (!at) return;
    void loadEmojis();
    void loadEvents();
    try { const list = await listMembers(tokenRef.current); if (nestRef.current.id === at) setRoster(list); } catch { /* the next change catches up */ }
  }
  async function loadWarnings() { try { setWarnings(await myWarnings(tokenRef.current)); } catch { /* the next event or reload catches up */ } }
  useEffect(() => { if (connected) void loadWarnings(); }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  async function refreshMe() {
    const at = nestRef.current.id;
    try {
      const res = await getMe(tokenRef.current);
      if (nestRef.current.id !== at) return; // switched nests while this was loading
      setUser(res.user); setMe(res.user.displayName); setPerms(res.permissions ?? []);
      setRulesRequired(!!res.rulesRequired); setRulesText(res.rules ?? null);
    } catch { /* the next event or reload catches up */ }
  }

  // ---------- nests ----------
  const nest = nests.find((n) => n.id === nestId) ?? null;
  const mentionsHere = channels.reduce((n, c) => n + (c.mentions ?? 0), 0);
  // The open nest's badge comes from its live channel list, the others from the server.
  const rail = nests.map((n) => (n.id === nestId && channels.length ? { ...n, mentions: mentionsHere, unread: channels.some((c) => !!c.unread) } : n));

  async function enterNest(next: Nest | null): Promise<void> {
    const left = nestRef.current.id, was = live.current.channels;
    if (left && was.length) setNests((prev) => prev.map((n) => (n.id === left ? { ...n, unread: was.some((c) => !!c.unread), mentions: was.reduce((t, c) => t + (c.mentions ?? 0), 0) } : n)));
    nestRef.current = { id: next?.id ?? "", closed: !!next?.closed };
    setNest(next?.id ?? "");
    setNestId(next?.id ?? "");
    try { localStorage.setItem("sparrow.nest", next?.id ?? ""); } catch { /* ignore */ }
    activeRef.current = ""; setActive("");
    clearView();
    live.current.channels = [];
    setChannels([]); setCategories([]); setChannelsError(false); setRoster([]); setEmojis(null); setEvents(null); setPerms([]); setRulesRequired(false); setRulesText(null);
    setShowPins(false); setShowThreads(false); setShowAdmin(false); setManage(null); setNestMenu(false); setNestDialog(null);
    if (next && !next.closed) await Promise.all([refreshMe(), syncChannels(tokenRef.current)]);
  }

  const nestTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  async function syncNests(prefer = "", attempt = 0): Promise<void> {
    if (nestTimer.current) clearTimeout(nestTimer.current);
    try {
      const { nests: list, canCreate } = await listNests(tokenRef.current);
      setNests(list); setCanStartNest(canCreate); setNestsReady(true);
      const current = nestRef.current;
      const want = prefer || current.id || localStorage.getItem("sparrow.nest");
      const next = list.find((n) => n.id === want) ?? list.find((n) => !n.closed) ?? list[0] ?? null;
      if (current.id && !prefer && next?.id !== current.id) setToast("You are no longer in that nest.");
      if ((next?.id ?? "") !== current.id || !!next?.closed !== current.closed) await enterNest(next);
    } catch {
      if (attempt < 5) nestTimer.current = setTimeout(() => void syncNests(prefer, attempt + 1), Math.min(2000 * (attempt + 1), 8000));
      else setChannelsError(true);
    }
  }
  function goTo(inNest: string, channelId: string) {
    if (window.location.pathname === "/aviary") navigate("/");
    if (inNest === nestRef.current.id) return joinChannel(channelId);
    const next = live.current.nests.find((n) => n.id === inNest);
    if (!next) return;
    lastChannel.current[inNest] = channelId;
    void enterNest(next);
  }

  const pinged = rail.reduce((n, x) => n + x.mentions, 0);
  useEffect(() => { document.title = pinged ? `(${pinged}) Sparrow` : "Sparrow"; }, [pinged]);

  // Says when Sparrow is in front of you here, so your other devices can stay quiet.
  useEffect(() => {
    if (!connected) return;
    let was: boolean | null = null;
    const tell = () => { const focused = !document.hidden && document.hasFocus() && !covered; if (focused !== was) { was = focused; wsSend({ type: "presence.focus", focused }); } };
    tell();
    window.addEventListener("focus", tell); window.addEventListener("blur", tell); document.addEventListener("visibilitychange", tell);
    return () => { window.removeEventListener("focus", tell); window.removeEventListener("blur", tell); document.removeEventListener("visibilitychange", tell); };
  }, [connected, covered]);

  // Idle after five minutes without input.
  useEffect(() => {
    if (!connected) return;
    let idle = false, last = Date.now();
    const awake = () => { last = Date.now(); if (idle) { idle = false; wsSend({ type: "presence.idle", idle }); } };
    const timer = setInterval(() => { if (!idle && Date.now() - last > 5 * 60_000) { idle = true; wsSend({ type: "presence.idle", idle }); } }, 15_000);
    const events = ["pointermove", "keydown", "touchstart", "focus"] as const;
    for (const e of events) window.addEventListener(e, awake);
    return () => { clearInterval(timer); for (const e of events) window.removeEventListener(e, awake); };
  }, [connected]);

  useEffect(() => {
    if (!connected) return;
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); setShowSwitch((v) => !v); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [connected]);

  useEffect(() => { document.documentElement.setAttribute("data-theme", theme); try { localStorage.setItem("sparrow.theme", theme); } catch { /* storage is off, so it only lasts until a reload */ } }, [theme]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("premium") === "paid") setBackFromPaying(true);
    if (params.has("premium")) window.history.replaceState({}, "", "/");
    // Opened by tapping a notification.
    const [toNest, toChannel] = (params.get("open") ?? "").split(".");
    if (toNest) {
      localStorage.setItem("sparrow.nest", toNest);
      if (toChannel === "reports" || toChannel === "requests" || toChannel === "events") setOpenFirst({ nest: toNest, what: toChannel });
      else if (toChannel) lastChannel.current[toNest] = toChannel;
      window.history.replaceState({}, "", "/");
    }
    // An invite link has to survive signing up, which can finish in another tab.
    const invited = /^\/join\/([\w-]+)/.exec(window.location.pathname)?.[1];
    if (invited) {
      localStorage.setItem("sparrow.invite", invited);
      window.history.replaceState({}, "", "/"); setPath("/");
      setNotice("You have been invited to a nest. Log in or create an account to join it.");
    }
  }, []);
  useEffect(() => {
    if (window.location.pathname.startsWith("/reset")) return;
    const saved = localStorage.getItem("sparrow.token");
    if (saved) void restoreSession(saved); else setBooting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const onPop = () => {
      setPath(window.location.pathname);
      // On a phone, going back from a conversation leads to the list of them.
      if (window.location.pathname === "/" && !window.history.state?.chat && window.matchMedia(PHONE).matches) setNavOpen(true);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (connected && !navOpen && path === "/" && !window.history.state?.chat && window.matchMedia(PHONE).matches) window.history.pushState({ chat: true }, "", "/");
  }, [connected, navOpen, path]);
  const goHome = () => { if (window.history.state?.chat) window.history.back(); else setNavOpen(true); };
  useEffect(() => { if (connected) setBooting(false); }, [connected]);
  useEffect(() => {
    if (!connected || !nestsReady) return;
    const code = localStorage.getItem("sparrow.invite");
    if (code) { localStorage.removeItem("sparrow.invite"); setAddNest({ code }); }
    if (openFirst) { setOpenFirst(null); void (openFirst.what === "events" ? openEvents(openFirst.nest) : openReports(openFirst.nest, openFirst.what === "requests" ? "requests" : true)); }
  }, [connected, nestsReady]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!connected || !backFromPaying) return;
    setBackFromPaying(false);
    void (async () => {
      try {
        await refreshPremium(tokenRef.current);
        const { profile: mine } = await getMe(tokenRef.current);
        setProfile(mine);
        setToast(mine.subscription ? "Thank you. You have Songbird." : "Your payment is still going through. Check your profile in a few minutes.");
      } catch { setToast("Could not check your payment. Look at your profile in a few minutes."); }
    })();
  }, [connected, backFromPaying]);
  const aviaryStaff = isAviaryStaff(user?.appRole);
  const songbird = aviaryStaff || !!profile.premiumUntil;
  useEffect(() => {
    if (!connected || !aviaryStaff) return;
    const load = () => void aviary(tokenRef.current).overview().then((o) => setAviaryReports(o.totals.reports), () => {});
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [connected, aviaryStaff]);
  useEffect(() => {
    if (!hasPerm(perms, "view_reports")) { setReportCount(0); return; }
    let active = true;
    const load = async () => { try { const n = await reportsCount(tokenRef.current); if (active) setReportCount(n); } catch { /* ignore */ } };
    load();
    const id = setInterval(load, 45000);
    return () => { active = false; clearInterval(id); };
  }, [perms, showAdmin]);
  const loadWaiting = useCallback(async () => {
    const at = nestRef.current.id;
    if (!at) return;
    try { const n = (await listRequests(tokenRef.current)).length; if (nestRef.current.id === at) setWaitingCount(n); } catch { /* the next one catches up */ }
  }, []);
  useEffect(() => { if (hasPerm(perms, "manage_invites")) void loadWaiting(); else setWaitingCount(0); }, [perms, showAdmin, loadWaiting]);

  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCtx(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx]);

  function connect(token: string) {
    if (reconnectRef.current) { clearTimeout(reconnectRef.current); reconnectRef.current = null; }
    // Only ever one live socket, or every event would be counted twice.
    const old = socketRef.current;
    const socket = new WebSocket(GATEWAY_URL);
    socketRef.current = socket;
    old?.close();
    heard.current = Date.now();
    // A phone changing networks can leave an attempt hanging for minutes.
    const giveUp = setTimeout(lost, 10000);
    const slowTimer = setTimeout(() => { if (!everConnectedRef.current) { setConnectSlow(true); setBooting(false); } }, 10000);
    socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token } satisfies ClientMessage));
    socket.onmessage = (event) => {
      if (socketRef.current !== socket) return;
      heard.current = Date.now();
      const msg: ServerMessage = JSON.parse(event.data);
      if (msg.type === "auth.ok") {
        clearTimeout(slowTimer); clearTimeout(giveUp);
        setConnected(true);
        setConnectSlow(false);
        setBooting(false);
        everConnectedRef.current = true;
        reconnectAttempts.current = 0;
        setStatus({ status: msg.status, custom: msg.customStatus });
        // A send that was cut off by a dropped connection goes back in the box.
        for (const nonce of [...sending.current.keys(), ...sendingPolls.current.keys()]) restoreDraft(nonce);
        lastAck.current = ""; missed.current = [];
        if (activeRef.current) socket.send(JSON.stringify({ type: "channel.join", channelId: activeRef.current } satisfies ClientMessage));
        void syncNests().then(() => syncChannels(token));
        void refreshMe(); // roles or rules may have changed while it was cut off
        if (keepaliveRef.current) clearInterval(keepaliveRef.current);
        keepaliveRef.current = setInterval(checkAlive.current, 25000);
      } else if (msg.type === "auth.error") { if (/suspend|banned/i.test(msg.reason)) setBanned(true); setError(errorText(null, msg.reason)); forgetToken(localStorage, token); tokenRef.current = ""; everConnectedRef.current = false; clearDrafts(); setUser(null); socket.close();
        // Loads the page afresh, as when signing out, so whoever signs in next starts clean.
        if (!/suspend|banned/i.test(msg.reason)) { try { sessionStorage.setItem("sparrow.signed-out", errorText(null, msg.reason)); } catch { /* only the reason is lost */ } window.location.assign("/login"); } }
      else if (msg.type === "history") {
        if (msg.channelId !== activeRef.current) return;
        const jump = pendingJump.current;
        pendingJump.current = "";
        const latest = () => {
          atBottom.current = true;
          setMessages(msg.messages);
          changeMore({ older: msg.hasMore, newer: false });
          const seen = msg.lastReadAt;
          setDivider((seen && msg.messages.find((m) => m.createdAt > seen && m.authorId !== live.current.user?.id && !m.system)?.id) || null);
        };
        if (jump) void showAround(msg.channelId, jump, latest); else latest();
      }
      else if (msg.type === "message.new") {
        const m = msg.message;
        patchChannel(m.channelId, () => ({ last: { id: m.id, authorId: m.authorId, authorName: m.authorName, text: (m.content || m.card?.title || stickerLabel(m.sticker?.name) || m.attachments?.[0]?.filename || "").slice(0, 120), system: m.system, at: m.createdAt } }));
        if (msg.nonce) { sending.current.delete(msg.nonce); sendingPolls.current.delete(msg.nonce); }
        if (m.channelId !== activeRef.current) return;
        setTyping((t) => { if (!t[m.authorId]) return t; const n = { ...t }; delete n[m.authorId]; return n; });
        const mine = m.authorId === live.current.user?.id;
        const away = document.hidden || !document.hasFocus(), unseen = away || live.current.covered;
        const pinged = mentionsMe(m, live.current.user) && !live.current.ignored.includes(m.authorId);
        if (!mine && live.current.covered) patchChannel(m.channelId, (c) => ({ unread: (c.unread ?? 0) + 1, mentions: (c.mentions ?? 0) + (pinged ? 1 : 0) }));
        if (moreRef.current.newer) { missed.current.push(m); if (msg.nonce) toPresent(); return; }
        if (mine) { if (msg.nonce) atBottom.current = true; setDivider(null); }
        else if (unseen || !atBottom.current) {
          setDivider((d) => (d && live.current.messages.some((x) => x.id === d) && lastAck.current !== live.current.messages.at(-1)?.id ? d : m.id));
          if ((away || (unseen && pinged)) && !live.current.ignored.includes(m.authorId) && msg.notify) alertUser(m.system ? `New member: ${m.authorName}` : m.authorName, m.content || m.card?.title || stickerLabel(m.sticker?.name) || "Sent a file", m.channelId, { nestId: nestRef.current.id, channelId: m.channelId });
        }
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      }
      else if (msg.type === "presence.update") setOnline(msg.online);
      else if (msg.type === "message.deleted") {
        // What shows under the channel's name is gone too, so ask what comes before it.
        if (live.current.channels.some((c) => c.last?.id === msg.messageId)) void syncChannels(tokenRef.current);
        if (msg.channelId !== activeRef.current) return;
        missed.current = missed.current.filter((m) => m.id !== msg.messageId);
        setMessages((prev) => prev.filter((m) => m.id !== msg.messageId).map((m) => (m.replyTo?.id === msg.messageId ? { ...m, replyTo: { ...m.replyTo, content: "", deleted: true } } : m)));
      }
      else if (msg.type === "message.thread") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, thread: msg.thread } : m))); }
      else if (msg.type === "channel.acked") { if (live.current.channels.some((c) => c.id === msg.channelId)) patchChannel(msg.channelId, () => ({ unread: 0, mentions: 0 })); else void syncNests(); }
      else if (msg.type === "nests.changed") void syncNests();
      else if (msg.type === "channels.changed") void syncChannels(tokenRef.current);
      else if (msg.type === "roster.changed") refreshRoster();
      else if (msg.type === "emojis.changed") void loadEmojis();
      else if (msg.type === "events.changed") void loadEvents();
      else if (msg.type === "event.soon") {
        const when = whenText(msg.startsAt, null);
        setToast(`Starting soon: ${msg.title}, ${when}.`);
        alertUser(`${msg.title} is starting soon`, `Starts ${when}.`, `event-${msg.eventId}`, { nestId: msg.nestId, events: true });
      }
      else if (msg.type === "report.new") {
        if (msg.nestId === nestRef.current.id) void reportsCount(tokenRef.current).then(setReportCount, () => {});
        setToast(`New report in ${msg.nestName}.`);
        alertUser(`New report in ${msg.nestName}`, "Tap to see it.", `reports-${msg.nestId}`, { nestId: msg.nestId, reports: true });
      }
      else if (msg.type === "request.new") {
        if (msg.nestId === nestRef.current.id) void loadWaiting();
        setToast(`Someone wants to join ${msg.nestName}.`);
        alertUser(`New request to join ${msg.nestName}`, "Tap to see it.", `requests-${msg.nestId}`, { nestId: msg.nestId, requests: true });
      }
      else if (msg.type === "request.approved") {
        setToast(`You're in: ${msg.nestName}.`);
        alertUser(`You're in: ${msg.nestName}`, "Your request to join was approved.", `joined-${msg.nestId}`, { nestId: msg.nestId });
      }
      else if (msg.type === "me.changed") { void refreshMe(); void loadWarnings(); }
      else if (msg.type === "message.edited") { patchChannel(msg.channelId, (c) => (c.last?.id === msg.messageId ? { last: { ...c.last, text: msg.content.slice(0, 120) } } : {})); if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, content: msg.content, editedAt: msg.editedAt } : m))); }
      else if (msg.type === "message.reactions") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, reactions: msg.reactions } : m))); }
      else if (msg.type === "message.poll") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, poll: msg.poll } : m))); }
      else if (msg.type === "message.pinned") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, pinned: msg.pinned } : m))); }
      else if (msg.type === "channel.activity" && msg.nestId !== nestRef.current.id) {
        setNests((prev) => prev.map((n) => (n.id === msg.nestId ? { ...n, unread: true, mentions: n.mentions + (msg.mention ? 1 : 0) } : n)));
        if (worthAlert(msg)) alertUser(msg.system ? `New member: ${msg.authorName}` : `${msg.authorName} in ${live.current.nests.find((n) => n.id === msg.nestId)?.name ?? "another nest"}`, msg.preview, msg.channelId, { nestId: msg.nestId, channelId: msg.channelId });
      }
      else if (msg.type === "channel.activity") {
        patchChannel(msg.channelId, (c) => ({ unread: (c.unread ?? 0) + 1, mentions: (c.mentions ?? 0) + (msg.mention ? 1 : 0), last: { id: msg.messageId, authorId: msg.authorId, authorName: msg.authorName, text: msg.preview, system: msg.system, at: msg.at } }));
        if (worthAlert(msg)) alertUser(msg.system ? `New member: ${msg.authorName}` : `${msg.authorName} in #${live.current.channels.find((c) => c.id === msg.channelId)?.name ?? "a channel"}`, msg.preview, msg.channelId, { nestId: msg.nestId, channelId: msg.channelId });
      }
      else if (msg.type === "typing") { if (msg.channelId === activeRef.current) { const uid = msg.userId, dn = msg.displayName; setTyping((t) => ({ ...t, [uid]: dn })); clearTimeout(typingTimers.current[uid]); typingTimers.current[uid] = setTimeout(() => setTyping((t) => { const n = { ...t }; delete n[uid]; return n; }), 4000); } }
      else if (msg.type === "error") { if (msg.nonce) restoreDraft(msg.nonce); if (/muted/i.test(msg.reason)) { setMutedNotice(errorText(null, msg.reason)); setTimeout(() => setMutedNotice(""), 8000); } else setToast(errorText(null, msg.reason)); }
    };
    socket.onclose = lost;
    checkAlive.current = () => {
      if (socketRef.current !== socket) return;
      if (socket.readyState !== WebSocket.OPEN) return lost();
      // The gateway answers every ping. Silence means the connection is dead,
      // even though the browser still calls it open.
      const asked = Date.now();
      socket.send(JSON.stringify({ type: "presence.ping" } satisfies ClientMessage));
      setTimeout(() => { if (heard.current < asked) lost(); }, 6000);
    };
    function lost() {
      clearTimeout(slowTimer); clearTimeout(giveUp);
      if (socketRef.current !== socket) return;
      socketRef.current = null; // so nothing late from this one counts
      socket.close();
      setConnected(false);
      if (keepaliveRef.current) { clearInterval(keepaliveRef.current); keepaliveRef.current = null; }
      if (tokenRef.current && localStorage.getItem("sparrow.token")) {
        const delay = Math.min(1000 * 2 ** reconnectAttempts.current, 15000);
        reconnectAttempts.current += 1;
        reconnectRef.current = setTimeout(() => connect(tokenRef.current), delay);
      }
    }
  }

  // Coming back to the app, or back online: do not sit out the rest of the
  // wait, and check a connection that slept in the background still works.
  const wake = useRef(() => {});
  wake.current = () => {
    if (document.visibilityState !== "visible") return;
    if (socketRef.current?.readyState === WebSocket.OPEN) return checkAlive.current();
    // An attempt begun in the background may never finish, so start a fresh one.
    if (tokenRef.current && everConnectedRef.current) { reconnectAttempts.current = 0; connect(tokenRef.current); }
  };
  useEffect(() => {
    const onWake = () => wake.current();
    document.addEventListener("visibilitychange", onWake); window.addEventListener("online", onWake);
    return () => { document.removeEventListener("visibilitychange", onWake); window.removeEventListener("online", onWake); };
  }, []);

  // Load the channel list with automatic retry. An empty list is abnormal
  // (general always exists), so we treat empty or a failed request the same:
  // surface a retry affordance and keep retrying in the background, so an open
  // client heals itself once the API recovers without needing a reload.
  const channelSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  async function syncChannels(token: string, attempt = 0): Promise<void> {
    const at = nestRef.current;
    if (!at.id || at.closed) return;
    try {
      const { channels: list, categories: cats } = await getChannels(token);
      if (nestRef.current.id !== at.id) return; // switched nests while this was loading
      if (list.length) {
        if (!list.some((c) => c.id === activeRef.current)) {
          const back = list.find((c) => c.id === lastChannel.current[at.id]) ?? list.find((c) => c.name === "general" && c.kind !== "thread") ?? list[0]!;
          if (activeRef.current) setToast("That channel is no longer available.");
          joinChannel(back.id);
        }
        setChannels(list);
        setCategories(cats ?? []);
        setChannelsError(false);
      } else {
        setChannelsError(true);
        if (attempt < 5) {
          if (channelSyncTimer.current) clearTimeout(channelSyncTimer.current);
          channelSyncTimer.current = setTimeout(() => void syncChannels(token, attempt + 1), Math.min(2000 * (attempt + 1), 8000));
        }
      }
      void loadRoster();
    } catch {
      if (nestRef.current.id !== at.id) return;
      setChannelsError(true);
      if (attempt < 5) {
        if (channelSyncTimer.current) clearTimeout(channelSyncTimer.current);
        channelSyncTimer.current = setTimeout(() => void syncChannels(token, attempt + 1), Math.min(2000 * (attempt + 1), 8000));
      }
    }
  }

  async function restoreSession(token: string) {
    setNest(localStorage.getItem("sparrow.nest") ?? "");
    tokenRef.current = token;
    let meRes: Awaited<ReturnType<typeof getMe>>;
    try { meRes = await untilAnswered(() => getMe(token), () => setConnectSlow(true)); }
    catch (e) {
      forgetToken(localStorage, token); tokenRef.current = "";
      setBanned((e as { status?: number }).status === 403); setUser(null); setConnectSlow(false); setBooting(false);
      return;
    }
    setConnectSlow(false);
    const who = meRes.user;
    setUser(who);
    setMe(who.displayName);
    if (meRes.profile) setProfile(meRes.profile);
    if (!who.emailVerified) { setBooting(false); return; }
    await syncNests();
    connect(token);
  }

  async function enterApp(token: string, who: AuthUser) {
    setConnectSlow(false);
    tokenRef.current = token;
    localStorage.setItem("sparrow.token", token);
    setUser(who);
    setMe(who.displayName);
    setAuthStage("form");
    setBooting(false);
    if (window.location.pathname === "/login") { window.history.replaceState({}, "", "/"); setPath("/"); }
    if (!who.emailVerified) return;
    try { const me = await getMe(token); setUser(me.user); if (me.profile) setProfile(me.profile); } catch { /* non-fatal */ }
    await syncNests();
    connect(token);
  }

  async function submitAuth() {
    setError("");
    if (!email.trim() || !password.trim() || (mode === "register" && !username.trim())) return;
    setBusy(true);
    try {
      const result = mode === "register"
        ? await register(email.trim(), username.trim(), displayName.trim(), password)
        : await login(email.trim(), password);
      if (result.token && result.user) { await enterApp(result.token, result.user); return; }
      if (result.mfaToken) {
        setMfaToken(result.mfaToken);
        setMfaEmail(email.trim());
        setLaterLeft(result.laterLeft ?? 0);
        setMfaApp(result.methods?.includes("totp") ?? true);
        setAuthStage(result.enrollRequired ? "enroll" : "mfa");
      }
    } catch (err) {
      setError(errorText(err, "Something went wrong"));
    } finally {
      setBusy(false);
    }
  }

  async function submitForgot() {
    setError("");
    if (!email.trim()) return;
    setBusy(true);
    try { await forgotPassword(email.trim()); setForgotSent(true); }
    catch (err) { setError(errorText(err, "Something went wrong")); }
    finally { setBusy(false); }
  }

  async function resendVerify() {
    if (!user) return;
    setVerifyMsg("");
    try { await resendVerification(user.email); setVerifyMsg("Verification email sent."); }
    catch { setVerifyMsg("Could not send right now."); }
  }

  // Loads the page afresh, so nothing of this account is left for the next person.
  async function signOut() {
    try { await logout(tokenRef.current); } catch { /* offline: still forget it here */ }
    await pausePush();
    forgetAccount();
  }
  function forgetAccount() {
    localStorage.removeItem("sparrow.token"); localStorage.removeItem("sparrow.nest"); localStorage.removeItem("sparrow.ignored"); clearDrafts();
    window.location.assign("/login");
  }

  function applyAuth(result: { token: string; user: AuthUser }, reconnect: boolean) {
    tokenRef.current = result.token;
    localStorage.setItem("sparrow.token", result.token);
    setUser(result.user);
    setMe(result.user.displayName);
    if (reconnect) connect(result.token);
  }

  function openSettings() {
    setSDisplay(user?.displayName ?? "");
    setSUsername(user?.username ?? "");
    setSBio(profile.bio ?? "");
    setSTz(profile.timezone ?? ""); // empty is no time zone, and only they can add one
    setSettingsMsg("");
    setSettingsErr("");
    setShowSettings(true);
    // Songbird may have started or ended since the page loaded.
    void getMe(tokenRef.current).then((m) => setProfile(m.profile), () => {});
  }

  async function saveDisplay() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      applyAuth(await changeDisplayName(tokenRef.current, sDisplay.trim()), true);
      setSettingsMsg("Display name updated.");
    } catch (err) { setSettingsErr(errorText(err, "Could not update")); }
  }

  async function saveUsername() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      applyAuth(await changeUsername(tokenRef.current, sUsername.trim()), false);
      setSettingsMsg("Username updated.");
    } catch (err) { setSettingsErr(errorText(err, "Could not update")); }
  }

  async function saveProfile() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      const { profile: next } = await updateProfile(tokenRef.current, { bio: sBio.trim() || null, timezone: sTz });
      setProfile((p) => ({ ...p, ...next }));
      setSettingsMsg("Profile saved.");
    } catch (err) { setSettingsErr(errorText(err, "Could not update")); }
  }

  async function openUserProfile(id: string) {
    try { setViewProfile((await getUserProfile(tokenRef.current, id)).profile); }
    catch { setToast("Could not load that profile."); }
  }

  type Ctx = { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number };
  function openMessageCtx(e: Ctx, m: ChatMessage) {
    e.preventDefault();
    const mine = m.authorId === user?.id;
    const items: { label: string; danger?: boolean; onClick: () => void }[] = [];
    items.push({ label: "Reply", onClick: () => replyTo(m) });
    if (canThread || m.thread) items.push({ label: m.thread ? "Open thread" : "Start a thread", onClick: () => openThread(m) });
    if (can("manage_messages")) items.push({ label: m.pinned ? "Unpin" : "Pin", onClick: () => togglePin(m) });
    if (mine) items.push({ label: "Edit", onClick: () => setEditingId(m.id) });
    items.push({ label: "Copy text", onClick: () => { try { void navigator.clipboard?.writeText([m.card?.title, m.card?.link, m.content].filter(Boolean).join("\n")); } catch { /* ignore */ } } });
    if (!m.app) items.push({ label: "View profile", onClick: () => openUserProfile(m.authorId) });
    if (!mine && !m.app) items.push({ label: `Block ${m.authorName}`, onClick: () => void toggleBlock(m.authorId, m.authorName) });
    if (!mine) items.push({ label: "Report", onClick: () => setReporting({ messageId: m.id, name: m.authorName, text: m.content }) });
    if (mine || can("manage_messages")) items.push({ label: "Delete", danger: true, onClick: () => deleteMsg(m) });
    setCtx({ x: e.clientX, y: e.clientY, items });
  }
  function openUserCtx(e: Ctx, id: string, name: string) {
    e.preventDefault();
    e.stopPropagation();
    const mine = id === user?.id;
    const items: { label: string; danger?: boolean; onClick: () => void }[] = [{ label: "View profile", onClick: () => openUserProfile(id) }];
    if (!mine) items.push({ label: `${ignored.includes(id) ? "Unblock" : "Block"} ${name}`, onClick: () => void toggleBlock(id, name) }, { label: `Report ${name}`, onClick: () => setReporting({ userId: id, name }) });
    if (!mine && (can("mute_members") || can("ban_members"))) {
      if (can("mute_members")) items.push({ label: `Warn ${name}`, onClick: () => setAsking(warnQuestion(tokenRef.current, id, name)) });
      if (can("mute_members")) items.push({ label: `Mute ${name}`, onClick: () => ctxMute(id, name) });
      if (can("ban_members")) items.push({ label: `Ban ${name}`, danger: true, onClick: () => ctxBan(id, name) });
    }
    setCtx({ x: e.clientX, y: e.clientY, items });
  }
  async function ctxMute(id: string, name: string) {
    const mins = askMinutes(name);
    if (!mins) return;
    try { await muteMember(tokenRef.current, id, mins); setToast(`Muted ${name}.`); }
    catch (e) { setToast(errorText(e, "Could not mute.")); }
  }
  async function ctxBan(id: string, name: string) {
    if (!window.confirm(`Ban ${name}? They lose access to this nest, and invites will not let them back in.`)) return;
    try { await banMember(tokenRef.current, id); setToast(`Banned ${name}.`); }
    catch (e) { setToast(errorText(e, "Could not ban.")); }
  }

  function joinChannel(id: string) {
    setNavOpen(false);
    if (id === activeRef.current) return;
    pendingJump.current = "";
    activeRef.current = id;
    setActive(id);
    lastChannel.current[nestRef.current.id] = id;
    clearView();
    setShowPins(false); setShowThreads(false);
    wsSend({ type: "channel.join", channelId: id });
  }

  function replyTo(m: ChatMessage) { const d = draftFor(m.channelId); d.reply = m; d.replyPing = true; setComposerKey((k) => k + 1); }

  function openThread(m: ChatMessage) { if (m.thread) joinChannel(m.thread.id); else setThreadFrom(m); }
  async function startThread(m: ChatMessage, name: string) {
    const thread = await createThread(tokenRef.current, m.channelId, m.id, name);
    setChannels((prev) => (prev.some((c) => c.id === thread.id) ? prev : [...prev, thread]));
    joinChannel(thread.id);
  }

  async function changePicture(kind: "avatar" | "banner", file: File | null) {
    setSettingsMsg(""); setSettingsErr("");
    try {
      const small = file && await cropPicture(file, kind).catch(() => { throw new Error("That file is not an image Sparrow can read."); });
      const id = small ? (await uploadFile(tokenRef.current, small, small.name)).id : null;
      if (kind === "avatar") {
        const { avatarUrl } = await setAvatar(tokenRef.current, id);
        setRoster((prev) => prev.map((r) => (r.id === user?.id ? { ...r, avatarUrl } : r)));
      } else {
        const { bannerUrl } = await setBanner(tokenRef.current, id);
        setProfile((p) => ({ ...p, bannerUrl }));
      }
      const what = kind === "avatar" ? "Profile picture" : "Banner";
      setSettingsMsg(id ? `${what} updated.` : `${what} removed.`);
    } catch (e) { setSettingsErr(errorText(e, "Could not update your picture")); }
  }

  function channelMade(channel: Channel) {
    setChannels((prev) => prev.some((c) => c.id === channel.id) ? prev : [...prev, channel]);
    if (channel.category) setCategories((prev) => prev.includes(channel.category!) ? prev : [...prev, channel.category!]);
    setAdding(null); setNavOpen(false);
    if (inAviary) navigate("/");
    joinChannel(channel.id);
  }

  function finishEdit(m: ChatMessage, content: string | null) {
    if (content && !wsSend({ type: "message.edit", channelId: m.channelId, messageId: m.id, content })) { setToast("You are offline. Your edit was not saved."); return; }
    setEditingId("");
  }

  function deleteMsg(m: ChatMessage) {
    if (!window.confirm("Delete this message for everyone?")) return;
    socketRef.current?.send(JSON.stringify({ type: "message.delete", channelId: m.channelId, messageId: m.id } satisfies ClientMessage));
  }

  function react(m: ChatMessage, emoji: string) { wsSend({ type: "message.react", channelId: m.channelId, messageId: m.id, emoji }); }

  function togglePin(m: ChatMessage) {
    socketRef.current?.send(JSON.stringify({ type: "message.pin", channelId: m.channelId, messageId: m.id, pinned: !m.pinned } satisfies ClientMessage));
  }

  function sendMessage(d: Draft): boolean {
    const channelId = activeRef.current;
    const nonce = Math.random().toString(36).slice(2);
    const ok = wsSend({
      type: "message.send", channelId, content: d.text, nonce,
      ...(d.reply ? { replyToId: d.reply.id, replyPing: d.replyPing } : {}),
      ...(d.uploads.length ? { attachmentIds: d.uploads.flatMap((u) => (u.done ? [u.done.id] : [])), hiddenIds: d.uploads.flatMap((u) => (u.done && u.hidden ? [u.done.id] : [])) } : {})
    });
    if (ok) sending.current.set(nonce, { channelId, draft: d }); else setToast("You are offline. Your message is still in the box.");
    return ok;
  }
  function sendPoll(channelId: string, form: PollForm): boolean {
    const nonce = Math.random().toString(36).slice(2), { question, ...poll } = form;
    const ok = wsSend({ type: "message.send", channelId, content: question, nonce, poll });
    if (ok) sendingPolls.current.set(nonce, { channelId, form });
    return ok;
  }
  function sendSticker(s: NestEmoji, d: Draft): boolean {
    const ok = wsSend({ type: "message.send", channelId: activeRef.current, content: "", nonce: Math.random().toString(36).slice(2), stickerId: s.id, ...(d.reply ? { replyToId: d.reply.id, replyPing: d.replyPing } : {}) });
    if (!ok) setToast("You are offline. Try again in a moment.");
    return ok;
  }
  // The server refused a message: hand the words back rather than losing them.
  function restoreDraft(nonce: string) {
    const poll = sendingPolls.current.get(nonce);
    if (poll) { sendingPolls.current.delete(nonce); setPollDraft(poll); return; }
    const failed = sending.current.get(nonce);
    sending.current.delete(nonce);
    if (!failed) return;
    putBack(draftFor(failed.channelId), failed.draft);
    setComposerKey((k) => k + 1);
  }

  function saveStatus(next: PresenceStatus, custom: string | null) {
    if (wsSend({ type: "presence.set", status: next, customStatus: custom })) setStatus({ status: next, custom });
  }
  function typingNow() {
    const now = Date.now();
    if (now - lastTypingSent.current > 2500) { lastTypingSent.current = now; wsSend({ type: "typing", channelId: activeRef.current }); }
  }

  const activeName = channels.find((c) => c.id === active)?.name ?? "general";
  const activeChannel = channels.find((c) => c.id === active);
  const parent = activeChannel?.parentId ? channels.find((c) => c.id === activeChannel.parentId) : undefined;
  const elsewhere = channels.some((c) => c.id !== active && !!c.unread) || nests.some((n) => n.id !== nestId && !!n.unread);
  const threads = channels.filter((c) => c.kind === "thread" && c.parentId === active);
  const isAnnouncement = activeChannel?.kind === "announcement";
  const canPost = !!user?.emailVerified && !!activeChannel?.canPost;
  const canThread = canPost && activeChannel?.kind !== "thread";
  const byId = new Map(roster.map((r) => [r.id, r]));
  const can = (key: string) => hasPerm(perms, key);
  const isStaff = permIsStaff(perms);
  const withMembers = showMembers && !!nest && !nest.closed && path !== "/aviary";
  const inAviary = path === "/aviary" && aviaryStaff;

  const verifyToken = path === "/verify" ? new URLSearchParams(window.location.search).get("token") : null;
  const resetToken = window.location.pathname.startsWith("/reset")
    ? new URLSearchParams(window.location.search).get("token")
    : null;
  if (path === "/terms") return <LegalPage doc={TERMS} onHome={() => navigate("/")} onLogin={() => navigate("/login")} />;
  if (path === "/privacy") return <LegalPage doc={PRIVACY} onHome={() => navigate("/")} onLogin={() => navigate("/login")} />;
  if (resetToken) return <ResetScreen token={resetToken} />;
  if (verifyToken) return <VerifyScreen token={verifyToken} onDone={() => {
    navigate("/");
    // Signed in here already: carry straight on. Otherwise they log in.
    if (user && tokenRef.current) void enterApp(tokenRef.current, { ...user, emailVerified: true }); else setNotice("Your email is confirmed. You can log in now.");
  }} />;
  if (banned) return <BannedScreen onBack={() => { setBanned(false); navigate("/login"); }} />;

  if (authStage !== "form" && !connected) {
    return (
      <MfaFlow stage={authStage} mfaToken={mfaToken} email={mfaEmail} hasApp={mfaApp} laterLeft={laterLeft}
        onComplete={enterApp}
        onBack={() => { setAuthStage("form"); setMfaToken(""); setError(""); }} />
    );
  }

  if (booting && !connected) return <LoadingScreen slow={connectSlow} onLogout={() => void signOut()} />;
  const toastBox = toast && <div className="toast" role="status">{toast}</div>;
  if (user && !user.emailVerified) {
    return <><VerifyWall email={user.email}
      onCheck={async () => { try { const { user: fresh } = await getMe(tokenRef.current); if (fresh.emailVerified) { await enterApp(tokenRef.current, fresh); } else { setToast("Not verified yet. Check your inbox and spam."); } } catch { setToast("Could not check right now."); } }}
      onResend={async () => { try { await resendVerification(user.email); setToast("Verification email sent."); } catch { setToast("Could not send right now."); } }}
      onLogout={() => void signOut()} />{toastBox}</>;
  }
  if (user && user.emailVerified && rulesRequired && !inAviary) {
    return <><RulesGate nest={nest?.name ?? "this nest"} rules={rulesText} others={nests.filter((n) => n.id !== nestId && !n.closed)} onGo={(n) => void enterNest(n)}
      onAgree={async () => { try { await acceptRules(tokenRef.current); setRulesRequired(false); } catch { setToast("Could not record that. Try again."); } }}
      onLogout={() => void signOut()} />{toastBox}</>;
  }
  if (user && !connected && !everConnectedRef.current) return <LoadingScreen slow={connectSlow} onLogout={() => void signOut()} />;

  if (!connected && !everConnectedRef.current) {
    return (
      <div className="landing">
        <section className="hero">
          <SkyBackground />
          <div className="hero-content">
            <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
            <h1 className="hero-title">Every voice matters.</h1>
            <p className="hero-sub">Your people. Your conversations. Your freedom.</p>
            <ul className="hero-points">
              <li><span className="hero-ic">&#9679;</span> Private by design, with no ads or tracking</li>
              <li><span className="hero-ic">&#9679;</span> Download or delete your data whenever you like</li>
              <li><span className="hero-ic">&#9679;</span> Built for communities, not engagement metrics</li>
            </ul>
            <p className="hero-foot">A private home for your community.</p>
            <img className="hero-pip" src="/sparrow/pip/svg/pip-welcome.svg" alt="" aria-hidden="true" />
          </div>
        </section>
        <section className="auth">
          <div className="auth-card">
            <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
            {notice && <p className="notice small">{notice}</p>}
            {mode === "forgot" ? (
              <>
                <h2 className="auth-title">Reset your password</h2>
                {forgotSent ? (
                  <p className="auth-lede">If an account exists for that email, a reset link is on its way. Check your inbox.</p>
                ) : (
                  <>
                    <p className="auth-lede">Enter your email and we will send you a reset link.</p>
                    <label className="field">
                      <span>Email</span>
                      <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && submitForgot()} />
                    </label>
                    <button className="button block" onClick={submitForgot} disabled={busy}>{busy ? "Please wait..." : "Send reset link"}</button>
                    {error && <p className="error small">{error}</p>}
                  </>
                )}
                <button className="link center" onClick={() => { setMode("login"); setError(""); setForgotSent(false); }}>Back to log in</button>
              </>
            ) : (
              <>
                <h2 className="auth-title">{mode === "register" ? "Create your account" : "Welcome back"}</h2>
                <p className="auth-lede">{mode === "register" ? "Join your community on Sparrow." : "Log in to your community."}</p>
                <label className="field">
                  <span>Email</span>
                  <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                {mode === "register" && (
                  <>
                    <label className="field">
                      <span>Username (yours alone, for mentions)</span>
                      <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Display name, how others see you <span className="muted">(optional)</span></span>
                      <input className="input" maxLength={MAX_DISPLAY_NAME} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
                    </label>
                  </>
                )}
                <label className="field">
                  <span>Password</span>
                  <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && submitAuth()} />
                </label>
                <button className="button block" onClick={submitAuth} disabled={busy}>
                  {busy ? "Please wait..." : mode === "register" ? "Create account" : "Log in"}
                </button>
                {mode === "register" && <p className="muted small terms-line">By creating an account you agree to the <button className="link" onClick={() => navigate("/terms")}>Terms</button> and <button className="link" onClick={() => navigate("/privacy")}>Privacy Policy</button>.</p>}
                {error && <p className="error small">{error}</p>}
                {mode === "login" && (
                  <button className="link center" onClick={() => { setMode("forgot"); setError(""); }}>Forgot your password?</button>
                )}
                <button className="link center" onClick={() => { setMode(mode === "register" ? "login" : "register"); setError(""); }}>
                  {mode === "register" ? "Already have an account? Log in" : "New here? Create an account"}
                </button>
              </>
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className={withMembers ? "app with-members" : "app"}>
      {!connected && <div className="reconnect-bar">Reconnecting to Sparrow...</div>}
      <NestRail nests={rail} active={nestId} open={navOpen} aviary={aviaryStaff ? aviaryReports : null} aviaryOpen={inAviary}
        onPick={(id) => { if (inAviary) navigate("/"); const n = nests.find((x) => x.id === id); if (n && id !== nestId) void enterNest(n); else if (inAviary) setNavOpen(false); }}
        onAdd={() => { setAddNest({ code: "" }); }} onAviary={() => { setNavOpen(false); navigate("/aviary"); }}>
        <div className="me">
          <button className="me-button" title="You" aria-label="You: profile, status and theme" aria-haspopup="menu" aria-expanded={meMenu} onClick={() => setMeMenu((v) => !v)}>
            <Avatar id={user?.id ?? ""} url={byId.get(user?.id ?? "")?.avatarUrl} size={36} status={status.status} />
          </button>
          {meMenu && <>
            <div className="pop-backdrop" onClick={() => setMeMenu(false)} />
            <div className="nest-menu right me-menu" role="menu">
              <div className="me-info"><strong>{me}</strong><span className="muted small">{status.custom ?? (user?.username ? `@${user.username}` : "Local account")}</span></div>
              <button role="menuitem" className="ctx-item" onClick={() => { setMeMenu(false); openSettings(); }}>Profile</button>
              <button role="menuitem" className="ctx-item" onClick={() => { setMeMenu(false); setShowStatus(true); }}>Set your status</button>
              <button role="menuitem" className="ctx-item" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? "Use light colours" : "Use dark colours"}</button>
              <div className="app-foot">
                <button className="link" onClick={() => navigate("/terms")}>Terms</button> · <button className="link" onClick={() => navigate("/privacy")}>Privacy</button>
                <div>Beta {APP_VERSION} · © {new Date().getFullYear()} Anchorlight</div>
              </div>
            </div>
          </>}
          {showStatus && <StatusPicker status={status.status} custom={status.custom} onSave={saveStatus} onClose={() => setShowStatus(false)} />}
        </div>
      </NestRail>
      <aside className={navOpen ? "sidebar open" : "sidebar"}>
        <div className="sidebar-head">
          {nest ? (
            <div className="pin-anchor nest-anchor">
              <button className={nest.name.length > 14 ? "ws-name long" : "ws-name"} aria-haspopup="menu" aria-expanded={nestMenu} title={nest.name} onClick={() => setNestMenu((v) => !v)}><span>{nest.name}</span><span className="caret"><IconChevron /></span></button>
              {nestMenu && (
                <>
                  <div className="pop-backdrop" onClick={() => setNestMenu(false)} />
                  <div className="nest-menu" role="menu">
                    {can("manage_invites") && <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setNestDialog("invite"); }}>Invite people</button>}
                    <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setNestDialog("emojis"); }}>Emojis and stickers</button>
                    {!nest.closed && <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setNestDialog("apps"); }}>Apps</button>}
                    {!nest.closed && <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setNestDialog("notifications"); }}>Notifications</button>}
                    {isStaff && <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setShowAdmin(true); }}>Staff tools</button>}
                    <button role="menuitem" className="ctx-item" onClick={() => { setNestMenu(false); setNestDialog("settings"); }}>{nest.owner || can("manage_nest") ? "Nest settings" : "Leave nest"}</button>
                  </div>
                </>
              )}
            </div>
          ) : <span className="ws-name">Sparrow</span>}
          <div className="head-actions">
            {nest && !nest.closed && <button className="ghost icon" title="Search" onClick={() => setShowSearch(true)}><IconSearch /></button>}
            {isStaff && <button className="ghost icon has-badge" title="Staff tools" onClick={() => setShowAdmin(waitingCount && !reportCount ? "requests" : true)}><IconShield />{reportCount + waitingCount > 0 && <span className="report-badge">{reportCount + waitingCount}</span>}</button>}
          </div>
        </div>
        {nest && !nest.closed && <button className="channel events-row" onClick={() => setNestDialog("events")}><span className="ch-name with-icon"><IconCalendar /> Events</span>{!!events?.some((e) => !e.cancelled) && <span className="muted small">{events.filter((e) => !e.cancelled).length} coming up</span>}</button>}
        {nest && !nest.closed && <div className="section-label">
          <span>Conversations</span>
          {can("manage_channels") && <div className="pin-anchor">
            <button className="add-ch" title="Create" aria-label="Create a channel or category" aria-haspopup="menu" aria-expanded={addMenu} onClick={() => setAddMenu((v) => !v)}><IconPlus /></button>
            {addMenu && <>
              <div className="pop-backdrop" onClick={() => setAddMenu(false)} />
              <div className="nest-menu right" role="menu">
                <button role="menuitem" className="ctx-item" onClick={() => { setAddMenu(false); setAdding({ category: "" }); }}>Create channel</button>
                <button role="menuitem" className="ctx-item" onClick={() => { setAddMenu(false); setEditCat({}); }}>Create category</button>
              </div>
            </>}
          </div>}
        </div>}
        {(() => {
          const lastLine = (c: Channel) => {
            if (!c.last) return c.topic ?? "Nothing here yet";
            if (ignored.includes(c.last.authorId)) return "Message hidden";
            return c.last.system ? c.last.text : `${c.last.authorId === user?.id ? "You" : c.last.authorName}: ${c.last.text}`;
          };
          const row = (c: Channel) => (
            <button key={c.id} className={`channel${c.id === active && !inAviary ? " active" : ""}${c.unread ? " unread" : ""}${c.kind === "thread" ? " thread" : ""}`} onClick={() => { if (inAviary) navigate("/"); setNavOpen(false); joinChannel(c.id); }}>
              <span className="ch-tile">{c.kind === "thread" ? <IconThread /> : c.kind === "announcement" ? <IconMegaphone /> : <IconFeather />}</span>
              <span className="ch-text">
                <span className="ch-name"><span>{c.name}</span></span>
                {c.kind !== "thread" && <span className="ch-last">{lastLine(c)}</span>}
              </span>
              <span className="ch-side">
              {c.last && c.kind !== "thread" && <time className="ch-when">{agoOf(c.last.at)}</time>}
              <span className="ch-marks">
              {!!c.visibility && c.visibility !== "public" && c.kind !== "thread" && <span className="ch-lock" title={c.visibility === "staff" ? "Staff only" : "Only some roles"} aria-label={c.visibility === "staff" ? "Staff only" : "Only some roles"}><IconLock /></span>}
              {c.mentions ? <span className="badge" title={`${c.mentions} mentions`}>{c.mentions > 99 ? "99+" : c.mentions}</span> : c.unread ? <span className="ch-new" title="Unread messages" /> : null}
              </span></span>
            </button>
          );
          // Quiet threads stay out of the way; the thread button lists them all.
          const renderCh = (c: Channel) => [row(c), ...channels.filter((t) => t.parentId === c.id && (t.id === active || t.unread || t.mentions)).map(row)];
          const tops = channels.filter((c) => c.kind !== "thread");
          const ungrouped = tops.filter((c) => !((c.category ?? "").trim()));
          const inUse = new Set(tops.map((c) => (c.category ?? "").trim()).filter(Boolean));
          const systemCats = inUse.has("System") ? ["System"] : [];
          const otherCats = [...categories, ...[...inUse].filter((c) => c !== "System" && !categories.includes(c))];
          const renderCat = (cat: string) => {
            const key = `${nestId}:${cat}`, shut = !!collapsedCats[key], mine = tops.filter((c) => (c.category ?? "").trim() === cat);
            return (
              <div key={cat} className={cat === "System" ? "cat-group cat-system" : "cat-group"}>
                <div className="cat-row">
                  <button className="cat-head" aria-expanded={!shut} onClick={() => setCollapsedCats((m) => ({ ...m, [key]: !m[key] }))}>
                    <span className={shut ? "cat-caret collapsed" : "cat-caret"} aria-hidden="true">›</span>
                    <span className="cat-name">{cat}</span>
                  </button>
                  {cat !== "System" && can("manage_channels") && <>
                    <button className="add-ch" title="Edit category" aria-label={`Edit the ${cat} category`} onClick={() => setEditCat({ name: cat })}><IconMore /></button>
                    <button className="add-ch" title="Create channel here" aria-label={`Create a channel in ${cat}`} onClick={() => setAdding({ category: cat })}><IconPlus /></button>
                  </>}
                </div>
                {mine.filter((c) => !shut || c.unread || c.id === active).map(renderCh)}
                {!mine.length && !shut && <p className="muted small cat-empty">No channels yet</p>}
              </div>
            );
          };
          return (
            <>
              {systemCats.map(renderCat)}
              {ungrouped.map(renderCh)}
              {otherCats.map(renderCat)}
            </>
          );
        })()}
        {channelsError && channels.length === 0 && (
          <div className="ch-reload">
            <span className="muted small">Couldn't load channels.</span>
            <button className="link small" onClick={() => { if (tokenRef.current) void syncNests().then(() => syncChannels(tokenRef.current)); }}>Retry</button>
          </div>
        )}
      </aside>
      {inAviary && user ? <Aviary token={tokenRef.current} me={{ id: user.id, appRole: user.appRole ?? "member" }} onReports={setAviaryReports} onMenu={() => setNavOpen(true)} onClose={() => navigate("/")} />
        : nestsReady && (!nest || nest.closed) ? <NoNest nest={nest} onAdd={() => setAddNest({ code: "" })} onMenu={() => setNavOpen(true)} /> : <main className="main">
        <header className="channel-head">
          <div className="channel-head-left">
            <button className="nav-toggle" aria-label="All conversations" onClick={goHome}><IconBack />{elsewhere && <span className="ch-new" />}</button>
            <span className="ch-tile">{parent ? <IconThread /> : isAnnouncement ? <IconMegaphone /> : <IconFeather />}</span>
            <span className="channel-title">
              <span className="channel-name">{activeName}</span>
              {parent ? <button className="link crumb" onClick={() => joinChannel(parent.id)}>Thread in {parent.name}</button>
                : <span className="channel-topic" title={activeChannel?.topic ?? undefined}>{activeChannel?.topic ?? (roster.length === 1 ? "1 member" : `${roster.length} members`)}</span>}
            </span>
          </div>
          <div className="channel-head-right">
            {isAnnouncement && <span className="slow-tag">announcement</span>}
            {!!activeChannel?.slowMode && <span className="slow-tag">slow {activeChannel.slowMode}s</span>}
            {parent && activeChannel?.parentMessageId && <button className="ghost" onClick={() => openMessage(parent.id, activeChannel.parentMessageId!)}>View original</button>}
            <div className="pin-anchor">
              <button className="ghost icon" title="More" aria-label="Threads, pinned messages and settings" aria-haspopup="menu" aria-expanded={chatMenu} onClick={() => setChatMenu((v) => !v)}><IconMore /></button>
              {chatMenu && <>
                <div className="pop-backdrop" onClick={() => setChatMenu(false)} />
                <div className="nest-menu right" role="menu">
                  {!parent && <button role="menuitem" className="ctx-item" onClick={() => { setChatMenu(false); setShowThreads(true); }}>Threads{threads.length ? ` (${threads.length})` : ""}</button>}
                  <button role="menuitem" className="ctx-item" onClick={() => { setChatMenu(false); setShowPins(true); }}>Pinned messages</button>
                  {can("manage_channels") && activeChannel && <button role="menuitem" className="ctx-item" onClick={() => { setChatMenu(false); setManage(activeChannel); }}>{parent ? "Thread settings" : "Channel settings"}</button>}
                </div>
              </>}
              {showThreads && (
                <>
                  <div className="pop-backdrop" onClick={() => setShowThreads(false)} />
                  <div className="pin-pop">
                    <div className="pin-pop-head">Threads in {activeName}</div>
                    {threads.length ? <ul className="switch-list">{threads.map((t) => <li key={t.id}><button onClick={() => joinChannel(t.id)}><span>{t.name}</span>{!!t.unread && <span className="muted small">{t.unread} new</span>}</button></li>)}</ul>
                      : <p className="muted small">No threads yet. Start one from any message to keep a side conversation together.</p>}
                  </div>
                </>
              )}
              {showPins && <PinsPopover token={tokenRef.current} channelId={active} name={activeName} onOpen={(id) => openMessage(active, id)} onClose={() => setShowPins(false)} />}
            </div>
            <button className={showMembers ? "ghost icon on" : "ghost icon"} title="The flock: who is in this nest" aria-label="Members" aria-pressed={showMembers} onClick={() => setShowMembers((v) => !v)}><IconPeople /></button>
          </div>
        </header>
        {user && user.emailVerified === false && (
          <div className="verify-banner">
            <span>Please verify your email to secure your account.</span>
            <button className="link" onClick={resendVerify}>Resend</button>
            {verifyMsg && <span className="muted">{verifyMsg}</span>}
          </div>
        )}
        <NestEmojis.Provider value={emojiContext}>
        <MessageList messages={messages} me={user ? { id: user.id, username: user.username } : null} canManage={can("manage_messages")} songbird={songbird} ignored={ignored}
          look={(id) => ({ color: byId.get(id)?.roleColor ?? null, avatarUrl: byId.get(id)?.avatarUrl ?? null, name: byId.get(id)?.displayName ?? null })}
          onVote={(m, options) => wsSend({ type: "poll.vote", channelId: m.channelId, messageId: m.id, options })} onEndPoll={(m) => { if (window.confirm("End this poll now? Nobody can vote after that.")) wsSend({ type: "poll.end", channelId: m.channelId, messageId: m.id }); }}
          hasMore={more.older} hasNewer={more.newer} dividerId={divider} target={target} atBottom={atBottom} editingId={editingId} canThread={canThread}
          intro={parent ? `This is the start of the thread "${activeName}".` : `This is the start of ${activeName}.`}
          onOlder={() => void loadPage("before")} onNewer={() => void loadPage("after")} onBottom={markRead} onPresent={toPresent} onJump={(id) => void showAround(active, id)}
          onEditStart={(m) => setEditingId(m.id)} onEditDone={finishEdit} onReact={react} onReply={replyTo} onThread={openThread}
          onReport={(m) => setReporting({ messageId: m.id, name: m.authorName, text: m.content })} onDelete={deleteMsg} onUnignore={(id) => void toggleBlock(id)} onMenu={openMessageCtx} onUserMenu={openUserCtx} onProfile={(id) => void openUserProfile(id)} />
        {Object.keys(typing).length > 0 && <div className="typing-line">{typingLabel(Object.values(typing))}</div>}
        {mutedNotice && (
          <div className="muted-banner">
            <img src="/sparrow/moderation/mascot/svg/pip-muted.svg" alt="" aria-hidden="true" />
            <span>{mutedNotice}</span>
          </div>
        )}
        {active && <Composer key={`${active}:${composerKey}`} channelId={active} token={tokenRef.current} roster={roster} mayPingAll={can("mention_everyone")} songbird={songbird} disabled={!canPost}
          label={canPost ? `Message ${activeName}` : !user?.emailVerified ? "Verify your email to start chatting" : isAnnouncement ? "Only some people can post announcements" : "Your role cannot post in this channel"}
          onSend={sendMessage} onSticker={sendSticker} onPoll={() => setPollDraft({ channelId: active, form: newPoll() })} onTyping={typingNow} onProblem={setToast}
          onEditLast={() => { const last = [...messages].reverse().find((m) => m.authorId === user?.id && !m.system && !m.sticker && !m.poll); if (last) setEditingId(last.id); }} />}
        </NestEmojis.Provider>
      </main>}
      {withMembers && <MemberPanel roster={roster} online={online} onProfile={(id) => void openUserProfile(id)} onMenu={openUserCtx} onClose={() => setShowMembers(false)} />}

      {toastBox}
      {ctx && (
        <div className="ctx-backdrop" onClick={() => setCtx(null)} onContextMenu={(e) => { e.preventDefault(); setCtx(null); }}>
          <div className="ctx-menu" style={menuPlace(ctx.x, ctx.y, ctx.items.length)} onClick={(e) => e.stopPropagation()}>
            {ctx.items.map((it, i) => (
              <button key={i} className={it.danger ? "ctx-item danger" : "ctx-item"} onClick={() => { it.onClick(); setCtx(null); }}>{it.label}</button>
            ))}
          </div>
        </div>
      )}
      {showAdmin && user && <AdminPanel key={String(showAdmin)} token={tokenRef.current} perms={perms} owner={!!nest?.owner} start={showAdmin === "requests" ? "requests" : undefined} onClose={() => setShowAdmin(false)} />}
      {asking && <Ask q={asking} onDone={(text) => { setAsking(null); setToast(text); }} onClose={() => setAsking(null)} />}
      {warnings[0] && <WarningNotice key={warnings[0].id} warning={warnings[0]} onRead={async () => { const { id } = warnings[0]!; await acknowledgeWarning(tokenRef.current, id); setWarnings((w) => w.filter((x) => x.id !== id)); }} />}
      {addNest && <AddNest token={tokenRef.current} code={addNest.code} canCreate={canStartNest} profile={profile} onClose={() => setAddNest(null)}
        onDone={(id) => { setAddNest(null); if (inAviary) navigate("/"); void syncNests(id); }} />}
      {nestDialog === "invite" && nest && <InviteDialog token={tokenRef.current} nest={nest} onClose={() => setNestDialog(null)} />}
      {pollDraft && <PollDialog start={pollDraft.form} onSend={(form) => sendPoll(pollDraft.channelId, form)} onClose={() => setPollDraft(null)} />}
      {nestDialog === "events" && nest && <EventsDialog token={tokenRef.current} list={events} canManage={can("manage_events")} nameOf={(id) => byId.get(id)?.displayName ?? "Former member"} onChanged={loadEvents} onClose={() => setNestDialog(null)} />}
      {nestDialog === "apps" && nest && <AppsDialog token={tokenRef.current} nestName={nest.name} channels={channels} canManage={can("manage_apps")} canMention={can("mention_everyone")} onClose={() => setNestDialog(null)} />}
      {nestDialog === "emojis" && nest && emojis && <EmojiManager token={tokenRef.current} nestName={nest.name} list={emojis} canManage={can("manage_emojis")} profile={profile} onChanged={loadEmojis} onClose={() => setNestDialog(null)} />}
      {nestDialog === "notifications" && nest && <NotificationsDialog token={tokenRef.current} nest={nest} channels={channels} device={needsHomeScreen ? "home-screen" : !canPush ? null : pushOn ? "on" : "off"}
        onNest={(notify) => setNests((prev) => prev.map((n) => (n.id === nest.id ? { ...n, notify } : n)))} onChannel={(id, notify) => patchChannel(id, () => ({ notify }))} onClose={() => setNestDialog(null)} />}
      {nestDialog === "settings" && nest && <NestSettings token={tokenRef.current} nest={nest} roster={roster} myId={user?.id ?? ""} canEdit={can("manage_nest")} onDone={(text) => { setToast(text); void syncNests(); }}
        onGone={(text) => void enterNest(null).then(() => syncNests()).then(() => setToast(text))} onClose={() => setNestDialog(null)} />}
      {showSearch && <SearchDialog token={tokenRef.current} onOpen={openMessage} onClose={() => setShowSearch(false)} />}
      {showSwitch && <QuickSwitcher channels={channels} onPick={joinChannel} onClose={() => setShowSwitch(false)} />}
      {manage && <ChannelSettings token={tokenRef.current} channel={manage} channels={channels} categories={categories} canStaff={can("view_staff_channels")} onDone={setToast}
        onDeleted={() => { setToast(manage.kind === "thread" ? "Thread deleted." : "Channel deleted."); const next = channels.find((c) => c.id === manage.parentId) ?? channels.find((c) => c.name === "general" && c.kind !== "thread"); setChannels((prev) => prev.filter((c) => c.id !== manage.id && c.parentId !== manage.id)); if (next) joinChannel(next.id); }}
        onClose={() => setManage(null)} />}
      {threadFrom && <ThreadDialog suggestion={threadFrom.content.split("\n")[0]!.slice(0, 60)} onCreate={(name) => startThread(threadFrom, name)} onClose={() => setThreadFrom(null)} />}
      {adding && <CreateChannel token={tokenRef.current} channels={channels} categories={categories} category={adding.category} canStaff={can("view_staff_channels")} onDone={channelMade} onClose={() => setAdding(null)} />}
      {editCat && <CategoryDialog token={tokenRef.current} category={editCat.name} categories={categories} onDone={(text) => { setToast(text); void syncChannels(tokenRef.current); }} onClose={() => setEditCat(null)} />}
      {showSettings && (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Profile</h3>
            <div className="avatar-edit">
              <Avatar id={user?.id ?? ""} url={byId.get(user?.id ?? "")?.avatarUrl} size={64} />
              <label className="ghost file-label">Change picture<input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void changePicture("avatar", f); }} /></label>
              {byId.get(user?.id ?? "")?.avatarUrl && <button className="link small" onClick={() => void changePicture("avatar", null)}>Remove</button>}
            </div>
            {profile.bannerUrl && <img className="banner-preview" src={fileHref(profile.bannerUrl)} alt="Your banner" />}
            <div className="avatar-edit">
              {profile.premiumUntil && <label className="ghost file-label">{profile.bannerUrl ? "Change banner" : "Add a banner"}<input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void changePicture("banner", f); }} /></label>}
              {profile.bannerUrl && <button className="link small" onClick={() => void changePicture("banner", null)}>Remove</button>}
              {!profile.premiumUntil ? <span className="muted small">{profile.bannerUrl ? "Your Songbird has ended, so other people cannot see your banner." : store() ? "" : "Profile banners are part of Songbird, a monthly subscription."}</span>
                : !profile.bannerUrl && <span className="muted small">Shown across the top of your profile.</span>}
            </div>
            {(canPush || needsHomeScreen) && (
              <div className="notify-row"><span className="small">Notifications on this device<br /><span className="muted">Choose what you hear about under Notifications in a nest's menu{/Android/.test(navigator.userAgent) && ". If some arrive late, open your phone's settings for " + (store() ? "Sparrow and Chrome" : "Chrome") + ", choose Battery, then Unrestricted"}.</span></span>
                {needsHomeScreen ? <span className="muted small">Add Sparrow to your Home Screen first, then turn them on there</span>
                  : pushOn ? <><button className="ghost" disabled={pushBusy} onClick={() => void testPush()}>Test</button><button className="ghost" disabled={pushBusy} onClick={() => void switchPush(false)}>Turn off</button></>
                  : <button className="ghost" disabled={pushBusy} onClick={() => void switchPush(true)}>{pushBusy ? "Turning on..." : "Turn on"}</button>}
              </div>
            )}
            <label className="field">
              <span>Display name</span>
              <div className="inline">
                <input className="input" maxLength={MAX_DISPLAY_NAME} value={sDisplay} onChange={(e) => setSDisplay(e.target.value)} />
                <button className="button" disabled={!sDisplay.trim() || sDisplay.trim() === user?.displayName} onClick={saveDisplay}>Save</button>
              </div>
            </label>
            <label className="field">
              <span>Username</span>
              <div className="inline">
                <input className="input" value={sUsername} onChange={(e) => setSUsername(e.target.value)} />
                <button className="button" disabled={!sUsername.trim() || sUsername.trim() === user?.username} onClick={saveUsername}>Save</button>
              </div>
              <p className="muted small">Changeable once every 30 days. When you change it, your old username is locked for 30 days.</p>
            </label>
            <div className="field">
              <label className="check-row"><input type="checkbox" checked={!!sTz} onChange={(e) => setSTz(e.target.checked ? deviceZone() : "")} />Show my time zone on my profile</label>
              {sTz ? <select className="input" aria-label="Time zone" value={sTz} onChange={(e) => setSTz(e.target.value)}>
                <optgroup label="This device"><option value={deviceZone()}>{zoneLabel(deviceZone())}</option></optgroup>
                {sTz && sTz !== deviceZone() && !zoneGroups().some((g) => g.zones.some((z) => z.zone === sTz)) && <option value={sTz}>{zoneLabel(sTz)}</option>}
                {zoneGroups().map((g) => <optgroup key={g.region} label={g.region}>{g.zones.filter((z) => z.zone !== deviceZone()).map((z) => <option key={z.zone} value={z.zone}>{z.label}</option>)}</optgroup>)}
              </select> : <p className="muted small">{profile.timezone ? "Save your profile to remove it from Sparrow." : "Sparrow does not keep a time zone for you."}</p>}
            </div>
            <label className="field">
              <span className="field-top">About you<span className="field-count">{sBio.length}/300</span></span>
              <textarea className="input bio-input" value={sBio} onChange={(e) => setSBio(e.target.value)} maxLength={300} rows={3} />
            </label>
            <button className="button block" onClick={saveProfile}>Save profile</button>
            {settingsMsg && <p className="small">{settingsMsg}</p>}
            {settingsErr && <p className="error small">{settingsErr}</p>}
            <PremiumBox token={tokenRef.current} profile={profile} />
            <div className="account-row"><button className="ghost wide" onClick={() => { setShowSettings(false); setShowSecurity(true); }}>Sign-in security</button><button className="ghost" onClick={() => { setShowSettings(false); setShowDevices(true); }}>Your devices</button><button className="ghost" onClick={() => { setShowSettings(false); setShowBlocked(true); }}>Blocked people</button><button className="ghost" disabled={gettingData} onClick={() => void getMyData()}>{gettingData ? "Collecting..." : "Download my data"}</button><button className="ghost wide" onClick={() => void signOut()}>Sign out</button></div>
            {dataErr && <p className="error small">{dataErr}</p>}
            <button className="link danger center" onClick={() => { setShowSettings(false); setShowDelete(true); }}>Delete my account</button>
            <button className="link center" onClick={() => setShowSettings(false)}>Close</button>
          </div>
        </div>
      )}
      {reporting && <ReportDialog token={tokenRef.current} about={reporting} onClose={() => setReporting(null)} onSent={() => { setReporting(null); setToast("Thank you. Staff have been told."); }} />}
      {showSecurity && <SecurityDialog token={tokenRef.current} onClose={() => setShowSecurity(false)} />}
      {showDelete && <DeleteAccount token={tokenRef.current} onDeleted={forgetAccount} onClose={() => setShowDelete(false)} />}
      {showBlocked && <Blocked token={tokenRef.current} onChange={toggleBlock} onClose={() => setShowBlocked(false)} />}
      {showDevices && <Devices token={tokenRef.current} onClose={() => setShowDevices(false)} />}
      {viewProfile && (
        <div className="modal-backdrop" onClick={() => setViewProfile(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            {viewProfile.bannerUrl && <img className="profile-banner" src={fileHref(viewProfile.bannerUrl)} alt="" />}
            <div className={viewProfile.bannerUrl ? "profile-head with-banner" : "profile-head"}>
              <Avatar id={viewProfile.id} url={viewProfile.avatarUrl} size={56} status={online.find((o) => o.userId === viewProfile.id)?.status ?? "offline"} />
              <div>
                <h3 className="profile-name">{viewProfile.displayName}</h3>
                {viewProfile.username && <p className="muted small profile-handle">@{viewProfile.username}</p>}
              </div>
            </div>
            <div className="profile-tags">
              {viewProfile.role !== "member" && <span className="tag">{byId.get(viewProfile.id)?.roleLabel ?? viewProfile.role}</span>}
              {viewProfile.timezone && <span className="tag">{viewProfile.timezone}</span>}
            </div>
            {viewProfile.bio && <p className="profile-bio">{viewProfile.bio}</p>}
            <p className="muted small">Joined {new Date(viewProfile.joinedAt).toLocaleDateString()}</p>
            {viewProfile.id !== user?.id && <div className="account-row">
              <button className="ghost" onClick={() => { void toggleBlock(viewProfile.id, viewProfile.displayName); setViewProfile(null); }}>{ignored.includes(viewProfile.id) ? "Unblock" : "Block"}</button>
              <button className="ghost" onClick={() => { setReporting({ userId: viewProfile.id, name: viewProfile.displayName }); setViewProfile(null); }}>Report</button>
            </div>}
            <button className="link center" onClick={() => setViewProfile(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
