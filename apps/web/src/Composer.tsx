import { withoutOffer } from "./store";
import { useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { FREE_MESSAGE_WORDS, MAX_ATTACHMENTS, SONGBIRD_MESSAGE_WORDS, messageTooLong, wordCount, type Attachment, type ChatMessage, type NestEmoji } from "@sparrow/shared";
import { NestEmojis } from "./customEmoji";
import { discardUpload, fileHref, type RosterMember } from "./api";
import { isEmpty, type Draft, type Upload } from "./drafts";
import { EmojiPicker, findEmoji } from "./emoji";
import { FormatBar, formatKey } from "./FormatBar";
import { errorText } from "./text";
import { prepareAndUpload } from "./upload";
import { Avatar, IconAttach, IconClose, IconFile, IconFormat, IconPlus, IconPoll, IconSend, IconSmile, sizeOf } from "./ui";

// Kept outside React so an unfinished message, and an upload still running,
// survive switching channels.
const drafts = new Map<string, Draft>();
export function draftFor(channelId: string): Draft {
  let d = drafts.get(channelId);
  if (!d) { d = { text: "", uploads: [], reply: null, replyPing: true }; drafts.set(channelId, d); }
  return d;
}
export function clearDrafts(): void { drafts.clear(); }

export function Composer({ channelId, label, disabled, token, roster, mayPingAll, songbird, onSend, onSticker, onPoll, onTyping, onEditLast, onProblem }: {
  channelId: string; label: string; disabled: boolean; token: string; roster: RosterMember[]; mayPingAll: boolean; songbird: boolean;
  onSend: (draft: Draft) => boolean; onSticker: (s: NestEmoji, draft: Draft) => boolean; onPoll: () => void; onTyping: () => void; onEditLast: () => void; onProblem: (text: string) => void;
}) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const d = draftFor(channelId);
  const added = useContext(NestEmojis).items;
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState(false); // some of the text is selected
  const [format, setFormat] = useState(false); // the buttons were asked for, so they stay
  const [caret, setCaret] = useState(d.text.length);
  const [pick, setPick] = useState(0);
  const [hidden, setHidden] = useState(-1); // caret position where suggestions were dismissed
  const [emoji, setEmoji] = useState(false);
  const [more, setMore] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);

  // main.tsx holds back automatic reloads while something is being written.
  useEffect(() => { (window as unknown as { __sparrowBusy?: boolean }).__sparrowBusy = [...drafts.values()].some((x) => !isEmpty(x)); });
  // Fit the box to its text. The row is held at its size while measuring, or the
  // messages above would jump. Once the text wraps, phones give it the full width
  // (see .tall), and keep it that way until the box is empty so it cannot flicker.
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const el = box.current, row = el?.parentElement;
    if (!el || !row) return;
    const fit = () => {
      row.style.minHeight = `${row.offsetHeight}px`;
      el.style.height = "auto";
      const need = el.scrollHeight;
      el.style.height = `${Math.min(need, 220)}px`;
      row.style.minHeight = "";
      setTall((was) => !!d.text && (was || need > 48));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [d.text, tall]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!disabled && window.matchMedia("(pointer: fine)").matches) box.current?.focus(); }, [d.reply, disabled]);

  function setText(text: string, at = text.length) { d.text = text; setCaret(at); setPick(0); redraw(); }
  function insert(text: string, from = caret, to = caret) {
    setText(d.text.slice(0, from) + text + d.text.slice(to), from + text.length);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(from + text.length, from + text.length); });
  }

  // ---------- suggestions ----------
  const typed = d.text.slice(0, caret);
  const at = /(?:^|[\s(])@([a-z0-9_]*)$/i.exec(typed);
  const colon = /(?:^|\s):([a-z0-9_]{2,})$/i.exec(typed);
  const word = (at?.[1] ?? colon?.[1] ?? "").toLowerCase();
  const start = caret - word.length - 1;
  let options: { key: string; label: string; hint: string; value: string; member?: RosterMember; picture?: string }[] = [];
  if (at && hidden !== caret) {
    options = roster.filter((m) => m.username && (m.username.includes(word) || m.displayName.toLowerCase().includes(word)))
      .sort((a, b) => Number(b.username!.startsWith(word)) - Number(a.username!.startsWith(word))).slice(0, 7)
      .map((m) => ({ key: m.id, label: m.displayName, hint: `@${m.username}`, value: `@${m.username} `, member: m }));
    if (mayPingAll) for (const [n, hint] of [["everyone", "Notify every member"], ["here", "Notify everyone who is online"]] as const) if (n.startsWith(word)) options.push({ key: n, label: `@${n}`, hint, value: `@${n} ` });
  } else if (colon && hidden !== caret) {
    const own = (added ?? []).filter((e) => e.kind === "emoji" && e.name.includes(word)).sort((a, b) => Number(b.name.startsWith(word)) - Number(a.name.startsWith(word))).slice(0, 5);
    options = [...own.map((e) => ({ key: e.id, label: "", hint: `:${e.name}:`, value: `:${e.name}: `, picture: e.url })),
      ...findEmoji(word, 8 - own.length).map((e) => ({ key: e.char, label: e.char, hint: `:${e.names[0]}:`, value: `${e.char} ` }))];
  }
  const choose = (i: number) => { const o = options[i]; if (o) insert(o.value, start, caret); };

  // ---------- files ----------
  function addFiles(files: Iterable<File>) {
    if (disabled) return;
    for (const file of files) {
      if (d.uploads.length >= MAX_ATTACHMENTS) { onProblem(`You can attach up to ${MAX_ATTACHMENTS} files.`); break; }
      const up: Upload = { key: crypto.randomUUID?.() ?? String(Math.random()), name: file.name || "file", size: file.size, preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined };
      d.uploads.push(up);
      prepareAndUpload(token, file)
        .then((a) => { if (d.uploads.includes(up)) up.done = a; else void discardUpload(token, a.id).catch(() => {}); })
        .catch((e: unknown) => { up.error = errorText(e, "Upload failed"); })
        .finally(redraw);
    }
    redraw();
  }
  function dropUpload(up: Upload) {
    d.uploads = d.uploads.filter((u) => u !== up);
    if (up.preview) URL.revokeObjectURL(up.preview);
    if (up.done) void discardUpload(token, up.done.id).catch(() => {});
    redraw();
  }

  const uploading = d.uploads.some((u) => !u.done && !u.error);
  const failed = d.uploads.some((u) => u.error);
  const tooLong = withoutOffer(messageTooLong(d.text.trim(), songbird));
  const left = (songbird ? SONGBIRD_MESSAGE_WORDS : FREE_MESSAGE_WORDS) - wordCount(d.text);
  function submit() {
    if (disabled || isEmpty(d) || tooLong) return;
    if (uploading) return onProblem("Still uploading. One moment.");
    if (failed) return onProblem("Remove the file that failed, then send.");
    const sent: Draft = { ...d, text: d.text.trim() };
    if (!onSend(sent)) return;
    Object.assign(d, { text: "", uploads: [], reply: null, replyPing: true });
    setText("");
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || formatKey(e, setText)) return;
    if (options.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((pick + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(pick); return; }
      if (e.key === "Escape") { e.preventDefault(); setHidden(caret); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); submit(); }
    else if (e.key === "ArrowUp" && !d.text) { e.preventDefault(); onEditLast(); }
    else if (e.key === "Escape" && d.reply) { d.reply = null; redraw(); }
  }

  // The plus menu: arrow keys move, Escape closes and goes back to the button.
  function onMenuKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") { e.preventDefault(); setMore(false); plus.current?.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll("button")];
    const next = items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1);
    items[(next + items.length) % items.length]?.focus();
  }

  return (
    <div className={dragging ? "composer dragging" : "composer"}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
      {options.length > 0 && (
        <ul className="suggest" role="listbox">
          {options.map((o, i) => (
            <li key={o.key} role="option" aria-selected={i === pick} className={i === pick ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); choose(i); }} onMouseEnter={() => setPick(i)}>
              {o.member && <Avatar id={o.member.id} url={o.member.avatarUrl} size={22} />}{o.picture && <img className="custom-emoji" src={fileHref(o.picture)} alt="" />}<span>{o.label}</span><span className="muted small">{o.hint}</span>
            </li>
          ))}
        </ul>
      )}
      {d.reply && (
        <div className="reply-bar">
          <span className="reply-text">Replying to <strong>{d.reply.authorName}</strong></span>
          <label><input type="checkbox" checked={d.replyPing} onChange={(e) => { d.replyPing = e.target.checked; redraw(); }} /> Notify them</label>
          <button className="msg-act" aria-label="Cancel reply" onClick={() => { d.reply = null; redraw(); }}><IconClose /></button>
        </div>
      )}
      {d.uploads.length > 0 && (
        <ul className="upload-row">
          {d.uploads.map((u) => (
            <li key={u.key} className={u.error ? "upload failed" : u.done ? "upload" : "upload busy"}>
              {u.preview ? <img src={u.preview} alt="" /> : <IconFile />}
              <span className="upload-name">{u.name}</span>
              <span className="muted small">{u.error ?? (u.done ? sizeOf(u.done.size) : "Uploading...")}</span>
              {u.done && /^(image|video)\//.test(u.done.mime) && <label className="small"><input type="checkbox" checked={!!u.hidden} onChange={(e) => { u.hidden = e.target.checked; redraw(); }} /> Hide until tapped</label>}
              <button className="msg-act" aria-label={`Remove ${u.name}`} onClick={() => dropUpload(u)}><IconClose /></button>
            </li>
          ))}
        </ul>
      )}
      {disabled && <p className="composer-note muted small">{label}</p>}
      {tooLong ? <p className="composer-note small error" role="alert">{left < 0 ? `${-left} ${left === -1 ? "word" : "words"} too long: ` : "Too long: "}{tooLong}</p>
        : left <= 100 && <p className="composer-note small muted">{left} {left === 1 ? "word" : "words"} left</p>}
      {!disabled && (format || (picked && !!d.text)) && <FormatBar box={box} onText={setText} />}
      <div className={tall ? "composer-row tall" : "composer-row"}>
        <div className="composer-more">
          <button ref={plus} className={more ? "composer-btn open" : "composer-btn"} title="Add to your message" aria-label="Add to your message" aria-haspopup="menu" aria-expanded={more} disabled={disabled} onClick={() => setMore((v) => !v)}><IconPlus /></button>
          {more && !disabled && (
            <>
              <div className="pop-backdrop" onClick={() => setMore(false)} />
              <div className="composer-menu" role="menu" aria-label="Add to your message" onKeyDown={onMenuKey}>
                <button role="menuitem" autoFocus onClick={() => { setMore(false); picker.current?.click(); }}><IconAttach />Upload files</button>
                <button role="menuitem" onClick={() => { setMore(false); onPoll(); }}><IconPoll />Start a poll</button>
                <button role="menuitemcheckbox" aria-checked={format} onClick={() => { setMore(false); setFormat(!format); box.current?.focus(); }}><IconFormat />{format ? "Hide formatting" : "Format text"}</button>
              </div>
            </>
          )}
        </div>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { if (e.target.files) addFiles([...e.target.files]); e.target.value = ""; }} />
        <textarea ref={box} rows={1} aria-label={label} disabled={disabled} value={d.text}
          onChange={(e) => { setText(e.target.value, e.target.selectionStart); if (e.target.value) onTyping(); }}
          onSelect={(e) => { const t = e.currentTarget; setCaret(t.selectionStart); setPicked(t.selectionEnd > t.selectionStart); }} onBlur={() => setPicked(false)} onKeyDown={onKey}
          onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }} />
        <button className="composer-btn" title="Emoji" aria-label="Emoji" disabled={disabled} onClick={() => setEmoji(true)}><IconSmile /></button>
        <button className="button send" aria-label="Send" onClick={submit} disabled={disabled || !!tooLong}><span>Send</span><IconSend /></button>
      </div>
      {emoji && <EmojiPicker className="above" onClose={() => setEmoji(false)} onPick={(c) => { setEmoji(false); insert(c); }}
        onSticker={(s) => { setEmoji(false); if (onSticker(s, d)) { Object.assign(d, { reply: null, replyPing: true }); redraw(); } }} />}
    </div>
  );
}
