import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { find, similar } from '../retrieval.js';

test('find and similar refuse invalid limits before invoking storage or embedding', async () => {
  let calls = 0;
  const adapter = { bulkFetch: async () => { calls++; return []; } };
  const embedder = { findSimilar: async () => { calls++; return { similar: [] }; } };
  for (const limit of [-1, 0, 1.5, NaN, Infinity, '2', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(find('runbook', { adapter, cache: false, limit }), /limit must be a positive safe integer/i);
    await assert.rejects(similar('source', { embedder, limit }), /limit must be a positive safe integer/i);
  }
  assert.equal(calls, 0);
  assert.deepEqual((await similar('source', { embedder, limit: 2 })).similar, []);
  assert.equal(calls, 1);
});

test('CLI task retrieval rejects malformed limits rather than truncating or defaulting', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-limit-'));
  try {
    const adapter = path.join(dir, 'adapter.mjs');
    fs.writeFileSync(adapter, 'export default { listProjects: async () => [], bulkFetch: async () => [] };');
    const cli = fileURLToPath(new URL('../../cli/bin/ats.js', import.meta.url));
    for (const limit of ['-1', '0', '1.5', '2junk', 'Infinity', '9007199254740992']) {
      const result = spawnSync(process.execPath, [cli, 'tasks', 'find', 'runbook', `--limit=${limit}`, '--json'], {
        encoding: 'utf8',
        env: { ...process.env, ATS_ADAPTER: pathToFileURL(adapter).href, ATS_CORPUS_CACHE_DISABLE: '1', ATS_USAGE_DISABLE: '1', XDG_CONFIG_HOME: dir },
      });
      assert.notEqual(result.status, 0, `accepted ${limit}`);
      assert.match(result.stderr, /limit must be a positive safe integer/i);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
