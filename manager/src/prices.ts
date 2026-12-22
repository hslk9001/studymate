import type { AiFeature, AiProvider } from './types';

/**
 * 100만 토큰당 달러 (입력, 출력).
 * 세 회사 공식 가격표 기준 (2026-12-22 확인). firebase/functions/relay.js 와 같은 값이어야 한다.
 */
export const PRICES: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-fable-5-1': [10, 50],
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-sonnet-5-6': [2, 10],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
  'gpt-6.3-astra': [8, 40],
  'gpt-6.2-astra': [8, 40],
  'gpt-6-astra': [10, 50],
  'gpt-6.2-sol': [2, 10],
  'gpt-6.1-sol': [2, 10],
  'gpt-6-sol': [2, 10],
  'gpt-6.1-terra': [1, 5],
  'gpt-6-luna': [0.1, 0.5],
  'gpt-5.6-sol': [5, 30],
  'gpt-5.6-terra': [2, 12],
  'gpt-5.6-luna': [0.2, 1.2],
  'gemini-4-carbon': [4, 20],
  'gemini-4-neon': [3, 15],
  'gemini-4-hydrogen': [1.5, 7.5],
  'gemini-helium': [1.5, 7.5],
  // 2026-12-31 까지는 절반 값. 며칠 차이라 새 가격으로 적어 둔다
  'gemini-3.8-flash': [1.5, 7.5],
  'gemini-3.6-flash': [1.5, 7.5],
  'gemini-3.5-flash-lite': [0.3, 2.5],
  'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-3.1-pro-preview': [2, 12],
};

/** 기능 한 번에 대략 드는 토큰 (입력, 출력·생각 포함). 사진 한 장은 1,500 토큰쯤 */
export const FEATURE_TOKENS: Record<AiFeature, [number, number]> = {
  photo: [3200, 1500],
  schedule: [3200, 3000],
  quiz: [3600, 2000],
  qna: [2200, 2000],
  apps: [900, 400],
  report: [2600, 1800],
};

export function priceOf(model: string): [number, number] | null {
  return PRICES[model] ?? null;
}

/** 토큰 수 → 달러 (가격을 모르는 모델이면 null). 원으로 바꾸지 않고 회사들이 청구하는 달러 그대로 보여 준다 */
export function costUsd(model: string, inTok: number, outTok: number): number | null {
  const p = priceOf(model);
  if (!p) return null;
  return (inTok * p[0] + outTok * p[1]) / 1e6;
}

/** $0.0024 · $0.31 · $12.40 · $1,234 처럼. 1센트보다 작으면 소수 넷째 자리까지 */
export function usdLabel(d: number): string {
  if (d <= 0) return '$0';
  if (d < 0.0001) return '$0.0001 미만';
  if (d < 0.01) return `$${d.toFixed(4)}`;
  if (d < 1000) return `$${d.toFixed(2)}`;
  return `$${Math.round(d).toLocaleString('en-US')}`;
}

/** 기능 한 번에 대략 얼마인지 (설정 화면 표시용) */
export function estimateLabel(feature: AiFeature, provider: AiProvider, model: string): string {
  const [i, o] = FEATURE_TOKENS[feature];
  const d = costUsd(model, i, o);
  const free = provider === 'gemini' && !/carbon|neon|pro/.test(model); // 무료 등급이 없는 제미나이 모델
  if (d === null) return free ? '무료 키면 $0' : '가격 정보 없음';
  return `한 번에 약 ${usdLabel(d)}${free ? ' (무료 키면 $0)' : ''}`;
}
