// Minimal service worker: makes the page installable. It caches nothing, so the
// status and the live viewer always come fresh from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
