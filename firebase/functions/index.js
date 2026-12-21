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
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { costUsd, errorBody, familyFromRequest, monthKey, route, upstreamHeaders, usageOf } from './relay.js';

initializeApp();
const db = getFirestore();

const ANTHROPIC = defineSecret('ANTHROPIC_API_KEY');
const OPENAI = defineSecret('OPENAI_API_KEY');
const GEMINI = defineSecret('GEMINI_API_KEY');
/** 선생님 한 명(구글 계정)이 한 달에 쓸 수 있는 AI 비용(달러). owners/{uid}.capUsd 로 사람마다 바꿀 수 있다 */
const CAP = defineString('MONTHLY_CAP_USD', { default: '3' });
/** 테스트용: 회사 주소 대신 보낼 곳 (예: http://127.0.0.1:9911). 실제 배포에서는 비워 둔다 */
const UPSTREAM_BASE = defineString('UPSTREAM_BASE', { default: '' });

const secretOf = { claude: ANTHROPIC, openai: OPENAI, gemini: GEMINI };
const PROVIDER_NAME = { claude: 'Claude', openai: 'OpenAI', gemini: '제미나이' };

// 공간 id → 주인 uid (5분 기억)
const ownerCache = new Map();
async function ownerOf(fid) {
  const hit = ownerCache.get(fid);
  if (hit && hit.at > Date.now() - 5 * 60 * 1000) return hit.owner;
  const snap = await db.doc(`families/${fid}/config/meta`).get();
  const owner = snap.exists ? String(snap.get('owner') || '') : '';
  ownerCache.set(fid, { owner, at: Date.now() });
  return owner;
}

async function capOf(uid) {
  const o = await db.doc(`owners/${uid}`).get();
  const v = Number(o.exists ? o.get('capUsd') : NaN);
  if (Number.isFinite(v) && v >= 0) return v;
  const d = Number(CAP.value());
  return Number.isFinite(d) ? d : 3;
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
    const r = route(req.path, req.method);
    if (!r) return send(404, 'not_found', '지원하지 않는 AI 주소예요.');
    const fid = familyFromRequest(req.headers, req.query);
    if (!fid) return send(401, 'authentication_error', '통행 키가 없어요. 매니저 앱에서 다시 연결해 주세요.');
    const owner = await ownerOf(fid);
    if (!owner) return send(403, 'permission_error', '등록되지 않은 공간이에요. 선생님이 매니저 앱에 구글로 로그인하면 풀려요.');
    const key = secretValue(r.provider);
    if (!key) return send(503, 'not_configured', `이 서비스는 ${PROVIDER_NAME[r.provider]}를 제공하지 않아요. 설정 → AI 에서 다른 회사를 골라 주세요.`);

    const usageRef = db.doc(`usage/${owner}_${monthKey()}`);
    if (r.billable) {
      const [cap, used] = await Promise.all([capOf(owner), usageRef.get()]);
      const spent = used.exists ? Number(used.get('usd') || 0) : 0;
      if (spent >= cap) return send(429, 'rate_limit_error', `이번 달 AI 한도($${cap})를 다 썼어요. 다음 달 1일에 다시 풀려요.`);
    }

    let upstream = r.upstream;
    const base = UPSTREAM_BASE.value().trim();
    if (base) upstream = base.replace(/\/$/, '') + new URL(upstream).pathname + new URL(upstream).search;
    let up;
    try {
      up = await fetch(upstream, {
        method: req.method,
        headers: upstreamHeaders(r.provider, key, req.headers),
        body: req.method === 'POST' ? req.rawBody : undefined,
        signal: AbortSignal.timeout(170 * 1000),
      });
    } catch (e) {
      logger.warn('upstream failed', { provider: r.provider, err: String(e) });
      return send(502, 'api_error', 'AI 회사 서버에 닿지 못했어요. 잠시 뒤 다시 해 주세요.');
    }
    const text = await up.text();
    if (r.billable && up.ok) {
      let reqModel = r.model || '';
      if (!reqModel) {
        try {
          reqModel = JSON.parse(req.rawBody?.toString('utf8') || '{}').model || '';
        } catch {
          /* 없음 */
        }
      }
      const u = usageOf(r.provider, text, reqModel);
      const usd = costUsd(u.model || reqModel, u.inTok, u.outTok);
      await usageRef
        .set({ owner, month: monthKey(), usd: FieldValue.increment(usd), calls: FieldValue.increment(1), updatedAt: Date.now() }, { merge: true })
        .catch((e) => logger.error('usage write failed', { err: String(e) }));
    }
    res.status(up.status).type(up.headers.get('content-type') || 'application/json').send(text);
  },
);

// 학생 기기가 families/{fid}/notify/{id} 에 알림을 쓰면 선생님 기기로 웹 푸시 (push.js)
export const notifyPush = onDocumentCreated(
  { document: 'families/{fid}/notify/{id}', region: 'asia-northeast3', maxInstances: 10, retry: false },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    try {
      const r = await sendAll(db, event.params.fid, snap.data());
      if (r.gone) logger.info('push subs removed', { fid: event.params.fid, gone: r.gone });
    } catch (e) {
      logger.warn('push failed', { err: String(e) });
    } finally {
      await snap.ref.delete().catch(() => {});
    }
  },
);
