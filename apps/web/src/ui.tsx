import { type CSSProperties, type ReactNode } from "react";
import type { ChatMessage } from "@sparrow/shared";
import { NAMED_LINK, UNDERLINE, lineOf, parseMentions, plainText } from "@sparrow/shared";
import { fileHref } from "./api";
import { CustomEmoji } from "./customEmoji";
import { pipColours } from "./pip";
import { trimLink } from "./text";

export { agoOf, timeOf } from "./text";

const NEST_COLORS = ["#B5CF72", "#788D49", "#7FB0A5", "#D9A760", "#D98680", "#8A94A6", "#C4B37A", "#9DB96B"];

function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return NEST_COLORS[hash % NEST_COLORS.length]!;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0]?.toUpperCase() ?? "");
}

// The same drawing as public/sparrow/pip/svg/pip-idle-static.svg.
const PIP = "M 0.00 0.00 L 538 181 C 582 144 608 121 647 125 C 696 124 720 142 742 173 Q 773 184 800 198 C 749 214 714 238 695 281 C 652 393 580 475 460 518 C 407 536 365 542 320 553 C 253 571 179 610 130 640 C 186 573 249 490 325 416 C 273.00 403.00 224.00 372.00 190.00 330.00 L 273.00 330.00 C 223.00 316.00 181.00 305.00 161.00 291.00 C 137.00 266.00 110.00 231.00 88.00 187.00 L 315.00 244.00 C 238.00 207.00 155.00 166.00 100.00 146.00 C 63.00 113.00 29.00 57.00 0.00 0.00 Z";
function PipAvatar({ id, size }: { id: string; size: number }) {
  const { bird, back } = pipColours(id);
  return (
    <svg className="avatar" viewBox="-180 -290 1200 1200" width={size} height={size} style={{ background: back }} aria-hidden="true">
      <path fill={bird} d={PIP} /><circle cx="668" cy="172" r="17" fill={back} />
    </svg>
  );
}

export function Avatar({ id, url, size = 40, status }: { id: string; url?: string | null; size?: number; status?: string }) {
  return (
    <span className="avatar-wrap" style={{ width: size, height: size }}>
      {url
        ? <img className="avatar" src={fileHref(url)} alt="" width={size} height={size} />
        : <PipAvatar id={id} size={size} />}
      {status && <span className={`status-dot ${status}`} title={STATUS_LABEL[status]} />}
    </span>
  );
}

// A nest's picture or initials in a circle, round like a nest. People have softer square pictures.
export function NestMark({ name, url, size = 44 }: { name: string; url?: string | null; size?: number }) {
  if (url) return <img className="nest-mark" src={fileHref(url)} alt="" width={size} height={size} />;
  return <span className="nest-mark" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.36, borderColor: colorFor(name) }}>{initials(name)}</span>;
}

export function Spark({ data }: { data: { day: string; count: number }[] }) {
  if (!data.some((d) => d.count)) return <p className="muted small">No activity yet.</p>;
  const max = Math.max(1, ...data.map((d) => d.count));
  return (
    <div className="spark">
      {data.map((d) => (
        <div key={d.day} className="spark-col" title={`${d.day}: ${d.count}`}>
          <div className="spark-bar" style={{ height: `${Math.max(3, (d.count / max) * 100)}%` }} />
        </div>
      ))}
    </div>
  );
}

// Role colours are chosen by staff for either theme; the stylesheet darkens them
// on a light background so names stay readable.
export const roleStyle = (color: string | null | undefined) => (color ? ({ "--role": color } as CSSProperties) : undefined);

export const STATUS_LABEL: Record<string, string> = { online: "Online", idle: "Idle", dnd: "Do not disturb", invisible: "Invisible", offline: "Offline" };


export function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}
export function whenOf(iso: string): string {
  return new Date(iso).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}
