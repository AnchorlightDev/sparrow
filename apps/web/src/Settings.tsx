// Nest settings: one window for everything that shapes a nest. Each section only
// shows to people who can use it. Day to day moderation is in Staff tools instead.
import { useEffect, useState, type ReactNode } from "react";
import { hasPerm, MAX_ROLE_NAME, MAX_RULES, PERMISSIONS } from "@sparrow/shared";
import {
  addWord, adminWords, createRole, deleteRole, getRoles, getRules, moveRole, removeWord, setMemberRole, setRules, updateRole,
  type BlockedWord, type Channel, type EmojiList, type Nest, type Profile, type Role, type RosterMember
} from "./api";
import { AppsDialog } from "./Apps";
import { useDragOrder } from "./dragOrder";
import { EmojiManager } from "./NestEmojis";
import { InviteDialog, NestSettings } from "./Nests";
import { Embedded, Modules } from "./Panels";
import { errorText } from "./text";
import { Avatar, IconBack, IconChevron, IconGrip, NestMark, roleStyle } from "./ui";

export type SettingsTab = "overview" | "roles" | "invites" | "rules" | "filters" | "emojis" | "apps";

export function NestSettingsWindow({ token, nest, roster, myId, perms, channels, emojis, profile, start, onToast, onChanged, onGone, onEmojis, onRoster, onClose }: {
  token: string; nest: Nest; roster: RosterMember[]; myId: string; perms: string[]; channels: Channel[]; emojis: EmojiList | null; profile: Profile; start?: SettingsTab;
  onToast: (text: string) => void; onChanged: () => void; onGone: (text: string) => void; onEmojis: () => Promise<void>; onRoster: () => Promise<void>; onClose: () => void;
}) {
  const can = (key: string) => hasPerm(perms, key);
  const tabs: { id: SettingsTab; label: string; show: boolean }[] = [
    { id: "overview", label: "Overview", show: true },
    { id: "roles", label: "Roles", show: can("manage_roles") },
    { id: "invites", label: "Invites", show: can("manage_invites") && !nest.closed },
    { id: "rules", label: "Rules", show: can("manage_rules") },
    { id: "filters", label: "Filters", show: can("manage_words") },
    { id: "emojis", label: "Emojis and stickers", show: true },
    { id: "apps", label: "Apps", show: !nest.closed }
  ];
  const shown = tabs.filter((t) => t.show);
  const [picked, setPicked] = useState<SettingsTab>(start ?? "overview");
  const tab = shown.some((t) => t.id === picked) ? picked : "overview"; // a section can vanish if your role changes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  let pane: ReactNode = null;
  if (tab === "overview") pane = <NestSettings token={token} nest={nest} roster={roster} myId={myId} canEdit={can("manage_nest")} songbird={!!profile.premiumUntil} onDone={(text) => { onToast(text); onChanged(); }} onGone={onGone} onClose={onClose} />;
  else if (tab === "roles") pane = <RolesPane token={token} perms={perms} roster={roster} myId={myId} onRoster={onRoster} />;
  else if (tab === "invites") pane = <InviteDialog token={token} nest={nest} songbird={!!profile.premiumUntil} onDone={(text) => { onToast(text); onChanged(); }} onClose={onClose} />;
  else if (tab === "rules") pane = <RulesPane token={token} />;
  else if (tab === "filters") pane = <FiltersPane token={token} />;
  else if (tab === "emojis") pane = emojis ? <EmojiManager token={token} nestName={nest.name} list={emojis} canManage={can("manage_emojis")} profile={profile} onChanged={onEmojis} onClose={onClose} /> : <p className="muted">Loading...</p>;
  else if (tab === "apps") pane = <AppsDialog token={token} nestName={nest.name} channels={channels} canManage={can("manage_apps")} canMention={can("mention_everyone")} onClose={onClose} />;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings" role="dialog" aria-label={`${nest.name} settings`} onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav" aria-label="Sections">
          <div className="settings-nest"><NestMark name={nest.name} url={nest.iconUrl} size={32} /><strong>{nest.name}</strong></div>
          {shown.map((t) => <button key={t.id} className={t.id === tab ? "active" : ""} aria-current={t.id === tab ? "page" : undefined} onClick={() => setPicked(t.id)}>{t.label}</button>)}
          <button className="settings-close" onClick={onClose}>Close</button>
        </nav>
        <div className="settings-body" key={tab}><Embedded.Provider value={true}>{pane}</Embedded.Provider></div>
      </div>
    </div>
  );
}

