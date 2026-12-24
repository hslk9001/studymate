// 구글 로그인 (Firebase Auth). 매니저: 사람 목록을 계정에 묶어 두고 새 기기에서 되찾기.
// 학생: 선생님이 그 학생의 구글 메일로 초대해 두면, 학생은 구글로 로그인만 하면 연결된다.
//
// Firestore 규칙 (firebase/firestore.rules):
//   users/{uid}      — 본인만 읽고 쓴다
//   invites/{메일}   — 그 메일로 로그인한 사람만 읽고, 만든 사람(owner)만 고친다
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged, deleteUser, connectAuthEmulator, type Auth, type User } from 'firebase/auth';
import { getFirestore, collection, doc, getDoc, getDocsFromServer, setDoc, updateDoc, deleteDoc, onSnapshot, runTransaction, connectFirestoreEmulator, type DocumentSnapshot, type Firestore } from 'firebase/firestore';
import type { DeviceMode } from './types';
import { parseReturn } from './loginReturn';
import { devFlag, randomId, safeJson } from './util';
import { AI_BASE, authAppName, isService } from './service';

export interface FbConfig {
  projectId: string;
  apiKey: string;
}

/** 빌드할 때 넣어 둔 Firebase 설정 (GitHub 저장소 Variables). 없으면 null */
export function bakedFirebase(): FbConfig | null {
  const env = (import.meta as unknown as { env: Record<string, string | undefined> }).env;
  const apiKey = env.VITE_FIREBASE_API_KEY?.trim();
  const projectId = env.VITE_FIREBASE_PROJECT_ID?.trim();
  return apiKey && projectId ? { apiKey, projectId } : null;
}

interface AuthHandle {
  app: FirebaseApp;
  auth: Auth;
  fs: Firestore;
}
const handles = new Map<string, AuthHandle>();

function handle(c: FbConfig): AuthHandle {
  let h = handles.get(c.projectId);
  if (!h) {
    const name = authAppName(c.projectId);
    const app =
      getApps().find((a) => a.name === name) ?? initializeApp({ apiKey: c.apiKey, projectId: c.projectId, authDomain: `${c.projectId}.firebaseapp.com` }, name);
    h = { app, auth: getAuth(app), fs: getFirestore(app) };
    // 개발/테스트용 에뮬레이터 (db.ts 와 같은 localStorage 값)
    const fsEmu = devFlag('studymate.emulator');
    if (fsEmu) {
      const [host, port] = fsEmu.split(':');
      connectFirestoreEmulator(h.fs, host, Number(port));
    }
    const authEmu = devFlag('studymate.authEmulator');
    if (authEmu) connectAuthEmulator(h.auth, `http://${authEmu}`, { disableWarnings: true });
    handles.set(c.projectId, h);
  }
  return h;
}

export class AuthError extends Error {}

function explain(e: unknown): never {
  const code = (e as { code?: string })?.code ?? '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') throw new AuthError('로그인 창을 닫았어요.');
  if (code === 'auth/popup-blocked') throw new AuthError('팝업이 막혔어요. 브라우저에서 팝업을 허용하고 다시 눌러 주세요.');
  if (code === 'auth/unauthorized-domain')
    throw new AuthError(`이 주소(${location.hostname})가 Firebase 로그인 허용 도메인에 없어요. README 「구글 로그인 켜기」를 따라 추가해 주세요.`);
  if (code === 'auth/operation-not-allowed' || code === 'auth/configuration-not-found')
    throw new AuthError('Firebase에서 구글 로그인이 꺼져 있어요. README 「구글 로그인 켜기」를 따라 켜 주세요.');
  if (code === 'auth/network-request-failed') throw new AuthError('인터넷 연결을 확인해 주세요.');
  if (/permission|insufficient/i.test((e as Error)?.message ?? ''))
    throw new AuthError(
      isService() ? '권한이 없어요. 다른 선생님이 만든 공간이거나 로그인이 풀렸어요.' : 'Firestore 규칙이 예전 것이에요. README의 새 규칙을 붙여넣어 주세요.',
    );
  throw new AuthError((e as Error)?.message ?? String(e));
}

const STATE_KEY = 'studymate.loginState';

/** 애플 기기와 홈 화면 앱에서는 로그인 팝업이 앱과 끊겨서, 화면 전체가 로그인 페이지(firebase/hosting/login.html)로 갔다가 돌아온다 */
const usesRedirect = () => isService() && ('standalone' in navigator || matchMedia('(display-mode: standalone)').matches);

