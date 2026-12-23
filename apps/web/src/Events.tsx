// What is coming up in a nest.
import { useState } from "react";
import type { EventAnswer, NestEvent } from "@sparrow/shared";
import { answerEvent, cancelEvent, saveEvent } from "./api";
import { Modal, errorText } from "./Panels";
import { inlineRender, renderRich } from "./ui";

const ANSWERS: [EventAnswer, string][] = [["going", "Going"], ["interested", "Interested"], ["not_going", "Not going"]];
// What a date and time box needs: the reader's own time, without a zone.
const boxTime = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const toIso = (box: string) => (box ? new Date(box).toISOString() : null);

export function whenText(startsAt: string, endsAt: string | null): string {
  const s = new Date(startsAt), day = (d: Date) => d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
  const time = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (!endsAt) return `${day(s)}, ${time(s)}`;
  const e = new Date(endsAt);
  return s.toDateString() === e.toDateString() ? `${day(s)}, ${time(s)} to ${time(e)}` : `${day(s)}, ${time(s)} to ${day(e)}, ${time(e)}`;
}

function Names({ ids, nameOf }: { ids: string[]; nameOf: (id: string) => string }) {
  const shown = ids.slice(0, 12).map(nameOf).join(", ");
  return <>{shown}{ids.length > 12 && ` and ${ids.length - 12} more`}</>;
}

export function EventsDialog({ token, list, canManage, nameOf, onChanged, onClose }: {
  token: string; list: NestEvent[] | null; canManage: boolean; nameOf: (id: string) => string; onChanged: () => Promise<void>; onClose: () => void;
}) {
  const [editing, setEditing] = useState<NestEvent | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr("");
    try { await work(); await onChanged(); return true; } catch (e) { setErr(errorText(e, "That did not work")); return false; } finally { setBusy(false); }
  }
  if (editing) return <EventForm token={token} event={editing === "new" ? null : editing} onSaved={() => { setEditing(null); void onChanged(); }} onBack={() => setEditing(null)} onClose={onClose} />;
  return (
    <Modal title="Events" className="events" onClose={onClose}>
      {canManage && <button className="button block" onClick={() => setEditing("new")}>New event</button>}
      {err && <p className="error small">{err}</p>}
      {!list ? <p className="muted">Loading...</p> : !list.length ? <p className="muted">Nothing is planned yet.</p> : (
        <ul className="event-list">{list.map((e) => (
          <li key={e.id} className={e.cancelled ? "cancelled" : ""}>
            <p className="event-when">{whenText(e.startsAt, e.endsAt)}{!e.cancelled && Date.parse(e.startsAt) <= Date.now() && <span className="note">on now</span>}</p>
            <h4>{e.title}</h4>
            {e.cancelled ? <p className="error small">This event was cancelled.</p> : <>
              {e.place && <p>{inlineRender(e.place, null)}</p>}
              {e.description && <div className="event-about">{renderRich(e.description, null)}</div>}
              <div className="event-answers" role="group" aria-label={`Your answer for ${e.title}`}>
                {ANSWERS.map(([a, label]) => <button key={a} className="ghost" aria-pressed={e.mine === a} disabled={busy} onClick={() => void run(() => answerEvent(token, e.id, e.mine === a ? null : a))}>{label}</button>)}
              </div>
              {e.going.length > 0 && <p className="muted small">{e.going.length} going: <Names ids={e.going} nameOf={nameOf} /></p>}
              {e.interested.length > 0 && <p className="muted small">{e.interested.length} interested: <Names ids={e.interested} nameOf={nameOf} /></p>}
              {canManage && <p className="event-manage"><button className="link small" onClick={() => setEditing(e)}>Edit</button><button className="link small danger" disabled={busy} onClick={() => { if (window.confirm(`Cancel ${e.title}? This cannot be undone.`)) void run(() => cancelEvent(token, e.id)); }}>Cancel event</button></p>}
            </>}
          </li>
        ))}</ul>
      )}
      <button className="link center" onClick={onClose}>Close</button>
    </Modal>
  );
}

function EventForm({ token, event, onSaved, onBack, onClose }: { token: string; event: NestEvent | null; onSaved: () => void; onBack: () => void; onClose: () => void }) {
  const [f, setF] = useState({ title: event?.title ?? "", startsAt: boxTime(event?.startsAt ?? null), endsAt: boxTime(event?.endsAt ?? null), place: event?.place ?? "", description: event?.description ?? "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (more: Partial<typeof f>) => { setF((was) => ({ ...was, ...more })); setErr(""); };
  // The box drops seconds, so an untouched time is sent back exactly as it was.
  const time = (box: string, was: string | null | undefined) => (was && box === boxTime(was) ? was : toIso(box));
  async function save() {
    setBusy(true); setErr("");
    try { await saveEvent(token, event?.id ?? null, { title: f.title, place: f.place, description: f.description, startsAt: time(f.startsAt, event?.startsAt), endsAt: time(f.endsAt, event?.endsAt) }); onSaved(); }
    catch (e) { setErr(errorText(e, "Could not save the event")); setBusy(false); }
  }
  return (
    <Modal title={event ? "Edit event" : "New event"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field"><span>Name</span><input className="input" autoFocus required maxLength={100} value={f.title} onChange={(e) => set({ title: e.target.value })} /></label>
        <label className="field"><span>Starts</span><input className="input" type="datetime-local" required value={f.startsAt} onChange={(e) => set({ startsAt: e.target.value })} /></label>
        <label className="field"><span>Ends (optional)</span><input className="input" type="datetime-local" min={f.startsAt} value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></label>
        <label className="field"><span>Where (optional)</span><input className="input" maxLength={200} placeholder="A place, a channel or a link" value={f.place} onChange={(e) => set({ place: e.target.value })} /></label>
        <label className="field"><span>About (optional)</span><textarea className="input bio-input" maxLength={1000} rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} /></label>
        <p className="muted small">Times are in your time zone, and everyone sees them in theirs. Anyone who answers Going or Interested is reminded 15 minutes before, if they have Sparrow open.</p>
        {err && <p className="error small">{err}</p>}
        <button className="button block" disabled={busy}>{busy ? "Saving..." : event ? "Save" : "Create event"}</button>
      </form>
      <button className="link center" onClick={onBack}>Back</button>
    </Modal>
  );
}
