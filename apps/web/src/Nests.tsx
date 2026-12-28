import { MAX_NEST_NAME } from "@sparrow/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  cancelInvite, createInvite, createNest, deleteNest, getInvite, joinByInvite, leaveNest, listInvites, listNests, setNestPicture, transferNest, updateNest, uploadFile, withdrawRequest,
  type Invite, type InvitePreview, type Nest, type Profile, type RosterMember
} from "./api";
import { Modal, errorText } from "./Panels";
import { inviteCode } from "./text";
import { PremiumBox } from "./Premium";
import { store } from "./store";
import { cropPicture } from "./upload";
import { IconBack, IconBirdhouse, NestMark, whenOf } from "./ui";

const linkFor = (code: string) => `${window.location.origin}/join/${code}`;
const badge = (n: number) => (n > 99 ? "99+" : String(n));

// ---------- the bar along the top: your nests, then you ----------
export function NestRail({ nests, active, open, aviary, aviaryOpen, onPick, onAdd, onAviary, children }: {
  nests: Nest[]; active: string; open: boolean; aviary: number | null; aviaryOpen: boolean; onPick: (id: string) => void; onAdd: () => void; onAviary: () => void; children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  // With more nests than fit, slide the bar along so the open one is never cut off at the edge.
  useEffect(() => {
    const bar = list.current, on = bar?.querySelector<HTMLElement>(".rail-ws.active");
    if (!bar || !on) return;
    const b = bar.getBoundingClientRect(), n = on.getBoundingClientRect();
    if (n.left < b.left) bar.scrollLeft -= b.left - n.left + 24;
    else if (n.right > b.right) bar.scrollLeft += n.right - b.right + 24;
  }, [active, open, nests.length]);
  return (
    <nav className={open ? "rail open" : "rail"} aria-label="Your nests">
      <span className="rail-logo" aria-hidden="true" />
      <div className="rail-list" ref={list}>
        {nests.map((n) => {
          const on = n.id === active && !aviaryOpen;
          return (
            <button key={n.id} className={`rail-ws${on ? " active" : ""}${n.closed ? " closed" : ""}`} title={n.closed ? `${n.name} (closed)` : n.name}
              aria-label={`${n.name}${n.mentions ? `, ${n.mentions} mentions` : n.unread ? ", unread messages" : ""}`} aria-current={on || undefined} onClick={() => onPick(n.id)}>
              <NestMark name={n.name} url={n.iconUrl} size={32} /><span className="rail-name">{n.name}</span>
              {n.mentions ? <span className="rail-badge">{badge(n.mentions)}</span> : n.unread && !on ? <span className="rail-dot" /> : null}
            </button>
          );
        })}
        <button className="rail-add" title="Join or start a nest" aria-label="Join or start a nest" onClick={onAdd}>+</button>
      </div>
      {aviary !== null && (
        <button className={aviaryOpen ? "rail-aviary active" : "rail-aviary"} title="The Aviary: look after every nest" aria-label={`The Aviary${aviary ? `, ${aviary} open reports` : ""}`} onClick={onAviary}>
          <IconBirdhouse />{aviary > 0 && <span className="rail-badge">{badge(aviary)}</span>}
        </button>
      )}
      {children}
    </nav>
  );
}

// ---------- join or start ----------
export function AddNest({ token, code: startCode, canCreate, profile, onDone, onClose }: { token: string; code: string; canCreate: boolean; profile: Profile; onDone: (nestId: string) => void; onClose: () => void }) {
  const [text, setText] = useState(startCode);
  const [found, setFound] = useState<InvitePreview | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [starting, setStarting] = useState(false);
  const [needsPremium, setNeedsPremium] = useState(false);
  useEffect(() => { listNests(token).then((r) => setNeedsPremium(r.needsPremium), () => {}); }, [token]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const code = inviteCode(text);

  async function run(work: () => Promise<void>) {
    setErr(""); setBusy(true);
    try { await work(); } catch (e) { setErr(errorText(e, "That did not work")); } finally { setBusy(false); }
  }
  const look = () => run(async () => { setFound(await getInvite(token, code)); });
  // Arriving from an invite link: go straight to what it is for.
  useEffect(() => { if (startCode) void look(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function join(nest: InvitePreview) {
    if (nest.joined) return onDone(nest.id);
    const { id, waiting } = await joinByInvite(token, code, note);
    if (waiting) setFound({ ...nest, waiting }); else onDone(id);
  }
  if (found?.waiting && !found.joined) {
    return (
      <Modal title="Your request is in" onClose={onClose}>
        <div className="invite-card"><NestMark name={found.name} url={found.iconUrl} size={56} /><div><strong>{found.name}</strong><p className="muted small">Waiting for approval</p></div></div>
        <p>The people who run this nest look at each request. It will show up with your nests once they let you in, and you will be told if notifications are on.</p>
        {err && <p className="error small">{err}</p>}
        <button className="button block" autoFocus onClick={onClose}>Got it</button>
        <button className="link center" disabled={busy} onClick={() => void run(async () => { await withdrawRequest(token, found.id); setFound({ ...found, waiting: false }); })}>Take back my request</button>
      </Modal>
    );
  }
  if (found) {
    const asks = found.approval && !found.joined;
    return (
      <Modal title={found.joined ? "You are already in this nest" : asks ? "Ask to join this nest?" : "Join this nest?"} onClose={onClose}>
        <div className="invite-card"><NestMark name={found.name} url={found.iconUrl} size={56} /><div><strong>{found.name}</strong><p className="muted small">{found.members} {found.members === 1 ? "member" : "members"}</p></div></div>
        {found.description && <p className="invite-desc">{found.description}</p>}
        {asks && (
          <>
            <p className="muted small">The people who run this nest approve each new member.</p>
            <label className="field"><span className="field-top">Tell them who you are, if you like<span className="field-count">{note.length}/200</span></span><textarea className="input bio-input" maxLength={200} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          </>
        )}
        {err && <p className="error small">{err}</p>}
        <button className="button block" autoFocus disabled={busy} onClick={() => void run(() => join(found))}>{found.joined ? "Open it" : asks ? "Ask to join" : "Join the flock"}</button>
        <button className="link center" onClick={onClose}>Not now</button>
      </Modal>
    );
  }
  if (starting && needsPremium) {
    return (
      <Modal title="Start another nest" onClose={onClose}>
        <p>{store() ? "You can own one nest, and you already have yours." : "You already have your free nest. With Songbird you can own up to 10."}</p>
        <PremiumBox token={token} profile={profile} />
        <button className="link center" onClick={() => setStarting(false)}>Back</button>
      </Modal>
    );
  }
  if (starting) {
    return (
      <Modal title="Start a nest" onClose={onClose}>
        <p className="muted small">A nest is a place of its own, with its own channels, members and rules. You will be its owner. Everyone can have one for free.</p>
        <label className="field"><span className="field-top">Name<span className="field-count">{name.length}/{MAX_NEST_NAME}</span></span>
          <input className="input" autoFocus maxLength={MAX_NEST_NAME} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void run(async () => onDone((await createNest(token, name)).id)); }} /></label>
        {err && <p className="error small">{err}</p>}
        <button className="button block" disabled={busy || !name.trim()} onClick={() => void run(async () => onDone((await createNest(token, name)).id))}>Start nest</button>
        <button className="link center" onClick={() => { setStarting(false); setErr(""); }}>Back</button>
      </Modal>
    );
  }
  return (
    <Modal title="Join a nest" onClose={onClose}>
      <label className="field"><span>Invite link or code</span>
        <input className="input" autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && code) void look(); }} /></label>
      {err && <p className="error small">{err}</p>}
      <button className="button block" disabled={busy || !code} onClick={() => void look()}>Look inside</button>
      {canCreate && <button className="link center" onClick={() => { setStarting(true); setErr(""); }}>Start a nest of your own</button>}
      <button className="link center" onClick={onClose}>Cancel</button>
    </Modal>
  );
}

