// 오답 노트: 최근 퀴즈에서 틀린 문제를 모아 다시 풀어 보게 한다.
// 「이제 알아요」는 notebook/{key} 문서 (key = "{제출 id}_{문제 번호}", 안드로이드 Notebook.kt 와 같은 규칙)
import type { QuizQuestion, Submission } from './types';

/** 며칠 전 퀴즈까지 모을지 */
export const NOTE_DAYS = 28;

export interface WrongNote {
  key: string;
  date: string;
  title: string;
  subject: string;
  q: QuizQuestion;
  given: string;
  feedback: string;
  createdAt: number;
}

export const normText = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** 퀴즈 제출 하나에서 틀린 문제들 */
export function wrongOf(sub: Omit<Submission, 'photo'>): WrongNote[] {
  const quiz = sub.type === 'quiz' ? sub.data.quiz : undefined;
  if (!quiz) return [];
  return (quiz.questions ?? []).flatMap((q, i) => {
    const r = quiz.results?.[i];
    if (!r || r.correct || !q.q?.trim()) return [];
    return [{ key: `${sub.id}_${i}`, date: sub.date, title: sub.data.title, subject: sub.data.subject, q, given: quiz.answers?.[i] ?? '', feedback: r.feedback ?? '', createdAt: sub.createdAt }];
  });
}

/** 최신순, 같은 문제를 여러 번 틀렸으면 가장 최근 것만 */
export function collectNotes(list: WrongNote[]): WrongNote[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((w) => {
      const k = normText(w.q.q);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** 객관식 다시 풀기 채점 (보기 글자 그대로, 공백·대소문자 무시) */
export const isRightAnswer = (q: QuizQuestion, given: string) => normText(given) === normText(q.answer);

/** 문장부호를 빼고 견준다. 숫자 앞의 - 와 . 은 남긴다 (「-2」와 「2」, 「1.5」와 「15」는 다른 답) */
export const looseText = (v: string) => v.toLowerCase().replace(/−/g, '-').replace(/[\s,!?'"()[\]·~]|[.-](?!\d)/g, '');

/** 과목 칩에 쓸 이름 (없으면 일정 제목) */
export const noteSubject = (w: WrongNote) => w.subject?.trim() || w.title?.trim() || '기타';
