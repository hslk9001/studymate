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
  orderBy,
  limit,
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
  type DeviceMode,
  type GlobalSettings,
  type Person,
  type Question,
  type QnaAnswer,
  GLOBAL_KEYS,
  defaultGlobal,
  type DeviceStatus,
  type Schedule,
  type Secrets,
  type Settings,
  type Submission,
  type SubmissionData,
  type UsageDoc,
  type SubmissionStatus,
  type Review,
  defaultSettings,
  emptyQuiz,
  emptyCommand,
} from './types';
import { AI_BASE, isService, passSecrets } from './service';
import { addDays, b64urlDecode, b64urlEncode, dateKey, randomId, safeJson } from './util';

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

/**
 * 학생 기기(태블릿·PC·학생 웹)에 넘겨줄 연결 코드. Firebase 프로젝트 정보 + 그 사람의 비밀 공간 id + 관리 강도.
 * 학생 기기는 자기 공간만 알기 때문에 다른 학생의 기록은 볼 수 없다.
 */
export function pairingCode(c: LocalConfig, mode?: DeviceMode, name?: string): string {
  return 'SM1.' + b64urlEncode(JSON.stringify({ p: c.projectId, k: c.apiKey, f: c.fid, ...(mode ? { m: mode } : {}), ...(name ? { n: name } : {}) }));
}

export function parsePairingCode(code: string): (LocalConfig & { mode?: DeviceMode; name?: string }) | null {
  const t = code.trim();
  if (!t.startsWith('SM1.')) return null;
  try {
    const o = JSON.parse(b64urlDecode(t.slice(4)));
    if (o.p && o.k && o.f) return { projectId: o.p, apiKey: o.k, fid: o.f, mode: o.m, name: o.n };
  } catch {
    /* fallthrough */
  }
  return null;
}

// ---------------------------------------------------------------- 형(매니저) 공간: 사람 목록과 공통 설정

/** 매니저 기기가 기억하는 것: Firebase 프로젝트 + 형 공간(사람 목록) id */
export interface HubConfig {
  projectId: string;
  apiKey: string;
  hubId: string;
}

const HUB_KEY = 'studymate.hub.v1';
const PERSON_KEY = 'studymate.person.v1';

export function loadHubConfig(): HubConfig | null {
  const c = safeJson<HubConfig | null>(localStorage.getItem(HUB_KEY), null);
  return c && c.projectId && c.apiKey && c.hubId ? c : null;
}
export function saveHubConfig(c: HubConfig | null) {
  if (c) localStorage.setItem(HUB_KEY, JSON.stringify(c));
  else {
    localStorage.removeItem(HUB_KEY);
    localStorage.removeItem(PERSON_KEY);
  }
}
export function loadSelectedPerson(): string {
  return localStorage.getItem(PERSON_KEY) ?? '';
}
export function saveSelectedPerson(id: string) {
  if (id) localStorage.setItem(PERSON_KEY, id);
  else localStorage.removeItem(PERSON_KEY);
}

/** 다른 매니저 기기(엄마 아이폰 등)로 같은 사람 목록에 들어가는 코드 */
export function hubCode(h: HubConfig): string {
  return 'SMH1.' + b64urlEncode(JSON.stringify({ p: h.projectId, k: h.apiKey, h: h.hubId }));
}
export function parseHubCode(code: string): HubConfig | null {
  const t = code.trim();
  if (!t.startsWith('SMH1.')) return null;
  try {
    const o = JSON.parse(b64urlDecode(t.slice(5)));
    if (o.p && o.k && o.h) return { projectId: o.p, apiKey: o.k, hubId: o.h };
  } catch {
    /* fallthrough */
  }
  return null;
}

// 서비스 모드: 새 공간에 쓰기 전에 주인(config/meta)을 등록한다 (app.tsx 가 로그인한 선생님으로 채운다)
let spaceClaimer: ((fids: string[]) => Promise<void>) | null = null;
export function setSpaceClaimer(fn: ((fids: string[]) => Promise<void>) | null) {
  spaceClaimer = fn;
}
export async function claimSpaces(fids: string[]) {
  if (spaceClaimer) await spaceClaimer(fids);
}

