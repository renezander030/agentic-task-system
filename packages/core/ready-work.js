/**
 * Ready work and portable claims over ATS task links.
 *
 * Every adapter stores the same typed links (`depends-on`, `blocks`, `parent`,
 * `supersedes`) in the task body, so ready work can be computed from them on any
 * backend, not only on one with a native dependency engine:
 *
 *   - a task waits on the targets of its `depends-on` links and on every task
 *     that has a `blocks` link to it;
 *   - a task whose parent is held is held as well;
 *   - a dependency that was superseded or archived holds its dependents until
 *     they are pointed at the replacement, so no agent acts on a retired plan;
 *   - a task another agent holds a live claim on is not ready for anyone else.
 *
 * Claims live in the task's `claim` frontmatter key. A claim carries the agent,
 * the claim time, an optional lease expiry and a generation that increases with
 * every new claim, so a client still holding an older generation can be refused.
 * Writes re-read the task just before writing and read it back afterwards: a
 * concurrent change or a lost race is reported, never assumed away.
 */
import { loadCorpus } from './retrieval.js';
import { contentHash } from './task-format.js';
import {
  inspectCorpus,
  evaluateLifecycle,
  isCompletedTask,
  lifecycleForKey,
  parseTaskMetadata,
  writeTaskMetadata,
} from './task-context.js';

const refKey = (projectId, taskId) => `${projectId}/${taskId}`;

// Keys join project and task ids with "/", and ids may contain "/" themselves
// (a vault path), so refs travel beside keys instead of being split back out.
function refOfTask(task, fallback) {
  return { projectId: task?.projectId ?? fallback.projectId, taskId: task?.id ?? fallback.taskId };
}

function asDate(now) {
  const at = now instanceof Date ? now : new Date(now ?? Date.now());
  if (Number.isNaN(at.getTime())) throw new Error('A valid date is required.');
  return at;
}

function claimError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.exitCode = 3;
  return err;
}

/** Parse a lease such as 90s, 30m, 2h or 1d into milliseconds. */
export function parseLease(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const m = String(value).trim().match(/^(\d+)\s*(s|m|h|d)$/i);
  if (!m || Number(m[1]) <= 0) throw new Error(`Lease must be a positive duration such as 30m, 2h or 1d (got "${value}").`);
  const unit = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2].toLowerCase()];
  return Number(m[1]) * unit;
}

/** The state of a claim at `now`: who holds it, and whether it is still live. */
export function claimStatus(claim, { now } = {}) {
  if (!claim) return { claimed: false, live: false };
  const at = asDate(now);
  const expired = Boolean(claim.expiresAt) && at >= new Date(claim.expiresAt);
  return {
    claimed: true,
    live: !expired,
    expired,
    agent: claim.agent,
    generation: claim.generation,
    claimedAt: claim.claimedAt,
    ...(claim.expiresAt ? { expiresAt: claim.expiresAt } : {}),
  };
}

// ---- dependency edges --------------------------------------------------------

/** Keys a task waits on: its depends-on targets and every task that blocks it. */
function waitsOn(key, state) {
  const out = [];
  for (const link of state.metadata.get(key)?.links || []) {
    if (link.type === 'depends-on') out.push({ key: refKey(link.projectId, link.taskId), ref: { projectId: link.projectId, taskId: link.taskId }, via: 'depends-on', title: link.title });
  }
  for (const edge of state.incoming.get(key) || []) {
    if (edge.type === 'blocks') {
      const source = state.tasks.get(edge.sourceKey);
      out.push({ key: edge.sourceKey, ref: { projectId: source.projectId, taskId: source.id }, via: 'blocks', title: source.title });
    }
  }
  return out;
}

function parentsOf(key, state) {
  return (state.metadata.get(key)?.links || [])
    .filter((link) => link.type === 'parent')
    .map((link) => ({ key: refKey(link.projectId, link.taskId), ref: { projectId: link.projectId, taskId: link.taskId }, title: link.title }));
}

