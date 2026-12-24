// Two-factor sign-in: the screens shared with signing up, and the Sign-in
// security page where someone changes how they get their codes. Also deleting an account.
import QRCode from "qrcode";
import { useEffect, useState, type FormEvent } from "react";
import { deleteMyAccount, finishSecurity, getSecurity, newRecoveryCodes, startSecurity, type Security } from "./api";
import { Modal } from "./Panels";
import { errorText } from "./text";

function CopyButton({ value, label, done }: { value: string; label: string; done: string }) {
  const [state, setState] = useState<"" | "copied" | "blocked">("");
  async function copy() { try { await navigator.clipboard.writeText(value); setState("copied"); } catch { setState("blocked"); } }
  return <>
    <button type="button" className="ghost block" onClick={() => void copy()}>{state === "copied" ? done : label}</button>
    {state === "blocked" && <p className="error small">Copying is blocked here. Press and hold the text to copy it.</p>}
  </>;
}

// How to add Sparrow to an authenticator app, on this phone or from another device.
export function AppKey({ setup }: { setup: { secret: string; otpauth: string } }) {
  const [qr, setQr] = useState("");
  useEffect(() => { let live = true; QRCode.toDataURL(setup.otpauth, { margin: 1, width: 216 }).then((q) => { if (live) setQr(q); }, () => {}); return () => { live = false; }; }, [setup.otpauth]);
  return <>
    <p className="auth-lede"><strong>No app yet?</strong> Google Authenticator is free. Install it, then come back here.</p>
    <div className="store-links">
      <a className="ghost" href="https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2" target="_blank" rel="noopener noreferrer"><small>Android</small>Google Play</a>
      <a className="ghost" href="https://apps.apple.com/app/google-authenticator/id388497605" target="_blank" rel="noopener noreferrer"><small>iPhone</small>App Store</a>
    </div>
    <p className="auth-lede"><strong>On this phone:</strong> open your authenticator app from here, or copy the key and paste it into the app as a setup key.</p>
    <a className="button block mfa-open" href={setup.otpauth}>Open my authenticator app</a>
    <CopyButton value={setup.secret} label="Copy the key" done="Key copied" />
    <p className="mfa-key"><code className="mono">{setup.secret}</code></p>
    <p className="auth-lede"><strong>On another device:</strong> scan this with the app.</p>
    {qr && <img className="mfa-qr" src={qr} alt="Authenticator QR code" />}
  </>;
}
export const APP_CODE_LABEL = "The 6-digit code your app now shows for Sparrow, not the key";

export function RecoveryCodes({ codes, byEmail, done, onDone }: { codes: string[]; byEmail: boolean; done: string; onDone: () => void }) {
  return <>
    <p className="auth-lede">Keep these somewhere safe. Each one works once, if you ever {byEmail ? "cannot get into your email" : "lose your authenticator app"}.</p>
    <div className="recovery-grid">{codes.map((c) => <code key={c} className="recovery-code">{c}</code>)}</div>
    <CopyButton value={codes.join("\n")} label="Copy all the codes" done="Copied" />
    <button type="button" className="button block" onClick={onDone}>{done}</button>
  </>;
}

export function DeleteAccount({ token, onDeleted, onClose }: { token: string; onDeleted: () => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try { await deleteMyAccount(token, password); onDeleted(); }
    catch (e2) { setErr(errorText(e2, "Could not delete your account")); setBusy(false); }
  }
  return (
    <Modal title="Delete your account" onClose={busy ? () => {} : onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <p className="auth-lede"><strong>This is for good.</strong> There is no way to get your account back.</p>
        <ul className="plain-list">
          <li>Every message, picture and file you sent is deleted, along with emojis, stickers and nest pictures you added.</li>
          <li>You leave every nest. If you own one, hand it over or delete it first.</li>
          <li>If you pay for Songbird, it stops renewing.</li>
          <li>Reports about you, reports you made and the staff log are kept, to keep people safe. Your name is taken off the reports.</li>
        </ul>
        <p className="muted small">Want a copy first? Close this and choose Download my data.</p>
        <label className="field"><span>Your password</span><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <p className="error small" role="alert">{err}</p>}
        <button className="button danger block" disabled={busy || !password}>{busy ? "Deleting..." : "Delete my account for good"}</button>
        <button type="button" className="link center" disabled={busy} onClick={onClose}>Keep my account</button>
      </form>
    </Modal>
  );
}

