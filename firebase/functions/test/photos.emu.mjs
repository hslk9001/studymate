// 7일 지난 사진만 지우는지 (Firestore 에뮬레이터에서)
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { prunePhotos } from '../photos.js';

initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = getFirestore();
const f = db.doc(`families/photo${Date.now()}`);
const DAY = 86400000;
await f.collection('submissions').doc('a').set({ photo: 'e1:' + 'x'.repeat(5000), status: 's', createdAt: Date.now() + 999 * DAY }); // 시각을 지어내도
await f.collection('submissions').doc('b').set({ photo: '', status: 's', createdAt: 1 });
await f.collection('qnaPhotos').doc('q').set({ data: 'e1:x', createdAt: Date.now() });
const seen = async () => [(await f.collection('submissions').doc('a').get()).data(), (await f.collection('qnaPhotos').doc('q').get()).exists];

await prunePhotos(db, Date.now() + 6 * DAY);
let [a, q] = await seen();
assert.ok(a.photo && q, '6일째는 남는다');
assert.equal((await prunePhotos(db, Date.now() + 8 * DAY)).failed, 0);
[a, q] = await seen();
assert.ok(!('photo' in a) && a.status === 's' && !q, '8일째는 사진만 지워진다');

// 닫은 공간: 지우는 도중에 들어온 기록과 메일까지 지우고, 기기가 볼 명령과 닫힘 표시만 남긴다. 다른 까닭으로 막힌 공간은 그대로
const [shut, stopped] = ['shut', 'stopped'].map((n) => db.doc(`families/${n}${Date.now()}`));
for (const [g, blocked] of [[shut, 'removed'], [stopped, 'operator']]) {
  await g.collection('config').doc('meta').set({ owner: 'u', blocked });
  await g.collection('config').doc('command').set({ rev: 1 });
  await g.collection('config').doc('settings').set({ json: 'e1:x' });
  await g.collection('events').doc('late').set({ text: 'e1:x' });
  await g.collection('managers').doc('m').set({ mail: 'a@example.com' });
}
assert.equal((await prunePhotos(db, Date.now())).failed, 0);
const left = async (g) => (await Promise.all((await g.listCollections()).map(async (c) => (await c.get()).docs.map((d) => d.ref.path.split('/').slice(2).join('/'))))).flat().sort();
assert.deepEqual(await left(shut), ['config/command', 'config/meta']);
assert.equal((await left(stopped)).length, 5);
console.log('PASS closed spaces are emptied, blocked ones are kept');
console.log('PASS photos older than 7 days are removed, records stay');