/**
 * Would adding a `type` link from `source` to `target` close a cycle?
 * Returns the cycle as a list of keys (first == last) or null.
 */
export function findDependencyCycle(state, source, target, type) {
  const sourceKey = refKey(source.projectId, source.taskId);
  const targetKey = refKey(target.projectId, target.taskId);
  let from;
  let to;
  let next;
  if (type === 'depends-on') { from = targetKey; to = sourceKey; next = (k) => waitsOn(k, state).map((e) => e.key); }
  else if (type === 'blocks') { from = sourceKey; to = targetKey; next = (k) => waitsOn(k, state).map((e) => e.key); }
  else if (type === 'parent') { from = targetKey; to = sourceKey; next = (k) => parentsOf(k, state).map((p) => p.key); }
  else return null;
  if (from === to) return [to, from];
  // Depth-first from the far end of the new edge: reaching its near end means
  // the new edge would close the loop.
  const seen = new Set();
  const stack = [[from, [from]]];
  while (stack.length) {
    const [key, path] = stack.pop();
    if (key === to) return [to, ...path];
    if (seen.has(key)) continue;
    seen.add(key);
    for (const n of next(key)) stack.push([n, [...path, n]]);
  }
  return null;
}

/**
 * Refuse a `depends-on`, `blocks` or `parent` link that would make tasks wait
 * on each other forever. Other link types pass without a corpus read.
 */
export async function assertNoDependencyCycle(adapter, source, target, type, { cache = false } = {}) {
  if (!['depends-on', 'blocks', 'parent'].includes(type)) return;
  const { corpus } = await loadCorpus(adapter, { cache });
  const state = inspectCorpus(corpus);
  const cycle = findDependencyCycle(state, source, target, type);
  if (!cycle) return;
  const names = cycle.map((key) => {
    const task = state.tasks.get(key);
    return task?.title ? `${task.title} (${key})` : key;
  });
  const err = new Error(`Refused: this ${type} link would close a dependency cycle: ${names.join(' -> ')}. Nothing was written.`);
  err.code = 'dependency-cycle';
  err.cycle = cycle;
  throw err;
}

// ---- ready work --------------------------------------------------------------

const PRIORITY_WORDS = { high: 5, medium: 3, low: 1, none: 0 };

function priorityRank(task) {
  const p = task?.priority;
  if (typeof p === 'number') return p;
  if (typeof p === 'string') return PRIORITY_WORDS[p.toLowerCase()] ?? (Number(p) || 0);
  return 0;
}

function dueRank(task) {
  const t = Date.parse(task?.dueDate || '');
  return Number.isNaN(t) ? Infinity : t;
}

async function noteProjectIds(adapter) {
  if (typeof adapter.listProjects !== 'function') return new Set();
  try {
    const projects = await adapter.listProjects();
    return new Set((projects || [])
      .filter((p) => String(p?.kind || '').toUpperCase() === 'NOTE')
      .flatMap((p) => [p.id, p.fullId].filter(Boolean)));
  } catch {
    return new Set();
  }
}

/**
 * Compute ready work from ATS links.
 *
 * @param {object} adapter
 * @param {object} [opts]
 * @param {string} [opts.projectId] keep tasks of this project (id or name)
 * @param {string} [opts.agent] the asking agent: its own live claims stay ready
 * @param {boolean} [opts.includeClaimed] list tasks other agents hold as ready
 * @param {Date|string} [opts.now]
 * @param {boolean} [opts.cache] read the corpus cache (default false: a live read)
 * @returns {Promise<{ready: object[], held: object[], complete: boolean, sourcesFailed: object[], source: string}>}
 */