let returning: Promise<User | null> | null = null;
/** 로그인 페이지에서 돌아온 참이면 로그인을 마무리한다. 아니면 null */
function finishReturn(auth: Auth): Promise<User | null> {
  const back = parseReturn(location.hash, localStorage.getItem(STATE_KEY));
  if (back) {
    history.replaceState(null, '', location.pathname + location.search);
    localStorage.removeItem(STATE_KEY);
    returning = (async () => {
      try {
        if ('error' in back) throw { code: back.error, message: `로그인하지 못했어요. 다시 눌러 주세요. (${back.error})` };
        return (await signInWithCredential(auth, GoogleAuthProvider.credential(back.token))).user;
      } catch (e) {
        explain(e);
      }
    })();
    void returning.catch(() => {}).then(() => (returning = null));
  }
  return returning ?? Promise.resolve(null);
}

export async function googleSignIn(c: FbConfig): Promise<User> {
  const { auth } = handle(c);
  const back = await finishReturn(auth);
  if (back) return back;
  try {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    // 테스트용: 인증 에뮬레이터에서는 팝업 없이 가짜 구글 계정으로 로그인
    const fake = devFlag('studymate.authEmulator') && devFlag('studymate.testGoogle');
    if (fake) return (await signInWithCredential(auth, GoogleAuthProvider.credential(fake))).user;
    if (usesRedirect()) {
      const state = randomId(32);
      localStorage.setItem(STATE_KEY, state);
      const to = /\/(student|admin)\//.exec(location.pathname)?.[1] ?? '';
      location.assign(`https://${c.projectId}.firebaseapp.com/login.html?${new URLSearchParams({ to, state })}`);
      return await new Promise<never>((_, rej) => setTimeout(() => rej(new Error('로그인 페이지로 가지 못했어요. 다시 눌러 주세요.')), 15000));
    }
    return (await signInWithPopup(auth, p)).user;
  } catch (e) {
    explain(e);
  }
}

/** 이미 로그인돼 있으면 그 사용자 (앱을 다시 열어도 유지된다) */
export async function currentUser(c: FbConfig): Promise<User | null> {
  const { auth } = handle(c);
  const back = await finishReturn(auth);
  if (back) return back;
  return new Promise((res) => {
    const off = onAuthStateChanged(auth, (u) => {
      off();
      res(u);
    });
  });
}

export async function googleSignOut(c: FbConfig) {
  await signOut(handle(c).auth);
}

// ---------------------------------------------------------------- users/{uid}: 계정에 묶어 둔 공간들

export interface HubLink {
  hubId: string;
  label: string;
  at: number;
  /** 복구 비밀번호로 감싼 사람 목록 암호화 키 (e2ee.wrapKey). 비밀번호 없이는 아무도 못 푼다 */
  wk?: string;
}
export interface PersonLink {
  fid: string;
  name: string;
  mode?: DeviceMode;
  at: number;
}
export interface UserLinks {
  hubs: HubLink[];
  persons: PersonLink[];
}

function linksOf(snap: DocumentSnapshot): UserLinks {
  const v = safeJson<Partial<UserLinks>>(snap.exists() ? snap.get('data') : null, {});
  return { hubs: v.hubs ?? [], persons: v.persons ?? [] };
}

export async function readLinks(c: FbConfig, uid: string): Promise<UserLinks> {
  try {
    return linksOf(await getDoc(doc(handle(c).fs, `users/${uid}`)));
  } catch (e) {
    explain(e);
  }
}

/** 서버의 지금 값을 읽어서 고친다. 옛 값으로 덮어쓰면 다른 기기가 방금 저장한 복구용 열쇠(wk)가 사라진다 */
async function editLinks(c: FbConfig, uid: string, change: (hubs: HubLink[]) => HubLink[]) {
  const { fs } = handle(c);
  const ref = doc(fs, `users/${uid}`);
  try {
    await runTransaction(fs, async (tx) => {
      const l = linksOf(await tx.get(ref));
      tx.set(ref, { data: JSON.stringify({ ...l, hubs: change(l.hubs) }), updatedAt: Date.now() });
    });
  } catch (e) {
    explain(e);
  }
}

/** wk 를 안 주면 예전에 저장한 wk 를 그대로 둔다 */
export async function linkHub(c: FbConfig, uid: string, hubId: string, label: string, wk?: string) {
  await editLinks(c, uid, (hubs) => {
    const keep = wk ?? hubs.find((h) => h.hubId === hubId)?.wk;
    return [{ hubId, label, at: Date.now(), ...(keep ? { wk: keep } : {}) }, ...hubs.filter((h) => h.hubId !== hubId)].slice(0, 10);
  });
}

