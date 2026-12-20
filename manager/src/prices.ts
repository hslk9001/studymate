import type { AiFeature, AiProvider } from './types';

/**
 * 100만 토큰당 달러 (입력, 출력).
 * Claude 는 Anthropic 공식 가격, OpenAI·제미나이는 2026년 12월에 찾은 공개 자료라 바뀌었을 수 있다.
 */
export const PRICES: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
  'gpt-5.6-luna': [0.2, 1.2],
  'gpt-5.6-terra': [2, 12],
  'gpt-5.6-sol': [5, 30],
  'gemini-4-hydrogen': [1.5, 7.5],
};

export const WON_PER_USD = 1450;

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

/** 토큰 수 → 원 (가격을 모르는 모델이면 null) */
export function costWon(model: string, inTok: number, outTok: number): number | null {
  const p = priceOf(model);
  if (!p) return null;
  return ((inTok * p[0] + outTok * p[1]) / 1e6) * WON_PER_USD;
}

export function wonLabel(w: number): string {
  if (w < 1) return w < 0.05 ? '0원' : `${w.toFixed(1)}원`;
  if (w < 10) return `${w.toFixed(1)}원`;
  return `${Math.round(w).toLocaleString('ko-KR')}원`;
}

/** 기능 한 번에 대략 얼마인지 (설정 화면 표시용) */
export function estimateLabel(feature: AiFeature, provider: AiProvider, model: string): string {
  const [i, o] = FEATURE_TOKENS[feature];
  const w = costWon(model, i, o);
  if (w === null) return provider === 'gemini' ? '무료 키면 0원' : '가격 정보 없음';
  return `한 번에 약 ${wonLabel(w)}`;
}