/** 서비스 모드에서는 공간에 진짜 키를 두지 않고 그 공간의 통행 키와 서버 주소를 둔다 */
function serviceGlobal<T extends { aiBase?: string }>(g: T): T {
  return isService() ? { ...g, aiBase: AI_BASE } : g;
}

export class Hub {
  readonly db: Db;
  private dbs = new Map<string, Db>();

  constructor(readonly cfg: HubConfig) {
    this.db = new Db({ projectId: cfg.projectId, apiKey: cfg.apiKey, fid: cfg.hubId });
  }

  /** 사람 한 명의 공간 */
  person(id: string): Db {
    let d = this.dbs.get(id);
    if (!d) {
      d = new Db({ projectId: this.cfg.projectId, apiKey: this.cfg.apiKey, fid: id });
      this.dbs.set(id, d);
    }
    return d;
  }

  async close() {
    for (const d of this.dbs.values()) await d.close().catch(() => {});
    this.dbs.clear();
    await this.db.close();
  }

  watchPeople(cb: (list: Person[], exists: boolean) => void, onErr?: (e: Error) => void): Unsub {
    return this.db.watchJson<{ people: Person[] }>('config/people', { people: [] }, (v, ex) => cb(v.people ?? [], ex), onErr);
  }
  async readPeople(): Promise<Person[]> {
    return (await this.db.readJson<{ people: Person[] }>('config/people', { people: [] })).people ?? [];
  }
  async savePeople(people: Person[]) {
    await this.db.writeJson('config/people', { people });
  }

  watchGlobal(cb: (g: GlobalSettings) => void): Unsub {
    return this.db.watchJson<GlobalSettings>('config/global', defaultGlobal(), (g) => cb({ ...defaultGlobal(), ...g }));
  }
  async readGlobal(): Promise<GlobalSettings> {
    return { ...defaultGlobal(), ...(await this.db.readJson<Partial<GlobalSettings>>('config/global', {})) };
  }
  watchSecrets(cb: (s: Secrets) => void): Unsub {
    return this.db.watchJson<Secrets>('config/secrets', { claudeApiKey: '' }, cb);
  }
  readSecrets(): Promise<Secrets> {
    return this.db.readSecrets();
  }

  /** 공통 설정·키를 저장하고 모든 사람 공간에 복사한다 (기기는 자기 공간만 읽으므로) */
  async saveGlobal(g: GlobalSettings, secrets?: Secrets) {
    g = serviceGlobal(g);
    if (isService()) secrets = passSecrets(this.cfg.hubId);
    await this.db.writeJson('config/global', g);
    if (secrets) await this.db.writeJson('config/secrets', secrets);
    const people = await this.readPeople();
    const sec = secrets ?? (await this.readSecrets());
    await Promise.all(people.map((p) => this.pushGlobal(p.id, g, sec)));
  }

  async pushGlobal(personId: string, g?: GlobalSettings, sec?: Secrets) {
    const d = this.person(personId);
    const glob = serviceGlobal(g ?? (await this.readGlobal()));
    const s = { ...defaultSettings(), ...(await d.readJson<Partial<Settings>>('config/settings', {})) };
    for (const k of GLOBAL_KEYS) (s as unknown as Record<string, unknown>)[k] = glob[k];
    await d.writeJson('config/settings', s);
    await d.writeJson('config/secrets', isService() ? passSecrets(personId) : (sec ?? (await this.readSecrets())));
    await d.bump((c) => c);
  }

