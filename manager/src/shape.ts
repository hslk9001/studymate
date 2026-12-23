// 학생 기기가 쓴 기록(기기 상태·제출물·질문·일과표)을 읽는 길목.
// 연결 코드를 뜯어본 사람은 아무 값이나 써 넣을 수 있다. 칸의 종류가 틀리면 기본값으로 바꿔서,
// 망가진 기록 하나 때문에 선생님 화면이 통째로 멈추지 않게 한다.

/** 견본. 함수면 「없어도 되는 칸」, '*' 는 이름이 정해지지 않은 칸들 */
type Tmpl = string | number | boolean | [Tmpl] | (() => Tmpl) | { [k: string]: Tmpl };

/** 지어낸 기록 하나가 수천 줄·수백만 글자여도 화면이 굳지 않게 여기까지만 읽는다 */
const MOST = 300, LONGEST = 20_000;

const kindOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function shape(v: unknown, t: Tmpl): any {
  if (typeof t === 'function') return kindOf(v) === kindOf(t()) ? shape(v, t()) : undefined;
  if (Array.isArray(t)) return Array.isArray(v) ? v.slice(0, MOST).map((x) => shape(x, t[0])) : [];
  if (typeof t !== 'object') return typeof v !== typeof t ? t : typeof v === 'string' ? v.slice(0, LONGEST) : v;
  const o = (kindOf(v) === 'object' ? v : {}) as Record<string, unknown>;
  const each = '*' in t;
  return { ...(each ? {} : o), ...Object.fromEntries(Object.keys(each ? o : t).slice(0, MOST).map((k) => [k, shape(o[k], each ? t['*'] : t[k])])) };
}

const QUIZ_Q = { id: '', type: 'short', q: '', choices: [''] as [string], answer: '', explanation: '' };
const ITEM = {
  id: '',
  start: '',
  end: '',
  title: '',
  subject: '',
  detail: '',
  kind: 'study',
  requirePhoto: false,
  criteria: '',
  quiz: { mode: 'none', count: 3, questions: [QUIZ_Q] as [Tmpl] },
};
export const SCHEDULE: Tmpl = { items: [ITEM], note: '', source: 'student', paperSubmissionId: '', updatedAt: 0 };

export const SUBMISSION: Tmpl = {
  title: '',
  subject: '',
  attempt: 1,
  ai: () => ({ verdict: 'suspicious', score: 0, summary: '', reasons: [''], studentFeedback: '', managerNote: '' }),
  duplicate: () => ({ similarTo: '', distance: 0 }),
  quiz: () => ({ questions: [QUIZ_Q], answers: [''], results: [{ correct: false, feedback: '' }], score: 0, total: 0 }),
  schedule: () => ({ items: [ITEM], applied: false, targetDate: '' }),
  managerComment: () => '',
};

export const QUESTION: Tmpl = {
  text: '',
  hasPhoto: false,
  subject: '',
  createdAt: 0,
  deviceId: '',
  answers: [{ text: '', at: 0, by: 'ai' }],
  status: 'open',
  studentSeenAt: 0,
};

export const USAGE: Tmpl = { feature: '', provider: '', model: '', inTok: 0, outTok: 0, at: 0, deviceId: '', source: '' };

const WINDOW: Tmpl = { at: 0, app: '', label: '', title: '', blocked: () => false };
export const DEVICE: Tmpl = {
  kind: 'android',
  name: '',
  model: '',
  lastSeen: 0,
  appVersion: '',
  battery: -1,
  charging: false,
  locked: false,
  lockReasons: [{ type: '', itemId: '', title: '', since: 0, message: '', source: () => '' }],
  pinOverrideUntil: 0,
  currentItemId: '',
  // 예전 앱이 안 보내는 보호 상태는 「괜찮음」이 아니라 「모름」이라, 칸마다 있는 그대로 둔다
  protections: () => ({ '*': false }),
  pc: () => ({
    protections: { service: false, agent: false, agentKills: 0, studentIsAdmin: false, webview: false, userName: '' },
    activity: { date: '', current: () => WINDOW, idleSec: 0, apps: [{ app: '', label: '', minutes: 0 }], recent: [WINDOW] },
  }),
  today: { date: '', items: { '*': { state: '', attempts: 0, lastVerdict: '', distractions: 0 } } },
  lastCommandRev: 0,
  foregroundApp: '',
  clockSkewSec: () => 0,
  aiApps: () => [{ type: 'app', app: '', label: '', entertainment: false, category: '', reason: '', at: 0 }],
  mode: () => '',
  pinV: () => 0,
};
