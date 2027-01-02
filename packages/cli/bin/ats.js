#!/usr/bin/env node
/**
 * ats — Agentic Task System CLI.
 *
 * Routes subcommands to:
 *   - @reneza/ats-core for retrieval / cache / log / bench
 *   - the active adapter for storage / auth / urlFor
 *
 * Active adapter: ATS_ADAPTER env var, else ~/.config/ats/adapter (a single
 * line with the adapter package name). Defaults to @reneza/ats-adapter-ticktick.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import {
  parseArgs,
  unknownOptions,
  formatContextBrief,
  helpFor,
  formatOutput,
  getMainHelp,
  getConfigHelp,
  getBenchHelp,
  getEventsHelp,
  getAgentLayerHelp,
} from '../parser.js';
import { formatSkipped } from '../format-skip.js';
import { recordIdempotencyKey, claimIdempotencyKey, claimReviewedIdempotencyKey, markIdempotencyUncertain, findActiveByTitle } from '../idempotency.js';
import {
  validateAdapter,
  runConformance,
  formatConformance,
  find as coreFind,
  similar as coreSimilar,
  loadCorpus as coreLoadCorpus,
  detectDuplicates,
  formatDedup,
  logUsage,
  parseTaskMetadata,
  taskMetadataForRead,
  evaluateLifecycle,
  setTaskIntent,
  setTaskLifecycle,
  setTaskSecurity,
  setTaskHierarchy,
  promoteExploration,
  checkTaskAccess,
  addTaskLink,
  removeTaskLink,
  listTaskLinks,
  resolveTaskLinks,
  addTaskReference,
  removeTaskReference,
  listTaskReferences,
  relateTask,
  buildTaskGraph,
  readyWork,
  claimTask,
  renewClaim,
  releaseClaim,
  claimNextReady,
  parseLease,
  assertNoDependencyCycle,
  evaluateTaskHierarchy,
  contextForTask,
  recordAction,
  resolveActor,
  verifyLedger,
  listActions,
  snapshotTask,
  taskHistory,
  actionLogPath,
  revertAction,
  mostRecentUndoable,
  taskEventStatePath,
  taskEventSpoolPath,
  readTaskEventCheckpoint,
  readTaskEventSpool,
  listPendingTaskEvents,
  acknowledgeTaskEvents,
  snapshotTaskEvents,
  collectAndSpoolTaskEvents,
  normalizeTaskBody,
  hasLiteralNewlineEscapes,
  contentHash,
  TRIAGE_TAG,
  syncCorpusCache,
  guardWrite,
  listReviewItems,
  findReviewItem,
  decideReviewItem,
  markReviewItemApplied,
  claimReviewItem,
  reviewTargetRevision,
  stableDigest,
  exportState,
  importState,
  inspectState,
  buildReliabilitySnapshot,
  gardenSweep,
  formatGarden,
  loadFacts,
  proposeFact,
  proposeRetract,
  proposeConfirm,
  staleFacts,
  verifyFacts,
  classifySource,
  ratifyFactItem,
  listKgFacts,
  askFacts,
  kgStats,
  exportFactsCypher,
  KgGateError,
  factHistory,
  factsForTask,
  proposeFactLines,
  exportFactsGraphiti,
  pendingFactProposals,
  askFactsSemantic,
  listEntities,
  readAiMemoryBundle,
  newAiMemoryEntries,
  entriesToNote,
  writeAiMemoryBundle,
} from '@reneza/ats-core';
import { meta as corpusMeta, clear as corpusClear } from '@reneza/ats-core/corpus-cache';
import { scaffoldAdapter } from '../scaffold.js';
import { runDoctor, formatDoctor } from '../doctor.js';
import { resolveOpen, formatOpenResult, launchUrl, shouldLaunch } from '../open.js';
import {
  readStructuredInput,
  parseBatchInput,
  claimBatchItem,
  finishBatchItem,
  withTimeout,
  classifyError,
  errorEnvelope,
  mutationReceipt,
} from '../reliability.js';

let args = { options: { format: process.argv.includes('--json') || process.argv.includes('--format=json') || process.argv.some((arg, i) => arg === '--format' && process.argv[i + 1] === 'json') ? 'json' : 'text' } };

// Resolve config dir: prefer ~/.config/ats; fall back to legacy ~/.config/akb if it exists (akb→ats rename migration).
function atsConfigDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const cur = path.join(base, 'ats');
  const legacy = path.join(base, 'akb');
  return (!fs.existsSync(cur) && fs.existsSync(legacy)) ? legacy : cur;
}

function globalConfigPath() {
  return path.join(atsConfigDir(), 'config.json');
}

function readGlobalConfig() {
  try {
    return JSON.parse(fs.readFileSync(globalConfigPath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeGlobalConfig(config) {
  const dir = atsConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(globalConfigPath(), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}

function wikiProject() {
  return process.env.ATS_WIKI_PROJECT || readGlobalConfig().wikiProject;
}

// A local adapter target (a file, or a directory resolved via its package.json
// "main") as an importable file URL; undefined when it names a package.
function localAdapterUrl(requested) {
  const looksLikePath = requested.startsWith('.') || requested.startsWith('/') || fs.existsSync(requested);
  if (!looksLikePath) return undefined;
  let abs = path.resolve(requested);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    const pkgJson = path.join(abs, 'package.json');
    const main = fs.existsSync(pkgJson)
      ? JSON.parse(fs.readFileSync(pkgJson, 'utf8')).main || 'index.js'
      : 'index.js';
    abs = path.join(abs, main);
  }
  return pathToFileURL(abs).href;
}

function adapterSpecifier(requested) {
  const local = localAdapterUrl(requested);
  if (local) return local;
  if (requested.startsWith('@') || requested.includes('/')) return requested;
  return `@reneza/ats-adapter-${requested}`;
}

// Persist the active adapter choice (`config use`, `init`); returns the stored specifier.
function selectAdapter(requested) {
  const adapterPkg = adapterSpecifier(requested);
  const dir = atsConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'adapter'), adapterPkg + '\n');
  return adapterPkg;
}

// Resolve which adapter package is active and where that choice came from.
function resolveAdapterPkg() {
  const configPath = path.join(atsConfigDir(), 'adapter');
  if (process.env.ATS_ADAPTER) return { pkg: process.env.ATS_ADAPTER, origin: 'ATS_ADAPTER env', configPath };
  if (fs.existsSync(configPath)) {
    const pkg = fs.readFileSync(configPath, 'utf8').trim();
    if (pkg) return { pkg, origin: configPath, configPath };
  }
  return { pkg: '@reneza/ats-adapter-ticktick', origin: 'built-in default', configPath };
}

async function loadAdapter() {
  const { pkg } = resolveAdapterPkg();
  const mod = await import(pkg);
  return validateAdapter(mod.default || mod);
}

// Import an arbitrary adapter target (package name OR a local path/dir) for
// `ats adapter test`. Directories resolve via their package.json "main".
async function importAdapterTarget(target) {
  const mod = await import(localAdapterUrl(target) || target);
  return mod.default || mod;
}

function configureCorpusScope() {
  const source = resolveAdapterPkg();
  const configDir = atsConfigDir();
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(ATS_(GITHUB|NOTION|AIRTABLE|GOOGLE|OBSIDIAN|COMPOSITE|BEADS|TASKMASTER|OKF|TICKTICK|CACHE_NAMESPACE)(_|$)|TICKTICK_)/.test(key)
  ).sort(([a], [b]) => a.localeCompare(b)));
  const files = new Set();
  for (const base of [configDir, path.join(os.homedir(), '.config', 'ats')]) {
    for (const name of ['config.json', 'tokens.json', 'github.json', 'notion.json', 'airtable.json', 'google.json', 'composite.json', 'obsidian-vault']) files.add(path.join(base, name));
  }
  for (const [key, value] of Object.entries(environment)) {
    if (/^ATS_.*_CONFIG$/.test(key) && value) files.add(path.resolve(value));
  }
  const configs = [...files].sort().map((file) => {
    try { return [file, fs.readFileSync(file, 'utf8')]; }
    catch (error) { if (error.code === 'ENOENT') return [file, null]; throw error; }
  });
  // Configuration can include credentials. Only the digest is stored, never
  // source configuration. CWD separates adapters that discover a local root.
  process.env.ATS_CORPUS_SCOPE = createHash('sha256').update(JSON.stringify({ adapter: source.pkg, cwd: process.cwd(), configDir, environment, configs })).digest('hex');
}

async function main() {
  try {
    args = parseArgs(process.argv.slice(2));
    // An option nobody reads is dropped silently otherwise; say so on stderr.
    for (const { option, suggestion } of unknownOptions(args.options)) {
      console.error(`ats: unknown option --${option} was ignored${suggestion ? ` (did you mean --${suggestion}?)` : ''}`);
    }
    if (args.options.version) {
      const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      console.log(pkg.version);
      return;
    }
    // `--agent NAME` names the acting agent for every write in this invocation;
    // on `ledger list` it stays a filter.
    const listingLedger = args.command === 'ledger' && args.subcommand === 'list';
    if (typeof args.options.agent === 'string' && args.options.agent.trim() && !listingLedger) {
      process.env.ATS_AGENT_ID = args.options.agent.trim();
    }
    if (!args.command || (args.options.help && !args.command)) {
      console.log(getMainHelp());
      return;
    }
    // `ats <command> --help` → that command's help.
    if (args.options.help) {
      console.log(helpFor(args.command));
      return;
    }

    configureCorpusScope();
    let result;
    switch (args.command) {
      case 'help':
        console.log(helpFor(args.subcommand));
        return;
      case 'completion':
        printCompletion(args.subcommand || args.positional[0]);
        return;
      case 'init':
        await handleInit();
        return;
      case 'config':
        result = await handleConfig();
        break;
      case 'setup':
        result = await handleSetup();
        break;
      case 'doctor':
        await handleDoctor();
        return;
      case 'status':
        await handleDoctor();
        return;
      case 'cache':
        result = await handleCache();
        break;
      case 'bench':
        handleBench();
        return;
      case 'usage':
        // `ats usage [--json] [--days=N] [--since=D]` — retrieval observability
        // (per-tool volume, empty/error/degraded rates, latency, re-queries).
        // Aliases the analyze-usage renderer, which reads the same usage log.
        args.subcommand = 'analyze-usage';
        handleBench();
        return;
      case 'review':
        result = await handleReview();
        break;
      case 'state':
        result = await handleState();
        break;
      case 'history':
        result = await handleHistory();
        break;
      case 'snapshot':
        result = await handleSnapshot();
        break;
      case 'batch':
        result = await handleBatch();
        break;
      case 'agent-setup':
        result = await handleAgentSetup();
        break;
      case 'dedup':
        result = await handleDedup();
        if (result === undefined) return;
        break;
      case 'garden':
        result = await handleGarden();
        break;
      case 'kg':
        result = await handleKg();
        break;
      case 'memory':
        result = await handleMemory();
        break;
      case 'fmt':
        handleFmt();
        return;
      case 'sync':
        result = await handleSync();
        break;
      case 'adapter':
        await handleAdapter();
        return;
      case 'auth':
        result = await handleAuth();
        break;
      case 'projects':
        result = await handleProjects();
        break;
      case 'tasks':
        result = await handleTasks();
        break;
      case 'workstream': {
        // Work streams: the 3-item cap, review dates and the verification gate.
        // It stores nothing of its own - membership is real sub-tasks, intent
        // metadata carries outcome/done-when, and the action ledger is the
        // verification log - so it is an ATS operation, not a second interface.
        const { runWorkstream } = await import('../workstream.js');
        const wsAdapter = await loadAdapter();
        process.exit(await runWorkstream({
          adapter: wsAdapter,
          args,
          readSpec: (file) => {
            if (!file) { console.error('Usage: ats workstream <lint|create> SPEC.json'); process.exit(1); }
            const raw = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
            try { return JSON.parse(raw); } catch (e) {
              console.error(`ats workstream: spec is not valid JSON: ${e.message}`);
              process.exit(1);
            }
          },
          urlFor: (projectId, taskId) => (wsAdapter.urlFor
            ? wsAdapter.urlFor({ projectId, taskId })
            : `${projectId}/${taskId}`),
        }));
        break;
      }
      case 'notes':
        result = await handleNotes();
        break;
      case 'open':
        result = await handleOpen();
        break;
      case 'intent':
        result = await handleIntent();
        break;
      case 'promote':
        result = await handlePromote();
        break;
      case 'hierarchy':
        result = await handleHierarchy();
        break;
      case 'lifecycle':
        result = await handleLifecycle();
        break;
      case 'link':
        result = await handleLink();
        break;
      case 'reference':
        result = await handleReference();
        break;
      case 'relate':
        result = await handleRelate();
        break;
      case 'graph':
        result = await handleGraph();
        break;
      case 'context':
        result = await handleContext();
        break;
      case 'ledger':
        result = await handleLedger();
        break;
      case 'security':
        result = await handleSecurity();
        break;
      case 'events':
        result = await handleEvents();
        break;
      case 'undo':
        result = await handleUndo();
        break;
      case 'find':
      case 'get':
      case 'url':
      case 'links':
      case 'hybrid':
      case 'similar':
      case 'create':
      case 'update':
        // Top-level shortcuts → delegate to the appropriate handler with a forced subcommand
        result = await handleShortcut(args.command);
        break;
      default:
        console.error(`Unknown command: ${args.command}`);
        console.log(getMainHelp());
        process.exit(1);
    }

    if (args.options['require-complete'] && result && typeof result === 'object') {
      const incomplete = result.degraded === true || result.error || result.corpus?.stale === true
        || result.completeness?.complete === false || result.complete === false || result.truncated === true
        || result.retrieval?.degraded === true || result.retrieval?.branches?.some((branch) => branch.ok === false)
        || result.sourcesFailed?.length > 0 || result.corpus?.sourcesFailed?.length > 0;
      if (incomplete) process.exitCode = 2;
    }
    if (result !== undefined) {
      if (result && typeof result === 'object' && result.__raw !== undefined) {
        const v = result.__raw;
        if (typeof v === 'string') {
          process.stdout.write(v);
          if (!v.endsWith('\n')) process.stdout.write('\n');
        } else {
          console.log(JSON.stringify(v, null, 2));
        }
      } else {
        let relevanceBlock = '';
        if (result && typeof result === 'object' && result._relevanceInstruction) {
          relevanceBlock = result._relevanceInstruction;
          delete result._relevanceInstruction;
        }
        console.log(formatOutput(result, args.options.format));
        if (relevanceBlock) console.log(relevanceBlock);
      }
    }
  } catch (err) {
    if (err?.usage === true && args.options.format !== 'json') {
      // Text mode keeps the plain usage line; JSON callers get the envelope below.
      console.error(err.message);
      process.exitCode = err.exitCode;
      return;
    }
    const classified = classifyError(err);
    if (args.options.format === 'json') console.error(JSON.stringify(errorEnvelope(err), null, 2));
    else console.error(`Error [${classified.kind}]: ${err.message}`);
    process.exitCode = Number.isInteger(err?.exitCode) ? err.exitCode : classified.exitCode;
  }
}

/** A usage mistake: exit 1, the plain message in text mode, the error envelope in JSON mode. */
function usageError(message) {
  const err = new Error(message);
  err.usage = true;
  err.exitCode = 1;
  return err;
}

/**
 * Put an optional task field (such as `repeat`) on a write when the caller gave
 * one. It reaches only adapters that declare it in `taskFields`; anywhere else
 * it would be dropped without a word, so the write is refused instead.
 */
function setOptionalTaskField(adapter, target, field, value) {
  if (value === undefined) return;
  if (!(adapter?.taskFields || []).includes(field)) {
    throw usageError(`The active adapter cannot store --${field}; nothing was written.`);
  }
  target[field] = value;
}

