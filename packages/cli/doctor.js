/**
 * `ats doctor` — environment + adapter diagnostics.
 *
 * Answers "why isn't retrieval working?" without a stack trace: resolves the
 * active adapter, validates the contract, checks auth, reports optional
 * capabilities + corpus-cache state, and confirms core retrieval can run.
 * Adapter-specific probes (e.g. a vector index) are surfaced opportunistically
 * if the adapter exposes them, but nothing here is store-specific.
 */
import { validateAdapter, adapterCapabilities, find as coreFind } from '@reneza/ats-core';
import { meta as corpusMeta } from '@reneza/ats-core/corpus-cache';

const pass = (detail) => ({ status: 'pass', detail });
const warn = (detail) => ({ status: 'warn', detail });
const fail = (detail) => ({ status: 'fail', detail });
const info = (detail) => ({ status: 'info', detail });

async function probe(run, ms, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * @param {object} args
 * @param {() => Promise<object>} args.loadAdapter - resolves + imports the active adapter
 * @param {{ pkg: string, origin: string }} args.adapterSource
 * @param {string} args.configPath
 * @param {number} [args.probeMs=4000] - deadline for each runtime diagnostic
 * @param {number} [args.importMs=4000] - independent adapter-loading deadline
 * @param {string} args.nodeVersion
 * @returns {Promise<{ ok: boolean, checks: Array<{ id, label, status, detail }> }>}
 */
export async function runDoctor({ loadAdapter, adapterSource, configPath, nodeVersion, probeMs = 4000, importMs = 4000 }) {
  if (!Number.isFinite(probeMs) || probeMs <= 0) throw new Error('Doctor probe timeout must be positive.');
  if (!Number.isFinite(importMs) || importMs <= 0) throw new Error('Doctor import timeout must be positive.');
  const checks = [];
  const add = (id, label, result) => checks.push({ id, label, ...result });

  add('node', 'Node.js runtime', info(nodeVersion));
  add(
    'adapter-config',
    'Active adapter resolution',
    pass(`${adapterSource.pkg}  (from ${adapterSource.origin})`)
  );
  add('config-path', 'Config file', info(configPath));

  let adapter = null;
  try {
    // A short service-probe deadline must not turn module-loading latency
    // into an adapter failure. Keep hanging imports bounded independently.
    adapter = await probe(loadAdapter, importMs, 'Adapter import');
    add('adapter-load', 'Adapter import', pass(`imported ${adapterSource.pkg}`));
  } catch (e) {
    add('adapter-load', 'Adapter import', fail(e?.message || String(e)));
  }

  if (adapter) {
    try {
      validateAdapter(adapter);
      add('adapter-shape', 'Adapter implements the contract', pass('all required methods present'));
    } catch (e) {
      add('adapter-shape', 'Adapter implements the contract', fail(e?.message || String(e)));
    }

    // Auth.
    try {
      const status = await probe(() => adapter.authStatus(), probeMs, 'Authentication');
      if (status?.authenticated) {
        add('auth', 'Authentication', pass(status.expiresIn ? `valid (expires ${status.expiresIn})` : 'authenticated'));
      } else {
        add('auth', 'Authentication', warn(status?.message || 'not authenticated — run `ats auth login`'));
      }
    } catch (e) {
      add('auth', 'Authentication', warn(`authStatus() threw: ${e?.message || e}`));
    }

    // Optional capabilities.
    const caps = adapterCapabilities(adapter);
    const on = Object.entries(caps).filter(([, v]) => v).map(([k]) => k);
    add('capabilities', 'Optional capabilities', info(on.length ? on.join(', ') : 'none (keyword + RRF only)'));

    // Adapter-specific vector index, if the adapter exposes one.
    const vectorStatus = adapter.__ext?.tasks?.vectorStatus;
    if (typeof vectorStatus === 'function') {
      try {
        const vs = await probe(() => vectorStatus(), probeMs, 'Vector index');
        const n = vs?.vectorCount ?? vs?.count ?? vs?.points ?? vs?.indexed;
        add('vector-index', 'Vector index', n != null ? pass(`${n} embedded item(s)`) : info(JSON.stringify(vs)));
      } catch (e) {
        add('vector-index', 'Vector index', warn(`unreachable: ${e?.message || e}`));
      }
    }

    const cacheStatus = adapter.__ext?.cache?.status;
    if (typeof cacheStatus === 'function') {
      try {
        const cs = await probe(() => cacheStatus(), probeMs, 'Adapter cache');
        const ageS = cs.ageMs == null ? '?' : Math.round(cs.ageMs / 1000);
        add('adapter-cache', 'Adapter cache', pass(`${cs.tasks} task(s), ${cs.projects} project(s), ${ageS}s old via ${cs.syncMethod || 'unknown'}`));
      } catch (e) {
        add('adapter-cache', 'Adapter cache', fail(e?.message || String(e)));
      }
    }

    // Core retrieval reachability — a cheap, short-budget query.
    try {
      const res = await probe(() => coreFind('the', { adapter, limit: 1, budgetMs: probeMs, cache: false }), probeMs, 'Core retrieval');
      const healthy = res?.mode === 'find' && !res.degraded;
      add('retrieval', 'Core retrieval', healthy
        ? pass(`fan-out OK (${res.branches.map((b) => b.name).join('+')})`)
        : warn(res.error || `partial retrieval: ${JSON.stringify(res.warnings || res.branches || [])}`));
    } catch (e) {
      add('retrieval', 'Core retrieval', warn(e?.message || String(e)));
    }
  }

  // Corpus cache state (independent of adapter).
  try {
    const m = corpusMeta();
    if (!m.exists) {
      add('cache', 'Corpus cache', info(`empty (${m.path || 'default path'})`));
    } else {
      const ageS = m.ageMs != null ? Math.round(m.ageMs / 1000) : '?';
      const state = !m.stale
        ? ''
        : m.revalidating
          ? ' (stale — background refresh in flight)'
          : m.servable
            ? ' (stale — served instantly by find, refreshed in the background; force with: ats cache sync)'
            : ' (past the stale ceiling — the next find refreshes it first; or: ats cache sync)';
      add('cache', 'Corpus cache', info(`${m.count ?? '?'} item(s), ${ageS}s old${state}`));
    }
  } catch (e) {
    add('cache', 'Corpus cache', info(`unavailable: ${e?.message || e}`));
  }

  const ok = !checks.some((c) => c.status === 'fail');
  const degraded = checks.some((c) => c.status === 'warn' || c.status === 'fail');
  return { ok, degraded, checks };
}

/** Render a doctor report as a readable string. */
export function formatDoctor(report) {
  const mark = { pass: '✔', warn: '!', fail: '✗', info: '·' };
  const lines = report.checks.map((c) => `  ${mark[c.status] || '·'} ${c.label}: ${c.detail}`);
  const verdict = !report.ok ? 'Problems found — see ✗ above.'
    : report.degraded ? 'Checks completed with warnings — see ! above.' : 'All systems go.';
  return ['ats doctor', ...lines, '', verdict].join('\n');
}
