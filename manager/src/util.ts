export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 한국 시각. getUTC… 로 읽는다. 날짜와 시각은 기기의 시간대가 아니라 태블릿·PC·서버와 같이 한국 시각으로 센다 (해외에 있는 선생님, 시간대를 바꾼 학생 기기) */
const kst = (t: number | Date) => new Date(Number(t) + 9 * 3600_000);

export function dateKey(t: number | Date = Date.now()): string {
  const d = kst(t);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 오늘 0시부터 지난 분 (한국 시각) */
export function minuteOfDay(t: number | Date = Date.now()): number {
  const d = kst(t);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(Date.UTC(y, m - 1, d + days));
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const DOW_LONG = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

/** 큰 날짜 머리말용: 「2026.12.21」 + 「MON」 */
export function bigDate(key: string): { ymd: string; dow: string } {
  const [y, m, d] = key.split('-').map(Number);
  return { ymd: `${y}.${String(m).padStart(2, '0')}.${String(d).padStart(2, '0')}`, dow: DOW_LONG[new Date(y, m - 1, d).getDay()] };
}

export function dateLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const today = dateKey();
  let rel = '';
  if (key === today) rel = ' (오늘)';
  else if (key === addDays(today, 1)) rel = ' (내일)';
  else if (key === addDays(today, -1)) rel = ' (어제)';
  return `${m}월 ${d}일 ${WEEK[dt.getDay()]}요일${rel}`;
}

export function timeLabel(ms: number): string {
  if (!ms) return '-';
  const m = minuteOfDay(ms);
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function agoLabel(ms: number): string {
  if (!ms) return '기록 없음';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

export function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** "9:5", "9시 30" → "09:05", "09:30". 밤 12시는 "24:00" */
export function normalizeTime(v: string): string {
  const m = /^(\d{1,2})(?::|시\s*)?(\d{0,2})/.exec(v.trim());
  if (!m) return v;
  const h = Math.min(24, Number(m[1]));
  const mi = h === 24 ? 0 : Math.min(59, Number(m[2] || 0));
  return `${pad2(h)}:${pad2(mi)}`;
}
/** 끝나는 시각의 00:00 은 그날 밤 12시다 */
export function normalizeEnd(v: string): string {
  const t = normalizeTime(v);
  return t === '00:00' ? '24:00' : t;
}
/** <input type="time"> 은 24:00 을 못 보여 준다 */
export const timeInput = (v: string) => (v === '24:00' ? '00:00' : v);

/** Firebase·브라우저가 주는 영어 오류를 읽을 수 있는 말로 바꾼다. 우리가 쓴 한글은 그대로 둔다 */
export function koError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/[가-힣]/.test(m)) return m;
  if (/offline|unavailable|network|connection failed|failed to (fetch|get doc)|load failed|time.?out|deadline/i.test(m)) return '인터넷 연결을 확인하고 다시 해 주세요.';
  if (/permission|insufficient/i.test(m)) return '이 공간을 쓸 권한이 없어요. 로그인한 계정이나 연결을 확인해 주세요.';
  if (/quota|resource.?exhausted/i.test(m)) return 'Firebase 사용 한도를 다 썼어요. 잠시 뒤에 다시 해 주세요.';
  return `잘 안 됐어요. 다시 해 주세요. (${m})`;
}

/** 저장이 8초 넘게 안 끝나면 끝날 때까지 화면 아래에 알려 준다 (components.tsx Toasts). 와이파이만 잡히고 인터넷이 먹통이면 브라우저는 「끊김」이라고 하지 않는다 */
export async function saving<T>(p: Promise<T>): Promise<T> {
  let told = 0;
  const tell = (detail: number) => window.dispatchEvent(new CustomEvent('studymate-slow', { detail }));
  const t = setTimeout(() => tell((told = 1)), 8000);
  try {
    return await p;
  } finally {
    clearTimeout(t);
    if (told) tell(-1);
  }
}

/** 받침에 맞는 조사: josa('민수', '이', '가') → 「민수가」. 한글로 끝나지 않으면 「Tom이(가)」 */
export function josa(word: string, a: string, b: string): string {
  const c = /([가-힣A-Za-z0-9])[^가-힣A-Za-z0-9]*$/.exec(word)?.[1] ?? '';
  return word + (/[가-힣]/.test(c) ? ((c.charCodeAt(0) - 0xac00) % 28 ? a : b) : `${a}(${b})`);
}

export function copyText(text: string, toast: (msg: string, kind?: 'ok' | 'err') => void, ok = '복사했어요') {
  void navigator.clipboard?.writeText(text).then(
    () => toast(ok),
    () => toast('복사하지 못했어요. 글을 길게 눌러 복사해 주세요', 'err'),
  );
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export function randomId(len = 20): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

/** 10자가 넘어도 금방 맞힐 수 있는 비밀번호: 숫자만, 같은 글자 반복, 자판·알파벳 순서 */
export function easyPassword(pw: string): boolean {
  const p = pw.toLowerCase();
  const rows = ['abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnm', 'password', 'studymate'];
  const stem = p.replace(/[^a-z]+$/, ''); // 뒤에 붙인 숫자·기호는 빼고 본다
  return /^\d+$/.test(p) || new Set(p).size < 5 || (stem.length > 3 && rows.some((r) => r.startsWith(stem)));
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const utf8 = (text: string) => new TextEncoder().encode(text);

export const PIN_OK = /^\d{6,8}$/;
const PIN_ITER = 300_000;
/**
 * 보호자 PIN 을 저장할 모양. 연결 코드를 뜯어본 학생이 설정을 읽어도 PIN 을 맞혀 보기 어렵게 일부러 느린 PBKDF2 를 쓴다.
 * old: 이 모양을 모르는 예전 버전 기기가 있을 때 쓰는 sha256(salt + pin)
 */
export async function pinFields(pin: string, old = false, pinSalt = randomId(12)): Promise<{ pinSalt: string; pinHash: string }> {
  if (old) return { pinSalt, pinHash: hex(await crypto.subtle.digest('SHA-256', utf8(pinSalt + pin))) };
  const key = await crypto.subtle.importKey('raw', utf8(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: utf8(pinSalt), iterations: PIN_ITER }, key, 256);
  return { pinSalt, pinHash: `p2:${PIN_ITER}:${hex(bits)}` };
}

export function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(text: string): string {
  const norm = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm + '==='.slice((norm.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** 사진 파일을 긴 변 maxSide 픽셀의 JPEG base64(접두어 없음)로 줄인다. */
export async function fileToJpegBase64(file: Blob, maxSide = 1568, quality = 0.82): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

export function jpegSrc(b64: string): string {
  return `data:image/jpeg;base64,${b64}`;
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sortItems<T extends { start: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
}

export function safeJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || !text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** 잊어도 괜찮은 것을 이 브라우저에 적어 둔다. 저장 공간이 꽉 차도 하던 일은 이어지게 한다. 적었으면 true */
export function remember(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** 오늘부터 그 날까지 며칠 남았나 (지났으면 음수) */
export function daysUntil(key: string, today: string = dateKey()): number {
  const [y1, m1, d1] = today.split('-').map(Number);
  const [y2, m2, d2] = key.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

export const ddayLabel = (n: number) => (n === 0 ? 'D-day' : n > 0 ? `D-${n}` : `D+${-n}`);

/** 오늘 이후 시험만, 가까운 순 */
export function upcomingExams<T extends { date: string; name: string }>(exams: T[] | undefined, today: string = dateKey()): (T & { left: number })[] {
  return (exams ?? [])
    .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.name.trim())
    .map((e) => ({ ...e, left: daysUntil(e.date, today) }))
    .filter((e) => e.left >= 0)
    .sort((a, b) => a.left - b.left);
}

/** "2027-01-12" → "1/12" */
export function mdLabel(key: string): string {
  const [, m, d] = key.split('-').map(Number);
  return `${m}/${d}`;
}

/** 시험용 설정 (에뮬레이터 주소 등). 배포한 웹에서는 늘 null 이라, 누가 저장소에 넣어도 데이터가 다른 서버로 가지 않는다 */
export const devFlag = (key: string): string | null => (import.meta.env.DEV ? localStorage.getItem(key) : null);
