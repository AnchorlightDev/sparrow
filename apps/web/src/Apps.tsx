// The apps in a nest. Everyone can see the list. People with Manage apps add and change them.
import { useEffect, useRef, useState } from "react";
import { MAX_APPS, MAX_APP_NAME, type NestApp } from "@sparrow/shared";
import { addApp, changeApp, discardUpload, fileHref, listApps, newAppLink, removeApp, testApp, uploadFile, type AppFields, type Channel } from "./api";
import { Modal, errorText } from "./Panels";
import { IconPlug, whenOf } from "./ui";
import { cropPicture } from "./upload";

export function AppPicture({ url, size = 40 }: { url: string | null; size?: number }) {
  return <span className="avatar-wrap" style={{ width: size, height: size }}>{url ? <img className="avatar" src={fileHref(url)} alt="" width={size} height={size} /> : <span className="avatar app-picture"><IconPlug /></span>}</span>;
}

// A link that is only ever shown once.
export function SecretLink({ url, label }: { url: string; label: string }) {
  const [state, setState] = useState<"" | "copied" | "blocked">("");
  async function copy() { try { await navigator.clipboard.writeText(url); setState("copied"); } catch { setState("blocked"); } }
  return <>
    <div className="inline invite-link"><input className="input" readOnly value={url} aria-label={label} onFocus={(e) => e.target.select()} /><button type="button" className="button" onClick={() => void copy()}>{state === "copied" ? "Copied" : "Copy"}</button></div>
    {state === "blocked" && <p className="error small">Copying is blocked here. Press and hold the link to copy it.</p>}
  </>;
}

