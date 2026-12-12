'use strict';

// アプリのファイルを端末に保存し、オフラインでも開けるようにする。
// ファイルを変更したら CACHE の番号を上げる（古い保存分は自動で消える）。
const CACHE = 'renal-calc-v18';
const FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './charts.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  // ブラウザのHTTPキャッシュに残った古いファイルを保存しないよう、必ずサーバーから取り直す
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ネットにつながるときは最新のファイルを取り、保存分も入れ替える。
// つながらない・3秒以内に返事がないときは、保存してあるファイルを返す（オフラインでも開ける）。
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const fromNetwork = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  const cached = await cache.match(req, { ignoreSearch: true });
  if (!cached) return fromNetwork;
  const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), NETWORK_TIMEOUT_MS));
  return Promise.race([fromNetwork.catch(() => cached), timeout]);
}
