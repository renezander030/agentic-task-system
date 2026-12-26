/**
 * TickTick CLI - Argument parsing and output formatting
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Parse command-line arguments
 * @param {string[]} args - process.argv.slice(2)
 * @returns {{ command: string, subcommand: string, positional: string[], options: object }}
 */
/** `-h`, `-v`, `--anything`: a token that reads as a flag rather than a value. */
function looksLikeFlag(token) {
  return /^--?[A-Za-z]/.test(token);
}

const BOOLEAN_OPTIONS = new Set([
  'help', 'version', 'json', 'explain', 'rerank', 'include-completed', 'fresh',
  'no-cache', 'no-format', 'no-triage', 'raw', 'print', 'exact', 'all', 'full',
  'force', 'write', 'dry-run', 'once', 'close', 'relevance', 'no-relevance',
  'no-facts', 'semantic', 'lexical', 'include-retracted', 'cypher', 'graphiti',
  'additive', 'clear-parent', 'allow-missing', 'live', 'require-complete',
  'if-absent', 'non-interactive', 'claim', 'native', 'n', 'network', 'propose-retract',
  'brief', 'held', 'include-claimed', 'links', 'renew', 'release',
]);
const VALUE_OPTIONS = new Set([
  'format', 'content', 'append', 'prepend', 'title', 'project', 'projects',
  'limit', 'max-bytes', 'budget-ms', 'timeout-ms', 'input', 'output', 'file', 'out', 'journal',
  'if-match', 'idempotency-key', 'due', 'priority', 'tags', 'reminder', 'repeat',
  'domain', 'source', 'subject', 'predicate', 'confidence', 'task', 'by', 'agent', 'actor-kind', 'session', 'note', 'require-source', 'expect-head', 'tier',
  'reason', 'url', 'type', 'desc', 'display', 'extract', 'folder', 'from', 'to',
  'days', 'since', 'state', 'spool', 'interval', 'due-within-hours', 'max',
  'threshold', 'max-corpus', 'rerank-depth', 'min-sources', 'facts-limit',
  'depth', 'max-depth', 'max-nodes', 'restore', 'dir', 'keep', 'dupes',
  'valid-at', 'learned-at', 'status', 'stale-days', 'as-of', 'acknowledge-rejected', 'supersedes', 'object', 'dialect', 'center', 'outcome', 'done-when', 'parent-project',
  'parent-task', 'approval-required', 'valid-from', 'valid-until', 'allow-actions',
  'allow-resources', 'deny-resources', 'approval-actions', 'lease', 'generation', 'types',
]);

export function parseArgs(args) {
  const result = {
    command: null,
    subcommand: null,
    positional: [],
    options: {
      format: 'text',
      help: false,
      version: false,
    },
  };

  let i = 0;
  let positionalOnly = false;
  while (i < args.length) {
    const arg = args[i];
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      i++;
      continue;
    }
    if (positionalOnly) {
      if (!result.command) result.command = arg;
      else if (!result.subcommand) result.subcommand = arg;
      else result.positional.push(arg);
    } else if (arg === '--help' || arg === '-h') {
      result.options.help = true;
    } else if (arg === '--version' || arg === '-v') {
      result.options.version = true;
    } else if (arg === '--json') {
      // Ergonomic shorthand for `--format json`. Makes every read command emit
      // machine-readable output for piping into jq / agents.
      result.options.format = 'json';
    } else if (arg.startsWith('--') && arg.includes('=')) {
      // `--key=value` binds the whole remainder, whatever it starts with.
      const eq = arg.indexOf('=');
      const key = arg.slice(2, eq);
      const value = arg.slice(eq + 1);
      if (BOOLEAN_OPTIONS.has(key)) {
        if (!['true', 'false'].includes(value)) throw new Error(`--${key} must be true or false.`);
        if (key === 'json') result.options.format = value === 'true' ? 'json' : 'text';
        else result.options[key] = value === 'true';
      } else result.options[key] = value;
    } else if (arg.startsWith('--') && BOOLEAN_OPTIONS.has(arg.slice(2))) {
      result.options[arg.slice(2)] = true;
    } else if (arg.startsWith('--') && VALUE_OPTIONS.has(arg.slice(2))) {
      if (args[i + 1] === undefined || args[i + 1] === '--' || looksLikeFlag(args[i + 1])) {
        throw new Error(`--${arg.slice(2)} requires a value (use --${arg.slice(2)}=VALUE for a flag-shaped value).`);
      }
      result.options[arg.slice(2)] = args[++i];
    } else if (arg.startsWith('--') && args[i + 1] !== undefined && args[i + 1] !== '--' && !looksLikeFlag(args[i + 1])) {
      // Generic option with value. A value may start with a dash when it is not
      // flag-shaped: a log bullet ("- 2026-09-05: shipped") or a negative number.
      const key = arg.slice(2);
      result.options[key] = args[++i];
    } else if (arg.startsWith('--')) {
      // Boolean flag
      const key = arg.slice(2);
      result.options[key] = true;
    } else if (!result.command) {
      result.command = arg;
    } else if (!result.subcommand) {
      result.subcommand = arg;
    } else {
      result.positional.push(arg);
    }

    i++;
  }

  return result;
}

/**
 * Format output based on format option
 * @param {any} data - Data to format
 * @param {string} format - 'json' or 'text'
 * @returns {string}
 */
export function formatOutput(data, format = 'json') {
  if (format === 'json') {
    return JSON.stringify(data, null, 2);
  }

  // Text format - simple table-like output
  if (Array.isArray(data)) {
    return formatArray(data);
  }

  if (typeof data === 'object' && data !== null) {
    return formatObject(data);
  }

  return String(data);
}

/**
 * Format array as text table
 */
