/* 离线缓存:页面文件先从手机缓存里读,同时在后台去托管地址取新版更新缓存。
 * 这样托管站点 (github.io) 打不开时 App 照样能开,只要连得上腾讯行情就能用;
 * 改了代码推上去,手机下次打开时在后台更新,再下一次打开就是新版。
 * 只管本站的文件:腾讯行情等跨域请求一律不碰,直接走网络。
 */
const CACHE = "pnl-shell";
const SHELL = ["./", "index.html", "style.css", "config.js", "app.js", "manifest.json", "icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  url.search = "";                          // 带不带 ?xxx 都按同一个文件缓存,免得旧版本留在别的键上
  const key = url.href;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(key);
    const fresh = fetch(req, { cache: "no-cache" }).then(res => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    if (cached) {
      e.waitUntil(fresh.catch(() => {}));   // 后台更新,失败(比如 github.io 打不开)就算了
      return cached;
    }
    return fresh;
  }));
});
