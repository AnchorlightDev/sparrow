import { errorText } from "./text";
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode, useId } from "react";
import { AUTOMOD_MUTES, MAX_SITES, cleanSite, plainText, type AutoMod, type PresenceEntry, type PresenceStatus } from "@sparrow/shared";
import { adminAudit, endOtherSignIns, endSignIn, listBlocks, type BlockedPerson, listSignIns, getAutoMod, getRoles, saveAutoMod, channelPins, deleteChannel, searchMessages, updateChannel, type AuditEntry, type Channel, type PinnedMessage, type Role, type RosterMember, type SearchResult, type SignIn, type PendingWarning, type Warning } from "./api";
import { CategoryPicker } from "./Channels";
import { Avatar, SongbirdMark, STATUS_LABEL, roleStyle, whenOf } from "./ui";

export { errorText };

// True inside Nest settings, where a window's contents are shown as one of its sections instead.
export const Embedded = createContext(false);

export function Modal({ title, onClose, children, className = "" }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  const embedded = useContext(Embedded);
  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, embedded]);
  if (embedded) return <section className={`pane ${className}`} aria-label={title}><h3 className="modal-title">{title}</h3>{children}</section>;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal ${className}`} role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">{title}</h3>
        {children}
      </div>
    </div>
  );
}

// ---------- members ----------
export function MemberPanel({ roster, online, blocked, onProfile, onMenu, onClose }: {
  roster: RosterMember[]; online: PresenceEntry[]; blocked: string[]; onProfile: (id: string) => void; onMenu: (e: MouseEvent, id: string, name: string) => void; onClose: () => void;
}) {
  const here = new Map(online.map((o) => [o.userId, o]));
  const groups = new Map<string, RosterMember[]>();
  const add = (label: string, m: RosterMember) => groups.set(label, [...(groups.get(label) ?? []), m]);
  const onlineMembers = roster.filter((m) => here.has(m.id)).sort((a, b) => b.rank - a.rank || a.displayName.localeCompare(b.displayName));
  for (const m of onlineMembers) add(m.rank > 0 ? m.roleLabel : "Online", m);
  for (const m of roster) if (!here.has(m.id)) add("Offline", m);
  return (
    <>
      <div className="member-backdrop" onClick={onClose} />
      <aside className="member-panel" aria-label="Members">
        {[...groups].map(([label, list]) => (
          <section key={label} className={label === "Offline" ? "offline" : ""}>
            <h4 className="section-label"><span>{label} ({list.length})</span></h4>
            {list.map((m) => {
              const p = here.get(m.id);
              return (
                <button key={m.id} className={blocked.includes(m.id) ? "member-row is-blocked" : "member-row"} onClick={() => onProfile(m.id)} onContextMenu={(e) => onMenu(e, m.id, m.displayName)}>
                  <Avatar id={m.id} url={m.avatarUrl} size={32} status={p?.status ?? "offline"} />
                  <span className="member-text">
                    <span className="member-top"><span className="member-name" style={roleStyle(m.roleColor)}>{m.displayName}</span>{m.songbird && <SongbirdMark />}</span>
                    {blocked.includes(m.id) ? <span className="member-status blocked">Blocked</span> : p?.customStatus && <span className="member-status">{p.customStatus}</span>}
                  </span>
                </button>
              );
            })}
          </section>
        ))}
      </aside>
    </>
  );
}

export function StatusPicker({ status, custom, onSave, onClose }: { status: PresenceStatus; custom: string | null; onSave: (s: PresenceStatus, custom: string | null) => void; onClose: () => void }) {
  const [text, setText] = useState(custom ?? "");
  const notes: Partial<Record<PresenceStatus, string>> = { dnd: "Mutes desktop notifications", invisible: "You appear offline" };
  return (
    <>
      <div className="pop-backdrop" onClick={onClose} />
      <div className="status-pop" role="dialog" aria-label="Set your status">
        {(["online", "idle", "dnd", "invisible"] as const).map((s) => (
          <button key={s} className={s === status ? "status-item active" : "status-item"} onClick={() => { onSave(s, text.trim() || null); onClose(); }}>
            <span className={`status-dot inline ${s}`} /><span>{STATUS_LABEL[s]}</span>{notes[s] && <span className="muted small">{notes[s]}</span>}
          </button>
        ))}
        <div className="field"><label htmlFor="sp-status-note">Status note</label><div className="inline">
          <input id="sp-status-note" className="input" maxLength={80} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { onSave(status, text.trim() || null); onClose(); } if (e.key === "Escape") onClose(); }} />
          <button className="button sm" onClick={() => { onSave(status, text.trim() || null); onClose(); }}>Save</button>
        </div></div>
      </div>
    </>
  );
}

// ---------- channels ----------
// Tick the roles that may do something. Roles with every permission are always allowed.
export function RolePicker({ label, roles, value, onChange }: { label: string; roles: Role[] | null; value: string[]; onChange: (v: string[]) => void }) {
  if (!roles) return <p className="muted small">Loading roles...</p>;
  return (
    <fieldset className="role-picker"><legend>{label}</legend>
      {roles.map((r) => {
        const always = r.permissions.includes("administrator");
        return <label key={r.id}><input type="checkbox" checked={always || value.includes(r.name)} disabled={always} onChange={(e) => onChange(e.target.checked ? [...value, r.name] : value.filter((n) => n !== r.name))} /> {r.label}{always && <span className="muted"> (always)</span>}</label>;
      })}
    </fieldset>
  );
}

export function ChannelSettings({ token, channel, channels, categories, canStaff, onDone, onDeleted, onClose }: {
  token: string; channel: Channel; channels: Channel[]; categories: string[]; canStaff: boolean; onDone: (text: string) => void; onDeleted: () => void; onClose: () => void;
}) {
  const thread = channel.kind === "thread";
  const general = channel.name === "general" && !thread;
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic ?? "");
  const [category, setCategory] = useState(channel.category ?? "");
  const [kind, setKind] = useState(channel.kind);
  const [sees, setSees] = useState(channel.visibility ?? "public");
  const [viewRoles, setViewRoles] = useState(channel.viewRoles ?? []);
  const [limitPosting, setLimitPosting] = useState(!!channel.postRoles);
  const [postRoles, setPostRoles] = useState(channel.postRoles ?? []);
  const [roles, setRoles] = useState<Role[] | null>(null);
  useEffect(() => { if (!thread) getRoles(token).then(setRoles, (e) => setErr(errorText(e, "Could not load roles"))); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [slow, setSlow] = useState(channel.slowMode ?? 0);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => { setBusy(true); setErr(""); try { await work(); } catch (e) { setErr(errorText(e, "Could not save")); setBusy(false); } };

  const siblings = channels.filter((c) => c.kind !== "thread" && (c.category ?? "") === (channel.category ?? ""));
  const index = siblings.findIndex((c) => c.id === channel.id);
  const move = (by: number) => run(async () => {
    const order = [...siblings];
    order.splice(index + by, 0, ...order.splice(index, 1));
    for (const [i, c] of order.entries()) if (c.position !== i) await updateChannel(token, c.id, { position: i });
    setBusy(false);
  });
  const save = () => run(async () => {
    await updateChannel(token, channel.id, { name, topic: topic.trim() || null, slowModeSeconds: slow, ...(thread ? {} : { kind, category: category.trim() || null, ...(general ? {} : { visibility: sees, ...(sees === "roles" ? { viewRoles } : {}) }), postRoles: limitPosting ? postRoles : null }) });
    onDone("Channel updated."); onClose();
  });

  return (
    <Modal title={thread ? "Thread settings" : `#${channel.name} settings`} onClose={onClose}>
      <label className="field"><span>Name</span><input className="input" value={name} disabled={general} maxLength={thread ? 80 : 60} onChange={(e) => setName(e.target.value)} /></label>
      {!thread && <>
        <label className="field"><span>Topic, what this channel is for</span><textarea className="input" rows={2} maxLength={300} value={topic} onChange={(e) => setTopic(e.target.value)} /></label>
        <CategoryPicker categories={categories} value={category} onChange={setCategory} />
        <label className="field"><span>Type</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}><option value="text">Text</option><option value="announcement">Announcement</option></select></label>
      </>}
      <label className="field"><span>Slow mode</span>
        <select className="input" value={slow} onChange={(e) => setSlow(Number(e.target.value))}>
          {[...new Set([0, 5, 10, 30, 60, 300, 900, 3600, 21600, slow])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{s === 0 ? "Off" : s < 60 ? `${s} seconds` : s < 3600 ? `${s / 60} min` : `${s / 3600} h`}</option>)}
        </select>
      </label>
      {!thread && !general && <label className="field"><span>Who can see it</span>
        <select className="input" value={sees} onChange={(e) => setSees(e.target.value)}><option value="public">Everyone in the nest</option>{canStaff && <option value="staff">Staff only</option>}<option value="roles">Only some roles</option></select></label>}
      {sees === "roles" && !thread && !general && <RolePicker label="Roles that can see it" roles={roles} value={viewRoles} onChange={setViewRoles} />}
      {!thread && <label className="field"><span>Who can post</span>
        <select className="input" value={limitPosting ? "roles" : ""} onChange={(e) => setLimitPosting(!!e.target.value)}><option value="">{kind === "announcement" ? "People who can manage messages" : "Everyone who can see it"}</option><option value="roles">Only some roles</option></select></label>}
      {limitPosting && !thread && <RolePicker label="Roles that can post" roles={roles} value={postRoles} onChange={setPostRoles} />}
      {!thread && (sees !== "public" || limitPosting) && <p className="muted small">The same goes for its threads.</p>}
      {!thread && siblings.length > 1 && <div className="order-row"><span className="muted small">Position in the list</span><button className="ghost" disabled={busy || index <= 0} onClick={() => move(-1)}>Move up</button><button className="ghost" disabled={busy || index >= siblings.length - 1} onClick={() => move(1)}>Move down</button></div>}
      {err && <p className="error small">{err}</p>}
      <button className="button block" disabled={busy || !name.trim()} onClick={save}>Save changes</button>
      {!general && (confirm
        ? <div className="confirm-row"><span className="small">Delete {thread ? "this thread" : `#${channel.name}, its threads`} and every message in it? This cannot be undone.</span>
            <button className="button sm danger" disabled={busy} onClick={() => run(async () => { await deleteChannel(token, channel.id); onDeleted(); onClose(); })}>Delete</button><button className="ghost" onClick={() => setConfirm(false)}>Keep</button></div>
        : <button className="link danger center" onClick={() => setConfirm(true)}>Delete {thread ? "thread" : "channel"}</button>)}
    </Modal>
  );
}

