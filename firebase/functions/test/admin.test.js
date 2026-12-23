import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAi, enforceModel, isOperator } from '../admin.js';
import { route } from '../relay.js';

const tok = (o) => ({ email: 'Boss@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...o });

test('only the listed, verified google account is the operator', () => {
  assert.equal(isOperator(tok(), 'boss@example.com'), true);
  assert.equal(isOperator(tok(), 'other@example.com, BOSS@example.com'), true);
  assert.equal(isOperator(tok(), ''), false);
  assert.equal(isOperator(tok({ email: '' }), ''), false);
  assert.equal(isOperator(tok({ email: 'x@example.com' }), 'boss@example.com'), false);
  assert.equal(isOperator(tok({ email_verified: false }), 'boss@example.com'), false);
  assert.equal(isOperator(tok({ firebase: { sign_in_provider: 'password' } }), 'boss@example.com'), false);
  assert.equal(isOperator(null, 'boss@example.com'), false);
});

const AI = { provider: 'claude', model: 'claude-sonnet-5-6', geminiModel: 'gemini-helium', openaiModel: 'gpt-6-luna', aiRoutes: { apps: { provider: 'claude', model: 'claude-haiku-5-5' } } };

test('AI choice is checked', () => {
  assert.deepEqual(cleanAi({ ...AI, extra: 1 }, ['claude']), AI);
  assert.throws(() => cleanAi(AI, ['openai']), /회사/);
  assert.throws(() => cleanAi({ ...AI, model: '../x' }, ['claude']), /모델/);
  assert.throws(() => cleanAi({ ...AI, aiRoutes: { photo: { provider: 'openai', model: '' } } }, ['claude']), /기능별/);
});

test('devices can only use the models the operator chose', () => {
  const claude = route('/claude/v1/messages', 'POST');
  // 고른 모델은 그대로
  assert.equal(enforceModel(claude, { model: 'claude-haiku-5-5', max_tokens: 1 }, {}, AI).body, '{"model":"claude-haiku-5-5","max_tokens":1}');
  // 고르지 않은 모델은 기본 모델로, 모델마다 다른 옵션은 뗀다
  const out = enforceModel(claude, { model: 'claude-fable-5-2', max_tokens: 1, fallbacks: 'default' }, { 'anthropic-beta': 'server-side-fallback-2026-07-01,structured-outputs' }, AI);
  assert.deepEqual(JSON.parse(out.body), { model: 'claude-sonnet-5-6', max_tokens: 1 });
  assert.equal(out.headers['anthropic-beta'], 'structured-outputs');
  assert.equal(out.model, 'claude-sonnet-5-6');
  const g = enforceModel(route('/gemini/v1beta/models/gemini-4-carbon:generateContent', 'POST'), { generationConfig: { thinkingConfig: {}, a: 1 } }, {}, AI);
  assert.match(g.upstream, /models\/gemini-helium:generateContent$/);
  assert.deepEqual(JSON.parse(g.body), { generationConfig: { a: 1 } });
  // 아직 고르지 않았으면 가격을 아는 모델만
  assert.equal(enforceModel(claude, { model: 'claude-fable-5-2' }, {}, null).model, 'claude-fable-5-2');
  assert.equal(enforceModel(claude, { model: 'claude-very-expensive' }, {}, null), null);
  assert.equal(enforceModel(claude, { model: 'constructor' }, {}, null), null);
});
