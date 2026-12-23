/**
 * 총괄 페이지 (운영자만). 선생님·학생 현황, AI 사용량, 강제 퇴장, 모두가 쓸 AI 고르기.
 * 모든 것은 서버(firebase/functions/admin.js)가 운영자 계정인지 확인하고 내준다. 여기서는 Firestore 를 직접 읽지 않는다.
 * 질문 대화·사진·일과표 내용은 서버가 아예 보내지 않는다.
 */
import { useCallback, useEffect, useState } from 'preact/hooks';
import type { User } from 'firebase/auth';
import { bakedFirebase, currentUser, googleSignIn, googleSignOut } from '../auth';
import { Icon } from '../icons';
import { modelLabel, OperatorAiFields } from '../pages/AiFields';
import { shiftMonth, tok } from '../pages/AiUsage';
import { usdLabel } from '../prices';
import { AI_BASE, isService } from '../service';
import { AI_FEATURES, type AiProvider, defaultGlobal, type DeviceMode, MODE_LABEL, PERSON_KIND_LABEL, type PersonKind, type ServiceAi } from '../types';
import { agoLabel, dateKey } from '../util';

interface Use {
  usd: number;
  calls: number;
}
interface Student {
  fid: string;
  name: string;
  kind: string;
  mode: string;
  createdAt: number;
  blocked: string;
  gone: boolean;
  devices: number;
  lastSeen: number;
}
interface Teacher {
  uid: string;
  me: boolean;
  email: string;
  title: string;
  joinedAt: number;
  lastSeen: number;
  blocked: boolean;
  capUsd: number | null;
  hubIds: string[];
  usage: Use & { byModel: Record<string, Use & { inTok: number; outTok: number }>; byFid: Record<string, Use>; byDay: Record<string, Use> };
  students: Student[];
}
interface Overview {
  offered: AiProvider[];
  defaultCapUsd: number;
  /** 모든 선생님을 합친 한 달 한도와, 한도 계산에 잡힌 값 (예전 서버는 안 보낸다) */
  totalCapUsd?: number;
  totalUsd?: number;
  ai: ServiceAi | null;
  teachers: Teacher[];
}
interface SpaceStats {
  photos: number;
  photosWeek: number;
  questions: number;
  questionsWeek: number;
  plans: number;
  lastSubmitAt: number;
}

