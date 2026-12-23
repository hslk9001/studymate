// 📆 월간 달력: 한 달 동안 날마다 할 일(사진 인증·퀴즈)을 얼마나 했는지 색으로 보고, 요일별 인증률로 약한 요일을 찾는다.
// 「다 한 날」·연속은 🔥 연속 기록과 같은 규칙 (할 일이 없는 날은 건너뛰고 끊지 않는다)
import { useEffect, useMemo, useState } from 'preact/hooks';
import { useApp } from '../state';
import { dayResult, type DayResult } from '../outcomes';
import type { Schedule, Submission } from '../types';
import { dateKey } from '../util';
import { Icon } from '../icons';

type Lite = Omit<Submission, 'photo'>;
export const DOW_MON = ['월', '화', '수', '목', '금', '토', '일'];

export const monthKey = (date: string) => date.slice(0, 7);

export function monthDates(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 월요일 = 0 … 일요일 = 6 */
export const mondayIndex = (date: string) => (new Date(`${date}T00:00:00`).getDay() + 6) % 7;

export type DayTone = 'none' | 'later' | 'all' | 'most' | 'some' | 'zero';

export function toneOf(r: DayResult): DayTone {
  if (r.required === 0) return 'none';
  if (r.missed === 0 && r.later === 0) return 'all';
  if (r.missed === 0) return 'later';
  const rate = r.done / (r.done + r.missed);
  return rate >= 0.75 ? 'most' : rate > 0 ? 'some' : 'zero';
}

export interface MonthDay {
  date: string;
  future: boolean;
  r: DayResult;
}

export function monthStats(days: MonthDay[]) {
  let done = 0;
  let missed = 0;
  let allDays = 0;
  let dueDays = 0;
  let cur = 0;
  let best = 0;
  const byDow = Array.from({ length: 7 }, () => ({ done: 0, due: 0 }));
  for (const d of days) {
    if (d.future) continue;
    const t = toneOf(d.r);
    done += d.r.done;
    missed += d.r.missed;
    if (t === 'none' || t === 'later') continue; // 끊지도 세지도 않는다
    dueDays++;
    const w = byDow[mondayIndex(d.date)];
    w.done += d.r.done;
    w.due += d.r.done + d.r.missed;
    if (t === 'all') {
      allDays++;
      cur++;
      best = Math.max(best, cur);
    } else cur = 0;
  }
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
  return {
    done,
    missed,
    due: done + missed,
    rate: pct(done, done + missed),
    allDays,
    dueDays,
    best,
    byDow: byDow.map((w) => ({ ...w, rate: pct(w.done, w.due) })),
  };
}

/** 가장 약한 요일 (요일 3개 이상에 기록이 있고, 가장 좋은 요일과 20%p 넘게 차이 날 때만) */
export function weakDay(byDow: { done: number; due: number; rate: number | null }[]) {
  const xs = byDow.map((w, i) => ({ i, rate: w.rate ?? 0, due: w.due })).filter((w) => w.due >= 2);
  if (xs.length < 3) return null;
  const lo = xs.reduce((a, b) => (b.rate < a.rate ? b : a));
  const hi = xs.reduce((a, b) => (b.rate > a.rate ? b : a));
  return hi.rate - lo.rate >= 20 ? { lo, hi } : null;
}

export function MonthView() {
  const { db, command, go, person } = useApp();
  const today = dateKey();
  const thisMonth = monthKey(today);
  const [month, setMonth] = useState(thisMonth);
  const [data, setData] = useState<{
    month: string;
    schedules: Schedule[];
    subs: Lite[];
  } | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    setErr('');
    const dates = monthDates(month).filter((d) => d <= today);
    Promise.all([db.readSchedulesIn(dates), db.readSubmissionsLite(dates)])
      .then(([schedules, subs]) => alive && setData({ month, schedules, subs }))
      .catch((e) => alive && setErr((e as Error).message));
    return () => {
      alive = false;
    };
  }, [db, month, today]);

  const cur = data && data.month === month ? data : null;
  const days = useMemo<MonthDay[] | null>(() => {
    if (!cur) return null;
    const by = new Map(cur.schedules.map((s) => [s.date, s]));
    return monthDates(month).map((date) => ({
      date,
      future: date > today,
      r: dayResult(date, by.get(date), cur.subs, command),
    }));
  }, [cur, command, month, today]);
  const st = useMemo(() => (days ? monthStats(days) : null), [days]);
  const weak = st ? weakDay(st.byDow) : null;
  const [y, m] = month.split('-').map(Number);
  const lead = mondayIndex(`${month}-01`);

  return (
    <div class="month">
      <div class="datenav">
        <button class="btn ghost" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="지난달">
          <Icon name="chevL" size={18} />
        </button>
        <h2>
          {y}년 {m}월{month === thisMonth && <span class="muted small"> 이번 달</span>}
        </h2>
        <button class="btn ghost" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= thisMonth} aria-label="다음 달">
          <Icon name="chevR" size={18} />
        </button>
        {month !== thisMonth && (
          <button class="btn ghost small" onClick={() => setMonth(thisMonth)}>
            이번 달
          </button>
        )}
      </div>
      {err && <div class="alert err">불러오지 못했어요: {err}</div>}
      {!days && !err && <div class="card muted">불러오는 중…</div>}
      {days && st && (
        <>
          <div class="stats">
            <div class={`stat ${st.dueDays > 0 && st.allDays === st.dueDays ? 'ok' : ''}`}>
              <span class="stat-label">다 한 날</span>
              <span class="stat-val">
                {st.allDays}
                <small>/ {st.dueDays}일</small>
              </span>
              <span class="stat-sub">{st.best > 0 ? `이 달 가장 긴 연속 ${st.best}일` : '아직 다 한 날이 없어요'}</span>
            </div>
            <div class={`stat ${st.rate !== null && st.rate >= 80 ? 'ok' : st.rate !== null && st.rate < 50 ? 'bad' : ''}`}>
              <span class="stat-label">인증률</span>
              <span class="stat-val">
                {st.rate ?? '–'}
                <small>%</small>
              </span>
              <div class="progress">
                <span style={{ width: `${st.rate ?? 0}%` }} />
              </div>
              <span class="stat-sub">
                {st.done}/{st.due}개{st.missed ? ` · 놓침 ${st.missed}` : ''}
              </span>
            </div>
            <div class={`stat ${weak ? 'warn' : ''}`}>
              <span class="stat-label">약한 요일</span>
              <span class="stat-now">{weak ? `${DOW_MON[weak.lo.i]}요일` : st.dueDays >= 5 ? '고르게 잘했어요' : '기록이 더 필요해요'}</span>
              <span class="stat-sub">
                {weak
                  ? `인증률 ${weak.lo.rate}% · 가장 좋은 ${DOW_MON[weak.hi.i]}요일 ${weak.hi.rate}%`
                  : st.dueDays >= 5
                    ? '요일마다 비슷해요'
                    : '일정 있는 날이 쌓이면 보여요'}
              </span>
            </div>
          </div>

          <section class="card">
            <div class="cal" role="group" aria-label={`${person.name} ${m}월 달력`}>
              {DOW_MON.map((d) => (
                <div class="cal-dow" key={d}>
                  {d}
                </div>
              ))}
              {Array.from({ length: lead }, (_, i) => (
                <div class="cal-blank" key={`b${i}`} />
              ))}
              {days.map((d) => {
                const tone = d.future ? 'future' : toneOf(d.r);
                const due = d.r.done + d.r.missed;
                const v = tone === 'all' ? '다 함' : tone === 'later' ? '하는 중' : tone === 'none' || tone === 'future' ? '' : `${d.r.done}/${due}`;
                return (
                  <button
                    key={d.date}
                    class={`cal-day ${tone} ${d.date === today ? 'today' : ''}`}
                    disabled={d.future}
                    onClick={() => go('review', { date: d.date })}
                    title={tone === 'none' ? '할 일 없음' : tone === 'future' ? '' : `인증 ${d.r.done}/${d.r.required}`}
                  >
                    <span class="cal-n">{Number(d.date.slice(8))}</span>
                    <span class="cal-v">{v}</span>
                  </button>
                );
              })}
            </div>
            <p class="small muted legend">
              <span class="dot c-all" /> 다 함 <span class="dot c-most" /> 거의 (75% 이상) <span class="dot c-some" /> 조금 <span class="dot c-zero" /> 못 함{' '}
              <span class="dot c-none" /> 할 일 없음 · 날짜를 누르면 그 날 제출물로 가요.
            </p>
          </section>

          {st.dueDays > 0 && (
            <section class="card">
              <h3>요일별 인증률</h3>
              <div class="bars">
                {st.byDow.map((w, i) => (
                  <div class={`bar-row ${weak && weak.lo.i === i ? 'weak' : ''}`} key={i}>
                    <span class="bar-label">{DOW_MON[i]}요일</span>
                    <span class="bar-track">
                      <span class="bar-fill" style={{ width: `${w.rate ?? 0}%` }} />
                    </span>
                    <span class="bar-val">
                      {w.rate === null ? '–' : `${w.rate}%`}{' '}
                      {w.due > 0 && (
                        <span class="muted">
                          · {w.done}/{w.due}
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
              <p class="small muted">약한 요일은 일과표를 가볍게 짜거나, 그 요일 아침에 메모로 응원해 보세요.</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
