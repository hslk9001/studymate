// 사진 보관 기간 지키기. 평소에는 매니저 앱이 하루 뒤에 지우지만(manager/src/db.ts prunePhotos),
// 선생님이 앱을 안 열어도 7일이 넘은 사진은 서버가 지운다. 기록과 AI 판정은 남는다.
import { FieldValue } from 'firebase-admin/firestore';

const KEEP = 7 * 24 * 3600 * 1000;
const MOST = 2000; // 한 공간에 사진을 쏟아부어도 다른 공간 차례가 오게. 남은 것은 내일 지운다

// 선생님이 닫은 공간에 남은 것을 지운다: 지우는 도중에 학생 기기가 새로 쓴 기록, 공동 관리자 메일.
// 「연결 끊김」 명령(config/command)과 닫힘 표시(config/meta)만 남긴다 (manager/src/db.ts wipe)
async function purge(db, f) {
  for (const c of await f.listCollections()) if (c.id !== 'config') await db.recursiveDelete(c);
  const conf = await f.collection('config').select().get();
  await Promise.all(conf.docs.filter((d) => d.id !== 'meta' && d.id !== 'command').map((d) => d.ref.delete()));
}

export async function prunePhotos(db, now) {
  // 기기가 적은 시각(createdAt)은 지어낼 수 있으니 서버가 만든 시각을 본다
  const old = (snap) => snap.docs.filter((d) => d.createTime.toMillis() < now - KEEP);
  let gone = 0, failed = 0;
  for (const f of await db.collection('families').listDocuments()) {
    try {
      if ((await f.collection('config').doc('meta').get()).get('blocked') === 'removed') {
        await purge(db, f);
        continue;
      }
      // 사진이 남은 것만 읽는다 (지운 것은 다음부터 안 걸린다)
      const subs = await f.collection('submissions').where('photo', '>', '').select('createdAt').limit(MOST).get();
      const asks = await f.collection('qnaPhotos').select('createdAt').limit(MOST).get();
      await Promise.all([...old(subs).map((d) => d.ref.update({ photo: FieldValue.delete() })), ...old(asks).map((d) => d.ref.delete())]);
      gone += old(subs).length + old(asks).length;
    } catch {
      failed++; // 한 공간이 안 돼도 나머지는 지운다. 내일 다시 한다
    }
  }
  return { gone, failed };
}
