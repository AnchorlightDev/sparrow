import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ClientMessage, ServerMessage, ChatMessage, PresenceEntry } from "@sparrow/shared";
import { hasPerm, isStaff as permIsStaff, PERMISSIONS } from "@sparrow/shared";
import { register, login, getMe, updateProfile, getUserProfile, getRules, setRules, acceptRules, createChannel, changeUsername, changeDisplayName, forgotPassword, resetPassword, resendVerification, mfaSetup, mfaEnable, mfaVerify, mfaEmailCode, reportContent, adminReports, reportsCount, resolveReport, adminMembers, muteMember, unmuteMember, banMember, unbanMember, setMemberRole, renameChannel, deleteChannel, adminStats, setChannelSlow, setChannelKind, setChannelCategory, setChannelVisibility, adminWords, addWord, removeWord, channelPins, searchMessages, listMembers, getRoles, createRole, updateRole, deleteRole, type Role, type Channel, type AuthUser, type AdminReport, type Member, type Stats, type BlockedWord, type PinnedMessage, type SearchResult, type RosterMember, type Profile, type PublicProfile } from "./api";
import QRCode from "qrcode";
import { TERMS, PRIVACY, type LegalDoc } from "./legal";

function resolveGateway(): string {
  if (import.meta.env.VITE_GATEWAY_URL) return import.meta.env.VITE_GATEWAY_URL;
  const { protocol, hostname } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1" || /^[0-9.]+$/.test(hostname);
  if (local) return "ws://localhost:3002";
  return `${protocol === "https:" ? "wss:" : "ws:"}//ws.${hostname.replace(/^app\./, "")}`;
}

const GATEWAY_URL = resolveGateway();

const APP_VERSION = (import.meta.env.VITE_VERSION as string) || "0.1.0";
const APP_COMMIT = (import.meta.env.VITE_COMMIT as string) || "dev";

const REACT_EMOJI = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F64F}", "\u{1F62E}", "\u{1F622}", "\u{1F440}"];

const AVATAR_COLORS = ["#B5CF72", "#788D49", "#7FB0A5", "#D9A760", "#D98680", "#8A94A6", "#C4B37A", "#9DB96B"];

function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0]?.toUpperCase() ?? "");
}

function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, background: colorFor(name), fontSize: size * 0.4 }}>
      {initials(name)}
    </span>
  );
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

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

function MfaFlow({ stage, mfaToken, email, onComplete, onBack }: {
  stage: "mfa" | "enroll";
  mfaToken: string;
  email: string;
  onComplete: (token: string, who: AuthUser) => Promise<void> | void;
  onBack: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [qr, setQr] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<"totp" | "email" | "recovery">("totp");
  const [emailSent, setEmailSent] = useState(false);
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<{ token: string; who: AuthUser } | null>(null);

  useEffect(() => {
    if (stage !== "enroll") return;
    let alive = true;
    (async () => {
      try {
        const s = await mfaSetup(mfaToken);
        if (!alive) return;
        setSetup(s);
        setQr(await QRCode.toDataURL(s.otpauth, { margin: 1, width: 216 }));
      } catch (e) { if (alive) setErr(e instanceof Error ? e.message : "Could not start setup"); }
    })();
    return () => { alive = false; };
  }, [stage, mfaToken]);

  async function enable() {
    setErr("");
    if (code.replace(/\D/g, "").length !== 6) { setErr("Enter the 6-digit code from your app"); return; }
    setBusy(true);
    try {
      const res = await mfaEnable(mfaToken, code.trim());
      setRecovery(res.recoveryCodes);
      setSaved({ token: res.token, who: res.user });
    } catch (e) { setErr(e instanceof Error ? e.message : "That code did not match"); }
    finally { setBusy(false); }
  }

  async function verify() {
    setErr("");
    if (!code.trim()) { setErr("Enter your code"); return; }
    setBusy(true);
    try {
      const res = await mfaVerify(mfaToken, method, code.trim());
      await onComplete(res.token, res.user);
    } catch (e) { setErr(e instanceof Error ? e.message : "That code did not match"); }
    finally { setBusy(false); }
  }

  async function sendEmail() {
    setErr("");
    try { await mfaEmailCode(mfaToken); setEmailSent(true); setMethod("email"); setCode(""); }
    catch { setErr("Could not send an email code right now"); }
  }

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

  if (recovery && saved) {
    return (
      <Frame>
        <img className="auth-pip" src="/sparrow/pip/svg/pip-success.svg" alt="" aria-hidden="true" />
        <h2 className="auth-title">Save your recovery codes</h2>
        <p className="auth-lede">Keep these somewhere safe. Each one works once if you ever lose your authenticator app.</p>
        <div className="recovery-grid">
          {recovery.map((c) => <code key={c} className="recovery-code">{c}</code>)}
        </div>
        <button className="button block" onClick={() => onComplete(saved.token, saved.who)}>I have saved them, continue</button>
      </Frame>
    );
  }

  if (stage === "enroll") {
    return (
      <Frame>
        <h2 className="auth-title">Set up two-factor</h2>
        <p className="auth-lede">Sparrow requires an authenticator app. Scan this with Google Authenticator, Aegis, 1Password or similar.</p>
        {qr ? <img className="mfa-qr" src={qr} alt="Authenticator QR code" /> : <p className="muted small">Preparing your code...</p>}
        {setup && <p className="muted small">Or enter this key manually: <code className="mono">{setup.secret}</code></p>}
        <label className="field">
          <span>6-digit code from your app</span>
          <input className="input" inputMode="numeric" autoComplete="one-time-code" value={code}
            onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && enable()} placeholder="123456" />
        </label>
        <button className="button block" onClick={enable} disabled={busy || !setup}>{busy ? "Please wait..." : "Verify and finish"}</button>
        {err && <p className="error small">{err}</p>}
        <button className="link center" onClick={onBack}>Back</button>
      </Frame>
    );
  }

  return (
    <Frame>
      <h2 className="auth-title">Two-factor check</h2>
      <p className="auth-lede">
        {method === "email" ? "Enter the code we emailed you." : method === "recovery" ? "Enter one of your recovery codes." : "Enter the 6-digit code from your authenticator app."}
      </p>
      <label className="field">
        <span>{method === "recovery" ? "Recovery code" : "Code"}</span>
        <input className="input" inputMode={method === "recovery" ? "text" : "numeric"} autoComplete="one-time-code" value={code}
          onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && verify()}
          placeholder={method === "recovery" ? "ABCDE-FGHIJ" : "123456"} />
      </label>
      <button className="button block" onClick={verify} disabled={busy}>{busy ? "Please wait..." : "Verify"}</button>
      {err && <p className="error small">{err}</p>}
      {emailSent && method === "email" && <p className="small">Code sent. Check your email.</p>}
      <div className="mfa-alt">
        {method !== "totp" && <button className="link" onClick={() => { setMethod("totp"); setCode(""); setErr(""); }}>Use authenticator app</button>}
        {method !== "email" && <button className="link" onClick={sendEmail}>Email me a code</button>}
        {method !== "recovery" && <button className="link" onClick={() => { setMethod("recovery"); setCode(""); setErr(""); }}>Use a recovery code</button>}
      </div>
      <button className="link center" onClick={onBack}>Back to login</button>
    </Frame>
  );
}

function RulesGate({ rules, onAgree, onLogout }: { rules: string | null; onAgree: () => Promise<void>; onLogout: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="landing">
      <section className="hero">
        <SkyBackground />
        <div className="hero-content">
          <img className="hero-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h1 className="hero-title">A safe place to gather.</h1>
          <p className="hero-sub">Please read and agree to the community rules before you join in.</p>
        </div>
      </section>
      <section className="auth">
        <div className="auth-card">
          <img className="auth-logo" src={`/sparrow-wordmark-dark.svg?v=${APP_COMMIT}`} alt="Sparrow" />
          <h2 className="auth-title">Community rules</h2>
          <div className="rules-box">{rules}</div>
          <button className="button block" disabled={busy} onClick={async () => { setBusy(true); try { await onAgree(); } finally { setBusy(false); } }}>{busy ? "Please wait..." : "I agree and continue"}</button>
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
          <img className="auth-pip" src="/sparrow/pip/svg/pip-banned.svg" alt="" aria-hidden="true" />
          <h2 className="auth-title">Your account is suspended</h2>
          <p className="auth-lede">Access to this community has been suspended by its staff. If you think this is a mistake, reach out to the people who run your server.</p>
          <button className="button block" onClick={onBack}>Back to log in</button>
        </div>
      </section>
    </div>
  );
}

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

