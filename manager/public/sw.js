// 앱 화면만 캐시(오프라인에서도 열리게). 데이터는 항상 Firebase에서 받는다.
const CACHE = 'studymate-shell-v5';
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(['./', './index.html', './student/'].map((u) => c.add(u).catch(() => {})))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
// ---------------------------------------------------------------- 자체 푸시 알림 (src/push.ts, firebase/functions/push.js)
// 서버는 잠긴 글자(e1:…)를 그대로 보낸다. 매니저 앱이 IndexedDB 에 둔 공간 키로 여기서 푼다 (src/e2ee.ts 와 같은 형식).
function keyFor(fid) {
  return new Promise((ok) => {
    const r = indexedDB.open('studymate-push', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onerror = () => ok(null);
    r.onsuccess = () => {
      const g = r.result.transaction('keys').objectStore('keys').get(String(fid || ''));
      g.onsuccess = () => ok(g.result || null);
      g.onerror = () => ok(null);
    };
  });
}
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
async function openText(key, field, v) {
  if (typeof v !== 'string' || !v) return null;
  if (!v.startsWith('e1:')) return key ? null : v; // 잠그는 공간에 맨 글자로 온 알림은 지어낸 것이다
  if (!key) return null;
  try {
    const b = b64(v.slice(3));
    const k = await crypto.subtle.importKey('raw', b64(key), 'AES-GCM', false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: new TextEncoder().encode(field) }, k, b.subarray(12));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}
self.addEventListener('push', (e) => {
  e.waitUntil(
    (async () => {
      let d = {};
      try {
        d = e.data ? e.data.json() : {};
      } catch {
        /* 모양이 이상해도 알림은 띄운다 (아이폰은 꼭 띄워야 한다) */
      }
      const key = await keyFor(d.f);
      const title = (await openText(key, 't', d.t)) || '스터디메이트';
      const body = (await openText(key, 'b', d.b)) || '새 알림이 있어요. 앱에서 확인해 주세요.';
      await self.registration.showNotification(title, { body, icon: './icon-192.png', badge: './icon-192.png', tag: `${d.f || ''}-${d.at || Date.now()}` });
    })(),
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const app = list.find((c) => !/\/(student|admin)\//.test(new URL(c.url).pathname));
      return app ? app.focus() : self.clients.openWindow('./');
    }),
  );
});

// 새 버전 파일(이름-해시.js)을 받으면 같은 이름의 예전 버전을 지운다. 안 그러면 업데이트할 때마다 1MB 씩 쌓인다
const stem = (path) => /^(.*\/assets\/.+)-[\w-]{8}(\.(?:js|css))$/.exec(path)?.slice(1).join('');
async function dropOld(cache, url) {
  const name = stem(url.pathname);
  if (!name) return;
  // 이름이 같은 파일이 한 버전에 여럿일 수 있어서(node.browser-…) 하루 지난 것만
  for (const r of await cache.keys()) {
    const p = new URL(r.url).pathname;
    if (p === url.pathname || stem(p) !== name) continue;
    const at = Date.parse((await cache.match(r))?.headers.get('date') ?? '');
    if (!(at > Date.now() - 86400_000)) await cache.delete(r);
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/version.json')) return;
  // 네트워크 우선, 실패하면 캐시
  const net = fetch(e.request)
    .then((res) => {
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => Promise.all([c.put(e.request, copy), dropOld(c, url)])));
      }
      return res;
    })
    .catch(() =>
      caches.match(e.request).then((r) => r || caches.match(url.pathname.includes('/student/') ? './student/index.html' : './index.html')),
    );
  // 와이파이만 잡히고 인터넷이 먹통이면 몇 분씩 답이 없다. 4초 기다려 보고 저장해 둔 것이 있으면 그걸로 연다
  const late = new Promise((ok) => setTimeout(ok, 4000)).then(() => caches.match(e.request)).then((r) => r || net);
  e.waitUntil(net); // 저장해 둔 것으로 먼저 열었어도, 늦게 온 새것은 저장한다
  e.respondWith(Promise.race([net, late]));
});
