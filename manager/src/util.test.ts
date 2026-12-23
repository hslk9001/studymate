// node --test src/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { josa, koError, normalizeEnd, normalizeTime, timeInput, toMinutes } from './util.ts';
import { looseText } from './notebook.ts';

test('밤 12시까지인 일정은 24:00 으로 남는다', () => {
  assert.equal(normalizeTime('9시 5'), '09:05');
  assert.equal(normalizeTime('24:00'), '24:00');
  assert.equal(normalizeTime('24:30'), '24:00');
  assert.equal(normalizeEnd('00:00'), '24:00');
  assert.equal(normalizeEnd('23:30'), '23:30');
  assert.ok(toMinutes(normalizeEnd('00:00')) > toMinutes('22:00'));
  assert.equal(timeInput('24:00'), '00:00');
});

test('영어 오류는 읽을 수 있는 말로, 한글 오류는 그대로', () => {
  assert.match(koError(new Error('Failed to get document because the client is offline.')), /인터넷/);
  assert.match(koError(new TypeError('Load failed')), /인터넷/);
  assert.match(koError(new Error('Missing or insufficient permissions.')), /권한/);
  assert.equal(koError(new Error('복구 비밀번호가 틀렸어요.')), '복구 비밀번호가 틀렸어요.');
});

test('받침에 맞는 조사', () => {
  assert.equal(josa('민수', '이', '가'), '민수가');
  assert.equal(josa('선생님', '이', '가'), '선생님이');
  assert.equal(josa('김쌤(수학)', '을', '를'), '김쌤(수학)을');
  assert.equal(josa('Tom', '이', '가'), 'Tom이(가)');
});

test('퀴즈 답 견주기: 문장부호는 무시하고 음수·소수는 구분한다', () => {
  assert.equal(looseText('사과.'), looseText(' 사과 '));
  assert.equal(looseText('−2'), looseText('-2'));
  assert.notEqual(looseText('-2'), looseText('2'));
  assert.notEqual(looseText('1.5'), looseText('15'));
});
