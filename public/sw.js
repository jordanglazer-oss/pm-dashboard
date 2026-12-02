/* Service worker for the home-screen app. It does ONE job: show a push
 * notification and open the right page when it is tapped. It caches nothing
 * and never touches page requests, so the site loads exactly as it does
 * without it. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "DFW Dashboard";
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/notifications" },
  };
  if (typeof data.tag === "string" && data.tag) options.tag = data.tag;
  // iOS requires a visible notification for every push received.
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/notifications";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          if ("navigate" in client) return client.navigate(url).then((c) => (c || client).focus()).catch(() => client.focus());
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
