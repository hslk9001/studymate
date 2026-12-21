// 서비스 모드: 여러 선생님이 운영자의 Firebase 하나와 운영자의 AI 를 같이 쓴다.
//
// 빌드할 때(GitHub 저장소 Variables) 다음이 다 있으면 켜진다.
//   VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID  — 운영자 Firebase
//   VITE_AI_BASE      — AI 중계 서버 주소 (firebase/functions 의 ai 함수 주소)
//   VITE_AI_PROVIDERS — 제공하는 AI 회사 (예: claude,openai). 비우면 세 회사 모두
//   VITE_AI_CAP_USD   — 선생님 한 명의 월 한도 안내용 (서버의 MONTHLY_CAP_USD 와 같게)
//
// 기기·웹은 AI 를 이 서버를 거쳐 부르고, 키 자리에는 「통행 키」 smp.<공간 id> 를 넣는다.
// 진짜 키는 서버에만 있다.
import type { AiProvider, Secrets } from './types';

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

/** AI 중계 서버 주소 (끝 / 없이). 비면 각 회사에 직접 */
export const AI_BASE = (env.VITE_AI_BASE ?? '').trim().replace(/\/+$/, '');

export function isService(): boolean {
  return !!AI_BASE && !!env.VITE_FIREBASE_API_KEY?.trim() && !!env.VITE_FIREBASE_PROJECT_ID?.trim();
}

const ALL: AiProvider[] = ['claude', 'gemini', 'openai'];
/** 서비스가 제공하는 AI 회사 */
export function serviceProviders(): AiProvider[] {
  const l = (env.VITE_AI_PROVIDERS ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x): x is AiProvider => (ALL as string[]).includes(x));
  return l.length ? l : ALL;
}

export function serviceCapUsd(): number | null {
  const v = Number(env.VITE_AI_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export const passKey = (fid: string) => `smp.${fid}`;
export const isPassKey = (k: string | undefined) => !!k && /^smp\.[A-Za-z0-9]{24,64}$/.test(k);

/** 그 공간이 쓸 통행 키 (세 회사 자리 모두 같은 값) */
export function passSecrets(fid: string): Secrets {
  const k = passKey(fid);
  return { claudeApiKey: k, geminiApiKey: k, openaiApiKey: k };
}
