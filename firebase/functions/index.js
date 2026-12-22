// 스터디메이트 서비스 모드 서버: AI 중계 (선생님마다 월 한도)
//
// 배포: README 「여러 선생님이 쓰는 서비스로 운영하기」
//   firebase functions:secrets:set ANTHROPIC_API_KEY   (쓰는 회사 것만)
//   firebase deploy --only functions,firestore:rules
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { sendAll, vapidKeys } from './push.js';
import { defineSecret, defineString } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminApi, ApiError, enforceModel, isOperator } from './admin.js';
import { costUsd, dayKey, errorBody, familyFromRequest, monthKey, route, upstreamHeaders, usageOf } from './relay.js';

initializeApp();
const db = getFirestore();

const ANTHROPIC = defineSecret('ANTHROPIC_API_KEY');
const OPENAI = defineSecret('OPENAI_API_KEY');
const GEMINI = defineSecret('GEMINI_API_KEY');
/** 선생님 한 명(구글 계정)이 한 달에 쓸 수 있는 AI 비용(달러). owners/{uid}.capUsd 로 사람마다 바꿀 수 있다 */
const CAP = defineString('MONTHLY_CAP_USD', { default: '3' });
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

const defaultCap = () => {
  const d = Number(CAP.value());
  return Number.isFinite(d) ? d : 3;
};
const capOf = (o) => (Number.isFinite(o?.capUsd) && o.capUsd >= 0 ? o.capUsd : defaultCap());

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
    memory: '512MiB',
    maxInstances: 20,
  },
  async (req, res) => {
    const send = (code, type, msg) => res.status(code).type('application/json').send(errorBody(type, msg));
    // 푸시 구독에 쓰는 공개 열쇠 (매니저 앱이 「이 기기로 알림 받기」에서 받아 간다). 공개해도 되는 값이다
    if (req.path === '/push/key' && req.method === 'GET') {
      const k = await vapidKeys(db);
      return res.status(200).type('application/json').send(JSON.stringify({ key: k.publicKey }));
    }
    if (req.path.startsWith('/admin/')) return admin(req, res);
    const r = route(req.path, req.method);
    if (!r) return send(404, 'not_found', '지원하지 않는 AI 주소예요.');
    const fid = familyFromRequest(req.headers, req.query);
    if (!fid) return send(401, 'authentication_error', '통행 키가 없어요. 매니저 앱에서 다시 연결해 주세요.');
    const meta = await docOf(`families/${fid}/config/meta`);
    const owner = String(meta?.owner || '');
    if (!owner) return send(403, 'permission_error', '등록되지 않은 공간이에요. 선생님이 매니저 앱에 구글로 로그인하면 풀려요.');
    const stopped = '운영자가 이용을 중지한 공간이에요.';
    if (meta.blocked) return send(403, 'permission_error', stopped);
    const key = secretValue(r.provider);
    if (!key) return send(503, 'not_configured', `이 서비스는 ${PROVIDER_NAME[r.provider]}를 제공하지 않아요. 선생님이 매니저 앱을 한 번 열면 맞춰져요.`);

    const now = Date.now();
    const usageRef = db.doc(`usage/${owner}_${monthKey(now)}`);
    if (r.billable) {
      const [o, used] = await Promise.all([db.doc(`owners/${owner}`).get(), usageRef.get()]);
      if (o.get('blocked')) return send(403, 'permission_error', stopped);
      const cap = capOf(o.data());
      const spent = used.exists ? Number(used.get('usd') || 0) : 0;
      if (spent >= cap) return send(429, 'rate_limit_error', `이번 달 AI 한도($${cap})를 다 썼어요. 다음 달 1일에 다시 풀려요.`);
    }

    const go = r.billable ? enforceModel(r, req.rawBody, req.headers, await docOf('service/ai')) : { upstream: r.upstream, headers: req.headers, model: '' };
    let upstream = go.upstream;
    const base = UPSTREAM_BASE.value().trim();
    if (base) upstream = base.replace(/\/$/, '') + new URL(upstream).pathname + new URL(upstream).search;
    let up;
    try {
      up = await fetch(upstream, {
        method: req.method,
        headers: upstreamHeaders(r.provider, key, go.headers),
        body: go.body,
        signal: AbortSignal.timeout(170 * 1000),
      });
    } catch (e) {
      logger.warn('upstream failed', { provider: r.provider, err: String(e) });
      return send(502, 'api_error', 'AI 회사 서버에 닿지 못했어요. 잠시 뒤 다시 해 주세요.');
    }
    const text = await up.text();
    if (r.billable && up.ok) {
      const u = usageOf(r.provider, text, go.model);
      const usd = costUsd(u.model || go.model, u.inTok, u.outTok);
      const add = { usd: FieldValue.increment(usd), calls: FieldValue.increment(1) };
      await usageRef
        .set(
          {
            owner,
            month: monthKey(now),
            ...add,
            byModel: { [go.model.slice(0, 80) || '?']: { ...add, inTok: FieldValue.increment(u.inTok), outTok: FieldValue.increment(u.outTok) } },
            byFid: { [fid]: add },
            byDay: { [dayKey(now)]: add },
            updatedAt: now,
          },
          { merge: true },
        )
        .catch((e) => logger.error('usage write failed', { err: String(e) }));
    }
    res.status(up.status).type(up.headers.get('content-type') || 'application/json').send(text);
  },
);

/** 총괄 페이지 (admin.js). 운영자의 구글 로그인 토큰이 있어야 한다 */
async function admin(req, res) {
  const send = (code, o) => res.status(code).type('application/json').send(JSON.stringify(o));
  let me = null;
  try {
    me = await getAuth().verifyIdToken(String(req.headers.authorization || '').replace(/^bearer\s+/i, ''));
  } catch {
    return send(401, { error: '구글로 다시 로그인해 주세요.' });
  }
  if (!isOperator(me, OPERATOR_EMAIL.value())) return send(403, { error: '이 계정은 운영자가 아니에요.' });
  try {
    const offered = Object.keys(secretOf).filter(secretValue);
    const out = await adminApi({ db, auth: getAuth(), offered, defaultCapUsd: defaultCap() }, me, req.method, req.path, req.query, req.body);
    if (req.method === 'POST') {
      cache.clear();
      logger.info('admin', { path: req.path, uid: req.body?.uid, fid: req.body?.fid, on: req.body?.on });
    }
    return send(200, out);
  } catch (e) {
    if (e instanceof ApiError) return send(e.status, { error: e.message });
    logger.error('admin failed', { path: req.path, err: String(e?.stack || e) });
    return send(500, { error: '서버 오류예요. 잠시 뒤 다시 해 주세요.' });
  }
}

// 학생 기기가 families/{fid}/notify/{id} 에 알림을 쓰면 선생님 기기로 웹 푸시 (push.js)
export const notifyPush = onDocumentCreated(
  { document: 'families/{fid}/notify/{id}', region: 'asia-northeast3', maxInstances: 10, retry: false },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    try {
      const r = await sendAll(db, event.params.fid, snap.data());
      logger[r.failed.length ? 'warn' : 'info']('push', r);
    } catch (e) {
      logger.warn('push failed', { err: String(e) });
    } finally {
      await snap.ref.delete().catch(() => {});
    }
  },
);
