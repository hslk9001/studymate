import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRICES as WEB_PRICES } from '../../../manager/src/prices.ts';
import { PER_MINUTE, PRICES, cleanBody, costUsd, enter, familyFromRequest, leave, monthKey, priceOf, route, safeError, tooFast, upstreamHeaders, usageOf, clientIp, knocked, knocking, logText, noisy, refusal } from '../relay.js';

const FID = 'abcdefghijklmnopqrstuvwxyz12';

test('pass key from every provider header', () => {
  assert.equal(familyFromRequest({ 'x-api-key': `smp.${FID}` }), FID);
  assert.equal(familyFromRequest({ authorization: `Bearer smp.${FID}` }), FID);
  assert.equal(familyFromRequest({ 'x-goog-api-key': `smp.${FID}` }), FID);
});

test('real keys and short ids are refused', () => {
  assert.equal(familyFromRequest({ 'x-api-key': 'sk-ant-real-key' }), null);
  assert.equal(familyFromRequest({ 'x-api-key': 'smp.short' }), null);
  assert.equal(familyFromRequest({ 'x-api-key': `smp.${FID}/../x` }), null);
});

test('only known paths are relayed', () => {
  assert.equal(route('/claude/v1/messages', 'POST').upstream, 'https://api.anthropic.com/v1/messages');
  assert.equal(route('/openai/v1/responses', 'POST').provider, 'openai');
  assert.equal(route('/openai/v1/chat/completions', 'POST'), null);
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
  assert.equal(costUsd('claude-opus-5-6', 1e5, 1e5), 2.4);
  assert.equal(costUsd('claude-haiku-5-5', 1e5, 0), 0.01);
  assert.equal(costUsd('claude-haiku-5-5', 2e5, 0), 0.1); // 긴 입력은 5배
  assert.equal(costUsd('gemini-3.1-pro-preview', 1e6, 0), 4); // 20만을 넘으면 2배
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
  const h = upstreamHeaders('claude', 'REAL', { 'x-api-key': `smp.${FID}`, 'anthropic-beta': 'fast-mode-2026-02-01, server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true' });
  assert.equal(h['x-api-key'], 'REAL');
  assert.equal(h['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(h['anthropic-dangerous-direct-browser-access'], undefined);
  assert.equal(upstreamHeaders('openai', 'REAL', { authorization: `Bearer smp.${FID}` }).authorization, 'Bearer REAL');
  assert.equal(upstreamHeaders('gemini', 'REAL', {})['x-goog-api-key'], 'REAL');
});

const raw = (o) => Buffer.from(JSON.stringify(o));

test('only what our apps send reaches the AI company', () => {
  const c = cleanBody('claude', raw({
    model: 'm', max_tokens: 900000, stream: true, speed: 'fast', tools: [{ type: 'web_search_20260318' }], service_tier: 'priority', mcp_servers: [],
    system: 's', output_config: { effort: 'low', format: { type: 'json_schema' }, task_budget: 1 }, fallbacks: 'default',
    messages: [{ role: 'user', content: [{ type: 'text', text: '안녕' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'x'.repeat(9000) } }] }],
  }));
  assert.deepEqual(Object.keys(c.body).sort(), ['fallbacks', 'max_tokens', 'messages', 'model', 'output_config', 'system']);
  assert.equal(c.body.max_tokens, 16000);
  assert.deepEqual(c.body.output_config, { effort: 'low', format: { type: 'json_schema' } });
  assert.ok(c.inTok > 5000 && c.inTok < 6000); // 사진 한 장 + 글 (사진 글자 수로 세지 않는다)
  const rare = cleanBody('claude', Buffer.from(JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '뷁'.repeat(1000) }] })));
  assert.ok(rare.inTok >= 3000); // 드문 글자는 하나가 3토큰까지 된다

  const o = cleanBody('openai', raw({ model: 'm', input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' }] }], stream: true, background: true, store: true, previous_response_id: 'r', tools: [], max_output_tokens: 8000, reasoning: { effort: 'low' }, text: {} }));
  assert.deepEqual(Object.keys(o.body).sort(), ['input', 'max_output_tokens', 'model', 'reasoning', 'store', 'text']);
  assert.equal(o.body.store, false);
  assert.equal(o.body.max_output_tokens, 8000);

  const g = cleanBody('gemini', raw({ systemInstruction: { parts: [{ text: 's' }] }, contents: [{ role: 'user', parts: [{ text: 'a' }, { inlineData: { mimeType: 'image/jpeg', data: 'AA' } }] }], tools: [{ googleSearch: {} }], generationConfig: { candidateCount: 8, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } } }));
  assert.deepEqual(g.body.generationConfig, { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' }, maxOutputTokens: 32000 });
  assert.equal(g.body.tools, undefined);
});

test('content whose cost cannot be known is refused', () => {
  const claude = (p) => cleanBody('claude', raw({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: [p] }] }));
  assert.ok(claude({ type: 'text', text: 'a' }));
  assert.ok(cleanBody('claude', raw({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: '연결 테스트' }] })));
  assert.equal(claude({ type: 'document', source: { type: 'url', url: 'https://x/big.pdf' } }), null);
  assert.equal(claude({ type: 'image', source: { type: 'url', url: 'https://x/a.jpg' } }), null);
  assert.equal(cleanBody('gemini', raw({ contents: [{ parts: [{ fileData: { fileUri: 'https://youtu.be/x' } }] }] })), null);
  assert.equal(cleanBody('gemini', raw({ systemInstruction: { parts: [{ fileData: {} }] }, contents: [{ parts: [{ text: 'a' }] }] })), null);
  assert.equal(cleanBody('openai', raw({ model: 'm', input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://x/a.jpg' }] }] })), null);
  assert.equal(cleanBody('openai', raw({ model: 'm', input: 'text' })), null);
  for (const bad of ['', 'null', '[]', '{', '{"messages":[]}']) assert.equal(cleanBody('claude', Buffer.from(bad)), null, bad);
  assert.equal(cleanBody('claude', undefined), null);
  assert.equal(cleanBody('claude', Buffer.alloc(9 * 1024 * 1024, 32)), null);
});

test('extras that cost more than we count are dropped from every part', () => {
  const cache = { cache_control: { type: 'ephemeral', ttl: '1h' } };
  const c = cleanBody('claude', raw({
    model: 'm', max_tokens: 1, system: [{ type: 'text', text: 's', ...cache }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'a', ...cache }, { type: 'image', ...cache, source: { type: 'base64', media_type: 'image/png', data: 'x', extra: 1 } }] }],
  }));
  assert.doesNotMatch(JSON.stringify(c.body), /cache_control|extra/);
  assert.deepEqual(c.body.system, [{ type: 'text', text: 's' }]);
  const o = cleanBody('openai', raw({ model: 'm', text: { format: { type: 'json_schema' }, verbosity: 'high' }, input: [{ role: 'user', content: [{ type: 'input_image', detail: 'original', image_url: 'data:image/png;base64,AA' }] }] }));
  assert.doesNotMatch(JSON.stringify(o.body), /detail|verbosity/);
  assert.equal(cleanBody('claude', raw({ model: 'm', max_tokens: 1, system: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }], messages: [{ role: 'user', content: 'a' }] })), null);
  assert.equal(cleanBody('gemini', raw({ systemInstruction: 's', contents: [{ parts: [{ text: 'a' }] }] })), null);
});