function LoadingScreen() {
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
      <p className="loading-quip" key={quip}>{quip}</p>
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
    { t: "Private by design", d: "End-to-end encryption is on the roadmap. Your data stays on your own box, never ours." },
    { t: "No ads, no tracking", d: "No pixels, no fingerprinting, no analytics SDKs. Nothing about your members is sold or shipped off-box." },
    { t: "Built for communities", d: "Channels, roles, real moderation and voice (coming), designed for people, not engagement metrics." },
    { t: "Yours to run", d: "Self-hosted and single-tenant. One install, one community, one owner. You hold the keys." }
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
          <p className="mk-sub">A private, self-hosted home for your community. Your people, your conversations, your freedom.</p>
          <div className="mk-cta">
            <button className="button mk-primary" onClick={onLogin}>Open Sparrow</button>
            <a className="button mk-ghost" href="#features">See what is different</a>
          </div>
          <p className="mk-note">No ads. No trackers. Nothing leaves your server.</p>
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
        <span className="mk-foot-meta">v{APP_VERSION} · {APP_COMMIT} · © {new Date().getFullYear()} Anchorlight</span>
      </footer>
    </div>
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
    if (pw.length < 8) { setErr("Password must be at least 8 characters"); return; }
    if (pw !== pw2) { setErr("Passwords do not match"); return; }
    setBusy(true);
    try { await resetPassword(token, pw); setDone(true); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not reset password"); }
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
                <span>New password</span>
                <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="At least 8 characters" />
              </label>
              <label className="field">
                <span>Confirm password</span>
                <input className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()} placeholder="Repeat password" />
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

function inlineRender(text: string, myUsername: string | null, offset = 0, depth = 0): ReactNode[] {
  if (!text) return [];
  if (depth > 8) return [text];
  const specs: [string, RegExp][] = [
    ["code", /`([^`\n]+)`/],
    ["bold", /\*\*([^\n]+?)\*\*/],
    ["strike", /~~([^\n]+?)~~/],
    ["em", /\*([^*\n]+?)\*/],
    ["emu", /_([^_\n]+?)_/],
    ["link", /(https?:\/\/[^\s]+)/],
    ["mention", /@([a-zA-Z0-9_]{3,20})/]
  ];
  let best: { type: string; m: RegExpExecArray } | null = null;
  for (const [type, re] of specs) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.m.index)) best = { type, m };
  }
  if (!best) return [text];
  const { type, m } = best;
  const abs = offset + m.index;
  const before = text.slice(0, m.index);
  const after = text.slice(m.index + m[0].length);
  let el: ReactNode;
  if (type === "code") el = <code className="inline-code">{m[1]}</code>;
  else if (type === "bold") el = <strong>{inlineRender(m[1]!, myUsername, abs + 2, depth + 1)}</strong>;
  else if (type === "strike") el = <s>{inlineRender(m[1]!, myUsername, abs + 2, depth + 1)}</s>;
  else if (type === "em" || type === "emu") el = <em>{inlineRender(m[1]!, myUsername, abs + 1, depth + 1)}</em>;
  else if (type === "link") el = <a className="msg-link" href={m[1]} target="_blank" rel="noopener noreferrer">{m[1]}</a>;
  else {
    const mine = !!myUsername && m[1]!.toLowerCase() === myUsername.toLowerCase();
    el = <span className={mine ? "mention me" : "mention"}>@{m[1]}</span>;
  }
  const parts: ReactNode[] = [];
  if (before) parts.push(before);
  parts.push(<span key={"k" + abs}>{el}</span>);
  for (const r of inlineRender(after, myUsername, offset + m.index + m[0].length, depth)) parts.push(r);
  return parts;
}

function renderRich(content: string, myUsername: string | null): ReactNode {
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, key = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim().startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) { buf.push(lines[i]!); i++; }
      i++;
      blocks.push(<pre className="code-block" key={key++}><code>{buf.join("\n")}</code></pre>);
      continue;
    }
    if (line.startsWith("> ")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i]!.startsWith("> ")) { buf.push(lines[i]!.slice(2)); i++; }
      blocks.push(<blockquote className="quote-block" key={key++}>{buf.map((b, j) => <div key={j}>{inlineRender(b, myUsername)}</div>)}</blockquote>);
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && !lines[i]!.trim().startsWith("```") && !lines[i]!.startsWith("> ")) { buf.push(lines[i]!); i++; }
    blocks.push(<div className="rich-p" key={key++}>{buf.map((b, j) => <span key={j}>{j > 0 && <br />}{inlineRender(b, myUsername)}</span>)}</div>);
  }
  return blocks;
}

function renderContent(content: string, myUsername: string | null): ReactNode {
  const parts = content.split(/(@[a-z0-9_]{3,20})/gi);
  return parts.map((part, i) => {
    if (/^@[a-z0-9_]{3,20}$/i.test(part)) {
      const mine = !!myUsername && part.slice(1).toLowerCase() === myUsername.toLowerCase();
      return <span key={i} className={mine ? "mention me" : "mention"}>{part}</span>;
    }
    return <span key={i}>{part}</span>;
  });
}

function mentionsMe(content: string, myUsername: string | null): boolean {
  if (!myUsername) return false;
  return new RegExp(`@${myUsername}(?![a-z0-9_])`, "i").test(content);
}

function barPct(n: number, all: { count: number }[]): number {
  const max = Math.max(1, ...all.map((a) => a.count));
  return Math.round((n / max) * 100);
}