  /** 새 사람: 비밀 공간을 만들고 기본 규칙 + 공통 설정을 넣는다 */
  async addPerson(name: string, kind: Person['kind'], defaultMode: DeviceMode, base?: Partial<Settings>): Promise<Person> {
    const p: Person = { id: randomId(28), name: name.trim() || '학생', kind, defaultMode, createdAt: Date.now() };
    await claimSpaces([p.id]);
    const d = this.person(p.id);
    const s: Settings = { ...defaultSettings(), ...(base ?? {}), studentName: p.name };
    // 과외 학생은 기본으로 잠금 없이, PIN 없이 시작
    if (kind === 'tutee') s.pcFollowTablet = false;
    await d.writeJson('config/settings', s);
    await this.savePeople([...(await this.readPeople()), p]);
    await this.pushGlobal(p.id);
    return p;
  }

  async updatePerson(id: string, patch: Partial<Omit<Person, 'id'>>) {
    const list = await this.readPeople();
    await this.savePeople(list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    if (patch.name) {
      const d = this.person(id);
      const s = { ...defaultSettings(), ...(await d.readJson<Partial<Settings>>('config/settings', {})) };
      await d.writeJson('config/settings', { ...s, studentName: patch.name });
      await d.bump((c) => c);
    }
  }

  /** 목록에서만 뺀다 (기록은 남는다). 그 사람 기기는 모두 연결을 끊는다 */
  async removePerson(id: string) {
    const d = this.person(id);
    const devs = await d.listDeviceIds();
    for (const dev of devs) await d.removeDevice(dev).catch(() => {});
    await this.savePeople((await this.readPeople()).filter((p) => p.id !== id));
  }
}

/**
 * 예전(사람 한 명) 매니저 → 사람 목록 매니저로 옮기기.
 * 예전 가족 공간은 그대로 첫 번째 사람이 된다. 동생 기기는 다시 연결할 필요가 없다.
 */
export async function migrateLegacy(old: LocalConfig): Promise<HubConfig> {
  const hub: HubConfig = { projectId: old.projectId, apiKey: old.apiKey, hubId: randomId(28) };
  const h = new Hub(hub);
  try {
    await claimSpaces([hub.hubId, old.fid]);
    const d = h.person(old.fid);
    const s = { ...defaultSettings(), ...(await d.readJson<Partial<Settings>>('config/settings', {})) };
    const sec = await d.readSecrets();
    const g = { ...defaultGlobal() } as Record<string, unknown>;
    for (const k of GLOBAL_KEYS) g[k] = s[k];
    await h.db.writeJson('config/global', g);
    await h.db.writeJson('config/secrets', isService() ? passSecrets(hub.hubId) : sec);
    await h.savePeople([{ id: old.fid, name: s.studentName || '동생', kind: 'family', defaultMode: 'strong', createdAt: Date.now() }]);
  } finally {
    await h.close();
  }
  return hub;
}

/** Firebase 콘솔에서 복사한 firebaseConfig 덩어리에서 apiKey, projectId만 뽑는다. */
export function parseFirebaseSnippet(text: string): { apiKey: string; projectId: string } | null {
  const apiKey = /apiKey["']?\s*[:=]\s*["']([^"']+)["']/.exec(text)?.[1];
  const projectId = /projectId["']?\s*[:=]\s*["']([^"']+)["']/.exec(text)?.[1];
  return apiKey && projectId ? { apiKey, projectId } : null;
}

type Unsub = () => void;

// 같은 Firebase 프로젝트의 공간(사람)들은 Firestore 연결 하나를 같이 쓴다.
// 사람마다 따로 열면 연결이 너무 많아져서 브라우저가 기다리게 된다.
interface SharedFs {
  app: FirebaseApp;
  fs: Firestore;
  refs: number;
}
const sharedFs = new Map<string, SharedFs>();
let appSeq = 0;

function acquireFs(cfg: { projectId: string; apiKey: string }): SharedFs {
  const key = `${cfg.projectId}|${cfg.apiKey}`;
  let s = sharedFs.get(key);
  if (!s) {
    const app = initializeApp({ apiKey: cfg.apiKey, projectId: cfg.projectId }, `studymate-${++appSeq}`);
    const fs = getFirestore(app);
    // 개발/테스트용: localStorage 에 'studymate.emulator' = 'localhost:8080' 이면 로컬 에뮬레이터에 붙는다
    const emu = localStorage.getItem('studymate.emulator');
    if (emu) {
      const [host, port] = emu.split(':');
      connectFirestoreEmulator(fs, host, Number(port));
    }
    s = { app, fs, refs: 0 };
    sharedFs.set(key, s);
  }
  s.refs++;
  return s;
}

async function releaseFs(cfg: { projectId: string; apiKey: string }) {
  const key = `${cfg.projectId}|${cfg.apiKey}`;
  const s = sharedFs.get(key);
  if (!s) return;
  if (--s.refs > 0) return;
  sharedFs.delete(key);
  await deleteApp(s.app);
}

export class Db {
  readonly fs: Firestore;
  private closed = false;