test('very long text (dearer per token on some models) is refused', () => {
  const ask = (n) => cleanBody('claude', raw({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: '가'.repeat(n) }] }));
  assert.ok(ask(60_000));
  assert.equal(ask(120_000), null);
  // 답 모양 안에 사진 칸과 같은 이름을 만들어 숨긴 긴 글도 센다
  const schema = { properties: { data: { description: 'a'.repeat(120_000) }, image_url: { description: 'a'.repeat(120_000) } } };
  assert.equal(cleanBody('claude', raw({ model: 'm', messages: [{ role: 'user', content: 'a' }], output_config: { format: { schema } } })), null);
  assert.equal(cleanBody('openai', raw({ model: 'm', input: [{ role: 'user', content: 'a' }], text: { format: { schema } } })), null);
  assert.equal(cleanBody('gemini', raw({ contents: [{ parts: [{ text: 'a' }] }], generationConfig: { responseJsonSchema: schema } })), null);
});

test('odd shapes never crash the filter', () => {
  const odd = [null, 0, '', 'x', [], {}, [null], [[]], [{}], { parts: [null] }, { type: 'text' }, { type: 'image' }, { type: 'input_image', image_url: {} }, { text: 1 }, { inlineData: null }, { __proto__: null }];
  for (const provider of ['claude', 'openai', 'gemini'])
    for (const a of odd)
      for (const b of odd)
        for (const key of ['messages', 'input', 'contents', 'system', 'instructions', 'systemInstruction', 'generationConfig', 'text', 'reasoning', 'output_config'])
          for (const j of [{ [key]: a }, { messages: [{ role: a, content: [b] }], input: [{ content: b }], contents: [{ parts: [b] }], [key]: a }, { messages: [a, b], input: [a, b], contents: [a, b] }]) {
            const out = cleanBody(provider, raw(j));
            assert.ok(out === null || typeof out.body === 'object');
          }
});