function Spark({ data }: { data: { day: string; count: number }[] }) {
  if (data.length === 0) return <p className="muted small">No activity yet.</p>;
  const max = Math.max(1, ...data.map((d) => d.count));
  return (
    <div className="spark">
      {data.map((d) => (
        <div key={d.day} className="spark-col" title={`${d.day}: ${d.count}`}>
          <div className="spark-bar" style={{ height: `${Math.max(3, (d.count / max) * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}

function AdminPanel({ token, perms, onClose }: { token: string; perms: string[]; onClose: () => void }) {
  const can = (k: string) => hasPerm(perms, k);
  const [tab, setTab] = useState<"reports" | "members" | "roles" | "stats" | "filter" | "rules">(can("view_reports") ? "reports" : "members");
  const [roles, setRoles] = useState<Role[]>([]);
  const [editingRole, setEditingRole] = useState<null | { id?: string; label: string; color: string; rank: number; permissions: string[]; isSystem: boolean }>(null);
  const [rulesDraft, setRulesDraft] = useState("");
  const [reports, setReports] = useState<AdminReport[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [words, setWords] = useState<BlockedWord[]>([]);
  const [newWord, setNewWord] = useState("");
  const [msg, setMsg] = useState("");

  async function loadReports() { try { setReports(await adminReports(token)); } catch { /* ignore */ } }
  async function loadMembers() { try { setMembers(await adminMembers(token)); } catch { /* ignore */ } }
  async function loadStats() { try { setStats(await adminStats(token)); } catch { /* ignore */ } }
  async function loadWords() { try { setWords(await adminWords(token)); } catch { /* ignore */ } }
  async function loadRoles() { try { setRoles(await getRoles(token)); } catch { /* ignore */ } }

  useEffect(() => {
    if (tab === "reports") loadReports();
    else if (tab === "members") { loadMembers(); loadRoles(); }
    else if (tab === "roles") loadRoles();
    else if (tab === "stats") loadStats();
    else if (tab === "rules") { getRules(token).then((r) => setRulesDraft(r.rules ?? "")).catch(() => { /* ignore */ }); }
    else loadWords();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const muted = (m: Member) => !!m.mutedUntil && new Date(m.mutedUntil) > new Date();

  async function resolve(id: string) { await resolveReport(token, id); loadReports(); }
  async function mute(m: Member) {
    const mins = Number(window.prompt(`Mute ${m.username ?? m.displayName} for how many minutes?`, "60"));
    if (!mins || mins < 1) return;
    await muteMember(token, m.id, mins); setMsg(`Muted ${m.username ?? m.displayName}`); loadMembers();
  }
  async function unmute(m: Member) { await unmuteMember(token, m.id); loadMembers(); }
  async function ban(m: Member) { if (!window.confirm(`Ban ${m.username ?? m.displayName}? They will be signed out and blocked.`)) return; await banMember(token, m.id); setMsg("Member banned"); loadMembers(); }
  async function unban(m: Member) { await unbanMember(token, m.id); loadMembers(); }
  async function setRole(m: Member, r: string) { try { const res = await setMemberRole(token, m.id, r); const label = roles.find((x) => x.name === res.role)?.label ?? res.role; setMsg(`${m.username ?? m.displayName} is now ${label}`); loadMembers(); } catch (e) { setMsg(e instanceof Error ? e.message : "Could not change role"); } }
  async function saveRole() {
    if (!editingRole) return;
    try {
      const body = { label: editingRole.label.trim(), color: editingRole.color || null, rank: editingRole.rank, permissions: editingRole.permissions };
      if (editingRole.id) await updateRole(token, editingRole.id, body); else await createRole(token, body);
      setEditingRole(null); setMsg("Role saved."); loadRoles();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Could not save role"); }
  }
  async function removeRole(r: Role) {
    if (!window.confirm(`Delete the ${r.label} role? Members with it become regular members.`)) return;
    try { await deleteRole(token, r.id); setMsg("Role deleted."); loadRoles(); loadMembers(); } catch (e) { setMsg(e instanceof Error ? e.message : "Could not delete role"); }
  }
  function togglePerm(key: string) { setEditingRole((er) => er ? { ...er, permissions: er.permissions.includes(key) ? er.permissions.filter((x) => x !== key) : [...er.permissions, key] } : er); }
  async function addW() { const w = newWord.trim(); if (!w) return; await addWord(token, w); setNewWord(""); loadWords(); }
  async function removeW(id: string) { await removeWord(token, id); loadWords(); }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal admin" onClick={(e) => e.stopPropagation()}>
        <div className="admin-tabs">
          {can("view_reports") && <button className={tab === "reports" ? "active" : ""} onClick={() => setTab("reports")}>Reports</button>}
          <button className={tab === "members" ? "active" : ""} onClick={() => setTab("members")}>Members</button>
          {can("manage_roles") && <button className={tab === "roles" ? "active" : ""} onClick={() => setTab("roles")}>Roles</button>}
          {can("view_analytics") && <button className={tab === "stats" ? "active" : ""} onClick={() => setTab("stats")}>Analytics</button>}
          {can("manage_words") && <button className={tab === "filter" ? "active" : ""} onClick={() => setTab("filter")}>Filter</button>}
          {can("manage_rules") && <button className={tab === "rules" ? "active" : ""} onClick={() => setTab("rules")}>Rules</button>}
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
                </div>
                <button className="button sm" onClick={() => resolve(r.id)}>Resolve</button>
              </li>
            ))}
          </ul>
        ))}
        {tab === "members" && (
          <ul className="admin-list">
            {members.map((m) => (
              <li key={m.id}>
                <div className="admin-row-main">
                  <span className="admin-row-title">
                    {m.username ? `@${m.username}` : m.displayName}
                    {m.role !== "member" && <span className="tag" style={m.roleColor ? { background: `${m.roleColor}2e`, color: m.roleColor } : undefined}>{m.roleLabel ?? m.role}</span>}
                    {m.banned && <span className="tag danger">banned</span>}
                    {muted(m) && <span className="tag">muted</span>}
                  </span>
                  <p className="muted small">{m.displayName}</p>
                </div>
                {m.role !== "admin" && (
                  <div className="admin-actions">
                    {can("mute_members") && (muted(m)
                      ? <button className="button sm" onClick={() => unmute(m)}>Unmute</button>
                      : <button className="button sm" onClick={() => mute(m)}>Mute</button>)}
                    {can("ban_members") && (m.banned
                      ? <button className="button sm" onClick={() => unban(m)}>Unban</button>
                      : <button className="button sm danger" onClick={() => ban(m)}>Ban</button>)}
                    {can("manage_roles") && (
                      <select className="input role-select" value={m.role} onChange={(e) => setRole(m, e.target.value)}>
                        {roles.map((r) => <option key={r.id} value={r.name}>{r.label}</option>)}
                      </select>
                    )}
                  </div>
                )}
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
                  <button className="button sm" onClick={() => setEditingRole({ id: r.id, label: r.label, color: r.color ?? "#B5CF72", rank: r.rank, permissions: r.permissions, isSystem: r.isSystem })}>Edit</button>
                </li>
              ))}
            </ul>
            {editingRole && (
              <div className="role-editor">
                <h4 className="stats-h">{editingRole.id ? "Edit role" : "New role"}</h4>
                <label className="field"><span>Name</span><input className="input" value={editingRole.label} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, label: e.target.value })} placeholder="e.g. Helper" /></label>
                <div className="role-editor-row">
                  <label className="field role-color-field"><span>Colour</span><input className="input role-color" type="color" value={editingRole.color} onChange={(e) => setEditingRole({ ...editingRole, color: e.target.value })} /></label>
                  <label className="field"><span>Rank</span><input className="input" type="number" min={0} max={99} value={editingRole.rank} disabled={editingRole.isSystem} onChange={(e) => setEditingRole({ ...editingRole, rank: Number(e.target.value) })} /></label>
                </div>
                <div className="perm-list">
                  {PERMISSIONS.map((perm) => (
                    <label key={perm.key} className="perm-item">
                      <input type="checkbox" checked={editingRole.permissions.includes(perm.key)} onChange={() => togglePerm(perm.key)} />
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
            <p className="muted small">Messages containing these words are blocked for everyone. Whole-word, case-insensitive.</p>
            <div className="inline">
              <input className="input" placeholder="add a word" value={newWord} onChange={(e) => setNewWord(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addW()} />
              <button className="button" onClick={addW}>Add</button>
            </div>
            {words.length === 0 ? <p className="muted small">No blocked words yet.</p> : (
              <ul className="word-list">
                {words.map((w) => (<li key={w.id}><span>{w.word}</span><button className="msg-act danger" onClick={() => removeW(w.id)}>Remove</button></li>))}
              </ul>
            )}
          </div>
        )}

        {tab === "rules" && (
          <div className="filter-tab">
            <p className="muted small">Members must agree to these rules before they can post. Saving changes asks everyone to agree again. Leave blank to turn the gate off.</p>
            <textarea className="input bio-input" rows={10} value={rulesDraft} onChange={(e) => setRulesDraft(e.target.value)} placeholder="Write your community rules here." />
            <button className="button" onClick={async () => { try { await setRules(token, rulesDraft); setMsg("Rules saved."); } catch (e) { setMsg(e instanceof Error ? e.message : "Could not save"); } }}>Save rules</button>
          </div>
        )}
        <button className="link center" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

function typingLabel(names: string[]): string {
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return "Several people are typing...";
}

function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
const IconSearch = () => <Svg><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></Svg>;
const IconSun = () => <Svg><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.2" y1="4.2" x2="5.6" y2="5.6" /><line x1="18.4" y1="18.4" x2="19.8" y2="19.8" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.2" y1="19.8" x2="5.6" y2="18.4" /><line x1="18.4" y1="5.6" x2="19.8" y2="4.2" /></Svg>;
const IconMoon = () => <Svg><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></Svg>;
const IconShield = () => <Svg><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></Svg>;
const IconPin = () => <Svg><path d="M9 4h6l-1 5 3 3v2h-4v5l-1 1-1-1v-5H6v-2l3-3-1-5z" /></Svg>;
const IconClock = () => <Svg><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></Svg>;
const IconMegaphone = () => <Svg><path d="M3 11v2l11 4V7L3 11z" /><path d="M14 9a3 3 0 0 1 0 6" /></Svg>;
const IconGear = () => <Svg><circle cx="12" cy="12" r="3" /><path d="M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M19.1 4.9l-2.1 2.1 M7 17l-2.1 2.1" /></Svg>;
const IconSmile = () => <Svg><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></Svg>;
const IconPencil = () => <Svg><path d="M11 4H4v16h16v-7" /><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Svg>;
const IconTrash = () => <Svg><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></Svg>;
const IconFlag = () => <Svg><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" /></Svg>;
const IconEyeOff = () => <Svg><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>;

export function App() {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [forgotSent, setForgotSent] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState("");
  const [authStage, setAuthStage] = useState<"form" | "mfa" | "enroll">("form");
  const [mfaToken, setMfaToken] = useState("");
  const [mfaEmail, setMfaEmail] = useState("");

  const [connected, setConnected] = useState(false);
  const [me, setMe] = useState("");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelsError, setChannelsError] = useState(false);
  const [perms, setPerms] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [online, setOnline] = useState<PresenceEntry[]>([]);
  const [roster, setRoster] = useState<RosterMember[]>([]);
  const [draft, setDraft] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [showAdd, setShowAdd] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [showAdmin, setShowAdmin] = useState(false);
  const [toast, setToast] = useState("");
  const [banned, setBanned] = useState(false);
  const [mutedNotice, setMutedNotice] = useState("");
  const [ignored, setIgnored] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("sparrow.ignored") || "[]"); } catch { return []; } });
  function toggleIgnore(uid: string) { setIgnored((prev) => { const next = prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]; try { localStorage.setItem("sparrow.ignored", JSON.stringify(next)); } catch { /* ignore */ } return next; }); }
  const [reportCount, setReportCount] = useState(0);
  const [editingId, setEditingId] = useState("");
  const [editDraft, setEditDraft] = useState("");
  const [pickerFor, setPickerFor] = useState("");
  const [typing, setTyping] = useState<Record<string, string>>({});
  const [showPins, setShowPins] = useState(false);
  const [pins, setPins] = useState<PinnedMessage[]>([]);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [path, setPath] = useState(window.location.pathname);
  const [booting, setBooting] = useState(() => {
    try { return !window.location.pathname.startsWith("/reset") && !!localStorage.getItem("sparrow.token"); } catch { return false; }
  });
  function navigate(to: string) { window.history.pushState({}, "", to); setPath(to); }
  const [newCh, setNewCh] = useState("");
  const [newChCat, setNewChCat] = useState("");
  const [newChStaff, setNewChStaff] = useState(false);
  const [newChKind, setNewChKind] = useState("text");
  const [addError, setAddError] = useState("");
  const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});

  const [showSettings, setShowSettings] = useState(false);
  const [sDisplay, setSDisplay] = useState("");
  const [sUsername, setSUsername] = useState("");
  const [profile, setProfile] = useState<Profile>({ bio: null, pronouns: null, timezone: null });
  const [sBio, setSBio] = useState("");
  const [sPronouns, setSPronouns] = useState("");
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
  const endRef = useRef<HTMLDivElement | null>(null);
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const lastTypingSent = useRef(0);
  const everConnectedRef = useRef(false);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepaliveRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectAttempts = useRef(0);
  const [connectSlow, setConnectSlow] = useState(false);

  useEffect(() => { document.documentElement.setAttribute("data-theme", theme); }, [theme]);
  // Let the update manager (main.tsx) know not to auto-reload mid-message.
  useEffect(() => { (window as unknown as { __sparrowBusy?: boolean }).__sparrowBusy = draft.trim().length > 0; }, [draft]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("verified") === "1") setNotice("Your email is verified. You can log in now.");
    else if (params.get("verify") === "failed") setNotice("That verification link is invalid or has expired. Log in and resend it.");
    if (params.has("verified") || params.has("verify")) window.history.replaceState({}, "", "/");
  }, []);
  useEffect(() => {
    if (window.location.pathname.startsWith("/reset")) return;
    const saved = localStorage.getItem("sparrow.token");
    if (saved) void restoreSession(saved); else setBooting(false);
    const timer = setTimeout(() => setBooting(false), 4000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => { if (connected) setBooting(false); }, [connected]);
  // When the gateway connects (or reconnects) with no channels loaded, pull the
  // list again. This recovers a stuck empty sidebar automatically once the API
  // is healthy, without the user having to hit Retry.
  useEffect(() => {
    if (connected && channels.length === 0 && tokenRef.current) void syncChannels(tokenRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  useEffect(() => {
    if (!hasPerm(perms, "view_reports")) { setReportCount(0); return; }
    let active = true;
    const load = async () => { try { const n = await reportsCount(tokenRef.current); if (active) setReportCount(n); } catch { /* ignore */ } };
    load();
    const id = setInterval(load, 45000);
    return () => { active = false; clearInterval(id); };
  }, [user, showAdmin]);

  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCtx(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ctx]);

  function connect(token: string) {
    if (reconnectRef.current) { clearTimeout(reconnectRef.current); reconnectRef.current = null; }
    const socket = new WebSocket(GATEWAY_URL);
    socketRef.current = socket;
    const slowTimer = setTimeout(() => { if (!everConnectedRef.current) { setConnectSlow(true); setBooting(false); } }, 10000);
    socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token } satisfies ClientMessage));
    socket.onmessage = (event) => {
      const msg: ServerMessage = JSON.parse(event.data);
      if (msg.type === "auth.ok") {
        clearTimeout(slowTimer);
        setConnected(true);
        setConnectSlow(false);
        setBooting(false);
        everConnectedRef.current = true;
        reconnectAttempts.current = 0;
        socket.send(JSON.stringify({ type: "channel.join", channelId: activeRef.current } satisfies ClientMessage));
        if (keepaliveRef.current) clearInterval(keepaliveRef.current);
        keepaliveRef.current = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "presence.ping" } satisfies ClientMessage)); }, 25000);
      } else if (msg.type === "auth.error") { if (/suspend|banned/i.test(msg.reason)) setBanned(true); setError(msg.reason); localStorage.removeItem("sparrow.token"); everConnectedRef.current = false; setUser(null); socket.close(); }
      else if (msg.type === "history") { if (msg.channelId === activeRef.current) setMessages(msg.messages); }
      else if (msg.type === "message.new") { if (msg.message.channelId === activeRef.current) { setMessages((prev) => [...prev, msg.message]); setTyping((t) => { if (!t[msg.message.authorId]) return t; const n = { ...t }; delete n[msg.message.authorId]; return n; }); } }
      else if (msg.type === "presence.update") setOnline(msg.online);
      else if (msg.type === "message.deleted") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.filter((m) => m.id !== msg.messageId)); }
      else if (msg.type === "message.edited") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, content: msg.content, editedAt: msg.editedAt } : m))); }
      else if (msg.type === "message.reactions") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, reactions: msg.reactions } : m))); }
      else if (msg.type === "message.pinned") { if (msg.channelId === activeRef.current) setMessages((prev) => prev.map((m) => (m.id === msg.messageId ? { ...m, pinned: msg.pinned } : m))); }
      else if (msg.type === "channel.activity") { if (msg.channelId !== activeRef.current) setUnread((u) => ({ ...u, [msg.channelId]: (u[msg.channelId] ?? 0) + 1 })); }
      else if (msg.type === "typing") { if (msg.channelId === activeRef.current) { const uid = msg.userId, dn = msg.displayName; setTyping((t) => ({ ...t, [uid]: dn })); clearTimeout(typingTimers.current[uid]); typingTimers.current[uid] = setTimeout(() => setTyping((t) => { const n = { ...t }; delete n[uid]; return n; }), 4000); } }
      else if (msg.type === "error") { if (/muted/i.test(msg.reason)) { setMutedNotice(msg.reason); setTimeout(() => setMutedNotice(""), 8000); } else setToast(msg.reason); }
    };
    socket.onclose = () => {
      clearTimeout(slowTimer);
      if (socketRef.current !== socket) return;
      setConnected(false);
      if (keepaliveRef.current) { clearInterval(keepaliveRef.current); keepaliveRef.current = null; }
      if (tokenRef.current && localStorage.getItem("sparrow.token")) {
        const delay = Math.min(1000 * 2 ** reconnectAttempts.current, 15000);
        reconnectAttempts.current += 1;
        reconnectRef.current = setTimeout(() => connect(tokenRef.current), delay);
      }
    };
  }

  // Load the channel list with automatic retry. An empty list is abnormal
  // (general always exists), so we treat empty or a failed request the same:
  // surface a retry affordance and keep retrying in the background, so an open
  // client heals itself once the API recovers without needing a reload.
  const channelSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  async function syncChannels(token: string, attempt = 0): Promise<void> {
    try {
      const list = await getChannels(token);
      if (list.length) {
        if (!activeRef.current) {
          const general = list.find((c) => c.name === "general") ?? list[0];
          if (general) { activeRef.current = general.id; setActive(general.id); }
        }
        setChannels(list);
        setChannelsError(false);
      } else {
        setChannelsError(true);
        if (attempt < 5) {
          if (channelSyncTimer.current) clearTimeout(channelSyncTimer.current);
          channelSyncTimer.current = setTimeout(() => void syncChannels(token, attempt + 1), Math.min(2000 * (attempt + 1), 8000));
        }
      }
      void listMembers(token).then(setRoster).catch(() => {});
    } catch {
      setChannelsError(true);
      if (attempt < 5) {
        if (channelSyncTimer.current) clearTimeout(channelSyncTimer.current);
        channelSyncTimer.current = setTimeout(() => void syncChannels(token, attempt + 1), Math.min(2000 * (attempt + 1), 8000));
      }
    }
  }

  async function restoreSession(token: string) {
    // Resolve the session, retrying transient failures. Only a real 401 clears
    // the token, so a flaky network on reload never forces a fresh sign-in + MFA.
    let meRes: Awaited<ReturnType<typeof getMe>> | null = null;
    for (let attempt = 0; attempt < 3 && !meRes; attempt++) {
      try { meRes = await getMe(token); }
      catch (e) {
        if ((e as { status?: number }).status === 401) { localStorage.removeItem("sparrow.token"); setUser(null); setBooting(false); return; }
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      }
    }
    if (!meRes) { setBooting(false); return; } // keep the token; a later load recovers
    const who = meRes.user;
    tokenRef.current = token;
    setUser(who);
    setMe(who.displayName);
    setPerms(meRes.permissions ?? []);
    if (meRes.profile) setProfile(meRes.profile);
    setRulesRequired(!!meRes.rulesRequired);
    setRulesText(meRes.rules ?? null);
    if (!who.emailVerified) { setBooting(false); return; }
    await syncChannels(token);
    connect(token);
  }

  async function enterApp(token: string, who: AuthUser) {
    tokenRef.current = token;
    localStorage.setItem("sparrow.token", token);
    setUser(who);
    setMe(who.displayName);
    setAuthStage("form");
    setBooting(false);
    if (!who.emailVerified) return;
    try { const me = await getMe(token); setRulesRequired(!!me.rulesRequired); setRulesText(me.rules ?? null); if (me.profile) setProfile(me.profile); setPerms(me.permissions ?? []); } catch { /* non-fatal */ }
    await syncChannels(token);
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
        setAuthStage(result.enrollRequired ? "enroll" : "mfa");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function submitForgot() {
    setError("");
    if (!email.trim()) return;
    setBusy(true);
    try { await forgotPassword(email.trim()); setForgotSent(true); }
    catch (err) { setError(err instanceof Error ? err.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  async function resendVerify() {
    if (!user) return;
    setVerifyMsg("");
    try { await resendVerification(user.email); setVerifyMsg("Verification email sent."); }
    catch { setVerifyMsg("Could not send right now."); }
  }

  function applyAuth(result: { token: string; user: AuthUser }, reconnect: boolean) {
    tokenRef.current = result.token;
    localStorage.setItem("sparrow.token", result.token);
    setUser(result.user);
    setMe(result.user.displayName);
    if (reconnect) { socketRef.current?.close(); connect(result.token); }
  }

  function openSettings() {
    setSDisplay(user?.displayName ?? "");
    setSUsername(user?.username ?? "");
    setSBio(profile.bio ?? "");
    setSPronouns(profile.pronouns ?? "");
    setSTz(profile.timezone ?? "");
    setSettingsMsg("");
    setSettingsErr("");
    setShowSettings(true);
  }

  async function saveDisplay() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      applyAuth(await changeDisplayName(tokenRef.current, sDisplay.trim()), true);
      setSettingsMsg("Display name updated.");
    } catch (err) { setSettingsErr(err instanceof Error ? err.message : "Could not update"); }
  }

  async function saveUsername() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      applyAuth(await changeUsername(tokenRef.current, sUsername.trim()), false);
      setSettingsMsg("Username updated.");
    } catch (err) { setSettingsErr(err instanceof Error ? err.message : "Could not update"); }
  }

  async function saveProfile() {
    setSettingsMsg(""); setSettingsErr("");
    try {
      const { profile: next } = await updateProfile(tokenRef.current, { bio: sBio.trim() || null, pronouns: sPronouns.trim() || null, timezone: sTz.trim() || null });
      setProfile(next);
      setSettingsMsg("Profile saved.");
    } catch (err) { setSettingsErr(err instanceof Error ? err.message : "Could not update"); }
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
    items.push({ label: "Add reaction", onClick: () => setPickerFor(m.id) });
    if (can("manage_messages")) items.push({ label: m.pinned ? "Unpin" : "Pin", onClick: () => togglePin(m) });
    if (mine) items.push({ label: "Edit", onClick: () => startEdit(m) });
    items.push({ label: "Copy text", onClick: () => { try { void navigator.clipboard?.writeText(m.content); } catch { /* ignore */ } } });
    items.push({ label: "View profile", onClick: () => openUserProfile(m.authorId) });
    if (!mine) items.push({ label: `Ignore ${m.authorName}`, onClick: () => toggleIgnore(m.authorId) });
    if (!mine) items.push({ label: "Report", onClick: () => reportMessage(m) });
    if (mine || can("manage_messages")) items.push({ label: "Delete", danger: true, onClick: () => deleteMsg(m) });
    setCtx({ x: e.clientX, y: e.clientY, items });
  }
  function openUserCtx(e: Ctx, id: string, name: string) {
    e.preventDefault();
    e.stopPropagation();
    const mine = id === user?.id;
    const items: { label: string; danger?: boolean; onClick: () => void }[] = [{ label: "View profile", onClick: () => openUserProfile(id) }];
    if (!mine) items.push({ label: `Ignore ${name}`, onClick: () => toggleIgnore(id) });
    if (!mine && (can("mute_members") || can("ban_members"))) {
      if (can("mute_members")) items.push({ label: `Mute ${name}`, onClick: () => ctxMute(id, name) });
      if (can("ban_members")) items.push({ label: `Ban ${name}`, danger: true, onClick: () => ctxBan(id, name) });
    }
    setCtx({ x: e.clientX, y: e.clientY, items });
  }
  async function ctxMute(id: string, name: string) {
    const v = window.prompt(`Mute ${name} for how many minutes?`, "60");
    if (v === null) return;
    try { await muteMember(tokenRef.current, id, Math.max(1, Math.floor(Number(v) || 60))); setToast(`Muted ${name}.`); }
    catch (e) { setToast(e instanceof Error ? e.message : "Could not mute."); }
  }
  async function ctxBan(id: string, name: string) {
    if (!window.confirm(`Ban ${name}? They will be signed out and blocked.`)) return;
    try { await banMember(tokenRef.current, id); setToast(`Banned ${name}.`); }
    catch (e) { setToast(e instanceof Error ? e.message : "Could not ban."); }
  }

  function joinChannel(id: string) {
    setNavOpen(false);
    if (id === activeRef.current) return;
    activeRef.current = id;
    setActive(id);
    setMessages([]);
    setUnread((u) => ({ ...u, [id]: 0 }));
    setTyping({});
    socketRef.current?.send(JSON.stringify({ type: "channel.join", channelId: id } satisfies ClientMessage));
  }

  function closeAdd() {
    setShowAdd(false);
    setNewCh("");
    setNewChCat("");
    setNewChKind("text");
    setNewChStaff(false);
    setAddError("");
  }

  async function addChannel() {
    setAddError("");
    const name = newCh.trim();
    if (!name) return;
    try {
      const channel = await createChannel(tokenRef.current, name, { category: newChCat.trim() || null, visibility: newChStaff ? "staff" : "public", kind: newChKind });
      setChannels((prev) => prev.some((c) => c.id === channel.id) ? prev : [...prev, channel]);
      setShowAdd(false);
      setNewCh("");
      setNewChCat("");
      setNewChKind("text");
      setNewChStaff(false);
      joinChannel(channel.id);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not create channel");
    }
  }

  async function reportMessage(m: ChatMessage) {
    const reason = window.prompt(`Report this message from ${m.authorName}? Tell staff what is wrong:`);
    if (!reason || !reason.trim()) return;
    try { await reportContent(tokenRef.current, { messageId: m.id, reason: reason.trim() }); setToast("Thanks, staff have been notified."); }
    catch { setToast("Could not send the report."); }
  }

  function startEdit(m: ChatMessage) { setEditingId(m.id); setEditDraft(m.content); }

  function saveEdit(m: ChatMessage) {
    const content = editDraft.trim();
    if (content && content !== m.content) {
      socketRef.current?.send(JSON.stringify({ type: "message.edit", channelId: m.channelId, messageId: m.id, content } satisfies ClientMessage));
    }
    setEditingId("");
  }

  function deleteMsg(m: ChatMessage) {
    if (!window.confirm("Delete this message for everyone?")) return;
    socketRef.current?.send(JSON.stringify({ type: "message.delete", channelId: m.channelId, messageId: m.id } satisfies ClientMessage));
  }

  function react(m: ChatMessage, emoji: string) {
    socketRef.current?.send(JSON.stringify({ type: "message.react", channelId: m.channelId, messageId: m.id, emoji } satisfies ClientMessage));
    setPickerFor("");
  }

  function togglePin(m: ChatMessage) {
    socketRef.current?.send(JSON.stringify({ type: "message.pin", channelId: m.channelId, messageId: m.id, pinned: !m.pinned } satisfies ClientMessage));
  }

  async function openPins() {
    try { setPins(await channelPins(tokenRef.current, active)); setShowPins(true); }
    catch { setToast("Could not load pinned messages."); }
  }

  async function doSearch() {
    const q = searchQ.trim();
    if (q.length < 2) return;
    setSearching(true);
    try { setSearchResults(await searchMessages(tokenRef.current, q)); setSearched(true); }
    catch { setToast("Search failed."); }
    finally { setSearching(false); }
  }

  async function manageChannel() {
    const input = window.prompt(`Manage #${activeName}:\n- a new name to rename it\n- DELETE to remove it\n- STAFF or PUBLIC to change who can see it\n- CAT: name to group it (CAT: alone clears the category)`, activeName);
    if (input === null) return;
    const trimmed = input.trim();
    const upper = trimmed.toUpperCase();
    if (upper === "DELETE") {
      if (!window.confirm(`Delete #${activeName} and all its messages? This cannot be undone.`)) return;
      try {
        await deleteChannel(tokenRef.current, active);
        const remaining = channels.filter((c) => c.id !== active);
        setChannels(remaining);
        if (remaining[0]) joinChannel(remaining[0].id);
        setToast("Channel deleted.");
      } catch (e) { setToast(e instanceof Error ? e.message : "Could not delete channel."); }
      return;
    }
    if (upper === "STAFF" || upper === "PUBLIC") {
      const visibility = upper === "STAFF" ? "staff" : "public";
      try {
        const { channel } = await setChannelVisibility(tokenRef.current, active, visibility);
        setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
        setToast(visibility === "staff" ? "Channel is now staff only." : "Channel is now public.");
      } catch (e) { setToast(e instanceof Error ? e.message : "Could not update channel."); }
      return;
    }
    if (upper.startsWith("CAT:")) {
      const cat = trimmed.slice(4).trim() || null;
      try {
        const { channel } = await setChannelCategory(tokenRef.current, active, cat);
        setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
        setToast(cat ? `Moved to ${cat}.` : "Removed from its category.");
      } catch (e) { setToast(e instanceof Error ? e.message : "Could not update channel."); }
      return;
    }
    const name = trimmed;
    if (!name || name === activeName) return;
    try {
      const { channel } = await renameChannel(tokenRef.current, active, name);
      setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
      setToast("Channel renamed.");
    } catch (e) { setToast(e instanceof Error ? e.message : "Could not rename channel."); }
  }

  async function setSlowModeFor() {
    const ch = channels.find((c) => c.id === active);
    const current = ch?.slowMode ?? 0;
    const v = window.prompt(`Slow mode for #${activeName}: seconds a member must wait between messages (0 turns it off):`, String(current));
    if (v === null) return;
    const secs = Math.max(0, Math.floor(Number(v) || 0));
    try {
      const { channel } = await setChannelSlow(tokenRef.current, active, secs);
      setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
      setToast(secs ? `Slow mode set to ${secs}s` : "Slow mode off");
    } catch (e) { setToast(e instanceof Error ? e.message : "Could not update slow mode"); }
  }

  async function toggleAnnouncement() {
    const ch = channels.find((c) => c.id === active);
    const next = ch?.kind === "announcement" ? "text" : "announcement";
    try {
      const { channel } = await setChannelKind(tokenRef.current, active, next);
      setChannels((prev) => prev.map((c) => (c.id === channel.id ? channel : c)));
      setToast(next === "announcement" ? "Channel set to announcements" : "Channel set to text");
    } catch (e) { setToast(e instanceof Error ? e.message : "Could not update channel"); }
  }

  function sendMessage() {
    const socket = socketRef.current;
    if (!user?.emailVerified) { setToast("Verify your email to start chatting."); return; }
    if (!socket || !draft.trim() || !activeRef.current) return;
    socket.send(JSON.stringify({ type: "message.send", channelId: activeRef.current, content: draft.trim() } satisfies ClientMessage));
    setDraft("");
  }

  const activeName = channels.find((c) => c.id === active)?.name ?? "general";
  const onlineIds = new Set(online.map((o) => o.userId));
  const offlineMembers = roster.filter((m) => !onlineIds.has(m.id));
  const activeChannel = channels.find((c) => c.id === active);
  const isAnnouncement = activeChannel?.kind === "announcement";
  const canPost = !!user?.emailVerified && !(isAnnouncement && user?.role !== "admin");
  const can = (key: string) => hasPerm(perms, key);
  const isStaff = permIsStaff(perms);

  const resetToken = window.location.pathname.startsWith("/reset")
    ? new URLSearchParams(window.location.search).get("token")
    : null;
  if (path === "/terms") return <LegalPage doc={TERMS} onHome={() => navigate("/")} onLogin={() => navigate("/login")} />;
  if (path === "/privacy") return <LegalPage doc={PRIVACY} onHome={() => navigate("/")} onLogin={() => navigate("/login")} />;
  if (resetToken) return <ResetScreen token={resetToken} />;
  if (banned) return <BannedScreen onBack={() => { setBanned(false); navigate("/login"); }} />;

  if (authStage !== "form" && !connected) {
    return (
      <MfaFlow stage={authStage} mfaToken={mfaToken} email={mfaEmail}
        onComplete={enterApp}
        onBack={() => { setAuthStage("form"); setMfaToken(""); setError(""); }} />
    );
  }

  if (booting && !connected) return <LoadingScreen />;
  if (user && !user.emailVerified) {
    return <VerifyWall email={user.email}
      onCheck={async () => { try { const { user: fresh } = await getMe(tokenRef.current); if (fresh.emailVerified) { await enterApp(tokenRef.current, fresh); } else { setToast("Not verified yet. Check your inbox and spam."); } } catch { setToast("Could not check right now."); } }}
      onResend={async () => { try { await resendVerification(user.email); setToast("Verification email sent."); } catch { setToast("Could not send right now."); } }}
      onLogout={() => { localStorage.removeItem("sparrow.token"); setUser(null); everConnectedRef.current = false; navigate("/login"); }} />;
  }
  if (user && user.emailVerified && rulesRequired) {
    return <RulesGate rules={rulesText}
      onAgree={async () => { try { await acceptRules(tokenRef.current); setRulesRequired(false); } catch { setToast("Could not record that. Try again."); } }}
      onLogout={() => { localStorage.removeItem("sparrow.token"); setUser(null); everConnectedRef.current = false; navigate("/login"); }} />;
  }
  if (user && !connected && !everConnectedRef.current && !connectSlow) return <LoadingScreen />;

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
              <li><span className="hero-ic">&#9679;</span> Private by design, end to end on the roadmap</li>
              <li><span className="hero-ic">&#9679;</span> Self-hosted, your data stays on your box</li>
              <li><span className="hero-ic">&#9679;</span> Built for communities, not engagement metrics</li>
            </ul>
            <p className="hero-foot">A self-hosted home for your community.</p>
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
                        onKeyDown={(e) => e.key === "Enter" && submitForgot()} placeholder="you@example.com" />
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
                  <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                </label>
                {mode === "register" && (
                  <>
                    <label className="field">
                      <span>Username</span>
                      <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="your unique handle" />
                    </label>
                    <label className="field">
                      <span>Display name <span className="muted">(optional)</span></span>
                      <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="How others see you" />
                    </label>
                  </>
                )}
                <label className="field">
                  <span>Password</span>
                  <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && submitAuth()} placeholder="Your password" />
                </label>
                <button className="button block" onClick={submitAuth} disabled={busy}>
                  {busy ? "Please wait..." : mode === "register" ? "Create account" : "Log in"}
                </button>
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
    <div className="app">
      {!connected && <div className="reconnect-bar">Reconnecting to Sparrow...</div>}
      <nav className="rail">
        <img className="rail-logo" src={`/sparrow-symbol.svg?v=${APP_COMMIT}`} alt="Sparrow" />
        <button className="rail-ws active" title="Sparrow">S</button>
        <button className="rail-add" title="Add a space">+</button>
      </nav>
      <aside className={navOpen ? "sidebar open" : "sidebar"}>
        <div className="sidebar-head">
          <span className="ws-name">Sparrow</span><span className="beta-badge">Beta</span>
          <div className="head-actions">
            <button className="ghost icon" title="Search" onClick={() => { setSearchResults([]); setSearchQ(""); setSearched(false); setShowSearch(true); }}><IconSearch /></button>
            {isStaff && <button className="ghost icon has-badge" title="Staff tools" onClick={() => setShowAdmin(true)}><IconShield />{reportCount > 0 && <span className="report-badge">{reportCount}</span>}</button>}
            <button className="ghost icon" title={theme === "dark" ? "Light mode" : "Dark mode"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <IconSun /> : <IconMoon />}</button>
          </div>
        </div>
        <div className="section-label">
          <span>Text channels</span>
          <button className="add-ch" title="Create channel" onClick={() => { setShowAdd((v) => !v); setAddError(""); }}>+</button>
        </div>
        {(() => {
          const renderCh = (c: Channel) => (
            <div key={c.id} className={c.id === active ? "channel active" : "channel"} onClick={() => joinChannel(c.id)}>
              <span className="ch-name">{c.kind === "announcement" ? "\u{1F4E3}" : "#"} {c.name}</span>
              {c.visibility === "staff" && <span className="ch-lock" title="Staff only">🔒</span>}
              {unread[c.id] ? <span className="badge">{unread[c.id]}</span> : null}
            </div>
          );
          const ungrouped = channels.filter((c) => !((c.category ?? "").trim()));
          const allCats = Array.from(new Set(channels.map((c) => (c.category ?? "").trim()).filter(Boolean)));
          const systemCats = allCats.filter((c) => c === "System");
          const otherCats = allCats.filter((c) => c !== "System").sort((a, b) => a.localeCompare(b));
          const renderCat = (cat: string) => (
            <div key={cat} className={cat === "System" ? "cat-group cat-system" : "cat-group"}>
              <button className="cat-head" onClick={() => setCollapsedCats((m) => ({ ...m, [cat]: !m[cat] }))}>
                <span className={collapsedCats[cat] ? "cat-caret collapsed" : "cat-caret"}>›</span>
                <span>{cat}</span>
              </button>
              {!collapsedCats[cat] && channels.filter((c) => (c.category ?? "").trim() === cat).map(renderCh)}
            </div>
          );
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
            <button className="link small" onClick={() => { if (tokenRef.current) void syncChannels(tokenRef.current); }}>Retry</button>
          </div>
        )}
        <div className="section-label"><span>Online ({online.length})</span></div>
        <ul className="members">
          {online.map((p) => (
            <li key={p.userId} onContextMenu={(e) => openUserCtx(e, p.userId, p.displayName)}><Avatar name={p.displayName} size={28} /><span className="dot" />{p.displayName}</li>
          ))}
        </ul>
        {offlineMembers.length > 0 && (
          <>
            <div className="section-label"><span>Offline ({offlineMembers.length})</span></div>
            <ul className="members offline">
              {offlineMembers.map((m) => (
                <li key={m.id} onContextMenu={(e) => openUserCtx(e, m.id, m.displayName)}><Avatar name={m.displayName} size={28} />{m.displayName}</li>
              ))}
            </ul>
          </>
        )}
        <div className="me">
          <Avatar name={me} size={32} />
          <div className="me-info">
            <span className="me-name">{me}</span>
            <span className="me-sub">{user?.username ? `@${user.username}` : "Local account"}</span>
          </div>
          <button className="ghost me-edit" title="Profile" onClick={openSettings}>Edit</button>
        </div>
        <div className="app-foot">
          <button className="link" onClick={() => navigate("/terms")}>Terms</button> · <button className="link" onClick={() => navigate("/privacy")}>Privacy</button>
          <div>Beta · v{APP_VERSION} · {APP_COMMIT} · © {new Date().getFullYear()} Anchorlight</div>
        </div>
      </aside>
      {navOpen && <div className="nav-backdrop" onClick={() => setNavOpen(false)} />}
      <main className="main">
        <header className="channel-head">
          <div className="channel-head-left">
            <button className="nav-toggle" aria-label="Menu" onClick={() => setNavOpen(true)}>&#9776;</button>
            <span className="channel-title"># {activeName}</span>
          </div>
          <div className="channel-head-right">
            {isAnnouncement && <span className="slow-tag">announcement</span>}
            {can("manage_channels") && <button className="ghost icon" title={isAnnouncement ? "Make text channel" : "Make announcement channel"} onClick={toggleAnnouncement}><IconMegaphone /></button>}
            <div className="pin-anchor">
              <button className="ghost icon" title="Pinned messages" onClick={openPins}><IconPin /></button>
              {showPins && (
                <>
                  <div className="pop-backdrop" onClick={() => setShowPins(false)} />
                  <div className="pin-pop" onClick={(e) => e.stopPropagation()}>
                    <div className="pin-pop-head">Pinned in #{activeName}</div>
                    {pins.length === 0 ? <p className="muted small">No pinned messages yet.</p> : (
                      <ul className="pin-list">
                        {pins.map((pm) => (
                          <li key={pm.id}>
                            <div className="pin-head"><span className="author">{pm.authorName}</span><span className="time">{timeOf(pm.createdAt)}</span></div>
                            <div className="content">{renderRich(pm.content, user?.username ?? null)}</div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
            {(channels.find((c) => c.id === active)?.slowMode ?? 0) > 0 && <span className="slow-tag">slow {channels.find((c) => c.id === active)?.slowMode}s</span>}
            {can("manage_channels") && <button className="ghost icon" title="Slow mode" onClick={setSlowModeFor}><IconClock /></button>}
            {can("manage_channels") && <button className="ghost icon" title="Manage channel" onClick={manageChannel}><IconGear /></button>}
            <span className="channel-meta">Self-hosted community</span>
          </div>
        </header>
        {user && user.emailVerified === false && (
          <div className="verify-banner">
            <span>Please verify your email to secure your account.</span>
            <button className="link" onClick={resendVerify}>Resend</button>
            {verifyMsg && <span className="muted">{verifyMsg}</span>}
          </div>
        )}
        <div className="messages">
          {messages.map((m, i) => {
            if (m.system) {
              return <div className="sys-msg" key={m.id}><span className="sys-arrow">&#8594;</span><span className="sys-text">{m.content}</span><span className="sys-time">{timeOf(m.createdAt)}</span></div>;
            }
            if (ignored.includes(m.authorId)) {
              return <div className="msg ignored-msg" key={m.id}><span className="muted small">Message hidden.</span> <button className="link small" onClick={() => toggleIgnore(m.authorId)}>Show {m.authorName}</button></div>;
            }
            const prev = messages[i - 1];
            const grouped = i > 0 && prev?.authorId === m.authorId && !prev?.system;
            return (
              <div className={`${grouped ? "msg grouped" : "msg"}${mentionsMe(m.content, user?.username ?? null) ? " mention-hit" : ""}`} key={m.id} onContextMenu={(e) => openMessageCtx(e, m)}>
                {grouped ? <div className="msg-gutter" /> : <Avatar name={m.authorName} />}
                <div className="msg-body">
                  {!grouped && (
                    <div className="msg-head">
                      <button className="author author-link" onClick={() => openUserProfile(m.authorId)} onContextMenu={(e) => openUserCtx(e, m.authorId, m.authorName)}>{m.authorName}</button>
                      <span className="time">{timeOf(m.createdAt)}</span>
                      {m.pinned && <span className="pin-tag">pinned</span>}
                    </div>
                  )}
                  {editingId === m.id ? (
                    <div className="edit-box">
                      <input className="input" autoFocus value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(m); if (e.key === "Escape") setEditingId(""); }} />
                      <div className="edit-actions">
                        <button className="msg-act" onClick={() => saveEdit(m)}>Save</button>
                        <button className="msg-act" onClick={() => setEditingId("")}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="content">{renderRich(m.content, user?.username ?? null)}{m.editedAt && <span className="edited"> (edited)</span>}</div>
                  )}
                  {m.reactions && m.reactions.length > 0 && (
                    <div className="reactions">
                      {m.reactions.map((r) => (
                        <button key={r.emoji} className={`reaction${user && r.userIds.includes(user.id) ? " mine" : ""}`} onClick={() => react(m, r.emoji)}>
                          <span>{r.emoji}</span><span className="reaction-n">{r.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="msg-actions">
                  <button className="msg-act" title="React" onClick={() => setPickerFor(pickerFor === m.id ? "" : m.id)}><IconSmile /></button>
                  {can("manage_messages") && <button className="msg-act" title={m.pinned ? "Unpin" : "Pin"} onClick={() => togglePin(m)}><IconPin /></button>}
                  {m.authorId === user?.id
                    ? <button className="msg-act" title="Edit" onClick={() => startEdit(m)}><IconPencil /></button>
                    : <button className="msg-act" title="Report" onClick={() => reportMessage(m)}><IconFlag /></button>}
                  {m.authorId !== user?.id && <button className="msg-act" title="Ignore this person" onClick={() => toggleIgnore(m.authorId)}><IconEyeOff /></button>}
                  {(m.authorId === user?.id || can("manage_messages")) && <button className="msg-act danger" title="Delete" onClick={() => deleteMsg(m)}><IconTrash /></button>}
                </div>
                {pickerFor === m.id && (
                  <div className="emoji-picker">
                    {REACT_EMOJI.map((e) => <button key={e} onClick={() => react(m, e)}>{e}</button>)}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={endRef} />
        </div>
        {Object.keys(typing).length > 0 && <div className="typing-line">{typingLabel(Object.values(typing))}</div>}
        {mutedNotice && (
          <div className="muted-banner">
            <img src="/sparrow/pip/svg/pip-muted.svg" alt="" aria-hidden="true" />
            <span>{mutedNotice}</span>
          </div>
        )}
        <div className="composer">
          <input className="input" disabled={!canPost}
            placeholder={canPost ? `Message #${activeName}` : (!user?.emailVerified ? "Verify your email to start chatting" : "Only staff can post in this channel")} value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              const now = Date.now();
              if (now - lastTypingSent.current > 2500 && socketRef.current && activeRef.current) {
                lastTypingSent.current = now;
                socketRef.current.send(JSON.stringify({ type: "typing", channelId: activeRef.current } satisfies ClientMessage));
              }
            }}
            onKeyDown={(e) => e.key === "Enter" && sendMessage()} />
          <button className="button" onClick={sendMessage} disabled={!canPost}>Send</button>
        </div>
      </main>

      {toast && <div className="toast">{toast}</div>}
      {ctx && (
        <div className="ctx-backdrop" onClick={() => setCtx(null)} onContextMenu={(e) => { e.preventDefault(); setCtx(null); }}>
          <div className="ctx-menu" style={{ left: Math.min(ctx.x, window.innerWidth - 220), top: Math.min(ctx.y, window.innerHeight - (ctx.items.length * 34 + 16)) }} onClick={(e) => e.stopPropagation()}>
            {ctx.items.map((it, i) => (
              <button key={i} className={it.danger ? "ctx-item danger" : "ctx-item"} onClick={() => { it.onClick(); setCtx(null); }}>{it.label}</button>
            ))}
          </div>
        </div>
      )}
      {showAdmin && user && <AdminPanel token={tokenRef.current} perms={perms} onClose={() => setShowAdmin(false)} />}
      {showSearch && (
        <div className="modal-backdrop" onClick={() => setShowSearch(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Search messages</h3>
            <div className="inline">
              <input className="input" autoFocus placeholder="Search across channels..." value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doSearch()} />
              <button className="button" onClick={doSearch} disabled={searching}>{searching ? "..." : "Search"}</button>
            </div>
            {searchResults.length === 0 ? (
              <p className="muted small">{searched ? "No matches." : "Type at least two characters and press Enter."}</p>
            ) : (
              <ul className="search-list">
                {searchResults.map((r) => (
                  <li key={r.id} onClick={() => { joinChannel(r.channelId); setShowSearch(false); }}>
                    <div className="search-meta"># {r.channelName} · {r.authorName} · {timeOf(r.createdAt)}</div>
                    <div className="search-snippet">{r.content}</div>
                  </li>
                ))}
              </ul>
            )}
            <button className="link center" onClick={() => setShowSearch(false)}>Close</button>
          </div>
        </div>
      )}

      {showAdd && (
        <div className="modal-backdrop" onClick={closeAdd}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Create channel</h3>
            <label className="field">
              <span>Name</span>
              <input className="input" autoFocus placeholder="new-channel" value={newCh}
                onChange={(e) => setNewCh(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addChannel(); if (e.key === "Escape") closeAdd(); }} />
            </label>
            <label className="field">
              <span>Type</span>
              <select className="input" value={newChKind} onChange={(e) => setNewChKind(e.target.value)}>
                <option value="text">Text</option>
                <option value="announcement">Announcement</option>
              </select>
            </label>
            <label className="field">
              <span>Category</span>
              <input className="input" placeholder="Optional" list="sp-cat-list" value={newChCat}
                onChange={(e) => setNewChCat(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") addChannel(); if (e.key === "Escape") closeAdd(); }} />
              <datalist id="sp-cat-list">
                {Array.from(new Set(channels.map((c) => (c.category ?? "").trim()).filter((v) => v && v !== "System"))).map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </label>
            {can("view_staff_channels") && (
              <label className="staff-toggle"><input type="checkbox" checked={newChStaff} onChange={(e) => setNewChStaff(e.target.checked)} /> Staff only</label>
            )}
            {addError && <p className="error small">{addError}</p>}
            <button className="button block" onClick={addChannel}>Create</button>
            <button className="link center" onClick={closeAdd}>Cancel</button>
          </div>
        </div>
      )}
      {showSettings && (
        <div className="modal-backdrop" onClick={() => setShowSettings(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">Profile</h3>
            <label className="field">
              <span>Display name</span>
              <div className="inline">
                <input className="input" value={sDisplay} onChange={(e) => setSDisplay(e.target.value)} />
                <button className="button" onClick={saveDisplay}>Save</button>
              </div>
            </label>
            <label className="field">
              <span>Username</span>
              <div className="inline">
                <input className="input" value={sUsername} onChange={(e) => setSUsername(e.target.value)} />
                <button className="button" onClick={saveUsername}>Save</button>
              </div>
              <p className="muted small">Changeable once every 30 days. When you change it, your old username is locked for 30 days.</p>
            </label>
            <label className="field">
              <span>Pronouns</span>
              <input className="input" value={sPronouns} onChange={(e) => setSPronouns(e.target.value)} placeholder="e.g. she/her, they/them" />
            </label>
            <label className="field">
              <span>Timezone</span>
              <input className="input" value={sTz} onChange={(e) => setSTz(e.target.value)} placeholder="e.g. Australia/Sydney" />
            </label>
            <label className="field">
              <span>About you</span>
              <textarea className="input bio-input" value={sBio} onChange={(e) => setSBio(e.target.value)} maxLength={300} rows={3} placeholder="A short bio (up to 300 characters)" />
            </label>
            <button className="button block" onClick={saveProfile}>Save profile</button>
            {settingsMsg && <p className="small">{settingsMsg}</p>}
            {settingsErr && <p className="error small">{settingsErr}</p>}
            <button className="link center" onClick={() => setShowSettings(false)}>Close</button>
          </div>
        </div>
      )}
      {viewProfile && (
        <div className="modal-backdrop" onClick={() => setViewProfile(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="profile-head">
              <Avatar name={viewProfile.displayName} size={56} />
              <div>
                <h3 className="profile-name">{viewProfile.displayName}</h3>
                {viewProfile.username && <p className="muted small profile-handle">@{viewProfile.username}</p>}
              </div>
            </div>
            <div className="profile-tags">
              {viewProfile.role !== "member" && <span className="tag">{viewProfile.role}</span>}
              {viewProfile.pronouns && <span className="tag">{viewProfile.pronouns}</span>}
              {viewProfile.timezone && <span className="tag">{viewProfile.timezone}</span>}
            </div>
            {viewProfile.bio && <p className="profile-bio">{viewProfile.bio}</p>}
            <p className="muted small">Joined {new Date(viewProfile.joinedAt).toLocaleDateString()}</p>
            <button className="link center" onClick={() => setViewProfile(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
