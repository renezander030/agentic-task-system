/**
 * Ready work and portable claims computed from ATS links, on an adapter with
 * no dependency engine or claim of its own.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addTaskLink,
  setTaskHierarchy,
  setTaskLifecycle,
  parseTaskMetadata,
  writeTaskMetadata,
} from '../task-context.js';
import {
  assertNoDependencyCycle,
  claimNextReady,
  claimTask,
  parseLease,
  readyWork,
  releaseClaim,
  renewClaim,
} from '../ready-work.js';

function plainAdapter(seed) {
  const tasks = seed.map((task) => ({ projectId: 'work', content: '', tags: [], ...task }));
  return {
    tasks,
    listProjects: async () => [{ id: 'work', name: 'Work' }],
    listTasksInProject: async (projectId) => tasks.filter((task) => task.projectId === projectId),
    getTask: async (projectId, taskId) => {
      const task = tasks.find((item) => item.projectId === projectId && item.id === taskId);
      if (!task) throw new Error('not found');
      return { ...task };
    },
    createTask: async (input) => { const task = { id: `n${tasks.length}`, projectId: 'work', content: '', ...input }; tasks.push(task); return task; },
    updateTask: async (projectId, taskId, patch) => {
      const index = tasks.findIndex((item) => item.projectId === projectId && item.id === taskId);
      tasks[index] = { ...tasks[index], ...patch };
      return { ...tasks[index] };
    },
    urlFor: ({ projectId, taskId }) => `test://${projectId}/${taskId}`,
  };
}

const ref = (taskId) => ({ projectId: 'work', taskId });
const ids = (items) => items.map((item) => item.taskId).sort();

test('ready work comes from depends-on and blocks links on any adapter', async () => {
  const adapter = plainAdapter([
    { id: 'schema', title: 'Write the schema' },
    { id: 'api', title: 'Build the API' },
    { id: 'docs', title: 'Write the docs' },
    { id: 'done', title: 'Pick a database', status: 'completed' },
    { id: 'ui', title: 'Build the UI' },
  ]);
  await addTaskLink(adapter, ref('api'), ref('schema'), 'depends-on');
  await addTaskLink(adapter, ref('api'), ref('docs'), 'blocks');
  adapter.tasks.find((task) => task.id === 'ui').content = writeTaskMetadata('', {
    links: [{ type: 'depends-on', projectId: 'work', taskId: 'done', title: 'Pick a database' }],
  });

  const work = await readyWork(adapter);
  assert.deepEqual(ids(work.ready), ['schema', 'ui']);
  const api = work.held.find((item) => item.taskId === 'api');
  assert.deepEqual(api.reasons.map((r) => [r.code, r.blocker.taskId, r.blocker.via]), [['blocked-by', 'schema', 'depends-on']]);
  const docs = work.held.find((item) => item.taskId === 'docs');
  assert.deepEqual(docs.reasons.map((r) => [r.code, r.blocker.taskId, r.blocker.via]), [['blocked-by', 'api', 'blocks']]);
  assert.equal(work.complete, true);

  adapter.tasks.find((task) => task.id === 'schema').status = 'completed';
  assert.deepEqual(ids((await readyWork(adapter)).ready), ['api', 'ui']);
});

test('a held parent holds its children; an open parent alone does not', async () => {
  const adapter = plainAdapter([
    { id: 'epic', title: 'Launch the beta' },
    { id: 'legal', title: 'Legal sign-off' },
    { id: 'child', title: 'Write the announcement' },
    { id: 'grandchild', title: 'Pick the screenshots' },
  ]);
  await setTaskHierarchy(adapter, 'work', 'child', { parent: ref('epic') });
  await setTaskHierarchy(adapter, 'work', 'grandchild', { parent: ref('child') });
  assert.deepEqual(ids((await readyWork(adapter)).ready), ['child', 'epic', 'grandchild', 'legal']);

  await addTaskLink(adapter, ref('epic'), ref('legal'), 'depends-on');
  const work = await readyWork(adapter);
  assert.deepEqual(ids(work.ready), ['legal']);
  const child = work.held.find((item) => item.taskId === 'child');
  assert.deepEqual(child.reasons.map((r) => [r.code, r.blocker.taskId]), [['parent-held', 'epic']]);
  const grandchild = work.held.find((item) => item.taskId === 'grandchild');
  assert.deepEqual(grandchild.reasons.map((r) => [r.code, r.blocker.taskId, r.parentReasons]), [['parent-held', 'child', ['parent-held']]]);
});

test('a superseded dependency holds its dependents and names the replacement', async () => {
  const adapter = plainAdapter([
    { id: 'plan-a', title: 'Rollout plan A' },
    { id: 'plan-b', title: 'Rollout plan B' },
    { id: 'old', title: 'Old migration guide' },
    { id: 'execute', title: 'Execute the rollout' },
    { id: 'migrate', title: 'Run the migration' },
  ]);
  await addTaskLink(adapter, ref('execute'), ref('plan-a'), 'depends-on');
  await addTaskLink(adapter, ref('plan-b'), ref('plan-a'), 'supersedes');
  await addTaskLink(adapter, ref('migrate'), ref('old'), 'depends-on');
  await setTaskLifecycle(adapter, 'work', 'old', { status: 'archived' });

  const work = await readyWork(adapter);
  const execute = work.held.find((item) => item.taskId === 'execute');
  assert.equal(execute.reasons[0].code, 'superseded-dependency');
  assert.equal(execute.reasons[0].blocker.taskId, 'plan-a');
  assert.deepEqual(execute.reasons[0].replacements.map((r) => r.taskId), ['plan-b']);
  const migrate = work.held.find((item) => item.taskId === 'migrate');
  assert.deepEqual([migrate.reasons[0].code, migrate.reasons[0].blocker.status, migrate.reasons[0].replacements], ['superseded-dependency', 'archived', []]);
  assert.ok(work.ready.some((item) => item.taskId === 'plan-b'));
});

test('a dependency link that would close a cycle is refused before anything is written', async () => {
  const adapter = plainAdapter([
    { id: 'a', title: 'Task A' },
    { id: 'b', title: 'Task B' },
    { id: 'c', title: 'Task C' },
  ]);
  await addTaskLink(adapter, ref('a'), ref('b'), 'depends-on');
  await addTaskLink(adapter, ref('b'), ref('c'), 'depends-on');
  await assert.rejects(assertNoDependencyCycle(adapter, ref('c'), ref('a'), 'depends-on'), (err) => {
    assert.equal(err.code, 'dependency-cycle');
    assert.deepEqual(err.cycle, ['work/c', 'work/a', 'work/b', 'work/c']);
    return true;
  });
  // c blocks a: a waits on c, which it already does through b; no loop.
  await assertNoDependencyCycle(adapter, ref('c'), ref('a'), 'blocks');
  // a blocks c: c would wait on a, which waits on c through b.
  await assert.rejects(assertNoDependencyCycle(adapter, ref('a'), ref('c'), 'blocks'), { code: 'dependency-cycle' });
  await setTaskHierarchy(adapter, 'work', 'b', { parent: ref('a') });
  await assert.rejects(assertNoDependencyCycle(adapter, ref('a'), ref('b'), 'parent'), { code: 'dependency-cycle' });
  await assertNoDependencyCycle(adapter, ref('c'), ref('a'), 'related');
  await assertNoDependencyCycle(adapter, ref('a'), ref('c'), 'depends-on');
});

test('a portable claim is written to the task, read back, and refuses a second agent', async () => {
  const adapter = plainAdapter([{ id: 't', title: 'Fix the login bug', content: 'Steps to reproduce.' }]);
  const now = '2026-11-29T10:00:00.000Z';
  const first = await claimTask(adapter, ref('t'), { agent: 'agent-1', now });
  assert.equal(first.action, 'claimed');
  assert.deepEqual(first.claim, { agent: 'agent-1', claimedAt: now, generation: 1 });
  const stored = adapter.tasks[0].content;
  assert.match(stored, /^---\nclaim:\n {2}agent: agent-1\n/);
  assert.match(stored, /Steps to reproduce\./);
  assert.deepEqual(parseTaskMetadata(stored).claim, first.claim);

  const again = await claimTask(adapter, ref('t'), { agent: 'agent-1', now });
  assert.equal(again.action, 'retained');
  await assert.rejects(claimTask(adapter, ref('t'), { agent: 'agent-2', now }), (err) => {
    assert.equal(err.code, 'claim-held');
    assert.equal(err.exitCode, 3);
    return true;
  });
  assert.equal(adapter.tasks[0].content, stored);

  // A write that lands between the read and the write is reported, not overwritten.
  const racing = plainAdapter([{ id: 't', title: 'Race', content: '' }]);
  let reads = 0;
  const getTask = racing.getTask;
  racing.getTask = async (...a) => {
    reads += 1;
    if (reads === 2) racing.tasks[0].content = 'someone else wrote';
    return getTask(...a);
  };
  await assert.rejects(claimTask(racing, ref('t'), { agent: 'agent-1', now }), { code: 'claim-conflict' });
  assert.equal(racing.tasks[0].content, 'someone else wrote');
});

test('a claim lease expires and the next agent takes the task over with a new generation', async () => {
  const adapter = plainAdapter([{ id: 't', title: 'Rotate the keys' }]);
  assert.equal(parseLease('30m'), 1_800_000);
  assert.throws(() => parseLease('soon'), /positive duration/);
  const claimed = await claimTask(adapter, ref('t'), { agent: 'agent-1', leaseMs: parseLease('30m'), now: '2026-11-29T10:00:00.000Z' });
  assert.equal(claimed.claim.expiresAt, '2026-11-29T10:30:00.000Z');
  await assert.rejects(claimTask(adapter, ref('t'), { agent: 'agent-2', now: '2026-11-29T10:29:59.000Z' }), { code: 'claim-held' });
  const taken = await claimTask(adapter, ref('t'), { agent: 'agent-2', leaseMs: parseLease('1h'), now: '2026-11-29T10:30:00.000Z' });
  assert.equal(taken.action, 'taken-over');
  assert.equal(taken.claim.generation, 2);
  assert.equal(taken.previous.agent, 'agent-1');
});

test('a client holding an older generation cannot renew or release the current claim', async () => {
  const adapter = plainAdapter([{ id: 't', title: 'Ship the release' }]);
  const lease = parseLease('10m');
  const first = await claimTask(adapter, ref('t'), { agent: 'worker', leaseMs: lease, now: '2026-11-29T10:00:00.000Z' });
  // The lease lapses and the same agent name claims again from another client.
  const second = await claimTask(adapter, ref('t'), { agent: 'worker', leaseMs: lease, now: '2026-11-29T10:20:00.000Z' });
  assert.equal(second.claim.generation, first.claim.generation + 1);
  const now = '2026-11-29T10:25:00.000Z';
  await assert.rejects(renewClaim(adapter, ref('t'), { agent: 'worker', leaseMs: lease, generation: first.claim.generation, now }), { code: 'claim-stale-generation' });
  await assert.rejects(releaseClaim(adapter, ref('t'), { agent: 'worker', generation: first.claim.generation }), { code: 'claim-stale-generation' });
  const renewed = await renewClaim(adapter, ref('t'), { agent: 'worker', leaseMs: lease, generation: second.claim.generation, now });
  assert.equal(renewed.claim.expiresAt, '2026-11-29T10:35:00.000Z');
  await assert.rejects(releaseClaim(adapter, ref('t'), { agent: 'someone-else' }), { code: 'claim-held' });
  const released = await releaseClaim(adapter, ref('t'), { agent: 'worker', generation: second.claim.generation });
  assert.equal(released.action, 'released');
  assert.equal(parseTaskMetadata(adapter.tasks[0].content).claim, undefined);
});

test('ready work leaves out tasks another agent holds and the next ready task can be claimed in one call', async () => {
  const adapter = plainAdapter([
    { id: 'high', title: 'Urgent fix', priority: 5 },
    { id: 'low', title: 'Cleanup', priority: 1 },
    { id: 'mid', title: 'Feature', priority: 3 },
  ]);
  const now = '2026-11-29T10:00:00.000Z';
  await claimTask(adapter, ref('high'), { agent: 'agent-1', now });
  const forTwo = await readyWork(adapter, { agent: 'agent-2', now });
  assert.deepEqual(forTwo.ready.map((item) => item.taskId), ['mid', 'low']);
  assert.deepEqual(forTwo.held.map((item) => [item.taskId, item.reasons[0].code, item.reasons[0].agent]), [['high', 'claimed', 'agent-1']]);
  const forOne = await readyWork(adapter, { agent: 'agent-1', now });
  assert.equal(forOne.ready[0].taskId, 'high');
  assert.equal(forOne.ready[0].claim.agent, 'agent-1');

  const next = await claimNextReady(adapter, { agent: 'agent-2', now });
  assert.equal(next.action, 'claimed');
  assert.equal(next.task.taskId, 'mid');
  const after = await claimNextReady(adapter, { agent: 'agent-3', now });
  assert.equal(after.task.taskId, 'low');
  const none = await claimNextReady(adapter, { agent: 'agent-4', now });
  assert.equal(none.action, 'none');
});


test('release and reacquire preserve increasing generations and reject the previous client', async () => {
  const body = '---\r\nlabel: writing\r\n---\r\nHuman notes: C:\\work\\draft.md\r\n';
  const adapter = plainAdapter([{ id: 't', title: 'Write the guide', content: body }]);
  const first = await claimTask(adapter, ref('t'), { agent: 'worker', now: '2027-01-01T10:00:00Z' });
  await releaseClaim(adapter, ref('t'), { agent: 'worker', generation: first.claim.generation });
  assert.equal(parseTaskMetadata(adapter.tasks[0].content).claim, undefined);
  const second = await claimTask(adapter, ref('t'), { agent: 'worker', now: '2027-01-01T10:01:00Z' });
  assert.equal(second.claim.generation, first.claim.generation + 1);
  await assert.rejects(releaseClaim(adapter, ref('t'), { agent: 'worker', generation: first.claim.generation }), { code: 'claim-stale-generation' });
  await assert.rejects(renewClaim(adapter, ref('t'), { agent: 'worker', generation: first.claim.generation, leaseMs: 60000, now: '2027-01-01T10:02:00Z' }), { code: 'claim-stale-generation' });
  assert.match(adapter.tasks[0].content, /Human notes: C:\\work\\draft\.md/);
});


test('completed retired dependencies hold work inside and outside the fetched corpus', async () => {
  for (const outside of [false, true]) {
    const adapter = plainAdapter([
      { id: 'old', title: 'Retired decision', status: 'completed', content: writeTaskMetadata('', { lifecycle: { status: 'superseded' } }) },
      { id: 'execute', title: 'Execute the plan', content: writeTaskMetadata('', { links: [{ type: 'depends-on', projectId: 'work', taskId: 'old' }] }) },
    ]);
    if (outside) adapter.bulkFetch = async () => adapter.tasks.filter((task) => task.id !== 'old');
    const result = await readyWork(adapter);
    assert.deepEqual(ids(result.ready), []);
    const held = result.held.find((task) => task.taskId === 'execute');
    assert.equal(held.reasons[0].code, 'superseded-dependency');
    assert.equal(held.reasons[0].blocker.status, 'superseded');
  }
});


test('invalid external prerequisite metadata leaves unrelated work ready and reports incomplete metadata', async () => {
  const adapter = plainAdapter([
    { id: 'old', title: 'Old plan', status: 'completed', content: '---\nlifecycle:\n  status: paused\n---\n' },
    { id: 'go', title: 'Go', content: writeTaskMetadata('', { links: [{ type: 'depends-on', ...ref('old') }] }) },
    { id: 'free', title: 'Free', priority: 5 },
  ]);
  adapter.bulkFetch = async () => adapter.tasks.filter((task) => task.id !== 'old');
  const result = await readyWork(adapter);
  assert.deepEqual(ids(result.ready), ['free', 'go']);
  assert.equal(result.complete, false);
  assert.equal(result.metadataErrors.length, 1);
  assert.equal(result.metadataErrors[0].taskId, 'old');
  assert.equal((await claimNextReady(adapter, { agent: 'worker' })).task.taskId, 'free');
});

test('incoming supersedes links hold completed external prerequisites and name their replacements', async () => {
  for (const outside of [false, true]) {
    const adapter = plainAdapter([
      { id: 'old', title: 'Old plan', status: 'completed' },
      { id: 'new', title: 'New plan', content: writeTaskMetadata('', { links: [{ type: 'supersedes', ...ref('old') }] }) },
      { id: 'go', title: 'Go', content: writeTaskMetadata('', { links: [{ type: 'depends-on', ...ref('old') }] }) },
    ]);
    if (outside) adapter.bulkFetch = async () => adapter.tasks.filter((task) => task.id !== 'old');
    const result = await readyWork(adapter);
    assert.deepEqual(ids(result.ready), ['new']);
    const reason = result.held.find((task) => task.taskId === 'go').reasons[0];
    assert.equal(reason.code, 'superseded-dependency');
    assert.equal(reason.blocker.status, 'superseded');
    assert.deepEqual(reason.replacements.map((task) => task.taskId), ['new']);
  }
});


test('repeated claims and releases preserve every byte after the metadata', async () => {
  for (const body of ['', 'Human notes.\n', '\n  Indented notes.\r\n\r\n', 'Human notes.\n\n## Related\n- related: [Guide](test://work/guide "ats:work/guide")\n\n## References\n- [Manual](https://example.com/manual)\n']) {
    const adapter = plainAdapter([{ id: 't', title: 'Write the guide', content: body }]);
    for (let cycle = 1; cycle <= 3; cycle++) {
      const claimed = await claimTask(adapter, ref('t'), { agent: 'worker' });
      assert.equal(claimed.claim.generation, cycle);
      assert.equal(adapter.tasks[0].content.replace(/^---\n[\s\S]*?\n---(?:\n\n|$)/, ''), body);
      await releaseClaim(adapter, ref('t'), { agent: 'worker', generation: cycle });
      assert.equal(adapter.tasks[0].content.replace(/^---\n[\s\S]*?\n---(?:\n\n|$)/, ''), body);
    }
  }
});
