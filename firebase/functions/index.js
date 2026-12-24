// 스터디메이트 서비스 모드 서버: AI 중계 (선생님마다 월 한도)
//
// 배포: README 「여러 선생님이 쓰는 서비스로 운영하기」
//   firebase functions:secrets:set ANTHROPIC_API_KEY   (쓰는 회사 것만)
//   firebase deploy --only functions,firestore:rules
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { prunePhotos } from './photos.js';
import { sendAll, vapidKeys } from './push.js';
import { defineSecret, defineString } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminApi, ApiError, enforceModel, isOperator } from './admin.js';
import { cleanBody, clientIp, costUsd, dayKey, enter, errorBody, familyFromRequest, knocked, knocking, leave, logText, monthKey, noisy, refusal, route, safeError, tooFast, upstreamHeaders, usageOf } from './relay.js';

initializeApp();
const db = getFirestore();

const ANTHROPIC = defineSecret('ANTHROPIC_API_KEY');
const OPENAI = defineSecret('OPENAI_API_KEY');
const GEMINI = defineSecret('GEMINI_API_KEY');
/** 선생님 한 명(구글 계정)이 한 달에 쓸 수 있는 AI 비용(달러). owners/{uid}.capUsd 로 사람마다 바꿀 수 있다 */
const CAP = defineString('MONTHLY_CAP_USD', { default: '3' });
/** 모든 선생님을 합친 한 달 한도(달러). 누가 구글 계정을 여러 개 만들어 써도 여기서 멈춘다 */
const TOTAL_CAP = defineString('TOTAL_CAP_USD', { default: '30' });
/** 총괄 페이지(…/admin/)에 들어갈 수 있는 구글 계정. 저장소에 올리지 않는 functions/.env 에 적는다. 비면 아무도 못 들어간다 */
const OPERATOR_EMAIL = defineString('OPERATOR_EMAIL', { default: '' });
/** 테스트용: 회사 주소 대신 보낼 곳 (예: http://127.0.0.1:9911). 실제 배포에서는 비워 둔다 */
const UPSTREAM_BASE = defineString('UPSTREAM_BASE', { default: '' });

const secretOf = { claude: ANTHROPIC, openai: OPENAI, gemini: GEMINI };
const PROVIDER_NAME = { claude: 'Claude', openai: 'OpenAI', gemini: '제미나이' };

/** 1분 기억. 운영자가 내보내거나 AI 를 바꾸면 1분 안에 모든 서버에 반영된다 */
const cache = new Map();
async function docOf(path) {
  const hit = cache.get(path);
  if (hit && hit.at > Date.now() - 60 * 1000) return hit.data;
  const data = (await db.doc(path).get()).data() ?? null;
  if (data) cache.set(path, { data, at: Date.now() }); // 없는 것은 기억하지 않는다 (방금 만든 공간이 바로 되게)
  return data;
}

const dollars = (p, fallback) => {
  const v = p.value().trim();
  return v !== '' && Number(v) >= 0 ? Number(v) : fallback;
};
const defaultCap = () => dollars(CAP, 3);
const totalCap = () => dollars(TOTAL_CAP, 30);

const totalRef = (now) => db.doc(`service/usage_${monthKey(now)}`);

/** 선생님 사용액(이번 달·오늘·학생별)과 전체 합계를 같이 고친다. done: 끝난 부름의 { model, inTok, outTok } */
function charge(owner, fid, now, usd, done) {
  const add = { usd: FieldValue.increment(usd), calls: FieldValue.increment(done ? 1 : 0) };
  const b = db.batch();
  b.set(
    db.doc(`usage/${owner}_${monthKey(now)}`),
    {
      owner,
      month: monthKey(now),
      updatedAt: now,
      ...add,
      byFid: { [fid]: add },
      byDay: { [dayKey(now)]: { ...add, fids: { [fid]: FieldValue.increment(usd) } } },
      ...(done && {
        byModel: { [done.model.slice(0, 80) || '?']: { usd: FieldValue.increment(done.usd), calls: add.calls, inTok: FieldValue.increment(done.inTok), outTok: FieldValue.increment(done.outTok) } },
      }),
    },
    { merge: true },
  );
  b.set(totalRef(now), { usd: add.usd, updatedAt: now }, { merge: true });
  return b.commit();
}

