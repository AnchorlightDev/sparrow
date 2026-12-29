// The Aviary: look after every nest on this Sparrow from one place.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatMessage, SystemList } from "@sparrow/shared";
import { APP_ROLE_LABEL, STARTER_WORDS, SWEAR_WORDS, TRACKING_SITES, appRank, stickerLabel } from "@sparrow/shared";
import {
  aviary, fileHref, type AviaryLogEntry, type AviaryNest, type AviaryNestDetail, type AviaryOverview, type AviaryPerson, type AviaryReport, type BlockedWord
} from "./api";
import { ACTIONS, Modal, WarningList, errorText } from "./Panels";
import { StickerView } from "./customEmoji";
import { AppPicture } from "./Apps";
import { whenText } from "./Events";
import { Avatar, IconBack, NestMark, Spark, sizeOf, whenOf } from "./ui";

type Tab = "overview" | "reports" | "nests" | "people" | "words" | "log" | "settings";
const TABS: [Tab, string][] = [["overview", "Overview"], ["reports", "Reports"], ["nests", "Nests"], ["people", "People"], ["words", "System list"], ["log", "Log"], ["settings", "Settings"]];

// One dialog for anything that needs a reason, a number or a second thought.
export interface Question { title: string; body: ReactNode; label?: string; kind?: "text" | "minutes" | "months"; match?: string; button: string; danger?: boolean; run: (value: string) => Promise<unknown>; done: string; }
export function Ask({ q, onDone, onClose }: { q: Question; onDone: (text: string) => void; onClose: () => void }) {
  const [value, setValue] = useState(q.kind === "minutes" ? "60" : q.kind === "months" ? "1" : "");
  const number = q.kind === "minutes" || q.kind === "months";
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = !q.label || (q.match !== undefined ? value === q.match : number ? Number(value) >= 1 : !!value.trim());
  async function go() {
    if (!ready || busy) return;
    setBusy(true); setErr("");
    try { await q.run(value); onDone(q.done); } catch (e) { setErr(errorText(e, "That did not work")); setBusy(false); }
  }
  return (
    <Modal title={q.title} onClose={onClose}>
      <div className="ask-body">{q.body}</div>
      {q.label && <label className="field"><span>{q.label}</span><input className="input" autoFocus type={number ? "number" : "text"} min={1} value={value} maxLength={300} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} /></label>}
      {err && <p className="error small">{err}</p>}
      <button className={q.danger ? "button block danger" : "button block"} autoFocus={!q.label} disabled={!ready || busy} onClick={() => void go()}>{q.button}</button>
      <button className="link center" onClick={onClose}>Cancel</button>
    </Modal>
  );
}

