// firebase/firestore.rules 와 같은 내용
export const RULES_TEXT = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // families/{비밀 공간 id}/... : 사람(학생)마다, 그리고 선생님(사람 목록)마다 하나씩 있는 공간.
    // id 는 28자리 무작위 문자열이라 모르면 접근할 수 없고, 공간 목록은 볼 수 없다.
    match /families/{fid}/{col}/{docId} {
      allow read, write: if fid.size() >= 24;
    }

    // users/{구글 로그인 uid} : 내 계정에 저장한 사람 목록 링크. 본인만.
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }

    // invites/{학생 구글 메일} : 선생님이 만든 초대. 그 메일로 로그인한 학생과 만든 선생님만 읽을 수 있다.
    match /invites/{email} {
      allow get: if request.auth != null
        && ((request.auth.token.email_verified == true && request.auth.token.email.lower() == email)
          || resource.data.owner == request.auth.uid);
      // from: 초대한 사람의 진짜 구글 메일. 학생이 연결하기 전에 보고 모르는 사람이면 거절한다
      function mine() {
        return request.auth != null && request.resource.data.owner == request.auth.uid
          && request.resource.data.from == request.auth.token.email && request.auth.token.email_verified == true;
      }
      allow create: if mine();
      allow update: if mine() && resource.data.owner == request.auth.uid;
      // 받은 사람도 지울 수 있다: 모르는 사람이 먼저 만든 초대가 진짜 선생님의 초대를 막지 못하게
      allow delete: if request.auth != null && (resource.data.owner == request.auth.uid
        || (request.auth.token.email_verified == true && request.auth.token.email.lower() == email));
    }
  }
}
`;