function formatArray(arr) {
  if (arr.length === 0) {
    return '(no items)';
  }

  // Check if this is a task list or project list
  const first = arr[0];
  if (typeof first !== 'object' || first === null) {
    return arr.map((item, i) => `${i + 1}. ${item}`).join('\n');
  }

  // Format as table
  const lines = [];

  // Detect type and format accordingly
  if ('title' in first) {
    // Task list
    lines.push('ID       | Title                          | Due        | Pri    | Tags');
    lines.push('-'.repeat(80));
    for (const item of arr) {
      const id = (item.id || '').padEnd(8);
      const title = truncate(oneLine(item.title), 30).padEnd(30);
      const due = (item.dueDate ? item.dueDate.slice(0, 10) : '').padEnd(10);
      const pri = (item.priority || 'none').padEnd(6);
      const tags = oneLine((item.tags || []).join(', '));
      lines.push(`${id} | ${title} | ${due} | ${pri} | ${tags}`);
    }
  } else if ('name' in first) {
    // Project list
    lines.push('ID       | Name                           | Color');
    lines.push('-'.repeat(55));
    for (const item of arr) {
      const id = (item.id || '').padEnd(8);
      const name = truncate(item.name || '', 30).padEnd(30);
      const color = item.color || '';
      lines.push(`${id} | ${name} | ${color}`);
    }
  } else {
    // Generic object list
    for (const item of arr) {
      lines.push(formatObject(item));
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * Format object as key-value pairs
 */
function formatObject(obj) {
  const lines = [];

  // Handle nested task/project in result objects
  if (obj.task && typeof obj.task === 'object') {
    if (obj.success) lines.push('Success!');
    lines.push('');
    lines.push(formatTaskDetail(obj.task));
    return lines.join('\n');
  }

  if (obj.project && typeof obj.project === 'object') {
    if (obj.success) lines.push('Success!');
    lines.push('');
    lines.push(formatProjectDetail(obj.project));
    if (obj.tasks) {
      lines.push('');
      lines.push(`Tasks (${obj.taskCount}):`);
      lines.push(formatArray(obj.tasks));
    }
    return lines.join('\n');
  }

  // Handle parallel fan-out `find` results (RRF fusion w/ provenance + --explain)
  if (obj.mode === 'find' && Array.isArray(obj.tasks)) {
    return formatFindResults(obj);
  }

  // Handle semantic search results
  if (obj.tasks && Array.isArray(obj.tasks) && obj.mode) {
    lines.push(`Search: "${obj.query}" (${obj.mode})`);
    if (obj.reason) lines.push(`Fallback reason: ${obj.reason}`);
    lines.push(`Found: ${obj.count} tasks`);
    lines.push('');
    if (obj.mode === 'semantic' && obj.tasks.length > 0) {
      lines.push(formatScoredResults(obj.tasks));
    } else {
      lines.push(formatArray(obj.tasks));
    }
    return lines.join('\n');
  }

  // Handle similar tasks results
  if (obj.source && obj.similar) {
    lines.push(`Similar to: "${oneLine(obj.source.title)}" (${obj.source.id})`);
    lines.push(`Found: ${obj.similar.length} similar tasks`);
    lines.push('');
    if (obj.similar.length > 0) {
      lines.push(formatScoredResults(obj.similar));
    }
    return lines.join('\n');
  }

  // Handle search/due/priority results
  if (obj.tasks && Array.isArray(obj.tasks)) {
    if (obj.keyword !== undefined) lines.push(`Search: "${obj.keyword}"`);
    if (obj.days !== undefined) lines.push(`Due within: ${obj.days} days`);
    lines.push(`Found: ${obj.count} tasks`);
    lines.push('');
    lines.push(formatArray(obj.tasks));
    return lines.join('\n');
  }

  // Handle task detail
  if ('title' in obj && 'fullId' in obj) {
    return formatTaskDetail(obj);
  }

  // Handle auth status
  if ('authenticated' in obj) {
    return formatAuthStatus(obj);
  }

  // Generic key-value format
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) continue;
    if (key === 'fullId' || key === 'fullProjectId') continue; // Skip full IDs in text mode
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`${formatKey(key)}: ${value.join(', ')}`);
    } else if (typeof value === 'object') {
      lines.push(`${formatKey(key)}:`);
      lines.push(indent(formatObject(value), 2));
    } else {
      lines.push(`${formatKey(key)}: ${value}`);
    }
  }
  return lines.join('\n');
}

/**
 * Format a task detail view
 */
function formatTaskDetail(task) {
  const lines = [];
  lines.push(`Title: ${oneLine(task.title)}`);
  lines.push(`ID: ${task.id}${task.fullId ? ` (${task.fullId})` : ''}`);
  if (task.projectId) lines.push(`Project: ${task.projectId}`);
  if (task.content) lines.push(`Description: ${task.content}`);
  if (task.dueDate) lines.push(`Due: ${task.dueDate}`);
  lines.push(`Priority: ${task.priority || 'none'}`);
  if (task.tags?.length) lines.push(`Tags: ${task.tags.join(', ')}`);
  if (task.status) lines.push(`Status: ${task.status}`);
  if (task.createdTime) lines.push(`Created: ${task.createdTime}`);
  if (task.modifiedTime) lines.push(`Modified: ${task.modifiedTime}`);
  return lines.join('\n');
}

/**
 * Format a project detail view
 */
function formatProjectDetail(project) {
  const lines = [];
  lines.push(`Name: ${project.name}`);
  lines.push(`ID: ${project.id}${project.fullId ? ` (${project.fullId})` : ''}`);
  if (project.color) lines.push(`Color: ${project.color}`);
  if (project.viewMode) lines.push(`View: ${project.viewMode}`);
  return lines.join('\n');
}

/**
 * Format auth status
 */
function formatAuthStatus(status) {
  if (!status.authenticated) {
    return `Not authenticated\n${status.message || ''}`;
  }
  const lines = ['Authenticated'];
  if (status.expired) lines.push('Token: EXPIRED');
  else lines.push(`Token: valid (expires ${status.expiresIn})`);
  if (status.tokenPath) lines.push(`Config: ${status.tokenPath}`);
  return lines.join('\n');
}

/**
 * Format search results that include relevance scores
 */
function formatScoredResults(results) {
  const lines = [];
  lines.push('Score | Title                          | Project              | Pri    | Due');
  lines.push('-'.repeat(90));
  for (const r of results) {
    const score = String(r.score).padEnd(5);
    const title = truncate(oneLine(r.title), 30).padEnd(30);
    const project = truncate(oneLine(r.project), 20).padEnd(20);
    const pri = (r.priority || 'none').padEnd(6);
    const due = r.dueDate ? r.dueDate.slice(0, 10) : '';
    lines.push(`${score} | ${title} | ${project} | ${pri} | ${due}`);
  }
  return lines.join('\n');
}

/**
 * Format parallel fan-out `find` results: a header with corpus + per-branch
 * timing, then each fused result with its RRF score and provenance. When the
 * result carries an `explain` breakdown (--explain), show the per-branch rank
 * and contribution (1/(k+rank)) that summed to the RRF score.
 */
