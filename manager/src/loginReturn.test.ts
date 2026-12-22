import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReturn } from './loginReturn.ts';

test('이 기기가 시작한 로그인만 받는다', () => {
  const ok = '#login=' + new URLSearchParams({ state: 'abc', token: 'a.b+c=' });
  assert.deepEqual(parseReturn(ok, 'abc'), { token: 'a.b+c=' });
  assert.deepEqual(parseReturn(ok, 'other'), { error: 'studymate/state-mismatch' });
  assert.deepEqual(parseReturn(ok, null), { error: 'studymate/state-mismatch' });
  assert.deepEqual(parseReturn('#login=state=abc&error=auth%2Fx', 'abc'), { error: 'auth/x' });
  assert.equal(parseReturn('#c=SM1.abc', 'abc'), null);
});
