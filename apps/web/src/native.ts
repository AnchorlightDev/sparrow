// Sparrow's Android app shows this page itself, with no browser around it. What a
// browser would do for us, such as notifications and saving files, the app does
// instead. The other half is apps/android, in Bridge.java.
import type { Notice } from "./push";

interface Line { postMessage(text: string): void; onmessage: ((e: { data: string }) => void) | null }
const line = (globalThis as unknown as { sparrowApp?: Line }).sparrowApp;
export const inApp = !!line;

export type Place = { nestId?: string; channelId?: string; events?: boolean; reports?: boolean; requests?: boolean };
let last = 0, onPlace: ((to: Place) => void) | null = null;
const waiting = new Map<number, { yes: (value: unknown) => void; no: (why: Error) => void }>();

const PROBLEMS: Record<string, string> = {
  blocked: "Notifications are blocked. Allow them for Sparrow in your phone's settings.",
  "no-play-services": "Notifications need Google Play services, which this phone does not have.",
  offline: "You seem to be offline. Try again in a moment.",
  slow: "Your phone took too long to answer. Try again."
};
export const problemText = (code: string) => PROBLEMS[code] ?? "Could not turn on notifications.";

if (line) line.onmessage = (e) => {
  let said: { id?: number; value?: unknown; problem?: string; open?: Place };
  try { said = JSON.parse(e.data); } catch { return; }
  if (said.open) { onPlace?.(said.open); return; }
  const asked = waiting.get(said.id ?? 0);
  waiting.delete(said.id ?? 0);
  if (said.problem) asked?.no(Object.assign(new Error(problemText(said.problem)), { code: said.problem })); else asked?.yes(said.value);
};
const tell = (what: string, more: object = {}) => line?.postMessage(JSON.stringify({ do: what, ...more }));
const ask = <T>(what: string, more: object = {}) => new Promise<T>((yes, no) => { const id = ++last; waiting.set(id, { yes: yes as (v: unknown) => void, no }); tell(what, { id, ...more }); });

export const appPushOn = (key: string, renew: string) => ask<{ endpoint: string; p256dh: string; auth: string }>("push-on", { key: key.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), renew });
export const appPushOff = () => ask<unknown>("push-off");
export const appNotice = (notice: Pick<Notice, "title" | "body" | "tag"> & { to: Place }) => tell("notice", { notice });
export const appClear = (tag: string) => tell("clear", { tag });

// Tapping a notification while the app is open. It is only told once we are listening.
export function onAppPlace(go: (to: Place) => void): () => void {
  onPlace = go;
  tell("hello");
  return () => { onPlace = null; };
}

// Gives someone a file. Browsers download it, and the app opens or saves it.
export function saveFile(name: string, mime: string, text: string): void {
  if (inApp) { void ask("save", { name, mime, text }).catch(() => { /* the app says so */ }); return; }
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read it a moment later
}

// The edges of the screen, behind the clock, match the page. And copying always works.
export function setUpApp(): void {
  if (!inApp) return;
  const colours = () => { const light = document.documentElement.getAttribute("data-theme") === "light"; tell("colours", { background: light ? "#E9E5D6" : "#111814", light }); };
  new MutationObserver(colours).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  colours();
  if (navigator.clipboard) navigator.clipboard.writeText = (text: string) => ask<void>("copy", { text });
}
