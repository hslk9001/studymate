// AI 중계의 순수 로직 (Firebase 없이 테스트할 수 있게 분리)
//
// 기기와 웹은 평소처럼 각 회사 API 모양으로 요청을 보내되, 주소만 이 서버로 바꾸고
// API 키 자리에 「통행 키」 smp.<공간 id> 를 넣는다. 서버는 통행 키로 어느 선생님 공간인지 찾고,
// 이번 달 한도 안이면 진짜 키를 붙여 회사로 넘긴다. 진짜 키는 서버 밖으로 나가지 않는다.

/** 100만 토큰당 달러 (입력, 출력). manager/src/prices.ts 와 같은 값 */
export const PRICES = {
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

/** 모르는 모델도 한도에 들어가게 넉넉히 잡는다 */
export function priceOf(model) {
  const m = String(model || '').toLowerCase().replace(/^models\//, '').replace(/-\d{4}-?\d{2}-?\d{2}$/, ''); // 답에는 날짜 붙은 이름이 오기도 한다
  if (PRICES[m]) return PRICES[m];
  if (m.startsWith('gemini') && /flash|lite/.test(m)) return [1.5, 7.5];
  if (m.startsWith('gemini')) return [4, 20];
  return [10, 50];
}

export function costUsd(model, inTok, outTok) {
  const [i, o] = priceOf(model);
  return (Math.max(0, inTok) * i + Math.max(0, outTok) * o) / 1e6;
}

/** 이번 달 이름 (한국 시간 기준) 예: 202612 */
export function monthKey(now = Date.now()) {
  const d = new Date(now + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 오늘 날짜의 일 (한국 시간 기준) 예: 05 */
export const dayKey = (now = Date.now()) => new Date(now + 9 * 3600 * 1000).toISOString().slice(8, 10);

const PASS = /^smp\.([A-Za-z0-9]{24,64})$/;

/** 요청에서 통행 키를 꺼내 공간 id 를 돌려준다. 없거나 모양이 틀리면 null */
export function familyFromRequest(headers, query = {}) {
  const h = (k) => {
    const v = headers[k] ?? headers[k.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const cands = [h('x-api-key'), h('x-goog-api-key'), query.key];
  const auth = h('authorization');
  if (auth && /^bearer\s+/i.test(auth)) cands.push(auth.replace(/^bearer\s+/i, ''));
  for (const c of cands) {
    const m = typeof c === 'string' ? c.trim().match(PASS) : null;
    if (m) return m[1];
  }
  return null;
}

/**
 * 경로를 회사 주소로 바꾼다. 허용한 경로만 통과.
 *   /claude/v1/messages
 *   /openai/v1/chat/completions · /openai/v1/responses · /openai/v1/models
 *   /gemini/v1beta/models · /gemini/v1beta/models/<모델>:generateContent
 */
export function route(path, method) {
  const p = String(path || '').replace(/\/{2,}/g, '/');
  let m;
  if (method === 'POST' && p === '/claude/v1/messages') return { provider: 'claude', upstream: 'https://api.anthropic.com/v1/messages', billable: true };
  if (method === 'POST' && (m = p.match(/^\/openai\/v1\/(chat\/completions|responses)$/)))
    return { provider: 'openai', upstream: `https://api.openai.com/v1/${m[1]}`, billable: true };
  if (method === 'GET' && p === '/openai/v1/models') return { provider: 'openai', upstream: 'https://api.openai.com/v1/models', billable: false };
  if (method === 'POST' && (m = p.match(/^\/gemini\/v1beta\/models\/([A-Za-z0-9._-]+):generateContent$/)))
    return { provider: 'gemini', upstream: `https://generativelanguage.googleapis.com/v1beta/models/${m[1]}:generateContent`, billable: true, model: m[1] };
  if (method === 'GET' && p === '/gemini/v1beta/models') return { provider: 'gemini', upstream: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', billable: false };
  return null;
}

/** 회사 응답에서 (모델, 입력 토큰, 출력 토큰) 을 꺼낸다 */
export function usageOf(provider, body, fallbackModel = '') {
  try {
    const j = typeof body === 'string' ? JSON.parse(body) : body;
    if (provider === 'claude') {
      const u = j.usage || {};
      const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      return { model: j.model || fallbackModel, inTok, outTok: u.output_tokens || 0 };
    }
    if (provider === 'openai') {
      const u = j.usage || {};
      return { model: j.model || fallbackModel, inTok: u.input_tokens ?? u.prompt_tokens ?? 0, outTok: u.output_tokens ?? u.completion_tokens ?? 0 };
    }
    if (provider === 'gemini') {
      const u = j.usageMetadata || {};
      return { model: j.modelVersion || fallbackModel, inTok: u.promptTokenCount || 0, outTok: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
    }
  } catch {
    /* 응답이 JSON 이 아니면 0 */
  }
  return { model: fallbackModel, inTok: 0, outTok: 0 };
}

/** 세 회사 모두 읽을 수 있는 오류 모양 ({error:{message}}) */
export function errorBody(type, message) {
  return JSON.stringify({ type: 'error', error: { type, code: type, status: type, message } });
}

/** 회사로 넘길 머리글. 진짜 키는 여기서만 붙는다 */
export function upstreamHeaders(provider, key, inHeaders) {
  const h = { 'content-type': 'application/json' };
  const pick = (k) => {
    const v = inHeaders[k];
    return Array.isArray(v) ? v[0] : v;
  };
  if (provider === 'claude') {
    h['x-api-key'] = key;
    h['anthropic-version'] = pick('anthropic-version') || '2023-06-01';
    const beta = pick('anthropic-beta');
    if (beta) h['anthropic-beta'] = beta;
  } else if (provider === 'openai') {
    h.authorization = `Bearer ${key}`;
  } else {
    h['x-goog-api-key'] = key;
  }
  return h;
}
