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
  mode: 'none' | 'auto' | 'manual'; // auto: 학생 사진을 보고 AI가 출제, manual: 선생님이 넣은(또는 미리 AI로 만든) 문제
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
  criteria: string; // 선생님이 적는 인증 기준 (AI 판정에 쓰임)
  quiz: QuizSpec;
}

export interface Schedule {
  date: string; // YYYY-MM-DD
  items: ScheduleItem[];
  note: string;
  source: 'manager' | 'student';
  paperSubmissionId: string; // 학생이 찍어 올린 종이 일과표 제출물 id (없으면 '')
  updatedAt: number;
}

export interface Settings {
  studentName: string;
  managerName: string;
  graceMinutes: number; // 끝나고 몇 분 안에 인증 안 하면 잠금
  maxRetakes: number; // AI 반려 후 다시 찍을 수 있는 횟수
  escalation: 'lock' | 'pass'; // 재촬영을 다 써도 반려면: 선생님 확인까지 잠금 / 일단 통과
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
  /** 기본 AI 회사: Claude · 제미나이 · OpenAI */
  provider: AiProvider;
  model: string; // Claude 기본 모델
  geminiModel: string; // 제미나이 기본 모델
  openaiModel: string; // OpenAI 기본 모델
  /** 기능별로 따로 고른 AI (없는 기능은 기본 AI). 고른 회사의 키가 없으면 기본 AI로 한다 */
  aiRoutes: Partial<Record<AiFeature, AiRoute>>;
  pinSalt: string;
  pinHash: string; // sha256(salt + pin) hex, 엄마용 긴급 해제
  pinUnlockMinutes: number;
  ntfyServer: string;
  ntfyTopic: string;
  ntfyPhotos: boolean;
  /** 선생님이 자체 푸시를 켰는지: 켜져 있을 때만 기기가 notify 문서를 쓴다 (서버 함수가 없는 곳에 쌓이지 않게) */
  pushOn: boolean;
  /** 그날 마지막 일정이 끝나고 30분 뒤 「오늘 정리」 알림 (태블릿이 보냄) */
  dailyDigest: boolean;
  managerUrl: string;
  /** 서비스 모드의 AI 중계 서버 주소. 비면 각 AI 회사에 직접 */
  aiBase: string;
  // ---- 학생 윈도우 PC ----
  pcBlockDuringStudy: boolean; // 집중 시간(쉬는 시간 계열이 아닌 모든 일정)에 게임·딴짓 프로그램/사이트 막기
  pcBlockedApps: string[]; // 실행 파일 이름 (예: steam.exe) — 공부 시간엔 바로 꺼져요
  pcDistractingKeywords: string[]; // 창 제목에 이 말이 있으면 딴짓 (예: YouTube) — 창을 내려요
  pcAllowedApps: string[]; // 언제나 허용할 프로그램 (실행 파일 이름)
  pcAllowedKeywords: string[]; // 창 제목에 이 말이 있으면 막지 않음 (딴짓 키워드·AI 판단보다 우선)
  pcFollowTablet: boolean; // 태블릿이 (미인증·딴짓 등으로) 잠기면 PC도 같이 잠그기
  // ---- 질문하기 (Q&A) ----
  /** 학생이 질문하면 AI가 바로 먼저 답해 주기 (선생님은 나중에 덧붙일 수 있음) */
  qnaAutoAi: boolean;
  /** 밤에는 (qnaAutoAi 를 꺼 둬도) AI가 먼저 바로 답하기. 기본 켜짐, 밤 22시~아침 8시 (한국 시간) */
  qnaAutoNight: boolean;
  qnaNightStart: number; // 0~23
  qnaNightEnd: number; // 0~23
  /** AI가 질문에 답할 때 따를 공통 지침 (선생님이 적음) */
  qnaGuide: string;
  /** 과목별 지침. 키: 국어·수학·영어·탐구·한국사·기타 */
  qnaGuides: Record<string, string>;
  /** 다가오는 시험 (학생 화면에 D-day 로 보인다) */
  exams: Exam[];
  /** 🎁 보상 목표: 연속 N일 다 하면 받을 것 (text 가 비면 꺼짐) */
  reward: RewardGoal;
}

export interface RewardGoal {
  days: number;
  text: string;
}

export interface Exam {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
}

/** 질문 답변 가이드를 적을 수 있는 과목 (학생이 질문할 때 고르는 칩과 같다) */
export const QNA_GUIDE_SUBJECTS = ['국어', '수학', '영어', '탐구', '한국사', '기타'] as const;
export const QNA_GUIDE_MAX = 1500;