/** A subcommand the handler does not know is a usage error; no subcommand shows the command's help. */
function helpOrUnknown() {
  if (args.subcommand) throw usageError(`Unknown subcommand: ats ${args.command} ${args.subcommand}. Run 'ats ${args.command} --help' for the list.`);
  console.log(helpFor(args.command));
}

function withExitCode(err, code) {
  err.exitCode = code;
  return err;
}

// The stable reference a created task leaves behind for an idempotency key.
function taskRef(result, fallbackProjectId) {
  const task = result?.task || result || {};
  return {
    projectId: task.fullProjectId || task.projectId || fallbackProjectId || '',
    taskId: task.fullId || task.id || '',
  };
}

// Replay what an idempotency key already produced: the task it created (read
// back when possible), or the review item it staged.
/**
 * Write a patch through the tasks extension when the adapter has one, else
 * through the base adapter, which takes `tags` as an array. `opts` is passed
 * to the extension only when given.
 */
function writeTaskPatch(adapter, t, projectId, taskId, patch, opts) {
  if (!t?.update) return adapter.updateTask(projectId, taskId, { ...patch, tags: tagsToArray(patch?.tags) });
  return opts === undefined ? t.update(projectId, taskId, patch) : t.update(projectId, taskId, patch, opts);
}

/**
 * Read one task through the tasks extension when the adapter has one, else
 * through the base adapter. `opts` is passed to the extension only when given;
 * the base adapter takes none.
 */
function readTask(adapter, t, projectId, taskId, opts) {
  if (!t?.get) return adapter.getTask(projectId, taskId);
  return opts === undefined ? t.get(projectId, taskId) : t.get(projectId, taskId, opts);
}

async function idempotentReplay(key, seen, adapter, t) {
  if (seen.reviewId && !seen.taskId) {
    return {
      created: false,
      idempotent: true,
      key,
      staged: true,
      reviewId: seen.reviewId,
      message: `An earlier create with this key is staged for review as ${seen.reviewId.slice(0, 8)}.`,
    };
  }
  let task = { id: seen.taskId, projectId: seen.projectId };
  try {
    const got = await readTask(adapter, t, seen.projectId, seen.taskId);
    task = got?.task || got || task;
  } catch {}
  return { created: false, idempotent: true, key, task };
}

// The active task in `projectId` whose title matches, for `create --if-absent`.
async function activeTaskWithTitle(adapter, t, projectId, title) {
  let tasks;
  if (t?.list) {
    tasks = await t.list(projectId || 'inbox');
  } else {
    if (!projectId) throw new Error('--if-absent needs a project id to look in: ats create PROJECT_ID "title" --if-absent');
    tasks = await adapter.listTasksInProject(projectId);
  }
  return findActiveByTitle(tasks, title);
}

// Zero-result recovery: an exact-match path that finds nothing (notes find,
// search, notes get) answers with the fused find's nearest items, so an
// agent's next call is informed instead of a blind re-query. The recovery
// never fails the primary call: any error here reads as "nothing nearby".
async function suggestNearest(adapter, t, query) {
  try {
    const opts = { limit: 5, budgetMs: 1500, staleOk: true, revalidate: false };
    const found = t?.find
      ? await t.find(query, opts)
      : await coreFind(query, { adapter, ...opts, log: logUsage });
    return (found?.tasks || []).map((d) => ({
      id: d.id,
      projectId: d.projectId,
      ...(d.projectName ? { projectName: d.projectName } : {}),
      title: d.title,
      ...(Array.isArray(d.sources) ? { sources: d.sources } : {}),
    }));
  } catch {
    return [];
  }
}

function emptyWithSuggestions(kind, label, query, suggestions) {
  const hint = suggestions.length
    ? `No ${label} matched "${query}" exactly; the ${suggestions.length} nearest item(s) via ats find are in suggestions.`
    : `No ${label} matched "${query}", and ats find found nothing nearby either.`;
  return { query, count: 0, [kind]: [], suggestions, hint };
}

function nearestClause(suggestions) {
  if (!suggestions.length) return '';
  return ` Nearest via ats find: ${suggestions.map((s) => `"${s.title}" (${s.projectId}/${s.id})`).join(', ')}.`;
}

// Attach the body fingerprint a later `--if-match` write can present.
function withContentHash(result) {
  const task = result?.task || result;
  if (task && typeof task === 'object' && typeof task.content === 'string') {
    result.contentHash = contentHash(task.content);
  }
  return result;
}

async function handleConfig() {
  if (args.subcommand === 'use' && args.positional[0]) {
    const adapterPkg = selectAdapter(args.positional[0]);
    return { success: true, adapter: adapterPkg };
  }
  if (args.subcommand === 'set' && args.positional[0] === 'wiki-project' && args.positional[1]) {
    const config = readGlobalConfig();
    config.wikiProject = args.positional[1];
    writeGlobalConfig(config);
    return { success: true, key: 'wiki-project', value: config.wikiProject };
  }
  if (args.subcommand === 'get' && args.positional[0] === 'wiki-project') {
    return { key: 'wiki-project', value: wikiProject() || 'Permanent Notes', source: process.env.ATS_WIKI_PROJECT ? 'ATS_WIKI_PROJECT' : 'config/default' };
  }
  if (args.subcommand === 'show') {
    const source = resolveAdapterPkg();
    return {
      adapter: source.pkg,
      adapterSource: source.origin,
      wikiProject: wikiProject() || 'Permanent Notes',
      configPath: globalConfigPath(),
    };
  }
  console.log(getConfigHelp());
}


const COMPLETION_COMMANDS = [
  'setup', 'find', 'dedup', 'open', 'get', 'url', 'links', 'create', 'update', 'workstream', 'hybrid', 'similar',
  'intent', 'promote', 'hierarchy', 'lifecycle', 'link', 'reference', 'relate', 'graph', 'context', 'ledger', 'security', 'events',
  'doctor', 'status', 'cache', 'bench', 'usage', 'fmt', 'sync', 'adapter', 'init', 'config', 'auth', 'review', 'state', 'history', 'snapshot', 'batch', 'agent-setup', 'garden', 'kg', 'memory',
  'projects', 'tasks', 'notes', 'help', 'completion', 'undo',
];

// Emit a shell completion script for the given shell. Built from single-quoted
// lines (no template interpolation) so shell '$' tokens pass through verbatim.
function printCompletion(shell) {
  const cmds = COMPLETION_COMMANDS.join(' ');
  const scripts = {
    bash: [
      '# ats bash completion — add to ~/.bashrc:  source <(ats completion bash)',
      '_ats_complete() {',
      '  local cur="${COMP_WORDS[COMP_CWORD]}"',
      '  if [ "$COMP_CWORD" -eq 1 ]; then',
      '    COMPREPLY=( $(compgen -W "' + cmds + '" -- "$cur") )',
      '  fi',
      '}',
      'complete -F _ats_complete ats',
    ],
    zsh: [
      '# ats zsh completion — add to ~/.zshrc:  source <(ats completion zsh)',
      '_ats() {',
      '  local -a cmds',
      '  cmds=(' + cmds + ')',
      '  if (( CURRENT == 2 )); then',
      '    compadd -- ${cmds}',
      '  fi',
      '}',
      'compdef _ats ats',
    ],
    fish: [
      '# ats fish completion — save to ~/.config/fish/completions/ats.fish',
      'complete -c ats -f',
      'for cmd in ' + cmds,
      '  complete -c ats -n "__fish_use_subcommand" -a "$cmd"',
      'end',
    ],
  };
  if (!scripts[shell]) {
    throw usageError('Usage: ats completion <bash|zsh|fish>');
  }
  console.log(scripts[shell].join('\n'));
}

// `ats init [adapter]` — select an adapter (if given) and run a health check.
async function handleInit() {
  const requested = args.subcommand || args.positional[0];
  if (requested) {
    const adapterPkg = selectAdapter(requested);
    console.log(`Active adapter set to ${adapterPkg}`);
  } else {
    console.log(`Active adapter: ${resolveAdapterPkg().pkg} (set one with: ats init <adapter>)`);
  }
  console.log('');
  await handleDoctor();
}

async function handleDoctor() {
  const source = resolveAdapterPkg();
  const report = await runDoctor({
    loadAdapter,
    adapterSource: { pkg: source.pkg, origin: source.origin },
    configPath: source.configPath,
    nodeVersion: process.version,
    probeMs: args.options['timeout-ms'] === undefined ? 4000 : Number(args.options['timeout-ms']),
  });
  const output = args.options.format === 'json' ? JSON.stringify(report, null, 2) : formatDoctor(report);
  const status = !report.ok ? 1 : args.options['require-complete'] && report.degraded ? 2 : 0;
  await new Promise((resolve, reject) => process.stdout.write(output + '\n', (error) => error ? reject(error) : resolve()));
  process.exitCode = status;
  // A timed-out adapter may leave sockets or timers alive. Once the diagnostic
  // document is flushed, end the CLI so the probe deadline bounds the command.
  if (report.checks.some((check) => /timed out after/.test(check.detail))) process.exit(status);
}

