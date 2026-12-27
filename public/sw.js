// Cho app mở được khi mất mạng: lấy bản mới từ mạng, mất mạng thì dùng bản đã lưu.
// Dữ liệu (món, thực đơn) nằm trong localStorage nên vẫn xem được; đồng bộ chạy lại khi có mạng.
const CACHE = "comnha-v4";
const CORE = ["./", "index.html", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png", "manifest.webmanifest", "bg-mam-com.jpg", "bg-pattern.svg", "momo-qr.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) return; // dữ liệu đồng bộ luôn đi thẳng lên mạng
  const font = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !font) return;
  if (font) {
    // font ít đổi: dùng bản đã lưu trước
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); return res; })));
    return;
  }
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(req, cp)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
