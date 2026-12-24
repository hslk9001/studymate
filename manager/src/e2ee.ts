// 종단간 암호화. 공간(사람·사람 목록)마다 AES-256 키 하나. 키는 연결 코드(QR)로 오가고, Firebase에는 비밀번호나 초대 번호로 잠근 것만 올라간다.
// 문서의 글자 필드를 "e1:" + base64url(nonce 12 | 암호문 | 태그 16) 으로 바꾼다. AAD 는 필드 이름이라 필드끼리 바꿔치기할 수 없다.
// 같은 형식: 태블릿 core/E2ee.kt, PC internal/remote/e2ee.go
import { gcm } from '@noble/ciphers/aes.js';

const PREFIX = 'e1:';
const WRAP = 'w1:';
/** 검색·규칙·서버가 쓰는, 잠그지 않는 필드 */
export const PLAIN = new Set(['date', 'month', 'owner', 'blocked']);

const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToB64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export type Key = Uint8Array;

export function newKey(): string {
  return bytesToB64url(crypto.getRandomValues(new Uint8Array(32)));
}
/** 연결 코드의 키 글자 → 키 (모양이 틀리면 null) */
export function keyOf(s?: string | null): Key | null {
  if (!s) return null;
  try {
    const k = b64urlToBytes(s);
    return k.length === 32 ? k : null;
  } catch {
    return null;
  }
}

export function seal(k: Key, field: string, text: string, nonce = crypto.getRandomValues(new Uint8Array(12))): string {
  const ct = gcm(k, nonce, enc.encode(field)).encrypt(enc.encode(text));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce);
  out.set(ct, 12);
  return PREFIX + bytesToB64url(out);
}

/**
 * 잠긴 글자면 푼다. 키가 없거나 틀리면 undefined (없는 필드처럼).
 * strict: 잠겨 있어야 할 자리에 맨 글자가 있으면 키 없는 사람(서버를 뚫은 사람 등)이 지어낸 것이니 버린다.
 */
export function open(k: Key | null, field: string, v: unknown, strict = false): unknown {
  if (typeof v !== 'string') return v;
  if (!v.startsWith(PREFIX)) return strict && k && !PLAIN.has(field) ? undefined : v;
  if (!k) return undefined;
  try {
    const b = b64urlToBytes(v.slice(PREFIX.length));
    return dec.decode(gcm(k, b.subarray(0, 12), enc.encode(field)).decrypt(b.subarray(12)));
  } catch {
    return undefined;
  }
}

/** 문서에 쓰기 전: PLAIN 이 아닌 글자 필드를 모두 잠근다. 키가 없으면 그대로 */
export function sealFields<T extends Record<string, unknown>>(k: Key | null, o: T): T {
  if (!k) return o;
  const out: Record<string, unknown> = { ...o };
  for (const [f, v] of Object.entries(o)) if (typeof v === 'string' && !PLAIN.has(f)) out[f] = seal(k, f, v);
  return out as T;
}

// ---------------------------------------------------------------- 복구 비밀번호 (구글 계정으로 되찾기)
// 키를 비밀번호로 한 번 더 잠가 users/{uid} 에 둔다. 비밀번호를 모르면 Firebase 주인도 못 푼다.

const ITER = 600_000;

// 학생 구글 메일 초대에도 같은 방식으로 키를 싣는다. 비밀번호 자리에 초대 번호(50비트)를 쓰고, 번호는 선생님이 학생에게 직접 알려 준다.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 I·O·0·1 을 뺀 32글자
export function newInviteCode(): string {
  const s = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => CODE_CHARS[b & 31]).join('');
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
/** 소문자나 빈칸·줄표를 섞어 넣어도 되게. 태블릿 E2ee.kt cleanCode 와 같다 */
export const cleanCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

async function passKey(password: string, salt: BufferSource): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, base, 256));
}

export async function wrapKey(key: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const sealed = seal(await passKey(password, salt), 'wrap', key);
  return WRAP + bytesToB64url(salt) + '.' + sealed.slice(PREFIX.length);
}

/** 비밀번호가 틀리면 null */
export async function unwrapKey(w: string, password: string): Promise<string | null> {
  if (!w.startsWith(WRAP)) return null;
  const [salt, body] = w.slice(WRAP.length).split('.');
  if (!salt || !body) return null;
  const v = open(await passKey(password, b64urlToBytes(salt)), 'wrap', PREFIX + body);
  return typeof v === 'string' && keyOf(v) ? v : null;
}
