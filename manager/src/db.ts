import { initializeApp, getApps, type FirebaseApp, deleteApp } from 'firebase/app';
import {
  getFirestore,
  doc,
  collection,
  setDoc as fsSetDoc,
  getDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  runTransaction as fsRunTransaction,
  updateDoc as fsUpdateDoc,
  type Firestore,
  type DocumentReference,
  type Transaction,
  getDocs,
  getDocsFromServer,
  writeBatch,
  deleteDoc as fsDeleteDoc,
  deleteField,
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
  type ServiceAi,
  AI_FEATURES,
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
  emptyCommand,
} from './types';
import { upgradeModels } from './models';
import { AI_BASE, authAppName, isService, passSecrets, SERVICE_PROJECT } from './service';
import { addDays, b64urlDecode, b64urlEncode, dateKey, devFlag, randomId, safeJson, saving } from './util';
import { type Key, keyOf, newKey, open, sealFields } from './e2ee';
import { DEVICE, QUESTION, SCHEDULE, shape, SUBMISSION, USAGE } from './shape';

const setDoc = ((...a: Parameters<typeof fsSetDoc>) => saving(fsSetDoc(...a))) as typeof fsSetDoc;
const updateDoc = ((...a: Parameters<typeof fsUpdateDoc>) => saving(fsUpdateDoc(...a))) as typeof fsUpdateDoc;
const deleteDoc = ((...a: Parameters<typeof fsDeleteDoc>) => saving(fsDeleteDoc(...a))) as typeof fsDeleteDoc;
const runTransaction = ((...a: Parameters<typeof fsRunTransaction>) => saving(fsRunTransaction(...a))) as typeof fsRunTransaction;

export interface LocalConfig {
  projectId: string;
  apiKey: string;
  fid: string;
  /** 종단간 암호화 키 (base64url). 없으면 예전처럼 잠그지 않는다 */
  key?: string;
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
  return 'SM1.' + b64urlEncode(JSON.stringify({ p: c.projectId, k: c.apiKey, f: c.fid, ...(c.key ? { x: c.key } : {}), ...(mode ? { m: mode } : {}), ...(name ? { n: name } : {}) }));
}

/** 남이 지어낸 코드로 앱이 망가지거나, 서비스 앱이 다른 사람의 Firebase 에 붙지 않게 */
function sane(projectId: unknown, apiKey: unknown, space: unknown): boolean {
  const ok = [projectId, apiKey, space].every((v) => typeof v === 'string' && /^[\w.:-]{1,128}$/.test(v));
  return ok && String(space).length >= 24 && (!isService() || projectId === SERVICE_PROJECT);
}

export function parsePairingCode(code: string): (LocalConfig & { mode?: DeviceMode; name?: string }) | null {
  const t = code.trim();
  if (!t.startsWith('SM1.')) return null;
  try {
    const o = JSON.parse(b64urlDecode(t.slice(4)));
    if (sane(o.p, o.k, o.f)) return { projectId: o.p, apiKey: o.k, fid: o.f, mode: o.m, name: o.n, ...(keyOf(o.x) ? { key: o.x } : {}) };
  } catch {
    /* fallthrough */
  }
  return null;
}

// ---------------------------------------------------------------- 선생님(매니저) 공간: 사람 목록과 공통 설정

/** 매니저 기기가 기억하는 것: Firebase 프로젝트 + 선생님 공간(사람 목록) id */
export interface HubConfig {
  projectId: string;
  apiKey: string;
  hubId: string;
  /** 사람 목록 공간의 암호화 키. 사람마다의 키는 그 목록 안(잠긴 채)에 있다 */
  key?: string;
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
    // 학생 공간 id(비밀 값)가 이름에 들어 있는 표시도 남기지 않는다
    for (const k of Object.keys(localStorage)) if (k.startsWith('studymate.photoScan.')) localStorage.removeItem(k);
  }
}
export function loadSelectedPerson(): string {
  return localStorage.getItem(PERSON_KEY) ?? '';
}
export function saveSelectedPerson(id: string) {
  if (id) localStorage.setItem(PERSON_KEY, id);
  else localStorage.removeItem(PERSON_KEY);
}

/** 다른 매니저 기기(보호자 휴대폰 등)로 같은 사람 목록에 들어가는 코드 */
export function hubCode(h: HubConfig): string {
  return 'SMH1.' + b64urlEncode(JSON.stringify({ p: h.projectId, k: h.apiKey, h: h.hubId, ...(h.key ? { x: h.key } : {}) }));
}
export function parseHubCode(code: string): HubConfig | null {
  const t = code.trim();
  if (!t.startsWith('SMH1.')) return null;
  try {
    const o = JSON.parse(b64urlDecode(t.slice(5)));
    if (sane(o.p, o.k, o.h)) return { projectId: o.p, apiKey: o.k, hubId: o.h, ...(keyOf(o.x) ? { key: o.x } : {}) };
  } catch {
    /* fallthrough */
  }
  return null;
}

// 서비스 모드: 새 공간에 쓰기 전에 주인(config/meta)을 등록한다 (app.tsx 가 로그인한 선생님으로 채운다)
type SpaceClaimer = (fids: string[], hubId: string) => Promise<void>;
let spaceClaimer: SpaceClaimer | null = null;
export function setSpaceClaimer(fn: SpaceClaimer | null) {
  spaceClaimer = fn;
}
export async function claimSpaces(fids: string[], hubId: string) {
  if (spaceClaimer) await spaceClaimer(fids, hubId);
}

/** 서비스 모드에서는 공간에 진짜 키를 두지 않고 그 공간의 통행 키와 서버 주소를 둔다 */
function serviceGlobal<T extends { aiBase?: string }>(g: T): T {
  return isService() ? { ...g, aiBase: AI_BASE } : g;
}

interface PeopleDoc {
  people: Person[];
  parked?: Person[];
}

/** 공간 안에서 기록이 쌓이는 곳: 매니저·학생 웹·태블릿(Remote.kt, Sync.kt)·PC(guard.go)가 쓰는 곳 전부 */
const COLS = ['config', 'schedules', 'submissions', 'events', 'qna', 'qnaPhotos', 'notebook', 'devices', 'aiUsage', 'digests', 'reports'];

