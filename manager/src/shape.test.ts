import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE, SCHEDULE, SUBMISSION, shape } from './shape.ts';

test('망가진 기록은 칸마다 기본값으로 바뀐다', () => {
  for (const junk of [null, 5, 'x', [], [null], {}]) assert.equal(shape(junk, DEVICE).lockReasons.length, 0);
  const d = shape({ name: 5, lockReasons: 5, today: null, pc: 7, aiApps: {}, battery: 80 }, DEVICE);
  assert.deepEqual([d.name, d.lockReasons, d.today, d.pc, d.aiApps, d.battery], ['', [], { date: '', items: {} }, undefined, undefined, 80]);
  assert.deepEqual(shape({ today: { date: 'd', items: { a: null, b: { state: 'done' } } } }, DEVICE).today.items, {
    a: { state: '', attempts: 0, lastVerdict: '', distractions: 0 },
    b: { state: 'done', attempts: 0, lastVerdict: '', distractions: 0 },
  });
});

test('목록 속이 비어도 순서는 그대로다 (문제와 답이 어긋나지 않게)', () => {
  const s = shape({ title: '퀴즈', quiz: { questions: [null, { q: '2번' }], answers: [null, '답'], results: 5, score: 1, total: 2 } }, SUBMISSION);
  assert.equal(s.quiz.questions[1].q, '2번');
  assert.deepEqual(s.quiz.answers, ['', '답']);
  assert.deepEqual(s.quiz.results, []);
  assert.equal(s.ai, undefined);
});

test('멀쩡한 기록은 그대로 둔다', () => {
  const s = { date: '2026-12-24', items: [{ id: 'a', start: '09:00', end: '10:00', title: 't', subject: '', detail: '', kind: 'study', requirePhoto: true, criteria: '', quiz: { mode: 'none', count: 3, questions: [] }, later: 1 }], note: 'n', source: 'manager', paperSubmissionId: '', updatedAt: 3 };
  assert.deepEqual(shape(s, SCHEDULE), s);
});

test('지어낸 수천 줄·수백만 글자는 잘라서 읽는다', () => {
  const s = shape({ note: '가'.repeat(900_000), items: Array.from({ length: 15_000 }, (_, i) => ({ id: String(i) })) }, SCHEDULE);
  assert.deepEqual([s.items.length, s.items[299].id, s.note.length], [300, '299', 20_000]);
  const many = Object.fromEntries(Array.from({ length: 15_000 }, (_, i) => [`k${i}`, {}]));
  assert.equal(Object.keys(shape({ today: { items: many } }, DEVICE).today.items).length, 300);
});