export interface Secrets {
  claudeApiKey: string;
  geminiApiKey?: string;
  openaiApiKey?: string;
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
  /** 기기별 관리 강도 (key: 기기 id). 없으면 연결 코드에 들어 있던 값 */
  deviceModes: Record<string, DeviceMode>;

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

export type DeviceKind = 'android' | 'windows' | 'web';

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
  name: string; // 기기 이름 (예: Galaxy Tab S9, 학생-PC)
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
  /** 이 기기가 지금 쓰는 관리 강도 */
  mode?: DeviceMode;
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
    studentName: '학생',
    managerName: '선생님',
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
    provider: 'claude',
    model: 'claude-opus-5-5',
    geminiModel: DEFAULT_GEMINI_MODEL,
    openaiModel: DEFAULT_OPENAI_MODEL,
    aiRoutes: {},
    pinSalt: '',
    pinHash: '',
    pinUnlockMinutes: 60,
    ntfyServer: 'https://ntfy.sh',
    ntfyTopic: '',
    ntfyPhotos: true,
    pushOn: false,
    dailyDigest: true,
    managerUrl: '',
    aiBase: '',
    pcBlockDuringStudy: true,
    pcBlockedApps: [...DEFAULT_PC_BLOCKED_APPS],
    pcDistractingKeywords: [...DEFAULT_PC_KEYWORDS],
    pcAllowedApps: [],
    pcAllowedKeywords: [],
    pcFollowTablet: true,
    qnaAutoAi: false,
    qnaAutoNight: true,
    qnaNightStart: 22,
    qnaNightEnd: 8,
    qnaGuide: '',
    qnaGuides: {},
    exams: [],
    reward: { days: 7, text: '' },
  };
}

