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
console.log('PASS photos older than 7 days are removed, records stay');
