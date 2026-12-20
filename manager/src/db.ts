import { initializeApp, type FirebaseApp, deleteApp } from 'firebase/app';
import {
  getFirestore,
  doc,
  collection,
  setDoc,
  getDoc,
  onSnapshot,
  query,
  where,
  runTransaction,
  updateDoc,
  type Firestore,
  type DocumentReference,
  getDocs,
  deleteDoc,
  connectFirestoreEmulator,
} from 'firebase/firestore';
import {
  type AppEvent,
  type Command,
  type DeviceStatus,
  type Schedule,
  type Secrets,
  type Settings,
  type Submission,
  type SubmissionData,
  type SubmissionStatus,
  type Review,
  defaultSettings,
  emptyQuiz,
  emptyCommand,
} from './types';
import { addDays, b64urlDecode, b64urlEncode, safeJson } from './util';

export interface LocalConfig {
  projectId: string;
  apiKey: string;
  fid: string;
}

const LS_KEY = 'studymate.config.v1';

/** 다른 기기(Go, Kotlin)가 쓴 문서에는 빈 목록이 null 로 들어 있을 수 있다 */
function normCommand(c: Partial<Command> | null): Command {
  const d = emptyCommand();
  const out = { ...d } as Record<string, unknown>;
  for (const [k, v] of Object.entries(c ?? {})) if (v !== null && v !== undefined) out[k] = v;
  return out as unknown as Command;
}

export function loadLocalConfig(): LocalConfig | null {
  const c = safeJson<LocalConfig | null>(localStorage.getItem(LS_KEY), null);
  return c && c.projectId && c.apiKey && c.fid ? c : null;
}

export function saveLocalConfig(c: LocalConfig | null) {
  if (c) localStorage.setItem(LS_KEY, JSON.stringify(c));
  else localStorage.removeItem(LS_KEY);
}

/** 동생 태블릿/다른 기기에 넘겨줄 연결 코드. Firebase 프로젝트 정보 + 가족 비밀 id. */
export function pairingCode(c: LocalConfig): string {
  return 'SM1.' + b64urlEncode(JSON.stringify({ p: c.projectId, k: c.apiKey, f: c.fid }));
}

export function parsePairingCode(code: string): LocalConfig | null {
  const t = code.trim();
  if (!t.startsWith('SM1.')) return null;
  try {
    const o = JSON.parse(b64urlDecode(t.slice(4)));
    if (o.p && o.k && o.f) return { projectId: o.p, apiKey: o.k, fid: o.f };
  } catch {
    /* fallthrough */
  }
  return null;
}

/** Firebase 콘솔에서 복사한 firebaseConfig 덩어리에서 apiKey, projectId만 뽑는다. */
export function parseFirebaseSnippet(text: string): { apiKey: string; projectId: string } | null {
  const apiKey = /apiKey["']?\s*[:=]\s*["']([^"']+)["']/.exec(text)?.[1];
  const projectId = /projectId["']?\s*[:=]\s*["']([^"']+)["']/.exec(text)?.[1];
  return apiKey && projectId ? { apiKey, projectId } : null;
}

type Unsub = () => void;

export class Db {
  readonly fs: Firestore;
  private app: FirebaseApp;

  constructor(readonly cfg: LocalConfig) {
    this.app = initializeApp({ apiKey: cfg.apiKey, projectId: cfg.projectId }, `studymate-${cfg.fid}`);
    this.fs = getFirestore(this.app);
    // 개발/테스트용: localStorage 에 'studymate.emulator' = 'localhost:8080' 이면 로컬 에뮬레이터에 붙는다
    const emu = localStorage.getItem('studymate.emulator');
    if (emu) {
      const [host, port] = emu.split(':');
      connectFirestoreEmulator(this.fs, host, Number(port));
    }
  }

  async close() {
    await deleteApp(this.app);
  }

  private base() {
    return `families/${this.cfg.fid}`;
  }
  ref(path: string): DocumentReference {
    return doc(this.fs, `${this.base()}/${path}`);
  }

  // ---- JSON 문서 공통 ----
  async readJson<T>(path: string, fallback: T): Promise<T> {
    const snap = await getDoc(this.ref(path));
    return snap.exists() ? safeJson<T>(snap.get('data'), fallback) : fallback;
  }
  async writeJson(path: string, value: unknown, extra: Record<string, unknown> = {}) {
    await setDoc(this.ref(path), { data: JSON.stringify(value), updatedAt: Date.now(), ...extra });
  }
  watchJson<T>(path: string, fallback: T, cb: (v: T, exists: boolean) => void, onErr?: (e: Error) => void): Unsub {
    return onSnapshot(
      this.ref(path),
      (snap) => cb(snap.exists() ? safeJson<T>(snap.get('data'), fallback) : fallback, snap.exists()),
      (e) => onErr?.(e),
    );
  }