export async function unlinkHub(c: FbConfig, uid: string, hubId: string) {
  await editLinks(c, uid, (hubs) => hubs.filter((h) => h.hubId !== hubId));
}

// ---------------------------------------------------------------- invites/{메일}: 학생 구글 계정 초대

export interface Invite {
  fid: string;
  name: string;
  mode: DeviceMode;
  managerName: string;
  at: number;
  /** 초대한 사람의 구글 메일 (규칙이 진짜인지 확인한다) */
  from?: string;
  /** 암호화한 사람: fid 는 비우고(키를 모르는 예전 앱이 연결하지 않게) 여기에 공간 id 를, wk 에 초대 번호로 잠근 키를 둔다 */
  to?: string;
  wk?: string;
}

export const normEmail = (e: string) => e.trim().toLowerCase();
export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

/** 선생님(로그인 필요)이 학생 메일로 초대를 만든다. 그 메일로 로그인한 기기는 이 사람 공간에 연결된다 */
export async function putInvite(c: FbConfig, owner: User, email: string, inv: Invite) {
  try {
    await setDoc(doc(handle(c).fs, `invites/${normEmail(email)}`), { owner: owner.uid, from: owner.email ?? '', data: JSON.stringify(inv), updatedAt: Date.now() });
  } catch (e) {
    explain(e);
  }
}

/** 로그인한 지 얼마 안 됐는지. 구글 로그인 계정은 방금 로그인한 사람만 지울 수 있다 (5분) */
export async function freshLogin(u: User): Promise<boolean> {
  return Date.now() - Date.parse((await u.getIdTokenResult()).authTime) < 4 * 60_000;
}

/** 이 공간의 주인인지 (아니면 매니저 코드로 들어온 공동 관리자) */
export async function ownsSpace(c: FbConfig, u: User, fid: string): Promise<boolean> {
  return (await getDoc(doc(handle(c).fs, `families/${fid}/config/meta`))).get('owner') === u.uid;
}

/** 계정에 저장한 링크와 로그인 계정 자체를 지운다. 학생 기록은 먼저 Hub.wipeAll 로 지운다 */
export async function deleteAccount(c: FbConfig, u: User) {
  try {
    await deleteDoc(doc(handle(c).fs, `users/${u.uid}`));
    await deleteUser(u);
  } catch (e) {
    explain(e);
  }
}

export async function deleteInvite(c: FbConfig, email: string) {
  try {
    await deleteDoc(doc(handle(c).fs, `invites/${normEmail(email)}`));
  } catch (e) {
    explain(e);
  }
}

/** 지금 로그인한 사람에게 온 초대 */
export async function myInvite(c: FbConfig, user: User): Promise<Invite | null> {
  if (!user.email) return null;
  try {
    const snap = await getDoc(doc(handle(c).fs, `invites/${normEmail(user.email)}`));
    const inv = snap.exists() ? safeJson<Invite | null>(snap.get('data'), null) : null;
    return inv && { ...inv, from: String(snap.get('from') ?? '') };
  } catch (e) {
    explain(e);
  }
}

// ---------------------------------------------------------------- 서비스 모드: 공간의 주인 등록 (config/meta)

