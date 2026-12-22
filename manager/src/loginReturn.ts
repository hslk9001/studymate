/** 로그인 페이지에서 돌아온 주소인지 (#login=…) */
export const isLoginReturn = (hash: string) => hash.startsWith('#login=');

/** 이 기기가 보낸 로그인(state)일 때만 토큰을 받는다. 남이 만든 링크로 남의 계정에 로그인되는 것을 막는다 */
export function parseReturn(hash: string, state: string | null): { token: string } | { error: string } | null {
  if (!isLoginReturn(hash)) return null;
  const q = new URLSearchParams(hash.slice('#login='.length));
  if (!state || q.get('state') !== state) return { error: 'studymate/state-mismatch' };
  const token = q.get('token');
  return token ? { token } : { error: q.get('error') || 'auth/internal-error' };
}