type Task = "app" | "email" | "recovery";
export function SecurityDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const [now, setNow] = useState<Security | null>(null);
  const [task, setTask] = useState<Task | "">("");
  const [step, setStep] = useState<"password" | "code">("password");
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => getSecurity(token).then(setNow, (e) => setErr(errorText(e, "Could not load your sign-in settings")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function begin(next: Task | "") { setTask(next); setStep("password"); setSetup(null); setCodes(null); setValue(""); setErr(""); setNote(""); }
  function finished(text: string) { begin(""); setNote(text); void load(); }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!task || !value.trim()) return;
    setBusy(true); setErr("");
    try {
      if (step === "code") {
        const { recoveryCodes } = await finishSecurity(token, task as "app" | "email", value.trim());
        if (recoveryCodes) setCodes(recoveryCodes); else finished(task === "email" ? "You now get your codes by email." : "You now get your codes from your app.");
      } else if (task === "recovery") setCodes(await newRecoveryCodes(token, value));
      else { const s = await startSecurity(token, task, value); if (s.secret && s.otpauth) setSetup({ secret: s.secret, otpauth: s.otpauth }); setStep("code"); }
      setValue("");
    } catch (e2) { setErr(errorText(e2, "That did not work. Try again")); }
    finally { setBusy(false); }
  }

  const title = codes ? "Save your recovery codes" : task === "app" ? "Use an authenticator app" : task === "email" ? "Get codes by email" : task === "recovery" ? "New recovery codes" : "Sign-in security";
  // Closing by accident would lose codes that are only shown once.
  return (
    <Modal title={title} onClose={codes ? () => {} : onClose}>
      {codes ? <RecoveryCodes codes={codes} byEmail={task === "email" || (task === "recovery" && now?.method === "email")} done="I have saved them" onDone={() => finished(task === "recovery" ? "Your new recovery codes are ready. The old ones no longer work." : "Two-factor sign-in is on.")} />
        : task ? <form onSubmit={(e) => void submit(e)}>
          {step === "code" && setup && <AppKey setup={setup} />}
          {step === "code" && task === "email" && <p className="auth-lede">We sent a 6-digit code to <strong>{now?.email}</strong>. If you cannot see it, look in your spam or junk folder.</p>}
          {step === "password" && <p className="muted small">{task === "recovery" ? "Your old recovery codes will stop working. " : ""}Enter your password first, so we know it is you.</p>}
          <label className="field">
            <span>{step === "password" ? "Your password" : task === "email" ? "6-digit code from the email" : APP_CODE_LABEL}</span>
            <input key={step} className="input" type={step === "password" ? "password" : "text"} inputMode={step === "password" ? undefined : "numeric"} autoComplete={step === "password" ? "current-password" : "one-time-code"} value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          {err && <p className="error small" role="alert">{err}</p>}
          <button className="button block" disabled={busy || !value.trim()}>{busy ? "Please wait..." : step === "password" ? "Continue" : "Verify and finish"}</button>
          <button type="button" className="link center" onClick={() => begin("")}>Back</button>
        </form>
        : <>
          {note && <p className="notice" role="status">{note}</p>}
          {err && <p className="error small">{err}</p>}
          {!now && !err && <p className="muted small">Loading...</p>}
          {now && <>
            <p className="security-now">{now.method === "none" ? <><strong>Two-factor sign-in is off.</strong> Your password is all that protects your account.</>
              : <><strong>Two-factor sign-in is on.</strong> You get your codes {now.method === "email" ? `by email, at ${now.email}` : "from an authenticator app"}.</>}</p>
            {now.method !== "email" && <button className={now.method === "none" ? "button block" : "ghost block"} onClick={() => begin("email")}>Get codes by email</button>}
            <button className="ghost block" onClick={() => begin("app")}>{now.method === "app" ? "Move to a new authenticator app" : "Use an authenticator app"}</button>
            {now.method !== "none" && <>
              <p className="muted small security-left">{now.recoveryLeft ? `You have ${now.recoveryLeft} recovery ${now.recoveryLeft === 1 ? "code" : "codes"} left.` : "You have no recovery codes left."}</p>
              <button className="ghost block" onClick={() => begin("recovery")}>Get new recovery codes</button>
            </>}
          </>}
          <button className="link center" onClick={onClose}>Close</button>
        </>}
    </Modal>
  );
}
