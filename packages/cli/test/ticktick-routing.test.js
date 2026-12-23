import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoutingFixture } from './fixtures/routing-fixture.js';

const { run, runProcess } = createRoutingFixture();

test('routes TickTick auth and project extensions', () => {
  assert.equal(run('setup').op, 'setup.run');
  assert.equal(run('auth', 'refresh').op, 'auth.refresh');
  assert.equal(run('auth', 'logout').op, 'auth.logout');
  assert.deepEqual(run('projects', 'create', 'Parity', '--color', '#123456', '--view', 'kanban'), {
    op: 'projects.create',
    args: ['Parity', { color: '#123456', viewMode: 'kanban' }],
  });
  assert.deepEqual(run('projects', 'delete', 'p1'), { op: 'projects.remove', args: ['p1'] });
});

test('routes TickTick task lifecycle and filter options', () => {
  const created = run('tasks', 'create', 'p1', 'Task', '--reminder', '15m');
  const { receipt: createReceipt, ...createResult } = created;
  assert.deepEqual(createResult, {
    op: 'tasks.create',
    args: ['p1', 'Task', { reminder: '15m' }],
  });
  assert.equal(createReceipt.operation, 'create');

  const updated = run('tasks', 'update', 'p1', 't1', '--reminder', '1h');
  const { receipt: updateReceipt, ...updateResult } = updated;
  assert.deepEqual(updateResult, {
    op: 'tasks.update',
    args: ['p1', 't1', { reminder: '1h' }],
  });
  assert.equal(updateReceipt.operation, 'update');
  assert.equal(run('tasks', 'complete', 'p1', 't1').op, 'tasks.complete');
  assert.equal(run('tasks', 'delete', 'p1', 't1').op, 'tasks.remove');
  assert.deepEqual(run('tasks', 'search', '--tags', 'one,two', '--priority', 'high'), {
    op: 'tasks.search',
    args: ['', { tags: ['one', 'two'], priority: 'high' }],
  });
  assert.deepEqual(run('tasks', 'due', '3', '--folder', 'g1'), {
    op: 'tasks.due',
    args: [3, { folder: 'g1' }],
  });
  assert.equal(run('tasks', 'priority').op, 'tasks.priority');
  assert.deepEqual(run('tasks', 'completed', '--projects', 'p1,p2', '--folder', 'g1', '--from', 'a', '--to', 'b'), {
    op: 'tasks.completed',
    args: [{ projectIds: ['p1', 'p2'], folder: 'g1', startDate: 'a', endDate: 'b' }],
  });
  const windowed = run('tasks', 'completed', '30', '--projects', 'p1');
  const startMs = Date.parse(windowed.args[0].startDate.replace('+0000', 'Z'));
  assert.match(windowed.args[0].startDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+0000$/);
  assert.ok(Math.abs(Date.now() - 30 * 86400000 - startMs) < 600000);
  assert.deepEqual(windowed.args[0].projectIds, ['p1']);
  assert.deepEqual(run('tasks', 'semantic', 'query', '--limit', '2', '--priority', 'medium'), {
    op: 'tasks.semantic',
    args: ['query', { limit: 2, priority: 'medium' }],
  });
  assert.deepEqual(run('tasks', 'hybrid', 'query', '--limit', '2', '--priority', 'low'), {
    op: 'tasks.hybrid',
    args: ['query', { limit: 2, priority: 'low' }],
  });
  assert.deepEqual(run('tasks', 'vector-sync', '--full', '--max', '17'), {
    op: 'tasks.vectorSync',
    args: [{ forceFull: true, maxEmbeddings: 17 }],
  });
});

test('routes capture-time relevance and validates note extraction', () => {
  const relevance = runProcess('tasks', 'create', 'p1', 'Task', '--relevance');
  assert.equal(relevance.status, 0, relevance.stderr);
  assert.match(relevance.stdout, /RELEVANCE PARITY BLOCK/);

  const invalidExtract = runProcess('notes', 'get', 'note', '--extract', 'toml');
  assert.equal(invalidExtract.status, 1);
  assert.match(invalidExtract.stderr, /--extract must be one of: raw, json, yaml/);
});

test('routes centralized cache status and sync', () => {
  assert.equal(run('cache', 'status').op, 'cache.status');
  assert.equal(run('cache', 'sync').op, 'cache.sync');
});

test('routes documented sync vector alias', () => {
  assert.deepEqual(run('sync', 'vector', '--full', '--max', '9'), {
    op: 'tasks.vectorSync',
    args: [{ forceFull: true, maxEmbeddings: 9 }],
  });
});
