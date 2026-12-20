// firebase/firestore.rules 와 같은 내용
export const RULES_TEXT = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // families/{가족 비밀 id}/... 아래만 쓸 수 있다.
    // 가족 id 는 28자리 무작위 문자열이라 모르면 접근할 수 없고, 목록 조회는 막혀 있다.
    match /families/{fid}/{col}/{docId} {
      allow read, write: if fid.size() >= 24;
    }
  }
}`;