export function ThreadDialog({ suggestion, onCreate, onClose }: { suggestion: string; onCreate: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(suggestion);
  const [err, setErr] = useState("");
  const go = async () => { try { await onCreate(name.trim()); onClose(); } catch (e) { setErr(errorText(e, "Could not start the thread")); } };
  return (
    <Modal title="Start a thread" onClose={onClose}>
      <label className="field"><span>Thread name</span><input className="input" autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} /></label>
      {err && <p className="error small">{err}</p>}
      <button className="button block" onClick={go}>Start thread</button>
    </Modal>
  );
}

const channelLabel = (c: Channel, all: Channel[]) => c.kind === "thread" ? `${c.name} (thread in #${all.find((x) => x.id === c.parentId)?.name ?? "channel"})` : `# ${c.name}`;

export function QuickSwitcher({ channels, onPick, onClose }: { channels: Channel[]; onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const s = q.trim().toLowerCase().replace(/^#\s*/, "");
  const score = (c: Channel) => (c.mentions ? 4 : 0) + (c.unread ? 2 : 0) + (s && c.name.toLowerCase().startsWith(s) ? 8 : 0);
  const list = channels.filter((c) => c.name.toLowerCase().includes(s)).sort((a, b) => score(b) - score(a)).slice(0, 10);
  const pick = (c?: Channel) => { if (c) { onPick(c.id); onClose(); } };
  return (
    <Modal title="Jump to a channel" onClose={onClose}>
      <label className="field"><span>Channel or thread name</span><input className="input" autoFocus value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((at + (e.key === "ArrowDown" ? 1 : Math.max(1, list.length) - 1)) % Math.max(1, list.length)); } if (e.key === "Enter") pick(list[at]); }} /></label>
      <ul className="switch-list">
        {list.map((c, i) => <li key={c.id}><button className={i === at ? "active" : ""} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}><span>{channelLabel(c, channels)}</span>{!!c.mentions && <span className="badge">{c.mentions}</span>}</button></li>)}
        {!list.length && <li className="muted small">No channel by that name.</li>}
      </ul>
    </Modal>
  );
}