function formatFindResults(obj) {
  const lines = [];
  const plural = obj.count === 1 ? '' : 's';
  lines.push(`find "${obj.query}" — ${obj.count} result${plural} in ${obj.elapsedMs}ms`);

  if (obj.corpus) {
    let c = `corpus: ${obj.corpus.size} items`;
    if (obj.corpus.fromCache) {
      const age = obj.corpus.ageMs != null ? `, ${Math.round(obj.corpus.ageMs / 1000)}s old` : '';
      const stale = obj.corpus.stale ? (obj.corpus.revalidating ? ', stale — refreshing in background' : ', stale') : '';
      c += ` (cached${age}${stale})`;
    }
    lines.push(c);
  }
  if (obj.scope) {
    const resolved = obj.scope.resolved ? ` → "${obj.scope.resolved}"` : '';
    const candidates = obj.scope.candidates ? ` — did you mean: ${obj.scope.candidates.map((c) => `"${c}"`).join(', ')}` : '';
    lines.push(`scope: ${obj.scope.projects.join(', ')}${resolved} (${obj.scope.matched} of ${obj.scope.of} items)${candidates}`);
  }

  const branchInfo = (obj.branches || [])
    .map((b) => `${b.name} ${b.ok ? `${b.count}` : '✗'}/${b.elapsedMs}ms${b.error ? ` (${b.error})` : ''}`)
    .join(', ');
  if (branchInfo) lines.push(`branches: ${branchInfo}`);
  if (obj.confidence) {
    const gate = obj.minSources ? `, min-sources ${obj.minSources}` : '';
    lines.push(`confidence: ${obj.confidence.verdict} (${obj.confidence.reason}${gate})`);
  }
  if (obj.k !== undefined) lines.push(`RRF k=${obj.k} (contribution = 1/(k+rank))`);
  lines.push('');

  if (obj.tasks.length === 0) {
    lines.push('(no matches)');
    return lines.join('\n');
  }

  obj.tasks.forEach((t, i) => {
    lines.push(`${i + 1}. ${oneLine(t.title) || '(untitled)'}`);
    const meta = [];
    if (t.projectName) meta.push(t.projectName);
    if (t.rrf != null) meta.push(`rrf ${t.rrf}`);
    if (Array.isArray(t.sources) && t.sources.length) meta.push(`via ${t.sources.join('+')}`);
    if (meta.length) lines.push(`   ${meta.join(' · ')}`);
    if (Array.isArray(t.explain)) {
      for (const c of t.explain) {
        lines.push(`     ${c.source} #${c.rank} → +${c.contribution}`);
      }
    }
  });
  return lines.join('\n');
}

/**
 * Truncate string to max length
 */
/**
 * A value as one text-mode line: line breaks and tabs become spaces, other
 * control characters (terminal escapes included) are dropped.
 */
function oneLine(value) {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/\r\n|[\n\r\t\v\f]/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '');
}

function truncate(str, maxLen) {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 1) + '…';
}

/**
 * Format key name (camelCase to Title Case)
 */
function formatKey(key) {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase());
}

/**
 * Indent text
 */
function indent(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text.split('\n').map((line) => pad + line).join('\n');
}

/**
 * Get package version
 */
export async function getVersion() {
  try {
    const pkgPath = join(__dirname, '..', 'package.json');
    const content = await readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(content);
    return pkg.version;
  } catch {
    return 'unknown';
  }
}

/**
 * Generate main help text
 */
export function getMainHelp() {
  return `ats — Agentic Task System CLI

Your task manager is the best agent memory you're not using. ats puts hybrid
retrieval (RRF) over your existing task app, through a pluggable adapter.

Usage: ats <command> [options]

Commands:
  init [adapter] Select an adapter and run a health check
  setup          Run the active adapter's setup wizard, when available
  find <query>   Parallel retrieval fused with RRF and provenance
  open <ref>     Open an item in your task app (deep link via the adapter)
  get <ref>      Fetch one item by id or title
  url <ref>      Emit a paste-ready cross-reference link
  links <p> <t>  Resolve cross-references inside a task or note
  create <title> Create a task (shortcut for tasks create)
  update <p> <t> Update a task (shortcut for tasks update)
  workstream     Scaffold + gate a work stream (parent + 2-3 verified sub-tasks)
  hybrid <query> Dense+sparse retrieval (embedder-backed adapters)
  similar <id>   Find related items (embedder-backed adapters)
  dedup          Find near-duplicate or conflicting items; 'dedup apply' links them
  garden         List stale active items with the command to archive each
  intent         Read or set an item's outcome, constraints, and authority
  promote        Convert exploratory material into a scoped execution item
  hierarchy      Set goal/project/task role and evaluate parent alignment
  lifecycle      Manage validity windows and active/archived/superseded state
  link           Add or list typed relationships between tasks
  relate         Route a relevant target into the right section of an item
  reference      Track external URLs and reference notes a task consults
  graph          Traverse the typed task graph around an item
  context        Assemble valid linked + retrieved context with provenance
  snapshot       Emit a content-addressed context + graph snapshot
  history        Inspect or restore version-addressed task write history
  batch          Apply resumable JSON/JSONL mutation batches
  ledger         Record or inspect agent actions and work advancement
  review         Inspect and approve the staging queue for gated writes
  kg             Durable facts beside your tasks (propose, review, ratify)
  memory         Import ai-memory OKF bundles into task notes, export tasks back
  undo [id]      Reverse the last write (or a named one) from the ledger before-image
  security       Define task trust/resource scope and audit access decisions
  events         Snapshot, poll, or watch observation-only task state changes
  doctor         Diagnose services (--timeout-ms N per probe, --require-complete)
  status         Alias for doctor
  cache          Inspect or refresh the adapter's centralized cache
  sync vector    Synchronize the vector index
  bench          Run and score retrieval benchmarks or analyze usage
  usage          Summarize retrieval usage: volume, empty and error rates, latency
  state          Export, import or check ATS state between machines
  adapter        Conformance-test or scaffold a storage adapter
  config         Select the adapter and configure the wiki project
  auth           Authentication management
  projects       Project operations
  tasks          Task operations
  notes          Wiki/note operations through the active adapter
  fmt            Normalize a Goal+Log task body from stdin (no adapter needed)
  agent-setup    Print the agent policy block for this install
  completion     Generate bash, zsh, or fish completion
  help           Show command help

Global options:
  --help, -h        Show help
  --version, -v     Show version
  --format <type>   Output format: text (default) or json
  --json            Shorthand for --format json (machine-readable, pipe to jq)
  --agent <name>    Acting agent recorded on every write (default ATS_AGENT_ID)
  --require-complete  Exit 2 for stale, degraded or explicitly incomplete reads
  --                Treat remaining arguments as literal positionals

Run 'ats <command> --help' for command-specific help.

Quick start:
  ats init ticktick                  # Select an adapter + health-check
  ats find "deployment runbook"      # Parallel retrieval over your store
  ats find "deployment runbook" --explain   # ...and show why each result ranked
  ats find "release retro" --include-completed  # search completed history too
  ats open "deployment runbook"      # Jump straight to it in your task app

Write an adapter for any store:
  ats adapter new obsidian           # Scaffold ats-adapter-obsidian
  ats adapter test ./ats-adapter-obsidian   # Verify it against the contract`;
}

