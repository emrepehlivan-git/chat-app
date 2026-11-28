// Web Push alıcısı. Sunucu mesaj içeriğini bilmez; bildirimde yalnızca gönderen ve "Yeni mesaj" yazar.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const conversationId = typeof data.conversationId === "string" ? data.conversationId : "";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      // Açık bir sekme varsa bildirimi o gösterir (çözülmüş önizlemeyle).
      if (clients.some((client) => client.visibilityState === "visible")) return;
      return self.registration.showNotification(typeof data.title === "string" ? data.title : "Sohbet", {
        body: typeof data.body === "string" ? data.body : "Yeni mesaj",
        tag: conversationId || "chat",
        icon: "/icon.svg",
        data: { conversationId },
      });
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data && event.notification.data.conversationId;
  const target = id && /^[0-9a-f-]{36}$/i.test(id) ? `/chat/${id}` : "/chat";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin && "focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