  // ---- 설정 ----
  watchSettings(cb: (s: Settings, exists: boolean) => void, onErr?: (e: Error) => void) {
    return this.watchJson<Settings>('config/settings', defaultSettings(), (s, ex) => cb({ ...defaultSettings(), ...s }, ex), onErr);
  }
  async saveSettings(s: Settings) {
    await this.writeJson('config/settings', s);
    await this.bump((c) => c);
  }
  watchSecrets(cb: (s: Secrets) => void) {
    return this.watchJson<Secrets>('config/secrets', { claudeApiKey: '' }, cb);
  }
  async readSecrets(): Promise<Secrets> {
    return this.readJson<Secrets>('config/secrets', { claudeApiKey: '' });
  }
  async saveSecrets(s: Secrets) {
    await this.writeJson('config/secrets', s);
    await this.bump((c) => c);
  }

  // ---- 명령 (잠금/해제/검토 결과). rev 가 올라가면 태블릿이 모든 걸 다시 받아간다 ----
  watchCommand(cb: (c: Command) => void) {
    return this.watchJson<Command>('config/command', emptyCommand(), (c) => cb(normCommand(c)));
  }
  async bump(mutate: (c: Command) => Command | void) {
    const ref = this.ref('config/command');
    await runTransaction(this.fs, async (tx) => {
      const snap = await tx.get(ref);
      const cur = normCommand(snap.exists() ? safeJson<Command>(snap.get('data'), emptyCommand()) : emptyCommand());
      const draft = structuredClone(cur);
      const next = mutate(draft) ?? draft;
      next.rev = cur.rev + 1;
      next.updatedAt = Date.now();
      // 일주일 지난 검토 기록은 정리
      const cutoff = Date.now() - 8 * 86400_000;
      for (const [k, r] of Object.entries(next.reviews)) if (r.at < cutoff) delete next.reviews[k];
      tx.set(ref, { data: JSON.stringify(next), updatedAt: next.updatedAt });
    });
  }
  async setManualLock(locked: boolean, message: string) {
    await this.bump((c) => {
      c.manualLock = { locked, message, at: Date.now() };
    });
  }
  /** 기기 하나만 잠그거나 푼다. */
  async setDeviceLock(deviceId: string, locked: boolean, message: string) {
    await this.bump((c) => {
      c.deviceLocks = { ...c.deviceLocks, [deviceId]: { locked, message, at: Date.now() } };
    });
  }
  async forgiveAll() {
    await this.bump((c) => {
      c.forgiveRev += 1;
      c.manualLock = { locked: false, message: '', at: Date.now() };
      c.deviceLocks = {};
    });
  }

