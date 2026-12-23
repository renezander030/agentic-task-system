import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRoutingFixture } from './fixtures/routing-fixture.js';

const { tempDir, adapterUrl, adapterPath, cli, runProcess } = createRoutingFixture();

test('config use respects XDG_CONFIG_HOME', () => {
  const xdg = path.join(tempDir, 'config-test');
  const proc = spawnSync(process.execPath, [cli, 'config', 'use', 'ticktick', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: xdg },
  });
  assert.equal(proc.status, 0, proc.stderr);
  assert.equal(
    fs.readFileSync(path.join(xdg, 'ats', 'adapter'), 'utf8').trim(),
    '@reneza/ats-adapter-ticktick'
  );
});

test('config use normalizes a local adapter path and doctor can import it', () => {
  const xdg = path.join(tempDir, 'path-config-test');
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, ATS_CORPUS_CACHE_DISABLE: '1', ATS_USAGE_DISABLE: '1' };
  const set = spawnSync(process.execPath, [cli, 'config', 'use', adapterPath, '--json'], { encoding: 'utf8', env });
  assert.equal(set.status, 0, set.stderr);
  assert.equal(JSON.parse(set.stdout).adapter, adapterUrl);

  const doctor = spawnSync(process.execPath, [cli, 'doctor', '--json'], { encoding: 'utf8', env });
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.equal(JSON.parse(doctor.stdout).ok, true);
});

test('init accepts a local adapter path and completes its health check', () => {
  const xdg = path.join(tempDir, 'init-path-test');
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, ATS_CORPUS_CACHE_DISABLE: '1', ATS_USAGE_DISABLE: '1' };
  const proc = spawnSync(process.execPath, [cli, 'init', adapterPath, '--json'], { encoding: 'utf8', env });
  assert.equal(proc.status, 0, proc.stderr);
  assert.match(proc.stdout, new RegExp(`Active adapter set to ${adapterUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(proc.stdout, /"ok": true/);
});

test('config stores and reports the wiki project', () => {
  const xdg = path.join(tempDir, 'wiki-config-test');
  const env = { ...process.env, XDG_CONFIG_HOME: xdg, ATS_ADAPTER: adapterUrl };
  const set = spawnSync(process.execPath, [cli, 'config', 'set', 'wiki-project', 'Agent Data', '--json'], { encoding: 'utf8', env });
  assert.equal(set.status, 0, set.stderr);
  assert.equal(JSON.parse(set.stdout).value, 'Agent Data');
  const get = spawnSync(process.execPath, [cli, 'config', 'get', 'wiki-project', '--json'], { encoding: 'utf8', env });
  assert.equal(get.status, 0, get.stderr);
  assert.equal(JSON.parse(get.stdout).value, 'Agent Data');
});

test('completion generators expose the full top-level command surface', () => {
  for (const shell of ['bash', 'zsh', 'fish']) {
    const proc = runProcess('completion', shell);
    assert.equal(proc.status, 0, proc.stderr);
    for (const command of ['find', 'create', 'bench', 'sync', 'adapter', 'notes', 'intent', 'promote', 'hierarchy', 'context', 'ledger', 'security', 'events']) {
      assert.match(proc.stdout, new RegExp(`\\b${command}\\b`));
    }
  }
});

test('documents help for every top-level operational group', () => {
  for (const command of ['config', 'cache', 'bench', 'completion', 'intent', 'promote', 'hierarchy', 'lifecycle', 'link', 'graph', 'context', 'ledger', 'security', 'events']) {
    const proc = runProcess(command, '--help');
    assert.equal(proc.status, 0, proc.stderr);
    assert.match(proc.stdout, new RegExp(`ats ${command}`));
  }
});