export function getAgentLayerHelp(command) {
  const common = `Portable metadata is stored as YAML frontmatter (under an "ats:" key) at the top of the task body,
so these commands work through every conforming ATS adapter.`;
  const help = {
    intent: `ats intent - Read or set task intent

Usage:
  ats intent get PROJECT_ID TASK_ID
  ats intent set PROJECT_ID TASK_ID [options]

Options:
  --outcome <text>              Desired result
  --why <text>                  Why the work matters
  --done-when <a,b>             Completion conditions
  --authority <a,b>             Authoritative sources or decisions
  --constraints <a,b>           Boundaries the agent must respect
  --approval-required <bool>    Whether execution needs human approval

${common}`,
    lifecycle: `ats lifecycle - Read or set task validity

Usage:
  ats lifecycle get PROJECT_ID TASK_ID
  ats lifecycle set PROJECT_ID TASK_ID [options]

Options:
  --status <active|archived|superseded>
  --valid-from <ISO-8601>
  --valid-until <ISO-8601>

${common}`,
    link: `ats link - Typed relationships to other active or note tasks

Usage:
  ats link add SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK --type TYPE [--allow-missing] [--title HINT] [--dry-run] [--explain]
  ats link remove SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK --type TYPE [--dry-run] [--explain]
  ats link list PROJECT_ID TASK_ID
  ats link resolve PROJECT_ID TASK_ID

Types: blocks, depends-on, parent, conflicts-with, supports, evidence, decision, output, supersedes, related

--allow-missing records a forward link to a task that does not exist yet; it back-resolves
on the next graph read once the target is created. 'ats link resolve' refreshes the stored
placeholder title to the real one after the target lands.
--native writes a backend dependency (currently Beads, --type depends-on only).
Both endpoints must exist in the same project. Native writes use the review gate;
other native relationship types are preserved.

--dry-run returns the causal plan without writing; --explain includes the explicit
source, target, type, reason and whether the operation changed state.

Links render in a "## Related" section at the bottom of the body. "related" is the
generic up-link / Map-of-Content pointer and renders bare (- [Title](url)); the
other types keep their "- type:" prefix. Completed tasks cannot be linked.

${common}`,
    relate: `ats relate - Auto-route a relevant target into the right section

Usage:
  ats relate SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT TARGET_TASK [--type TYPE] [--desc DESC]

ATS picks the section from what the target is, so you just say "this is relevant":
  active task  ->  ## Related   (a typed link; default "related")
  note         ->  ## References (a resource the task consults)
  completed    ->  refused (Related/References hold active or note tasks only)

Options:
  --type <type>   Relation type when routed to Related (default "related")
  --desc <text>   Description when routed to References
Returns routedTo: "related" | "references".

${common}`,
    reference: `ats reference - External URLs and reference notes a task consults

Usage:
  ats reference add PROJECT_ID TASK_ID --url URL [--title TITLE] [--desc DESC]
  ats reference remove PROJECT_ID TASK_ID --url URL
  ats reference list PROJECT_ID TASK_ID

Options:
  --url <url>      Resource URL (the key; re-adding the same url updates it)
  --title <text>   Shortened page title shown as the link text (defaults to url)
  --desc <text>    A couple-word description shown before the link

References render in a "## References" section at the bottom of the body, one
bullet per resource: "- <desc>: [<title>](<url>)". Unlike Related links they are
display-only and never enter the task graph.

${common}`,
    promote: `ats promote - Convert exploration into scoped execution

Usage:
  ats promote SOURCE_PROJECT SOURCE_TASK TARGET_PROJECT --outcome TEXT --done-when a,b [options]

Options:
  --title <text>                 New execution item title (defaults to source title)
  --content <text>               Human-authored body; source content is not copied
  --kind <goal|project|task>     Execution role (default task)
  --why <text>                   Why the commitment matters
  --authority <a,b>              Authoritative sources or decisions
  --constraints <a,b>            Boundaries the agent must respect
  --approval-required <bool>     Whether execution needs human approval
  --parent-project <id>          Optional parent project id
  --parent-task <id>             Optional parent task id
  --tags <a,b>                   Target labels
  --due <ISO-8601>               Target due date
  --priority <level>             Adapter-supported priority

The new item links to the source as evidence, so exploratory content remains in
place and context is assembled through provenance instead of duplication.`,
    hierarchy: `ats hierarchy - Goal/project/task hierarchy and conflict evaluation

Usage:
  ats hierarchy get PROJECT_ID TASK_ID
  ats hierarchy set PROJECT_ID TASK_ID --kind KIND [options]
  ats hierarchy evaluate PROJECT_ID TASK_ID [--max-depth N]

Set options:
  --kind <exploration|goal|project|task>
  --parent-project <id>          Parent reference (use with --parent-task)
  --parent-task <id>
  --clear-parent                 Remove the current parent

Use 'ats link add ... --type conflicts-with' for explicit conflicts. Evaluation
checks the parent chain, lifecycle validity, missing outcomes, task completion
criteria, cycles, invalid role ordering, and active conflicts.`,
    graph: `ats graph - Traverse typed task relationships

Usage:
  ats graph PROJECT_ID TASK_ID [--depth N]

Returns nodes, typed edges, lifecycle validity, and unresolved references.`,
    context: `ats context - Assemble execution context for a task

Usage:
  ats context PROJECT_ID TASK_ID [--limit N] [--no-facts] [--facts-limit N] [--domain D] [--brief] [--max-bytes N]

Typed links are returned first. Retrieval then discovers additional candidates.
Archived, expired, future, and superseded items are excluded with reasons.
The ratified facts about the task ride along in \`facts\`: those proposed from
it (\`ats kg propose ... --task P/T\`) as \`linked\`, then the best lexical
matches on its title and intent as \`related\` — each with provenance.
--no-facts leaves the facts layer out; --domain scopes it.
--brief prints a short text index instead: one line per related task and fact,
titles only, for a session-start hook or another small budget.
--max-bytes N keeps the --brief index within N UTF-8 bytes (at least 64), final
newline included. Lines that do not fit are left out whole, and the last line
then says that context was omitted.`,
    ledger: `ats ledger - Append-only agent action log

Usage:
  ats ledger record PROJECT_ID TASK_ID --action NAME [options]
  ats ledger list [options]
  ats ledger verify [--expect-head HASH]

Record options:
  --agent <id>          Agent identity (default ATS_AGENT_ID or ats-cli)
  --sources <a,b>       Task/source references used
  --approvals <a,b>     Approval references
  --output <text>       Concise result or artifact reference
  --advanced <bool>     Whether the action advanced the task

List filters: --project, --task, --agent, --actor-kind agent|human|unattributed,
              --session, --action, --advanced, --limit

Every record carries actor: { id, kind, session? }. kind is agent when --agent or
ATS_AGENT_ID names one, human for ATS_ACTOR_KIND=human or an interactive terminal,
otherwise unattributed. ATS_SESSION_ID binds the session.

Every record carries prevHash, the SHA-256 of the previous line. verify checks the
chain, reports breaks (exit 2) and prints head, the hash of the last entry; keep
head elsewhere and pass it as --expect-head to detect a truncated ledger.`,
    security: `ats security - Portable task access policy and audited decisions

Usage:
  ats security get PROJECT_ID TASK_ID
  ats security set PROJECT_ID TASK_ID [options]
  ats security check PROJECT_ID TASK_ID --action ACTION --resource RESOURCE --reason REASON [options]

Set options:
  --trust <trusted|untrusted|mixed>
  --allow-actions <a,b>       Exact actions or *
  --allow-resources <a,b>     Exact resources or trailing-wildcard scopes
  --deny-resources <a,b>      Denial wins over allowance
  --approval-actions <a,b>    Actions requiring approval
  --approvers <a,b>           Accepted approval identities

Check options:
  --agent <id>
  --approvals <a,b>

Every check requires a reason and appends an allow/deny ledger record. ATS is a
decision point for cooperating clients; it does not sandbox external tools.`,
  };
  return help[command] || getMainHelp();
}

