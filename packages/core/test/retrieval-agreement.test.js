import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, fuse, rrf } from '../retrieval.js';

test('repeated branch hits cannot inflate scores or meet a two-source gate', async () => {
  const task = { id: 'one', title: 'Runbook', projectId: 'p' };
  const adapter = { bulkFetch: async () => [], searchByQuery: async () => [task, task] };
  const gated = await find('runbook', { adapter, cache: false, minSources: 2 });
  assert.equal(gated.count, 0);
  const plain = await find('runbook', { adapter, cache: false, explain: true });
  assert.deepEqual(plain.tasks[0].sources, ['native']);
  assert.equal(plain.tasks[0].explain.length, 1);
  assert.deepEqual(rrf([['a', 'b', 'b', 'b']]), ['a', 'b']);
  const fused = fuse([{ name: 'native', docs: [task, task] }, { name: 'native', docs: [task] }]);
  assert.deepEqual(fused[0].sources, ['native']);
  const two = fuse([{ name: 'native', docs: [task] }, { name: 'keyword', docs: [task] }]);
  assert.deepEqual(two[0].sources, ['native', 'keyword']);
  assert.ok(two[0].rrf > fused[0].rrf);
});