  constructor(readonly cfg: LocalConfig) {
    this.fs = acquireFs(cfg).fs;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await releaseFs(this.cfg);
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

  // ---- AI 사용량 ----
  async addUsage(u: Omit<UsageDoc, 'deviceId' | 'source'>, deviceId: string, source: UsageDoc['source']) {
    const at = u.at || Date.now();
    const d: UsageDoc = { ...u, at, deviceId, source };
    await setDoc(this.ref(`aiUsage/${randomId(20)}`), { month: dateKey(new Date(at)).slice(0, 7), at, data: JSON.stringify(d) });
  }
  /** 한 달(YYYY-MM) 사용량 */
  async readUsage(month: string): Promise<UsageDoc[]> {
    const snap = await getDocs(query(collection(this.fs, `${this.base()}/aiUsage`), where('month', '==', month)));
    return snap.docs.map((d) => safeJson<UsageDoc | null>(d.get('data'), null)).filter((x): x is UsageDoc => !!x);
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
  async setDeviceMode(deviceId: string, mode: DeviceMode) {
    await this.bump((c) => {
      c.deviceModes = { ...(c.deviceModes ?? {}), [deviceId]: mode };
    });
  }
  async listDeviceIds(): Promise<string[]> {
    const snap = await getDocs(collection(this.fs, `${this.base()}/devices`));
    return snap.docs.map((d) => d.id);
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
  /** 여러 날 일과표 (date IN, 30개씩 나눠 묻는다) */
  async readSchedulesIn(dates: string[]): Promise<Schedule[]> {
    const out: Schedule[] = [];
    for (let i = 0; i < dates.length; i += 30) {
      const snap = await getDocs(query(collection(this.fs, `${this.base()}/schedules`), where('date', 'in', dates.slice(i, i + 30))));
      for (const d of snap.docs) {
        const s = safeJson<Schedule | null>(d.get('data'), null);
        if (s) out.push({ ...s, date: s.date || d.id });
      }
    }
    return out;
  }
  /** 여러 날 일과표를 한 번에 (기기에 알리는 bump 는 한 번만) */
  async saveSchedules(list: Schedule[]) {
    const now = Date.now();
    for (const s of list) {
      s.updatedAt = now;
      await this.writeJson(`schedules/${s.date}`, s, { date: s.date, source: s.source });
    }
    if (list.length) await this.bump((c) => c);
  }
  async deleteScheduleItemsForDate(date: string) {
    await this.writeJson(`schedules/${date}`, {
      date,
      items: [],
      note: '',
      source: 'manager',
      paperSubmissionId: '',
      updatedAt: Date.now(),
    } satisfies Schedule, { date, source: 'manager' });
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

  /** 학생 웹앱: 제출물 올리기 (태블릿 Remote.submission 과 같은 모양) */
  async saveSubmission(sub: Submission) {
    await setDoc(this.ref(`submissions/${sub.id}`), {
      date: sub.date,
      itemId: sub.itemId,
      type: sub.type,
      status: sub.status,
      data: JSON.stringify(sub.data),
      photo: sub.photo,
      createdAt: sub.createdAt,
    });
  }

  /** 학생 웹앱: 기록 남기기 (태블릿 Remote.event 와 같은 모양) */
  async addEvent(type: string, text: string, data: Record<string, unknown> = {}, deviceId = '') {
    const at = Date.now();
    await setDoc(this.ref(`events/${randomId(20)}`), { date: dateKey(new Date(at)), type, text, data: JSON.stringify(data), deviceId, at });
  }

  /** 학생 웹앱: 기기 상태 올리기 */
  async saveDeviceStatus(d: DeviceStatus) {
    await this.writeJson(`devices/${d.id}`, d);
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

  // ---- Q&A ----
  watchQuestions(cb: (list: Question[]) => void, max = 60) {
    const q = query(collection(this.fs, `${this.base()}/qna`), orderBy('createdAt', 'desc'), limit(max));
    return onSnapshot(q, (snap) => {
      const list = snap.docs
        .map((d) => normQuestion(safeJson<Partial<Question> | null>(d.get('data'), null), d.id))
        .filter((x): x is Question => !!x);
      list.sort((a, b) => b.createdAt - a.createdAt);
      cb(list);
    });
  }
  async saveQuestion(q: Question, photo?: string) {
    if (photo) await setDoc(doc(this.fs, `${this.base()}/qnaPhotos/${q.id}`), { photo, createdAt: q.createdAt });
    await setDoc(doc(this.fs, `${this.base()}/qna/${q.id}`), {
      data: JSON.stringify({ ...q, hasPhoto: q.hasPhoto || !!photo }),
      status: q.status,
      createdAt: q.createdAt,
      updatedAt: Date.now(),
    });
  }
  async readQuestionPhoto(id: string): Promise<string> {
    const snap = await getDoc(doc(this.fs, `${this.base()}/qnaPhotos/${id}`));
    return snap.exists() ? String(snap.get('photo') ?? '') : '';
  }
  async answerQuestion(q: Question, a: QnaAnswer, close = false) {
    await this.saveQuestion({ ...q, answers: [...q.answers, a], status: close ? 'closed' : 'answered' });
    await this.bump((c) => c);
  }
  async deleteQuestion(id: string) {
    await deleteDoc(doc(this.fs, `${this.base()}/qna/${id}`));
    await deleteDoc(doc(this.fs, `${this.base()}/qnaPhotos/${id}`)).catch(() => {});
  }

  // ---- 주간 리포트 (읽기만) ----
  /**
   * 여러 날의 제출물을 사진(photo) 없이 가져온다. 사진이 커서 일주일치를 다 받으면 수십 MB라,
   * Firestore REST runQuery 의 select 로 필요한 필드만 받는다. 안 되면 SDK 로 통째로 받는다.
   */
  async readSubmissionsLite(dates: string[]): Promise<Omit<Submission, 'photo'>[]> {
    if (dates.length === 0) return [];
    const toSub = (id: string, f: (k: string) => unknown, date: string): Omit<Submission, 'photo'> => ({
      id,
      date: String(f('date') ?? date),
      itemId: String(f('itemId') ?? ''),
      type: (f('type') as Submission['type']) ?? 'photo',
      status: (f('status') as SubmissionStatus) ?? 'submitted',
      createdAt: Number(f('createdAt') ?? 0),
      data: safeJson<SubmissionData>(f('data'), { title: '', subject: '', attempt: 1 }),
    });
    try {
      const emu = localStorage.getItem('studymate.emulator');
      const root = emu ? `http://${emu}/v1` : 'https://firestore.googleapis.com/v1';
      const parent = `projects/${this.cfg.projectId}/databases/(default)/documents/${this.base()}`;
      const out: Omit<Submission, 'photo'>[] = [];
      // IN 은 한 번에 30개까지
      for (let i = 0; i < dates.length; i += 30) {
        const chunk = dates.slice(i, i + 30);
        const res = await fetch(`${root}/${parent}:runQuery${emu ? '' : `?key=${encodeURIComponent(this.cfg.apiKey)}`}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'submissions' }],
              where: { fieldFilter: { field: { fieldPath: 'date' }, op: 'IN', value: { arrayValue: { values: chunk.map((d) => ({ stringValue: d })) } } } },
              select: { fields: ['date', 'itemId', 'type', 'status', 'createdAt', 'data'].map((fieldPath) => ({ fieldPath })) },
            },
          }),
        });
        if (!res.ok) throw new Error(`runQuery ${res.status}`);
        const rows = (await res.json()) as { document?: { name: string; fields?: Record<string, RestValue> } }[];
        for (const r of rows) {
          if (!r.document) continue;
          const fields = r.document.fields ?? {};
          out.push(toSub(r.document.name.split('/').pop() ?? '', (k) => restValue(fields[k]), chunk[0]));
        }
      }
      return out;
    } catch {
      const out: Omit<Submission, 'photo'>[] = [];
      for (let i = 0; i < dates.length; i += 30) {
        const snap = await getDocs(query(collection(this.fs, `${this.base()}/submissions`), where('date', 'in', dates.slice(i, i + 30))));
        for (const d of snap.docs) out.push(toSub(d.id, (k) => d.get(k), dates[i]));
      }
      return out;
    }
  }
  // ---- 오답 노트 ----
  /** 「이제 알아요」를 누른 문제 key 들 */
  async readKnownNotes(): Promise<Set<string>> {
    const snap = await getDocs(collection(this.fs, `${this.base()}/notebook`));
    return new Set(snap.docs.filter((d) => d.get('state') === 'known').map((d) => d.id));
  }
  async markNote(key: string, known: boolean, deviceId: string) {
    await setDoc(this.ref(`notebook/${key}`), { data: '{}', state: known ? 'known' : '', by: deviceId, updatedAt: Date.now() });
  }

  async readEvents(dates: string[]): Promise<AppEvent[]> {
    const out: AppEvent[] = [];
    for (let i = 0; i < dates.length; i += 30) {
      const snap = await getDocs(query(collection(this.fs, `${this.base()}/events`), where('date', 'in', dates.slice(i, i + 30))));
      for (const d of snap.docs)
        out.push({
          id: d.id,
          date: d.get('date') ?? '',
          at: Number(d.get('at') ?? 0),
          type: d.get('type') ?? '',
          text: d.get('text') ?? '',
          deviceId: d.get('deviceId') ?? undefined,
          data: safeJson<Record<string, unknown>>(d.get('data'), {}),
        });
    }
    return out.sort((a, b) => a.at - b.at);
  }
  async readQuestionsBetween(from: number, to: number): Promise<Question[]> {
    const snap = await getDocs(query(collection(this.fs, `${this.base()}/qna`), where('createdAt', '>=', from), where('createdAt', '<', to)));
    return snap.docs
      .map((d) => normQuestion(safeJson<Partial<Question> | null>(d.get('data'), null), d.id))
      .filter((x): x is Question => !!x)
      .sort((a, b) => a.createdAt - b.createdAt);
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

type RestValue = { stringValue?: string; integerValue?: string; doubleValue?: number; booleanValue?: boolean; nullValue?: null };
function restValue(v: RestValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.booleanValue !== undefined) return v.booleanValue;
  return undefined;
}

function normQuestion(q: Partial<Question> | null, id: string): Question | null {
  if (!q) return null;
  return {
    id: q.id || id,
    text: q.text ?? '',
    hasPhoto: !!q.hasPhoto,
    subject: q.subject ?? '',
    createdAt: Number(q.createdAt ?? 0),
    deviceId: q.deviceId ?? '',
    answers: q.answers ?? [],
    status: q.status ?? 'open',
    studentSeenAt: Number(q.studentSeenAt ?? 0),
  };
}
