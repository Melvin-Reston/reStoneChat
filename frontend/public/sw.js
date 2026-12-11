// Re-Stone Chat service worker: Web Push notifications only.
// It deliberately does NOT cache the app or intercept fetches, so the
// installed app always loads the latest deployed build exactly as
// before. Its only jobs: show a notification when a push arrives
// (unless that same chat is already open and focused), and open the
// right chat when the notification is tapped.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || 'Re-Stone Chat';
  const options = {
    body: data.body || 'You have a new message.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'restone-chat',
    renotify: true,
    data: {
      url: data.url || '/',
      conversationId: data.conversationId || null,
      type: data.type || 'message',
    },
  };
  event.waitUntil(
    (async () => {
      // If the app is focused and already viewing this chat, the
      // message is on screen: do not pop an OS notification over it.
      if (data.conversationId) {
        const clients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        const viewing = clients.some((client) => {
          if (!client.focused) return false;
          try {
            return (
              new URL(client.url).searchParams.get('chat') ===
              String(data.conversationId)
            );
          } catch {
            return false;
          }
        });
        if (viewing) return;
      }
      await self.registration.showNotification(title, options);
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target =
    (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clients) {
        // Reuse the open app: take it to the right chat and focus it.
        if ('navigate' in client) {
          try {
            await client.navigate(target);
          } catch {
            // Navigation refused; focusing alone still helps.
          }
        }
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow(target);
    })()
  );
});

// The push service rotated this device's endpoint: re-subscribe with
// the same key so notifications keep working. The app re-registers the
// new endpoint with the server on next sign-in/open (and the old
// endpoint is cleaned up server-side when a send to it returns 410).
self.addEventListener('pushsubscriptionchange', (event) => {
  const key =
    event.oldSubscription &&
    event.oldSubscription.options &&
    event.oldSubscription.options.applicationServerKey;
  if (!key) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .catch(() => {})
  );
});
