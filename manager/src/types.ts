// 공용 데이터 모델. 안드로이드 앱(student-android/.../Model.kt)과 반드시 같은 모양이어야 한다.
// Firestore 문서는 큰 구조를 `data` 필드(JSON 문자열)에 담는다. 두 앱이 타입 변환 없이 같은 JSON을 읽기 위해서다.

export type Kind = 'study' | 'quiz' | 'other' | 'rest' | 'meal' | 'sleep' | 'sick';

/** 쉬는 시간 계열. 이 일정에서는 오락 앱을 막지 않는다. 나머지 일정(공부·퀴즈·기타)은 모두 「집중 시간」 */
export const REST_KINDS: Kind[] = ['rest', 'meal', 'sleep', 'sick'];
export const isFocusKind = (k: Kind) => !REST_KINDS.includes(k);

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
  blockDistractions: boolean; // 집중 시간(쉬는 시간 계열이 아닌 모든 일정)에 딴짓 앱 차단
  blockGames: boolean; // 게임 분류 앱도 차단
  distractingApps: string[]; // 패키지 이름
  /** 집중 시간(쉬는 시간이 아닌 일정)에 오락 앱을 N번째 열면 잠금. 그 전 N-1번은 경고만 (0 = 경고만, 잠그지 않음) */
  distractionLockThreshold: number;
  allowedApps: string[]; // 언제나 허용할 태블릿 앱 (패키지 이름) — AI 판단·게임 분류보다 우선
  /** 목록에 없는 앱·프로그램·사이트를 AI가 오락인지 판단 (앱마다 한 번, 결과는 기기에 저장) */
  aiAppCheck: boolean;
  defaultQuizCount: number;
  model: string;
  pinSalt: string;
  pinHash: string; // sha256(salt + pin) hex, 엄마용 긴급 해제
  pinUnlockMinutes: number;
  ntfyServer: string;
  ntfyTopic: string;
  ntfyPhotos: boolean;
  managerUrl: string;
  // ---- 동생 윈도우 PC ----
  pcBlockDuringStudy: boolean; // 집중 시간(쉬는 시간 계열이 아닌 모든 일정)에 게임·딴짓 프로그램/사이트 막기
  pcBlockedApps: string[]; // 실행 파일 이름 (예: steam.exe) — 공부 시간엔 바로 꺼져요
  pcDistractingKeywords: string[]; // 창 제목에 이 말이 있으면 딴짓 (예: YouTube) — 창을 내려요
  pcAllowedApps: string[]; // 언제나 허용할 프로그램 (실행 파일 이름)
  pcAllowedKeywords: string[]; // 창 제목에 이 말이 있으면 막지 않음 (AI 판단보다 우선, 딴짓 키워드보다는 뒤)
  pcFollowTablet: boolean; // 태블릿이 (미인증·딴짓 등으로) 잠기면 PC도 같이 잠그기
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

export interface ManualLock {
  locked: boolean;
  message: string;
  at: number;
}

