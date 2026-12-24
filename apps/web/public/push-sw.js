// Part of the service worker (see vite.config.ts): shows notifications that
// arrive while Sparrow is closed, and opens the right place when one is tapped.
self.addEventListener("push", (event) => {
  let n;
  try { n = event.data.json(); } catch { return; }
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!n.test && pages.some((p) => p.focused && p.visibilityState === "visible")) return; // the open page tells them itself
    // Several messages in one channel share a notification that shows the last few.
    const line = n.from ? `${n.from}: ${n.body}` : n.body;
    const [before] = n.place ? await self.registration.getNotifications({ tag: n.tag }) : [];
    const count = (before?.data?.count || 0) + 1, lines = [...(before?.data?.lines || []), line].slice(-4);
    await self.registration.showNotification(count > 1 ? `${count} new messages in ${n.place}` : n.title, {
      body: count > 1 ? lines.join("\n") : n.body, tag: n.tag, renotify: true, icon: "/sparrow-192.png", badge: "/sparrow-badge.png",
      data: { count, lines, nestId: n.nestId, channelId: n.channelId, events: n.events, reports: n.reports, requests: n.requests }
    });
  })());
});

// The browser gave this device a new address. Pass it on, or nothing would arrive
// until the next time Sparrow is opened.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const store = await caches.open("sparrow-push");
    const saved = await (await store.match("/push-device"))?.json();
    if (!saved) return;
    const sub = event.newSubscription || (await self.registration.pushManager.getSubscription())
      || (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(saved.key.split(",")) }));
    const { keys } = sub.toJSON();
    const res = await fetch(saved.renew, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ oldEndpoint: saved.endpoint, oldAuth: saved.auth, endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth }) });
    if (res.ok) await store.put("/push-device", new Response(JSON.stringify({ ...saved, endpoint: sub.endpoint, auth: keys.auth })));
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const to = event.notification.data || {};
  event.waitUntil((async () => {
    const [page] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (page) {
      page.postMessage({ sparrow: "open", ...to });
      try { await page.focus(); return; } catch { /* closed in the meantime: open a new one */ }
    }
    const place = to.channelId || (to.reports ? "reports" : to.requests ? "requests" : to.events ? "events" : "");
    await self.clients.openWindow(to.nestId ? `/?open=${to.nestId}${place ? `.${place}` : ""}` : "/");
  })());
});
