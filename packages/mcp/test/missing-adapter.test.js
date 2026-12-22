import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function isolatedServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-missing-adapter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(new URL('../server.js', import.meta.url), path.join(dir, 'server.mjs'));
  // Only runtime dependencies are available; workspace adapters must not mask
  // the fresh-install failure this test exercises.
  for (const pkg of ['@modelcontextprotocol/sdk', '@reneza/ats-core', 'zod']) {
    const target = path.join(dir, 'node_modules', pkg);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(fs.realpathSync(new URL(`../../../node_modules/${pkg}`, import.meta.url)), target, 'dir');
  }
  return {
    dir,
    run(adapter = '') {
      return spawnSync(process.execPath, [path.join(dir, 'server.mjs')], {
        env: { HOME: dir, XDG_CONFIG_HOME: path.join(dir, 'config'), ATS_ADAPTER: adapter },
        encoding: 'utf8',
        timeout: 10000,
      });
    },
  };
}

for (const adapter of ['', '@example/ats-adapter-missing']) {
  test(`missing ${adapter || 'default'} adapter prints one install instruction`, (t) => {
    const { run } = isolatedServer(t);
    const result = run(adapter);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `[ats-mcp] Adapter "${adapter || '@reneza/ats-adapter-ticktick'}" is not installed. Install it with: npm i -g ${adapter || '@reneza/ats-adapter-ticktick'}`);
    assert.equal(result.stderr.trim().split('\n').length, 1);
  });
}

test('a missing dependency inside an adapter keeps its original diagnostic', (t) => {
  const { dir, run } = isolatedServer(t);
  const adapter = path.join(dir, 'broken-adapter.mjs');
  fs.writeFileSync(adapter, 'import "@example/missing-internal-dependency";\n');
  const result = run(adapter);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing-internal-dependency/);
  assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.doesNotMatch(result.stderr, /Install it with:/);
});
