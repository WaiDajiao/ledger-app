/* 极简 Service Worker：只缓存页面外壳和带哈希的静态资源，接口数据一律直连服务器。 */
const CACHE = 'ledger-shell-v1';
const SHELL_KEY = '/';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return;

  // 页面导航：网络优先，离线时退回最近一次缓存的页面外壳。
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE);
            await cache.put(SHELL_KEY, response.clone());
          }
          return response;
        } catch (error) {
          const cache = await caches.open(CACHE);
          const cached = await cache.match(SHELL_KEY);
          if (cached) return cached;
          throw error;
        }
      })()
    );
    return;
  }

  // 带哈希的构建产物：缓存优先。
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      })()
    );
  }
});
