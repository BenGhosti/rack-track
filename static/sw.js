/* RackTrack service worker: shell assets only, never inventory data. */
const CACHE_NAME = 'racktrack-shell-v1';
const PRECACHE = [
	'/offline',
	'/manifest.webmanifest',
	'/icons/favicon.svg',
	'/icons/icon-192.png',
	'/icons/icon-512.png',
	'/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE_NAME);
			await cache.addAll(PRECACHE);
			try {
				// Precache the hashed assets referenced by the offline page.
				const response = await fetch('/offline', { cache: 'reload' });
				if (response.ok) {
					const html = await response.text();
					const assets = [...html.matchAll(/(?:href|src)="(\/_app\/immutable\/[^"]+)"/g)].map(
						(match) => match[1]
					);
					if (assets.length > 0) await cache.addAll(assets);
				}
			} catch {
				// Offline fallback still works without styling if precaching fails.
			}
		})()
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const keys = await caches.keys();
			await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
			await self.clients.claim();
		})()
	);
});

self.addEventListener('message', (event) => {
	if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;

	let url;
	try {
		url = new URL(request.url);
	} catch {
		return;
	}
	if (url.origin !== self.location.origin) return;

	// Navigations are always network-only. Authenticated inventory pages are never cached.
	if (request.mode === 'navigate') {
		event.respondWith(
			(async () => {
				try {
					return await fetch(request);
				} catch {
					const cache = await caches.open(CACHE_NAME);
					const offline = await cache.match('/offline');
					return offline ?? new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
				}
			})()
		);
		return;
	}

	// Cache-first only for immutable app assets and public icons.
	const isStaticAsset =
		url.pathname.startsWith('/_app/immutable/') ||
		url.pathname.startsWith('/icons/') ||
		url.pathname === '/manifest.webmanifest';
	if (!isStaticAsset) return;

	event.respondWith(
		(async () => {
			const cache = await caches.open(CACHE_NAME);
			const cached = await cache.match(request);
			if (cached) return cached;
			const response = await fetch(request);
			if (response.ok && response.type === 'basic') {
				cache.put(request, response.clone()).catch(() => {});
			}
			return response;
		})()
	);
});
