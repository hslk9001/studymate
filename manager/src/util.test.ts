// node --test src/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, dateKey, easyPassword, josa, koError, minuteOfDay, normalizeEnd, normalizeTime, PIN_OK, pinFields, timeInput, timeLabel, toMinutes } from './util.ts';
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

test('어느 나라에서 열어도 날짜와 시각은 한국 기준', () => {
  const was = process.env.TZ;
  for (const tz of ['Asia/Seoul', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
    process.env.TZ = tz;
    const t = Date.UTC(2026, 11, 31, 15, 5); // 한국은 1월 1일 0시 5분
    assert.equal(dateKey(t), '2027-01-01', tz);
    assert.equal(timeLabel(t), '00:05', tz);
    assert.equal(minuteOfDay(t - 600_000), 23 * 60 + 55, tz);
    assert.equal(addDays('2026-12-31', 1), '2027-01-01', tz);
    assert.equal(addDays('2027-03-01', -1), '2027-02-28', tz);
  }
  process.env.TZ = was;
  assert.equal(timeLabel(1e300), 'NaN:NaN'); // 지어낸 시각이 화면을 멈추지 않는다
});

test('영어 오류는 읽을 수 있는 말로, 한글 오류는 그대로', () => {
  assert.match(koError(new Error('Failed to get document because the client is offline.')), /인터넷/);
  assert.match(koError(new TypeError('Load failed')), /인터넷/);
  assert.match(koError(new Error('Connection failed.')), /인터넷/);
  assert.match(koError(new Error('Failed to get documents from server. (However, these documents may exist in the local cache.)')), /인터넷/);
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

test('쉬운 복구 비밀번호는 거절한다', () => {
  for (const p of ['1234567890', 'aaaaaaaaaa', 'abababab12ab', 'qwertyuiop', 'abcdefghij', 'Password123!', 'studymate2026']) assert.ok(easyPassword(p), p);
  for (const p of ['correct-horse-1', '우리집고양이는나비예요', 'kim-math-2027']) assert.ok(!easyPassword(p), p);
});

test('보호자 PIN: 태블릿(EngineTest.kt)·PC(policy_test.go)와 같은 값', async () => {
  assert.equal((await pinFields('123456', false, 'saltX')).pinHash, 'p2:300000:ff2aeed6c6e4a9cebbb259b670b30fb0ea28a3bd3a55f17350389e50ff4d969c');
  assert.equal((await pinFields('1234', true, 'saltX')).pinHash, 'a8a712ff69ad7bc596ed3becaed415046ad62265113b08194852d2606aa81ca4');
  assert.ok(PIN_OK.test('123456') && !PIN_OK.test('1234'));
});
