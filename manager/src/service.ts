// 서비스 모드: 여러 선생님이 운영자의 Firebase 하나와 운영자의 AI 를 같이 쓴다.
//
// 빌드할 때(GitHub 저장소 Variables) 다음이 다 있으면 켜진다.
//   VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID  — 운영자 Firebase
//   VITE_AI_BASE      — AI 중계 서버 주소 (firebase/functions 의 ai 함수 주소)
//   VITE_AI_CAP_USD   — 선생님 한 명의 월 한도 안내용 (서버의 MONTHLY_CAP_USD 와 같게)
//
// 기기·웹은 AI 를 이 서버를 거쳐 부르고, 키 자리에는 「통행 키」 smp.<공간 id> 를 넣는다.
// 진짜 키는 서버에만 있다. 어떤 AI 를 쓸지는 운영자가 총괄 페이지(…/admin/)에서 고른다.
import type { Secrets } from './types';

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

/** AI 중계 서버 주소 (끝 / 없이). 비면 각 회사에 직접 */
export const AI_BASE = (env.VITE_AI_BASE ?? '').trim().replace(/\/+$/, '');

/** 운영자 Firebase 프로젝트 */
export const SERVICE_PROJECT = (env.VITE_FIREBASE_PROJECT_ID ?? '').trim();

export function isService(): boolean {
  return !!AI_BASE && !!env.VITE_FIREBASE_API_KEY?.trim() && !!SERVICE_PROJECT;
}

export function serviceCapUsd(): number | null {
  const v = Number(env.VITE_AI_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** 운영자가 총괄 페이지에서 볼 수 있는 것 (선생님에게 알리는 글). firebase/functions/admin.js 와 맞아야 한다 */
export const OPERATOR_SEES =
  '서비스 운영자는 구글 메일, 호칭, 학생 이름·종류·수, 기기 수, 접속 시각, 인증·질문 개수, AI 사용량을 볼 수 있어요. 질문 대화, 사진, 일과표 내용은 볼 수 없어요.';

export const passKey = (fid: string) => `smp.${fid}`;
export const isPassKey = (k: string | undefined) => !!k && /^smp\.[A-Za-z0-9]{24,64}$/.test(k);

/** 그 공간이 쓸 통행 키 (세 회사 자리 모두 같은 값) */
export function passSecrets(fid: string): Secrets {
  const k = passKey(fid);
  return { claudeApiKey: k, geminiApiKey: k, openaiApiKey: k };
}

/** 구글로 로그인한 Firebase 앱의 이름 (auth.ts 가 만들고 db.ts 가 같이 쓴다) */
export const authAppName = (projectId: string) => `studymate-auth-${projectId}`;