async function handleAdapter() {
  switch (args.subcommand) {
    case 'test': {
      const target = args.positional[0] || resolveAdapterPkg().pkg;
      let adapter;
      try {
        adapter = await importAdapterTarget(target);
      } catch (e) {
        console.error(`Error: could not import adapter "${target}": ${e.message}`);
        process.exit(1);
      }
      const report = await runConformance(adapter, { write: !!args.options.write });
      if (args.options.format === 'json') {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Target: ${target}\n`);
        console.log(formatConformance(report));
      }
      if (!report.ok) process.exit(1);
      return;
    }
    case 'new': {
      const name = args.positional[0];
      if (!name) {
        throw usageError('Usage: ats adapter new <name> [--dir <path>] [--force]');
      }
      const { slug, dir, files } = scaffoldAdapter(name, {
        dir: args.options.dir,
        force: !!args.options.force,
      });
      if (args.options.format === 'json') {
        console.log(JSON.stringify({ slug, dir, files }, null, 2));
      } else {
        console.log(`Created ats-adapter-${slug} in ${dir}`);
        for (const f of files) console.log(`  + ${f}`);
        const rel = path.relative(process.cwd(), dir);
        const testTarget = !rel ? '.' : rel.startsWith('..') ? dir : rel;
        console.log(`\nNext:\n  1. Implement the six methods in ${path.join(dir, 'index.js')}`);
        console.log(`  2. Verify: ats adapter test ${testTarget}`);
      }
      return;
    }
    default:
      helpOrUnknown();
  }
}

async function handleCache() {
  const adapter = await loadAdapter();
  const cache = adapter.__ext?.cache;
  // Adapters with their own centralized cache (e.g. ticktick-cache) keep it;
  // every other adapter gets Core's corpus cache, so `ats cache sync` works
  // everywhere instead of erroring on adapters without a cache extension.
  switch (args.subcommand) {
    case 'status': {
      if (cache?.status) return cache.status();
      return corpusMeta();
    }
    case 'sync': {
      if (cache?.sync) return cache.sync();
      return syncCorpusCache(adapter, { full: !!args.options.full });
    }
    case 'clear': {
      if (cache?.clear) return cache.clear();
      return { cleared: corpusClear() };
    }
    default:
      console.log('Usage: ats cache <status|sync|clear>  (sync takes --full to skip delta)');
  }
}

function benchArgs() {
  const forwarded = [];
  for (const [key, value] of Object.entries(args.options)) {
    if (['help', 'version'].includes(key) || value === false || value == null) continue;
    forwarded.push(value === true ? `--${key}` : `--${key}=${value}`);
  }
  return forwarded;
}

function handleBench() {
  const scripts = {
    run: '@reneza/ats-core/bench/run',
    score: '@reneza/ats-core/bench/score',
    'analyze-usage': '@reneza/ats-core/bench/analyze-usage',
    progress: '@reneza/ats-core/bench/progress',
  };
  const specifier = scripts[args.subcommand];
  if (!specifier) {
    console.log(getBenchHelp());
    return;
  }
  const script = new URL(import.meta.resolve(specifier));
  const result = spawnSync(process.execPath, [fileURLToPath(script), ...benchArgs()], {
    stdio: 'inherit',
    env: { ...process.env, ATS_BENCH_CLI: process.argv[1] },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

// `ats dedup [--threshold 0.6] [--max-corpus N] [--no-cache] [--json]` — scan the
// corpus for near-duplicate (and disagreeing) tasks so an agent can link/merge
// them instead of recalling contradictory copies. Detection only; it never edits.
// "project/task" ref — split on the LAST slash so namespaced project ids
// that contain slashes (github:owner/repo) survive.
function splitTaskRef(ref) {
  const i = String(ref).lastIndexOf('/');
  if (i <= 0 || i === ref.length - 1) throw new Error(`Expected PROJECT/TASK, got "${ref}".`);
  return [ref.slice(0, i), ref.slice(i + 1)];
}

async function handleDedup() {
  const adapter = await loadAdapter();
  if (args.subcommand === 'apply') {
    // Turn a detected cluster into typed links (and optionally close the
    // duplicates) through the normal write path: ledgered, undoable, and
    // subject to the review gate like any other write.
    const keep = args.options.keep;
    const dupes = tagsToArray(args.options.dupes);
    if (!keep || !dupes?.length) {
      throw usageError('Usage: ats dedup apply --keep PROJECT/TASK --dupes PROJECT/TASK,... [--type supersedes|conflicts-with] [--close]');
    }
    const type = args.options.type || 'supersedes';
    const [keepProject, keepTask] = splitTaskRef(keep);
    const t = adapter.__ext?.tasks;
    const applied = [];
    for (const dupe of dupes) {
      const [dupeProject, dupeTask] = splitTaskRef(dupe);
      const link = await addTaskLink(
        adapter,
        { projectId: keepProject, taskId: keepTask },
        { projectId: dupeProject, taskId: dupeTask },
        type,
        {}
      );
      auditCliWrite('task.link.added', link, { projectId: keepProject, taskId: keepTask }, {
        type,
        target: { projectId: dupeProject, taskId: dupeTask },
        via: 'dedup-apply',
      });
      const entry = { dupe, linked: type };
      if (args.options.close) {
        let current;
        try { current = await readTask(adapter, t, dupeProject, dupeTask); } catch { current = null; }
        const gate = reviewGate('task.completed', current, { projectId: dupeProject, taskId: dupeTask });
        if (gate) {
          entry.closed = `staged for review: ${gate.reviewId.slice(0, 8)}`;
        } else if (t?.complete) {
          const result = await t.complete(dupeProject, dupeTask);
          auditCliWrite('task.completed', result, { projectId: dupeProject, taskId: dupeTask }, { via: 'dedup-apply' }, true);
          entry.closed = true;
        } else {
          entry.closed = 'adapter cannot complete tasks';
        }
      }
      applied.push(entry);
    }
    return { keep, type, applied };
  }
  const { corpus } = await coreLoadCorpus(adapter, { cache: !args.options['no-cache'] });
  const threshold = args.options.threshold !== undefined ? parseFloat(args.options.threshold) : 0.6;
  const report = detectDuplicates(corpus, {
    threshold: Number.isFinite(threshold) ? threshold : 0.6,
    maxCorpus: parseInt(args.options['max-corpus']) || undefined,
  });
  if (args.options.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatDedup(report));
    console.log('\nAct on a cluster: ats dedup apply --keep P/T --dupes P/T,... [--close]');
  }
  return undefined;
}

async function handleGarden() {
  const adapter = await loadAdapter();
  const { corpus } = await coreLoadCorpus(adapter, { cache: !args.options['no-cache'] });
  const report = gardenSweep(corpus, {
    staleDays: parseInt(args.options['stale-days']) || 60,
    limit: parseInt(args.options.limit) || 50,
  });
  if (args.options.format === 'json') return report;
  return { __raw: formatGarden(report) };
}

async function handleSync() {
  if (args.subcommand !== 'vector') {
    console.log('Usage: ats sync vector [--full] [--max N] [--all]');
    return;
  }
  args.subcommand = 'vector-sync';
  return handleTasks();
}

async function handleSetup() {
  const adapter = await loadAdapter();
  const setup = adapter.__ext?.setup;
  if (!setup?.runSetup) throw new Error("'ats setup' is not supported by the active adapter.");
  return setup.runSetup();
}

async function handleAuth() {
  const adapter = await loadAdapter();
  const auth = adapter.__ext?.auth;
  const nonInteractive = args.options['non-interactive'] === true;
  const requestedTimeout = Number.parseInt(args.options['timeout-ms'], 10);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout
    : nonInteractive ? 15_000 : 0;
  const run = (label, fn) => withTimeout(
    Promise.resolve().then(() => fn({ nonInteractive, timeoutMs })),
    timeoutMs,
    `auth ${label}`
  );
  switch (args.subcommand) {
    case 'status': return run('status', (options) => adapter.authStatus(options));
    case 'login':  return run('login', (options) => adapter.authLogin(options));
    case 'exchange':
      if (!args.positional[0]) { throw usageError('Usage: ats auth exchange CODE'); }
      return run('exchange', (options) => adapter.authExchange(args.positional[0], options));
    case 'refresh':
      if (!auth?.refresh) throw new Error("'ats auth refresh' is not supported by the active adapter.");
      return run('refresh', (options) => auth.refresh(options));
    case 'logout':
      if (!auth?.logout) throw new Error("'ats auth logout' is not supported by the active adapter.");
      return run('logout', (options) => auth.logout(options));
    default:
      helpOrUnknown();
  }
}

async function handleProjects() {
  const adapter = await loadAdapter();
  const projects = adapter.__ext?.projects;
  switch (args.subcommand) {
    case 'list': return adapter.listProjects();
    case 'get': {
      if (!args.positional[0]) { throw usageError('Usage: ats projects get PROJECT_ID'); }
      const get = adapter.__ext?.projects?.get;
      if (!get) {
        throw new Error(
          `'ats projects get' needs the adapter's project-detail capability, which the active adapter doesn't provide. ` +
          `Use 'ats projects list' to enumerate projects.`
        );
      }
      return get(args.positional[0]);
    }
    case 'create':
      if (!args.positional[0]) { throw usageError('Usage: ats projects create NAME [--color HEX] [--view MODE]'); }
      if (!projects?.create) throw new Error("'ats projects create' is not supported by the active adapter.");
      return projects.create(args.positional[0], {
        color: args.options.color,
        viewMode: args.options.view,
      });
    case 'delete':
      if (!args.positional[0]) { throw usageError('Usage: ats projects delete PROJECT_ID'); }
      if (!projects?.remove) throw new Error("'ats projects delete' is not supported by the active adapter.");
      return projects.remove(args.positional[0]);
    default:
      helpOrUnknown();
  }
}

// A task subcommand that needs an adapter-specific capability the active
// adapter doesn't expose. Generic adapters (Obsidian, plain markdown) get
// list/get/create/update/find/similar via core + the contract instead.
/** The identity this CLI process writes as: --agent, else ATS_AGENT_ID, else 'ats-cli'. */
function cliAgentId() {
  return args.options.agent || process.env.ATS_AGENT_ID || 'ats-cli';
}

function needsTaskExt(method, sub) {
  throw new Error(
    `'ats tasks ${sub}' needs the '${method}' capability, which the active adapter doesn't provide. ` +
    `Try 'ats find' — it works over any adapter.`
  );
}

/**
 * Normalize a body that is about to be written. A body the normalizer cannot
 * restructure without dropping text is written verbatim, with a warning.
 */
/**
 * `tasks update --claim|--renew|--release` on an adapter without a native
 * claim: the claim lives in the task's frontmatter. It passes the same approval
 * gate as any other write to the task, then records the claim in the ledger.
 */
async function portableClaimWrite(adapter, t, op, projectId, taskId) {
  const agent = args.options.agent || process.env.ATS_AGENT_ID;
  if (typeof agent !== 'string' || !agent.trim()) throw usageError(`--${op} requires --agent NAME or ATS_AGENT_ID.`);
  const leaseMs = parseLease(args.options.lease);
  const generation = args.options.generation === undefined ? undefined : Number(args.options.generation);
  if (generation !== undefined && (!Number.isInteger(generation) || generation < 1)) throw usageError('--generation must be a positive integer.');
  const payload = { projectId, taskId, op, agent: agent.trim(), ...(leaseMs ? { leaseMs } : {}), ...(generation !== undefined ? { generation } : {}) };
  if (args.options['dry-run'] === true) return { dryRun: true, operation: `claim.${op}`, target: { projectId, taskId }, request: payload };
  let current = null;
  try { current = await readTask(adapter, t, projectId, taskId, { live: true }); } catch (error) {
    if (process.env.ATS_REVIEW_ALL === '1') throw error;
  }
  const gate = reviewGate('task.claim', current?.task || current, payload);
  if (gate) return gate;
  return applyPortableClaim(adapter, payload);
}

async function applyPortableClaim(adapter, p, audit = {}) {
  const ref = { projectId: p.projectId, taskId: p.taskId };
  const options = { agent: p.agent, leaseMs: p.leaseMs, generation: p.generation };
  const result = p.op === 'release' ? await releaseClaim(adapter, ref, options)
    : p.op === 'renew' ? await renewClaim(adapter, ref, options)
      : await claimTask(adapter, ref, options);
  if (result.action !== 'retained' && result.action !== 'none') {
    const event = p.op === 'release' ? 'task.claim.released' : p.op === 'renew' ? 'task.claim.renewed' : 'task.claimed';
    auditCliWrite(event, result.task, ref, {
      portable: true,
      action: result.action,
      ...(result.claim ? { generation: result.claim.generation } : {}),
      ...(result.claim?.expiresAt ? { expiresAt: result.claim.expiresAt } : {}),
      ...audit.metadata,
    }, false, undefined, audit.approvals);
  }
  return result;
}

function conformBody(text) {
  if (hasLiteralNewlineEscapes(text)) {
    console.error('Warning: the body is one line with literal \\n sequences; pass real line breaks (--input FILE, stdin, or $\'...\' quoting).');
  }
  const norm = normalizeTaskBody(text);
  if (norm.skipped === 'content-loss') {
    console.error(`Warning: body kept verbatim; normalizing would drop: ${norm.lost.join(', ')}`);
  }
  return norm.content;
}

/** TickTick's completed-listing window format: 2026-03-06T00:00:00.000+0000. */
function tickTickTimestamp(date) {
  return date.toISOString().replace('Z', '+0000');
}

function tagsToArray(tags) {
  if (Array.isArray(tags)) return tags;
  if (typeof tags === 'string') return tags.split(',').map((s) => s.trim()).filter(Boolean);
  return undefined;
}

function booleanOption(value, name) {
  if (value === undefined) return undefined;
  if (value === true || value === 'true' || value === '1' || value === 'yes') return true;
  if (value === false || value === 'false' || value === '0' || value === 'no') return false;
  throw new Error(`--${name} must be true or false.`);
}

function taskRefFromResult(result, fallback = {}) {
  const task = result?.task || result || {};
  return {
    projectId: task.fullProjectId || task.projectId || fallback.projectId,
    taskId: task.fullId || task.id || fallback.taskId,
  };
}

function auditCliWrite(action, result, fallback, metadata, advanced = false, before = undefined, approvals = undefined) {
  const task = taskRefFromResult(result, fallback);
  if (!task.projectId || !task.taskId) return null;
  try {
    return recordAction({
      agent: cliAgentId(),
      actor: resolveActor(),
      action,
      task,
      advanced,
      metadata,
      ...(before !== undefined ? { before } : {}),
      ...(result !== undefined ? { after: snapshotTask(result) } : {}),
      ...(approvals ? { approvals } : {}),
    });
  } catch (err) {
    console.error(`Warning: action ledger write failed: ${err.message}`);
    return null;
  }
}

function taskValue(result) {
  return result?.task || result || {};
}

function patchVerified(result, patch) {
  const observed = taskValue(result);
  const fields = Object.entries(patch).filter(([, value]) => value !== undefined);
  return fields.every(([key, value]) => key === 'claim'
    ? value === true && observed.claimed === true
    : key === 'actor' ? observed.assignee === value
    : JSON.stringify(observed?.[key]) === JSON.stringify(key === 'tags' ? tagsToArray(value) : value));
}

function attachMutationReceipt(result, receipt) {
  if (result && typeof result === 'object' && !Array.isArray(result)) return { ...result, receipt };
  return { result, receipt };
}

// Enforcement half of the declared approval metadata, shared with every other
// write surface through core's guardWrite: a write whose target carries
// intent.approvalRequired (or lists the action / generic 'write' in
// security.approvalRequiredFor), or ANY write when ATS_REVIEW_ALL=1, stages
// into the review queue instead of reaching the backend.
function reviewGate(action, currentTask, payload) {
  return guardWrite({
    action,
    target: currentTask,
    payload,
    by: cliAgentId(),
  });
}

const summarizeReviewItem = (i) => ({
  id: i.id.slice(0, 8),
  kind: i.kind,
  action: i.payload?.action,
  target: i.payload?.taskId ? `${i.payload.projectId}/${i.payload.taskId}` : (i.payload?.title || ''),
  status: i.status,
  stagedBy: i.stagedBy,
  stagedAt: i.stagedAt,
  ...(i.note ? { note: i.note } : {}),
  ...(i.decidedBy ? { decidedBy: i.decidedBy } : {}),
  ...(i.decisionNote ? { decisionNote: i.decisionNote } : {}),
  ...(i.applyError ? { applyError: i.applyError } : {}),
});

/**
 * `tasks complete` / `tasks delete`: read the live task, answer --dry-run,
 * pass the review gate, write through the tasks extension, then audit and
 * attach the mutation receipt. A failed read is tolerated unless every write
 * is reviewed (ATS_REVIEW_ALL=1), because the gate needs the task.
 */
async function terminalTaskWrite(args, adapter, t, { operation, event, method, advanced, observeResult }) {
  const [projectId, taskId] = args.positional;
  if (!projectId || !taskId) { throw usageError(`Usage: ats tasks ${operation} PROJECT_ID TASK_ID`); }
  let current = null;
  try { current = await readTask(adapter, t, projectId, taskId, { live: true }); } catch (error) {
    if (process.env.ATS_REVIEW_ALL === '1') throw error;
  }
  if (args.options['dry-run'] === true) return { dryRun: true, operation, target: { projectId, taskId }, before: snapshotTask(current) };
  const gate = reviewGate(event, current, { projectId, taskId });
  if (gate) return gate;
  const result = t?.[method] ? await t[method](projectId, taskId) : needsTaskExt(method, operation);
  const action = auditCliWrite(event, result, { projectId, taskId }, undefined, advanced, snapshotTask(current));
  return attachMutationReceipt(result, mutationReceipt({ operation, action, requested: {}, observed: observeResult ? snapshotTask(result) : null, verified: true, target: { projectId, taskId } }));
}

async function applyReviewedWrite(item, adapter, t) {
  const p = item.payload;
  const approvals = [item.decidedBy].filter(Boolean);
  if (p.expectedRevision !== undefined) {
    let actualRevision;
    try {
      const current = await readTask(adapter, t, p.projectId, p.taskId, { live: true });
      actualRevision = reviewTargetRevision(current);
    } catch (error) {
      throw withExitCode(new Error(`Precondition failed: cannot read reviewed target ${p.projectId}/${p.taskId}; ${error.message}`, { cause: error }), 3);
    }
    if (actualRevision !== p.expectedRevision) {
      throw withExitCode(new Error(`Precondition failed: ${p.projectId}/${p.taskId} changed since review staging; stage a fresh proposal.`), 3);
    }
  }
  switch (p.action) {
    case 'task.updated': {
      let before;
      let curTask = null;
      try {
        const cur = await readTask(adapter, t, p.projectId, p.taskId);
        curTask = cur?.task || cur;
        before = snapshotTask(curTask);
      } catch { before = undefined; }
      // A staged compare-and-swap write still only lands on the body it was staged against.
      if (p.ifMatch !== undefined) {
        const actual = contentHash(curTask?.content || '');
        if (actual !== String(p.ifMatch)) {
          throw new Error(`Precondition failed: ${p.projectId}/${p.taskId} changed since the write was staged (content hash ${actual}, expected ${p.ifMatch}).`);
        }
      }
      const result = await writeTaskPatch(adapter, t, p.projectId, p.taskId, p.patch, { live: true });
      auditCliWrite(p.patch?.claim === true ? 'task.claimed' : 'task.updated', result, { projectId: p.projectId, taskId: p.taskId }, { fields: Object.keys(p.patch || {}), reviewId: item.id }, false, p.patch?.claim === true ? undefined : before, approvals);
      return result;
    }
    case 'task.claim':
      return applyPortableClaim(adapter, p, { metadata: { reviewId: item.id }, approvals });
    case 'task.native-link.added':
    case 'task.native-link.removed':
      return nativeDependencyWrite(adapter, p.action.endsWith('added') ? 'add' : 'remove', p.source, p.target, p.type, { reviewed: true });
    case 'task.completed': {
      const result = t?.complete ? await t.complete(p.projectId, p.taskId) : needsTaskExt('complete', 'complete');
      auditCliWrite('task.completed', result, { projectId: p.projectId, taskId: p.taskId }, { reviewId: item.id }, true, undefined, approvals);
      return result;
    }
    case 'task.deleted': {
      const result = t?.remove ? await t.remove(p.projectId, p.taskId) : needsTaskExt('remove', 'delete');
      auditCliWrite('task.deleted', result, { projectId: p.projectId, taskId: p.taskId }, { reviewId: item.id }, false, undefined, approvals);
      return result;
    }
    case 'task.created': {
      let claim;
      if (p.idempotencyKey !== undefined) {
        if (p.idempotencyScope !== process.env.ATS_CORPUS_SCOPE) throw withExitCode(new Error('Idempotency precondition failed: active source changed since staging.'), 3);
        claim = claimReviewedIdempotencyKey(p.idempotencyKey, item.id, p.idempotencyDigest, { configDir: atsConfigDir() });
        if (claim.replayed) return { created: false, idempotent: true, key: p.idempotencyKey, task: claim.entry };
      }
      const idemOptions = { configDir: atsConfigDir(), token: claim?.entry.token };
      try {
        const result = t?.create
          ? await t.create(p.projectId || '', p.title, p.opts || {})
          : await adapter.createTask({ title: p.title, projectId: p.projectId || undefined,
            content: p.opts?.content, dueDate: p.opts?.dueDate, tags: tagsToArray(p.opts?.tags) });
        auditCliWrite('task.created', result, { projectId: p.projectId }, { title: p.title, reviewId: item.id }, false, undefined, approvals);
        if (claim) recordIdempotencyKey(p.idempotencyKey, taskRef(result, p.projectId), idemOptions);
        return result;
      } catch (error) {
        if (claim) { try { markIdempotencyUncertain(p.idempotencyKey, idemOptions); } catch {} }
        throw error;
      }
    }
    default:
      throw new Error(`Unknown staged write action: ${p.action}`);
  }
}

// A gate refusal is an outcome, not a crash. A duplicate is the no-op case
// (the fact is already known or already queued) and exits 0; a contradiction
// or a previously rejected triple prints the report and exits 4 — an exit code
// an agent can branch on, next to 3 for a failed --if-match.
function kgGateOutcome(err) {
  const body = { staged: false, ...err.gate, message: err.message };
  if (err.code === 'duplicate') return body;
  console.log(formatOutput(body, args.options.format));
  process.exit(4);
}

// `ats memory import|export` — ai-memory OKF v0.2 bundles <-> task notes.
// Import never writes on its own: it routes through `update --append` with
// --if-match on the body it read, so review gates, the ledger and undo apply.
async function handleMemory() {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  switch (args.subcommand) {
    case 'import': {
      const [dir, project, taskId] = args.positional;
      if (!dir || !project || !taskId) throw usageError('Usage: ats memory import BUNDLE_DIR PROJECT_ID TASK_ID [--types T1,T2] [--dry-run]');
      const types = typeof args.options.types === 'string'
        ? args.options.types.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      const entries = readAiMemoryBundle(dir, { types });
      const adapter = await loadAdapter();
      const t = adapter.__ext?.tasks;
      const current = await readTask(adapter, t, project, taskId, { live: true });
      const task = current?.task || current;
      if (!task) throw new Error(`Cannot read ${project}/${taskId}.`);
      const source = path.basename(path.resolve(dir));
      const fresh = newAiMemoryEntries(entries, task.content || '', { source });
      const summary = { bundle: path.resolve(dir), found: entries.length, imported: fresh.length, alreadyPresent: entries.length - fresh.length };
      const block = entriesToNote(fresh, { source });
      if (!block) return { ...summary, changed: false };
      args.subcommand = 'update';
      args.positional = [project, taskId];
      args.options.append = block;
      args.options['if-match'] = contentHash(task.content || '');
      return { ...summary, changed: args.options['dry-run'] !== true, write: await handleTasks() };
    }
    case 'export': {
      const [project, taskId] = args.positional;
      const out = args.options.out;
      if (!project || !taskId || typeof out !== 'string') throw usageError('Usage: ats memory export PROJECT_ID TASK_ID --out DIR');
      const adapter = await loadAdapter();
      const current = await readTask(adapter, adapter.__ext?.tasks, project, taskId, { live: true });
      const task = current?.task || current;
      if (!task) throw new Error(`Cannot read ${project}/${taskId}.`);
      let url;
      try { url = await adapter.urlFor?.({ projectId: project, taskId }); } catch { url = undefined; }
      return writeAiMemoryBundle({ ...task, id: task.id || taskId, projectId: task.projectId || project }, out, {
        ...(typeof url === 'string' && url ? { url } : {}),
        version: pkg.version,
      });
    }
    default:
      throw usageError(helpFor('memory'));
  }
}

async function handleKg() {
  const agentId = cliAgentId();
  switch (args.subcommand) {
    case 'propose': {
      if (args.options.file) {
        // Batch: one JSON object per line from a file or stdin (`--file -`).
        // Every line stands on its own; the report names each one. Exit 0
        // when every line staged or was a known duplicate, 4 when any line
        // was refused by the gate or could not be read.
        const file = String(args.options.file);
        const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
        const report = proposeFactLines(text.split('\n'), {
          by: agentId,
          requireSource: args.options['require-source'],
          defaults: { domain: args.options.domain, source: args.options.source, confidence: args.options.confidence, validAt: args.options['valid-at'], learnedAt: args.options['learned-at'], tier: args.options.tier },
        });
        const ok = report.refused === 0 && report.invalid === 0;
        report.message = ok
          ? `${report.staged} fact${report.staged === 1 ? '' : 's'} proposed${report.duplicate ? `, ${report.duplicate} already known` : ''}. Ratify with: ats review list && ats kg ratify --all`
          : `${report.staged} proposed, ${report.duplicate} already known, ${report.refused} refused by the gate, ${report.invalid} unreadable — see results.`;
        if (ok) return report;
        console.log(formatOutput(report, args.options.format));
        process.exit(4);
      }
      const [subject, predicate, object] = args.positional;
      if (!subject || !predicate || !object) {
        console.error('Usage: ats kg propose SUBJECT PREDICATE OBJECT [--domain D --source REF --confidence low|medium|high --task PROJECT/TASK]\n' +
          '       [--supersedes FACT_ID | --additive] [--acknowledge-rejected REVIEW_ID]');
        process.exit(1);
      }
      let taskRef;
      if (args.options.task) {
        const [tp, tt] = splitTaskRef(args.options.task);
        taskRef = { projectId: tp, taskId: tt };
      }
      let item;
      try {
        item = proposeFact({
          subject, predicate, object,
          validAt: args.options['valid-at'],
          learnedAt: args.options['learned-at'],
          domain: args.options.domain,
          source: args.options.source,
          confidence: args.options.confidence,
          taskRef,
          by: agentId,
          supersedes: args.options.supersedes,
          additive: !!args.options.additive,
          acknowledgeRejected: args.options['acknowledge-rejected'],
          requireSource: args.options['require-source'],
          tier: args.options.tier,
        });
      } catch (err) {
        if (err instanceof KgGateError) return kgGateOutcome(err);
        throw err;
      }
      return {
        staged: true,
        reviewId: item.id,
        ...(item.payload.supersedes ? { supersedes: item.payload.supersedes } : {}),
        message: `Fact proposed as ${item.id.slice(0, 8)}. Ratify with: ats review approve ${item.id.slice(0, 8)} && ats kg ratify --all`,
      };
    }
    case 'stale':
      return staleFacts({ domain: args.options.domain, days: args.options.days === undefined ? 60 : Number(args.options.days), limit: args.options.limit === undefined ? 50 : Number(args.options.limit) });
    case 'verify': {
      // Recheck each active fact's source against the system that holds it.
      // Exit 2 when any source is stale or changed.
      const needsAdapter = listKgFacts({ domain: args.options.domain }).some((fact) => classifySource(fact).kind === 'task');
      let getTask;
      if (needsAdapter) {
        try {
          const adapter = await loadAdapter();
          getTask = (projectId, taskId) => adapter.getTask(projectId, taskId);
        } catch (err) {
          console.error(`Warning: task sources unverifiable — adapter unavailable: ${err.message}`);
        }
      }
      const timeoutMs = args.options['timeout-ms'] === undefined ? 8000 : Number(args.options['timeout-ms']);
      const fetchUrl = args.options.network ? async (url) => {
        const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: globalThis.AbortSignal.timeout(timeoutMs) });
        return res.status;
      } : undefined;
      const report = await verifyFacts({
        ids: args.positional,
        domain: args.options.domain,
        limit: args.options.limit === undefined ? undefined : Number(args.options.limit),
        getTask,
        fetchUrl,
      });
      if (args.options['propose-retract']) {
        report.proposed = [];
        for (const fact of report.facts.filter((f) => f.status === 'stale')) {
          try {
            const item = proposeRetract({ factId: fact.id, reason: `source unavailable: ${fact.source} (${fact.reason})`, by: agentId });
            report.proposed.push({ factId: fact.id, reviewId: item.id });
          } catch (err) {
            report.proposed.push({ factId: fact.id, error: err.message });
          }
        }
      }
      if (!report.ok) {
        console.log(formatOutput(report, args.options.format));
        process.exit(2);
      }
      return report;
    }
    case 'confirm': {
      const item = proposeConfirm({ factId: args.positional[0], source: args.options.source, by: agentId });
      return { staged: true, reviewId: item.id, message: 'Confirmation staged; approve it and run ats kg ratify.' };
    }
    case 'retract': {
      if (!args.positional[0]) { throw usageError('Usage: ats kg retract FACT_ID [--reason "..."]'); }
      const item = proposeRetract({ factId: args.positional[0], reason: args.options.reason, by: agentId });
      return {
        staged: true,
        reviewId: item.id,
        message: `Retraction proposed as ${item.id.slice(0, 8)}. Ratify with: ats review approve ${item.id.slice(0, 8)} && ats kg ratify --all`,
      };
    }
    case 'ratify': {
      let targets;
      if (args.options.all) {
        targets = listReviewItems({ status: 'approved', kind: 'kg.fact' });
      } else if (args.positional.length) {
        targets = args.positional.map((id) => findReviewItem(id));
      } else {
        throw usageError('Usage: ats kg ratify <ID...|--all>   (approve first: ats review approve ID)');
      }
      const ratified = [];
      for (const target of targets) {
        let item;
        try {
          item = claimReviewItem(target.id);
          const outcome = ratifyFactItem(item);
          const result = outcome.op === 'add'
            ? { factId: outcome.fact.id, ...(outcome.superseded ? { superseded: outcome.superseded } : {}) }
            : { [outcome.op === 'confirm' ? 'confirmed' : 'retracted']: outcome.factId };
          markReviewItemApplied(item.id, { result, applyToken: item.applyToken });
          ratified.push({ id: item.id.slice(0, 8), ok: true, ...result });
        } catch (err) {
          if (item) { try { markReviewItemApplied(item.id, { error: err.message, applyToken: item.applyToken }); } catch {} }
          ratified.push({ id: target.id.slice(0, 8), ok: false, error: err.message });
          process.exitCode = 5;
        }
      }
      return { ratified };
    }
    case 'ask': {
      if (!args.positional[0]) { throw usageError('Usage: ats kg ask "QUESTION" [--domain D --limit N --include-retracted --as-of DATE --center ENTITY] [--semantic | --lexical]'); }
      const question = args.positional.join(' ');
      const opts = {
        domain: args.options.domain,
        limit: parseInt(args.options.limit) || 8,
        includeRetracted: !!args.options['include-retracted'],
        asOf: args.options['as-of'],
        center: args.options.center,
      };
      // Lexical stays the default (deterministic, dependency-free). The dense
      // branch is opt-in per call (--semantic) or per install
      // (ATS_KG_ASK_SEMANTIC=1, --lexical overrides), and rides the active
      // adapter's embedder: the contract's embeddings(texts), or the
      // TickTick adapter's own Ollama client behind __ext.embedding.
      const semantic = !!args.options.semantic || (process.env.ATS_KG_ASK_SEMANTIC === '1' && !args.options.lexical);
      if (!semantic) return askFacts(question, opts);
      const adapter = await loadAdapter();
      const source = resolveAdapterPkg();
      const ext = adapter.__ext?.embedding;
      let embed;
      let cacheKey;
      if (typeof adapter.embeddings === 'function') {
        embed = (texts) => adapter.embeddings(texts);
        cacheKey = `${source.pkg}:embeddings`;
      } else if (ext && typeof ext.embedTexts === 'function') {
        embed = (texts) => ext.embedTexts(texts);
        cacheKey = `${source.pkg}:${typeof ext.embeddingId === 'function' ? ext.embeddingId() : 'embedding'}`;
      } else {
        throw withExitCode(new Error(`kg ask --semantic needs an adapter that supplies embeddings(texts); ${source.pkg} does not. The lexical ask needs no embedder.`), 1);
      }
      return askFactsSemantic(question, { ...opts, embed, cacheKey });
    }
    case 'facts':
      return {
        facts: listKgFacts({
          domain: args.options.domain,
          subject: args.options.subject,
          predicate: args.options.predicate,
          entity: args.options.entity,
          status: args.options.all ? 'all' : 'active',
          asOf: args.options['as-of'],
        }),
      };
    case 'nodes':
      return listEntities({
        query: args.positional.join(' ') || undefined,
        domain: args.options.domain,
        status: args.options.all ? 'all' : 'active',
        limit: parseInt(args.options.limit) || 50,
      });
    case 'history': {
      if (!args.positional[0]) { throw usageError('Usage: ats kg history FACT_ID'); }
      return factHistory(args.positional[0]);
    }
    case 'pending':
      return pendingFactProposals({ domain: args.options.domain, tier: args.options.tier });
    case 'stats':
      return kgStats({ listReviewItems });
    case 'export': {
      const includeRetracted = !!args.options['include-retracted'];
      if (args.options.graphiti) {
        return { __raw: exportFactsGraphiti({ domain: args.options.domain, includeRetracted }) };
      }
      if (args.options.cypher || args.options.dialect) {
        return { __raw: exportFactsCypher({ domain: args.options.domain, includeRetracted, dialect: args.options.dialect }) };
      }
      const { facts } = loadFacts();
      const selected = args.options.domain ? facts.filter((f) => f.domain === args.options.domain) : facts;
      return { __raw: JSON.stringify({ exportedAt: new Date().toISOString(), facts: selected }, null, 2) };
    }
    default:
      helpOrUnknown();
  }
}

