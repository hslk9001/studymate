// node --test src/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { koError, normalizeEnd, normalizeTime, timeInput, toMinutes } from './util.ts';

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
