import type { GlobalSettings } from './types';

/** 예전에 기본·추천이던 모델 → 같은 급의 현행 모델 (값이 같거나 더 싼 것만) */
const NEWER: Record<string, string> = {
  'claude-opus-5-5': 'claude-opus-5-6',
  'claude-sonnet-5-5': 'claude-sonnet-5-6',
  'gpt-5.6-luna': 'gpt-6-luna',
  'gpt-5.6-terra': 'gpt-6.1-terra',
  'gemini-3.8-flash': 'gemini-helium',
};
const up = (m: string | undefined) => (m && NEWER[m]) || m;

/** 올릴 것이 있으면 바뀐 설정, 없으면 null */
export function upgradeModels<G extends Partial<GlobalSettings>>(g: G): G | null {
  const next = {
    ...g,
    model: up(g.model),
    geminiModel: up(g.geminiModel),
    openaiModel: up(g.openaiModel),
    aiRoutes: Object.fromEntries(Object.entries(g.aiRoutes ?? {}).map(([f, r]) => [f, { ...r, model: up(r.model) ?? '' }])),
  };
  const key = (x: Partial<GlobalSettings>) => JSON.stringify([x.model, x.geminiModel, x.openaiModel, Object.values(x.aiRoutes ?? {}).map((r) => r.model)]);
  return key(next) === key(g) ? null : (next as G);
}