// ---------- invites ----------
export function InviteDialog({ token, nest, onClose }: { token: string; nest: Nest; onClose: () => void }) {
  const [rows, setRows] = useState<Invite[] | null>(null);
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState(0);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");
  const load = () => listInvites(token).then(setRows, (e) => setErr(errorText(e, "Could not load invites")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setErr("Copying is blocked here. Select the link and copy it by hand."); }
  }
  async function make() {
    setErr(""); setCopied(false);
    try { const next = linkFor(await createInvite(token, days, maxUses)); setLink(next); void load(); } catch (e) { setErr(errorText(e, "Could not make an invite")); }
  }
  return (
    <Modal title={`Invite people to ${nest.name}`} onClose={onClose}>
      <div className="invite-options">
        <label className="field"><span>Expires after</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option><option value={0}>Never</option></select></label>
        <label className="field"><span>Can be used</span>
          <select className="input" value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))}><option value={0}>No limit</option><option value={1}>Once</option><option value={10}>10 times</option><option value={50}>50 times</option></select></label>
      </div>
      {nest.approval && <p className="muted small">New members wait for approval, even with a link. Requests are in Staff tools.</p>}
      <button className="button block" onClick={() => void make()}>Make an invite link</button>
      {link && <div className="inline invite-link"><input className="input" readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} /><button className="button" onClick={() => void copy(link)}>{copied ? "Copied" : "Copy"}</button></div>}
      {err && <p className="error small">{err}</p>}
      {!!rows?.length && (
        <>
          <h4 className="stats-h">Links people can use</h4>
          <ul className="invite-list">{rows.map((r) => {
            const over = (!!r.expiresAt && new Date(r.expiresAt) <= new Date()) || (!!r.maxUses && r.uses >= r.maxUses);
            return (
              <li key={r.code}>
                <div><code className="inline-code">{r.code}</code><p className="muted small">{over ? "No longer works. " : ""}Used {r.uses}{r.maxUses ? ` of ${r.maxUses}` : ""} {r.uses === 1 && !r.maxUses ? "time" : "times"}. {r.expiresAt ? `Expires ${whenOf(r.expiresAt)}.` : "Never expires."} Made by {r.createdBy ?? "a former member"}.</p></div>
                <button className="link small danger" onClick={() => void cancelInvite(token, r.code).then(load, (e) => setErr(errorText(e, "Could not cancel it")))}>{over ? "Remove" : "Cancel"}</button>
              </li>
            );
          })}</ul>
        </>
      )}
      <button className="link center close-row" onClick={onClose}>Close</button>
    </Modal>
  );
}

