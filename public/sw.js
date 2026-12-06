const metadataCache = "purine-service-worker-meta-v1";
const updateActionKey = "/__purine_service_worker_update_action__";

self.addEventListener("install", event => {
  const replacingWorker = Boolean(self.registration.active);
  event.waitUntil((async () => {
    const cache = await caches.open(metadataCache);
    await cache.put(updateActionKey, new Response(replacingWorker ? "reload" : "first-install"));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(metadataCache);
    const action = await cache.match(updateActionKey);
    const shouldReload = (await action?.text()) === "reload";
    await self.clients.claim();
    await cache.delete(updateActionKey);

    if (shouldReload) {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      await Promise.all(windows.map(client => client.navigate(client.url).catch(() => null)));
    }
  })());
});