export function getWorkstreamHelp() {
  return `ats workstream - one parent task + 2-3 verified sub-tasks

Every work item carries a review date and a named verification. Nothing goes
back to the human until 'ats workstream ready <id>' exits 0.

Usage: ats workstream <subcommand> [options]

Subcommands:
  template                 Print the strict spec template
  lint SPEC.json           Validate a spec - exit 2 until clean, no writes
  create SPEC.json         Scaffold parent + sub-tasks  [--dry-run]
  verify ID N --evidence "..." [--fail]
                           Record a verification result on work item N
  check ID                 Cap, review dates, verifications  [--json]
  ready ID                 HARD GATE - exit 0 only if every item passed  [--json]
  redate ID <n|stream> DATE
                           Move a review date (task + rendered body together)
  rerender ID              Re-apply the current template to every body
  show ID / list           Live state of one stream / all streams
  agent-brief              The contract, for any agent

Options:
  --project <id>           Skip the lane lookup when the stream is not in Inbox
  --dry-run                (create) Render without writing
  --evidence <text>        (verify) The reading that proves it, not an opinion
  --fail                   (verify) Record a failed verification

State lives in ATS primitives, not in a private store: membership is real
sub-tasks, outcome and done-when are intent metadata, the verification log is
the action ledger, the review date is the task due date. So 'ats intent get',
'ats hierarchy get', 'ats ledger list' and 'ats undo' all work on these tasks.

Exit codes: 0 ok, 1 error, 2 gate failed.`;
}

export function getConfigHelp() {
  return `ats config — configure ATS

Usage:
  ats config use <adapter-name|package-or-path>
  ats config set wiki-project <name-or-id>
  ats config get wiki-project
  ats config show

Environment:
  ATS_ADAPTER       Override the configured adapter
  ATS_WIKI_PROJECT  Override the configured wiki project`;
}

export function getCacheHelp() {
  return `ats cache — inspect or refresh the retrieval cache

Usage:
  ats cache status
  ats cache sync [--full]
  ats cache clear

Adapters with their own centralized cache handle these natively; for every
other adapter the commands operate on Core's on-disk corpus cache. \`sync\`
refetches and rewrites the cache on demand (cron-friendly) — incrementally
when the adapter implements the optional bulkFetchDelta() hook, as a full
refresh otherwise or with --full. A fetch with failing sources is reported
and never cached as complete.`;
}

export function getReviewHelp() {
  return `ats review — the staging queue for gated writes

A write whose target task declares approval (\`intent.approvalRequired\`, or
the action / generic "write" listed in \`security.approvalRequiredFor\`) —
or ANY write while ATS_REVIEW_ALL=1 — stages here instead of reaching the
backend. A human reviews and applies; applied writes go through the normal
adapter path with the approver recorded in the action ledger, so they stay
undoable like any other write.

Usage:
  ats review list [--all|--status S]    Pending items (default) or all
  ats review show ID                    Full payload of one item
  ats review approve ID... [--by NAME] [--note TEXT]  Approve pending items
  ats review reject ID...  [--by NAME] [--note TEXT]  Reject pending items
  ats review apply <ID|--all>           Execute approved writes

Approval has to come from an identity other than the one that staged the item
(exit 4 otherwise). ATS_REVIEW_REQUIRE_HUMAN=1 also refuses approvals from a
process acting as an agent. Each decision records the deciding actor and note.

Ids may be unambiguous prefixes. Task writes claim approved items before applying.
Interrupted items stay applying; failed writes stay failed. Inspect the backend
before staging a fresh proposal. Changed payloads or target revisions are refused.`;
}

export function getMemoryHelp() {
  return `ats memory - Move memory between ai-memory and ATS task notes (OKF v0.2 bundles)

Usage:
  ats memory import BUNDLE_DIR PROJECT_ID TASK_ID [--types T1,T2] [--dry-run] [--json]
  ats memory export PROJECT_ID TASK_ID --out DIR [--json]

import   Append the concept pages of an unpacked ai-memory bundle
         (ai-memory export-okf --project P -o p.tar.gz; tar -xzf p.tar.gz -C DIR)
         to one task's notes. Add-only: the write goes through ats update --append,
         and pages already imported (same path and generated.at) are skipped.
         Default types: all except Session Summary, Lint Report, Pending Note.
export   Write the task as an OKF v0.2 bundle (index.md + notes/<slug>.md).
         Copy the notes/ pages into an ai-memory project's wiki directory; its
         watcher (or ai-memory reindex) ingests them.`;
}

export function getKgHelp() {
  return `ats kg — durable facts beside your tasks (propose → review → ratify)

An embedded, serverless facts store: subject–predicate–object with temporal
validity and provenance, kept as an append-only log under your config dir.
Nothing writes it except \`ratify\` — agents propose, a human approves, and
every fact records who did both and from what source.

Usage:
  ats kg propose SUBJ PRED OBJ [--domain D --source REF --confidence C --task P/T]
                [--supersedes FACT_ID | --additive] [--acknowledge-rejected ID]
                [--valid-at ISO --learned-at ISO] [--require-source any|checkable]
                [--tier source-fact|action-record|statement|belief]
  ats kg propose --file FILE|-              One JSON object per line, every line
                                            through the gate; --domain/--source/
                                            --confidence fill what a line lacks
                                            ATS_KG_REQUIRE_SOURCE=any|checkable (optionally
                                            per ATS_KG_REQUIRE_SOURCE_DOMAINS) refuses
                                            unsourced proposals with exit 4
  ats kg stale [--days N --domain D]        Active facts due for evidence review
  ats kg confirm FACT_ID --source REF       Reviewed evidence confirmation
  ats kg verify [FACT_ID...] [--domain D]   Recheck each fact's source: task://P/T and
                                            --task refs through the adapter, file: paths,
                                            URLs with --network; exit 2 when stale or
                                            changed; --propose-retract stages retractions
  ats kg retract FACT_ID [--reason "..."]   Retraction proposal — reviewed too
  ats kg pending [--domain D --tier T]      What each queued proposal would do,
                                            checked against the store now, with
                                            its claimed tier and a count per tier
  ats kg ratify <ID...|--all>               Write APPROVED proposals to the store
  ats kg ask "QUESTION" [--domain D --limit N --include-retracted]
                        [--as-of DATE] [--center ENTITY] [--semantic | --lexical]
                                            Lexical answers + provenance + a
                                            confidence verdict; --as-of answers
                                            what the store believed then;
                                            --semantic adds the adapter's embedder
  ats kg facts [--domain D --subject S --predicate P --entity E --as-of DATE --all]
  ats kg nodes [QUERY] [--domain D --limit N --all]
                                            Entities and how much is known about each
  ats kg history FACT_ID                    A fact's events and supersession chain
  ats kg stats                              Size, domains, pending proposals
  ats kg export [--cypher] [--dialect ladybug|kuzu|neo4j|falkordb] [--domain D]
                                            JSON, or a Cypher load script — typed DDL
                                            for the embedded engines, re-runnable
                                            openCypher for Neo4j / FalkorDB — with
                                            full provenance on every fact
  ats kg export --graphiti [--domain D]     Graphiti episode JSONL (add_episode_bulk)
                                            --include-retracted adds closed facts

The gate: a duplicate of an active or queued fact is a no-op (exit 0); a
contradiction (same subject + predicate, another object) needs --supersedes or
--additive; a triple the reviewer declined needs --acknowledge-rejected. A
refusal prints its report and exits 4. Source timestamps use ISO timestamps
with a timezone and cannot name future or planned dates. Confirmation is
reviewed and retains the original validity interval and provenance.

Fact proposals share the review queue: ats review list / approve / reject
work on them (kind kg.fact). A retracted or superseded fact keeps its validity
interval, so "what did we believe then" stays answerable (--as-of). The store
travels with \`ats state export\`; fact vectors for --semantic live in
kg-vectors.json (ATS_KG_VECTORS), one cache per embedder.`;
}

