import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, fuse } from '../retrieval.js';
import { find as ticktickFind } from '../../adapter-ticktick/tasks.js';
const task = { id: 't1', fullId: 't1', title: 'deploy', content: '', projectId: 'sample-project-alpha', fullProjectId: 'sample-project-alpha' };
for (const projectId of [undefined, 'sample-p', 'SAMPLE-PROJECT-ALPHA']) {
  test(`find uses explicit project identity: ${projectId}`, async () => {
    const hit = { id: task.id, title: task.title, projectId };
    for (const project of [undefined, task.projectId]) {
      const result = await find('deploy', { cache: false, project, minSources: 2, adapter: { bulkFetch: async () => [task], searchByQuery: async () => [hit] } });
      assert.equal(result.count, projectId === 'sample-p' ? 0 : 1);
      if (result.count) assert.deepEqual(result.tasks[0].sources, ['keyword', 'native']);
    }
  });
  test(`direct fuse uses explicit project identity: ${projectId}`, () => {
    const result = fuse([{ name: 'one', docs: [task] }, { name: 'two', docs: [{ id: task.id, projectId }] }]);
    assert.equal(result.length, projectId === 'sample-p' ? 2 : 1);
    if (result.length === 1) assert.deepEqual(result[0].sources, ['one', 'two']);
  });
}
test('TickTick vector hits without project retain agreement', async () => {
  const result = await ticktickFind('deploy', { minSources: 2 }, { loadCorpus: async () => ({ corpus: [task], fromCache: false, ageMs: null }), vectorHybrid: async () => [{ id: task.id, title: task.title, project: 'Ops', score: 0.9 }] });
  assert.equal(result.count, 1);
  assert.deepEqual(result.tasks[0].sources, ['hybrid', 'keyword']);
});
test('completed history without project represents the unique corpus task once', async () => {
  const result = await find('deploy', { cache: false, includeCompleted: true, adapter: { bulkFetch: async () => [task], listCompletedTasks: async () => [{ id: task.id, title: task.title }] } });
  assert.equal(result.count, 1);
});
test('conflicting projects and ambiguous projectless hits remain separate', () => {
  const docs = [task, { ...task, projectId: 'another-project', fullProjectId: undefined }, { id: task.id }];
  assert.equal(fuse([{ name: 'one', docs }]).length, 3);
});

test('composite shortened project names stay separate without full identity', () => {
  const corpus = { id: 'tt:t1', projectId: 'tt:sample-project-alpha', fullProjectId: 'sample-project-alpha' };
  const result = fuse([{ name: 'one', docs: [corpus] }, { name: 'two', docs: [{ id: corpus.id, projectId: 'tt:sample-p' }] }]);
  assert.equal(result.length, 2);
  assert.equal(result[0].projectId, corpus.projectId);
  assert.deepEqual(result[0].sources, ['one']);
  assert.equal(result[1].projectId, 'tt:sample-p');
});