async function handleState() {
  switch (args.subcommand) {
    case 'doctor':
      return inspectState();
    case 'export': {
      const bundle = exportState();
      const out = args.options.out;
      if (out && out !== '-') {
        fs.writeFileSync(out, JSON.stringify(bundle, null, 2) + '\n', { mode: 0o600 });
        return { exported: Object.keys(bundle.files).length, skippedMissing: bundle.skipped, out };
      }
      return { __raw: JSON.stringify(bundle, null, 2) };
    }
    case 'import': {
      if (!args.positional[0]) { throw usageError('Usage: ats state import FILE [--force]'); }
      const bundle = JSON.parse(fs.readFileSync(args.positional[0], 'utf8'));
      return importState(bundle, { force: !!args.options.force, dryRun: args.options['dry-run'] === true });
    }
    default:
      helpOrUnknown();
  }
}

async function handleHistory() {
  const projectId = args.subcommand;
  const taskId = args.positional[0];
  if (!projectId || !taskId) throw new Error('Usage: ats history PROJECT_ID TASK_ID [--restore REVISION] [--dry-run]');
  const history = taskHistory(projectId, taskId, { limit: parseInt(args.options.limit) || undefined });
  if (history.skipped.count) {
    const n = history.skipped.count;
    process.stderr.write(`ats history: skipped ${n} malformed ledger line${n === 1 ? '' : 's'} (line${n === 1 ? '' : 's'} ${history.skipped.lines.join(', ')}) in ${actionLogPath()}\n`);
  }
  if (!args.options.restore) return history;
  const matches = history.revisions.filter((revision) =>
    revision.revision === args.options.restore
    || revision.revision.startsWith(String(args.options.restore))
    || revision.actionId === args.options.restore
    || revision.actionId.startsWith(String(args.options.restore))
  );
  if (matches.length !== 1) throw new Error(matches.length ? `Revision ${args.options.restore} is ambiguous.` : `Revision ${args.options.restore} was not found for ${projectId}/${taskId}.`);
  if (!matches[0].restorable) throw new Error(`Revision ${matches[0].revision} has no before-image to restore.`);
  const dryRun = args.options['dry-run'] === true;
  const adapter = dryRun ? {} : await loadAdapter();
  const restored = await revertAction(adapter, matches[0].actionId, { apply: !dryRun });
  return { revision: matches[0].revision, dryRun, ...restored };
}

async function handleSnapshot() {
  const projectId = args.subcommand;
  const taskId = args.positional[0];
  if (!projectId || !taskId) throw new Error('Usage: ats snapshot PROJECT_ID TASK_ID [--depth N] [--max-nodes N] [--limit N]');
  const adapter = await loadAdapter();
  const context = await contextForTask(adapter, { projectId, taskId }, { limit: parseInt(args.options.limit) || 8 });
  if (!args.options['no-facts']) {
    const query = [context.task?.title, context.intent?.outcome, context.intent?.why].filter(Boolean).join(' ');
    context.facts = factsForTask({ projectId, taskId, query, domain: args.options.domain, limit: parseInt(args.options['facts-limit']) || 5 });
  }
  const graph = await buildTaskGraph(adapter, { projectId, taskId }, {
    depth: Number.isFinite(Number(args.options.depth)) ? Number(args.options.depth) : 2,
    maxNodes: Number.isFinite(Number(args.options['max-nodes'])) ? Number(args.options['max-nodes']) : 500,
  });
  return buildReliabilitySnapshot({ context, graph });
}

