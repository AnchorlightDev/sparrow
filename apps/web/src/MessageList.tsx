import { withoutOffer } from "./store";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type MutableRefObject } from "react";
import type { Attachment, ChatMessage } from "@sparrow/shared";
import { customEmojiName, messageTooLong, plainText, splitJoinMessage } from "@sparrow/shared";
import { fileHref } from "./api";
import { AppPicture } from "./Apps";
import { CustomEmoji, StickerView } from "./customEmoji";
import { EmojiPicker } from "./emoji";
import { FormatBar, formatKey } from "./FormatBar";
import { PollCard } from "./Polls";
import { Avatar, IconEyeOff, IconFile, IconFlag, IconMore, IconPencil, IconReply, IconSmile, IconThread, IconTrash, dayOf, mentionsMe, renderRich, roleStyle, sizeOf, timeOf, whenOf } from "./ui";

const GROUP_MS = 7 * 60 * 1000;

function Files({ files, onZoom }: { files: Attachment[]; onZoom: (a: Attachment) => void }) {
  const [shown, setShown] = useState<string[]>([]);
  return (
    <div className="files">
      {files.map((a) => {
        const src = fileHref(a.url);
        // Not even downloaded until someone asks to see it.
        if (a.hidden && !shown.includes(a.id)) return (
          <button key={a.id} className="file-hidden" onClick={() => setShown((ids) => [...ids, a.id])}>
            <IconEyeOff /><strong>Hidden {a.mime.startsWith("video/") ? "video" : "picture"}</strong><span className="small">Tap to show</span>
          </button>
        );
        if (a.mime.startsWith("image/")) return (
          <button key={a.id} className="file-image" onClick={() => onZoom(a)} title={a.filename}
            style={a.width && a.height ? { aspectRatio: `${a.width} / ${a.height}`, width: Math.min(a.width, 400, (320 * a.width) / a.height) } : undefined}>
            <img src={src} alt={a.filename} />
          </button>
        );
        if (a.mime.startsWith("video/")) return <video key={a.id} className="file-video" controls preload="metadata" src={src} />;
        if (a.mime.startsWith("audio/")) return <audio key={a.id} controls preload="metadata" src={src} />;
        return <a key={a.id} className="file-card" href={src} rel="noopener noreferrer"><IconFile /><span className="upload-name">{a.filename}</span><span className="muted small">{sizeOf(a.size)}</span></a>;
      })}
    </div>
  );
}

