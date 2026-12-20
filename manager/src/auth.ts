// 구글 로그인 (Firebase Auth). 매니저: 사람 목록을 계정에 묶어 두고 새 기기에서 되찾기.
// 학생: 형이 그 학생의 구글 메일로 초대해 두면, 학생은 구글로 로그인만 하면 연결된다.
//
// Firestore 규칙 (firebase/firestore.rules):
//   users/{uid}      — 본인만 읽고 쓴다
//   invites/{메일}   — 그 메일로 로그인한 사람만 읽고, 만든 사람(owner)만 고친다
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, type Auth, type User } from 'firebase/auth';
import { getFirestore, doc, getDoc, setDoc, deleteDoc, type Firestore } from 'firebase/firestore';
import type { DeviceMode } from './types';
import { safeJson } from './util';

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
    const name = `studymate-auth-${c.projectId}`;
    const app =
      getApps().find((a) => a.name === name) ?? initializeApp({ apiKey: c.apiKey, projectId: c.projectId, authDomain: `${c.projectId}.firebaseapp.com` }, name);
    h = { app, auth: getAuth(app), fs: getFirestore(app) };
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
  if (/permission|insufficient/i.test((e as Error)?.message ?? '')) throw new AuthError('Firestore 규칙이 예전 것이에요. README의 새 규칙을 붙여넣어 주세요.');
  throw new AuthError((e as Error)?.message ?? String(e));
}

export async function googleSignIn(c: FbConfig): Promise<User> {
  const { auth } = handle(c);
  try {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return (await signInWithPopup(auth, p)).user;
  } catch (e) {
    explain(e);
  }
}

/** 이미 로그인돼 있으면 그 사용자 (앱을 다시 열어도 유지된다) */
export function currentUser(c: FbConfig): Promise<User | null> {
  const { auth } = handle(c);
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

export async function readLinks(c: FbConfig, uid: string): Promise<UserLinks> {
  try {
    const snap = await getDoc(doc(handle(c).fs, `users/${uid}`));
    const v = safeJson<Partial<UserLinks>>(snap.exists() ? snap.get('data') : null, {});
    return { hubs: v.hubs ?? [], persons: v.persons ?? [] };
  } catch (e) {
    explain(e);
  }
}

async function writeLinks(c: FbConfig, uid: string, l: UserLinks) {
  try {
    await setDoc(doc(handle(c).fs, `users/${uid}`), { data: JSON.stringify(l), updatedAt: Date.now() });
  } catch (e) {
    explain(e);
  }
}

export async function linkHub(c: FbConfig, uid: string, hubId: string, label: string) {
  const l = await readLinks(c, uid);
  l.hubs = [{ hubId, label, at: Date.now() }, ...l.hubs.filter((h) => h.hubId !== hubId)].slice(0, 10);
  await writeLinks(c, uid, l);
}

export async function unlinkHub(c: FbConfig, uid: string, hubId: string) {
  const l = await readLinks(c, uid);
  l.hubs = l.hubs.filter((h) => h.hubId !== hubId);
  await writeLinks(c, uid, l);
}

// ---------------------------------------------------------------- invites/{메일}: 학생 구글 계정 초대

export interface Invite {
  fid: string;
  name: string;
  mode: DeviceMode;
  managerName: string;
  at: number;
}

export const normEmail = (e: string) => e.trim().toLowerCase();
export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

/** 형(로그인 필요)이 학생 메일로 초대를 만든다. 그 메일로 로그인한 기기는 이 사람 공간에 연결된다 */
export async function putInvite(c: FbConfig, owner: User, email: string, inv: Invite) {
  try {
    await setDoc(doc(handle(c).fs, `invites/${normEmail(email)}`), { owner: owner.uid, data: JSON.stringify(inv), updatedAt: Date.now() });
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
    return snap.exists() ? safeJson<Invite | null>(snap.get('data'), null) : null;
  } catch (e) {
    explain(e);
  }
}