async function executeBatchOperation(adapter, t, item, dryRun) {
  const op = item.op;
  if (op === 'create') {
    if (!item.title) throw new Error('create requires title');
    const input = {
      title: item.title,
      projectId: item.projectId,
      content: item.content,
      dueDate: item.dueDate,
      priority: item.priority,
      tags: tagsToArray(item.tags),
    };
    if (dryRun) return { status: 'planned', plan: { op, input } };
    const gate = reviewGate('task.created', null, { projectId: item.projectId || '', title: item.title, opts: input });
    if (gate) return { status: 'staged', result: gate };
    const result = t?.create
      ? await t.create(item.projectId || '', item.title, input)
      : await adapter.createTask(input);
    const action = auditCliWrite('task.created', result, { projectId: item.projectId }, { batchId: item.id, title: item.title });
    return { status: 'applied', result, receipt: mutationReceipt({ operation: op, action, requested: input, observed: snapshotTask(result), verified: taskValue(result).title === item.title, target: taskRefFromResult(result, item) }) };
  }
  if (op === 'update') {
    if (!item.projectId || !item.taskId || !item.patch || typeof item.patch !== 'object') throw new Error('update requires projectId, taskId, and patch');
    const current = await readTask(adapter, t, item.projectId, item.taskId);
    const task = current?.task || current;
    if (item.ifMatch !== undefined) {
      const actual = contentHash(task?.content || '');
      if (String(item.ifMatch) !== actual) throw withExitCode(new Error(`Precondition failed: ${item.projectId}/${item.taskId} content hash is ${actual}, expected ${item.ifMatch}.`), 3);
    }
    if (dryRun) return { status: 'planned', plan: { op, target: { projectId: item.projectId, taskId: item.taskId }, before: snapshotTask(task), patch: item.patch } };
    const gate = reviewGate('task.updated', current, { projectId: item.projectId, taskId: item.taskId, patch: item.patch, ...(item.ifMatch ? { ifMatch: String(item.ifMatch) } : {}) });
    if (gate) return { status: 'staged', result: gate };
    const result = await writeTaskPatch(adapter, t, item.projectId, item.taskId, item.patch);
    const action = auditCliWrite(item.patch.claim === true ? 'task.claimed' : 'task.updated', result, item, { batchId: item.id, fields: Object.keys(item.patch) }, false, item.patch.claim === true ? undefined : snapshotTask(task));
    return { status: 'applied', result, receipt: mutationReceipt({ operation: op, action, requested: item.patch, observed: snapshotTask(result), verified: patchVerified(result, item.patch), target: { projectId: item.projectId, taskId: item.taskId } }) };
  }
  if (op === 'complete' || op === 'delete') {
    if (!item.projectId || !item.taskId) throw new Error(`${op} requires projectId and taskId`);
    const current = await readTask(adapter, t, item.projectId, item.taskId);
    if (dryRun) return { status: 'planned', plan: { op, target: { projectId: item.projectId, taskId: item.taskId }, before: snapshotTask(current) } };
    const actionName = op === 'complete' ? 'task.completed' : 'task.deleted';
    const gate = reviewGate(actionName, current, { projectId: item.projectId, taskId: item.taskId });
    if (gate) return { status: 'staged', result: gate };
    const fn = op === 'complete' ? t?.complete : t?.remove;
    if (!fn) throw new Error(`Active adapter does not support batch ${op}.`);
    const result = await fn.call(t, item.projectId, item.taskId);
    const action = auditCliWrite(actionName, result, item, { batchId: item.id }, op === 'complete', snapshotTask(current));
    return { status: 'applied', result, receipt: mutationReceipt({ operation: op, action, requested: {}, observed: op === 'delete' ? null : snapshotTask(result), verified: true, target: { projectId: item.projectId, taskId: item.taskId } }) };
  }
  if (op === 'link.add' || op === 'link.remove') {
    const required = ['sourceProjectId', 'sourceTaskId', 'targetProjectId', 'targetTaskId', 'type'];
    const missing = required.filter((key) => !item[key]);
    if (missing.length) throw new Error(`${op} requires ${missing.join(', ')}`);
    const source = { projectId: item.sourceProjectId, taskId: item.sourceTaskId };
    const target = { projectId: item.targetProjectId, taskId: item.targetTaskId };
    if (dryRun) return { status: 'planned', plan: { op, source, target, type: item.type } };
    const result = op === 'link.add'
      ? await addTaskLink(adapter, source, target, item.type, { allowMissing: item.allowMissing === true, title: item.title })
      : await removeTaskLink(adapter, source, target, item.type);
    const action = auditCliWrite(op === 'link.add' ? 'task.link.added' : 'task.link.removed', result, source, { batchId: item.id, target, type: item.type });
    return { status: 'applied', result, receipt: mutationReceipt({ operation: op, action, requested: { source, target, type: item.type }, observed: result.metadata?.links, verified: true, target: source }) };
  }
  throw new Error(`unsupported batch op ${op}`);
}

async function handleBatch() {
  const file = args.subcommand || args.positional[0];
  const items = parseBatchInput(file);
  const journal = typeof args.options.journal === 'string' ? args.options.journal : null;
  const dryRun = args.options['dry-run'] === true;
  const adapter = await loadAdapter();
  const t = adapter.__ext?.tasks;
  const outcomes = [];
  for (const item of items) {
    let outcome;
    let claim;
    try {
      if (!dryRun) claim = claimBatchItem(journal, item, process.env.ATS_CORPUS_SCOPE);
      if (claim?.replayed) {
        outcomes.push({ id: item.id, op: item.op, status: 'skipped', reason: 'matching operation already applied in journal' });
        continue;
      }
      const executed = await executeBatchOperation(adapter, t, item, dryRun);
      outcome = { id: item.id, op: item.op, ...executed };
    } catch (error) {
      outcome = { id: item.id, op: item.op, status: 'failed', error: errorEnvelope(error).error };
    }
    // A dry run neither claims nor updates a real resume journal.
    if (claim) {
      try { finishBatchItem(journal, claim, outcome); }
      catch (error) { outcome = { id: item.id, op: item.op, status: 'failed', error: errorEnvelope(error).error }; }
    }
    outcomes.push(outcome);
  }
  const summary = Object.fromEntries(['planned', 'applied', 'staged', 'skipped', 'failed'].map((status) => [status, outcomes.filter((outcome) => outcome.status === status).length]));
  if (summary.failed) process.exitCode = 5;
  return { ok: summary.failed === 0, dryRun, summary, outcomes };
}

// Emit the paste-able system-prompt policy block that makes agents use the
// CLI correctly: generated from the LIVE configuration (active adapter, wiki
// project), so the block an agent reads matches the install it runs against.
async function handleAgentSetup() {
  const source = resolveAdapterPkg();
  const wiki = wikiProject();
  const block = `## ATS — task-system policy (generated by \`ats agent-setup\`)

Backend: ${source.pkg} (${source.origin})${wiki ? ` · wiki project: "${wiki}"` : ''}

- All task work goes through the \`ats\` CLI — never screen-scrape the backend
  or call its API directly. Every read command takes \`--json\` for piping.
- Retrieve before you ask: \`ats find "<query>"\` (add \`--explain\` to see why
  results ranked, \`--rerank\` for match-quality ordering,
  \`--include-completed\` for retrospectives, \`--project <id|name>\` to stay
  inside one project). Treat \`degraded: true\` plus \`warnings\` as a partial
  result — say so instead of presenting it as complete.
- Read \`confidence.verdict\` before acting on a result: \`strong\` means the
  branches agree on the top hit; \`weak\` means one branch alone found it —
  refine the query or scope (or pass \`--min-sources 2\`) before treating it as
  the answer.
- Read with \`ats get <project> <task>\`; write with patch semantics via
  \`ats update\`. Every write is ledgered and reversible (\`ats undo\`).
- Record execution context as you work: \`ats intent\` (outcome / why /
  done-when), typed links (\`ats link add ... --type depends-on|decision|output|supersedes\`),
  and \`ats ledger\`. A later agent in a fresh session receives them via
  \`ats context\`.
- A write may return \`staged: true\` with a review id — the target requires
  human approval. Stop and hand the id to the user (\`ats review list\`,
  \`ats review approve <id>\`, \`ats review apply --all\`). Never work around
  the gate through another tool.
- Deep links come from \`ats url <ref>\` — never hand-write backend URLs.
- Durable, plain-language knowledge goes to the facts layer:
  \`ats kg propose "<subject>" "<predicate>" "<object>" --source <ref>\`
  (\`--task <project>/<task>\` ties it to the task at hand; \`--file\` for a
  batch). The gate answers before anything is staged: a duplicate is a no-op,
  a contradiction needs \`--supersedes <id>\` or \`--additive\`, a fact the
  reviewer declined needs \`--acknowledge-rejected <id>\` (exit 4). Never get
  past a refusal by rewording the triple.
  Proposals only become queryable after human ratification; answer questions
  from ratified facts with \`ats kg ask "<question>" --json\` and read its
  \`confidence.verdict\` before acting. \`ats context\` already carries the
  facts about a task.
- \`ats events watch --json\` emits observations, not authorization: evaluate
  intent, validity, and security before acting on one.`;
  return { __raw: block };
}

async function handleReview() {
  switch (args.subcommand) {
    case 'list': {
      const status = args.options.all ? undefined : (args.options.status || 'pending');
      const items = listReviewItems({ status });
      return { count: items.length, items: items.map(summarizeReviewItem) };
    }
    case 'show': {
      if (!args.positional[0]) { throw usageError('Usage: ats review show ID'); }
      return findReviewItem(args.positional[0]);
    }
    case 'approve':
    case 'reject': {
      if (!args.positional.length) { throw usageError(`Usage: ats review ${args.subcommand} ID... [--by NAME] [--note TEXT]`); }
      const note = args.options.note ?? args.options.reason;
      const decided = args.positional.map((id) => decideReviewItem(id, args.subcommand, { by: args.options.by, note }));
      return { [args.subcommand === 'approve' ? 'approved' : 'rejected']: decided.map(summarizeReviewItem) };
    }
    case 'apply': {
      const adapter = await loadAdapter();
      const t = adapter.__ext?.tasks;
      let targets;
      if (args.options.all) {
        targets = listReviewItems({ status: 'approved', kind: 'task.write' });
      } else if (args.positional[0]) {
        const item = findReviewItem(args.positional[0]);
        if (item.status !== 'approved') throw new Error(`Review item ${item.id} is ${item.status}, not approved.`);
        targets = [item];
      } else {
        throw usageError('Usage: ats review apply <ID|--all>');
      }
      const applied = [];
      for (const item of targets) {
        let claimed;
        try {
          if (item.kind !== 'task.write') throw new Error('Only task.write items can be applied here; use ats kg ratify for facts.');
          claimed = claimReviewItem(item.id);
          const result = await applyReviewedWrite(claimed, adapter, t);
          markReviewItemApplied(item.id, { result: taskRefFromResult(result, claimed.payload), applyToken: claimed.applyToken });
          applied.push({ id: item.id.slice(0, 8), ok: true });
        } catch (err) {
          if (claimed) markReviewItemApplied(item.id, { error: err.message, applyToken: claimed.applyToken });
          process.exitCode = err.exitCode || 1;
          applied.push({ id: item.id.slice(0, 8), ok: false, error: err.message });
        }
      }
      return { applied };
    }
    default:
      helpOrUnknown();
  }
}

// Cheap-model triage classifier (route/type/model/effort/do tags). Shells the
// shared beads-triage.py in --emit-json mode so the LLM prompt has ONE source of
// truth. Returns {tags:[], next:''} or null on any failure (caller degrades to
// structure-only). No write happens here — the caller persists once.
// Default location is Rene's checkout; override with ATS_TRIAGE_BIN. runTriageEmit's
// existsSync guard means triage is simply skipped where the script isn't present.
const TRIAGE_BIN = process.env.ATS_TRIAGE_BIN || path.join(os.homedir(), 'claude', 'beads-triage.py');

// Cost caps mirror beads-triage.py: (1) PER-CALL — the shared classify() already
// passes `--max-budget-usd 0.05`, inherited here automatically. (2) VOLUME — the cron
// caps tasks/run (TRIAGE_MAX_PER_RUN) to protect the shared 5h budget from bursts;
// get processes one task per call, so the analog is a rolling DAILY cap on get-triage
// Haiku calls. Past the cap, get degrades to structure-only normalize (no loss — the
// task still conforms and gets tagged on a later get or by the batch cron). 0 disables.
const GET_TRIAGE_MAX_PER_DAY = parseInt(process.env.ATS_GET_TRIAGE_MAX_PER_DAY || '25', 10);
function getTriageBudgetFile() {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ats', 'get-triage-budget.json');
}
function claimGetTriageBudget() {
  if (!(GET_TRIAGE_MAX_PER_DAY > 0)) return false;
  const day = new Date().toISOString().slice(0, 10);
  const file = getTriageBudgetFile();
  let st;
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { st = {}; }
  if (st.day !== day) st = { day, count: 0 };
  if (st.count >= GET_TRIAGE_MAX_PER_DAY) return false;
  st.count += 1;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(st)); } catch { /* best-effort */ }
  return true;
}

function runTriageEmit(task) {
  try {
    if (!fs.existsSync(TRIAGE_BIN)) return null;
    const env = { ...process.env };
    delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
    const r = spawnSync('python3', [TRIAGE_BIN, '--emit-json'], {
      input: JSON.stringify([task]), encoding: 'utf8', timeout: 60000, env,
    });
    if (r.status !== 0 || !r.stdout) return null;
    const line = r.stdout.trim().split('\n').filter(Boolean).pop();
    const d = JSON.parse(line);
    return { tags: d.tags || [], next: (d.next || '').trim(), goal: (d.goal || '').trim(), summary: (d.summary || '').trim() };
  } catch { return null; }
}

// Single explicit `ats tasks get PROJECT_ID TASK_ID` = "the task at hand" → read
// the context once, normalize the Goal+Log body, classify triage tags, and persist
// BOTH in one write. Skips the LLM call when the task is already triaged AND its
// body is already conforming (freshness guard). Never fires for find/list/search.
async function formatTriageOnGet(t, adapter, proj, id, task) {
  // Notes are freeform reference/wiki content — never triage or Goal/Log-reformat them.
  if ((task.kind || 'TEXT') === 'NOTE') return task;
  const fullProj = task.fullProjectId || task.projectId || proj;
  // format-skip.txt projects opted out of the whole treatment: raw read, no write.
  if (formatSkipped(fullProj) || formatSkipped(proj)) return task;
  const fullId = task.fullId || task.id || id;
  const curTags = task.tags || [];
  const norm = normalizeTaskBody(task.content || '');
  const hasTriage = curTags.some((x) => TRIAGE_TAG.test(x));
  const skip = args.options['no-triage'] === true || process.env.ATS_GET_NOTRIAGE;

  let newTags = null;
  let next = '';
  let goal = '';
  let summary = '';
  if (!skip && (!hasTriage || norm.changed)) {
    if (claimGetTriageBudget()) {
      const r = runTriageEmit({ id: fullId, projectId: fullProj, title: task.title, content: norm.content });
      if (r) { newTags = r.tags; next = r.next; goal = r.goal; summary = r.summary; }
    } else {
      process.stderr.write(`[ats] get-triage daily cap (${GET_TRIAGE_MAX_PER_DAY}) reached — structure-only this read; triage deferred to the batch cron.\n`);
    }
  }
  const created = task.createdTime || '';
  const finalBody = (next || goal || summary)
    ? normalizeTaskBody(norm.content, { next, goal, created, summary }).content
    : norm.content;
  const bodyChanged = finalBody.trim() !== (task.content || '').trim();
  if (!bodyChanged && !newTags) return task; // already conforming + tagged → no write

  const patch = { content: finalBody };
  if (newTags) patch.tags = [...curTags.filter((x) => !TRIAGE_TAG.test(x)), ...newTags];
  const res = await writeTaskPatch(adapter, t, proj, id, patch);
  auditCliWrite('task.updated', res, { projectId: proj, taskId: id }, { fields: Object.keys(patch), via: 'get-format' }, false, snapshotTask(task));
  return res.task || res;
}

// `ats fmt [--next "..."]` — pure stdin→stdout Goal+Log normalizer (no adapter,
// no network). Lets other tools (e.g. beads-triage.py) reuse the one normalizer.
function handleFmt() {
  let body;
  try { body = fs.readFileSync(0, 'utf8'); } catch { body = ''; }
  const { content } = normalizeTaskBody(body, {
    next: args.options.next || '', goal: args.options.goal || '',
    created: args.options.created || '', summary: args.options.summary || '',
  });
  process.stdout.write(content);
}