export async function readyWork(adapter, { projectId, agent, includeClaimed = false, now, cache = false } = {}) {
  const at = asDate(now);
  const { corpus, sourcesFailed = [] } = await loadCorpus(adapter, { cache });
  const state = inspectCorpus(corpus);
  const notes = await noteProjectIds(adapter);
  const outside = new Map(); // dependency keys not in the corpus -> fetched task or null

  async function external(key, ref) {
    if (outside.has(key)) return outside.get(key);
    let task;
    try { task = await adapter.getTask(ref.projectId, ref.taskId); } catch { task = null; }
    outside.set(key, task);
    return task;
  }

  function supersededInfo(key, task) {
    let lifecycle;
    if (state.tasks.has(key)) {
      lifecycle = lifecycleForKey(key, state);
    } else {
      let metadata;
      try { metadata = parseTaskMetadata(task.content || ''); } catch (err) {
        if (!state.errorsByKey.has(key)) {
          const detail = { projectId: task.projectId, taskId: task.id, error: err.message };
          state.errors.push(detail);
          state.errorsByKey.set(key, detail);
        }
        metadata = {};
      }
      lifecycle = evaluateLifecycle(metadata, { now: at, supersededBy: state.supersededBy.get(key) || [] });
    }
    const retired = lifecycle.status !== 'active' || lifecycle.reasons.includes('superseded-by-link');
    if (!retired) return null;
    const replacements = (state.supersededBy.get(key) || []).map((k) => {
      const task = state.tasks.get(k);
      return { projectId: task.projectId, taskId: task.id, title: task.title };
    });
    return { status: lifecycle.status === 'active' ? 'superseded' : lifecycle.status, replacements };
  }

  // Reasons a dependency holds its dependent, or [] when it is satisfied.
  async function dependencyReasons(key) {
    const reasons = [];
    for (const dep of waitsOn(key, state)) {
      const inCorpus = state.tasks.get(dep.key);
      const task = inCorpus || await external(dep.key, dep.ref);
      const blocker = { ...refOfTask(inCorpus, dep.ref), title: task?.title || dep.title || dep.ref.taskId, via: dep.via };
      if (!task) { reasons.push({ code: 'missing-dependency', blocker }); continue; }
      const retired = supersededInfo(dep.key, task);
      if (retired) {
        reasons.push({ code: 'superseded-dependency', blocker: { ...blocker, status: retired.status }, replacements: retired.replacements });
        continue;
      }
      if (isCompletedTask(task)) continue;
      reasons.push({ code: 'blocked-by', blocker });
    }
    return reasons;
  }

  // A task held by its own dependencies, or by a held parent, holds its children.
  const holdMemo = new Map();
  async function structuralReasons(key, trail = new Set()) {
    if (holdMemo.has(key)) return holdMemo.get(key);
    if (trail.has(key)) return [];
    trail.add(key);
    const reasons = await dependencyReasons(key);
    for (const parent of parentsOf(key, state)) {
      const parentTask = state.tasks.get(parent.key) || await external(parent.key, parent.ref);
      if (!parentTask || isCompletedTask(parentTask)) continue;
      const parentReasons = await structuralReasons(parent.key, trail);
      if (parentReasons.length) {
        reasons.push({ code: 'parent-held', blocker: { ...refOfTask(state.tasks.get(parent.key), parent.ref), title: parentTask.title || parent.title }, parentReasons: parentReasons.map((r) => r.code) });
      }
    }
    trail.delete(key);
    holdMemo.set(key, reasons);
    return reasons;
  }

  const ready = [];
  const held = [];
  for (const [key, task] of state.tasks) {
    if (isCompletedTask(task)) continue;
    if (notes.has(task.projectId)) continue;
    if (projectId && task.projectId !== projectId && task.projectName !== projectId) continue;
    const item = {
      projectId: task.projectId,
      taskId: task.id,
      title: task.title,
      ...(task.priority !== undefined ? { priority: task.priority } : {}),
      ...(task.dueDate ? { dueDate: task.dueDate } : {}),
    };
    const reasons = [];
    const lifecycle = lifecycleForKey(key, state);
    if (!lifecycle.valid) reasons.push({ code: 'inactive', lifecycle: lifecycle.reasons });
    reasons.push(...await structuralReasons(key));
    const claim = claimStatus(state.metadata.get(key)?.claim, { now: at });
    if (claim.claimed) item.claim = claim;
    const ownClaim = claim.live && agent && claim.agent === agent;
    if (claim.live && !ownClaim && !includeClaimed) reasons.push({ code: 'claimed', agent: claim.agent, ...(claim.expiresAt ? { expiresAt: claim.expiresAt } : {}) });
    if (reasons.length) held.push({ ...item, reasons });
    else ready.push({ ...item, _task: task });
  }
  ready.sort((a, b) => priorityRank(b._task) - priorityRank(a._task)
    || dueRank(a._task) - dueRank(b._task)
    || String(a.title || '').localeCompare(String(b.title || '')));
  for (const item of ready) delete item._task;
  return {
    source: 'ats-links',
    ready,
    held,
    complete: sourcesFailed.length === 0 && state.errors.length === 0,
    sourcesFailed,
    ...(state.errors.length ? { metadataErrors: state.errors } : {}),
    evaluatedAt: at.toISOString(),
  };
}