export interface Command {
  rev: number;
  manualLock: ManualLock; // 모든 기기
  deviceLocks: Record<string, ManualLock>; // 기기별 잠금 (key: 기기 id)
  revoked: string[]; // 연결을 끊은 기기 id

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
  /** 다른 기기에서 따라온 잠금이면 그 기기 이름 (예: PC가 태블릿 잠금을 따라감) */
  source?: string;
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

export type DeviceKind = 'android' | 'windows';

/** 윈도우 PC 보호 상태 */
export interface PcProtections {
  service: boolean; // 지킴이 서비스(관리자 권한으로 도는 부분)
  agent: boolean; // 화면 쪽 프로그램이 떠 있음 (로그인한 사람이 없으면 false)
  agentKills: number; // 오늘 화면 쪽 프로그램이 강제로 꺼진 횟수
  studentIsAdmin: boolean; // 로그인한 계정이 관리자 → 서비스를 끌 수 있음
  webview: boolean; // 잠금 화면을 띄울 수 있음 (WebView2)
  userName: string; // 지금 로그인한 윈도우 계정
}

export interface PcAppUsage {
  app: string; // 실행 파일 (chrome.exe)
  label: string; // 보기 좋은 이름 (Chrome)
  minutes: number;
}

export interface PcWindowEvent {
  at: number;
  app: string;
  label: string;
  title: string;
  blocked?: boolean; // 딴짓으로 막힘
}

export interface PcActivity {
  date: string;
  current: PcWindowEvent | null; // 지금 맨 앞 창
  idleSec: number; // 마지막 키보드/마우스 입력 후 지난 시간
  apps: PcAppUsage[]; // 오늘 사용 시간 많은 순
  recent: PcWindowEvent[]; // 최근 창 바뀐 기록 (새 것 먼저)
}

export interface PcInfo {
  protections: PcProtections;
  activity: PcActivity;
}

/** 목록에 없던 앱/프로그램/사이트를 기기가 AI로 판단한 결과 */
export interface AiAppVerdict {
  /** app: 태블릿 앱(패키지) 또는 PC 프로그램(실행 파일), site: PC 브라우저로 연 사이트 */
  type: 'app' | 'site';
  app: string; // 패키지 이름 / 실행 파일 / 사이트 이름 — 허용·막기 목록에 넣는 값
  label: string; // 보기 좋은 이름
  entertainment: boolean; // 오락이면 집중 시간에 막아요
  category: string; // game | video | social | webtoon | community | shopping | music | messenger | browser | study | tool | other
  reason: string;
  at: number;
}

export interface DeviceStatus {
  id: string;
  kind: DeviceKind;
  name: string; // 기기 이름 (예: Galaxy Tab S9, 동생-PC)
  model: string;
  lastSeen: number;
  appVersion: string;
  battery: number;
  charging: boolean;
  locked: boolean;
  lockReasons: LockReason[];
  pinOverrideUntil: number;
  currentItemId: string;
  protections?: Protections; // 안드로이드
  pc?: PcInfo; // 윈도우
  today: { date: string; items: Record<string, ItemProgressSummary> };
  lastCommandRev: number;
  foregroundApp: string;
  /** 기기 시계가 서버 시간과 얼마나 다른지(초). 앱은 서버 시간 기준으로 동작한다 */
  clockSkewSec?: number;
  /** AI가 판단한 앱/사이트 (최근 것 먼저) */
  aiApps?: AiAppVerdict[];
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
  type: string; // lock | unlock | pin_unlock | distraction(data.warn: 경고 몇 번째, data.locked: 잠금) | tamper | unlock_request | schedule_submitted | protection | app_started | missed
  text: string;
  data: Record<string, unknown>;
  deviceId?: string;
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

export const DEFAULT_PC_BLOCKED_APPS = [
  'steam.exe',
  'epicgameslauncher.exe',
  'riotclientservices.exe',
  'leagueclient.exe',
  'league of legends.exe',
  'valorant.exe',
  'valorant-win64-shipping.exe',
  'battle.net.exe',
  'overwatch.exe',
  'robloxplayerbeta.exe',
  'minecraftlauncher.exe',
  'minecraft.windows.exe',
  'tslgame.exe', // 배틀그라운드
  'fortniteclient-win64-shipping.exe',
  'maplestory.exe',
  'lostark.exe',
  'discord.exe',
];

/** 창 제목(브라우저는 사이트 제목)에 들어 있으면 딴짓으로 보는 말. 대소문자 무시 */
export const DEFAULT_PC_KEYWORDS = [
  'YouTube',
  '유튜브',
  'Netflix',
  '넷플릭스',
  'Twitch',
  '치지직',
  'CHZZK',
  'SOOP',
  '아프리카TV',
  'Instagram',
  '인스타그램',
  'TikTok',
  '틱톡',
  '웹툰',
  'Webtoon',
  'Discord',
  'Roblox',
  '디시인사이드',
  'Facebook',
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
    allowedApps: [],
    aiAppCheck: true,
    defaultQuizCount: 3,
    model: 'claude-opus-5-5',
    pinSalt: '',
    pinHash: '',
    pinUnlockMinutes: 60,
    ntfyServer: 'https://ntfy.sh',
    ntfyTopic: '',
    ntfyPhotos: true,
    managerUrl: '',
    pcBlockDuringStudy: true,
    pcBlockedApps: [...DEFAULT_PC_BLOCKED_APPS],
    pcDistractingKeywords: [...DEFAULT_PC_KEYWORDS],
    pcAllowedApps: [],
    pcAllowedKeywords: [],
    pcFollowTablet: true,
  };
}

export function emptyCommand(): Command {
  return {
    rev: 0,
    manualLock: { locked: false, message: '', at: 0 },
    deviceLocks: {},
    revoked: [],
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
  quiz: '퀴즈',
  other: '기타',
  rest: '휴식',
  meal: '식사',
  sleep: '취침',
  sick: '아픔·병원',
};

export const SUBJECTS = ['국어', '수학', '영어', '과학', '사회', '한국사', '기타'];