// Stale-while-revalidate for the corpus cache: a read past the TTL answers from
// the stale copy and a detached `ats cache sync` refreshes it for the next
// call. `--fresh` blocks on the refresh instead.
function spawnCacheRefresh() {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'cache', 'sync'], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
}

function corpusFreshness() {
  const fresh = args.options.fresh === true || args.options['no-cache'] === true;
  return { cache: !fresh, staleOk: !fresh, revalidate: fresh ? false : spawnCacheRefresh };
}

async function handleTasks() {
  const limit = args.options.limit === undefined ? 5 : Number(args.options.limit);
  if (!Number.isSafeInteger(limit) || limit < 1) throw usageError('--limit must be a positive safe integer.');
  const adapter = await loadAdapter();
  const t = adapter.__ext?.tasks; // optional: rich adapters (TickTick) provide it
  switch (args.subcommand) {
    case 'list':
      if (!args.positional[0]) { throw usageError('Usage: ats tasks list PROJECT_ID'); }
      return t?.list ? await t.list(args.positional[0]) : await adapter.listTasksInProject(args.positional[0]);
    case 'get': {
      if (!args.positional[0] || !args.positional[1]) { throw usageError('Usage: ats tasks get PROJECT_ID TASK_ID'); }
      const [gp, gid] = args.positional;
      // --live bypasses the local cache. A gate decided on a cached read is not
      // a gate; the cache stays the default for retrieval.
      const live = args.options.live === true;
      const got = await readTask(adapter, t, gp, gid, live ? { live: true } : undefined);
      if (args.options['no-format'] === true || process.env.ATS_GET_NOFORMAT) return withContentHash(got);
      return withContentHash(await formatTriageOnGet(t, adapter, gp, gid, got));
    }
    case 'normalize': {
      // Structure-only backfill (no triage/LLM): lift Goal, ensure Log, preserve Notes.
      if (!args.positional[0] || !args.positional[1]) { throw usageError('Usage: ats tasks normalize PROJECT_ID TASK_ID'); }
      const [np, nid] = args.positional;
      const task = await readTask(adapter, t, np, nid);
      const ntask = task?.task || task;
      if (formatSkipped(ntask?.fullProjectId || ntask?.projectId || np)) {
        return { task: { projectId: np, taskId: nid }, changed: false, skipped: 'format-skip' };
      }
      const norm = normalizeTaskBody(task.content || '');
      if (!norm.changed) return { task: { projectId: np, taskId: nid }, changed: false };
      const res = t?.update
        ? await t.update(np, nid, { content: norm.content })
        : await adapter.updateTask(np, nid, { content: norm.content });
      auditCliWrite('task.updated', res, { projectId: np, taskId: nid }, { fields: ['content'], via: 'normalize' }, false, snapshotTask(task?.task || task));
      return res.task || res;
    }
    case 'create': {
      const input = args.options.input
        ? readStructuredInput(args.options.input, {
          allowed: ['title', 'projectId', 'content', 'dueDate', 'priority', 'tags', 'reminder', 'parentId', 'repeat'],
        })
        : {};
      let projectId = args.options.project || input.projectId || '';
      let title = args.positional[0] || input.title;
      if (args.positional.length >= 2) { projectId = args.positional[0]; title = args.positional[1]; }
      let opts = {
        content: args.options.content ?? input.content,
        dueDate: args.options.due ?? input.dueDate,
        priority: args.options.priority ?? input.priority,
        tags: args.options.tags ?? input.tags,
        reminder: args.options.reminder ?? input.reminder,
        parentId: args.options.parent ?? input.parentId,
      };
      setOptionalTaskField(adapter, opts, 'repeat', args.options.repeat ?? input.repeat);
      if (!title && process.stdin.isTTY && adapter.__ext?.interactive?.promptTaskCreate) {
        const input = await adapter.__ext.interactive.promptTaskCreate({ projectId, title, ...opts });
        projectId = input.projectId || '';
        title = input.title;
        opts = {
          content: input.content,
          dueDate: input.dueDate,
          priority: input.priority,
          tags: input.tags,
          reminder: input.reminder,
        };
      } else if (!title) {
        console.error('Usage: ats tasks create TITLE [options]');
        console.error('       ats tasks create PROJECT_ID TITLE [options]');
        console.error('Run without arguments for interactive mode.');
        process.exit(1);
      }
      // Conform any body that's written (deterministic, no LLM). Bare quick-captures
      // (no --content) stay clean; they get the Goal+Log skeleton on first `get`.
      // format-skip.txt projects keep the body verbatim (id-based match — a project
      // passed by NAME is not recognized by the skip). --raw is the per-call form:
      // a body rendered deterministically by a tool must survive byte-for-byte.
      if (opts.content && !formatSkipped(projectId) && args.options.raw !== true) {
        opts.content = conformBody(opts.content);
      }
      if (args.options['dry-run'] === true) {
        return {
          dryRun: true,
          operation: 'create',
          input: { projectId: projectId || null, title, ...opts },
          preconditions: {
            ifAbsent: args.options['if-absent'] === true,
            idempotencyKey: typeof args.options['idempotency-key'] === 'string' ? args.options['idempotency-key'] : null,
          },
        };
      }
      // Idempotent creates: a key that already produced something returns it;
      // --if-absent returns the active task that already carries this title.
      const idemKey = typeof args.options['idempotency-key'] === 'string' ? args.options['idempotency-key'] : undefined;
      const binding = stableDigest({ scope: process.env.ATS_CORPUS_SCOPE, request: { projectId, title, opts, ifAbsent: args.options['if-absent'] === true } });
      const claim = idemKey === undefined ? null : claimIdempotencyKey(idemKey,
        { projectId, title, opts, ifAbsent: args.options['if-absent'] === true },
        { configDir: atsConfigDir(), scope: process.env.ATS_CORPUS_SCOPE });
      if (claim?.replayed) return await idempotentReplay(idemKey, claim.entry, adapter, t);
      const idemOptions = { configDir: atsConfigDir(), ...(claim ? { token: claim.entry.token } : {}) };
      try {
        if (args.options['if-absent'] === true) {
          const existing = await activeTaskWithTitle(adapter, t, projectId, title);
          if (existing) {
            if (idemKey !== undefined) recordIdempotencyKey(idemKey, taskRef(existing, projectId), idemOptions);
            return {
              created: false,
              existing: true,
              reason: 'if-absent: an active task with this title already exists',
              task: existing,
            };
          }
        }
        // Creates have no target metadata to consult; they stage only under the
        // global ATS_REVIEW_ALL=1 gate.
        const createGate = reviewGate('task.created', null, { projectId, title, opts, ...(idemKey !== undefined ? { idempotencyKey: idemKey, idempotencyDigest: binding, idempotencyScope: process.env.ATS_CORPUS_SCOPE } : {}) });
        if (createGate) {
          if (idemKey !== undefined) recordIdempotencyKey(idemKey, { reviewId: createGate.reviewId, projectId }, idemOptions);
          return createGate;
        }
        const result = t?.create
          ? await t.create(projectId, title, opts)
          : await adapter.createTask({
            title,
            projectId: projectId || undefined,
            content: opts.content,
            dueDate: opts.dueDate,
            tags: tagsToArray(opts.tags),
            ...(opts.repeat !== undefined ? { repeat: opts.repeat } : {}),
          });
        const action = auditCliWrite('task.created', result, { projectId }, { title, ...(idemKey !== undefined ? { idempotencyKey: idemKey, idempotencyDigest: binding, idempotencyScope: process.env.ATS_CORPUS_SCOPE } : {}) });
        if (idemKey !== undefined) recordIdempotencyKey(idemKey, taskRef(result, projectId), idemOptions);
        const relevance = adapter.__ext?.relevance;
        if (relevance?.isEnabled?.({
          relevance: !!args.options.relevance,
          noRelevance: args.options['no-relevance'] === true,
        })) {
          try {
            const block = await relevance.buildEnrichInstruction({
              taskId: result.task?.fullId || result.task?.id,
              projectId: result.task?.fullProjectId || result.task?.projectId || projectId,
              title: result.task?.title || title,
              content: opts.content || '',
              wikiProject: wikiProject(),
            });
            if (block) result._relevanceInstruction = block;
          } catch (err) {
            console.error(`Warning: relevance enrichment failed: ${err.message}`);
          }
        }
        return attachMutationReceipt(result, mutationReceipt({
          operation: 'create',
          action,
          requested: { projectId: projectId || null, title, ...opts },
          observed: snapshotTask(result),
          verified: taskValue(result).title === title,
          target: taskRefFromResult(result, { projectId }),
        }));
      } catch (error) {
        if (claim) { try { markIdempotencyUncertain(idemKey, idemOptions); } catch {} }
        throw error;
      }
    }
    case 'update': {
      const input = args.options.input
        ? readStructuredInput(args.options.input, {
          allowed: ['projectId', 'taskId', 'title', 'content', 'append', 'prepend', 'dueDate', 'priority', 'tags', 'reminder', 'repeat'],
        })
        : {};
      const up = args.positional[0] || input.projectId;
      const uid = args.positional[1] || input.taskId;
      if (!up || !uid) { throw usageError('Usage: ats tasks update PROJECT_ID TASK_ID [opts]'); }
      // Body modes: --content replaces, --append/--prepend add to what is there.
      const bodyValues = {
        content: args.options.content ?? input.content,
        append: args.options.append ?? input.append,
        prepend: args.options.prepend ?? input.prepend,
      };
      const bodyModes = ['content', 'append', 'prepend'].filter((k) => bodyValues[k] !== undefined && bodyValues[k] !== true);
      if (bodyModes.length > 1) { console.error('Use one of --content, --append, --prepend.'); process.exit(1); }
      const bodyMode = bodyModes[0];
      const ifMatch = args.options['if-match'];
      const patch = {
        title: args.options.title ?? input.title,
        content: bodyValues.content,
        dueDate: args.options.due ?? input.dueDate,
        priority: args.options.priority ?? input.priority,
        tags: args.options.tags ?? input.tags,
        reminder: args.options.reminder ?? input.reminder,
      };
      setOptionalTaskField(adapter, patch, 'repeat', args.options.repeat ?? input.repeat);
      const claimOps = ['claim', 'renew', 'release'].filter((op) => args.options[op] === true);
      if (claimOps.length > 1) throw usageError('Use one of --claim, --renew, --release.');
      if (claimOps.length === 1 && typeof t?.claim === 'function'
        && (claimOps[0] !== 'claim' || args.options.lease !== undefined || args.options.generation !== undefined)) {
        throw usageError('This adapter claims natively; --renew, --release, --lease and --generation apply to adapters without a native claim.');
      }
      if (claimOps.length === 1 && typeof t?.claim !== 'function') {
        if (Object.values(patch).some((value) => value !== undefined) || bodyMode) throw usageError('Claim separately from field updates.');
        return portableClaimWrite(adapter, t, claimOps[0], up, uid);
      }
      if (args.options.claim === true) {
        if (typeof t?.claim !== 'function') needsTaskExt('claim', 'update --claim');
        const actor = args.options.agent || process.env.ATS_AGENT_ID;
        if (typeof actor !== 'string' || !actor.trim()) throw new Error('--claim requires --agent NAME or ATS_AGENT_ID.');
        if (Object.values(patch).some((value) => value !== undefined)) throw new Error('Claim separately from field updates.');
        patch.claim = true;
        patch.actor = actor.trim();
      }
      // Before-image: snapshot the current task so `ats undo` can restore it after a bad write.
      let before;
      let current = null;
      try {
        current = await readTask(adapter, t, up, uid, { live: true });
        before = snapshotTask(current?.task || current);
      } catch { before = undefined; }
      const currentTask = current?.task || current;
      const needsBody = ifMatch !== undefined || bodyMode === 'append' || bodyMode === 'prepend';
      if (needsBody && !currentTask) {
        throw new Error(`Cannot read ${up}/${uid} — --append, --prepend and --if-match need the current body.`);
      }
      // Compare-and-swap: the write only lands on the body the caller read.
      if (ifMatch !== undefined) {
        const actual = contentHash(currentTask.content || '');
        if (String(ifMatch) !== actual) {
          throw withExitCode(new Error(
            `Precondition failed: ${up}/${uid} changed since it was read (content hash ${actual}, expected ${ifMatch}). ` +
            `Re-read it and retry with --if-match ${actual}.`
          ), 3);
        }
      }
      if (bodyMode === 'append' || bodyMode === 'prepend') {
        const base = String(currentTask.content || '').replace(/\s+$/, '');
        const add = String(bodyValues[bodyMode]);
        patch.content = !base ? add : bodyMode === 'append' ? `${base}\n\n${add}` : `${add}\n\n${base}`;
      }
      // Normalize the body whenever content is being written (no extra fetch when it isn't).
      // format-skip.txt projects keep the body verbatim (id-based match).
      // --raw is the per-call form of format-skip: a body rendered
      // deterministically by a tool must survive the write byte-for-byte.
      if (patch.content !== undefined && !formatSkipped(up) && args.options.raw !== true) {
        patch.content = conformBody(patch.content);
      }
      if (args.options['dry-run'] === true) {
        return {
          dryRun: true,
          operation: 'update',
          target: { projectId: up, taskId: uid },
          before,
          patch: Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
          preconditions: { ifMatch: ifMatch === undefined ? null : String(ifMatch) },
        };
      }
      const gate = reviewGate('task.updated', current, {
        projectId: up,
        taskId: uid,
        patch,
        ...(ifMatch !== undefined ? { ifMatch: String(ifMatch) } : {}),
      });
      if (gate) return gate;
      const result = await writeTaskPatch(adapter, t, up, uid, patch, args.options.live === true ? { live: true } : undefined);
      const action = auditCliWrite(patch.claim === true ? 'task.claimed' : 'task.updated', result, { projectId: up, taskId: uid }, {
        fields: Object.keys(patch).filter((key) => patch[key] !== undefined),
        ...(bodyMode && bodyMode !== 'content' ? { mode: bodyMode } : {}),
        ...(ifMatch !== undefined ? { ifMatch: String(ifMatch) } : {}),
      }, false, patch.claim === true ? undefined : before);
      return attachMutationReceipt(withContentHash(result), mutationReceipt({
        operation: 'update',
        action,
        requested: Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
        observed: snapshotTask(result),
        verified: patchVerified(result, patch),
        target: { projectId: up, taskId: uid },
      }));
    }
    case 'complete':
      return terminalTaskWrite(args, adapter, t, { operation: 'complete', event: 'task.completed', method: 'complete', advanced: true, observeResult: true });
    case 'delete':
      return terminalTaskWrite(args, adapter, t, { operation: 'delete', event: 'task.deleted', method: 'remove', advanced: false, observeResult: false });
    case 'ready': {
      // A backend with its own dependency engine answers natively; every other
      // adapter (or --links) computes ready work from the ATS links in task bodies.
      const portable = typeof t?.ready !== 'function' || args.options.links === true;
      if (!portable) {
        if (args.options.claim === true) throw usageError('This adapter computes ready work natively; claim with: ats tasks update PROJECT_ID TASK_ID --claim --agent NAME');
        return await t.ready({ limit, projectId: args.options.project });
      }
      const agent = args.options.agent || process.env.ATS_AGENT_ID;
      if (args.options.claim === true) {
        if (!agent) throw usageError('ats tasks ready --claim needs --agent NAME or ATS_AGENT_ID.');
        const result = await claimNextReady(adapter, { agent, leaseMs: parseLease(args.options.lease), projectId: args.options.project });
        if (result.claim && result.action !== 'retained') {
          auditCliWrite('task.claimed', result.task, result.task, { portable: true, generation: result.claim.generation, ...(result.claim.expiresAt ? { expiresAt: result.claim.expiresAt } : {}) });
        }
        return result;
      }
      const work = await readyWork(adapter, { projectId: args.options.project, agent, includeClaimed: args.options['include-claimed'] === true });
      const shown = args.options.limit !== undefined ? work.ready.slice(0, limit) : work.ready;
      const { held, ...rest } = work;
      return { ...rest, ready: shown, heldCount: held.length, ...(args.options.held === true ? { held } : {}) };
    }
    case 'find': {
      if (!args.positional[0]) { throw usageError('Usage: ats tasks find QUERY'); }
      const opts = {
        limit,
        budgetMs: parseInt(args.options['budget-ms']) || 3000,
        explain: !!args.options.explain,
        rerank: !!args.options.rerank,
        rerankDepth: parseInt(args.options['rerank-depth']) || undefined,
        includeCompleted: !!args.options['include-completed'],
        // --project <id|name> or --projects a,b binds retrieval to those projects.
        project: args.options.projects !== undefined ? tagsToArray(args.options.projects) : args.options.project,
        // --min-sources N keeps only results that N branches agree on.
        minSources: parseInt(args.options['min-sources']) || undefined,
        ...corpusFreshness(),
      };
      // Rich adapters bring their own embedder-backed find; generic adapters get
      // core's storage-agnostic keyword + native + RRF fan-out over the contract.
      return t?.find ? await t.find(args.positional[0], opts) : await coreFind(args.positional[0], { adapter, ...opts, log: logUsage });
    }
    case 'similar':
      if (!args.positional[0]) { throw usageError('Usage: ats tasks similar TASK_ID'); }
      return t?.findSimilar
        ? await t.findSimilar(args.positional[0], { limit })
        : await coreSimilar(args.positional[0], { adapter, limit, log: logUsage });
    case 'hybrid':
      if (!args.positional[0]) { throw usageError('Usage: ats tasks hybrid QUERY'); }
      if (t?.hybridSearch) {
        return await t.hybridSearch(args.positional[0], { limit, priority: args.options.priority });
      }
      if (typeof adapter.embeddings !== 'function') {
        return needsTaskExt('hybridSearch or embeddings', 'hybrid');
      }
      return {
        ...(await coreFind(args.positional[0], {
          adapter,
          limit,
          includeKeyword: false,
          includeNative: false,
          ...corpusFreshness(),
          log: logUsage,
        })),
        mode: 'hybrid',
      };
    case 'semantic':
      if (!args.positional[0]) { throw usageError('Usage: ats tasks semantic QUERY'); }
      return t?.semanticSearch ? await t.semanticSearch(args.positional[0], { limit, priority: args.options.priority }) : needsTaskExt('semanticSearch', 'semantic');
    case 'search': {
      const query = args.positional[0] || '';
      const tags = tagsToArray(args.options.tags);
      if (!query && !tags && !args.options.priority) {
        throw usageError('Usage: ats tasks search [QUERY] [--tags TAGS] [--priority LEVEL]');
      }
      if (!t?.search) return needsTaskExt('search', 'search');
      const found = await t.search(query, { tags, priority: args.options.priority });
      // An empty keyword match answers with the nearest items from the fused find.
      if (query && found && typeof found === 'object' && !Array.isArray(found) && found.count === 0 && !(found.tasks || []).length) {
        const suggestions = await suggestNearest(adapter, t, query);
        const { hint } = emptyWithSuggestions('tasks', 'task', query, suggestions);
        return { ...found, suggestions, hint };
      }
      return found;
    }
    case 'due':
      return t?.due ? await t.due(parseInt(args.positional[0]) || 7, { folder: args.options.folder }) : needsTaskExt('due', 'due');
    case 'priority':
      return t?.priority ? await t.priority() : needsTaskExt('priority', 'priority');
    case 'completed': {
      const projectIds = tagsToArray(args.options.projects);
      let startDate = args.options.from;
      if (!startDate && args.positional[0] !== undefined) {
        const days = Number(args.positional[0]);
        if (!Number.isInteger(days) || days < 1) throw new Error('tasks completed DAYS must be a positive integer.');
        startDate = tickTickTimestamp(new Date(Date.now() - days * 86400000));
      }
      return t?.listCompleted ? await t.listCompleted({
        projectIds,
        folder: args.options.folder,
        startDate,
        endDate: args.options.to,
      }) : needsTaskExt('listCompleted', 'completed');
    }
    case 'vector-sync': {
      const opts = { forceFull: !!args.options.full, maxEmbeddings: parseInt(args.options.max) || 200 };
      if (args.options.all) {
        // Drain mode: loop rounds of the per-run embedding cap until the
        // backfill is exhausted, instead of leaving the tail to manual reruns.
        return t?.vectorSyncDrain ? await t.vectorSyncDrain(opts) : needsTaskExt('vectorSyncDrain', 'vector-sync');
      }
      return t?.vectorSync ? await t.vectorSync(opts) : needsTaskExt('vectorSync', 'vector-sync');
    }
    case 'vector-status':
      return t?.vectorStatus ? await t.vectorStatus() : needsTaskExt('vectorStatus', 'vector-status');
    default:
      helpOrUnknown();
  }
}

