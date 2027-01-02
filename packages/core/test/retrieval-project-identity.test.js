import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find } from '../retrieval.js';

test('equal task IDs in separate projects retain separate results and source agreement', async () => {
  const first = { id: '1', projectId: 'team/writing', title: 'Release guide' };
  const second = { id: '1', projectId: 'team/client-work', title: 'Release checklist' };
  const adapter = { bulkFetch: async () => [first, second], searchByQuery: async () => [second] };
  const both = await find('release', { adapter, cache: false, explain: true, rerank: true });
  assert.equal(both.count, 2);
  assert.deepEqual(both.tasks.map(task => task.projectId), ['team/client-work', 'team/writing']);
  assert.deepEqual(both.tasks[0].sources, ['keyword', 'native']);
  assert.deepEqual(both.tasks[1].sources, ['keyword']);
  const gated = await find('release', { adapter, cache: false, minSources: 2 });
  assert.deepEqual(gated.tasks.map(task => task.projectId), ['team/client-work']);
});

test('completed history in another project survives an equal open-task ID', async () => {
  const adapter = {
    bulkFetch: async () => [{ id: '1', projectId: 'team/writing', title: 'Release guide' }],
    listCompletedTasks: async () => [{ id: '1', projectId: 'team/client-work', title: 'Release checklist', status: 'completed' }],
  };
  const result = await find('release', { adapter, cache: false, includeCompleted: true });
  assert.equal(result.count, 2);
  assert.deepEqual(result.tasks.map(task => task.projectId), ['team/writing', 'team/client-work']);
});


test('similar retains equal IDs belonging to another project', async () => {
  const { similar } = await import('../retrieval.js');
  const first = { id: '1', projectId: 'writing', title: 'Release guide' };
  const second = { id: '1', projectId: 'client-work', title: 'Release checklist' };
  const adapter = { bulkFetch: async () => [first, second], embeddings: async texts => texts.map(() => [1, 0]) };
  const result = await similar('1', { adapter, cache: false });
  assert.equal(result.source.projectId, 'writing');
  assert.deepEqual(result.similar.map(item => [item.id, item.projectId, item.score]), [['1', 'client-work', 1]]);
});