// ---- portable claims ---------------------------------------------------------

async function writeClaim(adapter, projectId, taskId, read, nextClaim) {
  const metadata = parseTaskMetadata(read.content || '');
  const next = { ...metadata, claimGeneration: Math.max(metadata.claimGeneration || 0, metadata.claim?.generation || 0, nextClaim?.generation || 0) };
  if (nextClaim) next.claim = nextClaim; else delete next.claim;
  const content = writeTaskMetadata(read.content || '', next);
  // Precondition: the body is still the one the decision was made on.
  const fresh = await adapter.getTask(projectId, taskId);
  if (contentHash(fresh?.content || '') !== contentHash(read.content || '')) {
    throw claimError('claim-conflict', `${projectId}/${taskId} changed while the claim was being written; nothing was written. Read it again and retry.`);
  }
  await adapter.updateTask(projectId, taskId, { content });
  // Readback: the claim that is stored now is the one this call wrote.
  const back = await adapter.getTask(projectId, taskId);
  const stored = parseTaskMetadata(back?.content || '').claim;
  const same = nextClaim
    ? stored && stored.agent === nextClaim.agent && stored.generation === nextClaim.generation
    : !stored;
  if (!same) {
    const holder = stored ? `${stored.agent} (generation ${stored.generation})` : 'nobody';
    throw claimError('claim-lost', `${projectId}/${taskId}: another write won the race; the task is now held by ${holder}.`);
  }
  return back;
}

function taskSummary(task, projectId, taskId) {
  return { projectId: task?.projectId || projectId, taskId: task?.id || taskId, title: task?.title };
}

function requireAgent(agent) {
  if (typeof agent !== 'string' || !agent.trim()) throw new Error('A claim needs --agent NAME or ATS_AGENT_ID.');
  return agent.trim();
}

function checkGeneration(current, generation) {
  if (generation === undefined || generation === null) return;
  if (Number(generation) !== current.generation) {
    throw claimError('claim-stale-generation', `Refused: generation ${generation} is no longer current; the claim is at generation ${current.generation}. Nothing was written.`);
  }
}

/**
 * Claim a task for `agent`. A live claim by another agent refuses; an expired
 * one is taken over with the next generation; the same agent's live claim is
 * kept (a safe retry).
 */
