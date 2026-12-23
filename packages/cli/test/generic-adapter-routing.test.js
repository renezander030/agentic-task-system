import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRoutingFixture } from './fixtures/routing-fixture.js';

const { tempDir, genericAdapterUrl, cli, runProcess } = createRoutingFixture();

test('events snapshot, status, and one-shot watch work over a generic adapter', () => {
  const xdg = path.join(tempDir, 'events-xdg');
  const statePath = path.join(xdg, 'ats', 'task-events.json');
  const spoolPath = path.join(xdg, 'ats', 'task-event-spool.json');
  const env = {
    ...process.env,
    ATS_ADAPTER: genericAdapterUrl,
    ATS_CORPUS_CACHE_DISABLE: '1',
    ATS_USAGE_DISABLE: '1',
    ATS_EVENT_STATE: statePath,
    ATS_ACTION_LOG: path.join(xdg, 'ats', 'action-log.jsonl'),
    XDG_CONFIG_HOME: xdg,
  };
  const invoke = (...argv) => {
    const proc = spawnSync(process.execPath, [cli, ...argv, '--json'], { encoding: 'utf8', env });
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout);
  };
  assert.equal(invoke('events', 'snapshot', '--due-within-hours', '12').taskCount, 2);
  assert.equal(invoke('events', 'status').dueWithinHours, 12);
  assert.equal(invoke('events', 'watch', '--once').eventCount, 0);
  const pendingEvent = (id) => ({
    stagedAt: '2026-06-14T00:00:00.000Z',
    event: {
      id,
      type: 'task.created',
      timestamp: '2026-06-14T00:00:00.000Z',
      task: { projectId: 'demo', taskId: id },
      beforeHash: null,
      afterHash: 'abc',
      causationId: null,
    },
  });
  fs.writeFileSync(spoolPath, JSON.stringify({
    version: 1,
    updatedAt: '2026-06-14T00:00:00.000Z',
    pending: [pendingEvent('synthetic-event'), pendingEvent('second-event')],
  }));
  const limited = invoke('events', 'pending', '--limit', '1');
  assert.equal(limited.pendingCount, 2);
  assert.deepEqual(limited.pending.map((item) => item.event.id), ['synthetic-event']);
  assert.deepEqual(invoke('events', 'ack', 'synthetic-event').acknowledged, ['synthetic-event']);
  assert.deepEqual(invoke('events', 'ack', '--all').acknowledged, ['second-event']);
  assert.equal(invoke('events', 'status').pendingCount, 0);
});

test('generic adapter embeddings power the documented hybrid and similar commands', () => {
  const env = {
    ...process.env,
    ATS_ADAPTER: genericAdapterUrl,
    ATS_CORPUS_CACHE_DISABLE: '1',
    ATS_USAGE_DISABLE: '1',
  };
  const hybrid = spawnSync(process.execPath, [cli, 'hybrid', 'food', '--json'], { encoding: 'utf8', env });
  assert.equal(hybrid.status, 0, hybrid.stderr);
  const hybridResult = JSON.parse(hybrid.stdout);
  assert.equal(hybridResult.mode, 'hybrid');
  assert.deepEqual(hybridResult.branches.map((branch) => branch.name), ['hybrid']);
  assert.equal(hybridResult.tasks[0].id, 't2');

  const similar = spawnSync(process.execPath, [cli, 'similar', 't1', '--json'], { encoding: 'utf8', env });
  assert.equal(similar.status, 0, similar.stderr);
  assert.equal(JSON.parse(similar.stdout).source.id, 't1');
});