test('one space cannot hold every seat while it waits for answers', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(() => enter('a')), [true, true, true, true, false]);
  assert.ok(enter('b'));
  leave('a');
  assert.ok(enter('a'));
  assert.ok(!enter('a'));
});

test('company errors never carry our key or account to a device', () => {
  assert.equal(safeError(400, '{"error":{"message":"Unsupported parameter: reasoning.effort"}}'), null);
  for (const [status, text] of [[401, 'Incorrect API key provided: sk-proj-ab***yz'], [400, 'API key not valid'], [429, 'Rate limit reached for organization org-abc'], [403, 'x'], [500, 'x'], [404, 'x']]) {
    const e = safeError(status, text);
    assert.ok(e && !/sk-|org-/.test(e[2]), `${status}`);
  }
});

test('server logs keep the reason but not what a student wrote or photographed', () => {
  const out = logText('{"error":{"message":"Invalid value at contents[0]: 피타고라스 정리가 \\"' + 'iVBORw0KGgo'.repeat(20) + '\\""}}');
  assert.match(out, /Invalid value at contents\[0\]/);
  assert.doesNotMatch(out, /피타|iVBOR/);
});

test('one space cannot burst past the per-minute limit', () => {
  const t = 60000 * 100;
  for (let i = 0; i < PER_MINUTE; i++) assert.equal(tooFast('a', t + i), false);
  assert.equal(tooFast('a', t + 100), true);
  assert.equal(tooFast('b', t + 100), false);
  assert.equal(tooFast('a', t + 60000), false);
});

test('guessing pass keys is stopped before the database is read', () => {
  const t = 60000 * 200;
  for (let i = 0; i < 20; i++) {
    assert.equal(knocking('9.9.9.9', t), false);
    knocked('9.9.9.9', t);
  }
  assert.equal(knocking('9.9.9.9', t), true);
  assert.equal(knocking('8.8.8.8', t), false);
  assert.equal(knocking('9.9.9.9', t + 60000), false);
  assert.equal(clientIp({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' }), '9.9.9.9'); // 지어낸 앞쪽 주소에 속지 않는다
});

test('monthly, daily and whole-service caps', () => {
  const base = { cap: 3, total: 30 };
  const no = (owner, spent) => refusal(owner, { month: 0, today: 0, here: 0, all: 0, ...spent }, base)?.[0] ?? null;
  assert.equal(no(undefined, {}), null);
  assert.equal(no(undefined, { month: 3 }), 429);
  assert.equal(no(undefined, { month: 2, today: 1.5 }), 429);
  assert.equal(no({ capUsd: 10 }, { month: 4, today: 1.5 }), null);
  assert.equal(no(undefined, { month: 1, today: 0.75, here: 0.75 }), 429); // 한 학생이 하루 몫을 혼자 다 쓰지 못하게
  assert.equal(no(undefined, { month: 1, today: 1, here: 0.7 }), null);
  assert.equal(no({ capUsd: 0 }, {}), 403);
  assert.equal(no({ blocked: 1, capUsd: 10 }, {}), 403);
  // 전체 한도의 뒤쪽 절반은 운영자가 한도를 정해 준 선생님만
  assert.equal(no(undefined, { all: 15 }), 429);
  assert.equal(no({ capUsd: 3 }, { all: 15 }), null);
  assert.equal(no({ capUsd: 3 }, { all: 30 }), 429);
});

test('one space cannot flood the teacher with notifications', () => {
  const t = 60000 * 300;
  for (let i = 0; i < 20; i++) assert.equal(noisy('a', t), false);
  assert.equal(noisy('a', t), true);
  assert.equal(noisy('b', t), false);
  assert.equal(noisy('a', t + 60000), false);
});
