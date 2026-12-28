/**
 * GREY CORNER — LEGACY WAITER SERVICE WORKER (waiter-sw.js)
 * Remplacé par /firebase-messaging-sw.js.
 * Ce fichier reste en place uniquement pour auto-nettoyer et désenregistrer
 * proprement d'anciens navigateurs/WebViews qui pointeraient encore dessus.
 */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("grey-waiter-cache")).map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .catch(() => {})
  );
});