export function getStateHelp() {
  return `ats state — move ATS derived state between machines

Usage:
  ats state doctor                Validate known state schemas and permissions
  ats state export [--out FILE]   Bundle the ledger, undo before-images,
                                  review queue, event checkpoint + spool,
                                  usage log, caches, and index metadata into
                                  one JSON document (stdout by default)
  ats state import FILE [--force] [--dry-run]
                                  Restore or preview a bundle. Existing files are kept
                                  unless --force; import writes only to the
                                  known state paths on THIS machine, never
                                  to paths named inside the bundle.

Credentials are never bundled: adapter configs, tokens, and .env files are
outside the whitelist. Re-authenticate on the target machine.`;
}

export function getBenchHelp() {
  return `ats bench — retrieval quality and usage analysis

Usage:
  ats bench run [--questions FILE] [--method NAME] [--top N] [--results DIR]
  ats bench score [--date YYYY-MM-DD] [--topK N] [--results DIR]
  ats bench analyze-usage [--days N | --since YYYY-MM-DD]
  ats bench progress [--episodes FILE] [--output FILE] [--json]

Retrieval scoring measures whether ATS found the right item. Progress scoring
measures whether workflow episodes advanced: context precision, irrelevant
tokens, blockers removed, criteria satisfied, reopen rate, and corrections.
The runner invokes ATS commands only. It never calls a legacy task CLI.`;
}

export function getCompletionHelp() {
  return `ats completion — generate shell completion

Usage:
  ats completion bash
  ats completion zsh
  ats completion fish`;
}

export function getEventsHelp() {
  return `ats events - Observation-only task event stream

Usage:
  ats events snapshot [options]
  ats events status [options]
  ats events poll [options]
  ats events watch [options]
  ats events pending [--limit N] [options]
  ats events ack EVENT_ID... [options]
  ats events ack --all [options]

Options:
  --state <path>              Override the local checkpoint path
  --spool <path>              Override the durable pending-event spool path
  --due-within-hours <n>      Emit task.due.soon inside this horizon (default 24)
  --interval <ms>             Watch polling interval (default 30000, minimum 250)
  --once                      Run one watch cycle and exit
  --limit <n>                 Limit pending events returned
  --all                       Acknowledge every pending event
  --json                      poll emits a JSON batch; watch emits NDJSON events

Events are deterministic corpus diffs. ATS durably stages each event before
advancing the checkpoint. Events remain pending until explicit acknowledgement.
ATS never launches an agent or executes an external action.`;
}

/**
 * Generate adapter command help
 */
export function getAdapterHelp() {
  return `ats adapter — work with storage adapters

Usage: ats adapter <subcommand> [options]

Subcommands:
  test [target]   Run the conformance kit against an adapter and report
                  pass/fail/skip per contract check. 'target' is a package
                  name or a local path/dir; defaults to the active adapter.
  new <name>      Scaffold a starter adapter package (six stubbed methods +
                  package.json + README) ready for 'ats adapter test'.

test options:
  --write         Also exercise createTask/updateTask (leaves a probe item)
  --format json   Emit the machine-readable report instead of the table

new options:
  --dir <path>    Output directory (default ./ats-adapter-<name>)
  --force         Overwrite a non-empty target directory

Examples:
  ats adapter test                                  # test the active adapter
  ats adapter test @you/ats-adapter-notion --write
  ats adapter test ./my-adapter --format json
  ats adapter new obsidian`;
}

/**
 * Generate open command help
 */
export function getOpenHelp() {
  return `ats open - Open an item in your task app

Resolves a note or task and opens it in the storage app/web via the active
adapter's deep link (urlFor). Resolution mirrors 'ats get': full id, short id,
exact title, or fuzzy title — within the notes project (default
"Permanent Notes"). Pass an explicit PROJECT_ID TASK_ID pair to open any task.

Usage: ats open <id-or-title> [options]
       ats open PROJECT_ID TASK_ID

Options:
  --project <name-or-id>   Override notes project for title resolution
  --exact                  Require exact-title match (no fuzzy)
  --print                  Print the URL only; don't launch a browser
  --json                   Emit { url, projectId, taskId, title }

Environment:
  ATS_OPEN_CMD             Override the OS open command (e.g. "wslview" on WSL)

Examples:
  ats open "deployment runbook"
  ats open "ffmpeg cheatsheet" --print
  ats open cccccccccccccccccccccccc dddddddddddddddddddddddd
  ats open "Trunk Catalog" --json | jq -r .url`;
}

/**
 * Generate auth command help
 */
export function getAuthHelp() {
  return `ats auth - Authentication management

Usage: ats auth <subcommand>

Subcommands:
  status     Check authentication status
  login      Get authorization URL for OAuth flow
  exchange   Exchange authorization code for tokens
  refresh    Manually refresh access token
  logout     Clear stored tokens

Options:
  --non-interactive   Pass a noninteractive contract to the adapter and bound
                      the operation to 15 seconds unless --timeout-ms is set
  --timeout-ms <n>    Fail with typed timeout error after N milliseconds

Examples:
  ats auth status
  ats auth login
  ats auth exchange AUTH_CODE`;
}

/**
 * Generate projects command help
 */
export function getProjectsHelp() {
  return `ats projects - Project operations

Usage: ats projects <subcommand> [options]

Subcommands:
  list                   List all projects
  get <project_id>       Get project with tasks
  create <name>          Create new project
  delete <project_id>    Delete project

Create options:
  --color <hex>          Project color (e.g., "#ff6b6b")
  --view <mode>          View mode: list, kanban, or timeline

Examples:
  ats projects list
  ats projects get PROJECT_ID
  ats projects create "My Project" --color "#ff6b6b"`;
}

