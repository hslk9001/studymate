import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payloadOf, sendAll, subOf } from '../push.js';

test('subOf: 쓸 만한 구독만 받는다', () => {
  assert.equal(subOf({ endpoint: 'http://x/1', p256dh: 'a', auth: 'b' }), null);
  assert.equal(subOf({ endpoint: 'https://web.push.apple.com/abc', p256dh: '', auth: 'b' }), null);
  // 브라우저 회사의 푸시 서버가 아니면 부르지 않는다
  for (const bad of ['https://example.com/1', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.evil.com/x', 'https://x@evil.com/fcm.googleapis.com/', 'https://push.apple.com:8443/x'])
    assert.equal(subOf({ endpoint: bad, p256dh: 'a', auth: 'b' }), null, bad);
  for (const good of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-pn1p.notify.windows.com/w/?token=x'])
    assert.ok(subOf({ endpoint: good, p256dh: 'a', auth: 'b' }), good);
  assert.deepEqual(subOf({ endpoint: 'https://web.push.apple.com/abc', p256dh: 'a', auth: 'b' }), {
    endpoint: 'https://web.push.apple.com/abc',
    keys: { p256dh: 'a', auth: 'b' },
  });
});

test('payloadOf: 잠긴 글자를 그대로 싣고 길이를 자른다', () => {
  const p = JSON.parse(payloadOf('fam', { t: 'e1:abc', b: 'x'.repeat(5000), p: 4, at: 7 }));
  assert.equal(p.f, 'fam');
  assert.equal(p.t, 'e1:abc');
  assert.equal(p.b.length, 2400);
  assert.equal(p.p, 4);
  assert.equal(p.at, 7);
});

// Firestore 흉내
function fakeDb(subs) {
  const deleted = [];
  const docs = subs.map((d, i) => ({ data: () => d, get: (f) => d[f], ref: { delete: async () => deleted.push(i) } }));
  return {
    deleted,
    doc: () => ({ get: async () => ({ exists: true, get: (f) => ({ publicKey: 'PUB', privateKey: 'PRIV' })[f] }) }),
    collection: () => ({ limit: () => ({ get: async () => ({ empty: docs.length === 0, docs }) }) }),
  };
}

test('sendAll: 구독마다 보내고 없어진 구독은 지운다', async () => {
  const db = fakeDb([
    { endpoint: 'https://a.push.apple.com/1', p256dh: 'k', auth: 'a', origin: 'https://site.example' },
    { endpoint: 'https://a.push.apple.com/2', p256dh: 'k', auth: 'a' },
    { endpoint: 'bad', p256dh: 'k', auth: 'a' },
    { endpoint: 'https://a.push.apple.com/3', p256dh: 'k', auth: 'a' },
  ]);
  const calls = [];
  const send = async (sub, body, opt) => {
    calls.push({ sub, body, opt });
    if (sub.endpoint.endsWith('/2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    if (sub.endpoint.endsWith('/3')) throw Object.assign(new Error('bad jwt'), { statusCode: 403 });
  };
  const r = await sendAll(db, 'fam', { t: 'T', b: 'B', p: 4 }, send);
  assert.deepEqual(r, { sent: 1, gone: 1, failed: ['a.push.apple.com 403'] });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].opt.urgency, 'high');
  assert.equal(calls[0].opt.vapidDetails.subject, 'https://site.example');
  assert.deepEqual(db.deleted, [1]);
});
