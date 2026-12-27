// What is coming up in a nest.
import { useEffect, useState, type ReactNode } from "react";
import { repeatChoices, repeatText, type EventAnswer, type EventRepeat, type NestEvent } from "@sparrow/shared";
import { answerEvent, cancelEvent, endCalendarLink, getCalendarLink, makeCalendarLink, saveEvent, type CalendarLink } from "./api";
import { SecretLink } from "./Apps";
import { Modal, errorText } from "./Panels";
import { datesByDay, dayKey, monthGrid, weekStart, type EventDate } from "./calendar";
import { followUrl, googleCalendarUrl, googleFollowUrl, saveCalendarFile } from "./calendarFile";
import { deviceZone } from "./timezones";
import { inlineRender, renderRich, whenOf } from "./ui";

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
  const [view, setView] = useState<"list" | "calendar">(() => { try { return localStorage.getItem("sparrow.events") === "calendar" ? "calendar" : "list"; } catch { return "list"; } });
  const [day, setDay] = useState(() => new Date());
  function show(next: typeof view) { setView(next); try { localStorage.setItem("sparrow.events", next); } catch { /* storage is off, so it only lasts until you leave */ } }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr("");
    try { await work(); await onChanged(); return true; } catch (e) { setErr(errorText(e, "That did not work")); return false; } finally { setBusy(false); }
  }
  if (editing) return <EventForm token={token} event={editing === "new" ? null : editing} day={view === "calendar" ? day : null} onSaved={() => { setEditing(null); void onChanged(); }} onBack={() => setEditing(null)} onClose={onClose} />;
  const item = (e: NestEvent) => (
    <li key={e.id} className={e.cancelled ? "cancelled" : ""}>
      <p className="event-when">{whenText(e.startsAt, e.endsAt)}{!e.cancelled && Date.parse(e.startsAt) <= Date.now() && <span className="note">on now</span>}</p>
      <h4>{e.title}</h4>
      {e.repeats && <p className="muted small">{repeatText(e.repeats, e.startsAt, e.timezone ?? deviceZone())}</p>}
      {e.cancelled ? <p className="error small">This event was cancelled.</p> : <>
        {e.place && <p>{inlineRender(e.place, null)}</p>}
        {e.description && <div className="event-about">{renderRich(e.description, null)}</div>}
        <div className="event-answers" role="group" aria-label={`Your answer for ${e.title}`}>
          {ANSWERS.map(([a, label]) => <button key={a} className="ghost" aria-pressed={e.mine === a} disabled={busy} onClick={() => void run(() => answerEvent(token, e.id, e.mine === a ? null : a))}>{label}</button>)}
        </div>
        <AddToCalendar event={e} startsAt={e.startsAt} endsAt={e.endsAt} />
        {e.going.length > 0 && <p className="muted small">{e.going.length} going: <Names ids={e.going} nameOf={nameOf} /></p>}
        {e.interested.length > 0 && <p className="muted small">{e.interested.length} interested: <Names ids={e.interested} nameOf={nameOf} /></p>}
        {canManage && <p className="event-manage"><button className="link small" onClick={() => setEditing(e)}>Edit</button><button className="link small danger" disabled={busy} onClick={() => { if (window.confirm(e.repeats ? `Cancel ${e.title} on this date only? The next one still goes ahead. This cannot be undone.` : `Cancel ${e.title}? This cannot be undone.`)) void run(() => cancelEvent(token, e.id, false)); }}>{e.repeats ? "Cancel this one" : "Cancel event"}</button>
          {e.repeats && <button className="link small danger" disabled={busy} onClick={() => { if (window.confirm(`Cancel ${e.title} for good, this one and every one after it? This cannot be undone.`)) void run(() => cancelEvent(token, e.id, true)); }}>Cancel all</button>}</p>}
      </>}
    </li>
  );
  return (
    <Modal title="Events" className="events" onClose={onClose}>
      {canManage && <button className="button block" onClick={() => setEditing("new")}>New event</button>}
      <div className="seg">{(["list", "calendar"] as const).map((v) => <button key={v} className={view === v ? "active" : ""} aria-pressed={view === v} onClick={() => show(v)}>{v === "list" ? "List" : "Calendar"}</button>)}</div>
      {err && <p className="error small">{err}</p>}
      {list && view === "calendar" ? <Calendar list={list} day={day} onDay={setDay} item={item} /> : !list ? <p className="muted">Loading...</p> : !list.length ? <p className="muted">Nothing is planned yet.</p> : (
        <ul className="event-list">{list.map(item)}</ul>
      )}
      <FollowCalendar token={token} />
      <button className="link center" onClick={onClose}>Close</button>
    </Modal>
  );
}

