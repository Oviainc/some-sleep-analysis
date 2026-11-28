// Nemuno service worker. Strategy, chosen against the stale-cache
// failure mode: navigations and version.json are NETWORK FIRST (a new
// build always wins when online), versioned (?v=) module files are
// cache first (their URL changes with every build), everything else
// falls back to the network, then the cache.
const CACHE = "nemuno-2026-11-27.10";
self.addEventListener("install", (event) => { self.skipWaiting(); });
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  const versioned = url.search.includes("v=");
  if (event.request.mode === "navigate" || url.pathname.endsWith("version.json")) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }
  if (versioned) {
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      }))
    );
  }
});