export async function claimTask(adapter, { projectId, taskId }, { agent, leaseMs, now } = {}) {
  const who = requireAgent(agent);
  const at = asDate(now);
  const read = await adapter.getTask(projectId, taskId);
  if (isCompletedTask(read)) throw claimError('claim-completed', `${projectId}/${taskId} is completed; there is nothing to claim.`);
  const metadata = parseTaskMetadata(read.content || '');
  const current = metadata.claim;
  const status = claimStatus(current, { now: at });
  if (status.live && current.agent !== who) {
    const until = current.expiresAt ? ` until ${current.expiresAt}` : '';
    throw claimError('claim-held', `Refused: ${projectId}/${taskId} is claimed by ${current.agent}${until} (generation ${current.generation}). Nothing was written.`);
  }
  if (status.live && current.agent === who) {
    return { task: taskSummary(read, projectId, taskId), action: 'retained', claim: current };
  }
  const claim = {
    agent: who,
    claimedAt: at.toISOString(),
    ...(leaseMs ? { expiresAt: new Date(at.getTime() + leaseMs).toISOString() } : {}),
    generation: Math.max(current?.generation || 0, metadata.claimGeneration || 0) + 1,
  };
  const back = await writeClaim(adapter, projectId, taskId, read, claim);
  return {
    task: taskSummary(back, projectId, taskId),
    action: status.expired ? 'taken-over' : 'claimed',
    claim,
    ...(status.expired ? { previous: current } : {}),
  };
}

/** Extend the caller's own live claim (a heartbeat). */
export async function renewClaim(adapter, { projectId, taskId }, { agent, leaseMs, generation, now } = {}) {
  const who = requireAgent(agent);
  if (!leaseMs) throw new Error('Renewing a claim needs --lease DURATION.');
  const at = asDate(now);
  const read = await adapter.getTask(projectId, taskId);
  const current = parseTaskMetadata(read.content || '').claim;
  const status = claimStatus(current, { now: at });
  if (!status.live || current.agent !== who) {
    throw claimError('not-claimed', `Refused: ${who} holds no live claim on ${projectId}/${taskId}. Nothing was written.`);
  }
  checkGeneration(current, generation);
  const claim = { ...current, expiresAt: new Date(at.getTime() + leaseMs).toISOString() };
  const back = await writeClaim(adapter, projectId, taskId, read, claim);
  return { task: taskSummary(back, projectId, taskId), action: 'renewed', claim };
}

/** Give up the caller's own claim (live or expired). */
export async function releaseClaim(adapter, { projectId, taskId }, { agent, generation } = {}) {
  const who = requireAgent(agent);
  const read = await adapter.getTask(projectId, taskId);
  const current = parseTaskMetadata(read.content || '').claim;
  if (!current) return { task: taskSummary(read, projectId, taskId), action: 'none', claim: null };
  if (current.agent !== who) {
    throw claimError('claim-held', `Refused: ${projectId}/${taskId} is claimed by ${current.agent}, not ${who}. Nothing was written.`);
  }
  checkGeneration(current, generation);
  const back = await writeClaim(adapter, projectId, taskId, read, null);
  return { task: taskSummary(back, projectId, taskId), action: 'released', previous: current };
}

/**
 * Claim the first ready task for `agent`. A task another agent wins first is
 * skipped and the next one tried, up to `attempts` tasks.
 */
export async function claimNextReady(adapter, { agent, leaseMs, projectId, now, attempts = 5 } = {}) {
  const who = requireAgent(agent);
  const work = await readyWork(adapter, { projectId, agent: who, now });
  const lost = [];
  for (const item of work.ready.slice(0, attempts)) {
    try {
      const result = await claimTask(adapter, item, { agent: who, leaseMs, now });
      return { ...result, ready: work.ready.length, complete: work.complete, ...(lost.length ? { skipped: lost } : {}) };
    } catch (err) {
      if (!['claim-held', 'claim-conflict', 'claim-lost'].includes(err.code)) throw err;
      lost.push({ projectId: item.projectId, taskId: item.taskId, code: err.code });
    }
  }
  return { action: 'none', claim: null, ready: work.ready.length, complete: work.complete, ...(lost.length ? { skipped: lost } : {}) };
}
