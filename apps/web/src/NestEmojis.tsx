// Adding your own emojis and stickers to a nest, and removing them.
import { useState } from "react";
import { PREMIUM_EMOJIS, emojiNameFrom, isEmojiName, type EmojiKind, type NestEmoji } from "@sparrow/shared";
import { addEmoji, discardUpload, fileHref, removeEmoji, uploadFile, type EmojiList, type Profile } from "./api";
import { Modal, errorText } from "./Panels";
import { PremiumBox } from "./Premium";
import { store } from "./store";
import { shrinkEmoji } from "./upload";

const KINDS: { kind: EmojiKind; title: string; one: string; hint: string }[] = [
  { kind: "emoji", title: "Emojis", one: "emoji", hint: "Small pictures for messages and reactions. Type the name between colons to use one." },
  { kind: "sticker", title: "Stickers", one: "sticker", hint: "Bigger pictures, sent on their own." }
];

export function EmojiManager({ token, nestName, list, canManage, profile, onChanged, onClose }: {
  token: string; nestName: string; list: EmojiList; canManage: boolean; profile: Profile; onChanged: () => Promise<void>; onClose: () => void;
}) {
  const [kind, setKind] = useState<EmojiKind>("emoji");
  const [file, setFile] = useState<{ file: File; preview: string } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const k = KINDS.find((x) => x.kind === kind)!;
  const here = list.items.filter((e) => e.kind === kind);
  const elsewhere = list.elsewhere.filter((e) => e.kind === kind);
  const used = here.filter((e) => e.mine).length + elsewhere.length;

  function clear() { if (file) URL.revokeObjectURL(file.preview); setFile(null); setName(""); setErr(""); }
  async function choose(picked: File | undefined) {
    if (!picked) return;
    clear();
    try {
      const small = await shrinkEmoji(picked, kind);
      setFile({ file: small, preview: URL.createObjectURL(small) });
      setName(emojiNameFrom(picked.name));
    } catch (e) { setErr(errorText(e, "That file is not an image Sparrow can read")); }
  }
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr("");
    try { await work(); await onChanged(); return true; } catch (e) { setErr(errorText(e, "That did not work")); return false; } finally { setBusy(false); }
  }
  async function add() {
    if (!file) return;
    const ok = await run(async () => {
      const { id } = await uploadFile(token, file.file, file.file.name);
      try { await addEmoji(token, kind, name, id); } catch (e) { void discardUpload(token, id).catch(() => {}); throw e; }
    });
    if (ok) clear();
  }
  const row = (e: NestEmoji & { nestName?: string }) => (
    <li key={e.id}>
      <img className={e.kind === "emoji" ? "emoji-thumb" : "sticker-thumb"} src={fileHref(e.url)} alt="" />
      <span className="grow"><strong>{e.kind === "emoji" ? `:${e.name}:` : e.name}</strong><span className="muted small">{e.nestName ? `in ${e.nestName}` : e.mine ? "Added by you" : `Added by ${e.addedBy ?? "a former member"}`}</span></span>
      {(e.mine || canManage) && <button className="ghost" disabled={busy} aria-label={`Remove ${e.name}`} onClick={() => { if (window.confirm(`Remove ${e.name}? Nobody will be able to use it any more.`)) void run(() => removeEmoji(token, e.id)); }}>Remove</button>}
    </li>
  );
  return (
    <Modal title="Emojis and stickers" onClose={onClose}>
      <div className="emoji-tabs" role="tablist">{KINDS.map((x) => <button key={x.kind} role="tab" aria-selected={x.kind === kind} disabled={busy} onClick={() => { clear(); setKind(x.kind); }}>{x.title}</button>)}</div>
      <p className="muted small">{k.hint} Everyone in {nestName} can use what you add here.</p>
      {used >= list.limit ? (
        <>
          <p>You have used all {list.limit} of your {k.title.toLowerCase()}.{list.limit < PREMIUM_EMOJIS && !store() ? ` With Songbird you can add up to ${PREMIUM_EMOJIS}.` : ""}</p>
          {list.limit < PREMIUM_EMOJIS && <PremiumBox token={token} profile={profile} />}
        </>
      ) : file ? (
        <form className="emoji-add" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <img className="sticker-thumb" src={file.preview} alt="Preview" />
          <label className="field grow"><span>Name</span><input className="input" autoFocus maxLength={32} value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]+/g, "_"))} /></label>
          <button className="button" disabled={busy || !isEmojiName(name)}>{busy ? "Adding..." : "Add"}</button>
          <button type="button" className="ghost" disabled={busy} onClick={clear}>Cancel</button>
        </form>
      ) : (
        <div className="emoji-add">
          <label className="button file-label">Upload {k.one === "emoji" ? "an emoji" : "a sticker"}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden aria-label={`Upload a ${k.one}`} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} /></label>
          <span className="muted small">{used} of {list.limit} used</span>
        </div>
      )}
      {err && <p className="error small">{err}</p>}
      {here.length ? <ul className="emoji-list">{here.map(row)}</ul> : <p className="muted">Nobody has added {kind === "emoji" ? "an emoji" : "a sticker"} to this nest yet.</p>}
      {elsewhere.length > 0 && <><h4 className="stats-h">Yours in other nests</h4><ul className="emoji-list">{elsewhere.map(row)}</ul></>}
      <button className="link center close-row" onClick={onClose}>Close</button>
    </Modal>
  );
}