/** 고장 나거나 나쁜 마음을 먹은 기기가 기록을 쏟아부어도 앱이 열리게, 한 번에 읽는 개수의 상한 (평소 하루 인증은 많아야 수십 개) */
const FLOOD = 500;

export class Hub {
  readonly db: Db;
  private dbs = new Map<string, Db>();

  private keys = new Map<string, string>();
  /** 운영자가 내보낸 학생. 공간이 막혀 있어서 사람 목록에서 빼 두고, 되돌리면 다시 넣는다 (키를 잃지 않게 따로 보관) */
  parked: Person[] = [];

  constructor(readonly cfg: HubConfig) {
    this.db = new Db({ projectId: cfg.projectId, apiKey: cfg.apiKey, fid: cfg.hubId, key: cfg.key });
  }

  /** 사람 한 명의 공간 */
  person(id: string): Db {
    let d = this.dbs.get(id);
    if (!d) {
      d = new Db({ projectId: this.cfg.projectId, apiKey: this.cfg.apiKey, fid: id, key: this.keys.get(id) });
      this.dbs.set(id, d);
    }
    return d;
  }

  /** 사람 목록을 읽을 때마다 그 사람들의 키를 기억한다 (먼저 열린 공간에도 채워 준다) */
  private learnKeys(people: Person[]) {
    for (const p of people) {
      if (!p.key) continue;
      this.keys.set(p.id, p.key);
      this.dbs.get(p.id)?.setKey(p.key);
    }
    return people;
  }

  async close() {
    for (const d of this.dbs.values()) await d.close().catch(() => {});
    this.dbs.clear();
    await this.db.close();
  }

  watchPeople(cb: (list: Person[], exists: boolean) => void, onErr?: (e: Error) => void): Unsub {
    return this.db.watchJson<PeopleDoc>('config/people', { people: [] }, (v, ex) => cb(this.learn(v), ex), onErr);
  }
  async readPeople(): Promise<Person[]> {
    return this.learn(await this.db.readJson<PeopleDoc>('config/people', { people: [] }));
  }
  private learn(v: PeopleDoc): Person[] {
    this.parked = v.parked ?? [];
    this.learnKeys(this.parked);
    return this.learnKeys(v.people ?? []);
  }
  private peopleDoc(people: Person[]): PeopleDoc {
    return { people, ...(this.parked.length ? { parked: this.parked } : {}) };
  }
  async savePeople(people: Person[]) {
    await this.db.writeJson('config/people', this.peopleDoc(people));
  }
  /** 서버의 지금 목록을 읽어서 고친다. 옛 목록으로 덮어쓰면 다른 기기에서 넣은 학생이 열쇠까지 사라진다 */
  private async editPeople(change: (people: Person[]) => Person[]) {
    await this.db.editJson<PeopleDoc>('config/people', { people: [] }, (v) => this.peopleDoc(change(this.learn(v))));
  }

  /** 서비스 모드: 운영자가 내보내거나 되돌린 학생을 사람 목록에 맞춘다 */
  async syncBlocked() {
    if (this.db.wiped) return;
    const people = await this.readPeople();
    const blocked = new Set<string>();
    const removed = new Set<string>(); // 지우다가 목록에서 빼기 전에 끊긴 학생
    await Promise.all(
      [...people, ...this.parked].map(async (p) => {
        const b = (await getDoc(this.person(p.id).ref('config/meta'))).get('blocked');
        if (b) (b === 'removed' ? removed : blocked).add(p.id);
      }),
    );
    if (!removed.size && !people.some((p) => blocked.has(p.id)) && this.parked.every((p) => blocked.has(p.id))) return;
    await this.editPeople((now) => {
      const all = [...now, ...this.parked].filter((p) => !removed.has(p.id));
      this.parked = all.filter((p) => blocked.has(p.id));
      return all.filter((p) => !blocked.has(p.id));
    });
  }
  /** 학생들의 막힘 표시가 바뀔 때마다 부른다 */
  watchBlocked(people: Person[], cb: () => void): Unsub {
    const offs = [...people, ...this.parked].map((p) => {
      let was: string | null = null;
      return this.person(p.id).watchBlocked((now) => {
        if (was !== null && was !== now) cb();
        was = now;
      });
    });
    return () => offs.forEach((f) => f());
  }

  /** 총괄 페이지에 보일 이름표: 호칭과 학생 이름·종류만. 잠그지 않는다 (대화·사진·일과표는 넣지 않는다) */
  async saveRoster() {
    const [people, g] = [await this.readPeople(), await this.readGlobal()];
    await setDoc(this.db.ref('config/roster'), {
      title: g.managerName,
      people: [...people, ...this.parked].map((p) => ({ id: p.id, name: p.name, kind: p.kind, mode: p.defaultMode })),
      at: Date.now(),
    });
  }

  /** 운영자가 고른 AI. 아직 안 골랐으면 null */
  watchServiceAi(cb: (ai: ServiceAi | null) => void): Unsub {
    return onSnapshot(
      doc(this.db.fs, 'service/ai'),
      (s) => cb((s.data() as ServiceAi | undefined) ?? null),
      () => cb(null),
    );
  }
  /** 운영자가 고른 AI 를 모든 학생 공간에 맞춘다 (기기는 자기 공간의 설정만 읽는다) */
  async applyServiceAi(ai: ServiceAi | null) {
    if (!ai) return this.refreshModels();
    const pick = (x: ServiceAi) => ({
      provider: x.provider,
      model: x.model,
      geminiModel: x.geminiModel,
      openaiModel: x.openaiModel,
      aiRoutes: Object.fromEntries(AI_FEATURES.flatMap(({ id }) => (x.aiRoutes?.[id] ? [[id, { provider: x.aiRoutes[id].provider, model: x.aiRoutes[id].model }]] : []))),
    });
    const g = await this.readGlobal();
    if (JSON.stringify(pick(g)) !== JSON.stringify(pick(ai))) await this.saveGlobal({ ...g, ...pick(ai) });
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
    await this.db.editJson('config/global', g, () => g);
    if (secrets) await this.db.writeJson('config/secrets', secrets);
    const people = await this.readPeople();
    const sec = secrets ?? (await this.readSecrets());
    await Promise.all(people.map((p) => this.pushGlobal(p.id, g, sec)));
  }