class Denied extends Error {}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const u = await currentUser(bakedFirebase()!);
  if (!u) throw new Denied('구글로 다시 로그인해 주세요.');
  const res = await fetch(`${AI_BASE}/admin/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${await u.getIdToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new Error('서버에 닿지 못했어요. 인터넷 연결을 확인해 주세요.');
  });
  const j = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (res.ok && j) return j;
  // 예전 서버 함수는 /admin 을 모르고 {error:{message}} 로 답한다
  const msg = typeof j?.error === 'string' ? j.error : res.status === 404 ? '서버 함수가 예전 것이에요. README 「총괄 페이지」대로 새로 올려 주세요.' : `서버 오류 (${res.status})`;
  throw res.status === 401 || res.status === 403 ? new Denied(msg) : new Error(msg);
}

const day = (t: number) => (t ? new Date(t).toLocaleDateString('ko-KR') : '');
const active = (t: Teacher) => t.students.filter((s) => !s.gone);
const studentName = (s: Student) => s.name || '이름 모름';
const teacherName = (t: Teacher) => t.title || '호칭 모름';

export function AdminApp() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [data, setData] = useState<Overview | null>(null);
  const [month, setMonth] = useState(dateKey().slice(0, 7));
  const [tab, setTab] = useState<'stat' | 'people' | 'ai'>('stat');
  const [denied, setDenied] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setData(await call<Overview>(`overview?month=${month.replace('-', '')}`));
  }, [month]);

  /** 하는 동안 단추를 막고, 끝나면 새로 불러온다 */
  const act = useCallback(
    async (fn: () => Promise<unknown>, done = '') => {
      setBusy(true);
      setErr('');
      setOk('');
      setDenied('');
      try {
        await fn();
        setOk(done);
      } catch (e) {
        if (e instanceof Denied) setDenied(e.message);
        else setErr((e as Error).message || String(e));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!isService()) return;
    void currentUser(bakedFirebase()!)
      .then(setUser)
      .catch((e) => {
        setErr((e as Error).message);
        setUser(null);
      });
  }, []);
  useEffect(() => {
    if (user) void act(load);
  }, [user, load, act]);

  if (!isService()) return <main class="center-page muted">서비스 모드로 운영할 때만 쓰는 페이지예요.</main>;
  if (user === undefined) return <main class="center-page muted">확인 중…</main>;

  const c = bakedFirebase()!;
  const signIn = () =>
    act(async () => {
      const u = await googleSignIn(c);
      setData(null);
      setUser(u);
    });
  const signOut = () =>
    act(async () => {
      await googleSignOut(c);
      setData(null);
      setUser(null);
    });

  if (!user || denied)
    return (
      <main class="center-page">
        <div class="card">
          <h2>총괄</h2>
          <p class="muted">{denied ? `${user?.email ?? ''} ${denied}` : '운영자 구글 계정으로 로그인해 주세요.'}</p>
          {err && <div class="alert err">{err}</div>}
          <div class="row wrap">
            <button class="btn primary" disabled={busy} onClick={signIn}>
              {denied ? '다른 구글 계정으로' : '구글로 로그인'}
            </button>
            {user && (
              <button class="btn ghost" disabled={busy} onClick={signOut}>
                로그아웃
              </button>
            )}
          </div>
        </div>
      </main>
    );

  const change = (fn: () => Promise<unknown>, done: string) =>
    act(async () => {
      await fn();
      await load();
    }, done);

  // 전체 한도의 뒤쪽 절반은 한도를 정해 준 선생님만 쓴다 (functions/relay.js refusal)
  const { totalCapUsd = 0, totalUsd = 0, teachers = [] } = data ?? {};
  const waiting = month === dateKey().slice(0, 7) && totalUsd >= totalCapUsd / 2 && totalUsd < totalCapUsd ? teachers.filter((t) => t.capUsd === null && !t.blocked) : [];

  return (
    <div class="shell admin">
      <header class="topbar">
        <div class="brand">
          <span class="logo">
            <Icon name="mark" size={20} />
          </span>
          총괄
        </div>
        <div class="acct">
          <span class="muted small">{user.email}</span>
          <button class="btn ghost small" onClick={signOut}>
            로그아웃
          </button>
        </div>
      </header>
      <main class="content">
        <nav class="subnav" aria-label="총괄 메뉴">
          {(
            [
              ['stat', '현황'],
              ['people', '선생님·학생'],
              ['ai', 'AI 고르기'],
            ] as const
          ).map(([t, label]) => (
            <button key={t} class={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {label}
            </button>
          ))}
        </nav>
        {err && (
          <div class="alert err" role="alert">
            {err}
          </div>
        )}
        {data?.totalCapUsd !== undefined && month === dateKey().slice(0, 7) && (data.totalUsd ?? 0) >= data.totalCapUsd * 0.8 && (
          <div class="alert warn" role="status">
            {(data.totalUsd ?? 0) >= data.totalCapUsd ? '이번 달 전체 AI 한도를 다 써서 모든 선생님의 AI가 멈췄어요.' : '이번 달 전체 AI 한도의 80%를 넘었어요.'} 늘리려면 서버의 TOTAL_CAP_USD 를 바꿔 다시 배포해요.
          </div>
        )}
        {waiting.length > 0 && (
          <div class="alert warn" role="status">
            이번 달 전체 AI 한도의 절반을 넘어서, 한도를 저장하지 않은 선생님 {waiting.length}명의 AI가 멈췄어요. 「선생님·학생」에서 아는 선생님을 눌러 「한도 저장」을 하면 바로 풀려요.
          </div>
        )}
        {ok && (
          <div class="alert" role="status">
            {ok}
          </div>
        )}
        {!data && !err && <p class="muted">불러오는 중…</p>}
        {!data && err && (
          <button class="btn" disabled={busy} onClick={() => act(load)}>
            다시 불러오기
          </button>
        )}
        {data && tab === 'stat' && <Stats data={data} month={month} setMonth={setMonth} busy={busy} reload={() => act(load)} />}
        {data && tab === 'people' && <Teachers data={data} month={month} busy={busy} change={change} />}
        {data && tab === 'ai' && <AiChoice data={data} busy={busy} change={change} />}
        <p class="muted small">질문 대화, 사진, 일과표 내용은 이 페이지에 나오지 않아요. 서버도 보내지 않아요.</p>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- 현황

function Stats({ data, month, setMonth, busy, reload }: { data: Overview; month: string; setMonth: (m: string) => void; busy: boolean; reload: () => void }) {
  const { teachers } = data;
  const on = teachers.filter((t) => !t.blocked);
  const students = on.flatMap(active).filter((s) => !s.blocked);
  const recent = (t: number) => Date.now() - t < 7 * 86400_000;
  const usd = teachers.reduce((n, t) => n + t.usage.usd, 0);
  const calls = teachers.reduce((n, t) => n + t.usage.calls, 0);
  const thisMonth = month === dateKey().slice(0, 7);
  const label = thisMonth ? '이번 달' : `${month.replace('-', '년 ')}월`;

  const [y, m] = month.split('-').map(Number);
  const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
    const k = String(i + 1).padStart(2, '0');
    return teachers.reduce((a, t) => ({ usd: a.usd + (t.usage.byDay[k]?.usd ?? 0), calls: a.calls + (t.usage.byDay[k]?.calls ?? 0) }), { usd: 0, calls: 0 });
  });
  const maxDay = Math.max(...days.map((d) => d.usd));
  const models = new Map<string, Use & { inTok: number; outTok: number }>();
  for (const t of teachers)
    for (const [k, v] of Object.entries(t.usage.byModel)) {
      const a = models.get(k) ?? { usd: 0, calls: 0, inTok: 0, outTok: 0 };
      models.set(k, { usd: a.usd + v.usd, calls: a.calls + v.calls, inTok: a.inTok + v.inTok, outTok: a.outTok + v.outTok });
    }
  const spenders = teachers.filter((t) => t.usage.calls > 0).sort((a, b) => b.usage.usd - a.usage.usd);
  const maxT = Math.max(0.000001, ...spenders.map((t) => t.usage.usd));

  return (
    <>
      <div class="stats">
        <div class="stat">
          <span class="stat-label">선생님</span>
          <span class="stat-val">
            {on.length}
            <small>명</small>
          </span>
          <span class="stat-sub">
            일주일 안에 접속 {on.filter((t) => recent(t.lastSeen)).length}명{teachers.length > on.length ? ` · 퇴장 ${teachers.length - on.length}명` : ''}
          </span>
        </div>
        <div class="stat">
          <span class="stat-label">학생</span>
          <span class="stat-val">
            {students.length}
            <small>명</small>
          </span>
          <span class="stat-sub">일주일 안에 접속 {students.filter((s) => recent(s.lastSeen)).length}명</span>
        </div>
        <div class="stat">
          <span class="stat-label">연결된 기기</span>
          <span class="stat-val">
            {students.reduce((n, s) => n + s.devices, 0)}
            <small>대</small>
          </span>
        </div>
        <div class="stat">
          <span class="stat-label">{label} AI 비용</span>
          <span class="stat-val">{usdLabel(usd)}</span>
          <span class="stat-sub">
            {calls.toLocaleString('ko-KR')}번 부름{data.totalCapUsd !== undefined ? ` · 전체 한도 $${data.totalCapUsd}` : ''}
          </span>
        </div>
      </div>

      <section class="card">
        <div class="card-head">
          <h3>AI 사용량</h3>
          <div class="row">
            <div class="seg small">
              <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="지난달">
                <Icon name="chevL" size={18} />
              </button>
              <button type="button" class="on" onClick={() => setMonth(dateKey().slice(0, 7))}>
                {month.replace('-', '년 ')}월
              </button>
              <button type="button" disabled={thisMonth} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="다음 달">
                <Icon name="chevR" size={18} />
              </button>
            </div>
            <button class="btn ghost small" disabled={busy} onClick={reload}>
              새로고침
            </button>
          </div>
        </div>
        {calls === 0 ? (
          <p class="muted small">{label}에는 AI를 쓴 기록이 없어요.</p>
        ) : (
          <>
            <h4>날짜별 비용</h4>
            {maxDay > 0 ? (
              <>
                <div class="days" role="group" aria-label="날짜별 AI 비용">
                  {days.map((d, i) => {
                    const tip = `${m}월 ${i + 1}일 · ${usdLabel(d.usd)} · ${d.calls}번`;
                    return (
                      <div key={i} class="day" data-tip={tip} role="img" aria-label={tip} tabIndex={d.calls ? 0 : -1}>
                        {d.usd > 0 && <i style={{ height: `${Math.max(2, (d.usd / maxDay) * 100)}%` }} />}
                      </div>
                    );
                  })}
                </div>
                <div class="days-axis muted small">
                  <span>1일</span>
                  <span>가장 많은 날 {usdLabel(maxDay)}</span>
                  <span>{days.length}일</span>
                </div>
              </>
            ) : (
              <p class="muted small">날짜·모델·학생별 기록은 서버를 새로 올린 뒤부터 쌓여요.</p>
            )}
            <h4>선생님별</h4>
            <div class="bars">
              {spenders.map((t) => (
                <div key={t.uid} class="bar-row">
                  <span class="bar-label" title={t.email}>
                    {teacherName(t)} <span class="muted small">{t.email}</span>
                  </span>
                  <span class="bar-track">
                    <span class="bar-fill" style={{ width: `${Math.max(2, (t.usage.usd / maxT) * 100)}%` }} />
                  </span>
                  <span class="bar-val">
                    {usdLabel(t.usage.usd)} <span class="muted">· {t.usage.calls}번</span>
                  </span>
                </div>
              ))}
            </div>
            {models.size > 0 && (
              <>
                <h4>모델별</h4>
                <div class="table-wrap">
                  <table class="table small">
                    <thead>
                      <tr>
                        <th>모델</th>
                        <th>횟수</th>
                        <th>토큰 (입력/출력)</th>
                        <th>비용</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...models]
                        .sort(([, a], [, b]) => b.usd - a.usd)
                        .map(([k, v]) => (
                          <tr key={k}>
                            <td>{modelLabel(k)}</td>
                            <td>{v.calls}</td>
                            <td>
                              {tok(v.inTok)} / {tok(v.outTok)}
                            </td>
                            <td>{usdLabel(v.usd)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        <p class="muted small">각 회사가 공개한 가격으로 어림한 값이에요. 실제 청구액은 각 회사 사이트에서 확인해요.</p>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- 선생님·학생

type Change = (fn: () => Promise<unknown>, done: string) => Promise<void>;

function Teachers({ data, month, busy, change }: { data: Overview; month: string; busy: boolean; change: Change }) {
  const [open, setOpen] = useState('');
  const list = [...data.teachers].sort((a, b) => Number(a.blocked) - Number(b.blocked) || b.lastSeen - a.lastSeen);
  if (!list.length) return <p class="muted">아직 가입한 선생님이 없어요.</p>;
  return (
    <>
      {list.map((t) => {
        const cap = t.capUsd ?? data.defaultCapUsd;
        const on = open === t.uid;
        return (
          <section key={t.uid} class="card t-row">
            <button class="t-head" aria-expanded={on} onClick={() => setOpen(on ? '' : t.uid)}>
              <span>
                <b>{teacherName(t)}</b> {t.me && <span class="chip">나</span>} {t.blocked && <span class="chip bad">퇴장</span>}
                <span class="t-mail muted small">{t.email || '메일 모름'}</span>
                <span class="muted small">
                  학생 {active(t).length}명 · 접속 {agoLabel(t.lastSeen)}
                </span>
              </span>
              <span class="t-use">
                {usdLabel(t.usage.usd)} <span class="muted small">/ ${cap}</span>
              </span>
              <Icon name={on ? 'chevU' : 'chevD'} size={18} />
            </button>
            {on && <TeacherBody t={t} cap={cap} month={month} busy={busy} change={change} />}
          </section>
        );
      })}
    </>
  );
}

function TeacherBody({ t, cap, month, busy, change }: { t: Teacher; cap: number; month: string; busy: boolean; change: Change }) {
  const [capText, setCapText] = useState(String(cap));
  const name = teacherName(t);
  const list = active(t);
  const gone = t.students.length - list.length;
  const own = t.hubIds.reduce((a, id) => ({ usd: a.usd + (t.usage.byFid[id]?.usd ?? 0), calls: a.calls + (t.usage.byFid[id]?.calls ?? 0) }), { usd: 0, calls: 0 });
  const capNum = Number(capText);

  const kick = () => {
    if (t.blocked) {
      if (!confirm(`${name} 선생님을 되돌릴까요? 기록은 그대로 돌아오지만, 학생 기기는 선생님이 다시 연결해야 해요.`)) return;
      return change(() => call('block', { uid: t.uid, on: false }), `${name} 선생님을 되돌렸어요.`);
    }
    if (!confirm(`${name} (${t.email}) 선생님을 강제 퇴장시킬까요?\n\n선생님은 앱을 못 쓰게 되고, 학생 ${list.length}명의 기기도 모두 연결이 끊겨요. 기록은 지우지 않아서 나중에 되돌릴 수 있어요.`)) return;
    void change(() => call('block', { uid: t.uid, on: true }), `${name} 선생님을 퇴장시켰어요.`);
  };

  return (
    <div class="t-body">
      <div class="s-nums muted small">
        <span>가입 {day(t.joinedAt)}</span>
        <span>
          {month.replace('-', '년 ')}월 AI {t.usage.calls}번
        </span>
        {own.calls > 0 && (
          <span>
            그중 선생님 공통 {usdLabel(own.usd)} · {own.calls}번
          </span>
        )}
      </div>

      <h4>학생 {list.length}명</h4>
      {list.length === 0 && <p class="muted small">아직 추가한 학생이 없어요.</p>}
      <ul class="s-list">
        {list.map((s) => (
          <StudentRow key={s.fid} s={s} use={t.usage.byFid[s.fid]} teacherBlocked={t.blocked} busy={busy} change={change} />
        ))}
      </ul>
      {list.some((s) => !s.name) && <p class="muted small">이름은 선생님이 새 버전의 앱을 한 번 열면 보여요.</p>}
      {gone > 0 && <p class="muted small">선생님이 목록에서 지운 학생이 {gone}명 더 있어요.</p>}

      <h4>선생님 관리</h4>
      {t.capUsd === null && (
        <p class="muted small">아직 기본 한도예요. 아는 선생님이면 한도를 저장해 주세요. 저장하지 않은 선생님은 모두 합쳐 쓴 돈이 전체 한도의 절반을 넘으면 AI가 멈춰요.</p>
      )}
      <div class="row wrap t-tools">
        <form
          class="row"
          onSubmit={(e) => {
            e.preventDefault();
            void change(() => call('cap', { uid: t.uid, capUsd: capNum }), `${name} 선생님의 월 한도를 $${capNum}로 바꿨어요.`);
          }}
        >
          <label>
            한 달 AI 한도 (달러)
            <input type="number" min="0" max="1000" step="0.5" inputMode="decimal" value={capText} onInput={(e) => setCapText((e.target as HTMLInputElement).value)} />
          </label>
          <button class="btn" disabled={busy || !capText || !(capNum >= 0 && capNum <= 1000) || capNum === t.capUsd}>
            한도 저장
          </button>
        </form>
        {!t.me && (
          <button class={`btn ${t.blocked ? '' : 'danger'}`} disabled={busy} onClick={kick}>
            {t.blocked ? '선생님 되돌리기' : '선생님 강제 퇴장'}
          </button>
        )}
      </div>
    </div>
  );
}

function StudentRow({ s, use, teacherBlocked, busy, change }: { s: Student; use?: Use; teacherBlocked: boolean; busy: boolean; change: Change }) {
  const [stats, setStats] = useState<SpaceStats | null>(null);
  const [err, setErr] = useState('');
  const name = studentName(s);
  const kick = () => {
    if (s.blocked) {
      if (!confirm(`${name} 학생을 되돌릴까요? 기기는 선생님이 다시 연결해야 해요.`)) return;
      return change(() => call('block', { fid: s.fid, on: false }), `${name} 학생을 되돌렸어요.`);
    }
    if (!confirm(`${name} 학생을 강제 퇴장시킬까요?\n\n학생 기기 ${s.devices}대의 연결이 끊기고 잠금도 풀려요. 선생님 목록에서도 빠져요. 기록은 지우지 않아서 되돌릴 수 있어요.`)) return;
    void change(() => call('block', { fid: s.fid, on: true }), `${name} 학생을 퇴장시켰어요.`);
  };
  return (
    <li>
      <div class="s-line">
        <span>
          <b>{name}</b> {s.kind && <span class="chip">{PERSON_KIND_LABEL[s.kind as PersonKind] ?? s.kind}</span>} {s.blocked && <span class="chip bad">퇴장</span>}
        </span>
        <span class="row">
          <button class="btn ghost small" disabled={busy} onClick={() => void call<SpaceStats>(`space?fid=${s.fid}`).then(setStats, (e) => setErr((e as Error).message))}>
            활동 보기
          </button>
          {!teacherBlocked && (
            <button class={`btn ghost small ${s.blocked ? '' : 'danger-text'}`} disabled={busy} onClick={kick}>
              {s.blocked ? '되돌리기' : '강제 퇴장'}
            </button>
          )}
        </span>
      </div>
      <div class="s-nums muted small">
        <span>기기 {s.devices}대</span>
        <span>접속 {agoLabel(s.lastSeen)}</span>
        <span>추가 {day(s.createdAt)}</span>
        {s.mode && <span>{MODE_LABEL[s.mode as DeviceMode] ?? s.mode}</span>}
        <span>
          AI {usdLabel(use?.usd ?? 0)} · {use?.calls ?? 0}번
        </span>
      </div>
      {err && <div class="alert err small">{err}</div>}
      {stats && (
        <div class="s-nums small">
          <span>
            인증 {stats.photos}개 (일주일 {stats.photosWeek})
          </span>
          <span>
            질문 {stats.questions}개 (일주일 {stats.questionsWeek})
          </span>
          <span>일과표 {stats.plans}일</span>
          <span>마지막 인증 {agoLabel(stats.lastSubmitAt)}</span>
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- AI 고르기

function AiChoice({ data, busy, change }: { data: Overview; busy: boolean; change: Change }) {
  const saved: ServiceAi = data.ai ?? defaultGlobal();
  const [g, setG] = useState<ServiceAi>(() => ({ ...saved, provider: data.offered.includes(saved.provider) ? saved.provider : (data.offered[0] ?? saved.provider) }));
  if (!data.offered.length) return <div class="alert warn">서버에 AI 키가 없어요. README 「서버 올리기」대로 키를 넣어 주세요.</div>;
  const dirty = !data.ai || JSON.stringify(pick(g)) !== JSON.stringify(pick(data.ai));
  return (
    <section class="card form">
      <h3>모두가 쓸 AI</h3>
      <p class="muted small">
        여기서 고른 AI를 모든 선생님과 학생이 써요. 선생님 화면에는 AI 고르기가 없어요. 바꾸면 서버가 1분 안에 새 모델만 쓰게 하고, 학생 기기의 기능별 선택은 그 선생님이 앱을 열 때 맞춰져요.
      </p>
      {!data.ai && <div class="alert warn small">아직 저장하지 않았어요. 지금은 선생님마다 예전에 고른 AI를 쓰고 있어요.</div>}
      <OperatorAiFields g={g} set={(p) => setG((x) => ({ ...x, ...p }))} offered={data.offered} />
      <button class="btn primary" disabled={busy || !dirty} onClick={() => change(() => call('ai', pick(g)), 'AI를 바꿨어요.')}>
        {dirty ? '모두에게 적용' : '저장됨'}
      </button>
    </section>
  );
}

/** 보낼 모양으로 정리 (글자 순서까지 같아야 「저장됨」인지 비교할 수 있다) */
function pick(x: ServiceAi): ServiceAi {
  const aiRoutes = Object.fromEntries(AI_FEATURES.flatMap(({ id }) => (x.aiRoutes?.[id] ? [[id, { provider: x.aiRoutes[id].provider, model: x.aiRoutes[id].model }]] : [])));
  return { provider: x.provider, model: x.model, geminiModel: x.geminiModel, openaiModel: x.openaiModel, aiRoutes };
}
