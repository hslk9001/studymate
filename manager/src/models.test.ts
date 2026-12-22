import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgradeModels } from './models.ts';

test('예전 기본·추천 모델만 현행으로 올리고, 직접 고른 다른 모델은 그대로 둔다', () => {
  const g = {
    managerName: '선생님',
    model: 'claude-opus-5-5',
    openaiModel: 'gpt-4.1',
    aiRoutes: { photo: { provider: 'claude' as const, model: 'claude-sonnet-5-5' }, quiz: { provider: 'claude' as const, model: '' } },
  };
  const n = upgradeModels(g)!;
  assert.equal(n.managerName, '선생님');
  assert.equal(n.model, 'claude-opus-5-6');
  assert.equal(n.openaiModel, 'gpt-4.1');
  assert.deepEqual(n.aiRoutes, { photo: { provider: 'claude', model: 'claude-sonnet-5-6' }, quiz: { provider: 'claude', model: '' } });
  assert.equal(upgradeModels(n), null); // 두 번째에는 할 일이 없다
  assert.equal(upgradeModels({}), null);
});