// ---------- roles ----------
const NEW_COLOUR = "#B5CF72";
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

function RolesPane({ token, perms, roster, myId, onRoster }: { token: string; perms: string[]; roster: RosterMember[]; myId: string; onRoster: () => Promise<void> }) {
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [open, setOpen] = useState<string | null>(null); // a role's id, or "new"
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => getRoles(token).then(setRoles, (e) => setErr(errorText(e, "Could not load the roles")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const admin = hasPerm(perms, "administrator");
  const myRank = roster.find((m) => m.id === myId)?.rank ?? 0;
  const list = roles ?? [];
  const canMove = (r: Role) => !r.isSystem && (admin || r.rank < myRank);
  // Admin stays first and Member last, so nothing can be placed outside them.
  const others = (r: Role) => list.filter((x) => x.id !== r.id);
  const range = (rest: Role[]) => ({ min: rest[0]?.isSystem && rest[0].rank >= 100 ? 1 : 0, max: rest.at(-1)?.isSystem && rest.at(-1)!.rank <= 0 ? rest.length - 1 : rest.length });
  async function place(r: Role, at: number) {
    const rest = others(r), { min, max } = range(rest);
    const to = Math.min(max, Math.max(min, at));
    if (to === list.indexOf(r)) return;
    setBusy(true); setErr("");
    try { await moveRole(token, r.id, rest[to]?.id ?? null); await load(); await onRoster(); } catch (e) { setErr(errorText(e, "Could not move that role")); }
    setBusy(false);
  }
  const { spot } = useDragOrder((item, target, where) => {
    const r = list.find((x) => x.id === item.id);
    if (r) void place(r, others(r).findIndex((x) => x.id === target.id) + (where === "after" ? 1 : 0));
  });

  if (open) {
    return <RoleEditor token={token} role={list.find((r) => r.id === open) ?? null} roles={list} perms={perms} roster={roster}
      onBack={() => setOpen(null)} onDeleted={() => { setOpen(null); void load(); }} onSaved={async (id) => { await load(); await onRoster(); setOpen(id); }} onRoster={onRoster} />;
  }
  return (
    <section className="pane">
      <div className="pane-head">
        <h3 className="modal-title">Roles</h3>
        <button className="button sm" onClick={() => setOpen("new")}>New role</button>
      </div>
      <p className="muted small">A role is a set of permissions, and each person has one. Open a role to change what it can do and who has it. A role has authority over the roles below it{roles?.some(canMove) ? ", so drag them into the order you want" : ""}.</p>
      {err && <p className="error small" role="alert">{err}</p>}
      {!roles ? !err && <p className="muted">Loading...</p> : (
        <ul className="role-list">
          {list.map((r, i) => {
            const count = roster.filter((m) => m.role === r.name).length;
            const rest = others(r), { min, max } = range(rest);
            return (
              <li key={r.id} {...spot("role", r.id, { drag: canMove(r) && !busy, takes: "role" })}>
                <span className={canMove(r) ? "grip" : "grip none"} aria-hidden="true"><IconGrip /></span>
                <button className="role-open" onClick={() => setOpen(r.id)}>
                  <span className="role-chip"><span className="role-dot" style={{ background: r.color ?? "#555" }} />{r.label}</span>
                  <span className="muted small">{people(count)} · {r.permissions.includes("administrator") ? "all permissions" : `${r.permissions.length} permission${r.permissions.length === 1 ? "" : "s"}`}{r.isSystem ? " · built in" : ""}</span>
                </button>
                {canMove(r) && <span className="role-move">
                  <button className="ghost icon up" disabled={busy || i - 1 < min} title="Move up" aria-label={`Move ${r.label} up`} onClick={() => void place(r, i - 1)}><IconChevron /></button>
                  <button className="ghost icon" disabled={busy || i + 1 > max} title="Move down" aria-label={`Move ${r.label} down`} onClick={() => void place(r, i + 1)}><IconChevron /></button>
                </span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RoleEditor({ token, role, roles, perms, roster, onBack, onDeleted, onSaved, onRoster }: {
  token: string; role: Role | null; roles: Role[]; perms: string[]; roster: RosterMember[]; onBack: () => void; onDeleted: () => void; onSaved: (id: string) => Promise<void>; onRoster: () => Promise<void>;
}) {
  const [view, setView] = useState<"settings" | "people">("settings");
  const [label, setLabel] = useState(role?.label ?? "");
  const [color, setColor] = useState(role?.color ?? NEW_COLOUR);
  const [picked, setPicked] = useState<string[]>(role?.permissions ?? []);
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const can = (key: string) => hasPerm(perms, key);

  async function run(work: () => Promise<unknown>, after = "") {
    setBusy(true); setErr(""); setDone("");
    try { await work(); setDone(after); } catch (e) { setErr(errorText(e, "That did not work")); }
    setBusy(false);
  }
  const save = () => run(async () => {
    const body = { label: label.trim(), color: color || null, permissions: picked };
    const saved = role ? await updateRole(token, role.id, body) : await createRole(token, body);
    await onSaved(saved.id);
  }, role ? "Saved." : "Role created. Now choose who has it.");
  const give = (m: RosterMember, name: string, after: string) => run(async () => { await setMemberRole(token, m.id, name); await onRoster(); setFind(""); }, after);

  const holders = role ? roster.filter((m) => m.role === role.name) : [];
  const wanted = find.trim().toLowerCase();
  const found = !role || !wanted ? [] : roster.filter((m) => m.role !== role.name && `${m.displayName} ${m.username ?? ""}`.toLowerCase().includes(wanted)).slice(0, 8);
  const labelOf = (name: string) => roles.find((r) => r.name === name)?.label ?? name;

  return (
    <section className="pane">
      <button className="link back" onClick={onBack}><IconBack /> All roles</button>
      <div className="pane-head">
        <h3 className="modal-title"><span className="role-chip"><span className="role-dot" style={{ background: color || "#555" }} />{role ? role.label : "New role"}</span></h3>
        {role && <div className="seg" role="tablist">
          <button role="tab" aria-selected={view === "settings"} className={view === "settings" ? "active" : ""} onClick={() => setView("settings")}>Permissions</button>
          <button role="tab" aria-selected={view === "people"} className={view === "people" ? "active" : ""} onClick={() => setView("people")}>People ({holders.length})</button>
        </div>}
      </div>
      {err && <p className="error small" role="alert">{err}</p>}
      {done && <p className="notice small" role="status">{done}</p>}

      {view === "settings" || !role ? (
        <>
          <div className="role-editor-row">
            <label className="field"><span>Name</span><input className="input" autoFocus={!role} maxLength={MAX_ROLE_NAME} value={label} disabled={role?.isSystem} onChange={(e) => setLabel(e.target.value)} /></label>
            <label className="field role-color-field"><span>Colour</span><input className="input role-color" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
          </div>
          {role?.isSystem && <p className="muted small">This role comes with every nest, so its name stays the same.</p>}
          <h4 className="stats-h">What this role can do</h4>
          <div className="perm-list">
            {PERMISSIONS.map((perm) => (
              <label key={perm.key} className="perm-item">
                <input type="checkbox" checked={picked.includes(perm.key)} disabled={!can(perm.key) && !role?.permissions.includes(perm.key)}
                  onChange={() => setPicked((p) => (p.includes(perm.key) ? p.filter((k) => k !== perm.key) : [...p, perm.key]))} />
                <span className="perm-main"><span className="perm-label">{perm.label}</span><span className="muted small">{perm.desc}</span></span>
              </label>
            ))}
          </div>
          <div className="role-editor-actions">
            <button className="button" disabled={busy || !label.trim()} onClick={() => void save()}>{busy ? "Saving..." : role ? "Save" : "Create role"}</button>
            {role && !role.isSystem && <button className="link danger" disabled={busy} onClick={() => {
              if (window.confirm(`Delete the ${role.label} role? ${holders.length ? `${people(holders.length)} with it will become ${holders.length === 1 ? "a regular member" : "regular members"}.` : "Nobody has it."}`)) void run(async () => { await deleteRole(token, role.id); onDeleted(); await onRoster(); });
            }}>Delete role</button>}
          </div>
        </>
      ) : (
        <>
          <p className="muted small">Each person has one role. {role.name === "member" ? "Everyone starts as a Member. Giving someone another role moves them out of this list." : `Giving someone ${role.label} replaces the role they have now.`}</p>
          {role.name !== "member" && <div className="field">
            <label htmlFor="sp-role-find">Give this role to</label>
            <input id="sp-role-find" className="input" placeholder="Type a name" autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)} />
            {wanted && (found.length ? <ul className="people-list pick">{found.map((m) => (
              <li key={m.id}><button disabled={busy} onClick={() => void give(m, role.name, `${m.displayName} is now ${role.label}.`)}>
                <Avatar id={m.id} url={m.avatarUrl} size={32} /><span className="grow"><strong>{m.displayName}</strong><span className="muted small">{m.username ? `@${m.username} · ` : ""}{labelOf(m.role)} now</span></span><span className="link">Add</span>
              </button></li>
            ))}</ul> : <p className="muted small">Nobody else matches that name.</p>)}
          </div>}
          {holders.length ? <ul className="people-list">{holders.map((m) => (
            <li key={m.id}>
              <Avatar id={m.id} url={m.avatarUrl} size={32} />
              <span className="grow"><strong style={roleStyle(m.roleColor)}>{m.displayName}</strong>{m.username && <span className="muted small">@{m.username}</span>}</span>
              {role.name !== "member" && <button className="ghost" disabled={busy} aria-label={`Remove ${role.label} from ${m.displayName}`} onClick={() => void give(m, "member", `${m.displayName} is a Member again.`)}>Remove</button>}
            </li>
          ))}</ul> : <p className="muted">Nobody has this role yet.</p>}
        </>
      )}
    </section>
  );
}

// ---------- rules ----------
function RulesPane({ token }: { token: string }) {
  const [draft, setDraft] = useState<string | null>(null); // null until loaded, so saving cannot wipe them
  const [msg, setMsg] = useState("");
  useEffect(() => { getRules(token).then((r) => setDraft(r.rules ?? ""), (e) => setMsg(errorText(e, "Could not load the rules"))); }, [token]);
  return (
    <section className="pane">
      <h3 className="modal-title">Rules</h3>
      <p className="muted small">Members must agree to these rules before they can post. Saving changes asks everyone to agree again. Leave blank to turn this off.</p>
      <label className="field"><span className="field-top">Rules of this nest<span className="field-count">{(draft ?? "").length}/{MAX_RULES}</span></span>
        <textarea className="input bio-input" rows={12} maxLength={MAX_RULES} disabled={draft === null} value={draft ?? ""} onChange={(e) => { setDraft(e.target.value); setMsg(""); }} /></label>
      <button className="button" disabled={draft === null} onClick={() => void setRules(token, draft ?? "").then(() => setMsg("Rules saved."), (e) => setMsg(errorText(e, "Could not save")))}>Save rules</button>
      {msg && <p className="small" role="status">{msg}</p>}
    </section>
  );
}

// ---------- filters ----------
function FiltersPane({ token }: { token: string }) {
  const [words, setWords] = useState<BlockedWord[]>([]);
  const [word, setWord] = useState("");
  const [err, setErr] = useState("");
  const load = () => adminWords(token).then(setWords, (e) => setErr(errorText(e, "Could not load your words")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = (work: Promise<unknown>) => { setErr(""); void work.then(load, (e) => setErr(errorText(e, "That did not work"))); };
  const add = () => { const w = word.trim(); if (w) run(addWord(token, w).then(() => setWord(""))); };
  return (
    <section className="pane">
      <h3 className="modal-title">Filters</h3>
      <Modules token={token}>
        <div className="field"><label htmlFor="sp-new-word">Word to block</label><div className="inline">
          <input id="sp-new-word" className="input" value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          <button className="button" onClick={add}>Add</button>
        </div></div>
        {err && <p className="error small">{err}</p>}
        {words.length === 0 ? <p className="muted small">You have not added any words yet.</p> : (
          <ul className="word-list">{words.map((w) => <li key={w.id}><span>{w.word}</span><button className="msg-act danger" onClick={() => run(removeWord(token, w.id))}>Remove</button></li>)}</ul>
        )}
      </Modules>
    </section>
  );
}