/**
 * 부르기 전에 「가장 비쌀 때」 값(usd)을 먼저 적은 다음 한도를 본다. 끝나면 실제 값으로 고친다.
 * 먼저 적고 나서 읽으므로 한꺼번에 몰아 불러도 한도를 넘지 않고, 답을 못 받아 얼마인지 모를 때는 비싼 쪽으로 남는다
 * (이번 달뿐 아니라 하루·학생별 한도에도: 일부러 답이 끊기게 길게 시켜 하루 한도를 피하지 못하게).
 * shortcut: 전체 합계를 문서 하나에 적는다. 1초에 여러 번씩 계속 부를 만큼 커지면 나눠 적기
 */
async function reserve(owner, fid, now, usd) {
  await charge(owner, fid, now, usd);
  const [o, used, total] = await db.getAll(db.doc(`owners/${owner}`), db.doc(`usage/${owner}_${monthKey(now)}`), totalRef(now));
  const spent = {
    month: Number(used.get('usd') || 0) - usd,
    today: Number(used.get('byDay')?.[dayKey(now)]?.usd || 0) - usd,
    here: Number(used.get('byDay')?.[dayKey(now)]?.fids?.[fid] || 0) - usd,
    all: Number(total.get('usd') || 0) - usd,
  };
  const no = refusal(o.data(), spent, { cap: defaultCap(), total: totalCap() });
  if (no) await charge(owner, fid, now, -usd);
  return no;
}

// 제공하지 않는 회사는 비밀 값을 none 으로 넣어 둔다 (배포하려면 세 비밀이 모두 있어야 해서)
function secretValue(provider) {
  try {
    const v = (secretOf[provider].value() || '').trim();
    return /^(none|-|off)$/i.test(v) ? '' : v;
  } catch {
    return '';
  }
}

export const ai = onRequest(
  {
    region: 'asia-northeast3',
    cors: true,
    secrets: [ANTHROPIC, OPENAI, GEMINI],
    timeoutSeconds: 180,
    memory: '1GiB', // 큰 사진 요청이 한꺼번에 와도 넘치지 않게
    concurrency: 8, // 구글이 받아 주는 가장 큰 요청(32MB)이 이만큼 겹쳐도 메모리가 넘치지 않게
    maxInstances: 5, // AI 요청 40개까지 한꺼번에. 누가 마구 불러도 서버 요금이 이만큼에서 멈춘다 (선생님이 수백 명이 되면 올리기)
  },
  async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    try {
      await relay(req, res);
    } catch (e) {
      logger.error('relay failed', { path: req.path, err: String(e?.stack || e) });
      if (!res.headersSent) res.status(503).type('application/json').send(errorBody('api_error', '서버가 잠깐 바빠요. 조금 뒤에 다시 해 주세요.'));
    } finally {
      if (req.slot) leave(req.slot);
    }
  },
);

