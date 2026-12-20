// 공용 데이터 모델. 안드로이드 앱(student-android/.../Model.kt)과 반드시 같은 모양이어야 한다.
// Firestore 문서는 큰 구조를 `data` 필드(JSON 문자열)에 담는다. 두 앱이 타입 변환 없이 같은 JSON을 읽기 위해서다.

export type Kind = 'study' | 'rest' | 'meal' | 'other' | 'quiz';

export interface QuizQuestion {
  id: string;
  type: 'mc' | 'short';
  q: string;
  choices: string[]; // mc 일 때 보기 4개, short 이면 []
  answer: string; // mc: 정답 보기의 글자 그대로, short: 모범답안
  explanation: string;
}

export interface QuizSpec {
  mode: 'none' | 'auto' | 'manual'; // auto: 동생 사진을 보고 AI가 출제, manual: 형이 넣은(또는 미리 AI로 만든) 문제
  count: number;
  questions: QuizQuestion[];
}

export interface ScheduleItem {
  id: string;
  start: string; // "HH:MM"
  end: string; // "HH:MM"
  title: string;
  subject: string;
  detail: string; // 범위, 교재, 쪽수 등
  kind: Kind;
  requirePhoto: boolean;
  criteria: string; // 형이 적는 인증 기준 (AI 판정에 쓰임)
  quiz: QuizSpec;
}

export interface Schedule {
  date: string; // YYYY-MM-DD
  items: ScheduleItem[];
  note: string;
  source: 'manager' | 'student';
  paperSubmissionId: string; // 동생이 찍어 올린 종이 일과표 제출물 id (없으면 '')
  updatedAt: number;
}

export interface Settings {
  studentName: string;
  managerName: string;
  graceMinutes: number; // 끝나고 몇 분 안에 인증 안 하면 잠금
  maxRetakes: number; // AI 반려 후 다시 찍을 수 있는 횟수
  escalation: 'lock' | 'pass'; // 재촬영을 다 써도 반려면: 형 확인까지 잠금 / 일단 통과
  remindBeforeEndMin: number;
  repeatEveryMin: number; // 인증 안 하면 몇 분마다 다시 알림
  strictness: 'lenient' | 'normal' | 'strict';
  blockDistractions: boolean; // 공부 시간에 딴짓 앱 차단
  blockGames: boolean; // 게임 분류 앱도 차단
  distractingApps: string[]; // 패키지 이름
  distractionLockThreshold: number; // 공부 시간 딴짓 시도 N번이면 잠금 (0 = 잠그지 않음)
  defaultQuizCount: number;
  model: string;
  pinSalt: string;
  pinHash: string; // sha256(salt + pin) hex, 엄마용 긴급 해제
  pinUnlockMinutes: number;
  ntfyServer: string;
  ntfyTopic: string;
  ntfyPhotos: boolean;
  managerUrl: string;
}

export interface Secrets {
  claudeApiKey: string;
}

export interface Review {
  status: 'approved' | 'rejected' | 'exempt';
  comment: string;
  at: number;
  submissionId: string;
}

export interface Command {
  rev: number;
  manualLock: { locked: boolean; message: string; at: number };
  forgiveRev: number;
  reviews: Record<string, Review>; // key: `${date}_${itemId}`
  updatedAt: number;
}

export type LockType = 'manual' | 'missing_photo' | 'rejected' | 'escalated' | 'quiz' | 'distraction';

export interface LockReason {
  type: LockType;
  itemId: string;
  title: string;
  since: number;
  message: string;
}

export interface Protections {
  accessibility: boolean;
  deviceAdmin: boolean;
  overlay: boolean;
  notifications: boolean;
  exactAlarm: boolean;
  batteryOptIgnored: boolean;
  deviceOwner: boolean;
  /** 기기 설정의 「자동 날짜 및 시간」 (구버전 앱은 없음) */
  autoTime?: boolean;
}

export interface ItemProgressSummary {
  state: string; // upcoming | active | awaiting | done | escalated | missed | exempt
  attempts: number;
  lastVerdict: string;
  distractions: number;
}

