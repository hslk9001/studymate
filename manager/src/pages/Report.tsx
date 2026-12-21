import { useEffect, useMemo, useState } from 'preact/hooks';
import { useApp } from '../state';
import { aiConfig, hasAiKey, weeklyReview, type WeeklyReview } from '../ai';
import type { AppEvent, Command, Question, Schedule, ScheduleItem, Submission } from '../types';
import { addDays, dateKey, ddayLabel, randomId, sortItems, toMinutes, upcomingExams } from '../util';
import { wrongOf } from '../notebook';
import { outcomeOf, type ItemOutcome } from '../outcomes';
import { MonthView } from './Month';
import { Icon } from '../icons';

type Lite = Omit<Submission, 'photo'>;
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

/** 그 날이 들어 있는 주의 월요일 */
export function weekStart(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return addDays(key, dow === 0 ? -6 : 1 - dow);
}
function md(key: string): string {
  const [, m, d] = key.split('-').map(Number);
  return `${m}/${d}`;
}
function dowOf(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return DOW[new Date(y, m - 1, d).getDay()];
}
function msOf(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
export function fmtMin(min: number): string {
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}
function duration(it: ScheduleItem): number {
  return (toMinutes(it.end) - toMinutes(it.start) + 1440) % 1440;
}

export interface WeekData {
  dates: string[];
  schedules: (Schedule | null)[];
  subs: Lite[];
  events: AppEvent[];
  questions: Question[];
}

export function summarize(w: WeekData, cmd: Command | undefined, now = new Date()) {
  const days = w.dates.map((date, i) => {
    const items = sortItems(w.schedules[i]?.items ?? []);
    const outs = items.map((it) => ({ it, out: outcomeOf(date, it, w.subs, cmd, now) }));
    const count = (o: ItemOutcome) => outs.filter((x) => x.out === o).length;
    const study = items.filter((it) => it.kind === 'study' || it.kind === 'quiz');
    return {
      date,
      hasSchedule: items.length > 0,
      done: count('done'),
      exempt: count('exempt'),
      missed: count('missed'),
      later: count('later'),
      studyMin: study.reduce((n, it) => n + duration(it), 0),
      doneStudyMin: outs.filter((x) => x.out === 'done' && (x.it.kind === 'study' || x.it.kind === 'quiz')).reduce((n, x) => n + duration(x.it), 0),
      distractions: w.events.filter((e) => e.date === date && e.type === 'distraction').length,
      locks: w.events.filter((e) => e.date === date && e.type === 'lock').length,
      missedItems: outs.filter((x) => x.out === 'missed').map((x) => x.it),
    };
  });
  const subjects = new Map<string, { planned: number; done: number }>();
  w.dates.forEach((date, i) => {
    for (const it of w.schedules[i]?.items ?? []) {
      if (it.kind !== 'study' && it.kind !== 'quiz') continue;
      const key = it.subject?.trim() || '기타';
      const v = subjects.get(key) ?? { planned: 0, done: 0 };
      v.planned += duration(it);
      if (outcomeOf(date, it, w.subs, cmd, now) === 'done') v.done += duration(it);
      subjects.set(key, v);
    }
  });
  const quizzes = w.subs.filter((s) => s.type === 'quiz' && s.data.quiz);
  const wrong = quizzes
    .flatMap(wrongOf)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((w) => ({ key: w.key, date: w.date, title: w.title, subject: w.subject, q: w.q, answer: w.given, feedback: w.feedback }));
  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((n, d) => n + f(d), 0);
  const quizScore = quizzes.reduce((n, s) => n + (s.data.quiz?.score ?? 0), 0);
  const quizTotal = quizzes.reduce((n, s) => n + (s.data.quiz?.total ?? 0), 0);
  return {
    days,
    subjects: [...subjects.entries()].map(([subject, v]) => ({ subject, ...v })).sort((a, b) => b.planned - a.planned),
    done: sum((d) => d.done),
    exempt: sum((d) => d.exempt),
    missed: sum((d) => d.missed),
    studyMin: sum((d) => d.studyMin),
    doneStudyMin: sum((d) => d.doneStudyMin),
    distractions: sum((d) => d.distractions),
    locks: sum((d) => d.locks),
    quizCount: quizzes.length,
    quizScore,
    quizTotal,
    wrong,
    aiRejected: w.subs.filter((s) => s.type === 'photo' && s.status === 'ai_rejected').length,
    flagged: w.subs.filter((s) => s.type === 'photo' && s.status === 'flagged').length,
    questions: w.questions.length,
    aiAnswered: w.questions.filter((q) => q.answers.some((a) => a.by === 'ai')).length,
  };
}

export type WeekSummary = ReturnType<typeof summarize>;

/** 부모님(과외면 학부모님)께 카톡·문자로 보낼 한 주 요약: 숫자 + (있으면) AI 총평. 사진·질문 내용·앱 이름은 넣지 않는다 */
export function parentReport(o: {
  name: string;
  manager: string;
  start: string;
  end: string;
  r: WeekSummary;
  review: WeeklyReview | null;
  exams: { name: string; left: number }[];
}): string {
  const { r } = o;
  const due = r.done + r.missed;
  const L: string[] = [`[${o.name} 주간 리포트] ${md(o.start)}(${dowOf(o.start)}) ~ ${md(o.end)}(${dowOf(o.end)})`, ''];
  L.push(due ? `📸 공부 인증 ${r.done}/${due}개 (${Math.round((r.done / due) * 100)}%)${r.missed ? ` · 못 한 것 ${r.missed}개` : ''}` : '📸 이번 주는 인증할 일정이 없었어요');
  if (r.studyMin) L.push(`⏱️ 계획한 공부 ${fmtMin(r.studyMin)} · 인증된 공부 ${fmtMin(r.doneStudyMin)}`);
  const subj = r.subjects.filter((x) => x.planned > 0).slice(0, 5);
  if (subj.length) L.push(`📚 ${subj.map((x) => `${x.subject} ${fmtMin(x.planned)}`).join(' · ')}`);
  if (r.quizTotal) L.push(`🧠 복습 퀴즈 정답률 ${Math.round((r.quizScore / r.quizTotal) * 100)}% (${r.quizCount}번)`);
  if (r.questions) L.push(`❓ 모르는 것 질문 ${r.questions}개`);
  if (r.distractions) L.push(`🎮 공부 시간에 오락 시도 ${r.distractions}번${r.locks ? ` (잠김 ${r.locks}번)` : ''}`);
  if (o.exams.length) L.push(`🎯 ${o.exams.map((e) => `${e.name} ${ddayLabel(e.left)}`).join(' · ')}`);
  const rv = o.review;
  if (rv) {
    if (rv.summary.trim()) L.push('', rv.summary.trim());
    const sec = (title: string, xs: string[]) => {
      const ys = xs.map((x) => x.trim()).filter(Boolean);
      if (ys.length) L.push('', title, ...ys.map((x) => `- ${x}`));
    };
    sec('👍 잘한 점', rv.good);
    sec('🤔 아쉬운 점', rv.improve);
    sec('🗓️ 다음 주 계획', rv.next_week);
  }
  L.push('', `— ${o.manager}`);
  return L.join('\n');
}

function ParentShare({ text, tutee, withAi }: { text: string; tutee: boolean; withAi: boolean }) {
  const { toast } = useApp();
  const [val, setVal] = useState(text);
  useEffect(() => setVal(text), [text]);
  const who = tutee ? '학부모님' : '부모님';
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const copy = () =>
    navigator.clipboard?.writeText(val).then(
      () => toast('복사했어요. 카톡·문자에 붙여 넣으면 돼요'),
      () => toast('복사하지 못했어요. 글을 길게 눌러 복사해 주세요', 'err'),
    );
  const share = async () => {
    try {
      await navigator.share({ text: val });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') void copy();
    }
  };
  return (
    <section class="card parent-share">
      <div class="card-head">
        <h3>{who}께 보내기</h3>
        {val !== text && (
          <button class="btn ghost small" onClick={() => setVal(text)}>
            ↺ 처음대로
          </button>
        )}
      </div>
      <p class="muted small">
        이번 주 숫자{withAi ? '와 AI 총평' : ''}으로 카톡·문자에 붙일 글을 만들었어요. 보내기 전에 고쳐도 돼요. 사진·질문 내용·앱 이름은 들어가지 않아요.
        {!withAi && ' 위에서 AI 총평을 받으면 잘한 점·다음 주 계획도 같이 들어가요.'}
      </p>
      <textarea class="share-text" rows={Math.min(16, val.split('\n').length + 1)} value={val} aria-label={`${who}께 보낼 글`} onInput={(e) => setVal((e.target as HTMLTextAreaElement).value)} />
      <div class="row wrap">
        {canShare && (
          <button class="btn primary" onClick={share}>
            공유하기 (카톡·문자)
          </button>
        )}
        <button class={`btn ${canShare ? 'ghost' : 'primary'}`} onClick={copy}>
          복사
        </button>
      </div>
    </section>
  );
}

export function Report() {
  const { db, command, settings, global, hubSecrets, person, toast, go } = useApp();
  const [start, setStart] = useState(() => weekStart(dateKey()));
  const [data, setData] = useState<WeekData | null>(null);
  const [err, setErr] = useState('');
  const [review, setReview] = useState<WeeklyReview | null>(null);
  const [sentAt, setSentAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [known, setKnown] = useState<Set<string>>(new Set());
  const [view, setViewRaw] = useState<'week' | 'month'>(() => (localStorage.getItem('studymate.reportView') === 'month' ? 'month' : 'week'));
  const setView = (v: 'week' | 'month') => {
    setViewRaw(v);
    localStorage.setItem('studymate.reportView', v);
  };
  const thisWeek = weekStart(dateKey());
  const end = addDays(start, 6);

  useEffect(() => {
    let alive = true;
    setData(null);
    setErr('');
    setReview(null);
    setSentAt(0);
    const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    (async () => {
      try {
        const [schedules, subs, events, questions, saved, knownNotes] = await Promise.all([
          Promise.all(dates.map((d) => db.readSchedule(d))),
          db.readSubmissionsLite(dates),
          db.readEvents(dates),
          db.readQuestionsBetween(msOf(start), msOf(addDays(start, 7))),
          db.readJson<{ review: WeeklyReview | null; sentAt?: number }>(`reports/${start}`, { review: null }),
          db.readKnownNotes().catch(() => new Set<string>()),
        ]);
        if (!alive) return;
        setData({ dates, schedules, subs, events, questions });
        setKnown(knownNotes);
        setReview(saved.review);
        setSentAt(saved.sentAt ?? 0);
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [db, start]);

  const r = useMemo(() => (data ? summarize(data, command) : null), [data, command]);
  const due = r ? r.done + r.missed : 0;
  const rate = due ? Math.round((r!.done / due) * 100) : 0;
  const quizPct = r && r.quizTotal ? Math.round((r.quizScore / r.quizTotal) * 100) : 0;
  const maxSubject = r ? Math.max(1, ...r.subjects.map((s) => s.planned)) : 1;
  const canAi = hasAiKey(global, hubSecrets, 'report');
  const shareText = useMemo(
    () =>
      r
        ? parentReport({
            name: person.name,
            manager: settings.managerName || '선생님',
            start,
            end,
            r,
            review,
            exams: upcomingExams(settings.exams).slice(0, 2),
          })
        : '',
    [r, review, person.name, settings.managerName, settings.exams, start, end],
  );

  async function makeReview() {
    if (!r) return;
    setBusy(true);
    try {
      const payload = {
        week: `${start} ~ ${end}`,
        days: r.days.map((d) => ({
          date: d.date,
          dow: dowOf(d.date),
          hasSchedule: d.hasSchedule,
          verified: d.done,
          missed: d.missed,
          exempt: d.exempt,
          notYet: d.later,
          plannedStudyMin: d.studyMin,
          verifiedStudyMin: d.doneStudyMin,
          distractions: d.distractions,
          locks: d.locks,
          missedTitles: d.missedItems.map((it) => it.title),
        })),
        subjects: r.subjects,
        quiz: { count: r.quizCount, correct: r.quizScore, total: r.quizTotal, wrongQuestions: r.wrong.slice(0, 8).map((w) => `${w.subject || w.title}: ${w.q.q}`) },
        photo: { aiRejected: r.aiRejected, flaggedSuspicious: r.flagged },
        questionsAsked: r.questions,
        wrongReviewedAndKnown: r.wrong.filter((w) => known.has(w.key)).length,
        upcomingExams: upcomingExams(settings.exams, addDays(start, 7)).map((e) => ({ name: e.name, date: e.date, daysLeftFromNextMonday: e.left })),
      };
      const out = await weeklyReview(aiConfig(global, hubSecrets, 'report'), { studentName: person.name, managerName: settings.managerName || '선생님', report: payload });
      setReview(out);
      setSentAt(0);
      await db.writeJson(`reports/${start}`, { review: out, at: Date.now() }).catch(() => {});
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  /** 학생 질문함에 「주간 리포트」 글로 보낸다 → 학생 앱·웹의 ❓ 에 새 답으로 떠요 */
  async function sendToStudent(message: string) {
    if (!r) return;
    setBusy(true);
    try {
      const now = Date.now();
      const lines = [
        message.trim(),
        '',
        `인증 ${r.done}/${due}개${due ? ` (${rate}%)` : ''} · 공부 계획 ${fmtMin(r.studyMin)}${r.quizTotal ? ` · 퀴즈 ${quizPct}%` : ''}${r.distractions ? ` · 오락 시도 ${r.distractions}번` : ''}`,
      ];
      await db.saveQuestion({
        id: randomId(12),
        text: `${md(start)}~${md(end)} 주간 리포트`,
        hasPhoto: false,
        subject: '기타',
        createdAt: now,
        deviceId: 'manager',
        answers: [{ text: lines.join('\n'), at: now, by: 'manager' }],
        status: 'answered',
        studentSeenAt: 0,
      });
      await db.writeJson(`reports/${start}`, { review, at: now, sentAt: now });
      setSentAt(now);
      toast(`${person.name}에게 보냈어요 (질문함에 떠요)`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  const seg = (
    <div class="seg report-seg" role="tablist" aria-label="리포트 보기">
      <button role="tab" aria-selected={view === 'week'} class={view === 'week' ? 'on' : ''} onClick={() => setView('week')}>
        주간
      </button>
      <button role="tab" aria-selected={view === 'month'} class={view === 'month' ? 'on' : ''} onClick={() => setView('month')}>
        월간 달력
      </button>
    </div>
  );
  if (view === 'month')
    return (
      <div class="page report">
        {seg}
        <MonthView />
      </div>
    );

  return (
    <div class="page report">
      {seg}
      <div class="datenav">
        <button class="btn ghost" onClick={() => setStart(addDays(start, -7))} aria-label="지난주">
          <Icon name="chevL" size={18} />
        </button>
        <h2>
          {md(start)} ~ {md(end)}
          {start === thisWeek && <span class="muted small"> 이번 주</span>}
        </h2>
        <button class="btn ghost" onClick={() => setStart(addDays(start, 7))} disabled={start >= thisWeek} aria-label="다음 주">
          <Icon name="chevR" size={18} />
        </button>
        {start !== thisWeek && (
          <button class="btn ghost small" onClick={() => setStart(thisWeek)}>
            이번 주
          </button>
        )}
      </div>
      {err && <div class="alert err">불러오지 못했어요: {err}</div>}
      {!r && !err && <div class="card muted">불러오는 중…</div>}
      {r && (
        <>
          <div class="stats">
            <div class={`stat ${due && rate >= 80 ? 'ok' : due && rate < 50 ? 'bad' : ''}`}>
              <span class="stat-label">인증률</span>
              <span class="stat-val">
                {due ? rate : '–'}
                <small>%</small>
              </span>
              <div class="progress">
                <span style={{ width: `${rate}%` }} />
              </div>
              <span class="stat-sub">
                {r.done}/{due}개{r.missed ? ` · 놓침 ${r.missed}` : ''}
                {r.exempt ? ` · 면제 ${r.exempt}` : ''}
              </span>
            </div>
            <div class="stat">
              <span class="stat-label">공부 계획</span>
              <span class="stat-now">{fmtMin(r.studyMin)}</span>
              <span class="stat-sub">인증된 공부 {fmtMin(r.doneStudyMin)}</span>
            </div>
            <div class={`stat ${r.quizTotal && quizPct >= 80 ? 'ok' : ''}`}>
              <span class="stat-label">퀴즈 정답률</span>
              <span class="stat-val">
                {r.quizTotal ? quizPct : '–'}
                {r.quizTotal > 0 && <small>%</small>}
              </span>
              <span class="stat-sub">
                {r.quizCount}번 · 틀린 문제 {r.wrong.length}개
              </span>
            </div>
            <div class={`stat ${r.distractions > 0 ? 'bad' : 'ok'}`}>
              <span class="stat-label">오락 시도</span>
              <span class="stat-val">
                {r.distractions}
                <small>번</small>
              </span>
              <span class="stat-sub">잠김 {r.locks}번</span>
            </div>
            <div class="stat">
              <span class="stat-label">질문</span>
              <span class="stat-val">
                {r.questions}
                <small>개</small>
              </span>
              <span class="stat-sub">AI가 답한 것 {r.aiAnswered}개</span>
            </div>
          </div>

          <section class="card">
            <h3>요일별 인증</h3>
            <div class="week-chart">
              {r.days.map((d) => {
                const dDue = d.done + d.missed;
                const total = Math.max(1, d.done + d.missed + d.exempt + d.later);
                return (
                  <button key={d.date} class={`wc-day ${d.date === dateKey() ? 'today' : ''}`} onClick={() => go('review', { date: d.date })} title="이 날 제출물 보기">
                    <div class="wc-bar">
                      {d.hasSchedule ? (
                        <>
                          <span class="wc-later" style={{ height: `${(d.later / total) * 100}%` }} />
                          <span class="wc-exempt" style={{ height: `${(d.exempt / total) * 100}%` }} />
                          <span class="wc-missed" style={{ height: `${(d.missed / total) * 100}%` }} />
                          <span class="wc-done" style={{ height: `${(d.done / total) * 100}%` }} />
                        </>
                      ) : null}
                    </div>
                    <div class="wc-val">{d.hasSchedule ? (dDue ? `${d.done}/${dDue}` : d.later ? '예정' : '–') : '없음'}</div>
                    <div class="wc-label">
                      {dowOf(d.date)} <small>{md(d.date)}</small>
                    </div>
                    {d.distractions > 0 && <div class="wc-dist">오락 {d.distractions}</div>}
                  </button>
                );
              })}
            </div>
            <p class="small muted legend">
              <span class="dot done" /> 인증 <span class="dot missed" /> 놓침 <span class="dot exempt" /> 면제 <span class="dot later" /> 아직 · 막대를 누르면 그 날 제출물로 가요.
            </p>
          </section>

          {r.subjects.length > 0 && (
            <section class="card">
              <h3>과목별 공부 시간</h3>
              <div class="bars">
                {r.subjects.map((s) => (
                  <div class="bar-row" key={s.subject}>
                    <span class="bar-label">{s.subject}</span>
                    <span class="bar-track">
                      <span class="bar-fill plan" style={{ width: `${(s.planned / maxSubject) * 100}%` }} />
                      <span class="bar-fill" style={{ width: `${(s.done / maxSubject) * 100}%` }} />
                    </span>
                    <span class="bar-val">
                      {fmtMin(s.planned)} <span class="muted">· 인증 {fmtMin(s.done)}</span>
                    </span>
                  </div>
                ))}
              </div>
              <p class="small muted">진한 막대 = 사진·퀴즈로 인증한 시간, 연한 막대 = 일과표에 계획한 시간</p>
            </section>
          )}

          <section class="card">
            <h3>AI 총평</h3>
            {review ? (
              <div class="review-out">
                <p>{review.summary}</p>
                {review.good.length > 0 && (
                  <>
                    <h4>잘한 점</h4>
                    <ul>
                      {review.good.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </>
                )}
                {review.improve.length > 0 && (
                  <>
                    <h4>아쉬운 점</h4>
                    <ul>
                      {review.improve.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </>
                )}
                {review.next_week.length > 0 && (
                  <>
                    <h4>다음 주에 해 볼 것</h4>
                    <ul>
                      {review.next_week.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </>
                )}
                {review.message_to_student && (
                  <div class="note-to-student">
                    <span class="muted small">{person.name}에게 한마디</span>
                    <p>{review.message_to_student}</p>
                    <div class="row wrap">
                      <button class="btn primary small" disabled={busy} onClick={() => sendToStudent(review.message_to_student)}>
                        {sentAt ? '✓ 보냄 · 다시 보내기' : `${person.name}에게 보내기`}
                      </button>
                      <button
                        class="btn ghost small"
                        onClick={() =>
                          navigator.clipboard?.writeText(review.message_to_student).then(
                            () => toast('복사했어요'),
                            () => toast('복사하지 못했어요', 'err'),
                          )
                        }
                      >
                        복사
                      </button>
                    </div>
                    <p class="small muted">보내면 {person.name}의 질문함에 「주간 리포트」로 떠요 (이번 주 숫자도 같이).</p>
                  </div>
                )}
                <button class="btn ghost small" disabled={busy || !canAi} onClick={makeReview}>
                  {busy ? '쓰는 중…' : '↻ 다시 쓰기'}
                </button>
              </div>
            ) : (
              <>
                <p class="muted small">이번 주 숫자(인증률·공부 시간·퀴즈·오락 시도)를 AI에게 보내 잘한 점·아쉬운 점·다음 주 제안을 받아요. 사진은 보내지 않아요.</p>
                <button class="btn primary" disabled={busy || !canAi} onClick={makeReview}>
                  {busy ? '쓰는 중…' : 'AI 총평 받기'}
                </button>
                {!canAi && <p class="small muted">설정 → AI 에서 키를 먼저 넣어 주세요.</p>}
              </>
            )}
          </section>

          <ParentShare text={shareText} tutee={person.kind === 'tutee'} withAi={!!review} />

          {r.wrong.length > 0 && (
            <section class="card">
              <h3>
                틀린 문제 ({r.wrong.length})
                {r.wrong.some((w) => known.has(w.key)) && <span class="small muted"> · 다시 풀어서 알게 된 것 {r.wrong.filter((w) => known.has(w.key)).length}개</span>}
              </h3>
              <ul class="wrong-list">
                {r.wrong.map((w) => (
                  <li key={w.key} class={known.has(w.key) ? 'known' : ''}>
                    <div class="small muted">
                      {md(w.date)} ({dowOf(w.date)}) · {w.title}
                      {known.has(w.key) && <span class="chip ok">알게 됨</span>}
                    </div>
                    <div class="wq">{w.q.q}</div>
                    <div class="small">
                      <span class="chip bad">쓴 답</span> {w.answer || '(빈칸)'} <span class="chip ok">정답</span> {w.q.answer}
                    </div>
                    {(w.q.explanation || w.feedback) && <div class="small muted">{w.q.explanation || w.feedback}</div>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(r.missed > 0 || r.locks > 0) && (
            <section class="card">
              <h3>놓친 인증 · 잠금</h3>
              <ul class="events">
                {r.days.flatMap((d) =>
                  d.missedItems.map((it) => (
                    <li key={`${d.date}_${it.id}`}>
                      <span class="ev-time">
                        {md(d.date)} {dowOf(d.date)}
                      </span>{' '}
                      {it.start} {it.title} <span class="muted small">인증 안 함</span>
                    </li>
                  )),
                )}
                {data!.events
                  .filter((e) => e.type === 'lock')
                  .map((e) => (
                    <li key={e.id}>
                      <span class="ev-time">
                        {md(e.date)} {dowOf(e.date)}
                      </span>{' '}
                      {e.text}
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