  /** 운영자가 아직 AI 를 고르지 않았을 때: 저장된 예전 모델을 현행으로 올려 준다 */
  async refreshModels() {
    if (!isService()) return;
    const g = upgradeModels(await this.readGlobal());
    if (g) await this.saveGlobal(g);
  }

  async pushGlobal(personId: string, g?: GlobalSettings, sec?: Secrets) {
    const d = this.person(personId);
    if (d.wiped) return;
    const glob = serviceGlobal(g ?? (await this.readGlobal()));
    await d.writeJson('config/secrets', isService() ? passSecrets(personId) : (sec ?? (await this.readSecrets())));
    await d.saveSettings(Object.fromEntries(GLOBAL_KEYS.map((k) => [k, glob[k]])));
  }

  /** 새 사람: 비밀 공간을 만들고 기본 규칙 + 공통 설정을 넣는다 */
  async addPerson(name: string, kind: Person['kind'], defaultMode: DeviceMode, base?: Partial<Settings>): Promise<Person> {
    // 사람 목록이 잠겨 있으면 새 사람도 처음부터 잠근다 (키는 잠긴 목록에만 저장된다)
    const p: Person = { id: randomId(28), name: name.trim() || '학생', kind, defaultMode, createdAt: Date.now(), ...(this.cfg.key ? { key: newKey() } : {}) };
    if (p.key) this.keys.set(p.id, p.key);
    await claimSpaces([p.id], this.cfg.hubId);
    const d = this.person(p.id);
    const s: Settings = { ...defaultSettings(), ...(base ?? {}), studentName: p.name };
    // 과외 학생은 기본으로 잠금 없이, PIN 없이 시작
    if (kind === 'tutee') s.pcFollowTablet = false;
    await d.writeJson('config/settings', s);
    await this.pushGlobal(p.id);
    // 목록에는 맨 끝에 넣는다: 중간에 끊겨서 다시 눌러도 같은 학생이 둘이 되지 않게
    await this.editPeople((list) => [...list, p]);
    return p;
  }

