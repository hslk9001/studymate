import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRICES as WEB_PRICES } from '../../../manager/src/prices.ts';
import { PRICES, costUsd, familyFromRequest, monthKey, priceOf, route, upstreamHeaders, usageOf } from '../relay.js';

const FID = 'abcdefghijklmnopqrstuvwxyz12';

test('pass key from every provider header', () => {
  assert.equal(familyFromRequest({ 'x-api-key': `smp.${FID}` }), FID);
  assert.equal(familyFromRequest({ authorization: `Bearer smp.${FID}` }), FID);
  assert.equal(familyFromRequest({ 'x-goog-api-key': `smp.${FID}` }), FID);
  assert.equal(familyFromRequest({}, { key: `smp.${FID}` }), FID);
});

test('real keys and short ids are refused', () => {
  assert.equal(familyFromRequest({ 'x-api-key': 'sk-ant-real-key' }), null);
  assert.equal(familyFromRequest({ 'x-api-key': 'smp.short' }), null);
  assert.equal(familyFromRequest({ 'x-api-key': `smp.${FID}/../x` }), null);
});

test('only known paths are relayed', () => {
  assert.equal(route('/claude/v1/messages', 'POST').upstream, 'https://api.anthropic.com/v1/messages');
  assert.equal(route('/openai/v1/responses', 'POST').provider, 'openai');
  assert.equal(route('/openai/v1/chat/completions', 'POST').billable, true);
  assert.equal(route('/openai/v1/models', 'GET').billable, false);
  const g = route('/gemini/v1beta/models/gemini-3.8-flash:generateContent', 'POST');
  assert.equal(g.model, 'gemini-3.8-flash');
  assert.equal(route('/openai/v1/files', 'POST'), null);
  assert.equal(route('/claude/v1/messages', 'GET'), null);
  assert.equal(route('/gemini/v1beta/models/x:streamGenerateContent', 'POST'), null);
});

test('usage parsing per provider', () => {
  assert.deepEqual(usageOf('claude', { model: 'claude-haiku-5-5', usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10 } }), { model: 'claude-haiku-5-5', inTok: 110, outTok: 50 });
  assert.deepEqual(usageOf('openai', JSON.stringify({ model: 'gpt-6-luna', usage: { input_tokens: 7, output_tokens: 3 } })), { model: 'gpt-6-luna', inTok: 7, outTok: 3 });
  assert.deepEqual(usageOf('openai', { usage: { prompt_tokens: 7, completion_tokens: 3 } }, 'gpt-5.6-luna'), { model: 'gpt-5.6-luna', inTok: 7, outTok: 3 });
  assert.deepEqual(usageOf('gemini', { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 4 } }, 'gemini-3.8-flash'), { model: 'gemini-3.8-flash', inTok: 5, outTok: 6 });
  assert.deepEqual(usageOf('claude', 'not json', 'm'), { model: 'm', inTok: 0, outTok: 0 });
});

test('prices: known, gemini fallbacks, unknown is expensive', () => {
  assert.equal(costUsd('claude-opus-5-6', 1e6, 0), 4);
  assert.deepEqual(priceOf('models/gemini-3.8-flash'), [1.5, 7.5]);
  assert.deepEqual(priceOf('gpt-6-luna-2026-11-05'), [0.1, 0.5]);
  assert.deepEqual(priceOf('gemini-9-flash'), [1.5, 7.5]);
  assert.deepEqual(priceOf('some-new-model'), [10, 50]);
  assert.deepEqual(PRICES, WEB_PRICES); // 웹 화면의 가격과 한도 계산이 어긋나지 않게
});

test('month key uses Korea time', () => {
  assert.equal(monthKey(Date.UTC(2026, 11, 31, 15, 30)), '202701');
  assert.equal(monthKey(Date.UTC(2026, 11, 31, 14, 30)), '202612');
});

test('real key only goes upstream, client key never forwarded', () => {
  const h = upstreamHeaders('claude', 'REAL', { 'x-api-key': `smp.${FID}`, 'anthropic-beta': 'b1', 'anthropic-dangerous-direct-browser-access': 'true' });
  assert.equal(h['x-api-key'], 'REAL');
  assert.equal(h['anthropic-beta'], 'b1');
  assert.equal(h['anthropic-dangerous-direct-browser-access'], undefined);
  assert.equal(upstreamHeaders('openai', 'REAL', { authorization: `Bearer smp.${FID}` }).authorization, 'Bearer REAL');
  assert.equal(upstreamHeaders('gemini', 'REAL', {})['x-goog-api-key'], 'REAL');
});
