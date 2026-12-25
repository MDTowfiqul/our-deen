/* Our Deen service worker — offline study, updates that actually land.
   Bump CACHE_VERSION whenever cached files change.

   Why users were stuck on old versions (fixed in v6): app.js/style.css
   were stale-while-revalidate, so the first load after every merge
   rendered the OLD UI and only refreshed in the background — with merges
   minutes apart the phone was permanently one version behind. The page
   also never forced an update check or reloaded when a new worker took
   control, and precache could store HTTP-cached old files into the new
   version's cache.

   New flow: navigations and the app shell (index.html, app.js, style.css,
   manifest.json) are NETWORK-FIRST with HTTP-cache revalidation, so a
   merged fix shows on the very next load when online; cache is only the
   offline fallback. Question banks and icons stay stale-while-revalidate
   (instant, refreshed in background). Install precaches with
   cache:"reload" so a new version never inherits stale HTTP-cached files,
   then skipWaiting + clients.claim + delete all old caches. The page
   registers with updateViaCache:"none", forces registration.update(),
   messages any waiting worker to skip, and reloads once on
   controllerchange — so a merge auto-applies without clearing site data. */
"use strict";
const CACHE_VERSION = "v12";
const CACHE = "our-deen-" + CACHE_VERSION;
const PRECACHE = [
  "./",
  "index.html",
  "app.js",
  "style.css",
  "bank.json",
  "books.json",
  "manifest.json",
  "icon.svg",
  "icon-maskable.svg"
];
// App shell: network-first. Everything else same-origin (banks, icons):
// stale-while-revalidate.
const SHELL = new Set(["index.html", "app.js", "style.css", "manifest.json"]);

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      // cache:"reload" bypasses the HTTP cache — GitHub Pages serves
      // max-age=600, so a plain addAll minutes after a merge would
      // precache the previous version's files into the new cache.
      .then(cache => cache.addAll(PRECACHE.map(u => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Page asks a waiting worker to take over immediately.
self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function networkFirst(req, cacheKey) {
  // cache:"no-cache" revalidates with the server (ETag) instead of
  // trusting a minutes-old HTTP-cache copy of the shell.
  return fetch(req, { cache: "no-cache" })
    .then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(cacheKey || req, copy));
      }
      return res;
    })
    .catch(() => caches.match(cacheKey || req, { ignoreSearch: true }));
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Only handle our own origin (GitHub Pages path); Firebase/Google and
  // book covers go straight to the network.
  if (url.origin !== self.location.origin) return;

  const file = url.pathname.split("/").pop() || "index.html";

  if (req.mode === "navigate") {
    // Network-first: fresh HTML on every online load, cache offline.
    event.respondWith(networkFirst(req, "index.html"));
    return;
  }

  if (SHELL.has(file)) {
    // Network-first: a merged UI fix appears on this load, not the next.
    event.respondWith(networkFirst(req));
    return;
  }

  // Stale-while-revalidate for question banks + icons.
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(cached => {
      const network = fetch(req)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