// ---------- search, pins, audit ----------
export function SearchDialog({ token, onOpen, onClose }: { token: string; onOpen: (channelId: string, messageId: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState<{ results: SearchResult[] | null; busy: boolean; err: string }>({ results: null, busy: false, err: "" });
  const latest = useRef(0);
  const go = async () => {
    if (q.trim().length < 2) return;
    const n = ++latest.current;
    setState((s) => ({ ...s, busy: true, err: "" }));
    try { const results = await searchMessages(token, q.trim()); if (n === latest.current) setState({ results, busy: false, err: "" }); }
    catch (e) { if (n === latest.current) setState({ results: null, busy: false, err: errorText(e, "Search failed") }); }
  };
  return (
    <Modal title="Search messages" onClose={onClose} className="wide">
      <div className="field"><label htmlFor="sp-search">Search every channel you can see</label><div className="inline">
        <input id="sp-search" className="input" autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} />
        <button className="button" onClick={go} disabled={state.busy}>{state.busy ? "Searching" : "Search"}</button>
      </div></div>
      <div className="filter-hints"><span className="muted small">Narrow it down:</span>
        {["from:", "in:", "has:image", "has:file", "has:link", "before:", "after:"].map((f) => <button key={f} className="ghost" title={f === "before:" || f === "after:" ? "Date as YYYY-MM-DD" : undefined} onClick={() => setQ((v) => `${v.trimEnd()} ${f}`.trimStart())}>{f}</button>)}
      </div>
      {state.err && <p className="error small">{state.err}</p>}
      {state.results && (state.results.length ? (
        <ul className="search-list">
          {state.results.map((r) => (
            <li key={r.id}><button onClick={() => { onOpen(r.channelId, r.id); onClose(); }}>
              <span className="search-meta">{r.authorName} in #{r.channelName}, {whenOf(r.createdAt)}</span><span className="search-snippet">{plainText(r.content) || "Attachment"}</span>
            </button></li>
          ))}
        </ul>
      ) : <p className="muted small">Nothing matched. Try fewer words or remove a filter.</p>)}
    </Modal>
  );
}

export function PinsPopover({ token, channelId, name, onOpen, onClose }: { token: string; channelId: string; name: string; onOpen: (id: string) => void; onClose: () => void }) {
  const [pins, setPins] = useState<PinnedMessage[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { let live = true; channelPins(token, channelId).then((p) => { if (live) setPins(p); }, (e) => { if (live) setErr(errorText(e, "Could not load pins")); }); return () => { live = false; }; }, [token, channelId]);
  return (
    <>
      <div className="pop-backdrop" onClick={onClose} />
      <div className="pin-pop">
        <div className="pin-pop-head">Pinned in {name}</div>
        {err ? <p className="error small">{err}</p> : !pins ? <p className="muted small">Loading...</p> : !pins.length ? <p className="muted small">No pinned messages yet.</p> : (
          <ul className="search-list">{pins.map((p) => <li key={p.id}><button onClick={() => { onOpen(p.id); onClose(); }}><span className="search-meta">{p.authorName}, {whenOf(p.createdAt)}</span><span className="search-snippet">{plainText(p.content) || "Attachment"}</span></button></li>)}</ul>
        )}
      </div>
    </>
  );
}

export const ACTIONS: Record<string, string> = {
  "nest.create": "started", "nest.update": "changed the settings of", "nest.picture": "removed the picture of", "nest.owner": "handed over", "nest.close": "closed", "nest.reopen": "reopened", "nest.delete": "deleted the nest",
  "invite.create": "made an invite link", "invite.cancel": "cancelled an invite link", "member.remove": "kicked", "member.approve": "let in", "member.decline": "turned down", "message.delete": "removed a message by", "emoji.remove": "removed", "event.create": "created the event", "event.update": "changed the event", "event.cancel": "cancelled the event", "event.remove": "removed the event", "app.create": "added the app", "app.update": "changed the app", "app.link": "made a new link for the app", "app.remove": "removed the app", "app.off": "switched off the app", "app.on": "switched on the app", "channel.read": "read",
  "person.suspend": "suspended", "person.restore": "restored", "person.pictures": "removed the pictures of", "person.premium": "gave Songbird to", "person.unpremium": "ended Songbird for", "person.mute": "muted everywhere", "person.unmute": "unmuted everywhere", "automod.mute": "muted", "automod.update": "changed the modules", "person.warn": "warned", "person.unwarn": "withdrew a warning for", "member.warn": "warned", "member.unwarn": "withdrew a warning for", "person.role": "changed the Aviary role of", "settings.nests": "changed the settings",
  "category.create": "created the category", "category.update": "changed the category", "category.delete": "deleted the category", "channel.create": "created", "channel.update": "changed", "channel.delete": "deleted", "member.ban": "banned", "member.unban": "unbanned", "member.mute": "muted", "member.unmute": "unmuted",
  "member.role": "changed the role of", "role.create": "created the role", "role.update": "changed the role", "role.delete": "deleted the role",
  "filter.add": "blocked", "filter.remove": "removed from the blocked list:", "filter.allow": "allowed everywhere:", "filter.block": "blocked again everywhere:", "rules.update": "updated the community rules", "report.resolve": "resolved a report"
};
export function AuditLog({ token }: { token: string }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { adminAudit(token).then(setRows, (e) => setErr(errorText(e, "Could not load the log"))); }, [token]);
  if (err) return <p className="error small">{err}</p>;
  if (!rows) return <p className="muted small">Loading...</p>;
  if (!rows.length) return <p className="muted small">Nothing yet. Staff actions will be listed here.</p>;
  return <ul className="audit-list">{rows.map((r) => <li key={r.id}><span><strong>{r.actorName}</strong> {ACTIONS[r.action] ?? r.action} {r.target}{r.detail && <span className="muted"> ({r.detail})</span>}</span><time className="muted small">{whenOf(r.createdAt)}</time></li>)}</ul>;
}

