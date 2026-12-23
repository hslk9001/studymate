// 총괄(운영자) 페이지의 서버 쪽. 웹은 manager/src/admin/
//
// 운영자만 부를 수 있다: OPERATOR_EMAIL 에 적은 구글 계정으로 로그인한 토큰을 여기서 확인한다.
// 대화(qna)·사진(submissions, qnaPhotos)·일과표 내용은 여기서 읽지 않는다. 개수와 시각만 센다.
import { FieldValue } from 'firebase-admin/firestore';
import { monthKey, PRICES } from './relay.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** 로그인 토큰이 운영자 것인지. emails: 쉼표로 나눈 메일 목록 */
export function isOperator(token, emails) {
  const list = String(emails || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  return token?.email_verified === true && token.firebase?.sign_in_provider === 'google.com' && list.includes(String(token.email || '').toLowerCase());
}

const PROVIDERS = ['claude', 'gemini', 'openai'];
const FEATURES = ['photo', 'schedule', 'quiz', 'qna', 'apps', 'report'];
const MODEL_FIELD = { claude: 'model', gemini: 'geminiModel', openai: 'openaiModel' };
const isModel = (m) => typeof m === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(m);

/** 총괄 페이지가 보낸 AI 선택을 확인한다. offered: 서버에 키가 있는 회사 */
export function cleanAi(b, offered) {
  const okProvider = (p) => PROVIDERS.includes(p) && offered.includes(p);
  if (!okProvider(b?.provider)) throw new ApiError(400, '서버에 키가 있는 AI 회사를 골라 주세요.');
  const out = { provider: b.provider, aiRoutes: {} };
  for (const f of Object.values(MODEL_FIELD)) {
    if (!isModel(b[f])) throw new ApiError(400, `모델 이름이 이상해요: ${String(b[f]).slice(0, 40)}`);
    out[f] = b[f];
  }
  for (const f of FEATURES) {
    const r = b.aiRoutes?.[f];
    if (!r) continue;
    if (!okProvider(r.provider) || (r.model && !isModel(r.model))) throw new ApiError(400, '기능별 AI 선택이 이상해요.');
    out.aiRoutes[f] = { provider: r.provider, model: r.model || '' };
  }
  return out;
}

/**
 * 운영자가 고른 모델만 쓰게 한다. 기기가 아직 예전 모델을 부르면 그 회사의 기본 모델로 바꿔 보낸다.
 * j: cleanBody 를 지난 요청, ai: service/ai 문서 (없으면 가격을 아는 모델만 그대로, 모르는 모델은 null).
 * 돌려주는 값: { upstream, body, headers, model }
 */
export function enforceModel(r, j, headers, ai) {
  const asked = r.model || String(j.model || '');
  const same = { upstream: r.upstream, body: JSON.stringify(j), headers, model: asked };
  const base = ai?.[MODEL_FIELD[r.provider]];
  if (!base) return Object.hasOwn(PRICES, asked) ? same : null;
  const allowed = new Set([base, ...Object.values(ai.aiRoutes || {}).filter((x) => x.provider === r.provider).map((x) => x.model || base)]);
  if (allowed.has(asked)) return same;
  const out = { ...same, model: base };
  // 모델마다 받는 옵션이 달라서, 없어도 되는 옵션은 뗀다
  if (r.provider === 'gemini') {
    out.upstream = r.upstream.replace(`/models/${asked}:`, `/models/${base}:`);
    if (j.generationConfig) delete j.generationConfig.thinkingConfig;
  } else {
    j.model = base;
    if (r.provider === 'claude' && j.fallbacks) {
      delete j.fallbacks;
      const beta = String(headers['anthropic-beta'] || '').split(',').map((x) => x.trim()).filter((x) => x && !x.startsWith('server-side-fallback'));
      out.headers = { ...headers, 'anthropic-beta': beta.join(',') };
    }
  }
  out.body = JSON.stringify(j);
  return out;
}

const text = (v, n = 40) => (typeof v === 'string' ? v.slice(0, n) : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const fidOf = (ref) => ref.path.split('/')[1];

/**
 * 모든 공간의 주인·막힘·이름표(config/roster). 내용이 든 data 필드는 가져오지 않는다.
 * shortcut: 공간마다 config 문서 5개쯤을 모두 훑는다. 공간이 수천 개가 되면 owner 색인을 만들어 나눠 읽기
 */
async function scanSpaces(db) {
  const all = db.collectionGroup('config').select('owner', 'createdAt', 'blocked', 'title', 'people', 'at');
  const spaces = new Map();
  // 하나씩 읽고 필요한 글자만 남긴다: 누가 1MB 짜리 이름표를 수천 개 써도 서버 메모리가 넘치지 않게
  for await (const d of all.stream()) {
    if (!d.ref.path.startsWith('families/')) continue;
    const fid = fidOf(d.ref);
    const s = spaces.get(fid) ?? { fid, owner: '', createdAt: 0, blocked: '', hub: false, roster: null };
    if (d.id === 'meta') Object.assign(s, { owner: text(d.get('owner'), 128), createdAt: num(d.get('createdAt')), blocked: text(d.get('blocked')) });
    if (d.id === 'people') s.hub = true;
    if (d.id === 'roster') s.roster = { title: text(d.get('title')), at: num(d.get('at')), people: Array.isArray(d.get('people')) ? d.get('people').slice(0, 300).map((p) => ({ id: text(p?.id, 64), name: text(p?.name), kind: text(p?.kind, 10), mode: text(p?.mode, 10) })) : [] };
    spaces.set(fid, s);
  }
  // 선생님이 지운 공간은 비어 있다. 퇴장·되돌리기 대상도 아니다
  for (const [fid, s] of spaces) if (s.blocked === 'removed') spaces.delete(fid);
  return spaces;
}

async function overview({ db, auth, offered, defaultCapUsd, totalCapUsd }, me, query) {
  const month = /^\d{6}$/.test(query.month || '') ? query.month : monthKey();
  const [spaces, devices, usage, owners, users, ai, total] = await Promise.all([
    scanSpaces(db),
    // 상한: 누가 가짜 기기를 수십만 개 만들어도 이 페이지는 열려야 그 사람을 내보낼 수 있다
    db.collectionGroup('devices').select('updatedAt').limit(20_000).get(),
    db.collection('usage').where('month', '==', month).get(),
    db.collection('owners').get(),
    db.collection('users').get(),
    db.doc('service/ai').get(),
    db.doc(`service/usage_${month}`).get(),
  ]);

  // 이름표는 선생님 앱이 적은 것이라, 자기 학생을 적은 것을 먼저 믿는다
  const info = new Map();
  for (const h of spaces.values())
    for (const p of h.roster?.people ?? []) {
      const s = spaces.get(p.id);
      if (!s || s.hub || (info.has(p.id) && h.owner !== s.owner)) continue;
      info.set(p.id, p);
    }
  const dev = new Map();
  for (const d of devices.docs) {
    const x = dev.get(fidOf(d.ref)) ?? { n: 0, at: 0 };
    dev.set(fidOf(d.ref), { n: x.n + 1, at: Math.max(x.at, num(d.get('updatedAt'))) });
  }
  const usageOf = new Map(usage.docs.map((d) => [d.get('owner'), d.data()]));
  const ownerDoc = new Map(owners.docs.map((d) => [d.id, d.data()]));
  const label = new Map();
  for (const d of users.docs) {
    try {
      for (const h of JSON.parse(d.get('data')).hubs ?? []) label.set(h.hubId, text(h.label));
    } catch {
      /* 모양이 다르면 이름만 모르는 것으로 */
    }
  }

  const byOwner = new Map();
  for (const s of spaces.values()) if (s.owner) byOwner.set(s.owner, [...(byOwner.get(s.owner) ?? []), s]);
  const uids = [...byOwner.keys()];
  const accounts = new Map();
  for (let i = 0; i < uids.length; i += 100) {
    const r = await auth.getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
    for (const u of r.users) accounts.set(u.uid, u);
  }

  const teachers = uids.map((uid) => {
    const mine = byOwner.get(uid);
    const hubs = mine.filter((s) => s.hub);
    const students = mine.filter((s) => !s.hub);
    const u = usageOf.get(uid) ?? {};
    const o = ownerDoc.get(uid) ?? {};
    const a = accounts.get(uid);
    const known = hubs.some((h) => h.roster);
    return {
      uid,
      me: uid === me.uid,
      email: a?.email ?? '',
      title: hubs.map((h) => h.roster?.title || label.get(h.fid) || '').filter(Boolean).join(', '),
      joinedAt: Date.parse(a?.metadata.creationTime ?? '') || Math.min(...mine.map((s) => s.createdAt)),
      lastSeen: Math.max(0, ...hubs.map((h) => h.roster?.at ?? 0), Date.parse(a?.metadata.lastRefreshTime ?? '') || 0, Date.parse(a?.metadata.lastSignInTime ?? '') || 0),
      blocked: !!o.blocked,
      capUsd: Number.isFinite(o.capUsd) ? o.capUsd : null,
      hubIds: hubs.map((h) => h.fid),
      usage: { usd: num(u.usd), calls: num(u.calls), byModel: u.byModel ?? {}, byFid: u.byFid ?? {}, byDay: u.byDay ?? {} },
      students: students.map((s) => ({
        fid: s.fid,
        name: info.get(s.fid)?.name ?? '',
        kind: info.get(s.fid)?.kind ?? '',
        mode: info.get(s.fid)?.mode ?? '',
        createdAt: s.createdAt,
        blocked: s.blocked,
        // 선생님이 목록에서 지운 학생 (이름표를 올린 선생님인데 거기 없음)
        gone: known && !info.has(s.fid),
        devices: dev.get(s.fid)?.n ?? 0,
        lastSeen: dev.get(s.fid)?.at ?? 0,
      })),
    };
  });
  return { month, offered, defaultCapUsd, totalCapUsd, totalUsd: num(total.get('usd')), ai: ai.exists ? ai.data() : null, teachers };
}

/** 학생 한 명의 활동 개수 (내용은 안 읽는다) */
async function spaceStats({ db }, fid) {
  await metaOf(db, fid);
  const col = (c) => db.collection(`families/${fid}/${c}`);
  const week = Date.now() - 7 * 86400_000;
  const day = new Date(week + 9 * 3600_000).toISOString().slice(0, 10);
  const count = async (q) => (await q.count().get()).data().count;
  const [photos, photosWeek, questions, questionsWeek, plans, last] = await Promise.all([
    count(col('submissions')),
    count(col('submissions').where('date', '>', day)),
    count(col('qna')),
    count(col('qna').where('createdAt', '>=', week)),
    count(col('schedules')),
    col('submissions').orderBy('createdAt', 'desc').limit(1).select('createdAt').get(),
  ]);
  return { photos, photosWeek, questions, questionsWeek, plans, lastSubmitAt: last.empty ? 0 : num(last.docs[0].get('createdAt')) };
}

async function metaOf(db, fid) {
  const meta = /^[A-Za-z0-9]{24,64}$/.test(fid || '') ? await db.doc(`families/${fid}/config/meta`).get() : null;
  if (!meta?.exists || meta.get('blocked') === 'removed') throw new ApiError(404, '그런 공간이 없어요.');
  return meta;
}

/** 공간을 막고 그 공간의 기기 연결을 모두 끊는다. 기기는 「연결 끊김」 명령을 보고 잠금을 풀고 멈춘다 */
async function blockSpace(db, fid, why) {
  await db.doc(`families/${fid}/config/meta`).update({ blocked: why, blockedAt: Date.now() });
  const devices = (await db.collection(`families/${fid}/devices`).select().limit(500).get()).docs.map((d) => d.ref); // 상한: 명령 문서 하나에 다 들어가게
  const ref = db.doc(`families/${fid}/config/command`);
  let old = [];
  try {
    // 전에 막을 때 꺼져 있던 기기는 아직 못 봤을 수 있다. 잠긴 글(e1:…)이면 못 읽으니 지금 기기만
    old = JSON.parse((await ref.get()).get('data')).revoked ?? [];
  } catch {
    /* 없음 */
  }
  const revoked = [...new Set([...old, ...devices.map((d) => d.id)])];
  if (!revoked.length) return;
  const now = Date.now();
  await ref.set({ data: JSON.stringify({ rev: now, revoked, updatedAt: now }), updatedAt: now });
  await Promise.all(devices.map((d) => d.delete()));
}
const unblockSpace = (db, fid) => db.doc(`families/${fid}/config/meta`).update({ blocked: FieldValue.delete(), blockedAt: FieldValue.delete() });

async function block({ db }, me, b) {
  if (typeof b.on !== 'boolean') throw new ApiError(400, '요청이 이상해요.');
  if (b.fid) {
    const meta = await metaOf(db, b.fid);
    if ((await db.doc(`families/${b.fid}/config/people`).get()).exists) throw new ApiError(400, '학생 공간이 아니에요.');
    if (b.on) return blockSpace(db, b.fid, 'student');
    if ((await db.doc(`owners/${meta.get('owner')}`).get()).get('blocked')) throw new ApiError(409, '선생님이 퇴장된 상태예요. 선생님을 먼저 되돌려 주세요.');
    return unblockSpace(db, b.fid);
  }
  const uid = checkUid(b.uid);
  if (uid === me.uid) throw new ApiError(400, '내 계정은 내보낼 수 없어요.');
  // 새 공간을 못 만들게 계정부터 막고, 가진 공간을 하나씩 막는다. 중간에 끊겨도 다시 누르면 이어진다
  await db.doc(`owners/${uid}`).set({ blocked: b.on ? Date.now() : FieldValue.delete() }, { merge: true });
  const mine = [...(await scanSpaces(db)).values()].filter((s) => s.owner === uid);
  if (b.on) await Promise.all(mine.filter((s) => s.blocked !== 'student').map((s) => blockSpace(db, s.fid, 'teacher')));
  else await Promise.all(mine.filter((s) => s.blocked === 'teacher').map((s) => unblockSpace(db, s.fid)));
}

function checkUid(uid) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid || '')) throw new ApiError(400, '계정이 이상해요.');
  return uid;
}

