// Part of the service worker (see vite.config.ts): shows notifications that
// arrive while Sparrow is closed, and opens the right place when one is tapped.
self.addEventListener("push", (event) => {
  let n;
  try { n = event.data.json(); } catch { return; }
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!n.test && pages.some((p) => p.focused)) return; // the open page tells them itself
    await self.registration.showNotification(n.title, {
      body: n.body, tag: n.tag, renotify: true, icon: "/sparrow-192.png",
      data: { nestId: n.nestId, channelId: n.channelId, events: n.events, reports: n.reports }
    });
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
    const place = to.channelId || (to.reports ? "reports" : to.events ? "events" : "");
    await self.clients.openWindow(to.nestId ? `/?open=${to.nestId}${place ? `.${place}` : ""}` : "/");
  })());
});