  // ---- 기기 상태 (기기마다 devices/{id} 에 씀) ----
  watchDevices(cb: (list: DeviceStatus[]) => void) {
    return onSnapshot(collection(this.fs, `${this.base()}/devices`), (snap) => {
      const list: DeviceStatus[] = [];
      for (const d of snap.docs) {
        const v = safeJson<DeviceStatus | null>(d.get('data'), null);
        if (v) list.push({ ...v, id: v.id || d.id, kind: v.kind || 'android', name: v.name || '' });
      }
      // 태블릿 먼저, 그다음 PC. 같은 종류는 이름순
      list.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'android' ? -1 : 1));
      cb(list);
    });
  }
  /** 기기 연결 끊기: 그 기기는 다음 동기화 때 스스로 연결을 지운다. */
  async removeDevice(deviceId: string) {
    await this.bump((c) => {
      c.revoked = [...new Set([...(c.revoked ?? []), deviceId])].slice(-50);
      const { [deviceId]: _removed, ...rest } = c.deviceLocks;
      c.deviceLocks = rest;
    });
    await deleteDoc(doc(this.fs, `${this.base()}/devices/${deviceId}`));
  }

  // ---- 일과표 ----
  watchSchedule(date: string, cb: (s: Schedule | null) => void) {
    return this.watchJson<Schedule | null>(`schedules/${date}`, null, (s) => cb(normSchedule(s)));
  }
  async readSchedule(date: string): Promise<Schedule | null> {
    return normSchedule(await this.readJson<Schedule | null>(`schedules/${date}`, null));
  }
  async saveSchedule(s: Schedule) {
    s.updatedAt = Date.now();
    await this.writeJson(`schedules/${s.date}`, s, { date: s.date, source: s.source });
    await this.bump((c) => c);
  }
  async deleteScheduleItemsForDate(date: string) {
    await this.writeJson(`schedules/${date}`, {
      date,
      items: [],
      note: '',
      source: 'manager',
      paperSubmissionId: '',
      updatedAt: Date.now(),
    } satisfies Schedule);
    await this.bump((c) => c);
  }
  async listScheduleDates(): Promise<string[]> {
    const snap = await getDocs(collection(this.fs, `${this.base()}/schedules`));
    return snap.docs.map((d) => d.id).sort();
  }

  // ---- 제출물 ----
  watchSubmissions(date: string, cb: (list: Submission[]) => void) {
    const q = query(collection(this.fs, `${this.base()}/submissions`), where('date', '==', date));
    return onSnapshot(q, (snap) => {
      const list: Submission[] = snap.docs.map((d) => ({
        id: d.id,
        date: d.get('date') ?? date,
        itemId: d.get('itemId') ?? '',
        type: d.get('type') ?? 'photo',
        status: d.get('status') ?? 'submitted',
        createdAt: Number(d.get('createdAt') ?? 0),
        data: safeJson<SubmissionData>(d.get('data'), { title: '', subject: '', attempt: 1 }),
        photo: d.get('photo') ?? '',
      }));
      list.sort((a, b) => b.createdAt - a.createdAt);
      cb(list);
    });
  }

  /** 형의 검토: 제출물 상태를 바꾸고, 태블릿이 알 수 있게 command.reviews 에도 기록한다. */
  async review(sub: Submission, status: Review['status'], comment: string) {
    const data: SubmissionData = { ...sub.data, managerComment: comment };
    await updateDoc(doc(this.fs, `${this.base()}/submissions/${sub.id}`), {
      status: status as SubmissionStatus,
      data: JSON.stringify(data),
    });
    if (sub.type === 'schedule') return;
    await this.bump((c) => {
      c.reviews[`${sub.date}_${sub.itemId}`] = { status, comment, at: Date.now(), submissionId: sub.id };
    });
  }
  async exemptItem(date: string, itemId: string, comment = '형이 면제') {
    await this.bump((c) => {
      c.reviews[`${date}_${itemId}`] = { status: 'exempt', comment, at: Date.now(), submissionId: '' };
    });
  }
  async markScheduleSubmissionApplied(sub: Submission) {
    const data: SubmissionData = { ...sub.data, schedule: sub.data.schedule && { ...sub.data.schedule, applied: true } };
    await updateDoc(doc(this.fs, `${this.base()}/submissions/${sub.id}`), { status: 'approved', data: JSON.stringify(data) });
  }

  // ---- 이벤트 기록 ----
  watchEvents(date: string, cb: (list: AppEvent[]) => void) {
    const q = query(collection(this.fs, `${this.base()}/events`), where('date', '==', date));
    return onSnapshot(q, (snap) => {
      const list: AppEvent[] = snap.docs.map((d) => ({
        id: d.id,
        date: d.get('date') ?? date,
        at: Number(d.get('at') ?? 0),
        type: d.get('type') ?? '',
        text: d.get('text') ?? '',
        deviceId: d.get('deviceId') ?? undefined,
        data: safeJson<Record<string, unknown>>(d.get('data'), {}),
      }));
      list.sort((a, b) => b.at - a.at);
      cb(list);
    });
  }

  /** 처음 연결할 때 Firestore 규칙/권한이 맞는지 확인 (쓰기→읽기). */
  async selfTest(): Promise<void> {
    await setDoc(this.ref('config/ping'), { at: Date.now() });
    const snap = await getDoc(this.ref('config/ping'));
    if (!snap.exists()) throw new Error('읽기 실패');
  }
}

export function upcomingDates(from: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}

/** 예전 앱이나 다른 기기가 쓴 일과표도 열리게 빠진 칸을 채운다 */
function normSchedule(s: Schedule | null): Schedule | null {
  if (!s) return s;
  return {
    ...s,
    items: (s.items ?? []).map((it) => ({ ...it, criteria: it.criteria ?? '', detail: it.detail ?? '', subject: it.subject ?? '', quiz: it.quiz ?? emptyQuiz() })),
  };
}