export function emptyCommand(): Command {
  return {
    rev: 0,
    manualLock: { locked: false, message: '', at: 0 },
    deviceLocks: {},
    revoked: [],
    deviceModes: {},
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

// ---------------------------------------------------------------- 여러 사람 · 관리 강도 · AI 회사

/** 기기 관리 강도. strong: 잠금 포함 / weak: 경고·보고만 (잠금 없음) / tutor: 일정·사진·퀴즈·Q&A만 */
export type DeviceMode = 'strong' | 'weak' | 'tutor';
export const MODE_LABEL: Record<DeviceMode, string> = {
  strong: '강하게 (잠금 포함)',
  weak: '약하게 (경고·보고만)',
  tutor: '과외용 (일정·사진·Q&A만)',
};
export const MODE_HELP: Record<DeviceMode, string> = {
  strong: '오락 앱을 막고, 인증을 안 하거나 경고를 무시하면 기기를 잠가요.',
  weak: '오락 앱을 열면 경고하고 선생님에게 보고해요. 기기를 잠그지는 않아요.',
  tutor: '앱 감시·잠금 없이 일정 알림, 사진 인증, 복습 퀴즈, 질문하기만 해요.',
};

export type PersonKind = 'family' | 'tutee';
export const PERSON_KIND_LABEL: Record<PersonKind, string> = { family: '가족', tutee: '과외 학생' };

/** 관리하는 사람 한 명. id 는 그 사람 데이터가 있는 비밀 공간 id (families/{id}) */
export interface Person {
  id: string;
  name: string;
  kind: PersonKind;
  /** 새 기기를 연결할 때 기본 관리 강도 */
  defaultMode: DeviceMode;
  /** 구글 로그인 초대를 보낸 메일 (없으면 '') */
  email?: string;
  createdAt: number;
  /** 이 사람 공간의 종단간 암호화 키. 잠긴 사람 목록 안에만 있다 */
  key?: string;
}

export type AiProvider = 'claude' | 'gemini' | 'openai';
export const AI_PROVIDERS: AiProvider[] = ['claude', 'gemini', 'openai'];
export const PROVIDER_LABEL: Record<AiProvider, string> = { claude: 'Claude', gemini: '제미나이', openai: 'OpenAI' };
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const DEFAULT_OPENAI_MODEL = 'gpt-5.6-luna';

/** AI를 쓰는 기능. 기능마다 다른 회사·모델을 고를 수 있다 (안드로이드 Model.kt 의 AiFeatures, PC model.go 와 같은 키) */
export type AiFeature = 'photo' | 'schedule' | 'quiz' | 'qna' | 'apps' | 'report';
export const AI_FEATURES: { id: AiFeature; label: string; help: string }[] = [
  { id: 'photo', label: '인증 사진 판정', help: '공부 인증 사진이 진짜인지 봐요. 정확해야 해서 좋은 모델이 좋아요.' },
  { id: 'schedule', label: '일과표 사진 읽기', help: '손글씨 일과표를 일정으로 바꿔요.' },
  { id: 'quiz', label: '복습 퀴즈 (만들기·채점)', help: '공부한 내용으로 문제를 내고 서술형 답을 채점해요.' },
  { id: 'qna', label: '질문 답변', help: '학생 질문에 풀이·설명을 써요.' },
  { id: 'apps', label: '앱·사이트 판단', help: '목록에 없는 앱·사이트가 오락인지 판단해요. 쉬운 일이라 가장 싼 모델로 충분해요.' },
  { id: 'report', label: '주간 리포트 총평', help: '일주일 기록을 보고 잘한 점·아쉬운 점·다음 주 제안을 써요. 선생님이 누를 때만 써요.' },
];
/** 기능별 AI. model 이 비면 그 회사의 기본 모델 */
export interface AiRoute {
  provider: AiProvider;
  model: string;
}

/** 모든 사람에게 같이 쓰는 설정 (선생님 이름, AI, 알림). 바꾸면 모든 사람의 설정에 복사된다 */
export interface GlobalSettings {
  managerName: string;
  provider: AiProvider;
  model: string;
  geminiModel: string;
  openaiModel: string;
  aiRoutes: Partial<Record<AiFeature, AiRoute>>;
  ntfyServer: string;
  ntfyTopic: string;
  ntfyPhotos: boolean;
  pushOn: boolean;
  dailyDigest: boolean;
  managerUrl: string;
  /** 서비스 모드의 AI 중계 서버 주소. 비면 각 AI 회사에 직접 */
  aiBase: string;
}
export const GLOBAL_KEYS: (keyof GlobalSettings)[] = ['managerName', 'provider', 'model', 'geminiModel', 'openaiModel', 'aiRoutes', 'ntfyServer', 'ntfyTopic', 'ntfyPhotos', 'pushOn', 'dailyDigest', 'managerUrl', 'aiBase'];

export function pickGlobal(s: Settings): GlobalSettings {
  const out = {} as Record<string, unknown>;
  for (const k of GLOBAL_KEYS) out[k] = s[k];
  return out as unknown as GlobalSettings;
}

export function defaultGlobal(): GlobalSettings {
  return pickGlobal(defaultSettings());
}

// ---------------------------------------------------------------- Q&A (과외 질문)

export interface QnaAnswer {
  text: string;
  at: number;
  by: 'manager' | 'ai';
}

/**
 * 학생이 보낸 질문. families/{id}/qna/{질문 id} (data = 이 JSON, createdAt, status)
 * 사진은 무거워서 따로 둔다: families/{id}/qnaPhotos/{질문 id} (photo = base64 jpeg)
 */
export interface Question {
  id: string;
  text: string;
  hasPhoto: boolean;
  subject: string;
  createdAt: number;
  deviceId: string;
  /** 선생님이나 AI의 답 (여러 번 이어질 수 있음) */
  answers: QnaAnswer[];
  status: 'open' | 'answered' | 'closed';
  /** 학생이 마지막으로 답을 본 시각 */
  studentSeenAt: number;
}

// ---------------------------------------------------------------- AI 사용량

/** families/{id}/aiUsage/{id} (month = "YYYY-MM", at, data = 이 JSON). 모든 기기가 AI를 부를 때마다 남긴다 */
export interface UsageDoc {
  feature: AiFeature | '';
  provider: AiProvider;
  model: string;
  inTok: number;
  outTok: number;
  at: number;
  deviceId: string;
  source: 'manager' | 'web' | 'android' | 'pc';
}

/** 지금 한국 시간의 시(0~23) */
export function seoulHour(now = Date.now()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false }).format(now)) % 24;
}

/** 이 질문에 AI가 먼저 바로 답할까: 항상 켜 뒀거나, 밤 시간(기본 22시~8시)이거나 */
export function qnaAutoAiNow(s: Pick<Settings, 'qnaAutoAi' | 'qnaAutoNight' | 'qnaNightStart' | 'qnaNightEnd'>, now = Date.now()): boolean {
  if (s.qnaAutoAi) return true;
  if (s.qnaAutoNight === false) return false;
  const start = s.qnaNightStart ?? 22;
  const end = s.qnaNightEnd ?? 8;
  const h = seoulHour(now);
  if (start === end) return false;
  return start < end ? h >= start && h < end : h >= start || h < end;
}