export function AppsDialog({ token, nestName, channels, canManage, canMention, onClose }: { token: string; nestName: string; channels: Channel[]; canManage: boolean; canMention: boolean; onClose: () => void }) {
  const [list, setList] = useState<NestApp[] | null>(null);
  const [editing, setEditing] = useState<NestApp | "new" | null>(null);
  const [link, setLink] = useState<{ id: string; name: string; url: string; fresh: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const load = () => listApps(token).then(setList, (e) => setErr(errorText(e, "Could not load the apps")));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(work: () => Promise<unknown>, after = "") {
    setBusy(true); setErr(""); setDone("");
    try { await work(); setDone(after); void load(); } catch (e) { setErr(errorText(e, "That did not work")); } finally { setBusy(false); }
  }

  if (link) return (
    <Modal title={link.fresh ? `${link.name} is ready` : `New link for ${link.name}`} onClose={onClose}>
      <p>Copy this link now. Sparrow only shows it once.</p>
      <SecretLink url={link.url} label="Link for the app" />
      <p className="muted small">Anyone with this link can post as {link.name}, so treat it like a password. {link.fresh ? "If it ever gets out, make a new one." : "The old link no longer works."}</p>
      <h4 className="stats-h">What to do with it</h4>
      <p className="small"><strong>GitHub:</strong> in your repository, open Settings, Webhooks, Add webhook. Paste the link as the Payload URL and choose application/json.</p>
      <p className="small"><strong>Anything else:</strong> send it JSON with a <code className="inline-code">message</code>. You can add a <code className="inline-code">title</code>, <code className="inline-code">link</code> and <code className="inline-code">colour</code>.</p>
      {err && <p className="error small">{err}</p>}{done && <p className="small" role="status">{done}</p>}
      <button className="ghost block" disabled={busy} onClick={() => void run(() => testApp(token, link.id), "Sent. Look in the channel.")}>Send a test message</button>
      <button className="button block" onClick={() => { setLink(null); setDone(""); setErr(""); }}>I have copied it</button>
    </Modal>
  );
  if (editing) return <AppForm token={token} app={editing === "new" ? null : editing} channels={channels} canMention={canMention} onClose={onClose} onBack={() => setEditing(null)}
    onSaved={(made) => { setEditing(null); setErr(""); setDone(made ? "" : "Saved."); if (made) setLink({ ...made, fresh: true }); void load(); }} />;
  return (
    <Modal title="Apps" onClose={onClose}>
      <p className="muted small">Apps post messages in {nestName}, such as news from a website or a game server. They can only post. They cannot read messages or see who is here.</p>
      {canManage && <button className="button block" disabled={!list || list.length >= MAX_APPS} onClick={() => setEditing("new")}>Add an app</button>}
      {canManage && list && list.length >= MAX_APPS && <p className="muted small">This nest has {MAX_APPS} apps, which is the most it can have.</p>}
      {err && <p className="error small">{err}</p>}{done && <p className="small" role="status">{done}</p>}
      {!list ? !err && <p className="muted">Loading...</p> : !list.length ? <p className="muted">There are no apps in this nest.</p> : (
        <ul className="emoji-list app-list">{list.map((a) => (
          <li key={a.id}>
            <AppPicture url={a.pictureUrl} />
            <div className="grow">
              <strong>{a.name}</strong>
              <span className="muted small">{a.channel ? `Posts in #${a.channel.name}` : canManage ? "Its channel was deleted, or is hidden from you" : "Posts in a channel you cannot see"}{a.mentions && ", and can notify people"}. Added by {a.addedBy ?? "a former member"}. {a.lastUsedAt ? `Last posted ${whenOf(a.lastUsedAt)}.` : "Has not posted yet."}</span>
              {a.switchedOff && <span className="error small">Switched off by the people who run Sparrow.</span>}
              {canManage && <p className="event-manage">
                <button className="link small" disabled={busy} onClick={() => setEditing(a)}>Edit</button>
                {!a.switchedOff && <button className="link small" disabled={busy} onClick={() => void run(() => testApp(token, a.id), `${a.name} sent a test message.`)}>Test</button>}
                <button className="link small" disabled={busy} onClick={() => { if (window.confirm(`Make a new link for ${a.name}? The one it uses now stops working straight away.`)) void run(async () => { const url = await newAppLink(token, a.id); setLink({ id: a.id, name: a.name, url, fresh: false }); }); }}>New link</button>
                <button className="link small danger" disabled={busy} onClick={() => { if (window.confirm(`Remove ${a.name}? Its link stops working for good. Messages it has sent stay.`)) void run(() => removeApp(token, a.id), `${a.name} was removed.`); }}>Remove</button>
              </p>}
            </div>
          </li>
        ))}</ul>
      )}
      <button className="link center close-row" onClick={onClose}>Close</button>
    </Modal>
  );
}

function AppForm({ token, app, channels, canMention, onSaved, onBack, onClose }: { token: string; app: NestApp | null; channels: Channel[]; canMention: boolean; onSaved: (made: { id: string; name: string; url: string } | null) => void; onBack: () => void; onClose: () => void }) {
  const open = channels.filter((c) => c.kind !== "thread" && (c.canPost !== false || c.id === app?.channel?.id));
  const [f, setF] = useState({ name: app?.name ?? "", channelId: app ? app.channel?.id ?? "" : open[0]?.id ?? "", mentions: app?.mentions ?? false });
  const [picture, setPicture] = useState<{ file: File; preview: string } | null | undefined>(undefined); // undefined: leave it as it is
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const preview = useRef(""); // so the browser can let go of it
  useEffect(() => () => URL.revokeObjectURL(preview.current), []);
  async function choose(file: File) {
    setErr("");
    try {
      const small = await cropPicture(file, "avatar");
      URL.revokeObjectURL(preview.current);
      setPicture({ file: small, preview: preview.current = URL.createObjectURL(small) });
    } catch { setErr("That file is not an image Sparrow can read."); }
  }
  async function save() {
    setBusy(true); setErr("");
    let uploaded = "";
    try {
      if (picture) uploaded = (await uploadFile(token, picture.file, picture.file.name)).id;
      const fields: AppFields = { ...f, ...(picture === undefined ? {} : { attachmentId: uploaded || null }) };
      if (app) { await changeApp(token, app.id, fields); onSaved(null); }
      else onSaved({ ...await addApp(token, fields), name: f.name.trim() });
    } catch (e) {
      if (uploaded) void discardUpload(token, uploaded).catch(() => {});
      setErr(errorText(e, "Could not save the app")); setBusy(false);
    }
  }
  const shown = picture === undefined ? app?.pictureUrl ?? null : null;
  return (
    <Modal title={app ? `Edit ${app.name}` : "Add an app"} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="avatar-edit">
          {picture ? <img className="avatar" src={picture.preview} alt="" width={56} height={56} /> : <AppPicture url={shown} size={56} />}
          <label className="ghost file-label">{picture || shown ? "Change picture" : "Add a picture"}<input type="file" accept="image/*" hidden disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void choose(file); }} /></label>
          {(picture || shown) && <button type="button" className="link small" disabled={busy} onClick={() => setPicture(app?.pictureUrl ? null : undefined)}>Remove</button>}
        </div>
        <label className="field"><span>Name, shown on its messages</span><input className="input" autoFocus required maxLength={MAX_APP_NAME} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>Posts in</span><select className="input" required value={f.channelId} onChange={(e) => setF({ ...f, channelId: e.target.value })}>
          {!f.channelId && <option value="">Choose a channel</option>}
          {open.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select></label>
        {(canMention || app?.mentions) && <>
          <label className="check-row"><input type="checkbox" checked={f.mentions} onChange={(e) => setF({ ...f, mentions: e.target.checked })} />Let it notify people</label>
          <p className="muted small">When it writes @everyone or someone's @username, they are told. Leave this off unless you trust whatever has the link.</p>
        </>}
        <p className="muted small">The nest's word and link filters and slow mode apply to it too.</p>
        {err && <p className="error small">{err}</p>}
        <button className="button block" disabled={busy || !f.name.trim() || !f.channelId}>{busy ? "Saving..." : app ? "Save" : "Add and get the link"}</button>
      </form>
      <button className="link center" onClick={onBack}>Back</button>
    </Modal>
  );
}