/**
 * Generate notes command help
 */
export function getNotesHelp() {
  return `ats notes - Wiki/note operations

Notes are tasks living in a designated project (default: "Permanent Notes").
This wraps them as a wiki layer with two roles:
  - Reference notes: human-readable markdown prose.
  - Agent-data notes: a fenced \`\`\`json or \`\`\`yaml block embedded in the
    note body. Extracted via --extract for piping to scripts/agents.

Cross-references use the active adapter's native deep-link markdown form.
'notes links' extracts supported references from a task body and resolves them.

Usage: ats notes <subcommand> [options]

Subcommands:
  find <query>                          Search note titles (fuzzy match); an empty
                                        match answers with the nearest items via find
  get <id-or-title>                     Get note (default: structured object)
  url <id-or-title>                     Emit a markdown link to the note,
                                        ready to paste into a task body
  links <src_project_id> <src_task_id>  Resolve adapter-native refs in a task body

Common options:
  --project <name-or-id>   Override the configured wiki project

find options:
  --limit <n>              Max results (default 10)

get options:
  --extract <raw|json|yaml>  Extract from note body:
                             raw  → markdown content as a string
                             json → parse first \`\`\`json block (object/array)
                             yaml → first \`\`\`yaml block as string
                             omit → full structured note object
  --exact                  Require exact-title match (no fuzzy)

Examples:
  ats notes find "deployment runbook"
  ats notes get "Trunk Catalog" --extract json | jq '.trunks[].name'
  ats notes get abc123 --extract raw
  ats notes url "Demo Reference Note"          # paste-ready markdown link
  ats notes url "ffmpeg" --display "see ffmpeg cheatsheet"
  ats notes links INBOX <task-id>
  ats notes find "config" --project "Agent Data"`;
}

/**
 * Generate tasks command help
 */
export function getTasksHelp() {
  return `ats tasks - Task operations

Usage: ats tasks <subcommand> [options]

Subcommands:
  list <project_id>                List tasks in project
  ready                           Blocker-aware ready tasks. Backends with their own
                                   dependency engine answer natively; every other
                                   adapter computes them from ATS links:
                                   depends-on and blocks hold a task, a held
                                   parent holds its children, a superseded
                                   dependency holds until relinked, and another
                                   agent's live claim holds it for everyone else.
                                   --held lists what is held and why; --claim
                                   --agent NAME [--lease 30m] claims the first
                                   ready task; --links forces the ATS-link view.
  get <project_id> <task_id>       Get task details
  create <title>                   Create task (in default project)
  create <project_id> <title>      Create task (in specific project)
  update <project_id> <task_id>    Update task
  complete <project_id> <task_id>  Complete task
  delete <project_id> <task_id>    Delete task
  search <keyword>                 Search all tasks (keyword match); an empty
                                   match carries the nearest items via find
  semantic <query>                 Semantic search (vector similarity)
  hybrid <query>                   Hybrid retrieval — semantic + keyword fusion (RRF)
  find <query>                     Time-bounded parallel retrieval over every
                                   branch available from the active adapter,
                                   merged via RRF with provenance.
                                   --explain shows per-branch rank + RRF
                                   contribution for each result. --limit,
                                   --budget-ms tune breadth/deadline.
                                   --project <id|name> (or --projects a,b)
                                   binds retrieval to those projects.
                                   --min-sources N keeps only results N
                                   branches agree on; every result carries
                                   a confidence verdict.
                                   --fresh refreshes a stale corpus cache
                                   before answering.
  similar <task_id>                Find semantically similar tasks
  due [days]                       Tasks due within N days (default: 7)
  priority                         High priority tasks
  completed [days]                 List completed tasks (last N days, or --from/--to); pages
                                   past the 200-per-call limit and reports complete
  vector-sync [--all]              Sync tasks into vector index (--all drains the whole backfill)
  vector-status                    Check vector index health

Create/Update options:
  --project <id>         Project ID (for create, optional)
  --content <text>       Task description
  --due <date>           Due date (ISO 8601 or YYYY-MM-DD)
  --priority <level>     Priority: none, low, medium, high
  --tags <tags>          Comma-separated tags
  --reminder <time>      Reminder: 15m, 1h, 1d (before due)
  --repeat <rule>        Repeat rule as an RRULE (FREQ=WEEKLY;BYDAY=MO), or
                         none to stop repeating. Adapters that cannot store
                         it refuse the write.
  --title <text>         New title (update only)
  --claim --agent NAME  (update) Claim the task for one worker; use separately
                         from field updates. Beads claims natively; on other
                         adapters the claim is stored in the task, read back,
                         and refused (exit 3) while another agent holds it
  --lease <duration>     (claim/renew) Claim expiry such as 30m, 2h or 1d; an
                         expired claim can be taken over with a new generation
  --renew                (update) Extend your own claim by --lease
  --release              (update) Give up your own claim
  --generation <n>       (renew/release) Refuse (exit 3) unless the claim is
                         still at this generation, so a stale client cannot act
  --if-absent            (create) Return the active task that already has
                         this title in the project instead of creating one
  --idempotency-key <k>  (create) A repeat with the same key returns what the
                         first call produced instead of creating again
  --append <text>        (update) Add text after the current body; the body
                         is never replaced
  --prepend <text>       (update) Add text before the current body
  --if-match <hash>      (update) Write only while the body still has this
                         contentHash (from 'tasks get'); exit 3 if it changed
  --parent <task_id>     (create) Make this a sub-task of that task
  --raw                  Store --content verbatim; skip body normalization
  --input <FILE|->       Read a strict typed JSON object; explicit flags and
                         positional ids override fields from the object
  --dry-run              Return the normalized mutation plan without writing
  --live                 (get/update) Bypass the local cache and read TickTick
                         directly. On update it also makes the merge base live,
                         so a concurrent change is not clobbered.
  --relevance            (create) Append a Relevance Rule instruction block
                         after the result so the active agent can
                         decide a trunk and follow up with 'tasks update'.
                         Same effect as ATS_RELEVANCE=on env var.

Search options:
  --tags <tags>          Filter by tags (comma-separated)
  --priority <level>     Filter by priority

Completed/Due options:
  --folder <groupId>     Filter by project folder (groupId)

Completed options:
  --from <date>          Start of date range (ISO 8601)
  --to <date>            End of date range (ISO 8601)
  --projects <ids>       Comma-separated project IDs to filter

Semantic search options:
  --limit <n>            Max results (default: 5)
  --priority <level>     Filter by priority

Vector sync options:
  --full                 Re-embed all tasks (default: incremental)
  --max <n>              Max embeddings per run (default: 200)

Examples:
  ats tasks create "Buy groceries" --due 2026-01-30 --priority high
  ats tasks create "Call mom" --tags "personal,family"
  ats tasks create PROJECT_ID "Task in specific project"
  ats tasks create PROJECT_ID "Weekly review" --if-absent --idempotency-key review-2026-w36
  ats tasks list PROJECT_ID
  ats tasks update PROJECT_ID TASK_ID --append "- 2026-09-05: shipped" --if-match 3f9c1e2ab7d4
  ats tasks complete PROJECT_ID TASK_ID
  ats tasks search "meeting"
  ats tasks search --tags "work"
  ats tasks semantic "tasks related to deployment"
  ats tasks similar TASK_ID --limit 3
  ats tasks vector-sync
  ats tasks due 3
  ats tasks completed --from 2026-03-06T00:00:00.000+0000 --to 2026-03-06T23:59:59.000+0000
  ats tasks completed --projects PROJECT_ID1,PROJECT_ID2
  ats tasks completed 30 --projects PROJECT_ID --require-complete
  ats tasks ready --held
  ats tasks ready --claim --agent worker-1 --lease 30m
  ats tasks update PROJECT_ID TASK_ID --release --agent worker-1 --generation 2`;
}