  async updatePerson(id: string, patch: Partial<Omit<Person, 'id'>>) {
    await this.editPeople((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    if (patch.name) await this.person(id).saveSettings({ studentName: patch.name });
  }

  /**
   * 종단간 암호화 켜기: 사람 목록 공간과 모든 사람 공간의 기록을 새 키로 잠근다. 새 HubConfig 를 돌려준다 (저장은 부르는 쪽).
   * 순서가 중요하다: 목록을 먼저 잠그고, 사람 키를 (잠긴) 목록에 저장한 다음에 사람 공간을 잠근다.
   * 그래야 중간에 끊겨도 키를 잃지 않고, 다시 누르면 이어서 한다.
   */
  async encryptAll(onStep?: (done: number, total: number) => void): Promise<HubConfig> {
    const hubKey = this.cfg.key ?? newKey();
    const people = (await this.readPeople()).map((p) => (p.key ? p : { ...p, key: newKey() }));
    if (!this.db.encrypted) await this.db.reseal(hubKey);
    this.cfg.key = hubKey;
    await this.savePeople(people);
    this.learnKeys(people);
    let done = 0;
    for (const p of people) {
      onStep?.(done, people.length);
      await this.person(p.id).reseal(p.key!);
      done++;
    }
    onStep?.(done, people.length);
    return { ...this.cfg, key: hubKey };
  }

  /**
   * 연결 코드가 새 나갔을 때: 기록을 새 비밀 공간(새 id, 새 키)으로 옮기고 옛 공간을 닫는다.
   * 옛 코드로는 아무것도 못 읽고, 기기는 새 코드로 다시 연결해야 한다.
   */
  async renewPerson(id: string, onMoved: (newId: string) => void): Promise<void> {
    await this.readPeople();
    await this.person(id).readJson('config/settings', {}); // 키가 틀리면 여기서 멈춘다 (못 푸는 기록은 옮길 수 없다)
    const next: Pick<Person, 'id' | 'key'> = { id: randomId(28), ...(this.cfg.key ? { key: newKey() } : {}) };
    if (next.key) this.keys.set(next.id, next.key);
    await claimSpaces([next.id], this.cfg.hubId);
    await this.person(id).copyTo(this.person(next.id));
    await this.pushGlobal(next.id);
    // 옛 공간을 닫다가 끊겨도 목록에 남아서 「이 사람 지우기」로 마저 닫을 수 있다
    await this.editPeople((list) => list.flatMap((p) => (p.id === id ? [{ ...p, email: '', ...next }, { ...p, name: `${p.name} (옛 연결)` }] : [p])));
    onMoved(next.id);
    await this.removePerson(id);
  }

  /**
   * 서비스 모드에서 매니저 코드가 새 나갔거나 매니저 기기를 잃어버렸을 때: 사람 목록을 새 공간·새 키로 옮기고 옛 공간을 닫는다.
   * onCopied: 공동 관리자를 내보내고 계정에 새 링크를 저장한다. 거기까지 안 되면 옛 목록이 그대로 산다.
   */
  async renewHub(onCopied: (next: HubConfig, fids: string[]) => Promise<void>): Promise<HubConfig> {
    const people = await this.readPeople();
    const fids = [...people, ...this.parked].map((p) => p.id);
    const next: HubConfig = { ...this.cfg, hubId: randomId(28), ...(this.cfg.key ? { key: newKey() } : {}) };
    const h = new Hub(next);
    try {
      await claimSpaces([next.hubId], next.hubId);
      await this.db.copyTo(h.db);
      await h.db.writeJson('config/secrets', passSecrets(next.hubId));
      await claimSpaces(fids, next.hubId); // 옛 코드로는 공동 관리자가 될 수 없게
      for (const p of people) await this.person(p.id).clearPushSubs(); // 잃어버린 기기로 알림이 가지 않게
      await onCopied(next, fids);
    } catch (e) {
      await h.db.wipe().catch(() => {});
      throw e;
    } finally {
      await h.close();
    }
    await this.db.wipe();
    return next;
  }

  /** 기기 연결을 모두 끊고, 기록을 전부 지우고, 공간을 닫은 다음 목록에서 뺀다. 중간에 끊기면 목록에 남아서 다시 누를 수 있다 */
  async removePerson(id: string) {
    await this.clear(id);
    await this.editPeople((list) => list.filter((p) => p.id !== id));
  }
  private async clear(id: string) {
    const d = this.person(id);
    if ((await getDoc(d.ref('config/meta'))).get('blocked') === 'removed') return; // 지난번에 여기까지 지웠다
    for (const dev of await d.listDeviceIds()) await d.removeDevice(dev);
    await d.wipe();
  }

  /** 모든 학생과 사람 목록까지 지운다 (계정 지우기) */
  async wipeAll(onStep?: (done: number, total: number) => void) {
    const people = await this.readPeople();
    this.db.wiped = true; // 지우는 동안 목록을 고치지 않는다
    for (const [i, p] of people.entries()) {
      onStep?.(i, people.length);
      await this.clear(p.id);
    }
    await this.db.wipe();
  }
}

/**
 * 예전(사람 한 명) 매니저 → 사람 목록 매니저로 옮기기.
 * 예전 가족 공간은 그대로 첫 번째 사람이 된다. 학생 기기는 다시 연결할 필요가 없다.
 */
export async function migrateLegacy(old: LocalConfig): Promise<HubConfig> {
  const hub: HubConfig = { projectId: old.projectId, apiKey: old.apiKey, hubId: randomId(28) };
  const h = new Hub(hub);
  try {
    await claimSpaces([hub.hubId, old.fid], hub.hubId);
    const d = h.person(old.fid);
    const s = { ...defaultSettings(), ...(await d.readJson<Partial<Settings>>('config/settings', {})) };
    const sec = await d.readSecrets();
    const g = { ...defaultGlobal() } as Record<string, unknown>;
    for (const k of GLOBAL_KEYS) g[k] = s[k];
    await h.db.writeJson('config/global', g);
    await h.db.writeJson('config/secrets', isService() ? passSecrets(hub.hubId) : sec);
    await h.savePeople([{ id: old.fid, name: s.studentName || '학생', kind: 'family', defaultMode: 'strong', createdAt: Date.now() }]);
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

export class LockedError extends Error {
  constructor() {
    super('이 공간은 종단간 암호화로 잠겨 있어요. 암호화 키가 들어 있는 새 매니저 코드나 연결 코드로 다시 연결하거나, 복구 비밀번호로 되찾아 주세요.');
  }
}

// 같은 Firebase 프로젝트의 공간(사람)들은 Firestore 연결 하나를 같이 쓴다.
// 사람마다 따로 열면 연결이 너무 많아져서 브라우저가 기다리게 된다.
interface SharedFs {
  /** 다 쓰면 닫을 앱. 로그인 앱을 빌려 쓰는 중이면 없다 */
  app?: FirebaseApp;
  fs: Firestore;
  refs: number;
}
const sharedFs = new Map<string, SharedFs>();
let appSeq = 0;

function acquireFs(cfg: { projectId: string; apiKey: string }): SharedFs {
  // 서비스 모드: 구글로 로그인한 앱으로 읽고 써야 규칙이 선생님인 줄 안다
  const signedIn = isService() ? getApps().find((a) => a.name === authAppName(cfg.projectId)) : undefined;
  if (signedIn) return { fs: getFirestore(signedIn), refs: 1 };
  const key = `${cfg.projectId}|${cfg.apiKey}`;
  let s = sharedFs.get(key);
  if (!s) {
    const app = initializeApp({ apiKey: cfg.apiKey, projectId: cfg.projectId }, `studymate-${++appSeq}`);
    const fs = getFirestore(app);
    // 개발/테스트용: localStorage 에 'studymate.emulator' = 'localhost:8080' 이면 로컬 에뮬레이터에 붙는다
    const emu = devFlag('studymate.emulator');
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

async function releaseFs(s: SharedFs) {
  if (--s.refs > 0 || !s.app) return;
  for (const [k, v] of sharedFs) if (v === s) sharedFs.delete(k);
  await deleteApp(s.app);
}

export class Db {
  readonly fs: Firestore;
  private shared: SharedFs;
  private closed = false;
  wiped = false;
  private k: Key | null;
  /** 서비스 모드 공간은 처음부터 잠겨 있다. 「내 Firebase」 는 나중에 잠근 공간이라 맨 글자가 섞여 있을 수 있다 */
  private readonly strict = isService();

  /** student: 학생 웹이 연 공간 */
  constructor(
    readonly cfg: LocalConfig,
    private student = false,
  ) {
    this.shared = acquireFs(cfg);
    this.fs = this.shared.fs;
    this.k = keyOf(cfg.key);
  }

  get encrypted() {
    return !!this.k;
  }
  setKey(key: string) {
    this.cfg.key = key;
    this.k = keyOf(key);
  }
  /** 문서 필드 읽기: 잠긴 값이면 푼다 */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private g(d: { get(f: string): unknown }, f: string): any {
    return open(this.k, f, d.get(f), this.strict);
  }
  /** 문서 쓰기 전: 검색에 안 쓰는 글자 필드를 잠근다 */
  private s<T extends Record<string, unknown>>(o: T): T {
    return sealFields(this.k, o);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await releaseFs(this.shared);
  }

  private base() {
    return `families/${this.cfg.fid}`;
  }
  ref(path: string): DocumentReference {
    return doc(this.fs, `${this.base()}/${path}`);
  }

  // ---- JSON 문서 공통 ----
  /** 잠긴 data 를 이 키로 못 풀면 LockedError: 빈 값으로 보고 덮어쓰면 키·기록을 잃기 때문 */
  private data<T>(snap: { exists(): boolean; get(f: string): unknown }, fallback: T): T {
    if (!snap.exists()) return fallback;
    const raw = snap.get('data');
    const v = open(this.k, 'data', raw, this.strict);
    if (raw !== undefined && v === undefined) throw new LockedError();
    return safeJson<T>(v as string, fallback);
  }
  async readJson<T>(path: string, fallback: T): Promise<T> {
    return this.data(await getDoc(this.ref(path)), fallback);
  }
  async writeJson(path: string, value: unknown, extra: Record<string, unknown> = {}) {
    await setDoc(this.ref(path), this.s({ data: JSON.stringify(value), updatedAt: Date.now(), ...extra }));
  }
  /** 서버의 지금 값을 읽어서 고친다. 인터넷이 끊겼으면 실패한다: 옛 값으로 다른 기기가 고친 것을 덮어쓰지 않는다 */
  async editJson<T>(path: string, fallback: T, change: (v: T) => T, tx?: Transaction): Promise<void> {
    if (!tx) return runTransaction(this.fs, (t) => this.editJson(path, fallback, change, t));
    const ref = this.ref(path);
    tx.set(ref, this.s({ data: JSON.stringify(change(this.data(await tx.get(ref), fallback))), updatedAt: Date.now() }));
  }
  watchJson<T>(path: string, fallback: T, cb: (v: T, exists: boolean) => void, onErr?: (e: Error) => void): Unsub {
    return onSnapshot(
      this.ref(path),
      { includeMetadataChanges: true }, // 「없음」이 서버에서 확인됐을 때도 불리게
      (snap) => {
        // 인터넷이 끊긴 채 열면 있는 문서도 「없음」으로 온다. 빈 값으로 보고 덮어쓰면 기록을 잃는다
        if (!snap.exists() && snap.metadata.fromCache) return;
        try {
          cb(this.data(snap, fallback), snap.exists());
        } catch (e) {
          onErr?.(e as Error);
        }
      },
      (e) => onErr?.(e),
    );
  }

  /** 운영자가 이 공간을 막았는지 (서비스 모드) */
  /** '' = 쓰는 중, 'removed' = 선생님이 지운 공간, 그 밖 = 운영자가 막음 */
  watchBlocked(cb: (blocked: string) => void): Unsub {
    return onSnapshot(this.ref('config/meta'), (s) => cb(String(s.get('blocked') ?? '')), () => {});
  }

  // ---- AI 사용량 ----
  async addUsage(u: Omit<UsageDoc, 'deviceId' | 'source'>, deviceId: string, source: UsageDoc['source']) {
    const at = u.at || Date.now();
    const d: UsageDoc = { ...u, at, deviceId, source };
    await setDoc(this.ref(`aiUsage/${randomId(20)}`), this.s({ month: dateKey(at).slice(0, 7), at, data: JSON.stringify(d) }));
  }
  /** 한 달(YYYY-MM) 사용량 */
  async readUsage(month: string): Promise<UsageDoc[]> {
    const snap = await getDocs(query(collection(this.fs, `${this.base()}/aiUsage`), where('month', '==', month), limit(FLOOD * 10)));
    return snap.docs.map((d) => shape(safeJson(this.g(d, 'data'), null), USAGE) as UsageDoc);
  }

  // ---- 설정 ----
  watchSettings(cb: (s: Settings, exists: boolean) => void, onErr?: (e: Error) => void) {
    return this.watchJson<Settings>('config/settings', defaultSettings(), (s, ex) => cb({ ...defaultSettings(), ...s }, ex), onErr);
  }
  /** 준 것만 바꾼다. 나머지는 서버의 지금 값 그대로 */
  async saveSettings(patch: Partial<Settings>) {
    await this.bump(
      (c) => c,
      (tx) => this.editJson<Partial<Settings>>('config/settings', {}, (s) => ({ ...defaultSettings(), ...s, ...patch }), tx),
    );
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
  /** also: 번호를 올리면서 함께 쓸 것. 하나만 되는 일이 없게 한 번에 쓴다 (일정만 바뀌고 번호가 그대로면 기기는 남이 바꾼 줄 안다) */
  async bump(mutate: (c: Command) => Command | void, also?: (tx: Transaction) => Promise<void> | void) {
    // 서비스 규칙에서 명령은 선생님만 쓴다. 학생이 바꾼 것은 다른 기기가 10분 안에 스스로 다시 받는다
    if (this.student && isService()) return also && runTransaction(this.fs, async (tx) => also(tx));
    const ref = this.ref('config/command');
    await runTransaction(this.fs, async (tx) => {
      const snap = await tx.get(ref);
      const cur = normCommand(this.data<Command>(snap, emptyCommand()));
      await also?.(tx);
      const draft = structuredClone(cur);
      const next = mutate(draft) ?? draft;
      next.rev = cur.rev + 1;
      next.updatedAt = Date.now();
      // 일주일 지난 검토 기록은 정리
      const cutoff = Date.now() - 8 * 86400_000;
      for (const [k, r] of Object.entries(next.reviews)) if (r.at < cutoff) delete next.reviews[k];
      tx.set(ref, this.s({ data: JSON.stringify(next), updatedAt: next.updatedAt }));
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
    return onSnapshot(query(collection(this.fs, `${this.base()}/devices`), limit(FLOOD / 10)), (snap) => {
      const list = snap.docs.map((d): DeviceStatus => ({ ...shape(safeJson(this.g(d, 'data'), null), DEVICE), id: d.id }));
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
  watchSchedule(date: string, cb: (s: Schedule | null) => void, onErr?: (e: Error) => void) {
    return this.watchJson<Schedule | null>(`schedules/${date}`, null, (s) => cb(normSchedule(s, date)), onErr);
  }
  async readSchedule(date: string): Promise<Schedule | null> {
    return normSchedule(await this.readJson<Schedule | null>(`schedules/${date}`, null), date);
  }
  async saveSchedule(s: Schedule) {
    await this.saveSchedules([s]);
  }
  /** 여러 날 일과표 (date IN, 30개씩 나눠 묻는다) */
  async readSchedulesIn(dates: string[]): Promise<Schedule[]> {
    const out: Schedule[] = [];
    for (let i = 0; i < dates.length; i += 30) {
      const snap = await getDocs(query(collection(this.fs, `${this.base()}/schedules`), where('date', 'in', dates.slice(i, i + 30))));
      for (const d of snap.docs) {
        const s = normSchedule(safeJson<Schedule | null>(this.g(d, 'data'), null), d.id);
        if (s) out.push(s);
      }
    }
    return out;
  }
  /** 여러 날 일과표를 한 번에 (기기에 알리는 bump 는 한 번만) */
  async saveSchedules(list: Schedule[]) {
    if (!list.length) return;
    const now = Date.now();
    for (const s of list) s.updatedAt = now;
    await this.bump(
      (c) => c,
      (tx) => list.forEach((s) => tx.set(this.ref(`schedules/${s.date}`), this.s({ data: JSON.stringify(s), updatedAt: now, date: s.date, source: s.source }))),
    );
  }

  // ---- 제출물 ----
  watchSubmissions(date: string, cb: (list: Submission[]) => void) {
    const q = query(collection(this.fs, `${this.base()}/submissions`), where('date', '==', date), limit(FLOOD / 5)); // 사진까지 읽는다 (장당 1MB)
    return onSnapshot(q, (snap) => {
      const list: Submission[] = snap.docs.map((d) => ({ ...toSub(d.id, (k) => this.g(d, k), date), photo: str(this.g(d, 'photo')) }));
      list.sort((a, b) => b.createdAt - a.createdAt);
      cb(list);
    });
  }

  /** 학생 웹앱: 제출물 올리기 (태블릿 Remote.submission 과 같은 모양) */
  async saveSubmission(sub: Submission) {
    await setDoc(
      this.ref(`submissions/${sub.id}`),
      this.s({
        date: sub.date,
        itemId: sub.itemId,
        type: sub.type,
        status: sub.status,
        data: JSON.stringify(sub.data),
        photo: sub.photo,
        createdAt: sub.createdAt,
      }),
    );
  }

  /** 학생 웹앱: 기록 남기기 (태블릿 Remote.event 와 같은 모양) */
  async addEvent(type: string, text: string, data: Record<string, unknown> = {}, deviceId = '') {
    const at = Date.now();
    const more = JSON.stringify(data);
    // 서비스 규칙이 큰 기록을 거절한다 (firestore.service.rules small)
    await setDoc(this.ref(`events/${randomId(20)}`), this.s({ date: dateKey(at), type, text: text.slice(0, 2000), data: more.length > 8000 ? '{}' : more, deviceId, at }));
  }

  /** 선생님 기기로 푸시 (서버 함수 notifyPush 가 보내고 지운다). 제목·내용은 공간 키로 잠긴다 — 태블릿·PC 도 같은 모양 */
  /** 푸시는 4KB 까지라 서버가 자르는데, 잠긴 글이 잘리면 못 푼다. 그래서 잠그기 전에 줄인다 (firebase/functions/push.js payloadOf) */
  async notify(title: string, body: string, priority = 3) {
    await setDoc(this.ref(`notify/${randomId(20)}`), this.s({ t: title.slice(0, 100), b: body.slice(0, 500), p: priority, at: Date.now() }));
  }
  /** 이 공간의 푸시 받을 기기. 서버가 읽어야 해서 잠그지 않는다 (주소만 있고 내용은 없다) */
  async savePushSub(id: string, s: { endpoint: string; p256dh: string; auth: string; origin: string }) {
    await setDoc(this.ref(`pushSubs/${id}`), { ...s, at: Date.now() });
  }
  async deletePushSub(id: string) {
    await deleteDoc(this.ref(`pushSubs/${id}`));
  }
  async clearPushSubs() {
    for (const d of (await getDocsFromServer(collection(this.fs, `${this.base()}/pushSubs`))).docs) await deleteDoc(d.ref);
  }

  /** 학생 웹앱: 기기 상태 올리기 */
  async saveDeviceStatus(d: DeviceStatus) {
    await this.writeJson(`devices/${d.id}`, d);
  }

  /** 선생님의 검토: 제출물 상태를 바꾸고, 태블릿이 알 수 있게 command.reviews 에도 기록한다. */
  async review(sub: Submission, status: Review['status'], comment: string) {
    const data: SubmissionData = { ...sub.data, managerComment: comment };
    const ref = this.ref(`submissions/${sub.id}`);
    const next = this.s({ status: status as SubmissionStatus, data: JSON.stringify(data) });
    if (sub.type === 'schedule') return updateDoc(ref, next);
    // 한 번에 쓴다: 제출물만 승인되고 태블릿은 모르면 화면엔 승인인데 계속 잠겨 있다
    await this.bump(
      (c) => {
        c.reviews[`${sub.date}_${sub.itemId}`] = { status, comment, at: Date.now(), submissionId: sub.id };
      },
      (tx) => void tx.update(ref, next),
    );
  }
  async exemptItem(date: string, itemId: string, comment = '선생님이 면제') {
    await this.bump((c) => {
      c.reviews[`${date}_${itemId}`] = { status: 'exempt', comment, at: Date.now(), submissionId: '' };
    });
  }
  async markScheduleSubmissionApplied(sub: Submission) {
    const data: SubmissionData = { ...sub.data, schedule: sub.data.schedule && { ...sub.data.schedule, applied: true } };
    await updateDoc(doc(this.fs, `${this.base()}/submissions/${sub.id}`), this.s({ status: 'approved', data: JSON.stringify(data) }));
  }

  // ---- 이벤트 기록 ----
  watchEvents(date: string, cb: (list: AppEvent[]) => void) {
    const q = query(collection(this.fs, `${this.base()}/events`), where('date', '==', date), limit(FLOOD * 2));
    return onSnapshot(q, (snap) => {
      const list = snap.docs.map((d) => toEvent(d.id, (k) => this.g(d, k))).filter((e) => e.type); // 못 푸는 기록은 뺀다
      list.sort((a, b) => b.at - a.at);
      cb(list);
    });
  }

  // ---- Q&A ----
  watchQuestions(cb: (list: Question[]) => void, max = 60) {
    const q = query(collection(this.fs, `${this.base()}/qna`), orderBy('createdAt', 'desc'), limit(max));
    return onSnapshot(q, (snap) => {
      const list = snap.docs
        .map((d) => normQuestion(safeJson<Partial<Question> | null>(this.g(d, 'data'), null), d.id))
        .filter((x): x is Question => !!x);
      list.sort((a, b) => b.createdAt - a.createdAt);
      cb(list);
    });
  }
  async saveQuestion(q: Question, photo?: string) {
    if (photo) await setDoc(doc(this.fs, `${this.base()}/qnaPhotos/${q.id}`), this.s({ photo, createdAt: q.createdAt }));
    await setDoc(this.ref(`qna/${q.id}`), this.sealQuestion({ ...q, hasPhoto: q.hasPhoto || !!photo }));
  }
  private sealQuestion(q: Question) {
    return this.s({ data: JSON.stringify(q), status: q.status, createdAt: q.createdAt, updatedAt: Date.now() });
  }
  /** 지금 저장된 질문을 읽어서 고친다. 선생님 답과 AI 답이 거의 같이 와도 서로 지우지 않는다. 지워진 질문이면 그만둔다 */
  async updateQuestion(id: string, change: (q: Question) => Partial<Question>) {
    const ref = this.ref(`qna/${id}`);
    await runTransaction(this.fs, async (tx) => {
      const snap = await tx.get(ref);
      const q = snap.exists() ? normQuestion(this.data<Partial<Question> | null>(snap, null), id) : null;
      if (q) tx.set(ref, this.sealQuestion({ ...q, ...change(q) }));
    });
  }
  async readQuestionPhoto(id: string): Promise<string> {
    const snap = await getDoc(doc(this.fs, `${this.base()}/qnaPhotos/${id}`));
    return snap.exists() ? String(this.g(snap, 'photo') ?? '') : '';
  }
  async answerQuestion(id: string, a: QnaAnswer) {
    await this.updateQuestion(id, (q) => ({ answers: [...q.answers, a], status: q.status === 'closed' ? 'closed' : 'answered' }));
    await this.bump((c) => c);
  }
  async deleteQuestion(id: string) {
    await deleteDoc(doc(this.fs, `${this.base()}/qna/${id}`));
    await deleteDoc(doc(this.fs, `${this.base()}/qnaPhotos/${id}`)).catch(() => {});
  }

  /**
   * 하루 지난 사진을 지운다 (기록·AI 판정·시각은 남는다). Firebase 용량을 아끼려고 매니저 앱이 열릴 때 돈다.
   * 선생님 확인을 기다리는 인증 사진(의심·재촬영 실패)과 답을 못 받은 질문 사진은 7일까지 둔다.
   */
  async prunePhotos(now = Date.now()) {
    const DAY = 86_400_000;
    const cutoff = now - DAY;
    const waitUntil = now - 7 * DAY;
    // 지난번에 어디까지 봤는지 기억해서 같은 기록을 매번 다시 읽지 않는다
    // shortcut: 하루 넘게 인터넷이 끊겼다가 늦게 올라온 사진은 이 표시보다 앞이라 남는다, 문제 되면 업로드 시각으로 바꾸기
    const mark = `studymate.photoScan.${this.cfg.fid}`;
    let next = cutoff;
    const subs = await getDocs(
      query(collection(this.fs, `${this.base()}/submissions`), where('createdAt', '>=', Number(localStorage.getItem(mark) ?? 0)), where('createdAt', '<', cutoff)),
    );
    for (const d of subs.docs) {
      if (!d.get('photo')) continue;
      const created = Number(d.get('createdAt'));
      const status = this.g(d, 'status');
      // 키가 없어 못 읽거나 선생님 확인 대기면 남겨 두고 다음에 다시 본다
      if (status === undefined || ((status === 'flagged' || status === 'escalated') && created > waitUntil)) {
        next = Math.min(next, created);
        continue;
      }
      await updateDoc(d.ref, { photo: deleteField() });
    }
    localStorage.setItem(mark, String(next));

    // 질문 사진은 따로 모여 있어서 남은 것만 본다 (지우고 나면 몇 개 안 된다)
    const photos = await getDocs(query(collection(this.fs, `${this.base()}/qnaPhotos`), where('createdAt', '<', cutoff)));
    for (const d of photos.docs) {
      const q = await getDoc(this.ref(`qna/${d.id}`));
      if (q.exists() && this.g(q, 'status') !== 'answered' && this.g(q, 'status') !== 'closed' && Number(d.get('createdAt')) > waitUntil) continue;
      await deleteDoc(d.ref);
    }
  }

  // ---- 주간 리포트 (읽기만) ----
  /**
   * 여러 날의 제출물을 사진(photo) 없이 가져온다. 사진이 커서 일주일치를 다 받으면 수십 MB라,
   * Firestore REST runQuery 의 select 로 필요한 필드만 받는다. 안 되면 SDK 로 통째로 받는다.
   */
  async readSubmissionsLite(dates: string[]): Promise<Omit<Submission, 'photo'>[]> {
    if (dates.length === 0) return [];
    try {
      const emu = devFlag('studymate.emulator');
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
              limit: FLOOD * 10,
              select: { fields: ['date', 'itemId', 'type', 'status', 'createdAt', 'data'].map((fieldPath) => ({ fieldPath })) },
            },
          }),
        });
        if (!res.ok) throw new Error(`runQuery ${res.status}`);
        const rows = (await res.json()) as { document?: { name: string; fields?: Record<string, RestValue> } }[];
        for (const r of rows) {
          if (!r.document) continue;
          const fields = r.document.fields ?? {};
          out.push(toSub(r.document.name.split('/').pop() ?? '', (k) => open(this.k, k, restValue(fields[k]), this.strict), chunk[0]));
        }
      }
      return out;
    } catch {
      const out: Omit<Submission, 'photo'>[] = [];
      for (let i = 0; i < dates.length; i += 30) {
        const snap = await getDocs(query(collection(this.fs, `${this.base()}/submissions`), where('date', 'in', dates.slice(i, i + 30)), limit(FLOOD)));
        for (const d of snap.docs) out.push(toSub(d.id, (k) => this.g(d, k), dates[i]));
      }
      return out;
    }
  }
  // ---- 오답 노트 ----
  /** 「이제 알아요」를 누른 문제 key 들 */
  async readKnownNotes(): Promise<Set<string>> {
    const snap = await getDocs(collection(this.fs, `${this.base()}/notebook`));
    return new Set(snap.docs.filter((d) => this.g(d, 'state') === 'known').map((d) => d.id));
  }
  async markNote(key: string, known: boolean, deviceId: string) {
    await setDoc(this.ref(`notebook/${key}`), this.s({ data: '{}', state: known ? 'known' : '', by: deviceId, updatedAt: Date.now() }));
  }

  async readEvents(dates: string[]): Promise<AppEvent[]> {
    const out: AppEvent[] = [];
    for (let i = 0; i < dates.length; i += 30) {
      const snap = await getDocs(query(collection(this.fs, `${this.base()}/events`), where('date', 'in', dates.slice(i, i + 30)), limit(FLOOD * 10)));
      for (const d of snap.docs) out.push(toEvent(d.id, (k) => this.g(d, k)));
    }
    return out.filter((e) => e.type).sort((a, b) => a.at - b.at);
  }
  async readQuestionsBetween(from: number, to: number): Promise<Question[]> {
    const snap = await getDocs(query(collection(this.fs, `${this.base()}/qna`), where('createdAt', '>=', from), where('createdAt', '<', to)));
    return snap.docs
      .map((d) => normQuestion(safeJson<Partial<Question> | null>(this.g(d, 'data'), null), d.id))
      .filter((x): x is Question => !!x)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * 이 공간의 모든 기록을 key 로 다시 잠근다 (예전 잠기지 않은 기록, 같은 키로 잠긴 기록 모두 괜찮다).
   */
  async reseal(key: string) {
    const next = keyOf(key);
    if (!next) throw new Error('키 모양이 틀렸어요');
    await this.rewrite(next, false, (c, id) => this.ref(`${c}/${id}`));
    this.setKey(key);
  }
  /** 모든 기록을 다른 공간으로 옮겨 적는다. 기기 목록과 명령은 옛 기기의 것이라 두고 간다 */
  async copyTo(to: Db) {
    await this.rewrite(to.k, this.strict, (c, id) => (c === 'devices' || id === 'command' ? null : to.ref(`${c}/${id}`)));
  }
  /** strict 가 아니면 맨 글자도 진짜 기록으로 보고 함께 잠근다 (잠그지 않던 공간을 처음 잠글 때) */
  private async rewrite(next: Key | null, strict: boolean, target: (col: string, id: string) => DocumentReference | null) {
    for (const c of COLS) {
      // 서버에서만: 인터넷이 끊기면 「없음」으로 오는데, 그대로 옮기고 옛 공간을 지우면 기록을 잃는다
      const snap = await getDocsFromServer(collection(this.fs, `${this.base()}/${c}`));
      for (const d of snap.docs) {
        if (c === 'config' && (d.id === 'meta' || d.id === 'ping')) continue; // 서비스 규칙이 owner 를 읽는다
        const to = target(c, d.id);
        if (!to) continue;
        const plain: Record<string, unknown> = {};
        for (const [f, v] of Object.entries(d.data())) {
          const o = open(this.k, f, v, strict);
          if (o !== undefined) plain[f] = o; // 못 푸는 값(다른 키)은 버린다
        }
        await setDoc(to, sealFields(next, plain));
      }
    }
  }

  /**
   * 기록을 모두 지우고 공간을 닫는다. 「연결 끊김」 명령(config/command)과 주인 표시(config/meta)만 남긴다:
   * 꺼져 있던 기기도 다음에 켜지면 그걸 보고 멈춰야 한다.
   */
  async wipe() {
    this.wiped = true; // 설정이 없어졌다고 화면이 다시 만들지 않게
    const N = 200;
    // config 는 마지막에, 공간 닫기와 한 번에
    for (const c of ['notify', 'pushSubs', ...COLS.filter((x) => x !== 'config'), 'config']) {
      for (;;) {
        const snap = await getDocsFromServer(query(collection(this.fs, `${this.base()}/${c}`), limit(N)));
        const batch = writeBatch(this.fs);
        for (const d of snap.docs) if (c !== 'config' || (d.id !== 'meta' && d.id !== 'command')) batch.delete(d.ref);
        if (c === 'config' && isService()) batch.update(this.ref('config/meta'), { blocked: 'removed' });
        await batch.commit();
        if (snap.size < N) break;
      }
    }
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

// ---- 학생 기기가 쓴 문서 읽기. 칸의 종류가 틀리면 기본값 (shape.ts) ----
const str = (v: unknown, d = ''): string => shape(v, d);

function toSub(id: string, f: (k: string) => unknown, day: string): Omit<Submission, 'photo'> {
  const date = str(f('date'), day);
  const data: SubmissionData = shape(safeJson(f('data'), null), SUBMISSION);
  if (data.schedule && !/^\d{4}-\d{2}-\d{2}$/.test(data.schedule.targetDate)) data.schedule.targetDate = date;
  return {
    id,
    date,
    itemId: str(f('itemId')),
    type: str(f('type'), 'photo') as Submission['type'],
    status: str(f('status'), 'submitted') as SubmissionStatus,
    createdAt: Number(f('createdAt')) || 0,
    data,
  };
}
const toEvent = (id: string, f: (k: string) => unknown): AppEvent => ({
  id,
  date: str(f('date')),
  at: Number(f('at')) || 0,
  type: str(f('type')),
  text: str(f('text')),
  deviceId: str(f('deviceId')) || undefined,
  data: shape(safeJson(f('data'), null), {}),
});

/** 예전 앱이나 다른 기기가 쓴 일과표도 열리게 빠진 칸을 채운다 */
const normSchedule = (s: Schedule | null, date: string): Schedule | null => s && { ...shape(s, SCHEDULE), date };

type RestValue = { stringValue?: string; integerValue?: string; doubleValue?: number; booleanValue?: boolean; nullValue?: null };
function restValue(v: RestValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.booleanValue !== undefined) return v.booleanValue;
  return undefined;
}

const normQuestion = (q: Partial<Question> | null, id: string): Question | null => q && { ...shape(q, QUESTION), id };