export interface DeviceStatus {
  lastSeen: number;
  appVersion: string;
  battery: number;
  charging: boolean;
  locked: boolean;
  lockReasons: LockReason[];
  pinOverrideUntil: number;
  currentItemId: string;
  protections: Protections;
  today: { date: string; items: Record<string, ItemProgressSummary> };
  lastCommandRev: number;
  foregroundApp: string;
  /** 기기 시계가 서버 시간과 얼마나 다른지(초). 앱은 서버 시간 기준으로 동작한다 */
  clockSkewSec?: number;
}

export interface AiVerdict {
  verdict: 'pass' | 'retake' | 'suspicious';
  score: number;
  summary: string;
  reasons: string[];
  studentFeedback: string;
  managerNote: string;
}

export interface QuizResult {
  questions: QuizQuestion[];
  answers: string[];
  results: { correct: boolean; feedback: string }[];
  score: number;
  total: number;
}

export type SubmissionStatus =
  | 'ai_rejected'
  | 'submitted'
  | 'flagged'
  | 'escalated'
  | 'approved'
  | 'rejected'
  | 'exempt';

export interface SubmissionData {
  title: string;
  subject: string;
  attempt: number;
  ai?: AiVerdict;
  duplicate?: { similarTo: string; distance: number };
  quiz?: QuizResult;
  schedule?: { items: ScheduleItem[]; applied: boolean; targetDate: string };
  managerComment?: string;
}

export interface Submission {
  id: string;
  date: string;
  itemId: string;
  type: 'photo' | 'quiz' | 'schedule';
  status: SubmissionStatus;
  createdAt: number;
  data: SubmissionData;
  photo: string; // base64 jpeg ('' 가능)
}

export interface AppEvent {
  id: string;
  date: string;
  at: number;
  type: string; // lock | unlock | pin_unlock | distraction | tamper | unlock_request | schedule_submitted | protection | app_started | missed
  text: string;
  data: Record<string, unknown>;
}

export const DEFAULT_DISTRACTING_APPS = [
  'com.google.android.youtube',
  'com.google.android.apps.youtube.music',
  'com.instagram.android',
  'com.zhiliaoapp.musically', // TikTok
  'com.ss.android.ugc.trill',
  'com.facebook.katana',
  'com.twitter.android',
  'com.netflix.mediaclient',
  'com.discord',
  'tv.twitch.android.app',
  'com.nhn.android.webtoon', // 네이버웹툰
  'com.kakao.page',
  'com.kakao.talk',
  'com.nhn.android.navercafe',
  'com.android.chrome',
  'com.sec.android.app.sbrowser', // 삼성 인터넷
  'com.nhn.android.search', // 네이버
  'com.roblox.client',
  'com.supercell.brawlstars',
  'com.riotgames.league.wildrift',
];

export function defaultSettings(): Settings {
  return {
    studentName: '동생',
    managerName: '형',
    graceMinutes: 10,
    maxRetakes: 2,
    escalation: 'lock',
    remindBeforeEndMin: 5,
    repeatEveryMin: 3,
    strictness: 'normal',
    blockDistractions: true,
    blockGames: true,
    distractingApps: [...DEFAULT_DISTRACTING_APPS],
    distractionLockThreshold: 3,
    defaultQuizCount: 3,
    model: 'claude-opus-5-5',
    pinSalt: '',
    pinHash: '',
    pinUnlockMinutes: 60,
    ntfyServer: 'https://ntfy.sh',
    ntfyTopic: '',
    ntfyPhotos: true,
    managerUrl: '',
  };
}

export function emptyCommand(): Command {
  return {
    rev: 0,
    manualLock: { locked: false, message: '', at: 0 },
    forgiveRev: 0,
    reviews: {},
    updatedAt: 0,
  };
}

export function emptyQuiz(): QuizSpec {
  return { mode: 'none', count: 3, questions: [] };
}

export const KIND_LABEL: Record<Kind, string> = {
  study: '공부',
  rest: '휴식',
  meal: '식사',
  other: '기타',
  quiz: '퀴즈',
};

export const SUBJECTS = ['국어', '수학', '영어', '과학', '사회', '한국사', '기타'];