export function MessageList(p: {
  messages: ChatMessage[]; me: { id: string; username: string | null } | null; canManage: boolean; songbird: boolean; ignored: string[];
  look: (id: string) => { color: string | null; avatarUrl: string | null; name: string | null };
  onVote: (m: ChatMessage, options: number[]) => void; onEndPoll: (m: ChatMessage) => void;
  hasMore: boolean; hasNewer: boolean; dividerId: string | null; target: { id: string; n: number } | null; atBottom: MutableRefObject<boolean>;
  editingId: string; intro: string; canThread: boolean;
  onOlder: () => void; onNewer: () => void; onBottom: () => void; onPresent: () => void; onJump: (id: string) => void;
  onEditStart: (m: ChatMessage) => void; onEditDone: (m: ChatMessage, content: string | null) => void;
  onReact: (m: ChatMessage, emoji: string) => void; onReply: (m: ChatMessage) => void; onThread: (m: ChatMessage) => void;
  onReport: (m: ChatMessage) => void; onDelete: (m: ChatMessage) => void; onUnignore: (id: string) => void;
  onMenu: (e: MouseEvent, m: ChatMessage) => void; onUserMenu: (e: MouseEvent, id: string, name: string) => void; onProfile: (id: string) => void;
}) {
  const { messages, me, atBottom } = p;
  const box = useRef<HTMLDivElement>(null);
  const before = useRef({ first: "", height: 0, newer: false });
  const view = useRef(0); // height of the list when it last scrolled
  const [picker, setPicker] = useState("");
  const [zoom, setZoom] = useState<Attachment | null>(null);
  const [away, setAway] = useState(false);

  // Keep the reader's place: pinned to the newest message if they were there,
  // otherwise exactly where they were when older messages load in above.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const was = before.current;
    const first = messages[0]?.id ?? "";
    if (atBottom.current && !was.newer) el.scrollTop = el.scrollHeight;
    else if (first !== was.first && messages.some((m) => m.id === was.first)) el.scrollTop += el.scrollHeight - was.height;
    before.current = { first, height: el.scrollHeight, newer: p.hasNewer };
    if (p.hasMore && messages.length && el.scrollHeight <= el.clientHeight) p.onOlder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, p.hasNewer]);

  useLayoutEffect(() => {
    if (!p.target) return;
    const row = box.current?.querySelector<HTMLElement>(`[data-id="${p.target.id}"]`);
    if (!row) return;
    atBottom.current = false;
    row.scrollIntoView({ block: "center" });
    row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
    onScroll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.target]);

  // Pictures, the composer growing or the window resizing must not push the
  // newest message out of view.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { view.current = el.clientHeight; if (atBottom.current) el.scrollTop = el.scrollHeight; });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [atBottom]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setZoom(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  function onScroll() {
    const el = box.current;
    if (!el) return;
    // The keyboard opening or the message box growing also moves the list. That is
    // not the reader scrolling away, so stay with the newest message.
    const resized = el.clientHeight !== view.current;
    view.current = el.clientHeight;
    if (resized && atBottom.current && !p.hasNewer) el.scrollTop = el.scrollHeight;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = left < 40 && !p.hasNewer;
    setAway(left > 600 || p.hasNewer);
    if (el.scrollTop < 300 && p.hasMore) p.onOlder();
    if (left < 300 && p.hasNewer) p.onNewer();
    if (atBottom.current) p.onBottom();
  }

  return (
    <div className="messages-wrap">
      <div className="messages" ref={box} onScroll={onScroll} tabIndex={0} aria-label="Messages">
        <div>
          {p.hasMore ? <p className="muted small center-line">Loading earlier messages...</p> : <p className="channel-intro">{p.intro}</p>}
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
            const isNew = m.id === p.dividerId;
            const lines = (<>
              {newDay && <div className="day-line"><span>{dayOf(m.createdAt)}</span></div>}
              {isNew && <div className="day-line new"><span>New</span></div>}
            </>);
            const joined = m.system ? splitJoinMessage(m.content) : null;
            if (m.system) return <div key={m.id} data-id={m.id}>{lines}<div className="sys-msg"><span className="sys-arrow">&#8594;</span><span className="sys-text">{joined ? <>{joined.before}<button className="sys-name" aria-label={`${joined.name}'s profile`} onClick={() => p.onProfile(m.authorId)} onContextMenu={(e) => p.onUserMenu(e, m.authorId, m.authorName)}>{joined.name}</button>{joined.after}</> : m.content}</span><span className="sys-time">{timeOf(m.createdAt)}</span></div></div>;
            if (p.ignored.includes(m.authorId)) return <div key={m.id} data-id={m.id}>{lines}<div className="ignored-msg"><span className="muted small">Message hidden.</span> <button className="link small" onClick={() => p.onUnignore(m.authorId)}>Unblock {m.authorName}</button></div></div>;
            const mine = m.authorId === me?.id;
            const grouped = !!prev && !newDay && !isNew && !m.replyTo && !prev.system && prev.authorId === m.authorId && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < GROUP_MS;
            const look = p.look(m.authorId);
            return (
              <div key={m.id} data-id={m.id}>
                {lines}
                <div className={`msg${grouped ? " grouped" : ""}${mine ? " mine" : ""}${mentionsMe(m, me) ? " mention-hit" : ""}`} onContextMenu={(e) => p.onMenu(e, m)}>
                  {m.replyTo && (
                    <button className="reply-line" disabled={m.replyTo.deleted} onClick={() => p.onJump(m.replyTo!.id)}>
                      <IconReply />{m.replyTo.deleted ? <em>Original message was deleted</em> : <><strong>{m.replyTo.authorName}</strong><span>{plainText(m.replyTo.content) || "Attachment"}</span></>}
                    </button>
                  )}
                  {grouped ? <time className="msg-gutter" title={whenOf(m.createdAt)}>{timeOf(m.createdAt)}</time>
                    : m.app ? <AppPicture url={m.app.pictureUrl} />
                    : <button className="avatar-btn" aria-label={`${m.authorName}'s profile`} onClick={() => p.onProfile(m.authorId)}><Avatar id={m.authorId} url={look.avatarUrl} /></button>}
                  <div className="msg-body">
                    {!grouped && (
                      <div className="msg-head">
                        {m.app ? <><span className="author">{m.authorName}</span><span className="app-tag">App</span></> : <button className="author author-link" style={roleStyle(look.color)} onClick={() => p.onProfile(m.authorId)} onContextMenu={(e) => p.onUserMenu(e, m.authorId, m.authorName)}>{m.authorName}</button>}
                        <time className="time" title={whenOf(m.createdAt)}>{timeOf(m.createdAt)}</time>
                        {m.pinned && <span className="pin-tag">pinned</span>}
                      </div>
                    )}
                    {m.card && <div className="card-title" style={m.card.colour ? { borderColor: m.card.colour } : undefined}>{m.card.link ? <a href={m.card.link} target="_blank" rel="noopener noreferrer nofollow">{m.card.title}</a> : m.card.title}</div>}
                    {p.editingId === m.id ? <EditBox m={m} songbird={p.songbird} onDone={p.onEditDone} />
                      : (m.content || m.editedAt) && <div className="content">{renderRich(m.content, me?.username ?? null)}{m.editedAt && <span className="edited" title={whenOf(m.editedAt)}> (edited)</span>}</div>}
                    {m.poll && <PollCard poll={m.poll} question={m.content} myId={me?.id ?? ""} nameOf={(id) => p.look(id).name ?? "Former member"} canEnd={mine || p.canManage} onVote={(o) => p.onVote(m, o)} onEnd={() => p.onEndPoll(m)} />}
                    {m.sticker && <StickerView sticker={m.sticker} />}
                    {!!m.attachments?.length && <Files files={m.attachments} onZoom={setZoom} />}
                    {!!m.reactions?.length && (
                      <div className="reactions">
                        {m.reactions.map((r) => (
                          <button key={r.emoji} className={`reaction${me && r.userIds.includes(me.id) ? " mine" : ""}`} onClick={() => p.onReact(m, r.emoji)}>
                            <span>{customEmojiName(r.emoji) ? <CustomEmoji name={customEmojiName(r.emoji)!} /> : r.emoji}</span><span className="reaction-n">{r.count}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {m.thread && <button className="thread-chip" onClick={() => p.onThread(m)}><IconThread /><strong>{m.thread.name}</strong><span>{m.thread.count === 1 ? "1 message" : `${m.thread.count} messages`}</span></button>}
                  </div>
                  <div className={picker === m.id ? "msg-actions open" : "msg-actions"}>
                    <button className="msg-act" title="React" aria-label="React" onClick={() => setPicker(m.id)}><IconSmile /></button>
                    <button className="msg-act" title="Reply" aria-label="Reply" onClick={() => p.onReply(m)}><IconReply /></button>
                    {(p.canThread || m.thread) && <button className="msg-act" title={m.thread ? "Open thread" : "Start a thread"} aria-label="Thread" onClick={() => p.onThread(m)}><IconThread /></button>}
                    {mine ? !m.sticker && !m.poll && <button className="msg-act" title="Edit" aria-label="Edit" onClick={() => p.onEditStart(m)}><IconPencil /></button>
                      : <button className="msg-act" title="Report" aria-label="Report" onClick={() => p.onReport(m)}><IconFlag /></button>}
                    {(mine || p.canManage) && <button className="msg-act danger" title="Delete" aria-label="Delete" onClick={() => p.onDelete(m)}><IconTrash /></button>}
                    <button className="msg-act" title="More" aria-label="More" onClick={(e) => p.onMenu(e, m)}><IconMore /></button>
                  </div>
                  {picker === m.id && <EmojiPicker onClose={() => setPicker("")} onPick={(c) => { p.onReact(m, c); setPicker(""); }} />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {away && <button className="to-present" onClick={() => { atBottom.current = true; if (p.hasNewer) p.onPresent(); else if (box.current) box.current.scrollTop = box.current.scrollHeight; }}>Jump to latest</button>}
      {zoom && (
        <div className="lightbox" role="dialog" aria-label={zoom.filename} onClick={() => setZoom(null)}>
          <img src={fileHref(zoom.url)} alt={zoom.filename} onClick={(e) => e.stopPropagation()} />
          <a className="link" href={fileHref(zoom.url)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>Open original</a>
        </div>
      )}
    </div>
  );
}

function EditBox({ m, songbird, onDone }: { m: ChatMessage; songbird: boolean; onDone: (m: ChatMessage, content: string | null) => void }) {
  const [text, setText] = useState(m.content);
  const tooLong = withoutOffer(messageTooLong(text.trim(), songbird, m.content));
  const box = useRef<HTMLTextAreaElement>(null);
  const save = () => tooLong ? undefined : onDone(m, text.trim() && text.trim() !== m.content ? text.trim() : null);
  return (
    <div className="edit-box">
      <FormatBar box={box} onText={setText} />
      <textarea ref={box} className="input" autoFocus rows={Math.min(8, text.split("\n").length)} value={text} aria-label="Edit message"
        onFocus={(e) => e.target.setSelectionRange(text.length, text.length)} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.nativeEvent.isComposing || formatKey(e, setText)) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === "Escape") onDone(m, null); }} />
      {tooLong && <p className="error small" role="alert">Too long: {tooLong}</p>}
      <div className="edit-actions"><button className="msg-act" disabled={!!tooLong} onClick={save}>Save</button><button className="msg-act" onClick={() => onDone(m, null)}>Cancel</button></div>
    </div>
  );
}