test('portable agent-layer commands work over a generic adapter', () => {
  const env = {
    ...process.env,
    ATS_ADAPTER: genericAdapterUrl,
    ATS_CORPUS_CACHE_DISABLE: '1',
    ATS_USAGE_DISABLE: '1',
    XDG_CONFIG_HOME: path.join(tempDir, 'agent-layer-xdg'),
  };
  const invoke = (...argv) => {
    const proc = spawnSync(process.execPath, [cli, ...argv, '--json'], { encoding: 'utf8', env });
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout);
  };

  const intent = invoke('intent', 'set', 'p1', 't1', '--outcome', 'Verify the synthetic release', '--done-when', 'tests pass,artifact exists', '--approval-required', 'true');
  assert.equal(intent.metadata.intent.outcome, 'Verify the synthetic release');
  assert.equal(intent.metadata.intent.approvalRequired, true);

  const lifecycle = invoke('lifecycle', 'set', 'p1', 't1', '--status', 'active', '--valid-until', '2099-01-01');
  assert.equal(lifecycle.evaluation.valid, true);

  const security = invoke('security', 'set', 'p1', 't1', '--trust', 'untrusted', '--allow-actions', 'read,write', '--allow-resources', 'repo://demo/*', '--approval-actions', 'write', '--approvers', 'demo-owner');
  assert.deepEqual(security.metadata.security.allowedActions, ['read', 'write']);
  const securityRead = invoke('security', 'get', 'p1', 't1');
  assert.equal(securityRead.security.contentTrust, 'untrusted');
  const access = invoke('security', 'check', 'p1', 't1', '--action', 'read', '--resource', 'repo://demo/README.md', '--reason', 'Inspect synthetic documentation');
  assert.equal(access.decision.allowed, false);
  assert.equal(access.audit.action, 'access.denied');

  const link = invoke('link', 'add', 'p1', 't1', 'p1', 't2', '--type', 'evidence');
  assert.equal(link.metadata.links[0].type, 'evidence');
  const removed = invoke('link', 'remove', 'p1', 't1', 'p1', 't2', '--type', 'evidence');
  assert.equal(removed.removed, false);

  const graph = invoke('graph', 'p1', 't1', '--depth', '1');
  assert.equal(graph.root, 'p1/t1');
  const context = invoke('context', 'p1', 't1', '--limit', '3');
  assert.equal(context.task.id, 't1');

  const recorded = invoke('ledger', 'record', 'p1', 't1', '--action', 'demo.verified', '--advanced', 'true', '--agent', 'demo-cli-agent');
  assert.equal(recorded.advanced, true);
  const listed = invoke('ledger', 'list', '--action', 'demo.verified', '--agent', 'demo-cli-agent');
  assert.equal(listed.length, 1);
});

test('documented benchmark run, score, and usage analysis execute end to end', () => {
  const benchDir = path.join(tempDir, 'bench-e2e');
  const resultsDir = path.join(benchDir, 'results');
  const questions = path.join(benchDir, 'questions.jsonl');
  fs.mkdirSync(benchDir, { recursive: true });
  fs.writeFileSync(questions, JSON.stringify({
    id: 'q1',
    question: 'food',
    gold_task_id: 't2',
    gold_project_id: 'p1',
    tags: ['smoke'],
  }) + '\n');
  const env = {
    ...process.env,
    ATS_ADAPTER: genericAdapterUrl,
    ATS_CORPUS_CACHE_DISABLE: '1',
    ATS_USAGE_DISABLE: '1',
    ATS_USAGE_LOG: path.join(benchDir, 'missing-usage.jsonl'),
  };
  const run = spawnSync(process.execPath, [
    cli, 'bench', 'run', '--questions', questions, '--method', 'find', '--results', resultsDir,
  ], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /rank 1/);

  const score = spawnSync(process.execPath, [cli, 'bench', 'score', '--results', resultsDir], {
    encoding: 'utf8',
    env,
  });
  assert.equal(score.status, 0, score.stderr);
  assert.match(score.stdout, /100%/);
  assert.ok(fs.readdirSync(resultsDir).some((file) => file.startsWith('report-')));

  const usage = spawnSync(process.execPath, [cli, 'bench', 'analyze-usage'], { encoding: 'utf8', env });
  assert.equal(usage.status, 0, usage.stderr);
  assert.match(usage.stdout, /No usage log yet/);
});

test('workflow progress benchmark executes through the packaged Core subpath', () => {
  const episodes = path.join(tempDir, 'progress-episodes.jsonl');
  fs.writeFileSync(episodes, JSON.stringify({
    id: 'synthetic-progress',
    task: 'demo/work',
    context: { included: [{ ref: 'demo/decision', tokens: 20 }], relevant: ['demo/decision'] },
    doneWhen: ['Verified'],
    before: { status: 'active', blockers: ['check'], criteriaSatisfied: [] },
    after: { status: 'completed', blockers: [], criteriaSatisfied: ['Verified'] },
    humanCorrections: 0,
  }) + '\n');
  const proc = runProcess('bench', 'progress', '--episodes', episodes, '--json');
  assert.equal(proc.status, 0, proc.stderr);
  const report = JSON.parse(proc.stdout);
  assert.equal(report.episodeCount, 1);
  assert.equal(report.metrics.taskAdvancementRate, 1);
  assert.equal(report.metrics.contextPrecision, 1);
});
