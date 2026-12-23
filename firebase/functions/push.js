// 스터디메이트 자체 푸시 알림 (선생님 아이패드·폰으로)
//
// 흐름
//   1. 매니저 앱이 「이 기기로 알림 받기」를 누르면 브라우저 구독 정보를
//      families/{사람 공간}/pushSubs/{id} 에 둔다 (모든 학생 공간마다 한 벌).
//   2. 학생 기기(태블릿·PC·학생 웹)는 알릴 일이 생기면 families/{공간}/notify/{id} 에
//      제목 t, 내용 b 를 쓴다. 암호화한 공간이면 t·b 는 「e1:」로 잠겨 있다.
//   3. 이 함수가 그 문서를 보고 구독한 기기들로 웹 푸시를 보낸다. 잠긴 글자는 그대로 보내고,
//      선생님 기기의 서비스 워커가 공간 키로 푼다. 서버는 내용을 못 본다.
import webpush from 'web-push';

/** notify 문서 → 푸시 본문 (4KB 한도 안으로) */
export function payloadOf(fid, d) {
  const cut = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  return JSON.stringify({ f: fid, t: cut(d.t, 600), b: cut(d.b, 2400), p: Number(d.p) || 3, at: Number(d.at) || Date.now() });
}

/** 브라우저 회사들의 푸시 서버. 다른 주소는 받지 않는다 (우리 서버를 시켜 아무 데나 부르게 하지 못하게) */
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+(push\.apple\.com|notify\.windows\.com))$/;

/** 구독 문서가 쓸 만한지 */
export function subOf(d) {
  const endpoint = String(d?.endpoint || '');
  const p256dh = String(d?.p256dh || '');
  const auth = String(d?.auth || '');
  if (!URL.canParse(endpoint) || !p256dh || !auth) return null;
  const u = new URL(endpoint);
  if (u.protocol !== 'https:' || u.port || !PUSH_HOST.test(u.hostname)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

/** 서버 열쇠: 처음 쓸 때 만들어 pushConfig/vapid 에 둔다 (규칙상 기기에서는 못 읽는 곳) */
let vapidCache = null;
export async function vapidKeys(db) {
  if (vapidCache) return vapidCache;
  const ref = db.doc('pushConfig/vapid');
  const snap = await ref.get();
  if (snap.exists && snap.get('publicKey') && snap.get('privateKey')) {
    vapidCache = { publicKey: snap.get('publicKey'), privateKey: snap.get('privateKey') };
    return vapidCache;
  }
  const k = webpush.generateVAPIDKeys();
  try {
    await ref.create({ ...k, createdAt: Date.now() });
    vapidCache = k;
  } catch {
    // 동시에 다른 함수가 먼저 만들었다: 그쪽 것을 쓴다
    const again = await ref.get();
    vapidCache = { publicKey: again.get('publicKey'), privateKey: again.get('privateKey') };
  }
  return vapidCache;
}

/** 한 공간의 구독 기기들로 보내고, 없어진 구독(404·410)은 지운다. failed: 보내지 못한 까닭 (내용·구독 주소는 넣지 않는다) */
export async function sendAll(db, fid, data, send = webpush.sendNotification.bind(webpush)) {
  const subs = await db.collection(`families/${fid}/pushSubs`).limit(50).get();
  if (subs.empty) return { sent: 0, gone: 0, failed: [] };
  const keys = await vapidKeys(db);
  const body = payloadOf(fid, data);
  let sent = 0;
  let gone = 0;
  const failed = [];
  await Promise.all(
    subs.docs.map(async (s) => {
      const sub = subOf(s.data());
      if (!sub) return;
      const subject = /^https:\/\//.test(String(s.get('origin') || '')) ? String(s.get('origin')) : 'mailto:studymate@example.com';
      try {
        await send(sub, body, {
          TTL: 24 * 3600,
          urgency: Number(data.p) >= 4 ? 'high' : 'normal',
          vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        });
        sent++;
      } catch (e) {
        if (e?.statusCode === 404 || e?.statusCode === 410) {
          gone++;
          await s.ref.delete().catch(() => {});
        } else failed.push(`${new URL(sub.endpoint).host} ${e?.statusCode ?? e?.code ?? 'error'}`);
      }
    }),
  );
  return { sent, gone, failed };
}
