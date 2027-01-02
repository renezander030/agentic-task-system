import { test } from 'node:test';
import assert from 'node:assert/strict';
import { similar } from '../retrieval.js';

test('finite embeddings keep cosine order at tiny and huge scales', async () => {
  for (const scale of [1e-200, 1e200, Number.MIN_VALUE, Number.MAX_VALUE]) {
    const adapter = {
      bulkFetch: async () => ['source', 'low', 'zero', 'high', 'nan', 'inf'].map((id) => ({ id, title: id, projectId: 'p' })),
      embeddings: async () => [[scale, 0], [0, scale], [0, 0], [scale, 0], [NaN, 0], [Infinity, 0]],
    };
    const result = await similar('source', { adapter, cache: false, limit: 5 });
    assert.deepEqual(result.similar.map((item) => item.id), ['high', 'low']);
    assert.deepEqual(result.similar.map((item) => item.score), [1, 0]);
  }
});
