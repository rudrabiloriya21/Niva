/* Niva Service Worker — At-least-once Web Push with OS tag deduplication */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {
    notificationId: "niva-reminder",
    actionId: "",
    title: "Niva Reminder",
    body: "Open Niva to review your reminder.",
  };

  try {
    const parsed = event.data.json();
    if (parsed && typeof parsed === "object") {
      payload = {
        notificationId: String(parsed.notificationId || "niva-reminder"),
        actionId: String(parsed.actionId || ""),
        title: String(parsed.title || "Niva Reminder"),
        body: String(parsed.body || "Open Niva to review your reminder."),
      };
    }
  } catch {
    payload.body = event.data.text();
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.notificationId, // OS-level collapse prevents duplicate stacks on retry
      renotify: false,
      data: {
        url: payload.actionId
          ? `/home?action=${encodeURIComponent(payload.actionId)}`
          : "/home",
      },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) || "/home";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client && client.url.includes(self.location.origin)) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
