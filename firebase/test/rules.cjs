// 서비스 모드 보안 규칙(firestore.service.rules)을 공격자처럼 두드려 본다: 로그인 안 한 기기, 다른 선생님, 공동 관리자, 주인
//   cd firebase && npx firebase-tools emulators:exec --project demo-studymate --only firestore,auth 'node test/rules.cjs'
const crypto = require('crypto');
const HOST = process.env.FIRESTORE_EMULATOR_HOST, AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const FS = `http://${HOST}/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`;
const AU = `http://${AUTH}/identitytoolkit.googleapis.com/v1`;
const O = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const J = { 'content-type': 'application/json' };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const rid = (n) => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const V = (v) => (typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v });
const put = (p, o, h = J, mask = '') => fetch(`${FS}/${p}${mask}`, { method: 'PATCH', headers: h, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, V(v)])) }) }).then((r) => r.status);
const get = (p, h = {}) => fetch(`${FS}/${p}`, { headers: h }).then((r) => r.status);
const del = (p, h = {}) => fetch(`${FS}/${p}`, { method: 'DELETE', headers: h }).then((r) => r.status);
async function google() {
  const sub = rid(8);
  const g = await (await fetch(`${AU}/accounts:signInWithIdp?key=demo`, { method: 'POST', headers: J, body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(JSON.stringify({ sub, email: sub + '@example.com', email_verified: true }))}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true }) })).json();
  return { uid: g.localId, mail: sub + '@example.com', h: { authorization: `Bearer ${g.idToken}`, ...J } };
}
(async () => {
  const [own, co, evil] = await Promise.all([google(), google(), google()]);
  const hub = rid(28), fid = rid(28);
  const proof = sha(hub + ':manager'), hubHash = sha(proof);
  for (const f of [hub, fid]) {
    ok((await put(`families/${f}/config/meta`, { owner: own.uid, createdAt: 1 }, own.h)) === 200, 'owner opens a space');
    ok((await put(`families/${f}/config/meta`, { hub: hubHash }, own.h, '?updateMask.fieldPaths=hub')) === 200, 'owner sets the co-manager check');
  }
  const P = `families/${fid}`;
  for (const d of ['command', 'settings', 'secrets', 'people', 'x']) ok((await put(`${P}/config/${d}`, { data: '{}' }, own.h)) === 200, `owner writes config/${d}`);
  ok((await put(`${P}/reports/w1`, { data: '{}' }, own.h)) === 200, 'owner writes a report');
  // 학생 기기 (로그인 없음)
  for (const d of ['config/command', 'config/settings', 'config/secrets', 'config/new', 'config/meta', 'reports/w1', 'pushSubs/a', 'other/a', `managers/${evil.uid}`])
    ok((await put(`${P}/${d}`, { data: '{}', proof: 'x' })) === 403, `device cannot write ${d}`);
  for (const d of ['schedules/2026-12-24', 'submissions/a', 'events/a', 'qna/a', 'qnaPhotos/a', 'notebook/a', 'devices/a', 'aiUsage/a', 'digests/a', 'notify/a']) {
    ok((await put(`${P}/${d}`, { data: '{}' })) === 200, `device writes ${d}`);
    ok((await del(`${P}/${d}`)) === 403, `device cannot delete ${d}`);
    const log = /^(events|aiUsage|notify)/.test(d);
    ok((await put(`${P}/${d}`, { data: '{}' })) === 200, `device may resend ${d}`);
    ok((await put(`${P}/${d}`, { data: '{"x":1}' })) === (log ? 403 : 200), `device ${log ? 'cannot rewrite' : 'updates'} ${d}`);
  }
  for (const d of ['config/command', 'config/settings', 'config/secrets', 'config/meta', 'schedules/2026-12-24', 'qna/a']) ok((await get(`${P}/${d}`)) === 200, `device reads ${d}`);
  // 많이 쌓이는 기록은 크기를 본다. 앱이 자르는 만큼(글 2000자·자료 8000자를 잠근 것)은 통과한다
  const kb = (n) => 'e1:' + 'x'.repeat(n * 1000);
  ok((await put(`${P}/events/big`, { date: '2026-12-24', type: kb(0.1), text: kb(8), data: kb(33), deviceId: kb(0.1), at: 1 })) === 200, 'the longest real event passes');
  for (const [d, o] of [['events/b1', { data: kb(60) }], ['events/b2', { text: kb(30), data: kb(30) }], ['aiUsage/b', { data: kb(6) }], ['notify/b', { t: kb(60) }], ['events/b3', { junk: 'x' }], ['events/b4', { at: kb(60) }]])
    ok((await put(`${P}/${d}`, o)) === 403, `oversized or odd record refused ${d}`);
  ok((await put(`${P}/submissions/p`, { date: '2026-12-24', photo: kb(900) })) === 200, 'photos may be large');
  // 다른 선생님
  ok((await put(`${P}/config/command`, { data: '{}' }, evil.h)) === 403, 'another google account cannot write commands');
  ok((await put(`${P}/config/meta`, { owner: evil.uid }, evil.h, '?updateMask.fieldPaths=owner')) === 403, 'cannot take over a space');
  ok((await put(`${P}/config/meta`, { hub: hubHash }, evil.h, '?updateMask.fieldPaths=hub')) === 403, 'cannot change the co-manager check');
  ok((await put(`${P}/config/meta`, { owner: evil.uid }, own.h, '?updateMask.fieldPaths=owner')) === 403, 'owner cannot give the space away');
  for (const pr of ['x', hubHash, sha(fid + ':manager')]) ok((await put(`${P}/managers/${evil.uid}`, { proof: pr, at: 1 }, evil.h)) === 403, 'wrong proof refused');
  ok((await put(`${P}/managers/${evil.uid}`, { proof, at: 1 }, co.h)) === 403, 'cannot register someone else');
  // 공동 관리자
  ok((await put(`${P}/managers/${co.uid}`, { proof, at: 1, mail: own.mail }, co.h)) === 403, 'co-manager cannot show another address');
  ok((await put(`${P}/managers/${co.uid}`, { proof, at: 1, mail: co.mail }, co.h)) === 200 && (await put(`${P}/managers/${co.uid}`, { proof, at: 1 }, co.h)) === 200, 'co-manager registers with the hub code');
  ok((await put(`${P}/config/command`, { data: '{}' }, co.h)) === 200, 'co-manager writes commands');
  ok((await get(`${P}/managers/${co.uid}`)) === 403 && (await get(`${P}/managers`)) === 403, 'device cannot read the proof');
  ok((await del(`${P}/config/meta`, own.h)) === 403, 'meta cannot be deleted');
  ok((await del(`${P}/submissions/a`, own.h)) === 200, 'owner deletes');
  // 초대
  const inv = `invites/${co.mail}`;
  ok((await put(inv, { owner: evil.uid, from: own.mail, data: '{}' }, evil.h)) === 403, 'invite cannot pretend to be from someone else');
  ok((await put(inv, { owner: evil.uid, data: '{}' }, evil.h)) === 403, 'invite without a sender refused');
  ok((await put(inv, { owner: own.uid, from: own.mail, data: '{}' })) === 403, 'invite needs sign-in');
  ok((await put(inv, { owner: own.uid, from: own.mail, data: '{}' }, own.h)) === 200, 'teacher invites');
  ok((await put(inv, { owner: evil.uid, from: evil.mail, data: '{}' }, evil.h)) === 403 && (await del(inv, evil.h)) === 403, 'another account cannot replace or delete the invite');
  ok((await get(inv, evil.h)) === 403 && (await get(inv)) === 403 && (await get(inv, co.h)) === 200, 'only the invited person (and the sender) reads it');
  ok((await del(inv, own.h)) === 200, 'teacher deletes the invite');
  await put(inv, { owner: evil.uid, from: evil.mail, data: '{}' }, evil.h);
  ok((await del(inv, co.h)) === 200 && (await put(inv, { owner: own.uid, from: own.mail, data: '{}' }, own.h)) === 200, 'the invited person clears a stranger\'s invite, so the real teacher can invite');
  await del(inv, own.h);
  ok((await get(`${P}/config`)) === 200 && (await get(`${P}/managers`, co.h)) === 403, 'config can be listed (encryption, deletion), managers only by the owner');
  ok((await put(`${P}/config/meta`, { blocked: 'removed' }, J, '?updateMask.fieldPaths=blocked')) === 403 && (await put(`${P}/config/meta`, { blocked: 'removed' }, evil.h, '?updateMask.fieldPaths=blocked')) === 403, 'device and strangers cannot close a space');
  ok((await put(`${P}/config/meta`, { blocked: 'teacher' }, own.h, '?updateMask.fieldPaths=blocked')) === 403, 'teacher can only mark it removed');
  await put(`${P}/pushSubs/s1`, { endpoint: 'https://fcm.googleapis.com/x' }, own.h);
  ok((await get(`${P}/pushSubs/s1`)) === 403 && (await get(`${P}/pushSubs`)) === 403 && (await get(`${P}/pushSubs`, own.h)) === 200, "a device cannot read the teacher's push addresses");
  // 주인이 공동 관리자를 내보내고 매니저 코드를 바꾸면 옛 코드로는 다시 못 들어온다
  const put2 = (h) => put(`${P}/managers/${co.uid}`, { proof, at: 3 }, h);
  ok((await get(`${P}/managers`, own.h)) === 200 && (await del(`${P}/managers/${co.uid}`, evil.h)) === 403 && (await del(`${P}/managers/${co.uid}`, own.h)) === 200, 'only the owner removes a co-manager');
  await put(`${P}/config/meta`, { hub: sha(sha('new')) }, own.h, '?updateMask.fieldPaths=hub');
  ok((await put(`${P}/config/command`, { data: '{}' }, co.h)) === 403 && (await put2(co.h)) === 403, 'removed co-manager cannot write or come back with the old code');
  await put(`${P}/config/meta`, { hub: hubHash }, own.h, '?updateMask.fieldPaths=hub');
  ok((await put2(co.h)) === 200, 'with the right code again');
  // 모든 기기 로그아웃 (owners/{uid}.since)
  const cap = `owners/${own.uid}`, sec = Math.floor(Date.now() / 1000);
  await put(cap, { since: sec + 60 }, O);
  ok((await put(`${P}/config/command`, { data: '{}' }, own.h)) === 403 && (await get(`users/${own.uid}`, own.h)) === 403 && (await get(`${P}/pushSubs`, own.h)) === 403, 'a login older than "log out everywhere" is refused');
  await put(cap, { since: sec - 60 }, O);
  ok((await put(`${P}/config/command`, { data: '{}' }, own.h)) === 200 && (await get(`users/${own.uid}`, own.h)) === 404, 'a newer login works');
  ok((await put(cap, { since: 0 }, own.h)) === 403, 'only the server writes it');
  // 운영자가 내보낸 계정은 남의 공간의 공동 관리자 자리와 초대로도 못 들어온다
  const cmd = `${P}/config/command`;
  ok((await put(cmd, { data: '{}' }, co.h)) === 200, 'co-manager writes');
  await put(`owners/${co.uid}`, { blocked: 1 }, O);
  ok((await put(cmd, { data: '{}' }, co.h)) === 403 && (await put(`${P}/managers/${co.uid}`, { proof, at: 2 }, co.h)) === 403, 'expelled co-manager cannot write or register again');
  ok((await put('invites/new@x.com', { owner: co.uid, from: co.mail, data: '{}' }, co.h)) === 403, 'expelled account cannot send invites');
  ok((await put(cmd, { data: '{}' }, own.h)) === 200, 'the owner still writes');
  // 막히면 아무도 못 쓴다
  await put(`${P}/config/meta`, { blocked: 1 }, O, '?updateMask.fieldPaths=blocked');
  ok((await put(`${P}/config/command`, { data: '{}' }, own.h)) === 403 && (await put(`${P}/events/b`, { data: '{}' })) === 403, 'blocked space: no writes');
  ok((await get(`${P}/qna/a`)) === 403 && (await get(`${P}/config/command`)) === 200, 'blocked space: records closed, command readable');
  ok((await put(`${P}/config/meta`, { hub: sha('x') }, own.h, '?updateMask.fieldPaths=hub')) === 200, 'hub hash can still be set');
  ok((await fetch(`${FS}/${P}/config/meta?updateMask.fieldPaths=blocked`, { method: 'PATCH', headers: own.h, body: '{"fields":{}}' })).status === 403, 'owner cannot unblock');
  ok((await put(`${P}/config/meta`, { blocked: 'removed' }, own.h, '?updateMask.fieldPaths=blocked')) === 403, 'operator block cannot be replaced');
  ok((await get('families')) === 403 && (await get('users')) === 403 && (await get('invites')) === 403 && (await get('owners')) === 403, 'nothing can be listed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
