/**
 * 과목별 기본 규칙. student-android/core/.../Subjects.kt 와 같은 내용을 유지한다.
 * - 수학: 문제와 풀이 과정 위주로 사진 확인
 * - 국어·영어: 밑줄·필기가 있는지 확인
 * - 탐구(과학·사회)·한국사: 공부한 개념 페이지를 찍고, 그 사진으로 복습 퀴즈 자동 출제
 * 복습 퀴즈는 탐구·한국사만 기본으로 켠다.
 */
import type { QuizSpec, ScheduleItem } from './types';

export type SubjectGroup = 'math' | 'korean' | 'english' | 'inquiry' | 'history' | 'other';

const KEYWORDS: [SubjectGroup, string[]][] = [
  ['history', ['한국사']],
  ['math', ['수학', '수1', '수2', '수Ⅰ', '수Ⅱ', '미적', '확통', '확률과 통계', '기하', '대수', '쎈', '개념원리', '정석', 'rpm', '마플']],
  ['korean', ['국어', '문학', '독서', '비문학', '언매', '언어와 매체', '화작', '화법', '작문', '고전']],
  ['english', ['영어', '영단어', '영문법', '단어장', '보카', 'voca', 'english', '리딩', '듣기']],
  [
    'inquiry',
    ['탐구', '과학', '사회', '물리', '화학', '생명', '생물', '지구', '통과', '통사', '사문', '사회문화', '윤리', '생윤', '윤사', '지리', '한지', '세지', '세계사', '동아시아', '동사', '경제', '정치', '정법', '법과'],
  ],
];

/** 과목 이름(없으면 할 일 제목)으로 과목 묶음을 정한다. */
export function subjectGroup(subject: string, title = ''): SubjectGroup {
  for (const text of [subject, title]) {
    const t = (text || '').toLowerCase().replace(/\s+/g, ' ').replace('독서실', '');
    if (!t || t === '기타') continue;
    for (const [g, words] of KEYWORDS) if (words.some((w) => t.includes(w.toLowerCase()))) return g;
  }
  return 'other';
}

/** 줄 왼쪽 과목 색 막대용 클래스 (공부·퀴즈만 과목 색, 나머지는 회색) */
export function subClass(it: { kind: string; subject: string; title: string }): string {
  return it.kind === 'study' || it.kind === 'quiz' ? `sub-${subjectGroup(it.subject, it.title)}` : 'sub-rest';
}

export const GROUP_LABEL: Record<SubjectGroup, string> = {
  math: '수학',
  korean: '국어',
  english: '영어',
  inquiry: '탐구',
  history: '한국사',
  other: '기타',
};

/** 복습 퀴즈를 기본으로 내는 과목 */
export function quizByDefault(g: SubjectGroup): boolean {
  return g === 'inquiry' || g === 'history';
}

/** 학생 화면에 보여 줄 "무엇을 찍을지" */
export function photoHint(g: SubjectGroup): string {
  switch (g) {
    case 'math':
      return '푼 문제와 풀이 과정이 보이게 찍어요.';
    case 'korean':
    case 'english':
      return '밑줄 긋고 필기한 지문이 보이게 찍어요.';
    case 'inquiry':
    case 'history':
      return '오늘 공부한 개념 페이지를 찍어요. 이 사진으로 복습 퀴즈가 나와요.';
    default:
      return '한 것이 잘 보이게 찍어요.';
  }
}

/** AI 사진 판정에 주는 과목별 기준 (Subjects.kt 의 rubric 과 같다) */
export function judgeRubric(g: SubjectGroup): string {
  switch (g) {
    case 'math':
      return '수학: 문제와 풀이 과정을 위주로 봐요. 답만 적혀 있거나 풀이가 거의 없으면 믿기 어려워요. 채점·오답 표시가 있으면 좋아요.';
    case 'korean':
      return '국어: 지문에 밑줄, 표시, 필기가 있는지 확인해요. 깨끗한 지문만 있으면 읽었다는 증거가 약해요.';
    case 'english':
      return '영어: 지문·문장에 밑줄, 표시, 단어 뜻 필기가 있는지 확인해요. 깨끗한 페이지만 있으면 증거가 약해요.';
    case 'inquiry':
    case 'history':
      return '탐구·한국사: 공부한 개념 페이지(교과서·개념서·필기 노트)를 찍은 사진이에요. 과목과 범위에 맞는 개념 페이지이고 내용이 읽히면 통과예요. 밑줄·필기가 있으면 더 좋아요. 이 사진으로 복습 퀴즈를 내므로 글자가 읽히지 않으면 다시 찍게 해요.';
    default:
      return '';
  }
}

/**
 * 과목을 알아냈을 때 기본 규칙을 적용한다.
 * 복습 퀴즈는 탐구·한국사만 자동으로 켜고, 다른 과목은 자동 퀴즈를 끈다 (선생님이 직접 넣은 문제는 그대로 둔다).
 */
export function applySubjectDefaults(item: ScheduleItem, quizCount: number): ScheduleItem {
  if (item.kind !== 'study') return item;
  const g = subjectGroup(item.subject, item.title);
  const quiz: QuizSpec = { ...item.quiz };
  if (item.requirePhoto && quizByDefault(g)) {
    if (quiz.mode === 'none') {
      quiz.mode = 'auto';
      quiz.count = quizCount || quiz.count || 3;
    }
  } else if (quiz.mode === 'auto') {
    quiz.mode = 'none';
  }
  return { ...item, quiz };
}
