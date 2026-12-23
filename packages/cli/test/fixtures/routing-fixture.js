import { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, '../../bin/ats.js');

export function createRoutingFixture() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-routing-'));
  const adapterPath = path.join(tempDir, 'adapter.mjs');
  fs.writeFileSync(adapterPath, `
const result = (op, args = []) => ({ op, args });
export default {
  listProjects: async () => result('projects.list'),
  listTasksInProject: async (...args) => result('tasks.list', args),
  getTask: async (...args) => result('tasks.get', args),
  createTask: async (...args) => result('tasks.create.generic', args),
  updateTask: async (...args) => result('tasks.update.generic', args),
  urlFor: () => 'test://item',
  authStatus: async () => result('auth.status'),
  authLogin: async () => result('auth.login'),
  authExchange: async (...args) => result('auth.exchange', args),
  __ext: {
    setup: {
      runSetup: async () => result('setup.run'),
    },
    relevance: {
      isEnabled: (options) => options.relevance === true,
      buildEnrichInstruction: async () => 'RELEVANCE PARITY BLOCK',
    },
    auth: {
      refresh: async (...args) => result('auth.refresh', args),
      logout: async (...args) => result('auth.logout', args),
    },
    projects: {
      get: async (...args) => result('projects.get', args),
      create: async (...args) => result('projects.create', args),
      remove: async (...args) => result('projects.remove', args),
    },
    tasks: {
      list: async (...args) => result('tasks.list', args),
      get: async (...args) => result('tasks.get', args),
      create: async (...args) => result('tasks.create', args),
      update: async (...args) => result('tasks.update', args),
      complete: async (...args) => result('tasks.complete', args),
      remove: async (...args) => result('tasks.remove', args),
      search: async (...args) => result('tasks.search', args),
      due: async (...args) => result('tasks.due', args),
      priority: async (...args) => result('tasks.priority', args),
      listCompleted: async (...args) => result('tasks.completed', args),
      semanticSearch: async (...args) => result('tasks.semantic', args),
      hybridSearch: async (...args) => result('tasks.hybrid', args),
      findSimilar: async (...args) => result('tasks.similar', args),
      vectorSync: async (...args) => result('tasks.vectorSync', args),
      vectorStatus: async (...args) => result('tasks.vectorStatus', args),
    },
    notes: {
      find: async (...args) => result('notes.find', args),
      get: async (...args) => result('notes.get', args),
      url: async (...args) => result('notes.url', args),
      links: async (...args) => result('notes.links', args),
    },
    cache: {
      status: async (...args) => result('cache.status', args),
      sync: async (...args) => result('cache.sync', args),
    },
  },
};
`, { mode: 0o600 });
  const adapterUrl = pathToFileURL(adapterPath).href;
  const genericAdapterPath = path.join(tempDir, 'generic-adapter.mjs');
  fs.writeFileSync(genericAdapterPath, `
const tasks = [
  { id: 't1', title: 'Release checklist', content: 'deployment', projectId: 'p1', tags: [], modifiedTime: '2026-06-12T00:00:00.000Z' },
  { id: 't2', title: 'Grocery list', content: 'milk', projectId: 'p1', tags: [], modifiedTime: '2026-06-12T00:00:00.000Z' },
];
export default {
  listProjects: async () => [{ id: 'p1', name: 'Inbox' }],
  listTasksInProject: async () => tasks,
  getTask: async (_p, id) => tasks.find((task) => task.id === id),
  createTask: async (input) => ({ id: 'new', projectId: 'p1', tags: [], modifiedTime: new Date().toISOString(), content: '', ...input }),
  updateTask: async (projectId, id, patch) => ({ id, projectId, tags: [], modifiedTime: new Date().toISOString(), content: '', ...patch }),
  urlFor: ({ taskId }) => 'test://' + taskId,
  embeddings: async (texts) => texts.map((text) => text === 'food' || text.includes('Grocery') ? [0, 1] : [1, 0]),
  authStatus: async () => ({ authenticated: true }),
  authLogin: async () => ({ instructions: 'none' }),
};
`);
  const genericAdapterUrl = pathToFileURL(genericAdapterPath).href;

  after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  function run(...args) {
    const proc = spawnSync(process.execPath, [cli, ...args, '--json'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ATS_ADAPTER: adapterUrl,
        ATS_CORPUS_CACHE_DISABLE: '1',
        ATS_USAGE_DISABLE: '1',
        XDG_CONFIG_HOME: path.join(tempDir, 'xdg'),
      },
    });
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout);
  }

  function runProcess(...args) {
    return spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ATS_ADAPTER: adapterUrl,
        ATS_CORPUS_CACHE_DISABLE: '1',
        ATS_USAGE_DISABLE: '1',
        XDG_CONFIG_HOME: path.join(tempDir, 'xdg'),
      },
    });
  }

  return { tempDir, adapterUrl, adapterPath, genericAdapterUrl, cli, run, runProcess };
}
