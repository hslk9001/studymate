/**
 * 학생 웹앱 (아이폰·아이패드 사파리, 홈 화면에 추가해서 씀).
 * 과외용: 오늘 일정, 인증 사진(AI 1차 판정), 복습 퀴즈, 질문하기. 앱 감시·잠금은 없다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { aiConfig, AiError, draftAnswer, generateQuiz, gradeShort, judgePhoto } from '../ai';
import { bakedFirebase, googleSignIn, myInvite } from '../auth';
import { Modal, Spinner } from '../components';
import { Db, parsePairingCode, type LocalConfig } from '../db';
import { ntfySend } from '../ntfy';
import { photoHint, quizByDefault, subjectGroup } from '../subjects';
import {
  defaultSettings,
  emptyCommand,
  type AiVerdict,
  type Command,
  type DeviceStatus,
  type Question,
  type QuizQuestion,
  type QuizResult,
  type Schedule,
  type ScheduleItem,
  type Secrets,
  type Settings,
  type Submission,
  type SubmissionStatus,
} from '../types';
import { dateKey, jpegSrc, randomId, timeLabel, toMinutes } from '../util';
import { isQuizBlock, itemView, needsQuiz, STATE_LABEL, summaryState, type ItemView } from './progress';

// ---------------------------------------------------------------- 연결 정보 (이 기기에만)

interface Conn {
  cfg: LocalConfig;
  deviceId: string;
  name: string;
  at: number;
}
const LS = 'studymate.student.v1';
const loadConn = (): Conn | null => {
  try {
    const c = JSON.parse(localStorage.getItem(LS) || 'null') as Conn | null;
    return c && c.cfg?.fid && c.deviceId ? c : null;
  } catch {
    return null;
  }
};
const saveConn = (c: Conn | null) => (c ? localStorage.setItem(LS, JSON.stringify(c)) : localStorage.removeItem(LS));

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return '아이패드';
  if (/iPhone/.test(ua)) return '아이폰';
  if (/Android/.test(ua)) return '안드로이드 브라우저';
  return '웹 브라우저';
}

/** Firestore 문서 한도(1MiB) 안에 들게 줄인다 */
async function photoToBase64(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  let side = 1568;
  let quality = 0.82;
  for (;;) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    const b64 = url.slice(url.indexOf(',') + 1);
    if (b64.length < 740_000 || side < 700) {
      bitmap.close?.();
      return b64;
    }
    if (quality > 0.6) quality -= 0.1;
    else side = Math.round(side * 0.8);
  }
}