export function sizeOf(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

// Whether a message is aimed at me: by name, by a real @everyone, or as a reply.
export function mentionsMe(m: ChatMessage, me: { id: string; username: string | null } | null): boolean {
  if (!me || m.authorId === me.id) return false;
  if (m.app && !m.app.mentions) return false;
  return !!m.pingsAll || m.replyTo?.authorId === me.id || (!!me.username && parseMentions(m.content).usernames.includes(me.username.toLowerCase()));
}

// The words can say anything, so the site it really opens is always beside them.
function NamedLink({ words, href }: { words: string; href: string }) {
  let site = href;
  try { site = new URL(href).hostname.replace(/^www\./, ""); } catch { /* show the whole address */ }
  return <><a className="msg-link" href={href} title={href} target="_blank" rel="noopener noreferrer">{words}</a>{words.toLowerCase() !== site && words !== href && <span className="link-site"> ({site})</span>}</>;
}

export function inlineRender(text: string, myUsername: string | null, offset = 0, depth = 0): ReactNode[] {
  if (!text) return [];
  if (depth > 8) return [text];
  const specs: [string, RegExp][] = [
    ["code", /`([^`\n]+)`/],
    ["named", NAMED_LINK],
    ["bold", /\*\*([^\n]+?)\*\*/],
    ["under", UNDERLINE],
    ["strike", /~~([^\n]+?)~~/],
    ["em", /\*([^*\n]+?)\*/],
    ["emu", /(?<![a-zA-Z0-9])_([^_\n]+?)_(?![a-zA-Z0-9])/],
    ["link", /(https?:\/\/[^\s]+)/],
    ["emoji", /:((?=[0-9_]*[a-z])[a-z0-9_]{2,32}):/],
    ["mention", /(?<![a-zA-Z0-9_@.])@([a-zA-Z0-9_]{3,20})(?![a-zA-Z0-9_])/]
  ];
  let best: { type: string; m: RegExpExecArray } | null = null;
  for (const [type, re] of specs) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.m.index)) best = { type, m };
  }
  if (!best) return [text];
  const { type, m } = best;
  const link = type === "link" ? trimLink(m[1]!) : "", length = link.length || m[0].length;
  const abs = offset + m.index;
  const before = text.slice(0, m.index);
  const after = text.slice(m.index + length);
  let el: ReactNode;
  if (type === "code") el = <code className="inline-code">{m[1]}</code>;
  else if (type === "bold") el = <strong>{inlineRender(m[1]!, myUsername, abs + 2, depth + 1)}</strong>;
  else if (type === "strike") el = <s>{inlineRender(m[1]!, myUsername, abs + 2, depth + 1)}</s>;
  else if (type === "under") el = <u>{inlineRender(m[1]!, myUsername, abs + 2, depth + 1)}</u>;
  else if (type === "named") el = <NamedLink words={plainText(m[1]!)} href={m[2]!} />;
  else if (type === "em" || type === "emu") el = <em>{inlineRender(m[1]!, myUsername, abs + 1, depth + 1)}</em>;
  else if (type === "emoji") el = <CustomEmoji name={m[1]!} />;
  else if (type === "link") el = <a className="msg-link" href={link} target="_blank" rel="noopener noreferrer">{link}</a>;
  else {
    const mine = !!myUsername && m[1]!.toLowerCase() === myUsername.toLowerCase();
    el = <span className={mine ? "mention mine" : "mention"}>@{m[1]}</span>;
  }
  const parts: ReactNode[] = [];
  if (before) parts.push(before);
  parts.push(<span key={"k" + abs}>{el}</span>);
  for (const r of inlineRender(after, myUsername, offset + m.index + length, depth)) parts.push(r);
  return parts;
}

export function renderRich(content: string, myUsername: string | null): ReactNode {
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, key = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim().startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) { buf.push(lines[i]!); i++; }
      i++;
      blocks.push(<pre className="code-block" key={key++}><code>{buf.join("\n")}</code></pre>);
      continue;
    }
    if (line.startsWith("> ")) {
      const buf: string[] = [];
      while (i < lines.length && lines[i]!.startsWith("> ")) { buf.push(lines[i]!.slice(2)); i++; }
      blocks.push(<blockquote className="quote-block" key={key++}>{buf.map((b, j) => <div key={j}>{inlineRender(b, myUsername)}</div>)}</blockquote>);
      continue;
    }
    const start = lineOf(line);
    if (start?.kind === "heading") {
      blocks.push(<div className={`rich-h h${start.level}`} role="heading" aria-level={start.level + 2} key={key++}>{inlineRender(start.text, myUsername)}</div>);
      i++;
      continue;
    }
    if (start) {
      const items: ReactNode[] = [];
      for (let item = lineOf(line); item && item.kind === start.kind; item = i < lines.length ? lineOf(lines[i]!) : null) {
        items.push(<li key={i} value={item.kind === "number" ? item.n : undefined} style={item.indent ? { marginLeft: item.indent * 20 } : undefined}>{inlineRender(item.text, myUsername)}</li>);
        i++;
      }
      const List = start.kind === "number" ? "ol" : "ul";
      blocks.push(<List className="rich-list" key={key++}>{items}</List>);
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && !lines[i]!.trim().startsWith("```") && !lines[i]!.startsWith("> ") && !lineOf(lines[i]!)) { buf.push(lines[i]!); i++; }
    blocks.push(<div className="rich-p" key={key++}>{buf.map((b, j) => <span key={j}>{j > 0 && <br />}{inlineRender(b, myUsername)}</span>)}</div>);
  }
  return blocks;
}

