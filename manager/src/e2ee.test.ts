// node --test src/e2ee.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytesToB64url, cleanCode, keyOf, newInviteCode, newKey, open, seal, sealFields, unwrapKey, wrapKey } from './e2ee.ts';

// 태블릿 E2eeTest.kt, PC e2ee_test.go 와 같은 값: 세 곳이 같은 형식인지 확인한다
const KEY = bytesToB64url(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const NONCE = Uint8Array.from({ length: 12 }, (_, i) => i);
export const VECTOR = 'e1:AAECAwQFBgcICQoLnaWJfE1IQXh7XtY4CfmD6EtU_RS4alN76Z3-pIZksRU';

test('같은 키·nonce 면 세 언어가 같은 글자를 만든다', () => {
  assert.equal(seal(keyOf(KEY)!, 'data', '안녕 studymate', NONCE), VECTOR);
});

test('잠그고 풀기, 다른 키·다른 필드로는 못 푼다', () => {
  const k = keyOf(newKey())!;
  const s = seal(k, 'data', '{"a":1}');
  assert.equal(open(k, 'data', s), '{"a":1}');
  assert.equal(open(keyOf(newKey()), 'data', s), undefined);
  assert.equal(open(k, 'text', s), undefined);
  assert.equal(open(null, 'data', s), undefined);
  assert.equal(open(k, 'data', 'plain'), 'plain');
  assert.equal(open(k, 'data', 'plain', true), undefined); // 지어낸 맨 글자
  assert.equal(open(k, 'date', '2026-12-24', true), '2026-12-24');
  assert.equal(open(null, 'data', 'plain', true), 'plain');
  assert.equal(open(k, 'at', 5, true), 5);
});

test('검색에 쓰는 필드와 숫자는 그대로 둔다', () => {
  const k = keyOf(newKey())!;
  const o = sealFields(k, { date: '2026-12-22', data: 'x', status: 'open', at: 5 });
  assert.equal(o.date, '2026-12-22');
  assert.equal(o.at, 5);
  assert.ok(String(o.data).startsWith('e1:'));
  assert.equal(open(k, 'status', o.status), 'open');
  assert.equal(sealFields(null, { data: 'x' }).data, 'x');
});

test('초대 번호로 감싼 키는 태블릿과 같은 형식이다 (E2eeTest.kt 와 같은 값)', async () => {
  const code = newInviteCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  const key = newKey();
  assert.equal(await unwrapKey(await wrapKey(key, cleanCode(code)), cleanCode(` ${code.toLowerCase().replace('-', ' ')}`)), key);
  assert.equal(await unwrapKey('w1:lduFclqm4_pUpP8TvYOCPw.BUDbIGa5KG0cpPgjaBGWasI2ik5J4rXBQr8TYMgXJcoXRaeAe2eGQbf-PrXb69-fV8-htOg2-RIA8rVt1rMthCt4SPIc47s', cleanCode('abcde fgh23')), 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA');
});

test('복구 비밀번호로 키를 감싸고 푼다', async () => {
  const key = newKey();
  const w = await wrapKey(key, 'correct horse');
  assert.equal(await unwrapKey(w, 'correct horse'), key);
  assert.equal(await unwrapKey(w, 'wrong'), null);
});