async function handleIntent() {
  const adapter = await loadAdapter();
  const [projectId, taskId] = args.positional;
  if (!projectId || !taskId || !['get', 'set'].includes(args.subcommand)) {
    console.log(getAgentLayerHelp('intent'));
    return;
  }
  if (args.subcommand === 'get') {
    const task = await adapter.getTask(projectId, taskId);
    return { task: { projectId: task.projectId, taskId: task.id, title: task.title }, intent: parseTaskMetadata(task.content).intent };
  }
  const patch = {};
  if (args.options.outcome !== undefined) patch.outcome = args.options.outcome;
  if (args.options.why !== undefined) patch.why = args.options.why;
  if (args.options['done-when'] !== undefined) patch.doneWhen = tagsToArray(args.options['done-when']) || [];
  if (args.options.authority !== undefined) patch.authority = tagsToArray(args.options.authority) || [];
  if (args.options.constraints !== undefined) patch.constraints = tagsToArray(args.options.constraints) || [];
  if (args.options['approval-required'] !== undefined) patch.approvalRequired = booleanOption(args.options['approval-required'], 'approval-required');
  const result = await setTaskIntent(adapter, projectId, taskId, patch);
  auditCliWrite('task.intent.updated', result, { projectId, taskId }, { fields: Object.keys(patch) });
  return result;
}

async function handlePromote() {
  const sourceProjectId = args.subcommand;
  const [sourceTaskId, targetProjectId] = args.positional;
  if (!sourceProjectId || !sourceTaskId || !targetProjectId || !args.options.outcome || args.options['done-when'] === undefined) {
    console.log(getAgentLayerHelp('promote'));
    return;
  }
  const parentProjectId = args.options['parent-project'];
  const parentTaskId = args.options['parent-task'];
  if (Boolean(parentProjectId) !== Boolean(parentTaskId)) throw new Error('--parent-project and --parent-task must be provided together.');
  const adapter = await loadAdapter();
  const result = await promoteExploration(adapter, { projectId: sourceProjectId, taskId: sourceTaskId }, {
    projectId: targetProjectId,
    title: args.options.title,
    content: args.options.content,
    kind: args.options.kind,
    outcome: args.options.outcome,
    why: args.options.why,
    doneWhen: tagsToArray(args.options['done-when']) || [],
    authority: tagsToArray(args.options.authority) || [],
    constraints: tagsToArray(args.options.constraints) || [],
    approvalRequired: booleanOption(args.options['approval-required'], 'approval-required') ?? false,
    ...(parentProjectId ? { parent: { projectId: parentProjectId, taskId: parentTaskId } } : {}),
    ...(args.options.tags === undefined ? {} : { tags: tagsToArray(args.options.tags) || [] }),
    ...(args.options.due === undefined ? {} : { dueDate: args.options.due }),
    ...(args.options.priority === undefined ? {} : { priority: args.options.priority }),
  });
  auditCliWrite('task.promoted', result, { projectId: result.task.projectId, taskId: result.task.id }, {
    source: result.source,
    kind: result.metadata.hierarchy.kind,
  });
  return result;
}

async function handleHierarchy() {
  const [projectId, taskId] = args.positional;
  if (!projectId || !taskId || !['get', 'set', 'evaluate'].includes(args.subcommand)) {
    console.log(getAgentLayerHelp('hierarchy'));
    return;
  }
  const adapter = await loadAdapter();
  if (args.subcommand === 'evaluate') {
    return evaluateTaskHierarchy(adapter, { projectId, taskId }, {
      maxDepth: args.options['max-depth'] === undefined ? 12 : Number(args.options['max-depth']),
    });
  }
  if (args.subcommand === 'get') {
    const task = await adapter.getTask(projectId, taskId);
    const metadata = taskMetadataForRead(task);
    return {
      task: { projectId: task.projectId, taskId: task.id, title: task.title },
      hierarchy: metadata.hierarchy,
      parent: metadata.links.find((link) => link.type === 'parent') || null,
    };
  }
  const parentProjectId = args.options['parent-project'];
  const parentTaskId = args.options['parent-task'];
  if (args.options['clear-parent'] && (parentProjectId || parentTaskId)) throw new Error('--clear-parent cannot be combined with parent options.');
  if (Boolean(parentProjectId) !== Boolean(parentTaskId)) throw new Error('--parent-project and --parent-task must be provided together.');
  const patch = {};
  if (args.options.kind !== undefined) patch.kind = args.options.kind;
  if (args.options['clear-parent']) patch.parent = null;
  else if (parentProjectId) patch.parent = { projectId: parentProjectId, taskId: parentTaskId };
  if (Object.keys(patch).length === 0) throw new Error('Hierarchy set requires --kind, parent options, or --clear-parent.');
  if (patch.parent) await assertNoDependencyCycle(adapter, { projectId, taskId }, patch.parent, 'parent');
  const result = await setTaskHierarchy(adapter, projectId, taskId, patch);
  auditCliWrite('task.hierarchy.updated', result, { projectId, taskId }, { fields: Object.keys(patch) });
  return result;
}

async function handleLifecycle() {
  const adapter = await loadAdapter();
  const [projectId, taskId] = args.positional;
  if (!projectId || !taskId || !['get', 'set'].includes(args.subcommand)) {
    console.log(getAgentLayerHelp('lifecycle'));
    return;
  }
  if (args.subcommand === 'get') {
    const task = await adapter.getTask(projectId, taskId);
    const graph = await buildTaskGraph(adapter, { projectId, taskId }, { depth: 0 });
    return {
      task: { projectId: task.projectId, taskId: task.id, title: task.title },
      lifecycle: graph.nodes.find((node) => node.key === `${projectId}/${taskId}`)?.lifecycle || evaluateLifecycle(parseTaskMetadata(task.content)),
    };
  }
  const patch = {};
  if (args.options.status !== undefined) patch.status = args.options.status;
  if (args.options['valid-from'] !== undefined) patch.validFrom = args.options['valid-from'];
  if (args.options['valid-until'] !== undefined) patch.validUntil = args.options['valid-until'];
  const result = await setTaskLifecycle(adapter, projectId, taskId, patch);
  auditCliWrite('task.lifecycle.updated', result, { projectId, taskId }, { fields: Object.keys(patch) });
  return { ...result, evaluation: evaluateLifecycle(result.metadata) };
}

async function nativeDependencyWrite(adapter, operation, source, target, type, { reviewed = false } = {}) {
  if (type !== 'depends-on') throw new Error('--native currently supports --type depends-on only.');
  if (source.projectId !== target.projectId) throw new Error('Native dependencies require the same project.');
  const method = operation === 'add' ? 'addDependency' : 'removeDependency';
  const write = adapter.__ext?.links?.[method];
  if (typeof write !== 'function') throw new Error('The active adapter does not support native dependency writes.');
  const current = await adapter.getTask(source.projectId, source.taskId);
  const blocker = await adapter.getTask(target.projectId, target.taskId);
  source = { projectId: current.projectId, taskId: current.id };
  target = { projectId: blocker.projectId, taskId: blocker.id };
  if (source.taskId === target.taskId) throw new Error('A task cannot depend on itself.');
  const exists = (current.links || []).some((link) => link.type === 'depends-on' && link.taskId === target.taskId && link.projectId === target.projectId);
  const explain = { source, target, type, native: true, wouldChange: operation === 'add' ? !exists : exists };
  if (!reviewed && args.options['dry-run'] === true) return { dryRun: true, operation: `link.${operation}`, explain };
  const actionName = `task.native-link.${operation === 'add' ? 'added' : 'removed'}`;
  if (!reviewed) {
    const gate = reviewGate(actionName, current, { projectId: source.projectId, taskId: source.taskId, source, target, type });
    if (gate) return gate;
  }
  const result = await write(source, target);
  const action = auditCliWrite(actionName, result, source, { target, type, native: true });
  return { ...result, receipt: mutationReceipt({ operation: `link.${operation}`, action, requested: explain, observed: result.links, verified: true, target: source }), ...(args.options.explain ? { explain } : {}) };
}

// `link add` and `link remove` share one write path: usage check, optional native
// dependency write, dry-run/explain, the core link write, audit and receipt.
async function explicitLinkWrite(adapter, operation) {
  const [sourceProjectId, sourceTaskId, targetProjectId, targetTaskId] = args.positional;
  if (!sourceProjectId || !sourceTaskId || !targetProjectId || !targetTaskId || !args.options.type) {
    throw usageError(`Usage: ats link ${operation} SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK --type TYPE`);
  }
  const sourceRef = () => ({ projectId: sourceProjectId, taskId: sourceTaskId });
  const targetRef = () => ({ projectId: targetProjectId, taskId: targetTaskId });
  if (args.options.native === true) {
    if (args.options['allow-missing'] === true) throw new Error('Native dependencies require an existing target.');
    return nativeDependencyWrite(adapter, operation, sourceRef(), targetRef(), args.options.type);
  }
  const adding = operation === 'add';
  if (adding) await assertNoDependencyCycle(adapter, sourceRef(), targetRef(), args.options.type);
  const current = await listTaskLinks(adapter, sourceProjectId, sourceTaskId);
  const exists = current.links.some((link) => link.type === args.options.type && link.projectId === targetProjectId && link.taskId === targetTaskId);
  const explain = {
    reason: 'explicit stable source and target ids supplied by the caller',
    source: sourceRef(),
    target: targetRef(),
    type: args.options.type,
    wouldChange: adding ? !exists : exists,
  };
  if (args.options['dry-run'] === true) return { dryRun: true, operation: `link.${operation}`, explain };
  const result = adding
    ? await addTaskLink(adapter, sourceRef(), targetRef(), args.options.type, { allowMissing: args.options['allow-missing'] === true, title: args.options.title })
    : await removeTaskLink(adapter, sourceRef(), targetRef(), args.options.type);
  const details = { type: args.options.type, target: targetRef(), ...(adding ? {} : { removed: result.removed }) };
  const action = auditCliWrite(adding ? 'task.link.added' : 'task.link.removed', result, sourceRef(), details);
  const verified = adding ? true : result.removed === exists;
  return { ...result, receipt: mutationReceipt({ operation: `link.${operation}`, action, requested: explain, observed: result.metadata?.links, verified, target: explain.source }), ...(args.options.explain ? { explain } : {}) };
}

async function handleLink() {
  const adapter = await loadAdapter();
  if (args.subcommand === 'add' || args.subcommand === 'remove') return explicitLinkWrite(adapter, args.subcommand);
  if (args.subcommand === 'resolve') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId) { throw usageError('Usage: ats link resolve PROJECT_ID TASK_ID'); }
    const result = await resolveTaskLinks(adapter, { projectId, taskId });
    if (result.changed) auditCliWrite('task.links.resolved', result, { projectId, taskId }, { resolved: result.resolved.length });
    return result;
  }
  if (args.subcommand === 'list') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId) { throw usageError('Usage: ats link list PROJECT_ID TASK_ID'); }
    const outgoing = await listTaskLinks(adapter, projectId, taskId);
    const graph = await buildTaskGraph(adapter, { projectId, taskId }, { depth: 1 });
    return { ...outgoing, edges: graph.edges };
  }
  console.log(getAgentLayerHelp('link'));
}

