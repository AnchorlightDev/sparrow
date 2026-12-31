// Notifications on this device, including while Sparrow is closed.
import { pushRenewUrl, pushKey, pushSubscribe, pushUnsubscribe } from "./api";
import { appClear, appNotice, appPushOff, appPushOn, inApp } from "./native";

export interface Notice { title: string; body: string; tag: string }
export const canPush = inApp || "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
// iPhones and iPads only allow this once Sparrow is on the Home Screen.
export const needsHomeScreen = !canPush && (/iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

const OFF = "sparrow.push-off";
// The app cannot say whether they are allowed without asking, so it goes by what was last chosen.
const ON = "sparrow.push-on";
export const pushWanted = () => canPush && !localStorage.getItem(OFF) && (inApp ? !!localStorage.getItem(ON) : Notification.permission === "granted");
// Apps are expected to ask, so ours does after each sign-in, until they are on or turned off
// on purpose. In a browser, people turn them on themselves.
const ASKED = "sparrow.push-asked";
let tried = "";
// The same for as long as someone stays signed in, though their token changes.
const signInOf = (token: string): string => { try { return JSON.parse(atob(token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/"))).sid || token; } catch { return token; } };
export function shouldAsk(token: string): boolean {
  const signIn = signInOf(token);
  if (!inApp || localStorage.getItem(ON) || localStorage.getItem(OFF) || tried === signIn || localStorage.getItem(ASKED) === signIn) return false;
  tried = signIn;
  return true;
}
export const askPushAllowed = async () => inApp || (await Notification.requestPermission()) === "granted";

const ready = () => Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, no) => setTimeout(() => no(new Error("Sparrow is still setting up. Refresh and try again.")), 10_000))]);
const same = (a: ArrayBuffer | null, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

// One at a time: the app only remembers the last one who asked.
let turningOn: { token: string; done: Promise<void> } | null = null;
export async function turnPushOn(token: string): Promise<void> {
  while (turningOn) { if (turningOn.token === token) return turningOn.done; await turningOn.done.catch(() => {}); }
  const mine = { token, done: signUp(token) };
  turningOn = mine;
  try { await mine.done; } finally { if (turningOn === mine) turningOn = null; }
}
async function signUp(token: string): Promise<void> {
  if (inApp) {
    // Only a no counts as an answer. After a bad connection it asks again the next time Sparrow opens.
    const device = await appPushOn(await pushKey(token), pushRenewUrl).catch((e) => { if (e.code === "blocked") localStorage.setItem(ASKED, signInOf(token)); throw e; });
    await pushSubscribe(token, device);
    localStorage.removeItem(OFF); localStorage.setItem(ON, "1");
    return;
  }
  const [reg, key] = await Promise.all([ready(), pushKey(token)]);
  const raw = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  if (sub && !same(sub.options.applicationServerKey, raw)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  const { keys } = sub.toJSON();
  await pushSubscribe(token, { endpoint: sub.endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" });
  localStorage.removeItem(OFF);
  // For push-sw.js, which may have to tell the server about a new address by itself.
  try { await (await caches.open("sparrow-push")).put("/push-device", new Response(JSON.stringify({ renew: pushRenewUrl, key: raw.join(), endpoint: sub.endpoint, auth: keys?.auth ?? "" }))); } catch { /* storage is off */ }
}

export async function turnPushOff(token: string): Promise<void> {
  await forgetPush(); // first, so they stop even if the server cannot be reached
  localStorage.setItem(OFF, "1");
  await pushUnsubscribe(token);
}
async function forgetPush(): Promise<void> {
  if (inApp) { await appPushOff(); return; }
  await (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription())?.unsubscribe();
  await caches.delete("sparrow-push").catch(() => {});
}
// When signing out, even offline. They come back on by themselves at the next sign-in.
export async function pausePush(): Promise<void> {
  if (canPush) await Promise.race([forgetPush(), new Promise((r) => setTimeout(r, 2000))]).catch(() => { /* the server forgets it too, once it is reached */ });
}

// Phones only allow notifications that come from the service worker.
export async function showNotice(title: string, body: string, tag: string, to: { nestId?: string; channelId?: string; events?: boolean; reports?: boolean; requests?: boolean }): Promise<void> {
  if (inApp) { if (pushWanted()) appNotice({ title, body, tag, to }); return; }
  if (!("Notification" in window) || Notification.permission !== "granted" || localStorage.getItem(OFF)) return;
  const reg = await navigator.serviceWorker?.getRegistration();
  await reg?.showNotification(title, { body, tag, icon: "/sparrow-192.png", badge: "/sparrow-badge.png", data: to });
}

// Takes a channel's notifications away once it has been read.
export async function clearNotices(tag: string): Promise<void> {
  if (inApp) { appClear(tag); return; }
  const reg = await navigator.serviceWorker?.getRegistration();
  for (const n of (await reg?.getNotifications?.({ tag })) ?? []) n.close();
}
