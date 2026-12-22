// 자체 푸시 알림 받기 (선생님 기기). 서버 쪽은 firebase/functions/push.js
// 이 기기의 구독을 학생 공간마다 pushSubs 에 두고, 공간 키는 서비스 워커가 읽을 수 있게 IndexedDB 에 둔다.
// 아이폰·아이패드는 「홈 화면에 추가」한 앱에서만 웹 푸시가 된다 (iOS 16.4+).
import type { Hub } from './db';
import { b64urlToBytes, bytesToB64url } from './e2ee';
import { AI_BASE, isService } from './service';
import type { Person } from './types';

const HERE = 'studymate.pushHere';

export const pushSupported = () => isService() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const pushOnHere = () => !!localStorage.getItem(HERE);
/** 아이폰·아이패드인데 홈 화면 앱이 아니라 사파리 탭이면 푸시를 못 받는다 */
export const needsHomeScreen = () => /iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document && !matchMedia('(display-mode: standalone)').matches;

function keyStore(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open('studymate-push', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function saveKeys(people: Person[]) {
  const db = await keyStore();
  await new Promise<void>((ok, bad) => {
    const tx = db.transaction('keys', 'readwrite');
    for (const p of people) {
      if (p.key) tx.objectStore('keys').put(p.key, p.id);
      else tx.objectStore('keys').delete(p.id);
    }
    tx.oncomplete = () => ok();
    tx.onerror = () => bad(tx.error);
  });
  db.close();
}

async function subId(endpoint: string) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  return bytesToB64url(h).slice(0, 32);
}

/** 「이 기기로 알림 받기」: 버튼을 누른 그 자리에서 불러야 한다 (사파리는 사용자 동작 안에서만 권한을 묻는다) */
export async function enablePush(hub: Hub, people: Person[]) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('알림 권한을 허용해야 받을 수 있어요. 기기 설정 → 알림에서 이 앱을 허용해 주세요.');
  const reg = await navigator.serviceWorker.ready;
  const res = await fetch(`${AI_BASE}/push/key`);
  if (!res.ok) throw new Error('알림 서버가 아직 준비되지 않았어요. 운영자가 서버 함수를 새로 올려야 해요.');
  const { key } = (await res.json()) as { key: string };
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) }));
  if (!sub) throw new Error('알림 구독을 만들지 못했어요.');
  localStorage.setItem(HERE, '1');
  await syncPush(hub, people);
  const g = await hub.readGlobal();
  if (!g.pushOn) await hub.saveGlobal({ ...g, pushOn: true });
}

/** 앱을 열 때마다: 새로 추가한 학생 공간에도 이 기기를 등록하고, 키를 맞춰 둔다 */
export async function syncPush(hub: Hub, people: Person[]) {
  if (!pushOnHere() || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return void localStorage.removeItem(HERE);
  const j = sub.toJSON();
  if (!j.endpoint || !j.keys?.p256dh || !j.keys?.auth) return;
  const id = await subId(j.endpoint);
  const doc = { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, origin: location.origin };
  await Promise.all(people.map((p) => hub.person(p.id).savePushSub(id, doc)));
  await saveKeys(people);
}

/** 이 기기만 끄기 (다른 선생님 기기는 계속 받는다) */
export async function disablePush(hub: Hub, people: Person[]) {
  localStorage.removeItem(HERE);
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  const id = await subId(sub.endpoint);
  await Promise.all(people.map((p) => hub.person(p.id).deletePushSub(id).catch(() => {})));
  await sub.unsubscribe();
  indexedDB.deleteDatabase('studymate-push'); // 학생 공간의 키를 이 기기에 남기지 않는다
}