async function relay(req, res) {
  const send = (code, type, msg) => res.status(code).type('application/json').send(errorBody(type, msg));
  // 푸시 구독에 쓰는 공개 열쇠 (매니저 앱이 「이 기기로 알림 받기」에서 받아 간다). 공개해도 되는 값이다
  if (req.path === '/push/key' && req.method === 'GET') {
    const k = await vapidKeys(db);
    return res.status(200).type('application/json').send(JSON.stringify({ key: k.publicKey }));
  }
  if (req.path.startsWith('/admin/')) return admin(req, res);
  if (req.path === '/session/end' && req.method === 'POST') return endSessions(req, res);
  const r = route(req.path, req.method);
  if (!r) return send(404, 'not_found', '지원하지 않는 AI 주소예요.');
  const ip = clientIp(req.headers);
  if (knocking(ip, Date.now())) return send(429, 'rate_limit_error', '잘못된 요청이 너무 많았어요. 1분 뒤에 다시 해 주세요.');
  const fid = familyFromRequest(req.headers);
  if (!fid) return send(401, 'authentication_error', '통행 키가 없어요. 매니저 앱에서 다시 연결해 주세요.');
  if (tooFast(fid, Date.now())) return send(429, 'rate_limit_error', '한꺼번에 너무 많이 불렀어요. 1분 뒤에 다시 해 주세요.');
  const meta = await docOf(`families/${fid}/config/meta`);
  const owner = String(meta?.owner || '');
  if (!owner) {
    knocked(ip, Date.now());
    return send(403, 'permission_error', '등록되지 않은 공간이에요. 선생님이 매니저 앱에 구글로 로그인하면 풀려요.');
  }
  if (meta.blocked) return send(403, 'permission_error', meta.blocked === 'removed' ? '선생님이 지운 공간이에요.' : '운영자가 이용을 중지한 공간이에요.');
  const key = secretValue(r.provider);
  if (!key) return send(503, 'not_configured', `이 서비스는 ${PROVIDER_NAME[r.provider]}를 제공하지 않아요. 선생님이 매니저 앱을 한 번 열면 맞춰져요.`);

  if (!enter(fid)) return send(429, 'rate_limit_error', '앞에 부른 AI 답을 아직 기다리고 있어요. 조금 뒤에 다시 해 주세요.');
  req.slot = fid; // 끝나면 자리를 비운다 (ai 의 finally)

  const now = Date.now();
  let go = { upstream: r.upstream, headers: req.headers, model: '' };
  let held = 0;
  if (r.billable) {
    const c = cleanBody(r.provider, req.rawBody);
    if (!c) return send(400, 'invalid_request_error', '이 서버가 받지 않는 요청이에요. 앱을 새 버전으로 바꿔 주세요.');
    go = enforceModel(r, c.body, req.headers, await docOf('service/ai'));
    if (!go) return send(400, 'invalid_request_error', '이 서비스에서 쓸 수 없는 AI 모델이에요.');
    held = costUsd(go.model, c.inTok, c.maxOut);
    const no = await reserve(owner, fid, now, held);
    if (no) return send(...no);
  }
  // 실제 값으로 고친다
  const settle = (usd, done) => charge(owner, fid, now, usd - held, done).catch((e) => logger.error('usage write failed', { err: String(e) }));

  let upstream = go.upstream;
  const base = UPSTREAM_BASE.value().trim();
  if (base) upstream = base.replace(/\/$/, '') + new URL(upstream).pathname + new URL(upstream).search;
  let up;
  try {
    up = await fetch(upstream, {
      method: req.method,
      headers: upstreamHeaders(r.provider, key, go.headers),
      body: go.body,
      redirect: 'error', // 넘겨진 다른 주소로 진짜 키를 들고 따라가지 않는다
      signal: AbortSignal.timeout(170 * 1000),
    });
  } catch (e) {
    logger.warn('upstream failed', { provider: r.provider, err: String(e) });
    return send(502, 'api_error', 'AI 회사 서버에 닿지 못했어요. 잠시 뒤 다시 해 주세요.');
  }
  let text;
  try {
    text = await up.text();
  } catch (e) {
    logger.warn('upstream cut', { provider: r.provider, err: String(e) });
    return send(502, 'api_error', 'AI 답이 중간에 끊겼어요. 다시 해 주세요.');
  }
  if (!up.ok) {
    if (r.billable) await settle(0); // 회사가 거절한 요청은 값을 받지 않는다
    logger.warn('upstream error', { provider: r.provider, status: up.status, body: logText(text) });
    const e = safeError(up.status, text);
    if (e) return send(...e);
  } else if (r.billable) {
    const u = usageOf(r.provider, text, go.model);
    const usd = u.inTok || u.outTok ? costUsd(u.model || go.model, u.inTok, u.outTok) : held;
    await settle(usd, { model: go.model, usd, inTok: u.inTok, outTok: u.outTok });
  }
  res.status(up.status).type('application/json').send(text);
}

