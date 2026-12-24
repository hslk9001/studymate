/**
 * 학생 웹앱 (아이폰·아이패드 사파리, 홈 화면에 추가해서 씀).
 * 과외용: 오늘 일정, 인증 사진(AI 1차 판정), 복습 퀴즈, 질문하기. 앱 감시·잠금은 없다.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { aiConfig, AiError, draftAnswer, generateQuiz, gradeShort, hasAiKey, judgePhoto, parseSchedulePhoto, setAiUsageListener, type ParsedSchedule } from '../ai';
import { bakedFirebase, deleteInvite, googleSignIn, myInvite, type Invite } from '../auth';
import { cleanCode, unwrapKey } from '../e2ee';
import { Loading, Modal, Spinner, Toasts } from '../components';
import { Icon } from '../icons';
import { isLoginReturn } from '../loginReturn';
import { Db, parsePairingCode, type LocalConfig } from '../db';
import { collectNotes, isRightAnswer, looseText, NOTE_DAYS, noteSubject, wrongOf, type WrongNote } from '../notebook';
import { pushSend, setPushSink } from '../notify';
import { rewardLabel, rewardProgress, streakMessage, todayStatus, usePastStreak, type RewardProgress, type StreakMsg } from '../outcomes';
import { applySubjectDefaults, photoHint, quizByDefault, subClass, subjectGroup } from '../subjects';
import {
  defaultSettings,
  qnaAutoAiNow,
  emptyCommand,
  emptyQuiz,
  type Kind,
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
import { useUnsaved, leaveOk } from '../unsaved';
import { addDays, agoLabel, bigDate, dateKey, ddayLabel, josa, jpegSrc, koError, minuteOfDay, normalizeEnd, normalizeTime, pad2, randomId, remember, safeJson, sortItems, timeInput, timeLabel, toMinutes, upcomingExams } from '../util';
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
  const c = safeJson<Conn | null>(localStorage.getItem(LS), null);
  return c && c.cfg?.fid && c.deviceId ? c : null;
};
/** 끊을 때는 풀다 만 문제 같은 것까지 다 지운다: 같은 기기를 다른 학생이 쓸 수 있다 */
const saveConn = (c: Conn | null) => {
  if (c) return localStorage.setItem(LS, JSON.stringify(c));
  for (const k of Object.keys(localStorage)) if (k.startsWith(LS)) localStorage.removeItem(k);
};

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

const friendly = (e: unknown) => (e instanceof AiError ? e.message : koError(e));

/** 끊긴 채 저장을 기다리면 창이 멈춘 것처럼 보인다 */
const OFFLINE = '인터넷이 끊겨 있어요. 연결된 다음 다시 눌러 주세요.';

/** 고른 사진을 꺼내고 칸을 비운다 (같은 사진을 다시 골라도 불리게) */
const takeFile = (e: Event) => {
  const box = e.target as HTMLInputElement;
  const f = box.files?.[0];
  box.value = '';
  return f;
};

// ---------------------------------------------------------------- 시작