// ---------- settings ----------
export function NestSettings({ token, nest, roster, myId, canEdit, onDone, onGone, onClose }: {
  token: string; nest: Nest; roster: RosterMember[]; myId: string; canEdit: boolean; onDone: (text: string) => void; onGone: (text: string) => void; onClose: () => void;
}) {
  const [name, setName] = useState(nest.name);
  const [description, setDescription] = useState(nest.description ?? "");
  const [approval, setApproval] = useState(nest.approval);
  const [heir, setHeir] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState("");
  const [icon, setIcon] = useState(nest.iconUrl);
  const [busy, setBusy] = useState(false);
  async function changePicture(file: File | null) {
    setBusy(true);
    await run(async () => {
      const small = file && await cropPicture(file, "logo").catch(() => { throw new Error("That file is not an image Sparrow can read."); });
      setIcon((await setNestPicture(token, nest.id, small ? (await uploadFile(token, small, small.name)).id : null)).iconUrl);
    }, () => onDone(file ? "Nest picture updated." : "Nest picture removed."));
    setBusy(false);
  }
  async function run(work: () => Promise<unknown>, after: () => void) { setErr(""); try { await work(); after(); } catch (e) { setErr(errorText(e, "That did not work")); } }
  return (
    <Modal title="Overview" onClose={onClose}>
      {!canEdit && <div className="invite-card"><NestMark name={nest.name} url={icon} size={56} /><div><strong>{nest.name}</strong>{nest.description && <p className="muted small">{nest.description}</p>}</div></div>}
      {canEdit && (
        <>
          <div className="avatar-edit">
            <NestMark name={nest.name} url={icon} size={64} />
            <label className="ghost file-label">{busy ? "Saving..." : icon ? "Change picture" : "Add a picture"}<input type="file" accept="image/*" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void changePicture(f); }} /></label>
            {icon && <button className="link small" disabled={busy} onClick={() => void changePicture(null)}>Remove</button>}
          </div>
          <p className="muted small">A logo of any shape works. The whole picture is shown, with nothing cut off.</p>
          <label className="field"><span className="field-top">Name<span className="field-count">{name.length}/{MAX_NEST_NAME}</span></span><input className="input" maxLength={MAX_NEST_NAME} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Description, shown to people you invite</span><textarea className="input bio-input" maxLength={300} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          {!nest.home && (
            <div className="approval">
              <label className="check-row"><input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} />Approve new members</label>
              <p className="muted small">People with an invite ask to join, and wait until someone who can manage invites lets them in.</p>
            </div>
          )}
          <button className="button block" disabled={!name.trim()} onClick={() => void run(() => updateNest(token, nest.id, { name, description, ...(nest.home ? {} : { approval }) }), () => onDone("Nest updated."))}>Save</button>
        </>
      )}
      {err && <p className="error small">{err}</p>}
      {nest.owner && (
        <div className="danger-zone">
          <h4 className="stats-h">Hand over this nest</h4>
          <p className="muted small">The new owner can do everything you can. You stay on as an admin.</p>
          <div className="inline">
            <select className="input" aria-label="New owner" value={heir} onChange={(e) => setHeir(e.target.value)}><option value="">Choose a member</option>{roster.filter((r) => r.id !== myId).map((r) => <option key={r.id} value={r.id}>{r.displayName}{r.username ? ` (@${r.username})` : ""}</option>)}</select>
            <button className="button" disabled={!heir} onClick={() => { if (window.confirm(`Hand ${nest.name} over? Only the new owner can hand it back.`)) void run(() => transferNest(token, nest.id, heir), () => { onDone("Nest handed over."); onClose(); }); }}>Hand over</button>
          </div>
          {!nest.home && (
            <>
              <h4 className="stats-h">Delete this nest</h4>
              <p className="muted small">Every channel, message and file in it goes for good. Type <strong>{nest.name}</strong> to confirm.</p>
              <div className="inline"><input className="input" aria-label="Type the nest's name to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                <button className="button danger" disabled={confirm !== nest.name} onClick={() => void run(() => deleteNest(token, nest.id, confirm), () => onGone(`${nest.name} was deleted.`))}>Delete</button></div>
            </>
          )}
        </div>
      )}
      {!nest.owner && <button className="link center danger" onClick={() => { if (window.confirm(`Leave ${nest.name}? You will need an invite to come back.`)) void run(() => leaveNest(token, nest.id), () => onGone(`You left ${nest.name}.`)); }}>Leave this nest</button>}
      <button className="link center close-row" onClick={onClose}>Close</button>
    </Modal>
  );
}

// ---------- when there is nothing to show ----------
export function NoNest({ nest, onAdd, onMenu }: { nest: Nest | null; onAdd: () => void; onMenu: () => void }) {
  return (
    <main className="main no-nest">
      <button className="nav-toggle" aria-label="Your nests and channels" onClick={onMenu}><IconBack /></button>
      <div>
        <img src={`/sparrow/pip/svg/${nest ? "pip-sleepy" : "pip-curious"}.svg`} alt="" width={128} height={128} />
        {nest ? (
          <><h2>{nest.name} is closed</h2><p className="muted">The people who look after this Sparrow have closed this nest for now.</p>{nest.closedReason && <p className="quote">{nest.closedReason}</p>}</>
        ) : (
          <><h2>No nest yet</h2><p className="muted">You need an invite to join one. Paste a link from someone you know to get started.</p><button className="button" onClick={onAdd}>Join a nest</button></>
        )}
      </div>
    </main>
  );
}