/** The help text for a command; the main help for anything else. */
export function helpFor(command) {
  switch (command) {
    case 'auth': return getAuthHelp();
    case 'projects': return getProjectsHelp();
    case 'tasks': return getTasksHelp();
    case 'workstream': return getWorkstreamHelp();
    case 'notes': return getNotesHelp();
    case 'adapter': return getAdapterHelp();
    case 'open': return getOpenHelp();
    case 'config': return getConfigHelp();
    case 'cache': return getCacheHelp();
    case 'review': return getReviewHelp();
    case 'state': return getStateHelp();
    case 'history': return 'Usage: ats history PROJECT_ID TASK_ID [--limit N] [--restore REVISION] [--dry-run]\n\nLists version-addressable ledger revisions with field diffs. --restore applies the selected before-image; use --dry-run to preview.';
    case 'snapshot': return 'Usage: ats snapshot PROJECT_ID TASK_ID [--depth N] [--max-nodes N] [--limit N] [--no-facts]\n\nEmits one content-addressed context + graph snapshot with an explicit completeness verdict.';
    case 'batch': return 'Usage: ats batch FILE|- [--dry-run] [--journal FILE] [--json]\n\nRuns JSON/JSONL create, update, complete, delete, link.add, and link.remove operations with a stable id per item, per-item outcomes, and a resumable journal.';
    case 'kg': return getKgHelp();
    case 'memory': return getMemoryHelp();
    case 'bench': return getBenchHelp();
    case 'completion': return getCompletionHelp();
    case 'events': return getEventsHelp();
    case 'intent':
    case 'promote':
    case 'hierarchy':
    case 'lifecycle':
    case 'link':
    case 'reference':
    case 'relate':
    case 'graph':
    case 'context':
    case 'ledger':
    case 'security': return getAgentLayerHelp(command);
    default: return getMainHelp();
  }
}

/** Every command with its own help text, so the known options come from all of them. */
export const HELP_COMMANDS = Object.freeze(['auth', 'projects', 'tasks', 'workstream', 'notes', 'adapter', 'open', 'config', 'cache', 'review', 'state', 'history', 'snapshot', 'batch', 'kg', 'memory', 'bench', 'completion', 'events', 'intent', 'promote', 'hierarchy', 'lifecycle', 'link', 'reference', 'relate', 'graph', 'context', 'ledger', 'security']);

// Read by handlers but not yet named in any help text.
const UNDOCUMENTED_OPTIONS = ['next', 'goal'];
let knownOptions = null;

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/**
 * Options the CLI does not know, each with the closest known option when one
 * is within two edits. Known means parsed explicitly or named in a help text.
 */
export function unknownOptions(options) {
  if (!knownOptions) {
    const help = [getMainHelp(), ...HELP_COMMANDS.map(helpFor)].join('\n');
    knownOptions = new Set([...BOOLEAN_OPTIONS, ...VALUE_OPTIONS, ...UNDOCUMENTED_OPTIONS,
      ...[...help.matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1])]);
  }
  return Object.keys(options || {}).filter((name) => !knownOptions.has(name)).map((name) => {
    let suggestion = null;
    let best = 3;
    for (const known of knownOptions) {
      const d = editDistance(name, known);
      if (d < best) { best = d; suggestion = known; }
    }
    return { option: name, suggestion };
  });
}

/**
 * `ats context --brief`: the context bundle as a short text index, one line per
 * related task and fact, for places with a small budget such as a session-start
 * hook. Titles only, no bodies; anything not marked trusted says so.
 */
function brief(value) {
  return oneLine(value).trim();
}

function trustNote(security) {
  const trust = security?.contentTrust;
  return trust && trust !== 'trusted' ? ` (${trust})` : '';
}

export function formatContextBrief(context, { maxBytes } = {}) {
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 64)) {
    throw new Error('--max-bytes must be an integer of at least 64.');
  }
  const lines = [];
  const task = context?.task || {};
  lines.push(`Task: ${brief(task.title) || '(untitled)'} [${brief(task.projectId) || '?'}/${brief(task.id) || '?'}]${trustNote(context?.security)}`);
  if (context?.intent?.outcome) lines.push(`Outcome: ${brief(context.intent.outcome)}`);
  const items = context?.context || [];
  const counts = context?.counts || {};
  lines.push(`Related: ${items.length}${counts.excluded ? ` (${counts.excluded} excluded)` : ''}`);
  for (const item of items) {
    const linked = (item.provenance || []).some((entry) => entry.kind === 'typed-link');
    lines.push(`- ${brief(item.task?.title) || '(untitled)'} [${brief(item.task?.projectId)}/${brief(item.task?.id)}] ${linked ? 'linked' : 'discovered'}${trustNote(item.security)}`);
  }
  const facts = [...(context?.facts?.linked || []), ...(context?.facts?.related || [])];
  if (facts.length) {
    lines.push(`Facts: ${facts.length}`);
    for (const fact of facts) {
      lines.push(`- ${brief(fact.subject)} ${brief(fact.predicate)} ${brief(fact.object)} [${String(fact.id || '').slice(0, 8)}${fact.via ? `, ${fact.via}` : ''}]`);
    }
  }
  if (context?.completeness?.complete === false) {
    lines.push(`Incomplete: ${(context.completeness.reasons || []).map(brief).join('; ')}`);
  }
  const full = lines.join('\n');
  // Include the CLI's final newline in the byte budget. Keep complete lines,
  // including their trust annotations, and explicitly mark every omission.
  if (maxBytes === undefined || Buffer.byteLength(full) + 1 <= maxBytes) return full;
  const marker = 'Incomplete: byte budget; context omitted';
  const kept = [];
  let bytes = Buffer.byteLength(marker) + 1;
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1;
    if (bytes + size > maxBytes) break;
    kept.push(line);
    bytes += size;
  }
  return [...kept, marker].join('\n');
}