const sha256 = async (t: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * 서비스 모드 규칙에서는 공간마다 config/meta {owner} 가 있어야 쓸 수 있다.
 * 로그인한 선생님이 자기 공간들에 주인을 적는다. 이미 다른 계정이 주인이면(보호자 휴대폰 등) 공동 관리자로 등록한다:
 * 매니저 연결 코드의 공간 id(hubId)를 안다는 증거를 낸다. 학생 기기는 hubId 를 몰라서 만들 수 없다.
 */
export async function claimSpaces(c: FbConfig, fids: string[], hubId: string): Promise<void> {
  const { auth, fs } = handle(c);
  const u = auth.currentUser ?? (await currentUser(c));
  if (!u) throw new AuthError('구글로 로그인해야 해요.');
  const proof = await sha256(`${hubId}:manager`);
  const hub = await sha256(proof);
  try {
    for (const fid of [...new Set(fids)].filter((f) => f.length >= 24)) {
      const ref = doc(fs, `families/${fid}/config/meta`);
      const snap = await getDoc(ref);
      if (!snap.exists()) await setDoc(ref, { owner: u.uid, createdAt: Date.now() });
      // 예전 규칙에서는 hub 를 못 적는다. 그때는 공동 관리자 확인도 하지 않으니 넘어간다
      if (!snap.exists() || snap.get('owner') === u.uid) {
        if (snap.get('hub') !== hub) await updateDoc(ref, { hub }).catch(() => {});
      } else if (snap.get('hub') === hub) {
        const me = doc(fs, `families/${fid}/managers/${u.uid}`);
        const d = { proof, at: Date.now() };
        await setDoc(me, { ...d, mail: u.email ?? '' }).catch(() => setDoc(me, d).catch(() => {})); // 예전 규칙은 mail 을 받지 않는다
      }
    }
  } catch (e) {
    explain(e);
  }
}

/** 이 사람 목록을 함께 관리하는 다른 구글 계정. 주인만 읽을 수 있다 */
export async function coManagers(c: FbConfig, hubId: string): Promise<{ mail: string; at: number }[]> {
  const snap = await getDocsFromServer(collection(handle(c).fs, `families/${hubId}/managers`));
  return snap.docs.map((d) => ({ mail: String(d.get('mail') ?? ''), at: Number(d.get('at')) || 0 })).sort((x, y) => y.at - x.at);
}

/** 이 공간들의 공동 관리자를 모두 내보낸다. 주인만 할 수 있다: 공동 관리자가 추가한 공간은 못 하고 돌려준다 */
export async function evictManagers(c: FbConfig, u: User, fids: string[]): Promise<string[]> {
  const { fs } = handle(c);
  const notMine: string[] = [];
  try {
    for (const fid of fids) {
      if (!(await ownsSpace(c, u, fid))) notMine.push(fid);
      else for (const d of (await getDocsFromServer(collection(fs, `families/${fid}/managers`))).docs) await deleteDoc(d.ref);
    }
  } catch (e) {
    explain(e);
  }
  return notMine;
}

/** 이 계정으로 로그인한 기기를 모두 로그아웃시킨다 (이 기기도) */
export async function endSessions(c: FbConfig) {
  const { auth } = handle(c);
  const r = await fetch(`${AI_BASE}/session/end`, { method: 'POST', headers: { authorization: `Bearer ${await auth.currentUser!.getIdToken()}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  await signOut(auth);
}

const blockPaths = (uid: string, hubId: string | null) => [`owners/${uid}`, ...(hubId ? [`families/${hubId}/config/meta`] : [])];

/** 운영자가 이 선생님(또는 이 공간)을 내보냈으면 cb. 기기에 남은 예전 값은 믿지 않는다 (되돌린 뒤에도 막힌 것으로 보인다) */
export function watchBlocked(c: FbConfig, uid: string, hubId: string, cb: () => void): () => void {
  const { fs } = handle(c);
  const offs = blockPaths(uid, hubId).map((p) =>
    onSnapshot(doc(fs, p), { includeMetadataChanges: true }, (s) => !s.metadata.fromCache && s.get('blocked') && s.get('blocked') !== 'removed' && cb(), () => {}),
  );
  return () => offs.forEach((f) => f());
}
/** 지금 막혀 있는지: 운영자가 막았으면 'blocked', 선생님이 이 사람 목록을 닫았으면 'closed'. 못 읽으면(인터넷 없음, 예전 규칙) 아니라고 본다. 진짜로 막는 것은 서버 규칙이다 */
export async function isBlocked(c: FbConfig, uid: string, hubId: string | null): Promise<'' | 'blocked' | 'closed'> {
  const { fs } = handle(c);
  const r = await Promise.all(blockPaths(uid, hubId).map((p) => getDoc(doc(fs, p)).then((s) => s.get('blocked'), () => null)));
  return r.some((b) => b && b !== 'removed') ? 'blocked' : r.includes('removed') ? 'closed' : '';
}

/** 이번 달 서비스 AI 사용액과 한도 (서버가 적는다). 없으면 null */
export async function serviceUsage(c: FbConfig, month: string): Promise<{ usd: number; calls: number; capUsd: number | null } | null> {
  const { auth, fs } = handle(c);
  const u = auth.currentUser ?? (await currentUser(c));
  if (!u) return null;
  try {
    const [us, ow] = await Promise.all([
      getDoc(doc(fs, `usage/${u.uid}_${month}`)).catch(() => null),
      getDoc(doc(fs, `owners/${u.uid}`)).catch(() => null),
    ]);
    const cap = ow?.exists() ? Number(ow.get('capUsd')) : NaN;
    return { usd: Number(us?.exists() ? us.get('usd') : 0) || 0, calls: Number(us?.exists() ? us.get('calls') : 0) || 0, capUsd: Number.isFinite(cap) ? cap : null };
  } catch {
    return null;
  }
}