/** 요청에 든 로그인 토큰. true: 로그아웃시킨(취소된) 로그인도 거절한다 */
const signedIn = (req) =>
  getAuth()
    .verifyIdToken(String(req.headers.authorization || '').replace(/^bearer\s+/i, ''), true)
    .catch(() => null);

/** 「매니저 코드 새로 만들기」: 이 계정으로 로그인한 기기를 모두 로그아웃시킨다 (부른 기기도) */
async function endSessions(req, res) {
  const send = (code, o) => res.status(code).type('application/json').send(JSON.stringify(o));
  const me = await signedIn(req);
  // 켜 둔 채 잃어버린 기기로는 못 하게 방금 로그인한 사람만
  if (!me || Date.now() / 1000 - me.auth_time > 600) return send(401, { error: '구글로 다시 로그인해 주세요.' });
  await getAuth().revokeRefreshTokens(me.uid);
  await db.doc(`owners/${me.uid}`).set({ since: Math.floor(Date.now() / 1000) }, { merge: true });
  return send(200, {});
}

/** 총괄 페이지 (admin.js). 운영자의 구글 로그인 토큰이 있어야 한다 */
async function admin(req, res) {
  const send = (code, o) => res.status(code).type('application/json').send(JSON.stringify(o));
  const me = await signedIn(req);
  if (!me) return send(401, { error: '구글로 다시 로그인해 주세요.' });
  if (!isOperator(me, OPERATOR_EMAIL.value())) {
    logger.warn('admin denied', { by: me.uid, path: req.path });
    return send(403, { error: '이 계정은 운영자가 아니에요.' });
  }
  // 켜 둔 채 잃어버린 기기에서 들어오지 못하게 하루에 한 번은 다시 로그인한다
  if (Date.now() / 1000 - me.auth_time > 24 * 3600) return send(401, { error: '로그인한 지 하루가 지났어요. 구글로 다시 로그인해 주세요.' });
  try {
    const offered = Object.keys(secretOf).filter(secretValue);
    const out = await adminApi({ db, auth: getAuth(), offered, defaultCapUsd: defaultCap(), totalCapUsd: totalCap() }, me, req.method, req.path, req.query, req.body);
    if (req.method === 'POST') {
      cache.clear();
      logger.info('admin', { by: me.uid, path: req.path, uid: req.body?.uid, fid: req.body?.fid, on: req.body?.on, capUsd: req.body?.capUsd });
    }
    return send(200, out);
  } catch (e) {
    if (e instanceof ApiError) return send(e.status, { error: e.message });
    logger.error('admin failed', { path: req.path, err: String(e?.stack || e) });
    return send(500, { error: '서버 오류예요. 잠시 뒤 다시 해 주세요.' });
  }
}

/** 매일 새벽: 7일이 넘은 사진과 닫은 공간에 남은 기록 지우기 (photos.js) */
export const cleanup = onSchedule(
  { schedule: 'every day 04:10', timeZone: 'Asia/Seoul', region: 'asia-northeast3', timeoutSeconds: 540, maxInstances: 1 },
  async () => {
    const r = await prunePhotos(db, Date.now());
    logger[r.failed ? 'warn' : 'info']('photos pruned', r);
  },
);

// 학생 기기가 families/{fid}/notify/{id} 에 알림을 쓰면 선생님 기기로 웹 푸시 (push.js)
export const notifyPush = onDocumentCreated(
  { document: 'families/{fid}/notify/{id}', region: 'asia-northeast3', maxInstances: 10, retry: false },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    try {
      // 새어 나간 코드로 알림을 쏟아부어도 선생님 기기가 울려 대지 않게
      if (noisy(event.params.fid, Date.now())) return;
      const r = await sendAll(db, event.params.fid, snap.data());
      logger[r.failed.length ? 'warn' : 'info']('push', r);
    } catch (e) {
      logger.warn('push failed', { err: String(e) });
    } finally {
      await snap.ref.delete().catch(() => {});
    }
  },
);