const muteLabel = (m: number) => (!m ? "Do not mute" : m < 60 ? `Mute for ${m} minutes` : m === 60 ? "Mute for 1 hour" : `Mute for ${m / 60} hours`);

// One module: a switch, what it does, and its settings while it is on.
function Module({ name, note, on, onChange, children }: { name: string; note: string; on: boolean; onChange: (on: boolean) => void; children?: ReactNode }) {
  return (
    <section className="module">
      <label className="module-head"><span><strong>{name}</strong><span className="muted small">{note}</span></span><input type="checkbox" role="switch" className="switch" checked={on} onChange={(e) => onChange(e.target.checked)} /></label>
      {on && children && <div className="module-body">{children}</div>}
    </section>
  );
}

function Sites({ label, empty, sites, onChange }: { label: string; empty: string; sites: string[]; onChange: (next: string[]) => Promise<boolean> }) {
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const id = useId();
  async function add() {
    if (!draft.trim()) return;
    const site = cleanSite(draft);
    if (!site) { setErr("Enter a site, such as example.com."); return; }
    if (sites.length >= MAX_SITES && !sites.includes(site)) { setErr(`You can list up to ${MAX_SITES} sites.`); return; }
    setErr("");
    if (await onChange([...new Set([...sites, site])])) setDraft("");
  }
  return (
    <>
      <div className="field"><label htmlFor={id}>{label}</label><div className="inline">
        <input id={id} className="input" inputMode="url" autoCapitalize="none" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
        <button className="button" onClick={() => void add()}>Add</button>
      </div></div>
      {err && <p className="error small">{err}</p>}
      {sites.length ? <ul className="word-list">{sites.map((s) => <li key={s}><span>{s}</span><button className="msg-act danger" onClick={() => void onChange(sites.filter((x) => x !== s))}>Remove</button></li>)}</ul> : <p className="muted small">{empty}</p>}
    </>
  );
}