async function setCap({ db }, b) {
  const uid = checkUid(b.uid);
  if (b.capUsd !== null && !(typeof b.capUsd === 'number' && b.capUsd >= 0 && b.capUsd <= 1000)) throw new ApiError(400, '한도는 0~1000 달러로 넣어 주세요.');
  await db.doc(`owners/${uid}`).set({ capUsd: b.capUsd === null ? FieldValue.delete() : b.capUsd }, { merge: true });
}

/** ctx: {db, auth, offered, defaultCapUsd}, me: 확인을 마친 운영자 토큰 */
export async function adminApi(ctx, me, method, path, query, body) {
  const b = body && typeof body === 'object' ? body : {};
  if (method === 'GET' && path === '/admin/overview') return overview(ctx, me, query);
  if (method === 'GET' && path === '/admin/space') return spaceStats(ctx, String(query.fid || ''));
  if (method === 'POST' && path === '/admin/block') await block(ctx, me, b);
  else if (method === 'POST' && path === '/admin/cap') await setCap(ctx, b);
  else if (method === 'POST' && path === '/admin/ai') await ctx.db.doc('service/ai').set({ ...cleanAi(b, ctx.offered), updatedAt: Date.now() });
  else throw new ApiError(404, '없는 주소예요.');
  return { ok: true };
}