export function Svg({ children, size = 16 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
export const IconHeading = () => <Svg><path d="M6 4v16M18 4v16M6 12h12" /></Svg>;
export const IconBullets = () => <Svg><path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" /></Svg>;
export const IconNumbers = () => <Svg><path d="M10 6h11M10 12h11M10 18h11M3.5 5L5 4v5M3.5 15.5a1.3 1.3 0 1 1 2.3.8L3.5 20H6" /></Svg>;
export const IconQuote = () => <Svg><path d="M4 5v14M9 7h11M9 12h11M9 17h7" /></Svg>;
export const IconCode = () => <Svg><path d="M8 6l-6 6 6 6M16 6l6 6-6 6" /></Svg>;
export const IconLink = () => <Svg><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></Svg>;
export const IconFormat = () => <Svg><path d="M4 20l6-15h1l6 15M6.5 14h8M18 20h3" /></Svg>;
export const IconSearch = () => <Svg><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></Svg>;
export const IconSun = () => <Svg><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.2" y1="4.2" x2="5.6" y2="5.6" /><line x1="18.4" y1="18.4" x2="19.8" y2="19.8" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.2" y1="19.8" x2="5.6" y2="18.4" /><line x1="18.4" y1="5.6" x2="19.8" y2="4.2" /></Svg>;
export const IconMoon = () => <Svg><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></Svg>;
export const IconShield = () => <Svg><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></Svg>;
export const IconPin = () => <Svg><path d="M9 4h6l-1 5 3 3v2h-4v5l-1 1-1-1v-5H6v-2l3-3-1-5z" /></Svg>;
export const IconClock = () => <Svg><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></Svg>;
export const IconMegaphone = () => <Svg><path d="M3 11v2l11 4V7L3 11z" /><path d="M14 9a3 3 0 0 1 0 6" /></Svg>;
export const IconFeather = () => <Svg><path d="M12.67 19a2 2 0 0 0 1.42-.59l6.15-6.17a6 6 0 0 0-8.49-8.49L5.59 9.91A2 2 0 0 0 5 11.33V18a1 1 0 0 0 1 1z" /><path d="M16 8L2 22" /><path d="M17.5 15H9" /></Svg>;
// Beside the name of someone with Songbird, for everyone to see.
export const SongbirdMark = () => <span className="songbird-mark" role="img" aria-label="Has Songbird" title="Has Songbird"><Svg size={13}><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></Svg></span>;
export const IconLock = () => <Svg><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Svg>;
export const IconBack = () => <Svg size={22}><path d="M15 5l-7 7 7 7" /></Svg>;
export const IconChevron = () => <Svg><path d="M6 9l6 6 6-6" /></Svg>;
export const IconSend = () => <Svg><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></Svg>;
export const IconGear = () => <Svg><circle cx="12" cy="12" r="3" /><path d="M10.4 5.0 L10.5 2.1 L13.5 2.1 L13.6 5.0 L15.8 5.9 L17.9 4.0 L20.0 6.1 L18.1 8.2 L19.0 10.4 L21.9 10.5 L21.9 13.5 L19.0 13.6 L18.1 15.8 L20.0 17.9 L17.9 20.0 L15.8 18.1 L13.6 19.0 L13.5 21.9 L10.5 21.9 L10.4 19.0 L8.2 18.1 L6.1 20.0 L4.0 17.9 L5.9 15.8 L5.0 13.6 L2.1 13.5 L2.1 10.5 L5.0 10.4 L5.9 8.2 L4.0 6.1 L6.1 4.0 L8.2 5.9z" /></Svg>;
export const IconSmile = () => <Svg><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></Svg>;
export const IconPencil = () => <Svg><path d="M11 4H4v16h16v-7" /><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></Svg>;
export const IconTrash = () => <Svg><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></Svg>;
export const IconFlag = () => <Svg><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" /></Svg>;
export const IconEyeOff = () => <Svg><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>;

export const IconReply = () => <Svg><polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" /></Svg>;
export const IconThread = () => <Svg><path d="M21 11.5a8.4 8.4 0 0 1-12 7.6L3 21l1.9-6A8.4 8.4 0 1 1 21 11.5z" /></Svg>;
export const IconPeople = () => <Svg><circle cx="9" cy="8" r="4" /><path d="M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1" /><path d="M16 4a4 4 0 0 1 0 8 M22 21v-1a6 6 0 0 0-4-5.6" /></Svg>;
export const IconPlus = () => <Svg size={20}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Svg>;
export const IconAttach = () => <Svg size={20}><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8-8" /></Svg>;
export const IconPoll = () => <Svg size={20}><line x1="6" y1="20" x2="6" y2="12" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="18" y1="20" x2="18" y2="9" /></Svg>;
export const IconCalendar = () => <Svg><rect x="3" y="5" width="18" height="16" rx="2" /><line x1="3" y1="10" x2="21" y2="10" /><line x1="8" y1="2.5" x2="8" y2="7" /><line x1="16" y1="2.5" x2="16" y2="7" /></Svg>;
export const IconPlug = () => <Svg><path d="M9 2v6" /><path d="M15 2v6" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v5" /></Svg>;
export const IconMore = () => <Svg><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></Svg>;
export const IconGrip = () => <Svg><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></Svg>;
export const IconCheck = () => <Svg><polyline points="5 12.5 10 17.5 19 7" /></Svg>;
export const IconClose = () => <Svg><line x1="5" y1="5" x2="19" y2="19" /><line x1="19" y1="5" x2="5" y2="19" /></Svg>;
export const IconFile = () => <Svg size={22}><path d="M14 2H6v20h12V6z" /><polyline points="14 2 14 6 18 6" /></Svg>;
export const IconBirdhouse = () => <Svg size={22}><path d="M3 11l9-8 9 8" /><path d="M5 10v11h14V10" /><circle cx="12" cy="13" r="2.5" /><line x1="12" y1="18" x2="12" y2="18.5" /></Svg>;