// The children are the nest's own blocked words, shown inside the word filter.
export function Modules({ token, children }: { token: string; children: ReactNode }) {
  const [rules, setRules] = useState<AutoMod | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { getAutoMod(token).then(setRules, (e) => setErr(errorText(e, "Could not load this"))); }, [token]);
  if (!rules) return err ? <p className="error small">{err}</p> : <p className="muted small">Loading...</p>;
  async function change(part: Partial<AutoMod>): Promise<boolean> {
    setBusy(true); setErr("");
    try { setRules(await saveAutoMod(token, { ...rules!, ...part })); return true; } catch (e) { setErr(errorText(e, "Could not save")); return false; } finally { setBusy(false); }
  }
  const all = rules.linkMode === "all";
  return (
    <fieldset className="modules" disabled={busy}>
      <p className="muted small">Modules check messages as they are sent. Changes save straight away. Apart from the word filter, they skip people who can manage messages. Words and sites on the system list, set by the people who run this Sparrow, are always blocked.</p>
      {err && <p className="error small">{err}</p>}
      <Module name="Word filter" note="Blocks messages with words you do not allow." on={rules.words} onChange={(words) => void change({ words })}>
        <label className="module-check"><input type="checkbox" checked={rules.starterWords} onChange={(e) => void change({ starterWords: e.target.checked })} /><span>Block slurs and abuse<span className="muted small">A short list that comes with Sparrow.</span></span></label>
        <label className="module-check"><input type="checkbox" checked={rules.swearing} onChange={(e) => void change({ swearing: e.target.checked })} /><span>Block swearing<span className="muted small">Another list from Sparrow. Mild words are left alone.</span></span></label>
        <p className="muted small">Disguised spellings count too, such as numbers for letters, or dots in between.</p>
        {children}
      </Module>
      <Module name="Link filter" note="Blocks links to sites you do not allow." on={rules.links} onChange={(links) => void change({ links })}>
        <label className="field"><span>Which links to block</span>
          <select className="input" value={rules.linkMode} onChange={(e) => void change({ linkMode: e.target.value as AutoMod["linkMode"] })}><option value="listed">Only sites on the list</option><option value="all">All links, except allowed sites</option></select></label>
        {!all && <p className="muted small">Sites known for secretly recording where people are when they open a link are always on the list.</p>}
        {all ? <Sites key="allowed" label="Site to allow" empty="No sites allowed yet, so every link is blocked." sites={rules.allowedSites} onChange={(allowedSites) => change({ allowedSites })} />
          : <Sites key="blocked" label="Site to block" empty="You have not added any sites yet." sites={rules.blockedSites} onChange={(blockedSites) => change({ blockedSites })} />}
      </Module>
      <Module name="Shouting" note="Blocks messages written mostly in capitals." on={rules.caps} onChange={(caps) => void change({ caps })} />
      <Module name="Spam" note="Blocks more than 5 messages in 5 seconds, or the same message more than 3 times in a minute." on={rules.spam} onChange={(spam) => void change({ spam })} />
      <label className="field"><span>After 3 blocked messages in 10 minutes</span>
        <select className="input" value={rules.muteMinutes} onChange={(e) => void change({ muteMinutes: Number(e.target.value) })}>{AUTOMOD_MUTES.map((m) => <option key={m} value={m}>{muteLabel(m)}</option>)}</select></label>
    </fieldset>
  );
}