// Unlike a copy, a calendar that follows the nest gets every change.
function FollowCalendar({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<CalendarLink | null | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [stamp, setStamp] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { if (open) getCalendarLink(token).then(setLink, (e) => setErr(errorText(e, "Could not load your link"))); }, [open, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(work: () => Promise<string>) {
    setBusy(true); setErr("");
    try { setUrl(await work()); setStamp((n) => n + 1); } catch (e) { setErr(errorText(e, "That did not work")); } finally { setBusy(false); }
  }
  return (
    <details className="event-copy event-follow" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Follow every event in your calendar</summary>
      <p className="muted small">Your calendar app checks this link by itself, so new events, changes and cancellations turn up there. That can take a few hours, or up to a day with Google.</p>
      {url ? <>
        <p className="small">Add it to your calendar now, or copy it. Sparrow only shows this link once.</p>
        <div><a className="ghost" href={followUrl(url)}>Apple or Outlook</a><a className="ghost" href={googleFollowUrl(url)} target="_blank" rel="noopener noreferrer">Google Calendar</a></div>
        <SecretLink url={url} label="Your calendar link" />
        <p className="muted small">Google only adds calendars on its website, so use a computer for that. After that it shows on your phone too. Keep the link to yourself: anyone who has it can see this nest's events.</p>
      </> : link === null ? <div><button className="ghost" disabled={busy} onClick={() => void run(() => makeCalendarLink(token))}>Get my link</button></div>
        : link ? <>
          <p className="small">You have a link, made {whenOf(link.createdAt)}. {link.lastUsedAt ? `A calendar last checked it ${whenOf(link.lastUsedAt)}.` : "No calendar has used it yet."}</p>
          <div>
            <button className="ghost" disabled={busy} onClick={() => { if (window.confirm("Make a new link? Calendars using the old one stop getting changes.")) void run(() => makeCalendarLink(token)); }}>Make a new link</button>
            <button className="ghost" disabled={busy} onClick={() => { if (window.confirm("Stop this link? Calendars using it stop getting changes.")) void run(async () => { await endCalendarLink(token); return ""; }); }}>Stop my link</button>
          </div>
        </> : !err && <p className="muted small">Loading...</p>}
      {err && <p className="error small">{err}</p>}
    </details>
  );
}

function Calendar({ list, day, onDay, item }: { list: NestEvent[]; day: Date; onDay: (day: Date) => void; item: (e: NestEvent) => ReactNode }) {
  const [month, setMonth] = useState(() => new Date(day.getFullYear(), day.getMonth(), 1));
  const now = new Date(), today = dayKey(now), first = weekStart(navigator.language);
  const days = monthGrid(month.getFullYear(), month.getMonth(), first), dates = datesByDay(list, days, deviceZone());
  const chosen = dates.get(dayKey(day)) ?? [];
  // Moving to a month opens its first day with something on, or today, or the 1st.
  function go(by: number) {
    const to = new Date(month.getFullYear(), month.getMonth() + by, 1), inside = monthGrid(to.getFullYear(), to.getMonth(), first).filter((d) => d.getMonth() === to.getMonth());
    const byDay = datesByDay(list, inside, deviceZone());
    setMonth(to);
    onDay(inside.find((d) => byDay.get(dayKey(d))!.length) ?? inside.find((d) => dayKey(d) === today) ?? to);
  }
  const past = month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth(); // events that are over are not kept in the list
  return (
    <div className="calendar">
      <div className="calendar-top">
        <button className="ghost" aria-label="Month before" disabled={past} onClick={() => go(-1)}>&lsaquo;</button>
        <h4 aria-live="polite">{month.toLocaleDateString([], { month: "long", year: "numeric" })}</h4>
        <button className="ghost" aria-label="Month after" onClick={() => go(1)}>&rsaquo;</button>
      </div>
      <div className="calendar-days">
        {days.slice(0, 7).map((d) => <span key={d.getDay()} className="muted small" aria-hidden="true">{d.toLocaleDateString([], { weekday: "short" })}</span>)}
        {days.map((d) => {
          const key = dayKey(d), on = dates.get(key)!.filter((x) => !x.event.cancelled).length;
          return (
            <button key={key} className={`${d.getMonth() === month.getMonth() ? "" : "other"}${key === today ? " today" : ""}`} aria-pressed={key === dayKey(day)} aria-current={key === today ? "date" : undefined}
              aria-label={`${d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}${on ? `, ${on} ${on === 1 ? "event" : "events"}` : ""}`} onClick={() => onDay(d)}>
              {d.getDate()}<span className="calendar-dots" aria-hidden="true">{Array.from({ length: Math.min(on, 3) }, (_, i) => <i key={i} />)}</span>
            </button>
          );
        })}
      </div>
      <h4>{day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</h4>
      {!chosen.length ? <p className="muted">Nothing is planned.</p> : <ul className="event-list">{chosen.map((x) => (x.later ? <Later key={`${x.event.id} ${x.startsAt}`} date={x} /> : item(x.event)))}</ul>}
    </div>
  );
}

function AddToCalendar({ event, startsAt, endsAt }: { event: NestEvent; startsAt: string; endsAt: string | null }) {
  return (
    <details className="event-copy">
      <summary aria-label={`Add ${event.title} to your calendar`}>Add to your calendar</summary>
      <div>
        <a className="ghost" href={googleCalendarUrl(event, startsAt, endsAt)} target="_blank" rel="noopener noreferrer">Google Calendar</a>
        <button className="ghost" onClick={() => saveCalendarFile(event, startsAt, endsAt)}>Phone or other calendar</button>
      </div>
      <p className="muted small">{event.repeats ? "This adds this date only. " : ""}If the event changes later, your copy will not. To get changes, follow every event at the bottom of this window.</p>
    </details>
  );
}

// A date of a repeating event that is still to come.
function Later({ date: { event: e, startsAt, endsAt } }: { date: EventDate }) {
  return (
    <li>
      <p className="event-when">{whenText(startsAt, endsAt)}</p>
      <h4>{e.title}</h4>
      <p className="muted small">{repeatText(e.repeats!, e.startsAt, e.timezone ?? deviceZone())}. You can answer once the one before it is over.</p>
      {e.place && <p>{inlineRender(e.place, null)}</p>}
      <AddToCalendar event={e} startsAt={startsAt} endsAt={endsAt} />
    </li>
  );
}

// A new event on a chosen day starts at 10 in the morning, or on the next hour today.
function startOn(day: Date | null): string {
  if (!day) return "";
  const now = new Date(), d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 10);
  if (d <= now) { if (dayKey(d) !== dayKey(now)) return ""; d.setHours(now.getHours() + 1); }
  return boxTime(d.toISOString());
}

function EventForm({ token, event, day, onSaved, onBack, onClose }: { token: string; event: NestEvent | null; day: Date | null; onSaved: () => void; onBack: () => void; onClose: () => void }) {
  const [f, setF] = useState({ title: event?.title ?? "", startsAt: event ? boxTime(event.startsAt) : startOn(day), endsAt: boxTime(event?.endsAt ?? null), place: event?.place ?? "", description: event?.description ?? "", repeats: (event?.repeats ?? "") as EventRepeat | "" });
  const zone = deviceZone(), starts = new Date(f.startsAt), dated = !Number.isNaN(starts.getTime());
  const choices: EventRepeat[] = dated ? repeatChoices(starts, zone) : ["weekly", "fortnightly"];
  if (f.repeats && !choices.includes(f.repeats)) choices.push(f.repeats);
  // Moving it keeps its length, and can turn, say, a fourth Sunday into a last one.
  function moveTo(startsAt: string) {
    const d = new Date(startsAt), can = Number.isNaN(d.getTime()) ? null : repeatChoices(d, zone);
    const length = new Date(f.endsAt).getTime() - starts.getTime();
    set({ startsAt, ...(can && length > 0 ? { endsAt: boxTime(new Date(d.getTime() + length).toISOString()) } : {}), ...(can && f.repeats && !can.includes(f.repeats) ? { repeats: f.repeats === "monthly_last" ? "monthly_weekday" : "monthly_last" } : {}) });
  }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (more: Partial<typeof f>) => { setF((was) => ({ ...was, ...more })); setErr(""); };
  // The box drops seconds, so an untouched time is sent back exactly as it was.
  const time = (box: string, was: string | null | undefined) => (was && box === boxTime(was) ? was : toIso(box));
  async function save() {
    setBusy(true); setErr("");
    try { await saveEvent(token, event?.id ?? null, { title: f.title, place: f.place, description: f.description, startsAt: time(f.startsAt, event?.startsAt), endsAt: time(f.endsAt, event?.endsAt), repeats: f.repeats || null, timezone: zone }); onSaved(); }
    catch (e) { setErr(errorText(e, "Could not save the event")); setBusy(false); }
  }
  return (
    <Modal title={event ? "Edit event" : "New event"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field"><span>Name</span><input className="input" autoFocus required maxLength={100} value={f.title} onChange={(e) => set({ title: e.target.value })} /></label>
        <label className="field"><span>Starts</span><input className="input" type="datetime-local" required value={f.startsAt} onChange={(e) => moveTo(e.target.value)} /></label>
        <label className="field"><span>Ends (optional)</span><input className="input" type="datetime-local" min={f.startsAt} value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} /></label>
        <label className="field"><span>Repeats</span><select className="input" value={f.repeats} onChange={(e) => set({ repeats: e.target.value as EventRepeat | "" })}>
          <option value="">Does not repeat</option>
          {choices.map((c) => <option key={c} value={c}>{repeatText(c, dated ? starts : new Date(), zone)}</option>)}
        </select></label>
        {f.repeats && <p className="muted small">The next one appears once this one is over, and people answer each one. {f.repeats === "monthly_date" && dated && starts.getDate() > 28 && "Months without that date are skipped. "}{event?.repeats && "Changes here apply to this one and every one after it."}</p>}
        <label className="field"><span>Where: a place, channel or link (optional)</span><input className="input" maxLength={200} value={f.place} onChange={(e) => set({ place: e.target.value })} /></label>
        <label className="field"><span>About (optional)</span><textarea className="input bio-input" maxLength={1000} rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} /></label>
        <p className="muted small">Times are in your time zone, and everyone sees them in theirs. Anyone who answers Going or Interested is reminded 15 minutes before. If Sparrow is closed, they need notifications turned on.</p>
        {err && <p className="error small">{err}</p>}
        <button className="button block" disabled={busy}>{busy ? "Saving..." : event ? "Save" : "Create event"}</button>
      </form>
      <button className="link center" onClick={onBack}>Back</button>
    </Modal>
  );
}
