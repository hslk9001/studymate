// 지난 날 일정이 어떻게 끝났는지 · 🔥 연속 기록 (매니저 리포트·오늘, 학생 웹이 같이 쓴다)
// 안드로이드 core/Streak.kt 와 같은 규칙
import { useEffect, useState } from 'preact/hooks';
import type { Db } from './db';
import type { Command, RewardGoal, Schedule, ScheduleItem, Submission } from './types';
import { addDays, dateKey, toMinutes } from './util';

type Lite = Omit<Submission, 'photo'>;
export type ItemOutcome = 'done' | 'exempt' | 'missed' | 'later' | 'none';

/** 지난 날의 일정 하나가 어떻게 끝났는지 (제출물·선생님의 확인 기준) */
export function outcomeOf(date: string, it: ScheduleItem, subs: Lite[], cmd: Command | undefined, now = new Date()): ItemOutcome {
  if (!(it.requirePhoto || it.kind === 'quiz')) return 'none';
  const review = cmd?.reviews?.[`${date}_${it.id}`]?.status;
  const mine = subs.filter((s) => s.date === date && s.itemId === it.id);
  if (review === 'exempt' || mine.some((s) => s.status === 'exempt')) return 'exempt';
  if (review === 'approved' || mine.some((s) => ['submitted', 'approved', 'flagged'].includes(s.status))) return 'done';
  const today = dateKey(now);
  if (date > today || (date === today && toMinutes(it.end) > now.getHours() * 60 + now.getMinutes())) return 'later';
  return 'missed';
}

export interface DayResult {
  date: string;
  required: number;
  done: number;
  missed: number;
  later: number;
}

export function dayResult(date: string, schedule: Schedule | null | undefined, subs: Lite[], cmd: Command | undefined, now = new Date()): DayResult {
  const outs = (schedule?.items ?? []).map((it) => outcomeOf(date, it, subs, cmd, now)).filter((o) => o !== 'none');
  return {
    date,
    required: outs.length,
    done: outs.filter((o) => o === 'done' || o === 'exempt').length,
    missed: outs.filter((o) => o === 'missed').length,
    later: outs.filter((o) => o === 'later').length,
  };
}

/** 어제부터 거꾸로, 할 일을 다 한 날이 며칠 이어지나 (할 일이 없는 날은 건너뛰고 끊지 않는다) */
export function pastStreak(newestFirst: DayResult[]): number {
  let n = 0;
  for (const r of newestFirst) {
    if (r.required === 0) continue;
    if (r.missed > 0 || r.later > 0 || r.done < r.required) break;
    n++;
  }
  return n;
}

export type TodayStatus = 'complete' | 'progress' | 'broken' | 'none';

/** 오늘 일정 상태들(태블릿·학생 웹이 매긴 값)로 오늘이 어떤지 */
export function todayStatus(requiredStates: string[]): TodayStatus {
  if (requiredStates.length === 0) return 'none';
  if (requiredStates.some((s) => s === 'missed')) return 'broken';
  if (requiredStates.every((s) => s === 'done' || s === 'exempt')) return 'complete';
  return 'progress';
}

export interface StreakMsg {
  count: number;
  text: string;
  tone: 'fire' | 'info' | 'sad';
}

/** 학생에게 보여 줄 한 줄 (보여 줄 게 없으면 null) */
export function streakMessage(past: number, today: TodayStatus): StreakMsg | null {
  if (today === 'complete') return { count: past + 1, text: `🔥 ${past + 1}일 연속 다 했어요!`, tone: 'fire' };
  if (today === 'broken') return past > 0 ? { count: 0, text: `${past}일 이어 온 기록이 끊겼어요. 내일 다시 시작해요`, tone: 'sad' } : null;
  if (past > 0) return { count: past, text: `🔥 ${past}일 연속 중 · 오늘도 다 하면 ${past + 1}일!`, tone: 'fire' };
  return today === 'progress' ? { count: 0, text: '오늘 할 일을 다 하면 🔥 1일째!', tone: 'info' } : null;
}

/** 🎁 보상 목표 진행: 연속 기록이 목표 일수의 배수가 되면 달성 (7일 목표면 7·14·21일째) */
export interface RewardProgress {
  have: number;
  need: number;
  reached: boolean;
  text: string;
}

export function rewardProgress(goal: RewardGoal | undefined, past: number, today: TodayStatus): RewardProgress | null {
  const need = Math.round(goal?.days ?? 0);
  const text = (goal?.text ?? '').trim();
  if (need < 2 || !text) return null;
  const count = today === 'complete' ? past + 1 : today === 'broken' ? 0 : past;
  const reached = count > 0 && count % need === 0;
  return { have: reached ? need : count % need, need, reached, text };
}

export function rewardLabel(p: RewardProgress): string {
  return p.reached ? `🎉 ${p.need}일 연속 달성! 「${p.text}」` : `${p.need}일 연속 다 하면 「${p.text}」`;
}

export const STREAK_DAYS = 30;

/** 어제부터 30일을 서버에서 읽어 지난 연속 기록을 센다 (사진은 안 받는다). 하루에 한 번만 다시 읽는다 */
const streakCache = new WeakMap<Db, Map<string, number>>();

export function usePastStreak(db: Db, today: string, cmd: Command | undefined): number | null {
  const ck = `${today}|${cmd?.rev ?? 0}`;
  const cached = streakCache.get(db)?.get(ck);
  const [v, setV] = useState<{ key: string; n: number } | null>(cached === undefined ? null : { key: ck, n: cached });
  useEffect(() => {
    if (streakCache.get(db)?.has(ck)) {
      setV({ key: ck, n: streakCache.get(db)!.get(ck)! });
      return;
    }
    let alive = true;
    const dates = Array.from({ length: STREAK_DAYS }, (_, i) => addDays(today, -(i + 1)));
    Promise.all([db.readSchedulesIn(dates), db.readSubmissionsLite(dates)])
      .then(([schedules, subs]) => {
        const byDate = new Map(schedules.map((s) => [s.date, s]));
        const n = pastStreak(dates.map((d) => dayResult(d, byDate.get(d), subs, cmd)));
        if (!streakCache.has(db)) streakCache.set(db, new Map());
        streakCache.get(db)!.set(ck, n);
        if (alive) setV({ key: ck, n });
      })
      .catch(() => alive && setV({ key: ck, n: 0 }));
    return () => {
      alive = false;
    };
    // 선생님이 면제·승인을 바꾸면(rev) 다시 센다
  }, [db, ck]);
  return v && v.key === ck ? v.n : null;
}
