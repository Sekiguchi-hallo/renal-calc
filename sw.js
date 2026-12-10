'use strict';

// アプリのファイルを端末に保存し、オフラインでも開けるようにする。
// ファイルを変更したら CACHE の番号を上げる（古い保存分は自動で消える）。
const CACHE = 'renal-calc-v15';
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

// 保存してあるファイルを先に返す。なければネットワークから取る（同じサイトのファイルだけ）。
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req))
  );
});