// A list that loads a page at a time. Changing `deps` or `stamp` starts again.
function usePages<T>(load: (page: number) => Promise<{ rows: T[]; more: boolean }>, deps: unknown[]) {
  const [state, setState] = useState<{ rows: T[] | null; more: boolean; err: string }>({ rows: null, more: false, err: "" });
  const run = useRef(0), page = useRef(0);
  async function get(n: number) {
    const mine = ++run.current;
    try {
      const got = await load(n);
      if (mine !== run.current) return;
      page.current = n;
      setState((s) => ({ rows: n ? [...(s.rows ?? []), ...got.rows] : got.rows, more: got.more, err: "" }));
    } catch (e) { if (mine === run.current) setState((s) => ({ ...s, err: errorText(e, "Could not load this") })); }
  }
  useEffect(() => { void get(0); return () => { run.current++; }; }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, next: () => get(page.current + 1) };
}
function Pages<T>({ list, empty, children }: { list: { rows: T[] | null; more: boolean; err: string; next: () => void }; empty: string; children: (rows: T[]) => ReactNode }) {
  if (list.err) return <p className="error">{list.err}</p>;
  if (!list.rows) return <p className="muted">Loading...</p>;
  if (!list.rows.length) return <p className="muted">{empty}</p>;
  return <>{children(list.rows)}{list.more && <button className="ghost more" onClick={list.next}>Show more</button>}</>;
}
function Search({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => { const t = setTimeout(() => onChange(text), 250); return () => clearTimeout(t); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return <label className="field aviary-search"><span>{label}</span><input className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} /></label>;
}
const handle = (p: { username: string | null; displayName: string }) => (p.username ? `@${p.username}` : p.displayName);

export function Aviary({ token, me, onReports, onMenu, onClose }: { token: string; me: { id: string; appRole: string }; onReports: (n: number) => void; onMenu: () => void; onClose: () => void }) {
  const keeper = me.appRole === "keeper";
  const [tab, setTab] = useState<Tab>("overview");
  const [nestId, setNestId] = useState("");
  const [reading, setReading] = useState<{ id: string; name: string; around?: string } | null>(null);
  const [q, setQ] = useState<Question | null>(null);
  const [note, setNote] = useState("");
  const [stamp, setStamp] = useState(0);
  const [open, setOpen] = useState(0);
  const api = aviary(token);
  const go = (t: Tab) => { setTab(t); setNestId(""); setNote(""); };
  const changed = (text: string) => { setQ(null); setNote(text); setStamp((n) => n + 1); };
  useEffect(() => { void api.overview().then((o) => { setOpen(o.totals.reports); onReports(o.totals.reports); }, () => {}); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  const suspend = (p: { id: string; displayName: string; username: string | null }): Question => ({
    title: `Suspend ${p.displayName}?`, body: <p>They will be signed out and locked out of every nest until someone restores the account. Their messages stay where they are. If they pay for Songbird, it will not renew.</p>,
    label: "Reason, for the Aviary log", button: "Suspend account", danger: true, run: (v) => api.suspend(p.id, v), done: `${handle(p)} is suspended.`
  });
  const warn = (p: { id: string; displayName: string; username: string | null }): Question => ({
    title: `Warn ${p.displayName}?`, body: <p>They will see your reason as soon as they open Sparrow, and have to say they have read it. They are not told who sent it.</p>,
    label: "Reason, shown to them", button: "Send warning", run: (v) => api.warn(p.id, v), done: `${handle(p)} has been warned.`
  });
  const props = { api, keeper, me, stamp, ask: setQ, changed, suspend, warn, openNest: (id: string) => { setTab("nests"); setNestId(id); setNote(""); }, read: setReading };

  return (
    <main className="main aviary">
      <header className="aviary-head">
        <button className="nav-toggle" aria-label="Your nests and channels" onClick={onMenu}><IconBack /></button>
        <div><h2>The Aviary</h2><p className="muted small">Every nest on this Sparrow. You are a {APP_ROLE_LABEL[keeper ? "keeper" : "warden"].toLowerCase()}.</p></div>
        <button className="ghost" onClick={onClose}>Back to my nests</button>
      </header>
      <nav className="aviary-tabs" aria-label="Aviary sections">
        {TABS.map(([id, label]) => <button key={id} className={tab === id ? "active" : ""} aria-current={tab === id || undefined} onClick={() => go(id)}>{label}{id === "reports" && open > 0 && <span className="badge">{open}</span>}</button>)}
      </nav>
      <div className="aviary-body">
        {note && <p className="aviary-note" role="status">{note}</p>}
        {tab === "overview" && <Overview {...props} go={go} />}
        {tab === "reports" && <Reports {...props} />}
        {tab === "nests" && (nestId ? <NestView key={nestId} id={nestId} {...props} back={() => { setNestId(""); }} /> : <Nests {...props} />)}
        {tab === "people" && <People {...props} />}
        {tab === "words" && <SystemLists {...props} />}
        {tab === "log" && <Log {...props} />}
        {tab === "settings" && <Settings {...props} />}
      </div>
      {reading && <Reader api={api} channel={reading} stamp={stamp} ask={setQ} onClose={() => setReading(null)} />}
      {q && <Ask q={q} onDone={changed} onClose={() => setQ(null)} />}
    </main>
  );
}

interface Shared {
  api: ReturnType<typeof aviary>; keeper: boolean; me: { id: string; appRole: string }; stamp: number;
  ask: (q: Question) => void; changed: (text: string) => void; suspend: (p: { id: string; displayName: string; username: string | null }) => Question;
  warn: Shared["suspend"]; openNest: (id: string) => void; read: (c: { id: string; name: string; around?: string }) => void;
}

function Overview({ api, stamp, go }: Shared & { go: (t: Tab) => void }) {
  const [data, setData] = useState<AviaryOverview | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.overview().then(setData, (e) => setErr(errorText(e, "Could not load this"))); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <p className="error">{err}</p>;
  if (!data) return <p className="muted">Loading...</p>;
  const t = data.totals;
  return (
    <>
      <dl className="aviary-facts">
        <div className={t.reports ? "wants" : ""}><dt>Open reports</dt><dd>{t.reports}</dd>{t.reports > 0 && <button className="link small" onClick={() => go("reports")}>Go through them</button>}</div>
        <div><dt>Nests</dt><dd>{t.nests}</dd>{t.closed > 0 && <span className="muted small">{t.closed} closed</span>}</div>
        <div><dt>People</dt><dd>{t.people}</dd>{t.suspended > 0 && <span className="muted small">{t.suspended} suspended</span>}</div>
        <div><dt>Messages</dt><dd>{t.messages.toLocaleString()}</dd></div>
      </dl>
      <h3>Messages, last 14 days</h3><Spark data={data.messagesPerDay} />
      <h3>New accounts, last 14 days</h3><Spark data={data.joinsPerDay} />
    </>
  );
}

function Reports({ api, stamp, me, ask, changed, suspend, warn, openNest, read }: Shared) {
  const [resolved, setResolved] = useState(false);
  const list = usePages<AviaryReport>((p) => api.reports(resolved, p), [resolved, stamp]);
  return (
    <>
      <div className="aviary-tools"><div className="seg"><button className={resolved ? "" : "active"} onClick={() => setResolved(false)}>Open</button><button className={resolved ? "active" : ""} onClick={() => setResolved(true)}>Handled</button></div></div>
      <Pages list={list} empty={resolved ? "No reports have been handled yet." : "No open reports. All quiet in every nest."}>{(rows) => (
        <ul className="aviary-list">{rows.map((r) => (
          <li key={r.id} className="report">
            <div className="grow">
              <p><strong>{r.reportedName ?? "Someone"}</strong> <span className="muted">in {r.nestId ? <button className="link" onClick={() => openNest(r.nestId!)}>{r.nestName}</button> : "a deleted nest"}{r.channelName && ` #${r.channelName}`}</span></p>
              {r.content !== null && <p className="quote">{r.content || "(no text)"}{r.removed && <span className="muted small"> Removed since</span>}</p>}
              <p>{r.reason}</p>
              <p className="muted small">Reported by {r.reporterName ?? "a former member"}, {whenOf(r.createdAt)}{r.handledAt && `. Handled by ${r.handledBy ?? "a former member"}, ${whenOf(r.handledAt)}`}</p>
            </div>
            <div className="acts">
              {r.messageId && r.channelId && !r.removed && <button className="ghost" onClick={() => read({ id: r.channelId!, name: r.channelName ?? "", around: r.messageId! })}>See it in place</button>}
              {r.messageId && !r.removed && <button className="ghost" onClick={() => ask({ title: "Remove this message?", body: <p>It disappears for everyone in the nest.</p>, button: "Remove message", danger: true, run: () => api.removeMessage(r.messageId!), done: "Message removed." })}>Remove message</button>}
              {r.reportedUserId && r.reportedUserId !== me.id && !r.reportedSuspended && <button className="ghost" onClick={() => ask(warn({ id: r.reportedUserId!, displayName: r.reportedName ?? "this person", username: null }))}>Warn</button>}
              {r.reportedUserId && r.reportedUserId !== me.id && !r.reportedSuspended && <button className="ghost" onClick={() => ask(suspend({ id: r.reportedUserId!, displayName: r.reportedName ?? "this person", username: null }))}>Suspend</button>}
              {!resolved && <button className="button sm" onClick={() => void api.resolve(r.id).then(() => changed("Report handled."), (e) => changed(errorText(e, "Could not save that")))}>Mark handled</button>}
            </div>
          </li>
        ))}</ul>
      )}</Pages>
    </>
  );
}

function Nests({ api, stamp, openNest }: Shared) {
  const [find, setFind] = useState("");
  const list = usePages<AviaryNest>((p) => api.nests(find, p), [find, stamp]);
  return (
    <>
      <div className="aviary-tools"><Search value={find} label="Find a nest by name or owner" onChange={setFind} /></div>
      <Pages list={list} empty={find ? "No nest matches that." : "No nests yet."}>{(rows) => (
        <div className="table-wrap"><table className="aviary-table">
          <thead><tr><th>Nest</th><th>Owner</th><th className="num">Flock</th><th className="num">Messages</th><th className="num">Reports</th><th>Last message</th></tr></thead>
          <tbody>{rows.map((n) => (
            <tr key={n.id} className={n.closedAt ? "dim" : ""}>
              <td><button className="nest-link" onClick={() => openNest(n.id)}><NestMark name={n.name} url={n.iconUrl} size={28} /><span>{n.name}</span>{n.home && <span className="note">home</span>}{n.closedAt && <span className="note bad">closed</span>}</button></td>
              <td>{n.ownerName ?? <span className="muted">nobody</span>}</td><td className="num">{n.members}</td><td className="num">{n.messages.toLocaleString()}</td>
              <td className={n.reports ? "num bad" : "num"}>{n.reports}</td><td className="muted">{n.lastMessageAt ? new Date(n.lastMessageAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "never"}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}</Pages>
    </>
  );
}

function NestView({ id, api, keeper, me, stamp, ask, suspend, read, back }: Shared & { id: string; back: () => void }) {
  const [data, setData] = useState<AviaryNestDetail | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.nest(id).then(setData, (e) => { if (data) back(); else setErr(errorText(e, "Could not load this nest")); }); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <><p className="error">{err}</p><button className="link" onClick={back}>All nests</button></>;
  if (!data) return <p className="muted">Loading...</p>;
  const { nest: n, channels, members, emojis, events, apps } = data;
  const act = (m: AviaryNestDetail["members"][number], action: "ban" | "unban" | "remove", title: string, text: string, button: string, done: string) => ask({ title, body: <p>{text}</p>, button, danger: action !== "unban", run: () => api.member(n.id, m.id, action), done });
  return (
    <>
      <button className="link" onClick={back}>&lsaquo; All nests</button>
      <div className="nest-top">
        <NestMark name={n.name} url={n.iconUrl} size={56} />
        <div className="grow"><h3>{n.name}</h3><p className="muted small">Owned by {n.ownerName ?? "nobody"}{n.ownerUsername && ` (@${n.ownerUsername})`}. Started {whenOf(n.createdAt)}.</p>{n.description && <p>{n.description}</p>}{n.inviteMessage && <p className="small">On its invites: {n.inviteMessage}</p>}{n.bannerUrl && <img className="banner-preview" src={fileHref(n.bannerUrl)} alt="The nest's banner" />}{(n.iconUrl || n.bannerUrl) && <button className="link small" onClick={() => ask({ title: `Remove the pictures of ${n.name}?`, body: <p>The nest goes back to showing its initials, with no banner.</p>, button: "Remove pictures", danger: true, run: () => api.clearNestPicture(n.id), done: "Pictures removed." })}>Remove pictures</button>}</div>
        {!n.home && <div className="acts">
          {n.closedAt ? <button className="button sm" onClick={() => ask({ title: `Reopen ${n.name}?`, body: <p>Its members can use it again straight away.</p>, button: "Reopen nest", run: () => api.reopen(n.id), done: `${n.name} is open again.` })}>Reopen</button>
            : <button className="ghost" onClick={() => ask({ title: `Close ${n.name}?`, body: <p>Nobody in the nest can read or post until it is reopened. Nothing is deleted.</p>, label: "Reason, shown to its members", button: "Close nest", danger: true, run: (v) => api.close(n.id, v), done: `${n.name} is closed.` })}>Close nest</button>}
          {keeper && <button className="ghost bad" onClick={() => ask({ title: `Delete ${n.name}?`, body: <p>Every channel, message and file in it goes for good. Closing it is enough in most cases. Type <strong>{n.name}</strong> to confirm.</p>, label: "Name of the nest", match: n.name, button: "Delete for good", danger: true, run: async (v) => { await api.deleteNest(n.id, v); }, done: `${n.name} was deleted.` })}>Delete</button>}
        </div>}
      </div>
      {n.closedAt && <p className="aviary-note bad">Closed {whenOf(n.closedAt)}: {n.closedReason}</p>}
      <h3>Channels</h3>
      <p className="muted small">Opening a channel here is written to the Aviary log.</p>
      <ul className="aviary-list tight">{channels.map((c) => (
        <li key={c.id}><span className="grow">{c.kind === "thread" ? "Thread: " : "#"}{c.name}{c.visibility !== "public" && <span className="note">{c.visibility === "staff" ? "staff only" : "some roles only"}</span>}</span><span className="muted small">{c.messages} messages</span><button className="ghost" onClick={() => read({ id: c.id, name: c.name })}>Read</button></li>
      ))}</ul>
      {events.length > 0 && <>
        <h3>Events</h3>
        <ul className="aviary-list tight">{events.map((e) => (
          <li key={e.id}><div className="grow"><strong>{e.title}</strong> <span className="muted small">{whenText(e.startsAt, e.endsAt)}{e.createdBy && `, by ${e.createdBy}`}{e.cancelled && ", cancelled"}</span>{e.place && <p className="small">{e.place}</p>}{e.description && <p className="muted small">{e.description}</p>}</div>
            <button className="ghost" onClick={() => ask({ title: `Remove ${e.title}?`, body: <p>It disappears for everyone in the nest, along with its replies.</p>, button: "Remove event", danger: true, run: () => api.removeEvent(e.id), done: "Event removed." })}>Remove</button></li>
        ))}</ul>
      </>}
      {apps.length > 0 && <>
        <h3>Apps</h3>
        <ul className="emoji-list">{apps.map((a) => (
          <li key={a.id}><AppPicture url={a.pictureUrl} size={30} /><span className="grow"><strong>{a.name}</strong><span className="muted small">{a.channel ? `Posts in #${a.channel.name}` : "Has no channel"}. Added by {a.addedBy ?? "a former member"}. {a.lastUsedAt ? `Last posted ${whenOf(a.lastUsedAt)}.` : "Has not posted yet."}{a.switchedOff && " Switched off."}</span></span>
            {a.switchedOff ? <button className="ghost" onClick={() => ask({ title: `Switch ${a.name} back on?`, body: <p>It can post in the nest again, with the same link.</p>, button: "Switch on", run: () => api.switchApp(a.id, true), done: `${a.name} is on again.` })}>Switch on</button>
              : <button className="ghost" onClick={() => ask({ title: `Switch ${a.name} off?`, body: <p>It cannot post until someone in the Aviary switches it back on. The nest's staff can see that it is off.</p>, button: "Switch off", danger: true, run: () => api.switchApp(a.id, false), done: `${a.name} is off.` })}>Switch off</button>}</li>
        ))}</ul>
      </>}
      {emojis.length > 0 && <>
        <h3>Emojis and stickers</h3>
        <ul className="emoji-list">{emojis.map((e) => (
          <li key={e.id}><img className={e.kind === "emoji" ? "emoji-thumb" : "sticker-thumb"} src={fileHref(e.url)} alt="" /><span className="grow"><strong>{e.name}</strong><span className="muted small">{e.kind === "emoji" ? "Emoji" : "Sticker"} added by {e.addedBy ?? "a former member"}</span></span>
            <button className="ghost" onClick={() => ask({ title: `Remove ${e.name}?`, body: <p>Nobody will be able to use it any more, and it disappears from messages.</p>, button: "Remove", danger: true, run: () => api.removeEmoji(e.id), done: `${e.name} was removed.` })}>Remove</button></li>
        ))}</ul>
      </>}
      <h3>Flock</h3>
      <ul className="aviary-list tight">{members.map((m) => {
        const mine = m.id === me.id || appRank(m.appRole) >= appRank(me.appRole), owner = m.id === n.ownerId;
        return (
          <li key={m.id}>
            <Avatar id={m.id} url={m.avatarUrl} size={30} />
            <span className="grow">{m.displayName} {m.username && <span className="muted">@{m.username}</span>}{m.role !== "member" || owner ? <span className="note">{m.roleLabel}</span> : null}{m.banned && <span className="note bad">banned here</span>}{m.suspended && <span className="note bad">suspended</span>}</span>
            <span className="acts">
              {keeper && !owner && !m.banned && !m.suspended && <button className="link small" onClick={() => ask({ title: `Make ${m.displayName} the owner?`, body: <p>{n.ownerName ?? "The current owner"} stays on as an admin of {n.name}.</p>, button: "Make owner", run: () => api.giveNest(n.id, m.id), done: `${m.displayName} now owns ${n.name}.` })}>Make owner</button>}
              {!mine && !owner && !m.banned && <button className="link small" onClick={() => act(m, "remove", `Remove ${m.displayName}?`, `They can come back to ${n.name} with a new invite.`, "Remove", `${m.displayName} was removed.`)}>Remove</button>}
              {!mine && !owner && (m.banned
                ? <button className="link small" onClick={() => act(m, "unban", `Lift the ban on ${m.displayName}?`, `They can use ${n.name} again.`, "Lift ban", `${m.displayName} is no longer banned.`)}>Unban</button>
                : <button className="link small danger" onClick={() => act(m, "ban", `Ban ${m.displayName} from ${n.name}?`, "Only from this nest. To lock them out of every nest, suspend the account instead.", "Ban from this nest", `${m.displayName} is banned from ${n.name}.`)}>Ban</button>)}
              {!mine && !m.suspended && <button className="link small danger" onClick={() => ask(suspend(m))}>Suspend</button>}
            </span>
          </li>
        );
      })}</ul>
    </>
  );
}

function People({ api, keeper, me, stamp, ask, changed, suspend, warn, openNest }: Shared) {
  const [find, setFind] = useState("");
  const [show, setShow] = useState<"" | "suspended" | "staff">("");
  const [nests, setNests] = useState<{ id: string; list: { id: string; name: string; role: string; banned: boolean }[] } | null>(null);
  const [warned, setWarned] = useState("");
  const list = usePages<AviaryPerson>((p) => api.people(find, show, p), [find, show, stamp]);
  const role = (p: AviaryPerson, next: "member" | "warden" | "keeper") => ask({
    title: next === "member" ? `Take ${p.displayName} off the Aviary?` : `Make ${p.displayName} a ${next}?`,
    body: <p>{next === "keeper" ? "Keepers can do everything here: delete nests, see email addresses, and choose other keepers and wardens." : next === "warden" ? "Wardens can read any channel, handle reports, remove messages, close nests and suspend people." : "They keep their account and their nests, but lose access to the Aviary at once."}</p>,
    button: next === "member" ? "Take off the Aviary" : `Make ${next}`, danger: next === "member", run: () => api.setRole(p.id, next), done: `${handle(p)} is now ${next === "member" ? "an ordinary member" : `a ${next}`}.`
  });
  return (
    <>
      <div className="aviary-tools">
        <Search value={find} label={keeper ? "Find by name, username or email" : "Find by name or username"} onChange={setFind} />
        <div className="seg">{([["", "Everyone"], ["staff", "Aviary staff"], ["suspended", "Suspended"]] as const).map(([k, label]) => <button key={k} className={show === k ? "active" : ""} onClick={() => setShow(k)}>{label}</button>)}</div>
      </div>
      <Pages list={list} empty={find ? "Nobody matches that." : "Nobody here."}>{(rows) => (
        <ul className="aviary-list">{rows.map((p) => {
          const above = p.id === me.id || appRank(p.appRole) >= appRank(me.appRole);
          const muted = !!p.mutedUntil && new Date(p.mutedUntil) > new Date();
          return (
            <li key={p.id}>
              <Avatar id={p.id} url={p.avatarUrl} size={36} />
              <div className="grow">
                <p><strong>{p.displayName}</strong> {p.username && <span className="muted">@{p.username}</span>}{p.appRole !== "member" && <span className="note">{p.appRole}</span>}{p.premiumUntil && <span className="note">{p.subscribed ? "premium, paying" : "premium"}</span>}{p.suspended && <span className="note bad">suspended</span>}{muted && <span className="note bad">muted until {whenOf(p.mutedUntil!)}</span>}</p>
                <p className="muted small">{p.email && `${p.email}. `}Joined {whenOf(p.createdAt)}. <button className="link" onClick={() => (nests?.id === p.id ? setNests(null) : void api.personNests(p.id).then((l) => setNests({ id: p.id, list: l })))}>{p.nests} {p.nests === 1 ? "nest" : "nests"}</button>.{p.reports > 0 && ` Reported ${p.reports} ${p.reports === 1 ? "time" : "times"}.`}{p.warnings > 0 && <> <button className="link" aria-expanded={warned === p.id} onClick={() => setWarned(warned === p.id ? "" : p.id)}>{p.warnings} {p.warnings === 1 ? "warning" : "warnings"}</button>.</>}</p>
                {warned === p.id && <WarningList key={stamp} load={() => api.warnings(p.id)} withdraw={above ? undefined : (w) => api.withdraw(p.id, w)} onChanged={() => changed("Warning withdrawn.")} />}
                {nests?.id === p.id && <ul className="nest-chips">{nests.list.map((n) => <li key={n.id}><button className="ghost" onClick={() => openNest(n.id)}>{n.name}{n.role !== "member" && `, ${n.role}`}{n.banned && ", banned"}</button></li>)}{!nests.list.length && <li className="muted small">Not in any nest.</li>}</ul>}
              </div>
              <div className="acts">
                {keeper && p.id !== me.id && !p.suspended && <select className="input role-select" aria-label={`Aviary role for ${p.displayName}`} value={p.appRole} onChange={(e) => role(p, e.target.value as "member")}><option value="member">Member</option><option value="warden">Warden</option><option value="keeper">Keeper</option></select>}
                {keeper && !p.suspended && <button className="ghost" onClick={() => ask({
                  title: `Give ${p.displayName} Songbird?`, label: "For how many months", kind: "months", button: "Give Songbird",
                  body: <p>{p.premiumUntil ? `They have it until ${new Date(p.premiumUntil).toLocaleDateString()}. ${p.subscribed ? "They also pay for it, and this does not change their payments." : "This adds more time."}` : "While it lasts they can own up to 10 nests, upload up to 50 emojis and 50 stickers, and put a banner on their profile."}</p>,
                  run: (v) => api.premium(p.id, Number(v)), done: `${handle(p)} has Songbird.`
                })}>Give Songbird</button>}
                {keeper && p.given && <button className="ghost" onClick={() => ask({
                  title: `End ${p.displayName}'s Songbird?`, body: <p>{p.subscribed ? "This ends the time you gave them. They also pay for Songbird, so they keep it. To cancel or refund a payment, use Stripe." : "It stops now and their banner is hidden."}</p>, danger: true, button: "End Songbird",
                  run: () => api.premium(p.id, 0), done: `${handle(p)} ${p.subscribed ? "only has the Songbird they pay for" : "no longer has Songbird"}.`
                })}>End Songbird</button>}
                {!above && (p.avatarUrl || p.bannerUrl) && <button className="ghost" onClick={() => ask({
                  title: `Remove ${p.displayName}'s pictures?`, danger: true, button: "Remove pictures",
                  body: <>{p.bannerUrl && <img className="banner-preview" src={fileHref(p.bannerUrl)} alt="Their banner" />}{p.avatarUrl && <Avatar id={p.id} url={p.avatarUrl} size={64} />}<p>Their profile picture and banner are deleted for good. They can add new ones unless you mute them.</p></>,
                  run: () => api.clearPictures(p.id), done: `${handle(p)} has no pictures now.`
                })}>Pictures</button>}
                {!above && !p.suspended && <button className="ghost" onClick={() => ask(warn(p))}>Warn</button>}
                {!above && !p.suspended && (muted
                  ? <button className="ghost" onClick={() => ask({ title: `Unmute ${p.displayName}?`, body: <p>They can post again in every nest that has not muted them itself.</p>, button: "Unmute", run: () => api.mute(p.id, 0), done: `${handle(p)} can post again.` })}>Unmute</button>
                  : <button className="ghost" onClick={() => ask({ title: `Mute ${p.displayName} everywhere?`, body: <p>They can still read, but cannot post in any nest.</p>, label: "For how many minutes", kind: "minutes", button: "Mute", run: (v) => api.mute(p.id, Math.floor(Number(v))), done: `${handle(p)} is muted in every nest.` })}>Mute</button>)}
                {!above && (p.suspended
                  ? <button className="button sm" onClick={() => ask({ title: `Restore ${p.displayName}?`, body: <p>They can sign in again. Bans in single nests still stand.</p>, button: "Restore account", run: () => api.restore(p.id), done: `${handle(p)} can sign in again.` })}>Restore</button>
                  : <button className="ghost bad" onClick={() => ask(suspend(p))}>Suspend</button>)}
              </div>
            </li>
          );
        })}</ul>
      )}</Pages>
    </>
  );
}

const BUILT_IN: [string, string, string[]][] = [
  ["Slurs and abuse", "words", STARTER_WORDS], ["Swearing", "words", SWEAR_WORDS], ["Sites that track people", "sites", TRACKING_SITES]
];

function SystemLists({ api, stamp, changed }: Shared) {
  const [data, setData] = useState<{ words: BlockedWord[]; list: SystemList } | null>(null);
  const [word, setWord] = useState("");
  const [site, setSite] = useState("");
  const [err, setErr] = useState("");
  const fail = (e: unknown) => setErr(errorText(e, "That did not work"));
  const run = (work: Promise<unknown>, done: string) => void work.then(() => { setErr(""); changed(done); }, fail);
  useEffect(() => { api.words().then(setData, fail); }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const addWord = () => { if (word.trim()) run(api.addWord(word).then(() => setWord("")), "Word blocked in every nest."); };
  const addSite = () => { if (site.trim()) run(api.addSite(site).then(() => setSite("")), "Site blocked in every nest."); };
  return (
    <div className="narrow system-list">
      <p className="muted">These apply to everyone in every nest, even where a nest has its own filters off. Each nest can add more on top.</p>
      {err && <p className="error small">{err}</p>}
      <h3>Words</h3>
      <div className="field"><label htmlFor="sp-aviary-word">Word to block</label><div className="inline"><input id="sp-aviary-word" className="input" value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addWord(); }} /><button className="button" onClick={addWord}>Block</button></div></div>
      {data && (data.words.length ? <ul className="aviary-list tight">{data.words.map((w) => <li key={w.id}><span className="grow">{w.word}</span><button className="link small danger" onClick={() => run(api.removeWord(w.id), "Word allowed again.")}>Remove</button></li>)}</ul> : <p className="muted small">No words added yet.</p>)}
      <h3>Sites</h3>
      <div className="field"><label htmlFor="sp-aviary-site">Site to block</label><div className="inline"><input id="sp-aviary-site" className="input" inputMode="url" autoCapitalize="none" value={site} onChange={(e) => setSite(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addSite(); }} /><button className="button" onClick={addSite}>Block</button></div></div>
      {data && (data.list.sites.length ? <ul className="aviary-list tight">{data.list.sites.map((s) => <li key={s}><span className="grow">{s}</span><button className="link small danger" onClick={() => run(api.removeSite(s), "Site allowed again.")}>Remove</button></li>)}</ul> : <p className="muted small">No sites added yet.</p>)}
      <h3>Built-in lists</h3>
      <p className="muted small">These come with Sparrow, and each nest can switch them off. Untick anything that should be allowed everywhere. The first two contain offensive words.</p>
      {data && BUILT_IN.map(([name, kind, entries]) => {
        const off = entries.filter((x) => data.list.allowed.includes(x)).length;
        return (
          <details key={name}><summary>{name}<span className="muted small">{entries.length - off} {kind} blocked{off ? `, ${off} allowed` : ""}</span></summary>
            <ul className="built-in">{entries.map((x) => <li key={x}><label><input type="checkbox" checked={!data.list.allowed.includes(x)} onChange={(e) => run(api.setBuiltIn(x, e.target.checked), e.target.checked ? `"${x}" is blocked again.` : `"${x}" is allowed everywhere.`)} />{x}</label></li>)}</ul>
          </details>
        );
      })}
    </div>
  );
}

function Log({ api, stamp }: Shared) {
  const list = usePages<AviaryLogEntry>((p) => api.log(p), [stamp]);
  return (
    <>
      <p className="muted">Everything keepers and wardens do here, including which channels they open.</p>
      <Pages list={list} empty="Nothing has been done from the Aviary yet.">{(rows) => (
        <ul className="audit-list">{rows.map((r) => <li key={r.id}><span><strong>{r.actorName}</strong> {ACTIONS[r.action] ?? r.action} {r.target}{r.nestName && r.target !== r.nestName && <span className="muted"> in {r.nestName}</span>}{r.detail && <span className="muted"> ({r.detail})</span>}</span><time className="muted small">{whenOf(r.createdAt)}</time></li>)}</ul>
      )}</Pages>
    </>
  );
}

function Settings({ api, keeper, changed }: Shared) {
  const [value, setValue] = useState<"staff" | "everyone" | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.settings().then((s) => setValue(s.nestCreation), (e) => setErr(errorText(e, "Could not load settings"))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (next: "staff" | "everyone") => void api.saveSettings(next).then(() => { setValue(next); setErr(""); changed("Settings saved."); }, (e) => setErr(errorText(e, "Could not save")));
  return (
    <fieldset className="narrow choices" disabled={!keeper || !value}>
      <legend>Who can start a nest</legend>
      <label><input type="radio" name="creation" checked={value === "staff"} onChange={() => save("staff")} /><span>Only keepers and wardens<span className="muted small">You set up each nest, then hand it over to its owner.</span></span></label>
      <label><input type="radio" name="creation" checked={value === "everyone"} onChange={() => save("everyone")} /><span>Anyone with a verified email<span className="muted small">One nest each for free, up to 10 with Songbird. You can see and moderate all of them here.</span></span></label>
      {!keeper && <p className="muted small">Only keepers can change this.</p>}
      {err && <p className="error small">{err}</p>}
    </fieldset>
  );
}

// ---------- reading a channel ----------
function Reader({ api, channel, stamp, ask, onClose }: { api: Shared["api"]; channel: { id: string; name: string; around?: string }; stamp: number; ask: Shared["ask"]; onClose: () => void }) {
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null);
  const [older, setOlder] = useState(false);
  const [err, setErr] = useState("");
  const [gone, setGone] = useState<string[]>([]);
  const spot = useRef<HTMLLIElement>(null);
  const removing = useRef("");
  const fail = (e: unknown) => setErr(errorText(e, "Could not open this channel"));
  useEffect(() => { api.read(channel.id, channel.around ? { around: channel.around } : {}).then((p) => { setMsgs(p.messages); setOlder(p.hasMore); }, fail); }, [channel.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { spot.current?.scrollIntoView({ block: "center" }); }, [msgs === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (removing.current) { setGone((g) => [...g, removing.current]); removing.current = ""; } }, [stamp]);
  return (
    <Modal title={`#${channel.name}`} className="reader" onClose={onClose}>
      {err && <p className="error small">{err}</p>}
      {!msgs && !err && <p className="muted">Loading...</p>}
      {older && msgs?.[0] && <button className="ghost more" onClick={() => void api.read(channel.id, { before: msgs[0]!.id }).then((p) => { setMsgs((m) => [...p.messages, ...(m ?? [])]); setOlder(p.hasMore); }, fail)}>Show older messages</button>}
      {msgs && !msgs.length && <p className="muted">Nothing has been said here.</p>}
      <ul className="reader-list">{msgs?.map((m, i) => {
        const last = i === msgs.length - 1, removed = gone.includes(m.id);
        return (
          <li key={m.id} ref={channel.around ? (m.id === channel.around ? spot : undefined) : last ? spot : undefined} className={m.id === channel.around ? "hit" : ""}>
            <div className="reader-head"><strong>{m.authorName}</strong><time className="muted small">{whenOf(m.createdAt)}{m.editedAt && ", edited"}</time>
              {!m.system && !removed && <button className="link small danger" onClick={() => ask({ title: "Remove this message?", body: <p className="quote">{m.content || stickerLabel(m.sticker?.name) || "(a file)"}</p>, button: "Remove message", danger: true, run: async () => { await api.removeMessage(m.id); removing.current = m.id; }, done: "Message removed." })}>Remove</button>}</div>
            {removed ? <p className="muted">Removed</p> : <p className="reader-text">{m.content}</p>}
            {!removed && m.poll && <ul className="reader-poll">{m.poll.options.map((o) => <li key={o.text}>{o.text} <span className="muted small">{o.userIds.length === 1 ? "1 vote" : `${o.userIds.length} votes`}</span></li>)}</ul>}
            {!removed && m.sticker && <StickerView sticker={m.sticker} />}
            {!removed && m.attachments?.map((a) => <a key={a.id} className="msg-link" href={fileHref(a.url)} target="_blank" rel="noopener noreferrer">{a.filename} ({sizeOf(a.size)})</a>)}
          </li>
        );
      })}</ul>
      <button className="link center" onClick={onClose}>Close</button>
    </Modal>
  );
}
