// The Songbird part of your profile settings. Paying happens on Stripe's pages.
import { useEffect, useState } from "react";
import { getPremiumPrice, openPremiumPage, type PremiumPrice, type Profile } from "./api";
import { store } from "./store";
import { errorText } from "./text";

const day = (iso: string) => new Date(iso).toLocaleDateString();
function money(p: PremiumPrice): string {
  const f = new Intl.NumberFormat(undefined, { style: "currency", currency: p.currency.toUpperCase() });
  return `${f.format(p.amount / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2))} a ${p.interval}`;
}

export function PremiumBox({ token, profile }: { token: string; profile: Profile }) {
  const [price, setPrice] = useState<PremiumPrice | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const sub = profile.subscription;
  useEffect(() => { let live = true; getPremiumPrice(token).then((p) => { if (live) setPrice(p); }, () => {}); return () => { live = false; }; }, [token]);
  // Coming back with the browser's Back button can show this page as it was left.
  useEffect(() => { const again = () => setBusy(false); window.addEventListener("pageshow", again); return () => window.removeEventListener("pageshow", again); }, []);
  async function go(where: "checkout" | "manage") {
    setBusy(true); setErr("");
    try { window.location.assign(await openPremiumPage(token, where)); } catch (e) { setErr(errorText(e, "Could not open the payment page")); setBusy(false); }
  }
  // The app stores do not allow paying, or being sent off to pay, outside them.
  const inStore = !!store();
  if (!profile.premiumUntil && !sub && (!price || inStore)) return null;
  return (
    <section className="premium-box">
      <h4>Sparrow Songbird</h4>
      {sub?.status === "failed" ? <p className="error small">Your last payment did not go through. Update your card to keep Songbird.</p>
        : sub ? <p className="small">{sub.status === "renewing" ? `Renews on ${day(sub.until)}.` : `Cancelled. You have Songbird until ${day(profile.premiumUntil ?? sub.until)}.`}</p>
        : profile.premiumUntil ? <p className="small">You have Songbird until {day(profile.premiumUntil)}.</p>
        : <p className="small">Write up to 3,000 words in a message instead of 1,000, own up to 10 nests instead of 1, upload up to 50 emojis and 50 stickers instead of 5 of each, and add a banner to your profile and your nests, with your own message on their invites. {price && `${money(price)}, and you can cancel at any time.`}</p>}
      {err && <p className="error small">{err}</p>}
      {inStore ? sub && <p className="muted small">Change or cancel it where you subscribed.</p> : sub ? <button className="ghost" disabled={busy} onClick={() => void go("manage")}>Manage or cancel</button>
        : !profile.premiumUntil && price && <button className="button" disabled={busy} onClick={() => void go("checkout")}>Get Songbird</button>}
      {!sub && !profile.premiumUntil && price && <p className="muted small">You pay on Stripe's website. Sparrow never sees your card details, but does give Stripe your email address.</p>}
    </section>
  );
}