const friendly = (e: unknown) => (e instanceof AiError ? e.message : e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- 시작

export function StudentApp() {
  const [conn, setConn] = useState<Conn | null>(() => {
    // 형이 보낸 링크: …/student/#c=SM1.xxx
    const m = /[#&]c=(SM1\.[A-Za-z0-9_-]+)/.exec(location.hash);
    const p = m ? parsePairingCode(m[1]) : null;
    if (p) {
      history.replaceState(null, '', location.pathname + location.search);
      const old = loadConn();
      const c: Conn = { cfg: { projectId: p.projectId, apiKey: p.apiKey, fid: p.fid }, deviceId: old?.cfg.fid === p.fid ? old.deviceId : randomId(16), name: p.name ?? '', at: Date.now() };
      saveConn(c);
      return c;
    }
    return loadConn();
  });
  const disconnect = () => {
    saveConn(null);
    setConn(null);
  };
  if (!conn) return <Connect onDone={(c) => (saveConn(c), setConn(c))} />;
  return <Main key={conn.cfg.fid + conn.deviceId} conn={conn} disconnect={disconnect} />;
}

function Connect({ onDone }: { onDone: (c: Conn) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fb = bakedFirebase();
  const byCode = () => {
    const p = parsePairingCode(code);
    if (!p) return setErr('연결 코드가 올바르지 않아요. SM1. 으로 시작하는 코드를 그대로 붙여 넣어 주세요.');
    onDone({ cfg: { projectId: p.projectId, apiKey: p.apiKey, fid: p.fid }, deviceId: randomId(16), name: p.name ?? '', at: Date.now() });
  };
  const byGoogle = async () => {
    if (!fb) return;
    setBusy(true);
    setErr('');
    try {
      const user = await googleSignIn(fb);
      const inv = await myInvite(fb, user);
      if (!inv) {
        setErr(`${user.email ?? '이 계정'} 으로 온 초대가 없어요. 선생님(형)에게 매니저 앱 → 사람 관리에서 이 메일을 등록해 달라고 해 주세요.`);
        return;
      }
      onDone({ cfg: { projectId: fb.projectId, apiKey: fb.apiKey, fid: inv.fid }, deviceId: randomId(16), name: inv.name, at: Date.now() });
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="center-page">
      <div class="card setup">
        <h1>📚 스터디메이트</h1>
        <p class="muted">선생님(형)의 관리 앱과 연결해요. 연결하면 오늘 일정, 인증 사진, 복습 문제, 질문하기를 쓸 수 있어요.</p>
        {fb && (
          <>
            <button class="btn primary big" disabled={busy} onClick={byGoogle}>
              🔐 구글로 로그인
            </button>
            <p class="small muted">선생님이 내 구글 메일을 등록해 뒀다면 로그인만 하면 돼요.</p>
            <hr />
          </>
        )}
        <label class="label">연결 코드</label>
        <input value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value.trim())} placeholder="SM1.…" autocapitalize="off" autocorrect="off" />
        <button class="btn block" disabled={!code.startsWith('SM1.') || busy} onClick={byCode}>
          연결하기
        </button>
        <p class="small muted">
          보통은 선생님이 보내 준 링크나 QR 코드를 열면 바로 연결돼요. 연결한 뒤 사파리 공유 버튼 → 「홈 화면에 추가」를 하면 앱처럼 쓸 수 있어요.
        </p>
        {busy && <Spinner />}
        {err && <div class="alert err">{err}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 연결된 뒤

type Toast = { id: number; text: string; err?: boolean };

function Main({ conn, disconnect }: { conn: Conn; disconnect: () => void }) {
  const db = useMemo(() => new Db(conn.cfg), [conn.cfg.fid]);
  useEffect(() => () => void db.close(), [db]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    const vis = () => document.visibilityState === 'visible' && setNow(Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', vis));
  }, []);
  const date = dateKey(new Date(now));
  const nowMin = new Date(now).getHours() * 60 + new Date(now).getMinutes();

  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsExist, setSettingsExist] = useState(true);
  const [secrets, setSecrets] = useState<Secrets>({ claudeApiKey: '', geminiApiKey: '' });
  const [cmd, setCmd] = useState<Command>(emptyCommand());
  const [sched, setSched] = useState<Schedule | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [err, setErr] = useState('');
  useEffect(() => {
    const u = [
      db.watchSettings(
        (s, ex) => (setSettings(s), setSettingsExist(ex)),
        (e) => setErr(e.message.includes('permission') ? '권한이 없어요. 선생님에게 Firestore 규칙을 확인해 달라고 해 주세요.' : e.message),
      ),
      db.watchSecrets(setSecrets),
      db.watchCommand(setCmd),
      db.watchQuestions(setQuestions, 40),
    ];
    return () => u.forEach((f) => f());
  }, [db]);
  useEffect(() => {
    const u = [db.watchSchedule(date, setSched), db.watchSubmissions(date, setSubs)];
    return () => u.forEach((f) => f());
  }, [db, date]);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = (text: string, e = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, err: e }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  };

  // 형이 매니저에서 이 기기 연결을 끊었다
  useEffect(() => {
    if (cmd.revoked?.includes(conn.deviceId)) {
      void db.addEvent('unpaired', `${deviceName()} 연결이 끊겼어요`, {}, conn.deviceId).catch(() => {});
      disconnect();
    }
  }, [cmd.revoked]);

  const s = settings ?? defaultSettings();
  const items = (sched?.items ?? []).filter((it) => !isNaN(toMinutes(it.start)) && !isNaN(toMinutes(it.end))).sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  const views = items.map((it) => itemView(it, date, subs, cmd, nowMin));
  const current = views.find((v) => nowMin >= toMinutes(v.item.start) && nowMin < toMinutes(v.item.end));

  // 기기 상태 올리기 (매니저 기기 목록·오늘 진행에 보인다)
  const statusRef = useRef({ key: '', at: 0 });
  useEffect(() => {
    if (!settings) return;
    const today = Object.fromEntries(views.map((v) => [v.item.id, { state: summaryState(v.state), attempts: v.attempts, lastVerdict: v.photoSubs[0]?.data.ai?.verdict ?? '', distractions: 0 }]));
    const key = JSON.stringify([today, current?.item.id ?? '', cmd.rev]);
    if (key === statusRef.current.key && now - statusRef.current.at < 120_000) return;
    statusRef.current = { key, at: now };
    const d: DeviceStatus = {
      id: conn.deviceId,
      kind: 'web',
      name: deviceName(),
      model: navigator.userAgent.slice(0, 120),
      lastSeen: Date.now(),
      appVersion: typeof __BUILD_ID__ === 'string' ? __BUILD_ID__.slice(0, 7) : '',
      battery: 0,
      charging: false,
      locked: false,
      lockReasons: [],
      pinOverrideUntil: 0,
      currentItemId: current?.item.id ?? '',
      today: { date, items: today },
      lastCommandRev: cmd.rev,
      foregroundApp: '',
      mode: 'tutor',
    };
    db.saveDeviceStatus(d).catch(() => {});
    if (!localStorage.getItem(`${LS}.started.${conn.deviceId}`)) {
      localStorage.setItem(`${LS}.started.${conn.deviceId}`, '1');
      db.addEvent('app_started', `🍎 ${deviceName()}이(가) 연결됐어요`, {}, conn.deviceId).catch(() => {});
    }
  });

  // 앱이 열려 있는 동안 일정 시작·끝을 알려 준다 (아이폰은 앱이 닫혀 있으면 알림을 못 받는다)
  useEffect(() => {
    const seenKey = `${LS}.noticed.${date}`;
    const seen = new Set<string>(JSON.parse(localStorage.getItem(seenKey) || '[]'));
    const add = (k: string, text: string) => {
      if (seen.has(k)) return;
      seen.add(k);
      toast(text);
    };
    for (const v of views) {
      const st = toMinutes(v.item.start);
      const en = toMinutes(v.item.end);
      if (nowMin >= st && nowMin < st + 3) add(`${v.item.id}s`, `▶ ${v.item.title} 시작 (~${v.item.end})`);
      if (nowMin >= en && nowMin < en + 3 && v.action) add(`${v.item.id}e`, `⏰ ${v.item.title} 끝! ${v.action === 'quiz' ? '복습 문제를 풀어요' : '인증 사진을 찍어요'}`);
    }
    localStorage.setItem(seenKey, JSON.stringify([...seen]));
  }, [date, nowMin, views.length]);

  const [tab, setTab] = useState<'today' | 'qna'>('today');
  const [photoFor, setPhotoFor] = useState<ItemView | null>(null);
  const [quizFor, setQuizFor] = useState<ItemView | null>(null);
  const seenAnswers = useSeenAnswers(conn.deviceId);
  const unread = questions.filter((q) => q.answers.length > (seenAnswers.get(q.id) ?? 0)).length;

  if (!settings) {
    return (
      <div class="center-page">
        {err ? <div class="alert err">{err}</div> : <Spinner />}
      </div>
    );
  }
  const ctx: Ctx2 = { db, conn, settings: s, secrets, date, views, subs, toast };
  return (
    <div class="shell student">
      <header class="topbar">
        <div class="brand">📚 {s.studentName || conn.name || '스터디메이트'}</div>
        <span class="status-pill on">{timeLabel(now)}</span>
      </header>
      <main class="content">
        {!settingsExist && <div class="alert warn">선생님 앱에서 아직 첫 설정을 안 끝냈어요.</div>}
        {err && <div class="alert err">{err}</div>}
        {tab === 'today' && (
          <Today ctx={ctx} current={current ?? null} onPhoto={setPhotoFor} onQuiz={setQuizFor} onDisconnect={() => confirm('이 기기 연결을 끊을까요?') && disconnect()} />
        )}
        {tab === 'qna' && <QnaTab ctx={ctx} questions={questions} seen={seenAnswers} />}
      </main>
      <nav class="tabbar">
        <button class={`tab ${tab === 'today' ? 'active' : ''}`} onClick={() => setTab('today')}>
          <span class="tab-icon">🏠</span>
          <span>오늘</span>
        </button>
        <button class={`tab ${tab === 'qna' ? 'active' : ''}`} onClick={() => setTab('qna')}>
          <span class="tab-icon">
            ❓{unread > 0 && <span class="badge">{unread}</span>}
          </span>
          <span>질문하기</span>
        </button>
      </nav>
      {photoFor && <PhotoFlow ctx={ctx} view={photoFor} onClose={() => setPhotoFor(null)} onQuiz={() => (setPhotoFor(null), setQuizFor(photoFor))} />}
      {quizFor && <QuizFlow ctx={ctx} view={quizFor} onClose={() => setQuizFor(null)} />}
      <div class="toasts">
        {toasts.map((t) => (
          <div key={t.id} class={`toast ${t.err ? 'err' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

interface Ctx2 {
  db: Db;
  conn: Conn;
  settings: Settings;
  secrets: Secrets;
  date: string;
  views: ItemView[];
  subs: Submission[];
  toast: (t: string, err?: boolean) => void;
}

const KIND_EMOJI: Record<string, string> = { study: '📘', rest: '☕', meal: '🍚', sleep: '😴', sick: '🤒', quiz: '🧠' };
const STATE_CLS: Record<string, string> = { done: 'ok', active: 'info', awaiting: 'warn', quiz: 'warn', rejected: 'bad', escalated: 'warn', exempt: '', upcoming: '', free: '' };

function Today({ ctx, current, onPhoto, onQuiz, onDisconnect }: { ctx: Ctx2; current: ItemView | null; onPhoto: (v: ItemView) => void; onQuiz: (v: ItemView) => void; onDisconnect: () => void }) {
  const { views, settings: s } = ctx;
  const todo = views.filter((v) => v !== current && v.action && ['awaiting', 'quiz', 'rejected', 'escalated'].includes(v.state));
  const act = (v: ItemView, big = false) =>
    v.action && (
      <button class={`btn ${big ? 'primary big' : 'small'}`} onClick={() => (v.action === 'quiz' ? onQuiz(v) : onPhoto(v))}>
        {v.action === 'quiz' ? '🧠 복습 문제 풀기' : v.action === 'retake' ? '📸 다시 찍기' : '📸 인증 사진 찍기'}
      </button>
    );
  return (
    <>
      {current && (
        <section class="card now-card">
          <div class="row">
            <span class="muted">지금</span>
            <span class={`chip ${STATE_CLS[current.state]}`}>{STATE_LABEL[current.state]}</span>
          </div>
          <h2>
            {KIND_EMOJI[current.item.kind] ?? '📌'} {current.item.title}
          </h2>
          <div class="muted">
            {current.item.start} ~ {current.item.end}
            {current.item.subject && current.item.subject !== '기타' ? ` · ${current.item.subject}` : ''}
            {current.item.detail ? ` · ${current.item.detail}` : ''}
          </div>
          {current.item.requirePhoto && !isQuizBlock(current.item) && (
            <p class="small">📸 끝나면 사진으로 인증해요. {photoHint(subjectGroup(current.item.subject, current.item.title))}</p>
          )}
          {current.lastFeedback && <p class="small">💬 {current.lastFeedback}</p>}
          {act(current, true)}
        </section>
      )}
      {todo.length > 0 && (
        <section class="card attention">
          <h3>⚠️ 아직 안 한 것</h3>
          {todo.map((v) => (
            <div class="item-row" key={v.item.id}>
              <div class="grow">
                <b>
                  {v.item.start} {v.item.title}
                </b>
                <div>
                  <span class={`chip ${STATE_CLS[v.state]}`}>{STATE_LABEL[v.state]}</span>
                </div>
              </div>
              {act(v)}
            </div>
          ))}
          <p class="small muted">끝나고 {s.graceMinutes}분 안에 해 주면 좋아요. 안 하면 {s.managerName}에게 기록이 남아요.</p>
        </section>
      )}
      <section class="card">
        <h3>📅 오늘 일정</h3>
        {views.length === 0 && <p class="muted">오늘 일정이 아직 없어요.</p>}
        <div class="timeline">
          {views.map((v) => (
            <div class={`tl-row ${v === current ? 'now' : ''}`} key={v.item.id}>
              <div class="tl-time">
                {v.item.start}
                <br />
                {v.item.end}
              </div>
              <div class="tl-body">
                <div class="tl-title">
                  {KIND_EMOJI[v.item.kind] ?? '📌'} {v.item.title}
                </div>
                <div class="tl-sub">
                  {[v.item.subject !== '기타' && v.item.subject, v.item.requirePhoto && !isQuizBlock(v.item) && '📸 인증', needsQuiz(v.item) && '🧠 복습 문제'].filter(Boolean).join(' · ')}
                </div>
              </div>
              {v.state !== 'free' && v.state !== 'upcoming' && <span class={`chip ${STATE_CLS[v.state]}`}>{STATE_LABEL[v.state]}</span>}
              {v !== current && v.action && v.state === 'active' && act(v)}
            </div>
          ))}
        </div>
      </section>
      <p class="small muted center">
        아이폰·아이패드는 앱이 열려 있을 때만 일정 알림이 떠요. ·{' '}
        <a onClick={onDisconnect}>연결 끊기</a>
      </p>
    </>
  );
}

// ---------------------------------------------------------------- 인증 사진

function statusFor(verdict: AiVerdict['verdict'], attempt: number, maxRetakes: number): SubmissionStatus {
  if (verdict === 'pass') return 'submitted';
  if (verdict === 'suspicious') return 'flagged';
  return attempt <= maxRetakes ? 'ai_rejected' : 'escalated';
}

function PhotoFlow({ ctx, view, onClose, onQuiz }: { ctx: Ctx2; view: ItemView; onClose: () => void; onQuiz: () => void }) {
  const { item } = view;
  const s = ctx.settings;
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState('');
  const [res, setRes] = useState<{ status: SubmissionStatus; ai: AiVerdict; attempt: number } | null>(null);
  const [err, setErr] = useState('');
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setErr('');
    setBusy('사진 준비 중…');
    try {
      setPhoto(await photoToBase64(f));
    } catch (e) {
      setErr('사진을 읽지 못했어요: ' + friendly(e));
    } finally {
      setBusy('');
    }
  };
  const submit = async () => {
    setBusy('AI가 사진을 확인하는 중… (10~30초)');
    setErr('');
    const attempt = view.attempts + 1;
    const nowD = new Date();
    let ai: AiVerdict;
    try {
      ai = await judgePhoto(aiConfig(s, ctx.secrets), {
        item,
        jpegBase64: photo,
        strictness: s.strictness,
        attempt,
        previousFeedback: view.lastFeedback,
        submittedAt: `${timeLabel(nowD.getTime())} (일정 ${item.start}~${item.end})`,
      });
    } catch (e) {
      const why = friendly(e);
      ai = { verdict: 'suspicious', score: 0, summary: 'AI가 확인하지 못했어요', reasons: [why], studentFeedback: `지금은 AI가 확인을 못 해서 ${s.managerName}에게 바로 보냈어요.`, managerNote: `AI 판정 실패(${why}) — 직접 확인해 주세요.` };
    }
    const status = statusFor(ai.verdict, attempt, s.maxRetakes);
    const sub: Submission = {
      id: randomId(20),
      date: ctx.date,
      itemId: item.id,
      type: 'photo',
      status,
      createdAt: Date.now(),
      data: { title: item.title, subject: item.subject, attempt, ai },
      photo,
    };
    try {
      await ctx.db.saveSubmission(sub);
    } catch (e) {
      setBusy('');
      setErr('올리지 못했어요. 인터넷을 확인하고 다시 눌러 주세요. (' + friendly(e) + ')');
      return;
    }
    const name = s.studentName;
    if (status === 'submitted') void ntfySend(s, `✅ ${name}: ${item.title} 인증`, `AI ${ai.score}점 · ${ai.summary}`, 3, ['white_check_mark']);
    if (status === 'flagged') void ntfySend(s, `🤔 ${name}: ${item.title} 확인해 주세요`, ai.managerNote || ai.summary, 4, ['warning']);
    if (status === 'escalated') void ntfySend(s, `⚠️ ${name}: ${item.title} 재촬영 ${attempt}번째도 통과 못 함`, ai.managerNote || ai.summary, 4, ['rotating_light']);
    setRes({ status, ai, attempt });
    setBusy('');
  };
  const passed = res && (res.status === 'submitted' || res.status === 'flagged');
  return (
    <Modal onClose={busy ? () => {} : onClose}>
      <h2>📸 인증 사진</h2>
      <p>
        <b>{item.title}</b>
        {item.subject && item.subject !== '기타' ? ` · ${item.subject}` : ''}
        {item.detail ? ` · ${item.detail}` : ''}
      </p>
      <p class="small muted">✔️ {photoHint(subjectGroup(item.subject, item.title))} {item.criteria || '페이지 번호나 날짜가 나오면 더 좋아요.'}</p>
      {res ? (
        <div class={`alert ${passed ? '' : 'warn'}`}>
          <b>{passed ? (res.status === 'flagged' ? `🤔 ${s.managerName}이(가) 한 번 더 볼게요` : '✅ 인증 완료!') : res.status === 'escalated' ? `⚠️ ${s.managerName}이(가) 직접 확인해요` : '📸 다시 찍어 주세요'}</b>
          <p>{res.ai.studentFeedback || res.ai.summary}</p>
          {res.status === 'ai_rejected' && <p class="small">다시 찍을 수 있는 횟수: {Math.max(0, s.maxRetakes - res.attempt + 1)}번</p>}
          <div class="row wrap">
            {passed && needsQuiz(item) && (
              <button class="btn primary" onClick={onQuiz}>
                🧠 복습 문제 풀기
              </button>
            )}
            {res.status === 'ai_rejected' && (
              <button class="btn primary" onClick={() => (setRes(null), setPhoto(''))}>
                다시 찍기
              </button>
            )}
            <button class="btn" onClick={onClose}>
              닫기
            </button>
          </div>
        </div>
      ) : (
        <>
          {photo ? <img class="photo-preview" src={jpegSrc(photo)} alt="찍은 사진" /> : null}
          <label class={`btn ${photo ? '' : 'primary big'} file-btn`}>
            {photo ? '다시 찍기' : '📷 사진 찍기'}
            <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => pick((e.target as HTMLInputElement).files?.[0])} />
          </label>
          {photo && (
            <button class="btn primary big" disabled={!!busy} onClick={submit}>
              이 사진으로 제출
            </button>
          )}
        </>
      )}
      {busy && (
        <div class="row">
          <Spinner /> {busy}
        </div>
      )}
      {err && <div class="alert err">{err}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- 복습 퀴즈

const norm = (v: string) => v.toLowerCase().replace(/[\s.,!?'"()[\]·~-]/g, '');
const simpleShort = (q: QuizQuestion, a: string) => {
  const x = norm(a);
  const y = norm(q.answer);
  return x.length > 0 && (x === y || (y.length >= 2 && x.includes(y)));
};

function QuizFlow({ ctx, view, onClose }: { ctx: Ctx2; view: ItemView; onClose: () => void }) {
  const { item } = view;
  const s = ctx.settings;
  const cacheKey = `${LS}.quiz.${ctx.date}.${item.id}`;
  const [qs, setQs] = useState<QuizQuestion[] | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(cacheKey) || 'null');
    } catch {
      return null;
    }
  });
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [result, setResult] = useState<QuizResult | null>(view.quizSub?.data.quiz ?? null);

  useEffect(() => {
    if (qs || result) return;
    let dead = false;
    (async () => {
      setBusy('복습 문제를 만드는 중… (10~30초)');
      try {
        const count = Math.min(10, Math.max(1, item.quiz.count || s.defaultQuizCount));
        let list: QuizQuestion[];
        if (item.quiz.questions.length && (item.quiz.mode === 'manual' || isQuizBlock(item))) {
          list = item.quiz.questions;
        } else {
          let photos: string[] = [];
          let target: ScheduleItem = item;
          if (isQuizBlock(item)) {
            const studies = ctx.views.filter((v) => v.item.kind === 'study' && toMinutes(v.item.start) < toMinutes(item.start));
            photos = studies.map((v) => v.acceptedPhoto).filter(Boolean).slice(-3);
            if (studies.length) target = { ...item, detail: [item.detail, '오늘 공부한 것: ' + studies.map((v) => `${v.item.subject} ${v.item.title} ${v.item.detail}`.trim()).join(', ')].filter(Boolean).join('\n') };
          } else if (view.acceptedPhoto) {
            photos = [view.acceptedPhoto];
          }
          list = await generateQuiz(aiConfig(s, ctx.secrets), { item: target, count, photos });
        }
        if (dead) return;
        localStorage.setItem(cacheKey, JSON.stringify(list));
        setQs(list);
      } catch (e) {
        if (!dead) setErr('문제를 만들지 못했어요: ' + friendly(e));
      } finally {
        if (!dead) setBusy('');
      }
    })();
    return () => {
      dead = true;
    };
  }, []);

  const submit = async () => {
    if (!qs) return;
    setBusy('채점하는 중…');
    const results = qs.map((q, i) => (q.type === 'mc' ? { correct: norm(q.answer) === norm(answers[i] ?? ''), feedback: norm(q.answer) === norm(answers[i] ?? '') ? '정답!' : `정답은 「${q.answer}」` } : { correct: false, feedback: '' }));
    const shortIdx = qs.map((q, i) => (q.type === 'short' ? i : -1)).filter((i) => i >= 0);
    if (shortIdx.length) {
      let graded: { correct: boolean; feedback: string }[];
      try {
        graded = await gradeShort(aiConfig(s, ctx.secrets), shortIdx.map((i) => ({ q: qs[i], answer: answers[i] ?? '' })));
      } catch {
        graded = shortIdx.map((i) => ({ correct: simpleShort(qs[i], answers[i] ?? ''), feedback: `모범답안: ${qs[i].answer}` }));
      }
      shortIdx.forEach((i, k) => (results[i] = graded[k]));
    }
    const score = results.filter((r) => r.correct).length;
    const quiz: QuizResult = { questions: qs, answers: qs.map((_, i) => answers[i] ?? ''), results, score, total: qs.length };
    try {
      await ctx.db.saveSubmission({
        id: randomId(20),
        date: ctx.date,
        itemId: item.id,
        type: 'quiz',
        status: 'submitted',
        createdAt: Date.now(),
        data: { title: item.title, subject: item.subject, attempt: Math.max(1, view.attempts), quiz },
        photo: '',
      });
    } catch (e) {
      setBusy('');
      setErr('올리지 못했어요. 인터넷을 확인하고 다시 눌러 주세요. (' + friendly(e) + ')');
      return;
    }
    const wrong = qs.filter((_, i) => !results[i].correct).map((q) => `✗ ${q.q}`).join('\n');
    void ntfySend(s, `🧠 ${s.studentName}: ${item.title} 퀴즈 ${score}/${qs.length}`, wrong || '다 맞았어요!', score * 2 < qs.length ? 4 : 2, ['brain']);
    localStorage.removeItem(cacheKey);
    setResult(quiz);
    setBusy('');
  };

  const kindNote = quizByDefault(subjectGroup(item.subject, item.title)) ? '개념 페이지에서 나온 복습 문제예요.' : '';
  return (
    <Modal onClose={busy ? () => {} : onClose} wide>
      <h2>🧠 {item.title} 복습 문제</h2>
      {kindNote && <p class="small muted">{kindNote}</p>}
      {result ? (
        <div class="quiz-result">
          <h3>
            {result.score} / {result.total} 맞았어요 {result.score === result.total ? '🎉' : ''}
          </h3>
          {result.questions.map((q, i) => (
            <div class={`q-card ${result.results[i]?.correct ? 'ok' : 'bad'}`} key={q.id}>
              <div class="q-text">
                {result.results[i]?.correct ? '⭕' : '❌'} {i + 1}. {q.q}
              </div>
              <div class="small">내 답: {result.answers[i] || '(빈칸)'}</div>
              {result.results[i]?.feedback && <div class="small">{result.results[i].feedback}</div>}
              {q.explanation && <div class="small muted">💡 {q.explanation}</div>}
            </div>
          ))}
          <button class="btn primary" onClick={onClose}>
            닫기
          </button>
        </div>
      ) : qs ? (
        <>
          {qs.map((q, i) => (
            <div class="q-card" key={q.id}>
              <div class="q-text">
                {i + 1}. {q.q}
              </div>
              {q.type === 'mc' ? (
                <div class="choice-list">
                  {q.choices.map((c) => (
                    <label class={`choice ${answers[i] === c ? 'on' : ''}`} key={c}>
                      <input type="radio" name={`q${i}`} checked={answers[i] === c} onChange={() => setAnswers((a) => Object.assign([...a], { [i]: c }))} /> {c}
                    </label>
                  ))}
                </div>
              ) : (
                <input value={answers[i] ?? ''} onInput={(e) => { const v = (e.target as HTMLInputElement).value; setAnswers((a) => Object.assign([...a], { [i]: v })); }} placeholder="답을 적어 줘요" />
              )}
            </div>
          ))}
          <button class="btn primary big" disabled={!!busy || qs.some((_, i) => !(answers[i] ?? '').trim())} onClick={submit}>
            채점하기
          </button>
        </>
      ) : null}
      {busy && (
        <div class="row">
          <Spinner /> {busy}
        </div>
      )}
      {err && <div class="alert err">{err}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- 질문하기

function useSeenAnswers(deviceId: string) {
  const key = `${LS}.qnaSeen.${deviceId}`;
  const [m, setM] = useState<Map<string, number>>(() => new Map(Object.entries(JSON.parse(localStorage.getItem(key) || '{}'))));
  return Object.assign(m, {
    mark(id: string, n: number) {
      if ((m.get(id) ?? 0) >= n) return;
      const next = new Map(m);
      next.set(id, n);
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(next)));
      setM(next);
    },
  });
}

const QNA_SUBJECTS = ['국어', '수학', '영어', '탐구', '한국사', '기타'];

function QnaTab({ ctx, questions, seen }: { ctx: Ctx2; questions: Question[]; seen: ReturnType<typeof useSeenAnswers> }) {
  const s = ctx.settings;
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    for (const q of questions) seen.mark(q.id, q.answers.length);
  }, [questions]);
  const send = async () => {
    if (!text.trim() && !photo) return setErr('질문을 적거나 사진을 찍어 줘요');
    setBusy(true);
    setErr('');
    const q: Question = { id: randomId(20), text: text.trim(), hasPhoto: !!photo, subject, createdAt: Date.now(), deviceId: ctx.conn.deviceId, answers: [], status: 'open', studentSeenAt: Date.now() };
    try {
      await ctx.db.saveQuestion(q, photo || undefined);
    } catch (e) {
      setBusy(false);
      return setErr('보내지 못했어요: ' + friendly(e));
    }
    void ntfySend(s, `❓ ${s.studentName} 질문${subject ? ` (${subject})` : ''}`, (q.text || '사진으로 질문했어요').slice(0, 300), 3, ['question']);
    setText('');
    setPhoto('');
    setBusy(false);
    ctx.toast(`보냈어요! ${s.managerName}이(가) 답하면 여기에 떠요.`);
    const key = ctx.secrets[s.provider === 'gemini' ? 'geminiApiKey' : 'claudeApiKey'];
    if (s.qnaAutoAi && key) {
      try {
        const ans = await draftAnswer(aiConfig(s, ctx.secrets), { question: q.text, subject, photo: photo || undefined });
        if (ans) await ctx.db.saveQuestion({ ...q, hasPhoto: !!photo, answers: [{ text: ans, at: Date.now(), by: 'ai' }], status: 'answered' });
      } catch {
        /* 형이 답해 줄 거라 조용히 넘어간다 */
      }
    }
  };
  return (
    <>
      <section class="card">
        <h3>❓ 새 질문</h3>
        <div class="seg wrap">
          {QNA_SUBJECTS.map((x) => (
            <button key={x} class={subject === x ? 'on' : ''} onClick={() => setSubject(subject === x ? '' : x)}>
              {x}
            </button>
          ))}
        </div>
        <textarea rows={4} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value.slice(0, 2000))} placeholder="모르는 걸 적어 줘요. 예) 3번 문제에서 왜 x=2가 되는지 모르겠어요" />
        {photo && <img class="photo-preview" src={jpegSrc(photo)} alt="질문 사진" />}
        <div class="row wrap">
          <label class="btn file-btn">
            {photo ? '사진 다시 찍기' : '📷 문제 사진 (선택)'}
            <input
              type="file"
              accept="image/*"
              capture="environment"
              hidden
              onChange={async (e) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                if (f) setPhoto(await photoToBase64(f).catch(() => ''));
              }}
            />
          </label>
          {photo && (
            <button class="btn ghost" onClick={() => setPhoto('')}>
              사진 빼기
            </button>
          )}
          <span class="grow" />
          <button class="btn primary" disabled={busy} onClick={send}>
            보내기
          </button>
        </div>
        {busy && <Spinner />}
        {err && <div class="alert err">{err}</div>}
      </section>
      {questions.length > 0 && <h3 class="page-title">내 질문</h3>}
      {questions.map((q) => (
        <section class="card question" key={q.id}>
          <div class="row wrap">
            <span class={`chip ${q.status === 'closed' ? '' : q.answers.length ? 'ok' : 'warn'}`}>{q.status === 'closed' ? '끝남' : q.answers.length ? '답 왔음' : '기다리는 중'}</span>
            {q.subject && <span class="chip info">{q.subject}</span>}
            {q.hasPhoto && <span>📷</span>}
            <span class="small muted">{new Date(q.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          <p class="q-text">{q.text || '(사진으로 질문)'}</p>
          <div class="answers">
            {q.answers.map((a, i) => (
              <div class={`answer ${a.by}`} key={i}>
                <div class="small muted">
                  {a.by === 'ai' ? '🤖 AI' : `👤 ${s.managerName}`} · {timeLabel(a.at)}
                </div>
                <div class="a-text">{a.text}</div>
              </div>
            ))}
          </div>
          {q.answers.length > 0 && q.answers.every((a) => a.by === 'ai') && <p class="small muted">AI 답은 틀릴 수도 있어요. 모르겠으면 {s.managerName}에게 다시 물어봐요.</p>}
          {q.status !== 'closed' && q.answers.length > 0 && (
            <button class="btn small" onClick={() => ctx.db.saveQuestion({ ...q, status: 'closed', studentSeenAt: Date.now() }).catch(() => {})}>
              👍 이해했어요 (끝내기)
            </button>
          )}
        </section>
      ))}
    </>
  );
}
