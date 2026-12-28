var C = "habit-months-v16";
var F = [
  "./",
  "index.html",
  "sync.js",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "icon-monochrome-512.png",
  "apple-touch-icon.png",
  "favicon.ico",
  "favicon.svg"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(C).then(function (c) {
      return c.addAll(F);
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) { return k !== C; })
          .map(function (k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener("fetch", function (e) {
  if (e.request.method !== "GET") return;
  var url = new URL(e.request.url);
  var own = url.origin === location.origin;
  var isNav = e.request.mode === "navigate";
  e.respondWith(
    (own ? fetch(e.request.url, { cache: "no-cache" }) : fetch(e.request))
      .then(function (r) {
        if (r.ok && own) {
          var cp = r.clone();
          caches.open(C).then(function (c) { c.put(e.request, cp); });
        }
        return r;
      })
      .catch(function () {
        return caches.match(e.request).then(function (m) {
          if (m) return m;
          if (isNav) return caches.match("index.html");
          return new Response("", { status: 504, statusText: "Offline" });
        });
      })
  );
});
