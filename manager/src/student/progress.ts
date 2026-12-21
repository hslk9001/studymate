/**
 * 학생 웹앱(아이폰·아이패드)의 일정 상태. 기기에 따로 기억하지 않고 서버의 제출물과 선생님의 검토로 계산한다.
 * 그래서 다른 기기에서 낸 것도 그대로 이어진다. 잠금은 없다 (과외용).
 */
import { REST_KINDS, type Command, type ScheduleItem, type Submission } from '../types';
import { toMinutes } from '../util';

export const isQuizBlock = (it: ScheduleItem) => it.kind === 'quiz';
export const needsPhoto = (it: ScheduleItem) => it.requirePhoto && !isQuizBlock(it);
export const needsQuiz = (it: ScheduleItem) => isQuizBlock(it) || (needsPhoto(it) && it.quiz.mode !== 'none');
export const isRequired = (it: ScheduleItem) => needsPhoto(it) || isQuizBlock(it);
export const isRest = (it: ScheduleItem) => REST_KINDS.includes(it.kind);

export type WebState = 'upcoming' | 'active' | 'awaiting' | 'quiz' | 'done' | 'rejected' | 'escalated' | 'exempt' | 'free';

export interface ItemView {
  item: ScheduleItem;
  state: WebState;
  /** 지금 할 수 있는 것 */
  action: 'photo' | 'retake' | 'quiz' | null;
  photoSubs: Submission[]; // 최근 것 먼저
  quizSub: Submission | null;
  attempts: number;
  lastFeedback: string;
  /** 퀴즈에 쓸 사진 (통과한 인증 사진) */
  acceptedPhoto: string;
}

const PHOTO_OK = new Set(['submitted', 'flagged', 'approved']);

export function itemView(item: ScheduleItem, date: string, subs: Submission[], cmd: Command, nowMin: number): ItemView {
  const mine = subs.filter((s) => s.itemId === item.id).sort((a, b) => b.createdAt - a.createdAt);
  const photoSubs = mine.filter((s) => s.type === 'photo');
  const quizSub = mine.find((s) => s.type === 'quiz') ?? null;
  const review = cmd.reviews?.[`${date}_${item.id}`];
  const latest = photoSubs[0];
  const accepted = photoSubs.find((s) => PHOTO_OK.has(s.status));
  const base = {
    item,
    photoSubs,
    quizSub,
    attempts: photoSubs.length,
    lastFeedback: latest?.data.ai?.studentFeedback ?? '',
    acceptedPhoto: accepted?.photo ?? '',
  };
  const start = toMinutes(item.start);
  const end = toMinutes(item.end);
  const v = (state: WebState, action: ItemView['action'] = null): ItemView => ({ ...base, state, action });

  if (review?.status === 'exempt') return v('exempt');
  if (!isRequired(item)) {
    if (nowMin < start) return v('upcoming');
    if (nowMin < end) return v('active');
    return v('free');
  }
  // 선생님이 반려했으면 그 뒤에 새로 낸 사진이 있어야 한다
  const rejectedByManager = review?.status === 'rejected' && !(latest && latest.createdAt > review.at && PHOTO_OK.has(latest.status));
  if (needsPhoto(item)) {
    if (rejectedByManager) return v('rejected', 'retake');
    if (latest?.status === 'escalated') return v('escalated', 'retake');
  }
  const photoDone = !needsPhoto(item) || !!accepted || review?.status === 'approved';
  const quizDone = !needsQuiz(item) || !!quizSub;
  if (photoDone && quizDone) return v('done');
  const ended = nowMin >= end;
  const started = nowMin >= start;
  if (!started) return v('upcoming');
  if (!photoDone) {
    const retake = latest?.status === 'ai_rejected';
    return v(ended ? 'awaiting' : 'active', retake ? 'retake' : 'photo');
  }
  // 사진은 됐고 퀴즈만 남음 (퀴즈 일정은 시작하면 바로 풀 수 있다)
  if (isQuizBlock(item)) return v(ended ? 'quiz' : 'active', 'quiz');
  return v('quiz', 'quiz');
}

export const STATE_LABEL: Record<WebState, string> = {
  upcoming: '예정',
  active: '진행 중',
  awaiting: '인증 필요',
  quiz: '퀴즈 남음',
  done: '완료',
  rejected: '반려됨',
  escalated: '선생님 확인 중',
  exempt: '면제',
  free: '끝',
};

/** 매니저 대시보드가 읽는 상태 값 (ItemProgressSummary.state) */
export function summaryState(s: WebState): string {
  return s === 'free' ? 'done' : s;
}