async function handleReference() {
  const adapter = await loadAdapter();
  if (args.subcommand === 'add') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId || !args.options.url) {
      throw usageError('Usage: ats reference add PROJECT_ID TASK_ID --url URL [--title TITLE] [--desc DESC]');
    }
    const result = await addTaskReference(adapter, { projectId, taskId }, {
      url: args.options.url,
      title: args.options.title,
      desc: args.options.desc,
    });
    auditCliWrite('task.reference.added', result, { projectId, taskId }, { url: args.options.url });
    return result;
  }
  if (args.subcommand === 'remove') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId || !args.options.url) {
      throw usageError('Usage: ats reference remove PROJECT_ID TASK_ID --url URL');
    }
    const result = await removeTaskReference(adapter, { projectId, taskId }, args.options.url);
    auditCliWrite('task.reference.removed', result, { projectId, taskId }, { url: args.options.url, removed: result.removed });
    return result;
  }
  if (args.subcommand === 'list') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId) { throw usageError('Usage: ats reference list PROJECT_ID TASK_ID'); }
    return listTaskReferences(adapter, projectId, taskId);
  }
  console.log(getAgentLayerHelp('reference'));
}

async function handleRelate() {
  // ats relate SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK [--type T] [--desc D]
  const sourceProjectId = args.subcommand;
  const [sourceTaskId, targetProjectId, targetTaskId] = args.positional;
  if (!sourceProjectId || !sourceTaskId || !targetProjectId || !targetTaskId) {
    throw usageError('Usage: ats relate SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK [--type TYPE] [--desc DESC]');
  }
  const adapter = await loadAdapter();
  const result = await relateTask(
    adapter,
    { projectId: sourceProjectId, taskId: sourceTaskId },
    { projectId: targetProjectId, taskId: targetTaskId },
    { type: args.options.type || 'related', desc: args.options.desc }
  );
  auditCliWrite('task.related', result, { projectId: sourceProjectId, taskId: sourceTaskId }, {
    routedTo: result.routedTo,
    target: { projectId: targetProjectId, taskId: targetTaskId },
  });
  return result;
}

async function handleGraph() {
  const projectId = args.subcommand;
  const taskId = args.positional[0];
  if (!projectId || !taskId) { throw usageError('Usage: ats graph PROJECT_ID TASK_ID [--depth N]'); }
  const adapter = await loadAdapter();
  return buildTaskGraph(adapter, { projectId, taskId }, {
    depth: Number.isFinite(Number(args.options.depth)) ? Number(args.options.depth) : 2,
    maxNodes: Number.isFinite(Number(args.options['max-nodes'])) ? Number(args.options['max-nodes']) : 500,
  });
}

/** The compact text, with what --require-complete needs to judge it. */
function compactContext(context, maxBytes) {
  const text = formatContextBrief(context, { maxBytes });
  return { __raw: text, completeness: context.completeness, truncated: text !== formatContextBrief(context) };
}

async function handleContext() {
  const projectId = args.subcommand;
  const taskId = args.positional[0];
  if (!projectId || !taskId) { throw usageError('Usage: ats context PROJECT_ID TASK_ID [--limit N] [--no-facts] [--facts-limit N] [--domain D] [--brief] [--max-bytes N]'); }
  const limit = args.options['max-bytes'];
  const maxBytes = limit === undefined ? undefined : /^[0-9]+$/.test(limit) ? Number(limit) : NaN;
  if (maxBytes !== undefined) {
    if (args.options.brief !== true) throw usageError('--max-bytes requires --brief.');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 64) throw usageError('--max-bytes must be an integer of at least 64, in plain digits.');
  }
  const adapter = await loadAdapter();
  const context = await contextForTask(adapter, { projectId, taskId }, { limit: parseInt(args.options.limit) || 8 });
  if (args.options['no-facts']) return args.options.brief === true ? compactContext(context, maxBytes) : context;
  // Two layers, one bundle: the ratified facts about this task ride along with
  // the linked and retrieved tasks — proposed from the task first, then the
  // best lexical matches on its title and intent.
  const query = [context.task?.title, context.intent?.outcome, context.intent?.why].filter(Boolean).join(' ');
  context.facts = factsForTask({
    projectId,
    taskId,
    query,
    domain: args.options.domain,
    limit: parseInt(args.options['facts-limit']) || 5,
  });
  return args.options.brief === true ? compactContext(context, maxBytes) : context;
}

async function handleLedger() {
  if (args.subcommand === 'record') {
    const [projectId, taskId] = args.positional;
    if (!projectId || !taskId || !args.options.action) {
      throw usageError('Usage: ats ledger record PROJECT_ID TASK_ID --action NAME [options]');
    }
    return recordAction({
      agent: cliAgentId(),
      actor: resolveActor(),
      action: args.options.action,
      task: { projectId, taskId },
      sources: tagsToArray(args.options.sources) || [],
      approvals: tagsToArray(args.options.approvals) || [],
      output: args.options.output,
      advanced: booleanOption(args.options.advanced, 'advanced') ?? false,
    });
  }
  if (args.subcommand === 'verify') {
    const report = verifyLedger({ expectHead: args.options['expect-head'] });
    if (!report.ok) {
      console.log(formatOutput(report, args.options.format));
      process.exit(2);
    }
    return report;
  }
  if (args.subcommand === 'list') {
    return listActions({
      projectId: args.options.project,
      taskId: args.options.task,
      agent: args.options.agent,
      actorKind: args.options['actor-kind'],
      session: args.options.session,
      action: args.options.action,
      advanced: booleanOption(args.options.advanced, 'advanced'),
      limit: parseInt(args.options.limit) || undefined,
    });
  }
  console.log(getAgentLayerHelp('ledger'));
}

// `ats undo [ACTION_ID] [--dry-run]` — reverse the last write (or a named one) using
// the before-image the ledger captured. Restores an update; deletes a created task.
async function handleUndo() {
  const id = args.subcommand || args.positional[0];
  const dryRun = args.options['dry-run'] === true || args.options.n === true;
  if (!dryRun) {
    // Peek so we can fail clearly BEFORE loading an adapter (which needs auth).
    const target = id
      ? listActions({}).find((e) => e.id === id)
      : mostRecentUndoable();
    if (!target) {
      console.error(id ? `No action ${id} in the ledger.` : 'Nothing to undo — no undoable write in the ledger.');
      process.exit(1);
    }
  }
  const adapter = dryRun ? {} : await loadAdapter();
  try {
    const res = await revertAction(adapter, id, { apply: !dryRun });
    if (dryRun) return { dryRun: true, ...res.plan };
    return { undone: res.plan.id, op: res.plan.op, action: res.plan.action, task: res.plan.task, result: res.result };
  } catch (err) {
    console.error(`Undo failed: ${err.message}`);
    process.exit(1);
  }
}

async function handleSecurity() {
  const adapter = await loadAdapter();
  const [projectId, taskId] = args.positional;
  if (!projectId || !taskId || !['get', 'set', 'check'].includes(args.subcommand)) {
    console.log(getAgentLayerHelp('security'));
    return;
  }
  if (args.subcommand === 'get') {
    const task = await adapter.getTask(projectId, taskId);
    return { task: { projectId: task.projectId, taskId: task.id, title: task.title }, security: parseTaskMetadata(task.content).security };
  }
  if (args.subcommand === 'set') {
    const patch = {};
    if (args.options.trust !== undefined) patch.contentTrust = args.options.trust;
    if (args.options['allow-actions'] !== undefined) patch.allowedActions = tagsToArray(args.options['allow-actions']) || [];
    if (args.options['allow-resources'] !== undefined) patch.allowedResources = tagsToArray(args.options['allow-resources']) || [];
    if (args.options['deny-resources'] !== undefined) patch.deniedResources = tagsToArray(args.options['deny-resources']) || [];
    if (args.options['approval-actions'] !== undefined) patch.approvalRequiredFor = tagsToArray(args.options['approval-actions']) || [];
    if (args.options.approvers !== undefined) patch.approvers = tagsToArray(args.options.approvers) || [];
    const result = await setTaskSecurity(adapter, projectId, taskId, patch);
    auditCliWrite('task.security.updated', result, { projectId, taskId }, { fields: Object.keys(patch) });
    return result;
  }
  if (!args.options.action || !args.options.resource || !args.options.reason) {
    throw usageError('Usage: ats security check PROJECT_ID TASK_ID --action ACTION --resource RESOURCE --reason REASON');
  }
  return checkTaskAccess(adapter, projectId, taskId, {
    agent: cliAgentId(),
    action: args.options.action,
    resource: args.options.resource,
    reason: args.options.reason,
    approvals: tagsToArray(args.options.approvals) || [],
  });
}

function eventOptions() {
  const dueWithinHours = args.options['due-within-hours'] === undefined
    ? undefined
    : Number(args.options['due-within-hours']);
  if (dueWithinHours !== undefined && (!Number.isFinite(dueWithinHours) || dueWithinHours < 0)) {
    throw new Error('--due-within-hours must be a non-negative number.');
  }
  return {
    statePath: args.options.state || taskEventStatePath(),
    spoolPath: args.options.spool || taskEventSpoolPath(),
    dueWithinHours,
  };
}

async function collectEventBatch(adapter, options) {
  return collectAndSpoolTaskEvents(adapter, {
    ...options,
    actions: listActions({ limit: 500 }),
  });
}

async function handleEvents() {
  const options = eventOptions();
  if (args.subcommand === 'status') {
    const checkpoint = readTaskEventCheckpoint(options);
    const spool = readTaskEventSpool(options);
    return {
      initialized: !!checkpoint,
      statePath: options.statePath,
      spoolPath: options.spoolPath,
      spoolInitialized: fs.existsSync(options.spoolPath),
      pendingCount: spool.pending.length,
      ...(checkpoint ? {
        cursor: checkpoint.cursor,
        generatedAt: checkpoint.generatedAt,
        dueWithinHours: checkpoint.dueWithinHours,
        taskCount: Object.keys(checkpoint.tasks).length,
      } : {}),
    };
  }
  if (args.subcommand === 'pending') {
    const limit = args.options.limit === undefined ? undefined : Number(args.options.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error('--limit must be a positive integer.');
    return listPendingTaskEvents({ ...options, limit });
  }
  if (args.subcommand === 'ack') {
    const pending = args.options.all ? listPendingTaskEvents(options) : null;
    const eventIds = pending ? pending.pending.map((item) => item.event.id) : args.positional;
    if (eventIds.length === 0 && args.options.all) {
      return { spoolPath: options.spoolPath, acknowledgedAt: null, acknowledged: [], unknown: [], pendingCount: 0 };
    }
    if (eventIds.length === 0) throw new Error('Usage: ats events ack EVENT_ID... | ats events ack --all');
    return acknowledgeTaskEvents(eventIds, options);
  }
  const adapter = await loadAdapter();
  if (args.subcommand === 'snapshot') return snapshotTaskEvents(adapter, options);
  if (args.subcommand === 'poll') return collectEventBatch(adapter, options);
  if (args.subcommand !== 'watch') {
    console.log(getEventsHelp());
    return;
  }
  if (args.options.once) return collectEventBatch(adapter, options);

  const interval = args.options.interval === undefined ? 30000 : Number(args.options.interval);
  if (!Number.isFinite(interval) || interval < 250) throw new Error('--interval must be at least 250 milliseconds.');
  while (true) {
    const result = await collectEventBatch(adapter, options);
    if (args.options.format === 'json') {
      for (const event of result.events) process.stdout.write(`${JSON.stringify(event)}\n`);
    } else if (result.events.length > 0) {
      console.log(formatOutput({ generatedAt: result.generatedAt, events: result.events }, 'text'));
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

async function handleNotes() {
  const adapter = await loadAdapter();
  const n = adapter.__ext?.notes;
  if (!n) {
    throw new Error(
      `'ats notes' needs the adapter's wiki/notes layer, which the active adapter doesn't provide. ` +
      `The Obsidian adapter and TickTick adapter expose it; generic adapters can still use 'ats find'.`
    );
  }
  switch (args.subcommand) {
    case 'find': {
      if (!args.positional[0]) { throw usageError('Usage: ats notes find QUERY'); }
      const notes = await n.find(args.positional[0], {
        project: args.options.project || wikiProject(),
        limit: parseInt(args.options.limit) || 10,
      });
      const empty = Array.isArray(notes) ? notes.length === 0 : notes?.count === 0;
      if (!empty) return notes;
      // An empty title match answers with the nearest items from the fused find.
      const suggestions = await suggestNearest(adapter, adapter.__ext?.tasks, args.positional[0]);
      return emptyWithSuggestions('notes', 'note title', args.positional[0], suggestions);
    }
    case 'get': {
      const ref = args.positional[0];
      if (!ref) { throw usageError('Usage: ats notes get ID_OR_TITLE [--extract raw|json|yaml]'); }
      const extract = args.options.extract;
      if (extract && !['raw', 'json', 'yaml'].includes(extract)) {
        console.error('--extract must be one of: raw, json, yaml');
        process.exit(1);
      }
      let result;
      try {
        result = await n.get(ref, {
          project: args.options.project || wikiProject(),
          extract,
          exact: !!args.options.exact,
        });
      } catch (err) {
        // A miss names the nearest items so the next call can be exact.
        if (/^No (note|exact-title|close) /.test(err?.message || '')) {
          err.message += nearestClause(await suggestNearest(adapter, adapter.__ext?.tasks, ref));
        }
        throw err;
      }
      return extract ? { __raw: result } : result;
    }
    case 'url': {
      const ref = args.positional[0];
      if (!ref) { throw usageError('Usage: ats notes url ID_OR_TITLE [--display "..."]'); }
      const link = await n.url(ref, {
        project: args.options.project || wikiProject(),
        display: args.options.display,
        exact: !!args.options.exact,
      });
      return { __raw: link };
    }
    case 'links':
      if (!args.positional[0] || !args.positional[1]) { throw usageError('Usage: ats notes links SRC_PROJECT SRC_TASK'); }
      return await n.links(args.positional[0], args.positional[1], { project: args.options.project || wikiProject() });
    default:
      helpOrUnknown();
  }
}

// `ats open <id-or-title>` — resolve a note/task and open it in the storage
// app/web, via the adapter's urlFor() deep link.
//   ats open "deployment runbook"   → fuzzy-resolve a note by title, then open
//   ats open <full-note-id>          → resolve within the notes project, open
//   ats open PROJECT_ID TASK_ID      → open an arbitrary task directly
//   --print  → print the URL only (don't launch)   --json → { url, ... }
// Resolution + launcher + output shaping live in ../open.js (unit-tested).
async function handleOpen() {
  const adapter = await loadAdapter();
  // parseArgs put the 1st token in subcommand; fold it back into the arg list.
  const argv = [args.subcommand, ...args.positional];
  const resolved = await resolveOpen({ adapter, argv, options: { ...args.options, project: args.options.project || wikiProject() } });
  const launchResult = shouldLaunch(args.options) ? await launchUrl(resolved.url) : null;
  return formatOpenResult(resolved, args.options, launchResult);
}

async function handleShortcut(verb) {
  // Top-level shortcuts: `ats find …` is sugar for `ats tasks find …`,
  // except `ats get/url/links` map to notes.
  // The parser put the original 2nd-arg into args.subcommand — promote it
  // into positional so the *real* subcommand handlers can pick it up.
  if (args.subcommand) args.positional.unshift(args.subcommand);
  args.subcommand = verb;
  if (['find', 'hybrid', 'similar', 'create', 'update'].includes(verb)) return handleTasks();
  if (['get', 'url', 'links'].includes(verb)) return handleNotes();
  return null;
}

main();
