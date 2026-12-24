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
  if (Object.hasOwn(PRICES, m)) return PRICES[m];
  if (m.startsWith('gemini') && /flash|lite/.test(m)) return [1.5, 7.5];
  if (m.startsWith('gemini')) return [4, 20];
  return [10, 50];
}

export function costUsd(model, inTok, outTok) {
  const [i, o] = priceOf(model);
  // 입력이 길면 값이 뛰는 모델이 있다 (하이쿠 5.5 는 10만 토큰부터 5배, 제미나이·OpenAI 는 20만 넘어서 2배까지). 앱은 이만큼 안 보내니 비싼 쪽으로 친다
  const long = /haiku-5-5/.test(model) && inTok > 100_000 ? 5 : inTok > 200_000 ? 2 : 1;
  return (long * (Math.max(0, inTok) * i + Math.max(0, outTok) * o)) / 1e6;
}

/** 이번 달 이름 (한국 시간 기준) 예: 202612 */
export function monthKey(now = Date.now()) {
  const d = new Date(now + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 오늘 날짜의 일 (한국 시간 기준) 예: 05 */
export const dayKey = (now = Date.now()) => new Date(now + 9 * 3600 * 1000).toISOString().slice(8, 10);

const PASS = /^smp\.([A-Za-z0-9]{24,64})$/;

/** 요청에서 통행 키를 꺼내 공간 id 를 돌려준다. 없거나 모양이 틀리면 null. 주소(?key=)로는 받지 않는다 (서버 기록에 남아서) */
export function familyFromRequest(headers) {
  const h = (k) => {
    const v = headers[k] ?? headers[k.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const cands = [h('x-api-key'), h('x-goog-api-key')];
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
 *   /openai/v1/responses · /openai/v1/models
 *   /gemini/v1beta/models · /gemini/v1beta/models/<모델>:generateContent
 */
export function route(path, method) {
  const p = String(path || '').replace(/\/{2,}/g, '/');
  let m;
  if (method === 'POST' && p === '/claude/v1/messages') return { provider: 'claude', upstream: 'https://api.anthropic.com/v1/messages', billable: true };
  if (method === 'POST' && p === '/openai/v1/responses') return { provider: 'openai', upstream: 'https://api.openai.com/v1/responses', billable: true };
  if (method === 'GET' && p === '/openai/v1/models') return { provider: 'openai', upstream: 'https://api.openai.com/v1/models', billable: false };
  if (method === 'POST' && (m = p.match(/^\/gemini\/v1beta\/models\/([A-Za-z0-9._-]+):generateContent$/)))
    return { provider: 'gemini', upstream: `https://generativelanguage.googleapis.com/v1beta/models/${m[1]}:generateContent`, billable: true, model: m[1] };
  if (method === 'GET' && p === '/gemini/v1beta/models') return { provider: 'gemini', upstream: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', billable: false };
  return null;
}

// 기기가 실제로 쓰는 만큼에 여유를 둔 상한. 제미나이만 넉넉한 것은 생각한 글자도 여기에 들어가서다
const MAX_OUT = { claude: 16000, openai: 16000, gemini: 32000 };
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 12;
const IMAGE_TOKENS = 5000;
// 앱이 보내는 글은 길어야 몇만 자다. 아주 긴 글은 값이 몇 배로 뛰는 모델이 있어서 (하이쿠 10만, 제미나이 20만 토큰부터) 받지 않는다
const MAX_CHARS = 100_000;

const only = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const capped = (n, max) => (Number.isInteger(n) && n > 0 ? Math.min(n, max) : max);
const isImage = (mime, data) => /^image\/[a-z0-9.+-]+$/.test(mime || '') && typeof data === 'string';
/**
 * 글과 (주소가 아니라 내용이 든) 사진만. 주소로 부르는 문서·영상은 토큰이 얼마나 나올지 알 수 없다.
 * 아는 칸만 새로 옮겨 담는다: cache_control(캐시 쓰기는 2배 값)이나 detail(큰 사진) 같은 것이 따라가지 않게. 모르는 모양이면 null
 */
const PART = {
  claude: (p) =>
    p?.type === 'text' && typeof p.text === 'string'
      ? { type: 'text', text: p.text }
      : p?.type === 'image' && p.source?.type === 'base64' && isImage(p.source.media_type, p.source.data)
        ? { type: 'image', source: only(p.source, ['type', 'media_type', 'data']) }
        : null,
  openai: (p) =>
    p?.type === 'input_text' && typeof p.text === 'string'
      ? { type: 'input_text', text: p.text }
      : p?.type === 'input_image' && typeof p.image_url === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/.test(p.image_url)
        ? { type: 'input_image', image_url: p.image_url }
        : null,
  gemini: (p) =>
    p && Object.keys(p).length === 1
      ? typeof p.text === 'string'
        ? { text: p.text }
        : isImage(p.inlineData?.mimeType, p.inlineData?.data)
          ? { inlineData: only(p.inlineData, ['mimeType', 'data']) }
          : null
      : null,
};
const isText = (p) => p && typeof p.text === 'string';
const imageOf = (p) => p.source?.data ?? p.image_url ?? p.inlineData.data;

/**
 * 우리 앱이 쓰는 모양만 남긴다. 통행 키를 가진 사람이 앱 밖에서 직접 불러도 도구(웹 검색·코드 실행), 빠른 모드, 스트리밍,
 * 여러 답 같은 비싼 것이나 한도 계산을 피하는 것은 회사로 가지 않는다. 받을 수 없는 요청이면 null.
 * 돌려주는 값: { body, maxOut, inTok(넉넉히 잡은 입력 토큰) }
 */
export function cleanBody(provider, raw) {
  let j;
  try {
    if (raw.length > MAX_BYTES) return null;
    j = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  // 지시문: 글 하나이거나 글 조각들
  let system = provider === 'claude' ? j.system : provider === 'openai' ? j.instructions : j.systemInstruction && (j.systemInstruction.parts ?? '');
  if (Array.isArray(system) && provider !== 'openai') {
    system = system.map(PART[provider]);
    if (!system.every(isText)) return null;
  } else if (system !== undefined && (typeof system !== 'string' || provider === 'gemini')) return null;
  const maxOut = capped(provider === 'claude' ? j.max_tokens : provider === 'openai' ? j.max_output_tokens : j.generationConfig?.maxOutputTokens, MAX_OUT[provider]);
  const turns = provider === 'claude' ? j.messages : provider === 'openai' ? j.input : j.contents;
  if (!Array.isArray(turns) || !turns.length) return null;
  const images = [];
  const clean = [];
  for (const t of turns) {
    const c = provider === 'gemini' ? t?.parts : t?.content;
    if (typeof c === 'string' && provider !== 'gemini') {
      clean.push({ role: t.role, content: c });
      continue;
    }
    if (!Array.isArray(c)) return null;
    const parts = c.map(PART[provider]);
    if (parts.includes(null)) return null;
    images.push(...parts.filter((p) => !isText(p)).map(imageOf));
    clean.push(provider === 'gemini' ? { role: t.role, parts } : { role: t.role, content: parts });
  }
  if (images.length > MAX_IMAGES) return null;
  let body;
  if (provider === 'claude') {
    body = { ...only(j, ['model']), ...(system && { system }), max_tokens: maxOut, messages: clean };
    if (j.fallbacks === 'default') body.fallbacks = 'default';
    if (j.output_config) body.output_config = only(j.output_config, ['effort', 'format']);
  } else if (provider === 'openai') {
    body = { ...only(j, ['model']), ...(system && { instructions: system }), input: clean, max_output_tokens: maxOut, store: false };
    if (j.text) body.text = only(j.text, ['format']);
    if (j.reasoning) body.reasoning = only(j.reasoning, ['effort']);
  } else {
    body = {
      ...(system && { systemInstruction: { parts: system } }),
      contents: clean,
      generationConfig: { ...only(j.generationConfig, ['responseMimeType', 'responseJsonSchema', 'thinkingConfig']), maxOutputTokens: maxOut },
    };
  }
  // 사진을 뺀 글의 길이. 칸 이름으로 빼면 답 모양(schema)에 같은 이름을 만들어 긴 글을 숨길 수 있다
  const text = JSON.stringify(body);
  const pics = images.reduce((n, d) => n + Buffer.byteLength(d), 0);
  if (text.length - images.reduce((n, d) => n + d.length, 0) > MAX_CHARS) return null;
  // 1바이트를 토큰 하나로 친다: 드문 글자는 하나가 3토큰까지 되기도 해서, 글자 수로 치면 한꺼번에 불러 한도를 넘길 수 있다
  return { body, maxOut, inTok: Buffer.byteLength(text) - pics + images.length * IMAGE_TOKENS };
}

/** 회사가 준 오류를 기기로 넘겨도 되는지. 키·조직 이름이 섞여 나올 수 있어서, 요청 모양 오류(400)만 넘긴다 */
export function safeError(status, text) {
  if (status === 400 && !/api.?key|organization|\b(sk|org|proj)-/i.test(text)) return null;
  if (status === 429) return [429, 'rate_limit_error', 'AI 회사에 잠깐 요청이 몰렸어요. 조금 뒤에 다시 해 주세요.'];
  if (status === 404) return [404, 'not_found', '운영자가 고른 AI 모델을 쓸 수 없대요. 운영자에게 알려 주세요.'];
  if (status >= 500) return [502, 'api_error', 'AI 회사 서버가 잠깐 멈췄어요. 조금 뒤에 다시 해 주세요.'];
  return [503, 'not_configured', '서버의 AI 설정에 문제가 있어요. 운영자에게 알려 주세요.'];
}

/** 서버 기록에 남길 오류 글. 회사들은 틀린 값을 그대로 되돌려 주기도 해서, 학생 글(한글)과 사진(긴 덩어리)은 뗀다 */
export const logText = (text) =>
  String(text)
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/\S{60,}/g, '...')
    .slice(0, 300);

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
    // 우리 앱이 쓰는 베타만 (빠른 모드 같은 비싼 것은 뗀다)
    const beta = String(pick('anthropic-beta') || '').split(',').map((x) => x.trim()).filter((x) => /^(server-side-fallback|structured-outputs)-/.test(x));
    if (beta.length) h['anthropic-beta'] = beta.join(',');
  } else if (provider === 'openai') {
    h.authorization = `Bearer ${key}`;
  } else {
    h['x-goog-api-key'] = key;
  }
  return h;
}

/**
 * AI 를 불러도 되는지. 안 되면 [상태, 종류, 말], 되면 null.
 * owner: owners/{uid} 문서, spent: 이번 달·오늘·오늘 이 학생 공간·서비스 전체에서 쓴 달러, base: 기본 한도와 전체 한도
 */
export function refusal(owner, spent, base) {
  const known = Number.isFinite(owner?.capUsd) && owner.capUsd >= 0; // 운영자가 한도를 정해 준 선생님
  const cap = known ? owner.capUsd : base.cap;
  if (owner?.blocked) return [403, 'permission_error', '운영자가 이용을 중지한 공간이에요.'];
  if (cap === 0) return [403, 'permission_error', '이 계정은 아직 AI를 쓸 수 없어요. 운영자에게 켜 달라고 해 주세요.'];
  if (spent.month >= cap) return [429, 'rate_limit_error', `이번 달 AI 한도($${cap})를 다 썼어요. 다음 달 1일에 다시 풀려요.`];
  // 통행 키가 새거나 앱이 잘못돼 계속 불러도 하루에 한 달 치를 다 쓰지 못하게. 그 사이 총괄 페이지에서 보고 막을 수 있다
  if (spent.today >= cap / 2) return [429, 'rate_limit_error', '오늘 AI를 너무 많이 썼어요 (하루에 한 달 한도의 절반까지). 내일 다시 쓸 수 있어요.'];
  // 학생 한 명의 코드가 새도 다른 학생들 AI 는 계속 되게
  if (spent.here >= cap / 4) return [429, 'rate_limit_error', '오늘 이 학생 공간에서 AI를 너무 많이 썼어요 (한 명은 하루에 한 달 한도의 4분의 1까지). 내일 다시 쓸 수 있어요.'];
  // 모르는 사람이 계정을 여러 개 만들어 써도, 전체 한도의 뒤쪽 절반은 운영자가 한도를 정해 준 선생님 몫으로 남는다
  if (spent.all >= (known ? base.total : base.total / 2)) return [429, 'rate_limit_error', '이번 달 서비스 전체 AI 한도를 다 썼어요. 운영자에게 알려 주세요.'];
  return null;
}

/** 한 공간이 1분에 부를 수 있는 횟수. 통행 키가 새어도 한 달 치를 몇 분 만에 쓰지 못하게 */
export const PER_MINUTE = 40;
const hits = { minute: 0, by: new Map() };
// shortcut: 서버 한 대의 메모리에서만 센다. 서버가 여러 대로 늘면 Firestore 나 Redis 로 세기 (돈은 월 한도가 막는다)
function count(key, now, add = 1) {
  const minute = Math.floor(now / 60000);
  if (hits.minute !== minute) {
    hits.minute = minute;
    hits.by.clear();
  }
  const n = (hits.by.get(key) || 0) + add;
  if (add) hits.by.set(key, n);
  return n;
}
export const tooFast = (fid, now) => count(fid, now) > PER_MINUTE;
/** 한 공간이 서버 한 대에서 한꺼번에 기다릴 수 있는 답의 수. 오래 걸리는 요청으로 자리(index.js concurrency)를 다 차지해 다른 선생님까지 막지 못하게 */
const AT_ONCE = 4;
const waiting = new Map();
export const enter = (fid) => (waiting.get(fid) || 0) < AT_ONCE && !!waiting.set(fid, (waiting.get(fid) || 0) + 1);
export function leave(fid) {
  const n = waiting.get(fid) - 1;
  if (n > 0) waiting.set(fid, n);
  else waiting.delete(fid);
}
/** 한 공간이 1분에 보낼 수 있는 알림 */
const PUSH_PER_MINUTE = 20;
export const noisy = (fid, now) => count(`push ${fid}`, now) > PUSH_PER_MINUTE;

/** 없는 통행 키를 바꿔 가며 두드리는 곳은 저장소를 읽기 전에 돌려보낸다 (읽을 때마다 돈이 든다). 맞는 키를 쓰는 기기는 세지 않는다 */
const KNOCKS = 20;
export const knocked = (ip, now) => void count(`ip ${ip}`, now);
export const knocking = (ip, now) => count(`ip ${ip}`, now, 0) >= KNOCKS;
/** 부른 곳의 주소. 앞쪽 것은 부르는 사람이 지어낼 수 있어서 구글이 붙인 맨 뒤 것을 쓴다 */
export const clientIp = (headers) => String(headers['x-forwarded-for'] || '').split(',').pop().trim();
