const CACHE = "radar-acompanhamento-v35";
const SHELL = ["./", "manifest.json", "favicon.ico", "icons/favicon-16.png", "icons/favicon-32.png", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-mark.png", "icons/logo-radar-editais.png"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.all(SHELL.map(u => cache.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith("radar-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  const reqUrl = new URL(req.url);
  if (req.method !== "GET" || reqUrl.origin !== self.location.origin || reqUrl.pathname.startsWith("/api/") || reqUrl.pathname === "/admin" || reqUrl.pathname.startsWith("/admin/")) return;

  // Para navegações entre páginas (/ e /consultoria), segue redirects do Vercel (cleanUrls) sem falsos erros de "Sem conexão"
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(req, { cache: "no-store" });
        if (response.ok) {
          const cache = await caches.open(CACHE);
          event.waitUntil(cache.put(req, response.clone()).catch(() => {}));
        }
        return response;
      } catch (err) {
        const cache = await caches.open(CACHE);
        return (await cache.match(req)) || (await cache.match("./")) || new Response("Sem conexão. Tente novamente.", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(req, { cache: "no-store", signal: controller.signal });
      if (response.ok) {
        event.waitUntil(cache.put(req, response.clone()).catch(() => {}));
      }
      return response;
    } catch (err) {
      return (await cache.match(req)) || new Response("Sem conexão. Tente novamente.", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    } finally {
      clearTimeout(timer);
    }
  })());
});
