import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { find } from '../retrieval.js';
import { validateDataset } from './agent-recall.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL = 'Xenova/all-MiniLM-L6-v2';
const REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
const K = 10;
const PASSES = 3;
const NAMESPACE = 'task-recall';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

export function score(rows) {
  if (!rows.length) throw new Error('cannot score an empty run');
  const ranks = rows.map(row => row.top.indexOf(row.gold) + 1);
  const at = k => ranks.filter(rank => rank > 0 && rank <= k).length / ranks.length;
  return {
    questions: rows.length,
    recall1: at(1),
    recall5: at(5),
    recall10: at(10),
    mrr10: ranks.reduce((sum, rank) => sum + (rank > 0 ? 1 / rank : 0), 0) / ranks.length,
  };
}

export function percentile(values, p) {
  if (!values.length) throw new Error('no latency samples');
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}

const quietEnv = extra => ({ ...process.env, XERJ_DISABLE_FEEDBACK: 'true', XERJ_NO_AUTOSTART: '1',
  XERJ_MAX_PROCESS_MEMORY_MB: process.env.XERJ_MAX_PROCESS_MEMORY_MB || '1024', ...extra });

async function startNode(xerj, runtime, mode) {
  const dataDir = fs.mkdtempSync(path.join(runtime, `xerj-${mode}-`));
  const port = await freePort();
  const node = spawn(xerj, ['--insecure', '--embed-mode', mode, '--bind', '127.0.0.1', '--port', String(port),
    '--data-dir', dataDir], { env: quietEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
  node.stderr.resume();
  const exited = once(node, 'exit').catch(() => {});
  const url = `http://127.0.0.1:${port}`;
  // Neural mode downloads/loads MiniLM before it listens; allow up to five minutes.
  for (let attempt = 0; attempt < 3000; attempt++) {
    if (node.exitCode !== null) throw new Error(`xerj ${mode} node exited during startup`);
    try {
      const response = await fetch(url + '/', { signal: globalThis.AbortSignal.timeout(1000) });
      if (response.ok) return { url, dataDir, stop: async () => {
        node.kill('SIGTERM');
        const timer = setTimeout(() => node.kill('SIGKILL'), 3000);
        await exited;
        clearTimeout(timer);
        fs.rmSync(dataDir, { recursive: true, force: true });
      } };
    } catch { /* not listening yet */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  node.kill('SIGKILL');
  throw new Error(`xerj ${mode} node startup timed out`);
}

function startMcp(xerj, url) {
  const child = spawn(xerj, ['mcp', '--url', url, '--no-autostart', '--disable-feedback'],
    { env: quietEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  const pending = new Map();
  let nextId = 1;
  createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(`MCP ${message.error.code}: ${message.error.message}`));
    else waiter.resolve(message.result);
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP ${method} timed out`)); }, 30000);
    pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args) => {
    const result = await rpc('tools/call', { name, arguments: args });
    const text = result?.content?.find(item => item.type === 'text')?.text;
    if (result?.isError || !text) throw new Error(`${name} failed: ${(text || 'no content').slice(0, 300)}`);
    return JSON.parse(text);
  };
  return {
    async init() {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ats-xerj-recall', version: '1' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    call,
    stop() { child.stdin.end(); child.kill('SIGTERM'); },
  };
}

async function run() {
  const args = process.argv.slice(2);
  const option = (flag, fallback) => {
    const index = args.indexOf(flag);
    if (index < 0) return fallback;
    if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${flag} requires a value`);
    return args[index + 1];
  };
  const xerj = path.resolve(option('--xerj', 'xerj'));
  const output = path.resolve(option('--output', path.join(here, 'xerj-recall-results.json')));
  const runtime = path.resolve(option('--runtime-dir', '.xerj-bench-runtime'));
  const datasetBytes = fs.readFileSync(path.join(here, 'data/agent-recall.json'));
  const dataset = JSON.parse(datasetBytes);
  validateDataset(dataset);
  fs.mkdirSync(runtime, { recursive: true });

  const corpus = dataset.documents.map(document => ({ ...document, projectId: 'task-recall', projectName: 'task-recall', status: 'active' }));
  corpus.sort((a, b) => digest(a.id).localeCompare(digest(b.id)));
  const known = new Set(corpus.map(document => document.id));

  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(runtime, 'models');
  const extractor = await pipeline('feature-extraction', MODEL, { revision: REVISION, dtype: 'q8', device: 'cpu' });
  // Corpus vectors are built once (like an index); every query is embedded on each call,
  // so ATS latency includes query embedding, the same work xerj's semantic leg does server-side.
  const corpusVectors = new Map();
  const embed = async texts => (await extractor(texts, { pooling: 'mean', normalize: true })).tolist();
  const corpusTexts = corpus.map(document => `${document.title}\n${document.content}`);
  (await embed(corpusTexts)).forEach((vector, index) => corpusVectors.set(corpusTexts[index], vector));
  const embeddings = async texts => {
    const missing = texts.filter(text => !corpusVectors.has(text));
    const fresh = missing.length ? await embed(missing) : [];
    return texts.map(text => corpusVectors.get(text) || fresh[missing.indexOf(text)]);
  };

  const methods = [
    { name: 'ats-keyword', engine: 'ats' },
    { name: 'ats-hybrid-rrf', engine: 'ats', adapter: { embeddings } },
    { name: 'xerj-lexical-bm25', engine: 'xerj', mode: 'lexical', recall: {} },
    { name: 'xerj-lexical-semantic', engine: 'xerj', mode: 'lexical', recall: { semantic: true } },
    { name: 'xerj-lexical-hybrid-rrf', engine: 'xerj', mode: 'lexical', recall: { hybrid: true, fusion: 'rrf' } },
    { name: 'xerj-neural-semantic', engine: 'xerj', mode: 'neural', recall: { semantic: true } },
    { name: 'xerj-neural-hybrid-rrf', engine: 'xerj', mode: 'neural', recall: { hybrid: true, fusion: 'rrf' } },
  ];

  const rows = [];
  const latency = {};
  const atsQuery = async (method, question) => {
    const result = await find(question.question, { limit: K, cache: false, staleOk: false, budgetMs: 30000,
      loadCorpus: async () => ({ corpus, fromCache: false, ageMs: null, sourcesFailed: [] }),
      ...(method.adapter ? { adapter: method.adapter } : {}) });
    if (result.degraded) throw new Error('ATS branch failed; benchmark cannot score a degraded run');
    return result.tasks.map(task => task.id);
  };
  const measure = async (method, query) => {
    latency[method.name] = [];
    await query(dataset.questions[0]); // one untimed warm-up call per method
    for (let pass = 0; pass < PASSES; pass++) {
      for (const question of dataset.questions) {
        const start = performance.now();
        const top = await query(question);
        const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
        latency[method.name].push(elapsedMs);
        if (top.some(id => !known.has(id))) throw new Error(`${method.name} returned unknown IDs`);
        if (pass === 0) {
          rows.push({ id: question.id, question: question.question, bucket: question.bucket, gold: question.gold,
            method: method.name, top, elapsedMs });
        } else {
          const first = rows.find(row => row.method === method.name && row.id === question.id);
          if (first.top.join() !== top.join()) throw new Error(`${method.name} ranking is not stable across passes for ${question.id}`);
        }
      }
    }
  };

  for (const method of methods.filter(m => m.engine === 'ats')) await measure(method, question => atsQuery(method, question));

  const versions = {};
  for (const mode of ['lexical', 'neural']) {
    const node = await startNode(xerj, runtime, mode);
    const mcp = startMcp(xerj, node.url);
    try {
      await mcp.init();
      const status = await mcp.call('xerj_status', {}).catch(() => null);
      versions[mode] = status?.version || null;
      for (const document of corpus) {
        const stored = await mcp.call('xerj_memory_store', { namespace: NAMESPACE, id: document.id,
          text: `${document.title}\n${document.content}` });
        if (stored.id !== document.id) throw new Error(`xerj stored ${document.id} as ${stored.id}`);
      }
      const listed = await fetch(`${node.url}/_memory/${NAMESPACE}?size=100`).then(response => response.json());
      if (listed.count !== corpus.length) throw new Error(`xerj ${mode} holds ${listed.count} memories, expected ${corpus.length}`);
      console.log(`Seeded ${corpus.length} documents into an isolated xerj ${mode} node through MCP.`);
      for (const method of methods.filter(m => m.engine === 'xerj' && m.mode === mode)) {
        await measure(method, async question => {
          const result = await mcp.call('xerj_memory_recall', { namespace: NAMESPACE, query: question.question, k: K, ...method.recall });
          if (!Array.isArray(result.hits)) throw new Error(`${method.name} returned no hits array`);
          return result.hits.map(hit => hit.id);
        });
      }
    } finally {
      mcp.stop();
      await node.stop();
    }
  }

  const names = methods.map(method => method.name);
  const summary = Object.fromEntries(names.map(name => [name, { ...score(rows.filter(row => row.method === name)),
    latencyP50Ms: percentile(latency[name], 50), latencyP95Ms: percentile(latency[name], 95), latencySamples: latency[name].length }]));
  const buckets = Object.fromEntries([...new Set(rows.map(row => row.bucket))].map(bucket => [bucket,
    Object.fromEntries(names.map(name => [name, score(rows.filter(row => row.method === name && row.bucket === bucket))]))]));
  const results = { format: 1, metadata: {
    datasetSha256: digest(datasetBytes), runnerSha256: digest(fs.readFileSync(fileURLToPath(import.meta.url))),
    atsRevision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    xerjVersion: execFileSync(xerj, ['--version'], { encoding: 'utf8', env: quietEnv() }).trim(),
    xerjSha256: digest(fs.readFileSync(xerj)), xerjStatusVersion: versions,
    node: process.version, platform: process.platform, arch: process.arch,
    atsModel: MODEL, atsModelRevision: REVISION, atsRuntime: '@huggingface/transformers@4.3.0', atsDtype: 'q8',
    xerjNeuralModel: 'sentence-transformers/all-MiniLM-L6-v2', k: K, passes: PASSES,
    documents: corpus.length, questions: dataset.questions.length,
    latency: 'wall clock per query: ATS in-process find() including query embedding; xerj MCP stdio tools/call round trip including server-side embedding. Index build and model load excluded.' },
  summary, buckets, rows };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(results, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`Wrote ${output}`);
  const bestXerj = Math.max(...names.filter(name => name.startsWith('xerj-')).map(name => summary[name].recall5));
  if (summary['ats-hybrid-rrf'].recall5 < bestXerj) {
    console.log('ATS hybrid Recall@5 fell below the best xerj method.');
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