// Where someone is signed in, and a way to end each one.
export function Devices({ token, onClose }: { token: string; onClose: () => void }) {
  const [rows, setRows] = useState<SignIn[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = () => listSignIns(token).then(setRows, (e) => setErr(errorText(e, "Could not load your devices")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr("");
    try { await work(); await load(); } catch (e) { setErr(errorText(e, "Could not sign that device out")); }
    setBusy(false);
  }
  return (
    <Modal title="Where you are signed in" onClose={onClose}>
      <p className="muted small">If you do not recognise one, sign it out and reset your password. Resetting your password signs out every device.</p>
      {err && <p className="error small">{err}</p>}
      {!rows && !err && <p className="muted small">Loading...</p>}
      <ul className="devices">{rows?.map((s) => (
        <li key={s.id}><div><strong>{s.device}</strong><p className="muted small">{s.current ? "This device" : `Last used ${whenOf(s.lastSeenAt)}`}. Signed in {whenOf(s.createdAt)}.</p></div>
          {!s.current && <button className="ghost" disabled={busy} aria-label={`Sign out ${s.device}`} onClick={() => void run(() => endSignIn(token, s.id))}>Sign out</button>}</li>
      ))}</ul>
      {rows && rows.length > 1 && <button className="button block" disabled={busy} onClick={() => void run(() => endOtherSignIns(token))}>Sign out everywhere else</button>}
      <button className="link center" onClick={onClose}>Close</button>
    </Modal>
  );
}

export function Blocked({ token, onChange, onClose }: { token: string; onChange: (id: string) => Promise<void>; onClose: () => void }) {
  const [rows, setRows] = useState<BlockedPerson[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = () => listBlocks(token).then(setRows, (e) => setErr(errorText(e, "Could not load this list")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title="Blocked people" onClose={onClose}>
      <p className="muted small">Their messages are hidden from you and never notify you, on every device. They are not told.</p>
      {err && <p className="error small">{err}</p>}
      {!rows && !err && <p className="muted small">Loading...</p>}
      {rows?.length === 0 && <p>You have not blocked anyone. To block someone, hold their name or a message, or right-click it.</p>}
      <ul className="devices">{rows?.map((p) => (
        <li key={p.id}><div><strong>{p.displayName}</strong>{p.username && <p className="muted small">@{p.username}</p>}</div>
          <button className="ghost" disabled={busy} aria-label={`Unblock ${p.displayName}`} onClick={async () => { setBusy(true); await onChange(p.id); await load(); setBusy(false); }}>Unblock</button></li>
      ))}</ul>
      <button className="link center" onClick={onClose}>Close</button>
    </Modal>
  );
}

// Every warning someone has had, for staff.
export function WarningList({ load, withdraw, onChanged }: { load: () => Promise<Warning[]>; withdraw?: (id: string) => Promise<unknown>; onChanged: () => void }) {
  const [rows, setRows] = useState<Warning[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => { let live = true; load().then((r) => { if (live) setRows(r); }, (e) => { if (live) setErr(errorText(e, "Could not load warnings")); }); return () => { live = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function take(id: string) {
    setBusy(id); setErr("");
    try { await withdraw!(id); setRows((r) => r?.filter((w) => w.id !== id) ?? null); onChanged(); } catch (e) { setErr(errorText(e, "Could not withdraw it")); }
    setBusy("");
  }
  return (
    <div className="warnings">
      {err && <p className="error small">{err}</p>}
      {!rows && !err && <p className="muted small">Loading...</p>}
      {rows && !rows.length && <p className="muted small">No warnings.</p>}
      <ul>{rows?.map((w) => (
        <li key={w.id}>
          <p>{w.reason}</p>
          <p className="muted small">From {w.issuedBy ?? "a former member"} {w.aviary ? "in the Aviary" : `in ${w.nestName ?? "a deleted nest"}`}, {whenOf(w.createdAt)}. {w.acknowledgedAt ? `Read ${whenOf(w.acknowledgedAt)}.` : "Not read yet."} {withdraw && <button className="link" disabled={!!busy} onClick={() => void take(w.id)}>Withdraw</button>}</p>
        </li>
      ))}</ul>
    </div>
  );
}

// Shown to the person warned. It stays until they say they have read it.
export function WarningNotice({ warning, onRead }: { warning: PendingWarning; onRead: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const from = warning.aviary ? "the team who look after this Sparrow" : `the staff of ${warning.nestName ?? "a nest that has since been deleted"}`;
  const read = async () => { setBusy(true); setErr(""); try { await onRead(); } catch (e) { setErr(errorText(e, "Could not save that. Try again")); setBusy(false); } };
  return (
    <Modal title="You have been given a warning" onClose={() => {}}>
      <div className="ask-body"><p>This is from {from}, {whenOf(warning.createdAt)}.</p><p className="quote">{warning.reason}</p><p className="muted small">You can still read and post. More warnings may lead to a mute or a ban.</p></div>
      {err && <p className="error small">{err}</p>}
      <button className="button block" autoFocus disabled={busy} onClick={() => void read()}>I have read this</button>
    </Modal>
  );
}
