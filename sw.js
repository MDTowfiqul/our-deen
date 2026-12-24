/* Our Deen service worker — offline study without stuck old versions.
   Bump CACHE_VERSION whenever cached files change; old caches are dropped
   on activate. Page navigations are network-first (fresh HTML wins, cache
   is the offline fallback); app assets and question banks are
   stale-while-revalidate (instant load, background refresh for next visit),
   so an update reaches everyone within a visit or two. */
"use strict";
const CACHE_VERSION = "v1";
const CACHE = "our-deen-" + CACHE_VERSION;
const PRECACHE = [
  "./",
  "index.html",
  "app.js",
  "style.css",
  "bank.json",
  "books.json",
  "manifest.json",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon-180.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(PRECACHE))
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

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Only handle our own origin (GitHub Pages path); Firebase/Google and
  // book covers go straight to the network.
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // Network-first: a fresh deploy is picked up immediately when online.
    event.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put("index.html", copy));
          return res;
        })
        .catch(() => caches.match("index.html"))
    );
    return;
  }

  // Stale-while-revalidate for app shell + banks + icons.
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
