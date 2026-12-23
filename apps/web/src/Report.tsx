// Telling a nest's staff about a message or a person.
import { useState, type FormEvent } from "react";
import { reportContent } from "./api";
import { Modal } from "./Panels";
import { errorText } from "./text";

export interface ReportTarget { messageId?: string; userId?: string; name: string; text?: string; }
const OTHER = "Something else", DANGER = "Someone could be hurt";
const REASONS = ["Bullying or harassment", "Hateful, sexual or violent content", "Spam or a scam", DANGER, OTHER];

export function ReportDialog({ token, about, onSent, onClose }: { token: string; about: ReportTarget; onSent: () => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [more, setMore] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ready = !!reason && (reason !== OTHER || !!more.trim());
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setErr("");
    try {
      await reportContent(token, { ...(about.messageId ? { messageId: about.messageId } : { reportedUserId: about.userId }), reason: more.trim() ? `${reason}: ${more.trim()}` : reason });
      onSent();
    } catch (e2) { setErr(errorText(e2, "Could not send the report. Try again")); setBusy(false); }
  }
  return (
    <Modal title={about.messageId ? "Report this message" : `Report ${about.name}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {about.text && <p className="quote report-quote">{about.text}</p>}
        <p className="muted small">Only staff see this. {about.name} is not told.</p>
        <fieldset className="choices">
          <legend>What is wrong?</legend>
          {REASONS.map((r) => <label key={r}><input type="radio" name="report-reason" checked={reason === r} onChange={() => setReason(r)} /><span>{r}</span></label>)}
        </fieldset>
        {reason === DANGER && <p className="notice small">If someone is in danger right now, call your local emergency number first.</p>}
        <label className="field"><span>{reason === OTHER ? "Tell staff what is wrong" : "Anything else staff should know (optional)"}</span>
          <textarea className="input" rows={3} maxLength={1500} value={more} onChange={(e) => setMore(e.target.value)} /></label>
        {err && <p className="error small" role="alert">{err}</p>}
        <button className="button block" disabled={busy || !ready}>{busy ? "Sending..." : "Send report"}</button>
        <button type="button" className="link center" onClick={onClose}>Cancel</button>
      </form>
    </Modal>
  );
}
