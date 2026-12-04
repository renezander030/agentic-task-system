/**
 * `ats memory import|export`: an ai-memory OKF bundle appends to a task's
 * notes through the governed update path (add-only, idempotent on re-run),
 * and a task exports as an OKF v0.2 bundle.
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
let store;
let bundle;

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-memory-'));
  store = path.join(tempDir, 'tasks.json');
  fs.writeFileSync(store, JSON.stringify([
    { id: 't1', title: 'Cache rewrite', content: 'human notes stay', projectId: 'p1', tags: ['side-project'], modifiedTime: '2026-11-30T00:00:00.000Z' },
  ]));
  const adapterPath = path.join(tempDir, 'adapter.mjs');
  fs.writeFileSync(adapterPath, `
import fs from 'node:fs';
const file = ${JSON.stringify(store)};
const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
export default {
  listProjects: async () => [{ id: 'p1', name: 'Inbox' }],
  listTasksInProject: async () => load(),
  getTask: async (_p, id) => load().find((task) => task.id === id),
  createTask: async (input) => ({ id: 'new', projectId: 'p1', tags: [], content: '', ...input }),
  updateTask: async (projectId, id, patch) => {
    const tasks = load();
    const t = tasks.find((task) => task.id === id);
    Object.assign(t, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    fs.writeFileSync(file, JSON.stringify(tasks));
    return { ...t, projectId };
  },
  urlFor: ({ taskId }) => 'test://' + taskId,
  authStatus: async () => ({ authenticated: true }),
  authLogin: async () => ({ instructions: 'none' }),
};
`);
  adapterUrl = pathToFileURL(adapterPath).href;
  bundle = path.join(tempDir, 'myproject');
  fs.mkdirSync(path.join(bundle, 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'index.md'), '---\nokf_version: "0.2"\n---\n');
  fs.writeFileSync(path.join(bundle, 'decisions', 'sqlite.md'),
    '---\ntype: Decision\ntitle: Use SQLite\ngenerated:\n  by: "process:ai-memory/3.6.6"\n  at: "2026-11-30T10:00:00Z"\n---\n\nOne file, no server.\n');
});

after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

function run(...argv) {
  const proc = spawnSync(process.execPath, [cli, ...argv, '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ATS_ADAPTER: adapterUrl,
      ATS_CORPUS_CACHE_DISABLE: '1',
      ATS_USAGE_DISABLE: '1',
      ATS_FORMAT_SKIP_PROJECTS: 'p1',
      ATS_ACTION_LOG: path.join(tempDir, 'action-log.jsonl'),
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg'),
    },
  });
  assert.equal(proc.status, 0, proc.stderr);
  return JSON.parse(proc.stdout);
}

const body = () => JSON.parse(fs.readFileSync(store, 'utf8'))[0].content;

test('dry-run previews the append and writes nothing', () => {
  const res = run('memory', 'import', bundle, 'p1', 't1', '--dry-run');
  assert.equal(res.imported, 1);
  assert.equal(res.changed, false);
  assert.match(res.write.patch.content, /### Decision: Use SQLite/);
  assert.equal(body(), 'human notes stay');
});

test('import appends below the existing notes and a re-run adds nothing', () => {
  const first = run('memory', 'import', bundle, 'p1', 't1');
  assert.equal(first.imported, 1);
  assert.equal(first.changed, true);
  const after1 = body();
  assert.ok(after1.startsWith('human notes stay\n\n## ai-memory import from myproject'));
  assert.match(after1, /One file, no server\./);

  const second = run('memory', 'import', bundle, 'p1', 't1');
  assert.equal(second.imported, 0);
  assert.equal(second.alreadyPresent, 1);
  assert.equal(second.changed, false);
  assert.equal(body(), after1);
});

test('export writes an OKF v0.2 bundle with the task as a Note', () => {
  const out = path.join(tempDir, 'export');
  const res = run('memory', 'export', 'p1', 't1', '--out', out);
  assert.deepEqual(res.files, ['notes/cache-rewrite.md', 'index.md']);
  const page = fs.readFileSync(path.join(out, 'notes', 'cache-rewrite.md'), 'utf8');
  assert.match(page, /^---\ntype: "Note"\ntitle: "Cache rewrite"/);
  assert.match(page, /resource: "test:\/\/t1"/);
  assert.match(page, /human notes stay/);
  assert.match(fs.readFileSync(path.join(out, 'index.md'), 'utf8'), /okf_version: "0\.2"/);
});
