var C="habit-months-v14",F=["./","index.html","sync.js","manifest.webmanifest","icon-192.png","icon-512.png","icon-maskable-512.png","icon-monochrome-512.png","apple-touch-icon.png","favicon.ico","favicon.svg"];
self.addEventListener("install",function(e){e.waitUntil(caches.open(C).then(function(c){return c.addAll(F)}));self.skipWaiting()});
self.addEventListener("activate",function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.filter(function(x){return x!==C}).map(function(x){return caches.delete(x)}))}));self.clients.claim()});
self.addEventListener("fetch",function(e){
  if(e.request.method!=="GET")return;
  var own=new URL(e.request.url).origin===location.origin;
  e.respondWith((own?fetch(e.request.url,{cache:"no-cache"}):fetch(e.request)).then(function(r){
    if(r.ok&&new URL(e.request.url).origin===location.origin){var cp=r.clone();caches.open(C).then(function(c){c.put(e.request,cp)})}
    return r}).catch(function(){return caches.match(e.request).then(function(m){return m||caches.match("index.html")})}));
});
