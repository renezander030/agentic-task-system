/**
 * `ats tasks ready`, portable claims and dependency-cycle refusal through the
 * command line, on an adapter with no ready or claim capability of its own.
 * The adapter keeps its tasks in a JSON file so separate invocations, like
 * separate agents, see each other's writes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../bin/ats.js', import.meta.url));
let tempDir;
let adapterUrl;
let storePath;

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-ready-claims-'));
  storePath = path.join(tempDir, 'tasks.json');
  fs.writeFileSync(storePath, JSON.stringify([
    { id: 'schema', projectId: 'work', title: 'Write the schema', content: '', priority: 3 },
    { id: 'api', projectId: 'work', title: 'Build the API', content: '', priority: 5 },
    { id: 'notes', projectId: 'work', title: 'Release notes', content: '', priority: 1 },
  ]));
  const adapterPath = path.join(tempDir, 'adapter.mjs');
  fs.writeFileSync(adapterPath, `
import fs from 'node:fs';
const file = ${JSON.stringify(storePath)};
const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (tasks) => fs.writeFileSync(file, JSON.stringify(tasks));
export default {
  listProjects: async () => [{ id: 'work', name: 'Work' }],
  listTasksInProject: async (p) => load().filter((t) => t.projectId === p),
  getTask: async (p, id) => { const t = load().find((x) => x.projectId === p && x.id === id); if (!t) throw new Error('not found'); return t; },
  createTask: async (input) => { const tasks = load(); const t = { id: 'n' + tasks.length, projectId: 'work', content: '', ...input }; tasks.push(t); save(tasks); return t; },
  updateTask: async (p, id, patch) => {
    const tasks = load();
    const i = tasks.findIndex((x) => x.projectId === p && x.id === id);
    const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    tasks[i] = { ...tasks[i], ...set };
    save(tasks);
    return tasks[i];
  },
  urlFor: ({ projectId, taskId }) => 'test://' + projectId + '/' + taskId,
  authStatus: async () => ({ authenticated: true }),
  authLogin: async () => ({ instructions: 'none' }),
};
`);
  adapterUrl = pathToFileURL(adapterPath).href;
});

after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

function runProcess(...argv) {
  return spawnSync(process.execPath, [cli, ...argv, '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ATS_ADAPTER: adapterUrl,
      ATS_AGENT_ID: '',
      ATS_REVIEW_ALL: '',
      ATS_CORPUS_CACHE_DISABLE: '1',
      ATS_USAGE_DISABLE: '1',
      ATS_FORMAT_SKIP_PROJECTS: 'work',
      ATS_ACTION_LOG: path.join(tempDir, 'action-log.jsonl'),
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg'),
    },
  });
}

function run(...argv) {
  const proc = runProcess(...argv);
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  return JSON.parse(proc.stdout);
}

test('tasks ready works without a native ready capability and explains what it holds', () => {
  run('link', 'add', 'work', 'api', 'work', 'schema', '--type', 'depends-on');
  const work = run('tasks', 'ready', '--held');
  assert.equal(work.source, 'ats-links');
  assert.deepEqual(work.ready.map((t) => t.taskId), ['schema', 'notes']);
  assert.equal(work.heldCount, 1);
  assert.deepEqual(work.held[0].reasons.map((r) => [r.code, r.blocker.taskId]), [['blocked-by', 'schema']]);
  assert.equal(run('tasks', 'ready').held, undefined);
});

test('a link that would close a dependency cycle is refused and nothing is written', () => {
  const beforeStore = fs.readFileSync(storePath, 'utf8');
  const refused = runProcess('link', 'add', 'work', 'schema', 'work', 'api', '--type', 'depends-on');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr + refused.stdout, /dependency cycle/);
  assert.equal(fs.readFileSync(storePath, 'utf8'), beforeStore);
});

test('portable claims: claim, refuse a second agent, renew and release by generation', () => {
  const claimed = run('tasks', 'update', 'work', 'schema', '--claim', '--agent', 'agent-1', '--lease', '30m');
  assert.equal(claimed.action, 'claimed');
  assert.equal(claimed.claim.generation, 1);
  assert.ok(claimed.claim.expiresAt);

  const refused = runProcess('tasks', 'update', 'work', 'schema', '--claim', '--agent', 'agent-2');
  assert.equal(refused.status, 3, refused.stderr);
  assert.match(refused.stderr + refused.stdout, /claimed by agent-1/);

  const forTwo = run('tasks', 'ready', '--agent', 'agent-2', '--held');
  assert.ok(!forTwo.ready.some((t) => t.taskId === 'schema'));
  assert.ok(forTwo.held.some((t) => t.taskId === 'schema' && t.reasons.some((r) => r.code === 'claimed')));

  const stale = runProcess('tasks', 'update', 'work', 'schema', '--renew', '--agent', 'agent-1', '--lease', '30m', '--generation', '7');
  assert.equal(stale.status, 3, stale.stderr);
  const renewed = run('tasks', 'update', 'work', 'schema', '--renew', '--agent', 'agent-1', '--lease', '1h', '--generation', '1');
  assert.equal(renewed.action, 'renewed');
  const released = run('tasks', 'update', 'work', 'schema', '--release', '--agent', 'agent-1', '--generation', '1');
  assert.equal(released.action, 'released');

  const ledger = fs.readFileSync(path.join(tempDir, 'action-log.jsonl'), 'utf8');
  assert.match(ledger, /"task\.claimed"/);
  assert.match(ledger, /"task\.claim\.released"/);
});

test('tasks ready --claim takes the first ready task and the next agent gets the next one', () => {
  const first = run('tasks', 'ready', '--claim', '--agent', 'agent-a');
  assert.equal(first.action, 'claimed');
  assert.equal(first.task.taskId, 'schema');
  const second = run('tasks', 'ready', '--claim', '--agent', 'agent-b');
  assert.equal(second.task.taskId, 'notes');
  const third = run('tasks', 'ready', '--claim', '--agent', 'agent-c');
  assert.equal(third.action, 'none');
});
