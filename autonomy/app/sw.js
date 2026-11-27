/* Service Worker «Автономность».
 * При каждом обновлении файлов приложения увеличивайте VERSION
 * (и APP_VERSION в app.js) — так браузер скачает новую версию и удалит старый кеш. */
'use strict';

const VERSION = '1.0.0';
const CACHE_PREFIX = 'avtonomnost-';
const CACHE = CACHE_PREFIX + VERSION;

// Пути относительные — приложение работает и в поддиректории, и на поддомене
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // cache: 'reload' — в обход HTTP-кеша, чтобы в новую версию попали свежие файлы
      cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
  // Новая версия ждёт подтверждения пользователя (кнопка «Обновить» в приложении).
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data && event.data.type === 'GET_VERSION' && event.source) {
    event.source.postMessage({ type: 'VERSION', version: VERSION });
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Навигация: всегда отдаём оболочку приложения из кеша (мгновенный запуск и офлайн)
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match('./index.html').then((cached) =>
          cached || fetch(req).catch(() => cache.match('./'))
        )
      )
    );
    return;
  }

  // Статика: cache-first, при промахе — сеть с сохранением в текущий кеш
  event.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
          return res;
        });
      })
    )
  );
});