export function StudentApp() {
  const [conn, setConn] = useState<Conn | null>(() => {
    // 선생님이 보낸 링크: …/student/#c=SM1.xxx
    const m = /[#&]c=(SM1\.[A-Za-z0-9_-]+)/.exec(location.hash);
    const p = m ? parsePairingCode(m[1]) : null;
    if (p) {
      history.replaceState(null, '', location.pathname + location.search);
      const old = loadConn();
      // 남이 보낸 링크를 눌렀다가 모르는 사람의 공간으로 바뀌지 않게
      if (old && old.cfg.fid !== p.fid && !confirm('이 기기는 이미 다른 선생님과 연결돼 있어요. 이 링크로 바꿀까요?\n\n아는 선생님이 보낸 링크일 때만 바꾸세요. 바꾸면 그 선생님이 내 일정, 인증 사진, 질문을 볼 수 있어요.')) return old;
      if (old?.cfg.fid !== p.fid) saveConn(null);
      const c: Conn = { cfg: { projectId: p.projectId, apiKey: p.apiKey, fid: p.fid, key: p.key }, deviceId: old?.cfg.fid === p.fid ? old.deviceId : randomId(16), name: p.name ?? '', at: Date.now() };
      saveConn(c);
      return c;
    }
    return loadConn();
  });
  const [why, setWhy] = useState('');
  const disconnect = (reason = '') => {
    saveConn(null);
    setConn(null);
    setWhy(reason);
  };
  if (!conn) return <Connect why={why} onDone={(c) => (saveConn(c), setConn(c))} />;
  return <Main key={conn.cfg.fid + conn.deviceId} conn={conn} disconnect={disconnect} />;
}

function Connect({ why, onDone }: { why: string; onDone: (c: Conn) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [locked, setLocked] = useState<Invite | null>(null); // 초대 번호를 넣어야 열리는 초대
  const [num, setNum] = useState('');
  const fb = bakedFirebase();
  const byCode = () => {
    const p = parsePairingCode(code);
    if (!p) return setErr('연결 코드가 올바르지 않아요. SM1. 으로 시작하는 코드를 그대로 붙여 넣어 주세요.');
    onDone({ cfg: { projectId: p.projectId, apiKey: p.apiKey, fid: p.fid, key: p.key }, deviceId: randomId(16), name: p.name ?? '', at: Date.now() });
  };
  const byGoogle = async () => {
    if (!fb) return;
    setBusy(true);
    setErr('');
    try {
      const user = await googleSignIn(fb);
      const inv = await myInvite(fb, user);
      if (!inv) {
        setErr(`${user.email ?? '이 계정'} 으로 온 초대가 없어요. 선생님에게 매니저 앱 → 사람 관리에서 이 메일을 등록해 달라고 해 주세요.`);
        return;
      }
      // 누구나 남의 메일로 초대를 만들 수 있으니, 아는 선생님인지 학생이 확인한다
      if (!confirm(`「${inv.managerName}」${inv.from ? ` (${inv.from})` : ''} 의 초대예요. 아는 선생님이 맞나요?\n\n연결하면 이 선생님이 내 일정, 인증 사진, 질문을 볼 수 있어요.`)) {
        // 남겨 두면 진짜 선생님이 초대를 보낼 수 없다
        if (confirm('모르는 사람의 초대면 지울까요?\n\n지우면 아는 선생님이 다시 초대할 수 있어요.')) await deleteInvite(fb, user.email!);
        return;
      }
      if (inv.wk) return setLocked(inv);
      onDone({ cfg: { projectId: fb.projectId, apiKey: fb.apiKey, fid: inv.fid }, deviceId: randomId(16), name: inv.name, at: Date.now() });
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  };
  const byNumber = async () => {
    if (!fb || !locked?.wk || !locked.to) return;
    setBusy(true);
    setErr('');
    try {
      const key = await unwrapKey(locked.wk, cleanCode(num));
      if (!key) return setErr('초대 번호가 맞지 않아요. 선생님에게 받은 가장 최근 번호인지 확인해 주세요.');
      onDone({ cfg: { projectId: fb.projectId, apiKey: fb.apiKey, fid: locked.to, key }, deviceId: randomId(16), name: locked.name, at: Date.now() });
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  };
  // 로그인 페이지에서 돌아왔으면 버튼을 또 누르지 않아도 이어 간다
  useEffect(() => {
    if (isLoginReturn(location.hash)) void byGoogle();
  }, []);
  return (
    <main class="center-page">
      <div class="card setup">
        <h1>스터디메이트</h1>
        {why && <div class="alert warn">{why}</div>}
        <p class="muted">선생님의 관리 앱과 연결해요. 연결하면 오늘 일정, 인증 사진, 복습 문제, 질문하기를 쓸 수 있어요.</p>
        {locked && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void byNumber();
            }}
          >
            <label class="label" for="invite-num">
              초대 번호
            </label>
            <input id="invite-num" value={num} onInput={(e) => setNum((e.target as HTMLInputElement).value)} placeholder="ABCDE-FGH23" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck={false} />
            <p class="small muted">「{locked.managerName}」 선생님에게 받은 10글자예요. 이 번호가 있어야 암호로 잠근 기록이 열려요.</p>
            <button class="btn primary block" disabled={busy || cleanCode(num).length !== 10}>
              연결하기
            </button>
            <hr />
          </form>
        )}
        {fb && !locked && (
          <>
            <button class="btn primary big" disabled={busy} onClick={byGoogle}>
              구글로 로그인
            </button>
            <p class="small muted">선생님이 내 구글 메일을 등록해 뒀다면 로그인만 하면 돼요.</p>
            <hr />
          </>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            byCode();
          }}
        >
          <label class="label" for="pair-code">
            연결 코드
          </label>
          <input id="pair-code" value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value.trim())} placeholder="SM1.…" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck={false} />
          <button class="btn block" disabled={!code || busy}>
            연결하기
          </button>
        </form>
        <p class="small muted">
          보통은 선생님이 보내 준 링크나 QR 코드를 열면 바로 연결돼요. 연결한 뒤 사파리 공유 버튼 → 「홈 화면에 추가」를 하면 앱처럼 쓸 수 있어요.
        </p>
        {busy && <Spinner />}
        {err && <div class="alert err">{err}</div>}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------- 연결된 뒤

function Main({ conn, disconnect }: { conn: Conn; disconnect: (why?: string) => void }) {
  const db = useMemo(() => new Db(conn.cfg, true), [conn.cfg.fid]);
  useEffect(() => () => void db.close(), [db]);
  setPushSink((t, m, p) => db.notify(t, m, p));
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    const vis = () => document.visibilityState === 'visible' && setNow(Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => (clearInterval(t), document.removeEventListener('visibilitychange', vis));
  }, []);
  const date = dateKey(now);
  const nowMin = minuteOfDay(now);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsExist, setSettingsExist] = useState(true);
  const [secrets, setSecrets] = useState<Secrets>({ claudeApiKey: '', geminiApiKey: '' });
  const [cmd, setCmd] = useState<Command>(emptyCommand());
  const [sched, setSched] = useState<Schedule | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [err, setErr] = useState('');
  const [blocked, setBlocked] = useState('');
  // 막힌 동안 끊긴 사진·질문 듣기는 풀려도 다시 이어지지 않는다
  const wasBlocked = useRef(false);
  useEffect(() => {
    if (blocked) wasBlocked.current = true;
    else if (wasBlocked.current) location.reload();
  }, [blocked]);
  useEffect(() => {
    const u = [
      db.watchSettings(
        (s, ex) => (setSettings(s), setSettingsExist(ex)),
        (e) => setErr(friendly(e)),
      ),
      db.watchSecrets(setSecrets),
      db.watchCommand(setCmd),
      db.watchBlocked(setBlocked),
      db.watchQuestions(setQuestions, 40),
    ];
    return () => u.forEach((f) => f());
  }, [db]);
  // AI를 부를 때마다 쓴 토큰을 남긴다 (선생님이 이번 달 비용을 볼 수 있게)
  useEffect(() => {
    setAiUsageListener((u) => void db.addUsage(u, conn.deviceId, 'web').catch(() => {}));
    return () => setAiUsageListener(null);
  }, [db, conn.deviceId]);
  useEffect(() => {
    const u = [db.watchSchedule(date, setSched), db.watchSubmissions(date, setSubs)];
    return () => u.forEach((f) => f());
  }, [db, date]);

  // 지난 날의 표시(알림을 본 일정, 풀다 만 문제)는 지운다
  useEffect(() => {
    for (const k of Object.keys(localStorage)) {
      const d = k.startsWith(LS) && /\.(?:noticed|quiz|planPush)\.(\d{4}-\d{2}-\d{2})/.exec(k)?.[1];
      if (d && d < addDays(date, -1)) localStorage.removeItem(k);
    }
  }, [date]);

  const [toasts, setToasts] = useState<{ id: number; msg: string; err: boolean }[]>([]);
  const toast = (msg: string, err = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.filter((x) => x.msg !== msg).slice(-1), { id, msg, err }]); // 화면을 가리지 않게 최대 2개, 같은 말은 한 번만
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), err ? 6000 : 4000);
  };

  // 선생님이 매니저에서 이 기기 연결을 끊었다 (운영자가 막은 것이면 아래 안내 화면을 보여 준다)
  useEffect(() => {
    if (blocked && blocked !== 'removed') return;
    if (cmd.revoked?.includes(conn.deviceId)) {
      void db.addEvent('unpaired', `${deviceName()} 연결이 끊겼어요`, {}, conn.deviceId).catch(() => {});
      disconnect('선생님이 이 기기의 연결을 끊었어요. 다시 쓰려면 선생님에게 새 연결 코드를 받아 주세요.');
    }
  }, [cmd.revoked, blocked]);

  const s = settings ?? defaultSettings();
  const items = (sched?.items ?? []).filter((it) => !isNaN(toMinutes(it.start)) && !isNaN(toMinutes(it.end))).sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  const views = items.map((it) => itemView(it, date, subs, cmd, nowMin));
  const pastStreakN = usePastStreak(db, date, cmd);
  const tStatus = todayStatus(views.filter((v) => v.item.requirePhoto || isQuizBlock(v.item)).map((v) => v.state));
  const streak = pastStreakN === null ? null : streakMessage(pastStreakN, tStatus);
  const reward = pastStreakN === null ? null : rewardProgress(s.reward, pastStreakN, tStatus);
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
    if (!localStorage.getItem(`${LS}.started.${conn.deviceId}`) && remember(`${LS}.started.${conn.deviceId}`, '1')) {
      db.addEvent('app_started', `${josa(deviceName(), '이', '가')} 연결됐어요`, {}, conn.deviceId).catch(() => {});
      pushSend(s, `📱 ${s.studentName}: 새 기기가 연결됐어요`, `${deviceName()} (학생 웹앱). 모르는 기기면 설정 → 기기 → 「연결 코드 새로 만들기」를 눌러 주세요.`, 3);
    }
  });

  // 앱이 열려 있는 동안 일정 시작·끝을 알려 준다 (아이폰은 앱이 닫혀 있으면 알림을 못 받는다)
  useEffect(() => {
    const seenKey = `${LS}.noticed.${date}`;
    const seen = new Set<string>(safeJson<string[]>(localStorage.getItem(seenKey), []));
    const add = (k: string, text: string) => {
      if (seen.has(k)) return;
      seen.add(k);
      toast(text);
    };
    for (const v of views) {
      const st = toMinutes(v.item.start);
      const en = toMinutes(v.item.end);
      if (nowMin >= st && nowMin < st + 3) add(`${v.item.id}s`, `${v.item.title} 시작 (~${v.item.end})`);
      if (nowMin >= en && nowMin < en + 3 && v.action) add(`${v.item.id}e`, `${v.item.title} 끝! ${v.action === 'quiz' ? '복습 문제를 풀어요' : '인증 사진을 찍어요'}`);
    }
    remember(seenKey, JSON.stringify([...seen]));
  }, [date, nowMin, views.length]);

  const [tab, setTab] = useState<StudentTab>('today');
  const go = (t: StudentTab) => {
    if (t !== tab && !leaveOk()) return;
    setTab(t);
    window.scrollTo(0, 0);
  };
  const [photoFor, setPhotoFor] = useState<ItemView | null>(null);
  const [quizFor, setQuizFor] = useState<ItemView | null>(null);
  // 창을 연 뒤에 낸 사진까지 세도록 (다시 찍은 횟수, 문제를 낼 때 쓸 사진)
  const live = (v: ItemView) => views.find((x) => x.item.id === v.item.id) ?? v;
  const seenAnswers = useSeenAnswers(conn.deviceId);
  const unread = questions.filter((q) => q.answers.length > (seenAnswers.get(q.id) ?? 0)).length;

  if (blocked) {
    return (
      <main class="center-page">
        <div class="card">
          <h2>{blocked === 'removed' ? '연결이 끝났어요' : '이용이 중지됐어요'}</h2>
          <p class="muted">
            {blocked === 'removed' ? '선생님이 이 공간을 지웠거나 연결 코드를 새로 만들었어요. 다시 쓰려면 새 연결 코드를 받아 주세요.' : '운영자가 이 공간의 이용을 중지했어요. 자세한 것은 선생님에게 물어봐 주세요.'}
          </p>
          <button class="btn" onClick={() => disconnect()}>
            연결 끊기
          </button>
        </div>
      </main>
    );
  }
  if (!settings) {
    if (!err) return <Loading />;
    return (
      <main class="center-page">
        <div class="card">
          <h2>불러오지 못했어요</h2>
          <p class="muted">{err}</p>
          <div class="row wrap">
            <button class="btn primary" onClick={() => location.reload()}>
              다시 시도
            </button>
            <button class="btn ghost" onClick={() => confirm('이 기기 연결을 끊을까요? 다시 쓰려면 연결 코드가 필요해요.') && disconnect()}>
              연결 끊기
            </button>
          </div>
        </div>
      </main>
    );
  }
  const ctx: Ctx2 = { db, conn, settings: s, secrets, date, views, subs, toast };
  return (
    <div class="shell student">
      <header class="topbar">
        <div class="brand">
          <span class="logo">
            <Icon name="mark" size={20} />
          </span>{' '}
          {s.studentName || conn.name || '스터디메이트'}
        </div>
        <span class="status-pill clock">{timeLabel(now)}</span>
      </header>
      <main class="content">
        {!settingsExist && <div class="alert warn">선생님 앱에서 아직 첫 설정을 안 끝냈어요.</div>}
        {err && <div class="alert err">{err}</div>}
        {tab === 'today' && (
          <Today ctx={ctx} current={current ?? null} streak={streak} reward={reward} note={sched?.note ?? ''} noteMine={sched?.source === 'student'} onPhoto={setPhotoFor} onQuiz={setQuizFor} onDisconnect={() => confirm('이 기기 연결을 끊을까요? 다시 쓰려면 연결 코드가 필요해요.') && disconnect()} />
        )}
        {tab === 'plan' && <PlanTab ctx={ctx} />}
        {tab === 'notes' && <NotebookTab ctx={ctx} />}
        {tab === 'qna' && <QnaTab ctx={ctx} questions={questions} seen={seenAnswers} />}
      </main>
      <nav class="tabbar" aria-label="메뉴">
        {TABS.map(([t, icon, label]) => (
          <button key={t} class={`tab ${tab === t ? 'active' : ''}`} aria-current={tab === t ? 'page' : undefined} onClick={() => go(t)}>
            <span class="tab-icon">
              <Icon name={icon} size={22} />
              {t === 'qna' && unread > 0 && (
                <span class="badge" aria-label={`새 답 ${unread}개`}>
                  {unread}
                </span>
              )}
            </span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
      {photoFor && <PhotoFlow ctx={ctx} view={live(photoFor)} onClose={() => setPhotoFor(null)} onQuiz={() => (setPhotoFor(null), setQuizFor(photoFor))} />}
      {quizFor && <QuizFlow ctx={ctx} view={live(quizFor)} onClose={() => setQuizFor(null)} />}
      <Toasts list={toasts} />
    </div>
  );
}

type StudentTab = 'today' | 'plan' | 'notes' | 'qna';
const TABS = [
  ['today', 'home', '오늘'],
  ['plan', 'calendar', '일정'],
  ['notes', 'book', '오답 노트'],
  ['qna', 'help', '질문하기'],
] as const;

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

const STATE_CLS: Record<string, string> = { done: 'ok', active: 'info', awaiting: 'warn', quiz: 'warn', rejected: 'bad', escalated: 'warn', exempt: '', upcoming: '', free: '' };

function Today({
  ctx,
  current,
  streak,
  reward,
  note,
  noteMine,
  onPhoto,
  onQuiz,
  onDisconnect,
}: {
  ctx: Ctx2;
  current: ItemView | null;
  streak: StreakMsg | null;
  /** 🎁 보상 목표 진행 (선생님이 정해 두었을 때만) */
  reward: RewardProgress | null;
  /** 오늘 일과표의 메모 (선생님이 일정 편집에서 쓴 것, 또는 종이 일과표에서 읽은 것) */
  note: string;
  noteMine: boolean;
  onPhoto: (v: ItemView) => void;
  onQuiz: (v: ItemView) => void;
  onDisconnect: () => void;
}) {
  const { views, settings: s } = ctx;
  const todo = views.filter((v) => v !== current && v.action && ['awaiting', 'quiz', 'rejected', 'escalated'].includes(v.state));
  const act = (v: ItemView, big = false) =>
    v.action && (
      <button class={`btn ${big ? 'accent big' : 'primary small'}`} onClick={() => (v.action === 'quiz' ? onQuiz(v) : onPhoto(v))}>
        {v.action === 'quiz' ? '복습 문제 풀기' : v.action === 'retake' ? '다시 찍기' : '인증 사진 찍기'}
      </button>
    );
  const exams = upcomingExams(s.exams, ctx.date).slice(0, 3);
  const big = bigDate(ctx.date);
  return (
    <>
      <h2 class="page-title today-title">
        {big.ymd}
        <small>{big.dow}</small>
      </h2>
      {exams.length > 0 && (
        <div class="exam-strip">
          {exams.map((e) => (
            <div class={`exam-pill ${e.left <= 7 ? 'soon' : ''}`} key={e.id}>
              <b>{ddayLabel(e.left)}</b> {e.name}
            </div>
          ))}
        </div>
      )}
      {note.trim() && (
        <div class="memo-card">
          <div>
            <div class="memo-label">{noteMine ? '일과표 메모' : `${s.managerName}의 메모`}</div>
            <div class="memo-text">{note.trim()}</div>
          </div>
        </div>
      )}
      {streak && <div class={`streak ${streak.tone}`}>{streak.text}</div>}
      {reward && (
        <div class={`reward-box ${reward.reached ? 'hit' : ''}`}>
          <div class="reward-top">
            <b>{rewardLabel(reward)}</b>
            {!reward.reached && (
              <span class="reward-count">
                {reward.have}/{reward.need}
              </span>
            )}
          </div>
          {reward.reached ? (
            <div class="small">{s.managerName}에게 말해요!</div>
          ) : (
            <div class="progress">
              <span style={{ width: `${Math.round((reward.have / reward.need) * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      {current && (
        <section class={`card now-card ${subClass(current.item)}`}>
          <span class="now-tag">지금</span>
          <div class="now-time">
            {current.item.start} – {current.item.end}
          </div>
          <h2>
            {current.item.title}
          </h2>
          <div class="now-meta">
            <span class={`chip ${STATE_CLS[current.state]}`}>{STATE_LABEL[current.state]}</span>
            <span class="muted">
              {[current.item.subject && current.item.subject !== '기타' ? current.item.subject : '', current.item.detail].filter(Boolean).join(' · ')}
            </span>
          </div>
          {current.item.requirePhoto && !isQuizBlock(current.item) && (
            <p class="small">끝나면 사진으로 인증해요. {photoHint(subjectGroup(current.item.subject, current.item.title))}</p>
          )}
          {current.lastFeedback && (
            <p class="small">
              <span class="ai-tag">AI</span> {current.lastFeedback}
            </p>
          )}
          {act(current, true)}
        </section>
      )}
      {todo.length > 0 && (
        <section class="card attention">
          <h3>아직 안 한 것</h3>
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
        <h3>오늘 일정</h3>
        {views.length === 0 && <p class="muted">오늘 일정이 아직 없어요. 아래 일정 탭에서 직접 넣거나 일과표 사진을 올려요.</p>}
        <div class="timeline">
          {views.map((v) => (
            <div class={`tl-row ${v === current ? 'now' : ''}`} key={v.item.id}>
              <div class="tl-time">
                {v.item.start}
                <br />
                <span class="muted">{v.item.end}</span>
              </div>
              <span class={`sub-bar ${subClass(v.item)}`} />
              <div class="tl-body">
                <div class="tl-title">{v.item.title}</div>
                <div class="tl-sub">
                  {[v.item.subject !== '기타' && v.item.subject, v.item.requirePhoto && !isQuizBlock(v.item) && '인증', needsQuiz(v.item) && '복습 문제'].filter(Boolean).join(' · ')}
                  {/* 상태는 제목 아래에: 오른쪽에 두면 좁은 폰에서 제목이 두 줄로 밀린다 */}
                  {v.state !== 'free' && v.state !== 'upcoming' && <span class={`chip ${STATE_CLS[v.state]}`}>{STATE_LABEL[v.state]}</span>}
                </div>
              </div>
              {v !== current && v.action && v.state === 'active' && act(v)}
            </div>
          ))}
        </div>
      </section>
      <p class="small muted center">
        아이폰·아이패드는 앱이 열려 있을 때만 일정 알림이 떠요. ·{' '}
        <button class="link" onClick={onDisconnect}>
          연결 끊기
        </button>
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
  useUnsaved(!!photo && !res);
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
    if (!navigator.onLine) return setErr(OFFLINE);
    setBusy('AI가 사진을 확인하는 중… (10~30초)');
    setErr('');
    const attempt = view.attempts + 1;
    const nowD = new Date();
    let ai: AiVerdict;
    try {
      ai = await judgePhoto(aiConfig(s, ctx.secrets, 'photo'), {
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
    if (status === 'submitted') pushSend(s, `✅ ${name}: ${item.title} 인증`, `AI ${ai.score}점 · ${ai.summary}`, 3);
    if (status === 'flagged') pushSend(s, `🤔 ${name}: ${item.title} 확인해 주세요`, ai.managerNote || ai.summary, 4);
    if (status === 'escalated') pushSend(s, `⚠️ ${name}: ${item.title} 재촬영 ${attempt}번째도 통과 못 함`, ai.managerNote || ai.summary, 4);
    setRes({ status, ai, attempt });
    setBusy('');
  };
  const passed = res && (res.status === 'submitted' || res.status === 'flagged');
  return (
    <Modal onClose={() => !busy && leaveOk() && onClose()}>
      <h2>인증 사진</h2>
      <p>
        <b>{item.title}</b>
        {item.subject && item.subject !== '기타' ? ` · ${item.subject}` : ''}
        {item.detail ? ` · ${item.detail}` : ''}
      </p>
      <p class="small muted">{photoHint(subjectGroup(item.subject, item.title))} {item.criteria || '페이지 번호나 날짜가 나오면 더 좋아요.'}</p>
      {res ? (
        <div class={`alert ${passed ? '' : 'warn'}`}>
          <b>{passed ? (res.status === 'flagged' ? `${josa(s.managerName, '이', '가')} 한 번 더 볼게요` : '인증 완료!') : res.status === 'escalated' ? `${josa(s.managerName, '이', '가')} 직접 확인해요` : '다시 찍어 주세요'}</b>
          <p>{res.ai.studentFeedback || res.ai.summary}</p>
          {res.status === 'ai_rejected' && <p class="small">다시 찍을 수 있는 횟수: {Math.max(0, s.maxRetakes - res.attempt + 1)}번</p>}
          <div class="row wrap">
            {passed && needsQuiz(item) && (
              <button class="btn primary" onClick={onQuiz}>
                복습 문제 풀기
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
          <label class={`btn ${photo ? '' : 'primary big'} file-btn ${busy ? 'disabled' : ''}`}>
            {photo ? '다시 찍기' : '사진 찍기'}
            <input type="file" accept="image/*" capture="environment" hidden disabled={!!busy} onChange={(e) => pick(takeFile(e))} />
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

const simpleShort = (q: QuizQuestion, a: string) => {
  const x = looseText(a);
  const y = looseText(q.answer);
  return x.length > 0 && (x === y || (y.length >= 2 && x.includes(y)));
};

function QuizFlow({ ctx, view, onClose }: { ctx: Ctx2; view: ItemView; onClose: () => void }) {
  const { item } = view;
  const s = ctx.settings;
  const cacheKey = `${LS}.quiz.${ctx.date}.${item.id}`;
  const [qs, setQs] = useState<QuizQuestion[] | null>(() => safeJson(localStorage.getItem(cacheKey), null));
  // 쓰던 답도 기억한다: 창을 닫거나 새로고침해도 이어서 푼다
  const [answers, setAnswers] = useState<string[]>(() => safeJson(localStorage.getItem(cacheKey + '.a'), []));
  const answer = (i: number, v: string) => {
    const next = Object.assign([...answers], { [i]: v });
    setAnswers(next);
    remember(cacheKey + '.a', JSON.stringify(next));
  };
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [result, setResult] = useState<QuizResult | null>(view.quizSub?.data.quiz ?? null);

  useEffect(() => {
    if (qs || result) return;
    let dead = false;
    (async () => {
      setBusy('복습 문제를 만드는 중… (10~30초)');
      setErr('');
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
          list = await generateQuiz(aiConfig(s, ctx.secrets, 'quiz'), { item: target, count, photos });
        }
        if (dead) return;
        remember(cacheKey, JSON.stringify(list));
        localStorage.removeItem(cacheKey + '.a');
        setAnswers([]);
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
  }, [tries]);

  const submit = async () => {
    if (!qs) return;
    if (!navigator.onLine) return setErr(OFFLINE);
    setErr('');
    setBusy('채점하는 중…');
    const results = qs.map((q, i) => {
      const correct = q.type === 'mc' && looseText(q.answer) === looseText(answers[i] ?? '');
      return { correct, feedback: q.type !== 'mc' ? '' : correct ? '정답!' : `정답은 「${q.answer}」` };
    });
    const shortIdx = qs.map((q, i) => (q.type === 'short' ? i : -1)).filter((i) => i >= 0);
    if (shortIdx.length) {
      let graded: { correct: boolean; feedback: string }[];
      try {
        graded = await gradeShort(aiConfig(s, ctx.secrets, 'quiz'), shortIdx.map((i) => ({ q: qs[i], answer: answers[i] ?? '' })));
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
    pushSend(s, `🧠 ${s.studentName}: ${item.title} 퀴즈 ${score}/${qs.length}`, wrong || '다 맞았어요!', score * 2 < qs.length ? 4 : 2);
    localStorage.removeItem(cacheKey);
    localStorage.removeItem(cacheKey + '.a');
    setResult(quiz);
    setBusy('');
  };

  const kindNote = quizByDefault(subjectGroup(item.subject, item.title)) ? '개념 페이지에서 나온 복습 문제예요.' : '';
  return (
    <Modal onClose={() => !busy && onClose()} wide>
      <h2>{item.title} 복습 문제</h2>
      {kindNote && <p class="small muted">{kindNote}</p>}
      {result ? (
        <div class="quiz-result">
          <h3>
            {result.score} / {result.total} 맞았어요 {result.score === result.total ? '🎉' : ''}
          </h3>
          {result.questions.map((q, i) => (
            <div class={`q-card ${result.results[i]?.correct ? 'ok' : 'bad'}`} key={q.id}>
              <div class="q-text">
                <Icon name={result.results[i]?.correct ? 'check' : 'x'} size={18} class={result.results[i]?.correct ? 'ok' : 'bad'} /> {i + 1}. {q.q}
              </div>
              <div class="small">내 답: {result.answers[i] || '(빈칸)'}</div>
              {result.results[i]?.feedback && <div class="small">{result.results[i].feedback}</div>}
              {q.explanation && (
                <div class="small muted">
                  <b>해설</b> {q.explanation}
                </div>
              )}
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
                      <input type="radio" name={`q${i}`} checked={answers[i] === c} onChange={() => answer(i, c)} /> {c}
                    </label>
                  ))}
                </div>
              ) : (
                <input value={answers[i] ?? ''} onInput={(e) => answer(i, (e.target as HTMLInputElement).value)} placeholder="답을 적어 줘요" aria-label={`${i + 1}번 답`} />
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
      {err && !qs && !busy && (
        <button class="btn primary" onClick={() => setTries(tries + 1)}>
          다시 시도
        </button>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- 질문하기

function useSeenAnswers(deviceId: string) {
  const key = `${LS}.qnaSeen.${deviceId}`;
  const [m, setM] = useState<Map<string, number>>(() => new Map(Object.entries(safeJson<Record<string, number>>(localStorage.getItem(key), {}))));
  return Object.assign(m, {
    mark(id: string, n: number) {
      if ((m.get(id) ?? 0) >= n) return;
      const next = new Map(m);
      next.set(id, n);
      remember(key, JSON.stringify(Object.fromEntries(next)));
      setM(next);
    },
  });
}

const QNA_SUBJECTS = ['국어', '수학', '영어', '탐구', '한국사', '기타'];

// ---------------------------------------------------------------- 오답 노트

function NotebookTab({ ctx }: { ctx: Ctx2 }) {
  const [st, setSt] = useState<{ loading: boolean; err: string; items: WrongNote[]; known: Set<string> }>({ loading: true, err: '', items: [], known: new Set() });
  const [subject, setSubject] = useState('');
  const [showKnown, setShowKnown] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    setSt((x) => ({ ...x, loading: true, err: '' }));
    const dates = Array.from({ length: NOTE_DAYS }, (_, i) => addDays(ctx.date, -i));
    Promise.all([ctx.db.readSubmissionsLite(dates), ctx.db.readKnownNotes()])
      .then(([subs, known]) => alive && setSt({ loading: false, err: '', items: collectNotes(subs.flatMap(wrongOf)), known }))
      .catch((e) => alive && setSt({ loading: false, err: friendly(e), items: [], known: new Set() }));
    return () => {
      alive = false;
    };
  }, [reload]);
  const mark = async (key: string, on: boolean) => {
    setSt((x) => {
      const known = new Set(x.known);
      if (on) known.add(key);
      else known.delete(key);
      return { ...x, known };
    });
    try {
      await ctx.db.markNote(key, on, ctx.conn.deviceId);
      if (on) ctx.toast('잘했어요! 알게 된 문제로 옮겼어요');
    } catch (e) {
      ctx.toast('저장하지 못했어요: ' + friendly(e), true);
    }
  };
  if (st.loading)
    return (
      <section class="card">
        <div class="center">
          <Spinner />
          <p class="muted">틀린 문제를 모으는 중…</p>
        </div>
      </section>
    );
  if (st.err)
    return (
      <section class="card">
        <div class="alert err">불러오지 못했어요. 인터넷을 확인하고 다시 해 봐요. ({st.err})</div>
        <button class="btn" onClick={() => setReload(reload + 1)}>
          다시 불러오기
        </button>
      </section>
    );
  const weeks = NOTE_DAYS / 7;
  if (st.items.length === 0)
    return (
      <section class="card note-empty">
        <div class="note-empty-icon">
          <Icon name="check" size={28} />
        </div>
        <h3>최근 {weeks}주 동안 틀린 퀴즈 문제가 없어요!</h3>
        <p class="muted">복습 퀴즈에서 틀린 문제가 생기면 여기 모여요. 다시 풀어 보고 「이제 알아요」를 누르면 돼요.</p>
      </section>
    );
  const left = st.items.filter((w) => !st.known.has(w.key)).length;
  const subjects = [...new Set(st.items.map(noteSubject))];
  const shown = st.items.filter((w) => (!subject || noteSubject(w) === subject) && (showKnown || !st.known.has(w.key)));
  const pct = Math.round(((st.items.length - left) / st.items.length) * 100);
  return (
    <>
      <section class="card note-head">
        <h3>오답 노트</h3>
        <p class={left === 0 ? 'ok-text' : 'muted'}>
          {left === 0 ? `🎉 틀린 문제 ${st.items.length}개를 모두 알게 됐어요!` : `최근 ${weeks}주 퀴즈에서 틀린 문제 ${st.items.length}개 · 아직 ${left}개 남았어요`}
        </p>
        <div class="progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div class="seg wrap small">
          <button class={!subject ? 'on' : ''} onClick={() => setSubject('')}>
            전체
          </button>
          {subjects.map((x) => (
            <button key={x} class={subject === x ? 'on' : ''} onClick={() => setSubject(subject === x ? '' : x)}>
              {x}
            </button>
          ))}
        </div>
        <label class="toggle">
          <input type="checkbox" checked={showKnown} onChange={(e) => setShowKnown((e.target as HTMLInputElement).checked)} />
          알게 된 문제도 보기
        </label>
      </section>
      {shown.length === 0 && <p class="muted center">이 조건에 맞는 문제가 없어요.</p>}
      {shown.map((w) => (
        <NoteCard key={w.key} w={w} known={st.known.has(w.key)} onKnown={(on) => mark(w.key, on)} />
      ))}
    </>
  );
}

function NoteCard({ w, known, onKnown }: { w: WrongNote; known: boolean; onKnown: (on: boolean) => void }) {
  const [pick, setPick] = useState('');
  const [revealed, setRevealed] = useState(false);
  const mc = w.q.type === 'mc' && w.q.choices.length > 0;
  const answered = revealed || !!pick;
  const why = w.q.explanation || w.feedback;
  const [, m, d] = w.date.split('-').map(Number);
  return (
    <section class={`card note-card ${known ? 'known' : ''}`}>
      <div class="note-meta">
        <span class="chip info">{noteSubject(w)}</span>
        <span class="small muted">
          {m}/{d} · {w.title}
        </span>
        {known && <span class="chip ok">알아요</span>}
      </div>
      <div class="note-q">{w.q.q}</div>
      {mc ? (
        <>
          <div class="choice-grid compact">
            {w.q.choices.map((c) => {
              const cls = !pick ? '' : isRightAnswer(w.q, c) ? 'right' : c === pick ? 'wrong' : 'dim';
              return (
                <button key={c} class={`choice ${cls}`} onClick={() => !pick && setPick(c)}>
                  {c}
                </button>
              );
            })}
          </div>
          {pick && <div class={`note-verdict ${isRightAnswer(w.q, pick) ? 'ok' : 'bad'}`}>{isRightAnswer(w.q, pick) ? '맞았어요!' : `아쉬워요. 정답은 「${w.q.answer}」`}</div>}
        </>
      ) : !revealed ? (
        <div class="row wrap">
          <span class="small muted">머릿속으로 답을 떠올려 본 다음 눌러요.</span>
          <button class="btn" onClick={() => setRevealed(true)}>
            정답 보기
          </button>
        </div>
      ) : (
        <div class="note-verdict ok">정답: {w.q.answer}</div>
      )}
      {answered && (
        <>
          <div class="small muted">지난번에 쓴 답: {w.given || '(빈칸)'}</div>
          {why && <div class="note-why">{why}</div>}
          <div class="row wrap">
            {known ? (
              <button class="btn ghost" onClick={() => onKnown(false)}>
                아직 헷갈려요
              </button>
            ) : (
              <button class="btn ok" onClick={() => onKnown(true)}>
                이제 알아요
              </button>
            )}
            {mc && (
              <button class="btn ghost" onClick={() => setPick('')}>
                다시 풀기
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function QnaTab({ ctx, questions, seen }: { ctx: Ctx2; questions: Question[]; seen: ReturnType<typeof useSeenAnswers> }) {
  const s = ctx.settings;
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useUnsaved(!!text.trim() || !!photo);
  useEffect(() => {
    for (const q of questions) {
      seen.mark(q.id, q.answers.length);
      // 선생님 화면에 「답을 봤어요」로 보인다 (태블릿과 같이)
      const last = q.answers[q.answers.length - 1];
      if (last && last.at > q.studentSeenAt) void ctx.db.updateQuestion(q.id, () => ({ studentSeenAt: Date.now() })).catch(() => {});
    }
  }, [questions]);
  const send = async () => {
    if (!text.trim() && !photo) return setErr('질문을 적거나 사진을 찍어 줘요');
    if (!navigator.onLine) return setErr(OFFLINE);
    setBusy(true);
    setErr('');
    const q: Question = { id: randomId(20), text: text.trim(), hasPhoto: !!photo, subject, createdAt: Date.now(), deviceId: ctx.conn.deviceId, answers: [], status: 'open', studentSeenAt: Date.now() };
    try {
      await ctx.db.saveQuestion(q, photo || undefined);
    } catch (e) {
      setBusy(false);
      return setErr('보내지 못했어요: ' + friendly(e));
    }
    pushSend(s, `❓ ${s.studentName} 질문${subject ? ` (${subject})` : ''}`, (q.text || '사진으로 질문했어요').slice(0, 300), 3);
    setText('');
    setPhoto('');
    setBusy(false);
    ctx.toast(`보냈어요! ${josa(s.managerName, '이', '가')} 답하면 여기에 떠요.`);
    if (qnaAutoAiNow(s) && hasAiKey(s, ctx.secrets, 'qna')) {
      try {
        const ans = await draftAnswer(aiConfig(s, ctx.secrets, 'qna'), { question: q.text, subject, photo: photo || undefined, guide: s });
        if (ans) {
          await ctx.db.answerQuestion(q.id, { text: ans, at: Date.now(), by: 'ai' });
          pushSend(s, `🤖 ${s.studentName} 질문에 AI가 답했어요`, ans.slice(0, 300), 2);
        }
      } catch {
        /* 선생님이 답해 줄 거라 조용히 넘어간다 */
      }
    }
  };
  return (
    <>
      <section class="card">
        <h3>새 질문</h3>
        <div class="seg wrap">
          {QNA_SUBJECTS.map((x) => (
            <button key={x} class={subject === x ? 'on' : ''} onClick={() => setSubject(subject === x ? '' : x)}>
              {x}
            </button>
          ))}
        </div>
        <textarea rows={4} aria-label="질문 내용" value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value.slice(0, 2000))} placeholder="모르는 걸 적어 줘요. 예) 3번 문제에서 왜 x=2가 되는지 모르겠어요" />
        {photo && <img class="photo-preview" src={jpegSrc(photo)} alt="질문 사진" />}
        <div class="row wrap">
          <label class="btn file-btn">
            {photo ? '사진 바꾸기' : '문제 사진 (선택)'}
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = takeFile(e);
                if (!f) return;
                setErr('');
                try {
                  setPhoto(await photoToBase64(f));
                } catch {
                  setErr('이 사진은 열 수 없어요. 다른 사진을 골라 주세요.');
                }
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
      {questions.length > 0 && <h3 class="list-title">내 질문</h3>}
      {questions.map((q) => (
        <section class="card question" key={q.id}>
          <div class="row wrap">
            <span class={`chip ${q.status === 'closed' ? '' : q.answers.length ? 'ok' : 'warn'}`}>{q.status === 'closed' ? '끝남' : q.answers.length ? '답 왔음' : '기다리는 중'}</span>
            {q.subject && <span class="chip info">{q.subject}</span>}
            {q.hasPhoto && <span class="mini-tag">사진</span>}
            <span class="small muted">{agoLabel(q.createdAt)}</span>
          </div>
          <p class="q-text">{q.text || '(사진으로 질문)'}</p>
          <div class="answers">
            {q.answers.map((a, i) => (
              <div class={`answer ${a.by}`} key={i}>
                <div class="small muted">
                  {a.by === 'ai' ? <span class="ai-tag">AI</span> : <b>{s.managerName}</b>} · {agoLabel(a.at)}
                </div>
                <div class="a-text">{a.text}</div>
              </div>
            ))}
          </div>
          {q.answers.length > 0 && q.answers.every((a) => a.by === 'ai') && <p class="small muted">AI 답은 틀릴 수도 있어요. 모르겠으면 {s.managerName}에게 다시 물어봐요.</p>}
          {q.status !== 'closed' && q.answers.length > 0 && (
            <button class="btn small" onClick={() => ctx.db.updateQuestion(q.id, () => ({ status: 'closed', studentSeenAt: Date.now() })).catch((e) => ctx.toast(friendly(e), true))}>
              이해했어요 (끝내기)
            </button>
          )}
        </section>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- 내 일정 (하루·일주일, 직접 고치기)

const PLAN_KINDS: [Kind, string][] = [
  ['study', '공부'],
  ['rest', '휴식'],
  ['meal', '식사'],
  ['sleep', '취침'],
  ['other', '기타'],
  ['sick', '아픔'],
];
const PLAN_SUBJECTS = ['국어', '수학', '영어', '과학', '사회', '한국사', '기타'];
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

const keyDate = (k: string) => new Date(`${k}T00:00:00`);
const shortDay = (k: string) => {
  const d = keyDate(k);
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAY[d.getDay()]})`;
};
function dayTag(k: string): string {
  const t = dateKey();
  if (k === t) return ' · 오늘';
  if (k === addDays(t, 1)) return ' · 내일';
  if (k === addDays(t, -1)) return ' · 어제';
  return '';
}
function weekOf(k: string): string[] {
  const back = (keyDate(k).getDay() + 6) % 7; // 월요일부터
  const mon = addDays(k, -back);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}
function planProblem(it: ScheduleItem): string {
  const st = toMinutes(it.start);
  const en = toMinutes(it.end);
  if (!it.title.trim()) return '할 일 이름을 적어 주세요';
  if (isNaN(st) || st > 24 * 60) return '시작 시간을 08:30 처럼 적어 주세요';
  if (isNaN(en) || en > 24 * 60) return '끝나는 시간을 10:00 처럼 적어 주세요';
  if (en <= st) return '끝나는 시간이 시작보다 늦어야 해요';
  return '';
}
function plusMin(hm: string, min: number): string {
  const t = toMinutes(hm);
  const v = Math.min(24 * 60, (isNaN(t) ? 9 * 60 : t) + min);
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
}

function PlanTab({ ctx }: { ctx: Ctx2 }) {
  const { db, settings: s } = ctx;
  const [week, setWeek] = useState(false);
  const [day, setDay] = useState(dateKey());
  const [data, setData] = useState<Record<string, Schedule | null>>({});
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState<ScheduleItem | null>(null);
  const [paper, setPaper] = useState(false);
  const days = week ? weekOf(day) : [day];
  const need = week ? days : [day, addDays(day, -1)]; // 하루 보기: 「전날 일정 가져오기」 용으로 전날도

  // 보고 있는 동안 선생님이 고친 것도 바로 반영한다. 예전 것을 들고 저장하면 선생님이 고친 일정이 사라진다
  useEffect(() => {
    setErr('');
    const offs = need.map((k) => db.watchSchedule(k, (v) => setData((d) => ({ ...d, [k]: v })), (e) => setErr('일정을 불러오지 못했어요: ' + friendly(e))));
    return () => offs.forEach((f) => f());
  }, [db, need.join(',')]);
  const latest = async (k: string) => (need.includes(k) && data[k] !== undefined ? data[k] : await db.readSchedule(k));

  const save = async (k: string, items: ScheduleItem[], change: string, extra: Partial<Schedule> = {}) => {
    let sch: Schedule;
    try {
      const prev = await latest(k);
      sch = {
        date: k,
        items: sortItems(items.map((it) => applySubjectDefaults(it, s.defaultQuizCount))),
        note: prev?.note ?? '',
        source: 'student',
        paperSubmissionId: prev?.paperSubmissionId ?? '',
        updatedAt: Date.now(),
        ...extra,
      };
      await db.saveSchedule(sch);
    } catch (e) {
      ctx.toast('저장하지 못했어요: ' + friendly(e), true);
      return false;
    }
    setData((d) => ({ ...d, [k]: sch }));
    ctx.toast('저장했어요');
    const label = shortDay(k);
    void db.addEvent('schedule_edited', `${label} 일정을 직접 바꿨어요: ${change}`, { date: k, count: String(sch.items.length) }, ctx.conn.deviceId).catch(() => {});
    // 연달아 고칠 때 알림이 쏟아지지 않게 같은 날짜는 10분에 한 번만
    const pk = `${LS}.planPush.${k}`;
    if (Date.now() - Number(localStorage.getItem(pk) || 0) > 10 * 60_000) {
      remember(pk, String(Date.now()));
      pushSend(s, `✏️ ${s.studentName}: ${label} 일정을 바꿨어요`, `${change} · 지금 ${sch.items.length}개. 관리 앱 일과표에서 볼 수 있어요.`, 2);
    }
    return true;
  };

  const items = data[day]?.items ?? [];
  const prevItems = data[addDays(day, -1)]?.items ?? [];
  const move = (n: number) => setDay(addDays(day, week ? n * 7 : n));

  return (
    <>
      <section class="card">
        <div class="row wrap">
          <div class="seg">
            <button class={!week ? 'on' : ''} onClick={() => setWeek(false)}>
              하루
            </button>
            <button class={week ? 'on' : ''} onClick={() => setWeek(true)}>
              일주일
            </button>
          </div>
          <span class="grow" />
          {/* 세 버튼은 한 묶음: 좁은 폰에서 「>」만 다음 줄로 떨어지지 않게 */}
          <div class="row plan-nav">
            <button class="btn ghost small" onClick={() => move(-1)} aria-label="이전">
              <Icon name="chevL" size={18} />
            </button>
            <button class="btn ghost small" onClick={() => setDay(dateKey())}>
              {week ? '이번 주' : '오늘'}
            </button>
            <button class="btn ghost small" onClick={() => move(1)} aria-label="다음">
              <Icon name="chevR" size={18} />
            </button>
          </div>
        </div>
        <h2 class="plan-title">{week ? `${shortDay(days[0])} ~ ${shortDay(days[6])}` : shortDay(day) + dayTag(day)}</h2>
        {err && <div class="alert err">{err}</div>}
      </section>

      {week ? (
        days.map((k) => {
          const its = data[k]?.items ?? [];
          return (
            <section class={`card plan-day ${k === dateKey() ? 'today' : ''}`} key={k} onClick={() => (setWeek(false), setDay(k), window.scrollTo(0, 0))}>
              <div class="row">
                <b class="grow">
                  {shortDay(k)}
                  {dayTag(k)}
                </b>
                {/* 누르면 카드의 onClick 이 불린다. 키보드로도 열 수 있게 버튼으로 둔다 */}
                <button class="row-edit" aria-label={`${shortDay(k)} ${its.length ? `${its.length}개` : ''} 열기`}>
                  {its.length ? `${its.length}개 ›` : data[k] === undefined ? '…' : '일정 없음 ›'}
                </button>
              </div>
              {its.map((it) => (
                <div class="plan-mini" key={it.id}>
                  <span class="muted">
                    {it.start}~{it.end}
                  </span>
                  <span class="grow">{it.title}</span>
                  {it.requirePhoto && !isQuizBlock(it) && <span class="mini-tag">인증</span>}
                  {needsQuiz(it) && <span class="mini-tag">퀴즈</span>}
                </div>
              ))}
            </section>
          );
        })
      ) : (
        <section class="card">
          {data[day] === undefined && !err && <Spinner />}
          {data[day] !== undefined && items.length === 0 && <p class="muted">이 날은 아직 일정이 없어요.</p>}
          <div class="timeline">
            {items.map((it) => (
              <div class="tl-row plan-row" key={it.id} onClick={() => setEditing(it)}>
                <div class="tl-time">
                  {it.start}
                  <br />
                  <span class="muted">{it.end}</span>
                </div>
                <span class={`sub-bar ${subClass(it)}`} />
                <div class="tl-body">
                  <div class="tl-title">{it.title}</div>
                  <div class="tl-sub">
                    {[it.subject !== '기타' && it.subject, it.detail, it.requirePhoto && !isQuizBlock(it) && '인증', needsQuiz(it) && '복습 문제'].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button class="row-edit" aria-label={`${it.title} 고치기`}>
                  고치기
                </button>
              </div>
            ))}
          </div>
          {items.length > 0 && <p class="small muted">{data[day]?.source === 'student' ? '내가 넣은 일정' : `${josa(s.managerName, '이', '가')} 넣은 일정`} · 눌러서 고치거나 지울 수 있어요</p>}
          <div class="row wrap">
            <button
              class="btn primary"
              disabled={data[day] === undefined}
              onClick={() => {
                const last = [...items].sort((a, b) => toMinutes(b.end) - toMinutes(a.end))[0];
                const start = last && toMinutes(last.end) < 23 * 60 ? last.end : '09:00';
                setEditing({ id: '', start, end: plusMin(start, 60), title: '', subject: '', detail: '', kind: 'study', requirePhoto: true, criteria: '', quiz: emptyQuiz() });
              }}
            >
              + 일정 추가
            </button>
            <button class="btn" onClick={() => setPaper(true)}>
              사진으로 올리기
            </button>
            {items.length === 0 && prevItems.length > 0 && (
              <button class="btn ghost" onClick={() => void save(day, prevItems.map((it) => ({ ...it, id: randomId(12) })), `전날 일정 ${prevItems.length}개를 가져왔어요`)}>
                전날 일정 가져오기
              </button>
            )}
          </div>
        </section>
      )}

      {editing && (
        <PlanEditor
          item={editing}
          onClose={() => setEditing(null)}
          onSave={async (it) => {
            const ok = editing.id
              ? await save(day, items.map((x) => (x.id === editing.id ? it : x)), `「${it.title}」 ${it.start}~${it.end} 로 고침`)
              : await save(day, [...items, { ...it, id: randomId(12) }], `「${it.title}」 ${it.start}~${it.end} 추가`);
            if (ok) setEditing(null);
          }}
          onDelete={
            editing.id
              ? async () => {
                  if (await save(day, items.filter((x) => x.id !== editing.id), `「${editing.title}」 ${editing.start}~${editing.end} 지움`)) setEditing(null);
                }
              : undefined
          }
        />
      )}
      {paper && (
        <PaperFlow
          ctx={ctx}
          initialDate={day}
          onClose={() => setPaper(false)}
          readExisting={latest}
          onApply={async (k, list, merge, parsed, photo) => {
            const ex = (await latest(k))?.items ?? [];
            const subId = randomId(20);
            const what = !ex.length ? `사진으로 일과표를 넣었어요 (${list.length}개)` : merge ? `사진으로 일정 ${list.length}개를 더했어요` : `사진으로 일과표를 새로 바꿨어요 (${list.length}개)`;
            const sub: Submission = {
              id: subId,
              date: dateKey(),
              itemId: '',
              type: 'schedule',
              status: 'approved',
              createdAt: Date.now(),
              data: { title: `종이 일과표 (${k})`, subject: '', attempt: 1, schedule: { items: list, applied: true, targetDate: k } },
              photo,
            };
            await db.saveSubmission(sub).catch(() => {});
            const ok = await save(k, merge ? [...ex, ...list] : list, what, { paperSubmissionId: subId, ...(parsed.note ? { note: parsed.note } : {}) });
            if (ok) {
              void db.addEvent('schedule_submitted', `종이 일과표 (${k}): ${what}`, {}, ctx.conn.deviceId).catch(() => {});
              setPaper(false);
              setWeek(false);
              setDay(k);
            }
            return ok;
          }}
        />
      )}
    </>
  );
}

function PlanEditor({ item, onClose, onSave, onDelete }: { item: ScheduleItem; onClose: () => void; onSave: (it: ScheduleItem) => Promise<void>; onDelete?: () => Promise<void> }) {
  const [start, setStart] = useState(item.start);
  const [end, setEnd] = useState(item.end);
  const [title, setTitle] = useState(item.title);
  const [subject, setSubject] = useState(item.subject);
  const [detail, setDetail] = useState(item.detail);
  const [kind, setKind] = useState<Kind>(PLAN_KINDS.some(([k]) => k === item.kind) ? item.kind : 'other');
  const [photo, setPhoto] = useState(item.requirePhoto);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false); // 두 번 눌러 일정이 두 개 생기지 않게
  const run = (f: () => Promise<void>) => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  const now = JSON.stringify([start, end, title, subject, detail, kind, photo]);
  const [first] = useState(now);
  useUnsaved(now !== first);
  const close = () => leaveOk() && onClose();
  const study = kind === 'study';
  const draft: ScheduleItem = {
    ...item,
    start: normalizeTime(start),
    end: normalizeEnd(end),
    title: title.trim() || (study ? subject.trim() : ''),
    subject: study ? subject.trim() : '',
    detail: detail.trim(),
    kind,
    requirePhoto: study && photo,
  };
  const problem = planProblem(draft);
  const g = subjectGroup(draft.subject, draft.title);
  return (
    <Modal onClose={close}>
      <h3>{item.id ? '일정 고치기' : '일정 추가'}</h3>
      <div class="plan-form">
        <div class="row plan-time-row">
          <label class="grow">
            시작
            <input type="time" value={start} onInput={(e) => setStart((e.target as HTMLInputElement).value)} />
          </label>
          <span>~</span>
          <label class="grow">
            끝
            <input type="time" value={timeInput(end)} onInput={(e) => setEnd((e.target as HTMLInputElement).value)} />
          </label>
        </div>
        <div class="seg wrap">
          {PLAN_KINDS.map(([k, label]) => (
            <button key={k} class={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
              {label}
            </button>
          ))}
        </div>
        {study && (
          <>
            <div class="seg wrap">
              {PLAN_SUBJECTS.map((x) => (
                <button key={x} class={subject === x ? 'on' : ''} onClick={() => setSubject(x)}>
                  {x}
                </button>
              ))}
            </div>
            <input value={subject} onInput={(e) => setSubject((e.target as HTMLInputElement).value)} placeholder="과목 (예: 통합과학, 수학)" />
          </>
        )}
        <input value={title} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} placeholder={study ? '할 일 (비우면 과목 이름)' : '할 일'} />
        <input value={detail} onInput={(e) => setDetail((e.target as HTMLInputElement).value)} placeholder="범위·교재 (선택)" />
        {study && (
          <label class="toggle">
            <input type="checkbox" checked={photo} onChange={(e) => setPhoto((e.target as HTMLInputElement).checked)} /> 끝나고 사진 인증
          </label>
        )}
        {study && photo && (
          <p class="small muted">
            {photoHint(g)}
            {!quizByDefault(g) && g !== 'other' ? ' (복습 문제는 탐구·한국사만 나와요)' : ''}
          </p>
        )}
        {problem && (title || subject) && <div class="small bad-text">{problem}</div>}
        <div class="row wrap plan-actions">
          {onDelete &&
            (sure ? (
              <button class="btn danger" disabled={busy} onClick={() => run(onDelete)}>
                정말 지우기
              </button>
            ) : (
              <button class="btn ghost" onClick={() => setSure(true)}>
                지우기
              </button>
            ))}
          <span class="grow" />
          <button class="btn ghost" onClick={close}>
            취소
          </button>
          <button class="btn primary" disabled={!!problem || busy} onClick={() => run(() => onSave(draft))}>
            저장
          </button>
        </div>
      </div>
    </Modal>
  );
}

function PaperFlow({
  ctx,
  initialDate,
  onClose,
  readExisting,
  onApply,
}: {
  ctx: Ctx2;
  initialDate: string;
  onClose: () => void;
  readExisting: (k: string) => Promise<Schedule | null>;
  onApply: (k: string, items: ScheduleItem[], merge: boolean, parsed: ParsedSchedule, photo: string) => Promise<boolean>;
}) {
  const s = ctx.settings;
  const today = dateKey();
  const [target, setTarget] = useState(initialDate < today ? today : initialDate);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [photo, setPhoto] = useState('');
  const [parsed, setParsed] = useState<ParsedSchedule | null>(null);
  const [keep, setKeep] = useState<boolean[]>([]);
  const [existing, setExisting] = useState(0);
  useUnsaved(!!parsed);
  const hasKey = hasAiKey(s, ctx.secrets, 'schedule');
  const choices = [...new Set([today, addDays(today, 1), target])];
  const read = async (f?: File) => {
    if (!f) return;
    setErr('');
    setBusy('AI가 일과표를 읽는 중… (20~40초)');
    try {
      const b64 = await photoToBase64(f);
      setPhoto(b64);
      const [p, ex] = await Promise.all([parseSchedulePhoto(aiConfig(s, ctx.secrets, 'schedule'), { jpegBase64: b64, date: target, quizCount: s.defaultQuizCount }), readExisting(target)]);
      setParsed(p);
      setKeep(p.items.map(() => true));
      setExisting(ex?.items.length ?? 0);
    } catch (e) {
      setErr('일과표를 읽지 못했어요: ' + friendly(e));
    } finally {
      setBusy('');
    }
  };
  const chosen = () => (parsed?.items ?? []).filter((_, i) => keep[i]);
  const apply = async (merge: boolean) => {
    if (!parsed) return;
    if (!navigator.onLine) return setErr(OFFLINE);
    setErr('');
    setBusy('저장하는 중…');
    try {
      if (!(await onApply(target, chosen(), merge, parsed, photo))) setBusy('');
    } catch (e) {
      setBusy('');
      setErr('저장하지 못했어요: ' + friendly(e));
    }
  };
  return (
    <Modal onClose={() => !busy && leaveOk() && onClose()}>
      <h3>일과표 사진 올리기</h3>
      {!hasKey && <div class="alert warn">AI 키가 아직 없어서 사진을 읽을 수 없어요. {s.managerName}에게 말하거나 「+ 일정 추가」로 직접 넣어요.</div>}
      {!parsed && (
        <>
          <p class="small muted">어느 날 일과표예요?</p>
          <div class="seg wrap">
            {choices.map((k) => (
              <button key={k} class={target === k ? 'on' : ''} onClick={() => setTarget(k)}>
                {shortDay(k)}
                {dayTag(k)}
              </button>
            ))}
          </div>
          <p class="small muted">종이 전체가 보이게, 글씨가 읽히게 찍어 주세요.</p>
          <label class={`btn primary big file-btn ${busy || !hasKey ? 'disabled' : ''}`}>
            일과표 사진 고르기
            <input type="file" accept="image/*" hidden disabled={!!busy || !hasKey} onChange={(e) => read(takeFile(e))} />
          </label>
        </>
      )}
      {busy && (
        <div class="center">
          <Spinner />
          <p class="muted">{busy}</p>
        </div>
      )}
      {parsed && !busy && (
        <>
          <p>
            <b>
              {shortDay(target)} 일과표 ({parsed.items.length}개)
            </b>{' '}
            <span class="small muted">맞는지 확인해 주세요. 틀린 건 체크를 빼요.</span>
          </p>
          <div class="choice-list">
            {parsed.items.map((it, i) => (
              <label class="choice" key={it.id}>
                <input type="checkbox" checked={keep[i]} onChange={(e) => setKeep((k) => k.map((v, j) => (j === i ? (e.target as HTMLInputElement).checked : v)))} />
                <span class="muted">
                  {it.start}~{it.end}
                </span>
                <span class="grow">
                  {it.title}
                  {it.requirePhoto && ' · 인증'}
                </span>
              </label>
            ))}
          </div>
          {parsed.uncertain.length > 0 && <div class="alert warn">AI가 잘 못 읽은 부분: {parsed.uncertain.join(' / ')}</div>}
          {existing > 0 && <div class="alert warn">이 날 일정이 이미 {existing}개 있어요. 새로 바꿀까요, 있던 일정에 더할까요?</div>}
          <div class="row wrap">
            <button class="btn ghost" onClick={() => (setParsed(null), setPhoto(''))}>
              다시 찍기
            </button>
            <span class="grow" />
            {existing > 0 && (
              <button class="btn" disabled={!keep.some(Boolean)} onClick={() => apply(true)}>
                있던 일정에 더하기
              </button>
            )}
            <button class="btn primary" disabled={!keep.some(Boolean)} onClick={() => apply(false)}>
              {existing > 0 ? '이걸로 바꾸기' : '이대로 넣기'}
            </button>
          </div>
        </>
      )}
      {err && <div class="alert err">{err}</div>}
    </Modal>
  );
}
