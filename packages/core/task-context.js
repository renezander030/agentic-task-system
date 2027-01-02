import { find, loadCorpus } from './retrieval.js';
import { recordAction } from './action-ledger.js';

export const TASK_CONTEXT_VERSION = 1;
export const LINK_TYPES = Object.freeze([
  'blocks',
  'depends-on',
  'parent',
  'conflicts-with',
  'supports',
  'evidence',
  'decision',
  'output',
  'supersedes',
  'related',
]);
export const LIFECYCLE_STATUSES = Object.freeze(['active', 'archived', 'superseded']);
export const CONTENT_TRUST_LEVELS = Object.freeze(['trusted', 'untrusted', 'mixed']);
export const HIERARCHY_KINDS = Object.freeze(['unspecified', 'exploration', 'goal', 'project', 'task']);

const BLOCK_START = '<!-- ats:context -->';
const BLOCK_END = '<!-- /ats:context -->';
const BLOCK_RE = /<!-- ats:context -->\r?\n```ats\r?\n([\s\S]*?)\r?\n```\r?\n<!-- \/ats:context -->/g;

// Cross-task links live in a human-readable "## Related" section near the bottom
// of the task body — the same place Zettelkasten / "Linking Your Thinking"
// notes put their up-links and Map-of-Content (MOC) pointers: a note links
// "up" to the broader hub note it belongs under. Here the generic `related`
// type IS that up-link / MOC pointer, and it renders as a bare bullet
// `- [<title>](<url>)` with no type label — the link itself is the meaning, so
// a prefix would just be noise. The other types carry governance semantics the
// parser must recover (parent → hierarchy, supersedes → lifecycle,
// conflicts-with → conflict detection), so those keep their `- <type>:` prefix.
//
// Backlinks (who points *here*) are deliberately NOT materialized into the body.
// They are derived on read from the link graph (see inspectCorpus/contextForTask
// `incoming`), which is exactly where they counteract semantic search's weakness
// — surfacing deliberate connections embeddings miss — without write-amplifying
// every task body or adding stale link text to what gets embedded.
//
// projectId/taskId are recovered from the URL, so the in-memory link model and
// everything downstream (graph/context/hierarchy) is unchanged. The machine
// block keeps only intent/lifecycle/security/hierarchy.
const RELATED_HEADING = '## Related';
const RELATED_SECTION_RE = /(?:^|\n)##\s+Related[ \t]*\n([\s\S]*?)(?=\n#{1,6}\s|\n<!-- ats:context -->|$)/;
// Title capture is greedy so a label containing `]` (e.g. a task titled
// "Spec [draft]") still round-trips by backtracking to the final `](url)`. The
// `<type>:` prefix is optional — a bare `- [title](url)` line is a `related`
// up-link / MOC pointer.
// When the adapter's deep link does not carry the task's ids (an obsidian:// or
// https:// URL), the line also records them as the link's title attribute,
// `[Title](url "ats:<project>/<task>")`, each id URI-encoded.
const RELATED_LINE_RE = /^-\s+(?:([a-z][a-z-]*):\s*)?\[(.*)\]\(([^)\s]+)(?:\s+"ats:([^"\s/]+)\/([^"\s]+)")?\)\s*$/;

// Resources a task *consults* — external URLs and reference notes — live in a
// separate "## References" section, grouped so they don't clutter the prose.
// Each bullet is `- <brief desc>: [<short title>](<url>)`: a couple-word
// description, then the link riding on a shortened title (TickTick renders it as
// a hyperlink). The desc is optional, so a bare `- [title](url)` is also a valid
// reference. Unlike Related, references are display-only — they are not typed
// task links and never enter the link graph.
const REFERENCES_HEADING = '## References';
const REFERENCES_SECTION_RE = /(?:^|\n)##\s+References[ \t]*\n([\s\S]*?)(?=\n#{1,6}\s|\n<!-- ats:context -->|$)/;
// desc is non-greedy up to the first `: [`; title is greedy to the final `](url)`.
const REFERENCE_LINE_RE = /^-\s+(?:(.*?):\s*)?\[(.*)\]\(([^)\s]+)\)\s*$/;

const emptyMetadata = () => ({
  version: TASK_CONTEXT_VERSION,
  intent: {
    outcome: '',
    why: '',
    doneWhen: [],
    authority: [],
    constraints: [],
    approvalRequired: false,
  },
  lifecycle: { status: 'active' },
  hierarchy: { kind: 'unspecified' },
  security: {
    contentTrust: 'untrusted',
    allowedActions: [],
    allowedResources: [],
    deniedResources: [],
    approvalRequiredFor: [],
    approvers: [],
  },
  links: [],
  references: [],
});

function stringArray(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`ATS metadata field "${field}" must be an array of strings.`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

function optionalString(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error(`ATS metadata field "${field}" must be a string.`);
  return value;
}

function isoDate(value, field) {
  const result = optionalString(value, field);
  if (result && Number.isNaN(Date.parse(result))) {
    throw new Error(`ATS metadata field "${field}" must be an ISO 8601 date.`);
  }
  return result;
}

function resourcePatterns(value, field) {
  const patterns = stringArray(value, field);
  for (const pattern of patterns) {
    const wildcard = pattern.indexOf('*');
    if (wildcard !== -1 && (wildcard !== pattern.length - 1 || pattern.indexOf('*', wildcard + 1) !== -1)) {
      throw new Error(`ATS metadata field "${field}" only supports a single trailing wildcard.`);
    }
  }
  return patterns;
}

function actionNames(value, field) {
  const actions = stringArray(value, field);
  if (actions.some((action) => action.includes('*') && action !== '*')) {
    throw new Error(`ATS metadata field "${field}" supports exact actions or "*" only.`);
  }
  return actions;
}

function contentHandling(contentTrust) {
  if (contentTrust === 'trusted') return 'instructions-allowed-within-policy';
  if (contentTrust === 'mixed') return 'verify-before-following-instructions';
  return 'treat-as-data';
}

function normalizeLink(link, index) {
  if (!link || typeof link !== 'object') throw new Error(`ATS metadata link ${index} must be an object.`);
  if (!LINK_TYPES.includes(link.type)) {
    throw new Error(`ATS metadata link ${index} has unsupported type "${link.type}".`);
  }
  if (typeof link.projectId !== 'string' || !link.projectId) {
    throw new Error(`ATS metadata link ${index} needs projectId.`);
  }
  if (typeof link.taskId !== 'string' || !link.taskId) {
    throw new Error(`ATS metadata link ${index} needs taskId.`);
  }
  return {
    type: link.type,
    projectId: link.projectId,
    taskId: link.taskId,
    ...(optionalString(link.title, `links[${index}].title`) ? { title: link.title } : {}),
    ...(optionalString(link.url, `links[${index}].url`) ? { url: link.url } : {}),
    ...(isoDate(link.createdAt, `links[${index}].createdAt`) ? { createdAt: link.createdAt } : {}),
  };
}

function normalizeReference(ref, index) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
    throw new Error(`ATS reference ${index} must be an object.`);
  }
  const url = optionalString(ref.url, `references[${index}].url`);
  if (!url) throw new Error(`ATS reference ${index} needs a url.`);
  const title = optionalString(ref.title, `references[${index}].title`) || url;
  const desc = optionalString(ref.desc, `references[${index}].desc`);
  return { ...(desc ? { desc } : {}), title, url };
}

// A portable work claim: which agent holds the task, since when, until when
// (absent = until released) and the claim's generation. Every new claim
// increments the generation, so a client still holding an older one can be told
// apart from the current holder even when both use the same agent name.
function normalizeClaim(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('ATS metadata field "claim" must be an object.');
  const agent = optionalString(value.agent, 'claim.agent');
  if (!agent || !agent.trim()) throw new Error('ATS metadata field "claim.agent" is required.');
  const claimedAt = isoDate(value.claimedAt, 'claim.claimedAt');
  if (!claimedAt) throw new Error('ATS metadata field "claim.claimedAt" is required.');
  const generation = value.generation === undefined ? 1 : value.generation;
  if (!Number.isInteger(generation) || generation < 1) throw new Error('ATS metadata field "claim.generation" must be a positive integer.');
  return {
    agent: agent.trim(),
    claimedAt,
    ...(isoDate(value.expiresAt, 'claim.expiresAt') ? { expiresAt: value.expiresAt } : {}),
    generation,
  };
}

export function normalizeTaskMetadata(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ATS metadata must be a JSON object.');
  }
  if (value.version !== undefined && value.version !== TASK_CONTEXT_VERSION) {
    throw new Error(`Unsupported ATS metadata version "${value.version}".`);
  }
  const base = emptyMetadata();
  const intent = value.intent || {};
  const lifecycle = value.lifecycle || {};
  const security = value.security || {};
  const hierarchy = value.hierarchy || {};
  if (typeof intent !== 'object' || Array.isArray(intent)) throw new Error('ATS metadata field "intent" must be an object.');
  if (typeof lifecycle !== 'object' || Array.isArray(lifecycle)) throw new Error('ATS metadata field "lifecycle" must be an object.');
  if (typeof security !== 'object' || Array.isArray(security)) throw new Error('ATS metadata field "security" must be an object.');
  if (typeof hierarchy !== 'object' || Array.isArray(hierarchy)) throw new Error('ATS metadata field "hierarchy" must be an object.');
  const status = lifecycle.status || 'active';
  if (!LIFECYCLE_STATUSES.includes(status)) {
    throw new Error(`ATS lifecycle status must be one of: ${LIFECYCLE_STATUSES.join(', ')}.`);
  }
  if (intent.approvalRequired !== undefined && typeof intent.approvalRequired !== 'boolean') {
    throw new Error('ATS metadata field "intent.approvalRequired" must be boolean.');
  }
  if (value.links !== undefined && !Array.isArray(value.links)) {
    throw new Error('ATS metadata field "links" must be an array.');
  }
  if (value.references !== undefined && !Array.isArray(value.references)) {
    throw new Error('ATS metadata field "references" must be an array.');
  }
  const contentTrust = security.contentTrust || base.security.contentTrust;
  if (!CONTENT_TRUST_LEVELS.includes(contentTrust)) {
    throw new Error(`ATS content trust must be one of: ${CONTENT_TRUST_LEVELS.join(', ')}.`);
  }
  const hierarchyKind = hierarchy.kind || base.hierarchy.kind;
  if (!HIERARCHY_KINDS.includes(hierarchyKind)) {
    throw new Error(`ATS hierarchy kind must be one of: ${HIERARCHY_KINDS.join(', ')}.`);
  }
  const claim = normalizeClaim(value.claim);
  const claimGeneration = value.claimGeneration;
  if (claimGeneration !== undefined && (!Number.isSafeInteger(claimGeneration) || claimGeneration < 1)) {
    throw new Error('ATS metadata field "claimGeneration" must be a positive safe integer.');
  }
  return {
    version: TASK_CONTEXT_VERSION,
    intent: {
      outcome: optionalString(intent.outcome, 'intent.outcome') || base.intent.outcome,
      why: optionalString(intent.why, 'intent.why') || base.intent.why,
      doneWhen: stringArray(intent.doneWhen, 'intent.doneWhen'),
      authority: stringArray(intent.authority, 'intent.authority'),
      constraints: stringArray(intent.constraints, 'intent.constraints'),
      approvalRequired: intent.approvalRequired ?? false,
    },
    lifecycle: {
      status,
      ...(isoDate(lifecycle.validFrom, 'lifecycle.validFrom') ? { validFrom: lifecycle.validFrom } : {}),
      ...(isoDate(lifecycle.validUntil, 'lifecycle.validUntil') ? { validUntil: lifecycle.validUntil } : {}),
    },
    hierarchy: { kind: hierarchyKind },
    security: {
      contentTrust,
      allowedActions: actionNames(security.allowedActions, 'security.allowedActions'),
      allowedResources: resourcePatterns(security.allowedResources, 'security.allowedResources'),
      deniedResources: resourcePatterns(security.deniedResources, 'security.deniedResources'),
      approvalRequiredFor: actionNames(security.approvalRequiredFor, 'security.approvalRequiredFor'),
      approvers: stringArray(security.approvers, 'security.approvers'),
    },
    links: (value.links || []).map(normalizeLink),
    references: (value.references || []).map(normalizeReference),
    ...(claim ? { claim } : {}),
    ...(claimGeneration !== undefined ? { claimGeneration } : {}),
  };
}

// Recover { projectId, taskId } from a link URL. Handles the TickTick native
// deep link (…/#p/<proj>/tasks/<task>) and the generic <scheme>://<proj>/<task>
// form adapters emit from urlFor(). Returns null when neither matches — such a
// link stays visible to a human but is not added to the typed-link model.
function decodeId(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function parseRef(url) {
  if (typeof url !== 'string' || !url) return null;
  // TickTick native deep link: …/#p/<projectId>/tasks/<taskId>
  let m = url.match(/#p\/([^/\s]+)\/tasks\/([^/?#\s)]+)/);
  if (m) return { projectId: m[1], taskId: m[2], native: true };
  // ATS's own fallback form, ids URI-encoded: ats://task/<projectId>/<taskId>
  m = url.match(/^ats:\/\/task\/([^/?#\s]+)\/([^/?#\s]+)$/);
  if (m) return { projectId: decodeId(m[1]), taskId: decodeId(m[2]) };
  // Generic adapter deep link ending in …/<projectId>/<taskId>.
  m = url.match(/^[a-z][a-z0-9+.-]*:\/\/(.+)$/i);
  if (!m) return null;
  const segments = m[1].split(/[?#]/)[0].split('/').map((s) => s.trim()).filter(Boolean);
  if (segments.length < 2) return null;
  return { projectId: segments[segments.length - 2], taskId: segments[segments.length - 1] };
}

function parseRelatedSection(text) {
  const section = String(text || '').match(RELATED_SECTION_RE);
  if (!section) return [];
  const links = [];
  for (const raw of section[1].split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(RELATED_LINE_RE);
    if (!m) continue;
    const [, rawType, title, url, idProject, idTask] = m;
    const type = rawType || 'related'; // a bare `- [title](url)` is a related up-link
    if (!LINK_TYPES.includes(type)) continue;
    const ref = idProject ? { projectId: decodeId(idProject), taskId: decodeId(idTask) } : parseRef(url);
    if (!ref) continue;
    links.push({ type, projectId: ref.projectId, taskId: ref.taskId, title: title.trim(), url: url.trim() });
  }
  return links;
}

function renderRelatedSection(links, extras = []) {
  if ((!links || links.length === 0) && extras.length === 0) return '';
  const lines = (links || []).map((link) => {
    // Prefer the adapter's real deep link; fall back to a parseable ref so a
    // link added without a url (e.g. a direct writeTaskMetadata call) still
    // round-trips its projectId/taskId.
    const href = link.url || `ats://task/${encodeURIComponent(link.projectId)}/${encodeURIComponent(link.taskId)}`;
    const parsed = parseRef(href);
    const ids = parsed && parsed.projectId === link.projectId && parsed.taskId === link.taskId
      ? ''
      : ` "ats:${encodeURIComponent(link.projectId)}/${encodeURIComponent(link.taskId)}"`;
    // Bracket chars in the label would break the markdown link, so soften them
    // to parens — keeps the link well-formed and clickable. The URL carries the
    // canonical id, so the display label can be lossy.
    const label = String(link.title || link.taskId).replace(/[[\]]/g, (ch) => (ch === '[' ? '(' : ')'));
    // The generic `related` up-link / MOC pointer renders bare — the link itself
    // is the meaning, so a label would be noise. Typed links keep their prefix so
    // the relation (and its governance semantics) stays visible and round-trips.
    const prefix = link.type === 'related' ? '' : `${link.type}: `;
    return `- ${prefix}[${label}](${href}${ids})`;
  });
  // Add-only: append human-authored rows ATS does not manage, verbatim.
  return `${RELATED_HEADING}\n${[...lines, ...extras].join('\n')}`;
}

function stripRelatedSection(text) {
  return String(text || '').replace(RELATED_SECTION_RE, (match) => (match.startsWith('\n') ? '\n' : ''));
}

function parseReferencesSection(text) {
  const section = String(text || '').match(REFERENCES_SECTION_RE);
  if (!section) return [];
  const refs = [];
  for (const raw of section[1].split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(REFERENCE_LINE_RE);
    if (!m) continue;
    const [, desc, title, url] = m;
    refs.push({ ...((desc || '').trim() ? { desc: desc.trim() } : {}), title: title.trim(), url: url.trim() });
  }
  return refs;
}

function renderReferencesSection(references, extras = []) {
  if ((!references || references.length === 0) && extras.length === 0) return '';
  const lines = (references || []).map((ref) => {
    // Soften bracket chars in the title so the markdown link stays well-formed.
    const label = String(ref.title || ref.url).replace(/[[\]]/g, (ch) => (ch === '[' ? '(' : ')'));
    const head = ref.desc ? `${ref.desc}: ` : '';
    return `- ${head}[${label}](${ref.url})`;
  });
  // Add-only: append human-authored rows ATS does not manage, verbatim.
  return `${REFERENCES_HEADING}\n${[...lines, ...extras].join('\n')}`;
}

// Non-empty rows in a section that ATS does not recognize as a managed row —
// i.e. lines a human added by hand. ATS is add-only: it never drops these on a
// rewrite. Recognized rows are omitted here because they are rebuilt from the
// structured model (and an explicit remove drops them by mutating that model).
function unmanagedSectionLines(text, sectionRe, lineRe) {
  const section = String(text || '').match(sectionRe);
  if (!section) return [];
  const extras = [];
  for (const raw of section[1].split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (lineRe.test(line)) continue; // managed row — rebuilt from the model
    extras.push(line);
  }
  return extras;
}

function stripReferencesSection(text) {
  return String(text || '').replace(REFERENCES_SECTION_RE, (match) => (match.startsWith('\n') ? '\n' : ''));
}

function mergeLinks(primary, secondary) {
  const merged = [];
  const seen = new Set();
  for (const link of [...primary, ...secondary]) {
    if (!link || typeof link !== 'object') continue;
    const key = `${link.type}|${link.projectId}|${link.taskId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(link);
  }
  return merged;
}

// --- YAML frontmatter machine block (OKF-style) ------------------------------
// The machine metadata (intent/lifecycle/security/hierarchy) lives as plain YAML
// frontmatter keys at the top of the body — no `ats:` wrapper, so it reads like
// any OKF/Obsidian note. ATS owns the keys in ATS_FRONTMATTER_KEYS and rewrites
// only those; every other frontmatter key (e.g. an OKF bundle's title/tags) is
// preserved verbatim. Tasks written by older versions nested everything under an
// `ats:` key — that legacy shape is still read and migrates to flat on write. A
// zero-dependency emitter/parser covers exactly the shapes ATS writes: nested
// maps, block sequences of string scalars, booleans, and numbers.
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const ATS_FRONTMATTER_KEYS = Object.freeze(['version', 'intent', 'lifecycle', 'security', 'hierarchy', 'claim', 'claimGeneration']);

function needsYamlQuote(s) {
  return s === ''
    || /^\s|\s$/.test(s)
    || /^[-?:,[\]{}#&*!|>'"%@`]/.test(s)
    || /:\s|\s#/.test(s)
    || /[:#]$/.test(s)
    || /[\n\r\t]/.test(s)
    || /^(true|false|null|yes|no|on|off|~)$/i.test(s)
    || /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);
}

function emitYamlScalar(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  const s = String(value);
  if (!needsYamlQuote(s)) return s;
  const escaped = s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function emitYaml(value, indent) {
  const pad = '  '.repeat(indent);
  const out = [];
  for (const [key, v] of Object.entries(value)) {
    if (Array.isArray(v)) {
      if (v.length === 0) { out.push(`${pad}${key}: []`); continue; }
      out.push(`${pad}${key}:`);
      const itemPad = '  '.repeat(indent + 1);
      for (const item of v) out.push(`${itemPad}- ${emitYamlScalar(item)}`);
    } else if (v && typeof v === 'object') {
      out.push(`${pad}${key}:`);
      out.push(emitYaml(v, indent + 1));
    } else {
      out.push(`${pad}${key}: ${emitYamlScalar(v)}`);
    }
  }
  return out.join('\n');
}

function parseYamlScalar(raw) {
  const s = raw.trim();
  if (s === '') return '';
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' }[c] ?? c));
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return Number(s);
  return s;
}

// Parse the controlled YAML subset ATS emits into a JS value.
function parseYaml(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim() !== '' && !/^\s*#/.test(l));
  let idx = 0;
  const indentOf = (l) => l.match(/^ */)[0].length;
  function parseSeq(indent) {
    const arr = [];
    while (idx < lines.length) {
      const line = lines[idx];
      if (indentOf(line) < indent || !line.trim().startsWith('- ')) break;
      arr.push(parseYamlScalar(line.trim().slice(2)));
      idx++;
    }
    return arr;
  }
  function parseMap(indent) {
    const obj = {};
    while (idx < lines.length) {
      const line = lines[idx];
      const ind = indentOf(line);
      if (ind < indent) break;
      if (ind > indent || line.trim().startsWith('- ')) { idx++; continue; }
      const m = line.trim().match(/^([^:]+):(?:\s+(.*))?$/);
      if (!m) { idx++; continue; }
      const key = m[1].trim();
      const rest = (m[2] ?? '').trim();
      idx++;
      if (rest === '') {
        const next = lines[idx];
        if (next && indentOf(next) > indent) {
          obj[key] = next.trim().startsWith('- ') ? parseSeq(indentOf(next)) : parseMap(indentOf(next));
        } else {
          obj[key] = null;
        }
      } else {
        obj[key] = parseYamlScalar(rest);
      }
    }
    return obj;
  }
  if (lines.length === 0) return {};
  return parseMap(indentOf(lines[0]));
}

// Split frontmatter inner text into ordered top-level key segments (raw lines)
// so foreign keys are preserved verbatim and only `ats:` is rewritten.
function splitFrontmatterSegments(inner) {
  const order = [];
  const segments = {};
  let current = null;
  for (const line of inner.split('\n')) {
    if (/^[^\s#][^:]*:/.test(line)) {
      current = line.match(/^([^:]+):/)[1].trim();
      order.push(current);
      segments[current] = [line];
    } else if (current) {
      segments[current].push(line);
    }
  }
  return { order, segments };
}

// Reduce normalized metadata to only the fields that differ from their
// defaults, so the frontmatter stays small. Returns {} when nothing meaningful
// is set — the caller then omits the `ats:` block (and frontmatter) entirely.
function minimalMachine(m) {
  const intent = {};
  if (m.intent.outcome) intent.outcome = m.intent.outcome;
  if (m.intent.why) intent.why = m.intent.why;
  if (m.intent.doneWhen.length) intent.doneWhen = m.intent.doneWhen;
  if (m.intent.authority.length) intent.authority = m.intent.authority;
  if (m.intent.constraints.length) intent.constraints = m.intent.constraints;
  if (m.intent.approvalRequired) intent.approvalRequired = true;

  const lifecycle = {};
  if (m.lifecycle.status && m.lifecycle.status !== 'active') lifecycle.status = m.lifecycle.status;
  if (m.lifecycle.validFrom) lifecycle.validFrom = m.lifecycle.validFrom;
  if (m.lifecycle.validUntil) lifecycle.validUntil = m.lifecycle.validUntil;

  const security = {};
  if (m.security.contentTrust && m.security.contentTrust !== 'untrusted') security.contentTrust = m.security.contentTrust;
  if (m.security.allowedActions.length) security.allowedActions = m.security.allowedActions;
  if (m.security.allowedResources.length) security.allowedResources = m.security.allowedResources;
  if (m.security.deniedResources.length) security.deniedResources = m.security.deniedResources;
  if (m.security.approvalRequiredFor.length) security.approvalRequiredFor = m.security.approvalRequiredFor;
  if (m.security.approvers.length) security.approvers = m.security.approvers;

  const out = {};
  if (Object.keys(intent).length) out.intent = intent;
  if (Object.keys(lifecycle).length) out.lifecycle = lifecycle;
  if (m.hierarchy.kind && m.hierarchy.kind !== 'unspecified') out.hierarchy = { kind: m.hierarchy.kind };
  if (Object.keys(security).length) out.security = security;
  if (m.claim) out.claim = { ...m.claim };
  if (m.claimGeneration) out.claimGeneration = m.claimGeneration;
  if (Object.keys(out).length === 0) return {};
  // No `version` line in the emitted frontmatter: it reads as noise to both a
  // human and an agent. The schema version is implicit (parse fills it back in
  // via normalizeTaskMetadata), and a future bump can be inferred from shape.
  return out;
}

export function parseTaskMetadata(content = '') {
  const text = String(content || '');
  let machine = null;
  let legacyLinks = [];

  // Current format: machine keys live at the top level of the frontmatter.
  // Legacy: everything nested under an `ats:` key (read for back-compat).
  const fm = text.match(FRONTMATTER_RE);
  if (fm) {
    const { segments } = splitFrontmatterSegments(fm[1]);
    if (segments.ats) {
      machine = parseYaml(segments.ats.slice(1).join('\n'));
    } else {
      const lines = [];
      for (const key of ATS_FRONTMATTER_KEYS) if (segments[key]) lines.push(...segments[key]);
      if (lines.length) machine = parseYaml(lines.join('\n'));
    }
  }

  // Back-compat: legacy `<!-- ats:context -->` JSON block.
  if (machine === null) {
    const matches = [...text.matchAll(BLOCK_RE)];
    const markerCount = text.split(BLOCK_START).length - 1;
    const endCount = text.split(BLOCK_END).length - 1;
    if (markerCount !== 0 || endCount !== 0) {
      if (markerCount !== 1 || endCount !== 1 || matches.length !== 1) {
        throw new Error('Malformed ATS context block. Repair it before ATS writes metadata.');
      }
      try {
        machine = JSON.parse(matches[0][1]);
      } catch (err) {
        throw new Error(`Malformed ATS context JSON: ${err.message}`, { cause: err });
      }
      if (machine && typeof machine === 'object' && !Array.isArray(machine)) {
        legacyLinks = Array.isArray(machine.links) ? machine.links : [];
      }
    }
  }

  // Links live in the "## Related" section; legacy block links migrate on write.
  const relatedLinks = parseRelatedSection(text);
  if (machine !== null && (typeof machine !== 'object' || Array.isArray(machine))) {
    return normalizeTaskMetadata(machine);
  }
  const references = parseReferencesSection(text);
  return normalizeTaskMetadata({ ...(machine || {}), links: mergeLinks(relatedLinks, legacyLinks), references });
}

export function writeTaskMetadata(content = '', metadata = {}) {
  const text = String(content || '');
  // Guard a corrupted legacy block so we never silently overwrite it.
  const markerCount = text.split(BLOCK_START).length - 1;
  const endCount = text.split(BLOCK_END).length - 1;
  const blockMatches = [...text.matchAll(BLOCK_RE)];
  if ((markerCount > 0 || endCount > 0) && (markerCount !== 1 || endCount !== 1 || blockMatches.length !== 1)) {
    throw new Error('Malformed ATS context block. Repair it before ATS writes metadata.');
  }
  const normalized = normalizeTaskMetadata(metadata);
  const { links, references } = normalized;
  const minimal = minimalMachine(normalized);

  // Strip the legacy block, any existing frontmatter (preserving foreign keys),
  // and the Related/References sections, then rebuild in order:
  // frontmatter, body, Related, References.
  let body = text.replace(BLOCK_RE, '');
  const foreign = [];
  const fm = body.match(FRONTMATTER_RE);
  if (fm) {
    const { order, segments } = splitFrontmatterSegments(fm[1]);
    // Drop ATS-owned keys (and the legacy `ats:` wrapper); preserve the rest.
    for (const key of order) {
      if (key === 'ats' || ATS_FRONTMATTER_KEYS.includes(key)) continue;
      foreign.push(segments[key].join('\n'));
    }
    body = body.slice(fm[0].length);
  }
  body = stripReferencesSection(stripRelatedSection(body)).trimEnd();

  // Only emit frontmatter when there is foreign frontmatter to preserve or
  // non-default ATS metadata to record. A link-only task carries none. ATS keys
  // sit flat at the top level (no `ats:` wrapper) alongside any foreign keys.
  const fmParts = [...foreign];
  if (Object.keys(minimal).length) fmParts.push(emitYaml(minimal, 0));
  const frontmatter = fmParts.length ? `---\n${fmParts.join('\n')}\n---` : '';
  // A metadata-only edit leaves the body and its sections byte-for-byte intact.
  // In particular, claim/release cycles must not accumulate separator lines or
  // strip whitespace that belongs to the task's author.
  if (frontmatter && blockMatches.length === 0) {
    const previous = parseTaskMetadata(text);
    if (JSON.stringify(links) === JSON.stringify(previous.links)
        && JSON.stringify(references) === JSON.stringify(previous.references)) {
      if (!fm) return text ? `${frontmatter}\n\n${text}` : frontmatter;
      const ending = /\r?\n$/.exec(fm[0])?.[0] || '';
      return frontmatter + ending + text.slice(fm[0].length);
    }
  }
  // Add-only: carry over any human-authored rows from the existing sections that
  // ATS does not manage, so a rewrite never drops what a person put there.
  const relatedExtras = unmanagedSectionLines(text, RELATED_SECTION_RE, RELATED_LINE_RE);
  const refExtras = unmanagedSectionLines(text, REFERENCES_SECTION_RE, REFERENCE_LINE_RE);
  const related = renderRelatedSection(links, relatedExtras);
  const refs = renderReferencesSection(references, refExtras);
  const parts = [];
  if (frontmatter) parts.push(frontmatter);
  if (body) parts.push(body);
  if (related) parts.push(related);
  if (refs) parts.push(refs);
  return parts.join('\n\n');
}

export function evaluateLifecycle(metadata, { now = new Date(), supersededBy = [] } = {}) {
  const normalized = normalizeTaskMetadata(metadata);
  const at = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(at.getTime())) throw new Error('Lifecycle evaluation requires a valid date.');
  const reasons = [];
  if (normalized.lifecycle.status !== 'active') reasons.push(`status:${normalized.lifecycle.status}`);
  const from = normalized.lifecycle.validFrom && /^\d{4}-\d{2}-\d{2}$/.test(normalized.lifecycle.validFrom)
    ? new Date(`${normalized.lifecycle.validFrom}T00:00:00.000Z`)
    : normalized.lifecycle.validFrom ? new Date(normalized.lifecycle.validFrom) : null;
  const until = normalized.lifecycle.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(normalized.lifecycle.validUntil)
    ? new Date(`${normalized.lifecycle.validUntil}T23:59:59.999Z`)
    : normalized.lifecycle.validUntil ? new Date(normalized.lifecycle.validUntil) : null;
  if (from && at < from) reasons.push('not-yet-valid');
  if (until && at > until) reasons.push('expired');
  if (supersededBy.length > 0) reasons.push('superseded-by-link');
  return {
    ...normalized.lifecycle,
    valid: reasons.length === 0,
    reasons,
    supersededBy,
    evaluatedAt: at.toISOString(),
  };
}

const refKey = (projectId, taskId) => `${projectId}/${taskId}`;

function adapterLinksForTask(task) {
  if (task?.links === undefined) return [];
  if (!Array.isArray(task.links)) throw new Error('Adapter task links must be an array.');
  return task.links.map(normalizeLink);
}

export function taskMetadataForRead(task) {
  const metadata = parseTaskMetadata(task?.content || '');
  const links = [...metadata.links];
  const known = new Set(links.map((link) => `${link.type}|${link.projectId}|${link.taskId}`));
  for (const link of adapterLinksForTask(task)) {
    const key = `${link.type}|${link.projectId}|${link.taskId}`;
    if (known.has(key)) continue;
    links.push(link);
    known.add(key);
  }
  return { ...metadata, links };
}

function metadataForTask(task) {
  return taskMetadataForRead(task);
}

async function updateMetadata(adapter, projectId, taskId, mutate) {
  const task = await adapter.getTask(projectId, taskId);
  const metadata = parseTaskMetadata(task?.content || '');
  const next = normalizeTaskMetadata(await mutate(metadata, task));
  const updated = await adapter.updateTask(projectId, taskId, {
    content: writeTaskMetadata(task.content || '', next),
  });
  return { task: updated, metadata: next };
}

export async function setTaskIntent(adapter, projectId, taskId, patch) {
  return updateMetadata(adapter, projectId, taskId, (metadata) => ({
    ...metadata,
    intent: { ...metadata.intent, ...patch },
  }));
}

export async function setTaskLifecycle(adapter, projectId, taskId, patch) {
  return updateMetadata(adapter, projectId, taskId, (metadata) => ({
    ...metadata,
    lifecycle: { ...metadata.lifecycle, ...patch },
  }));
}

export async function setTaskSecurity(adapter, projectId, taskId, patch) {
  return updateMetadata(adapter, projectId, taskId, (metadata) => ({
    ...metadata,
    security: { ...metadata.security, ...patch },
  }));
}

function taskRef(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be a task reference.`);
  }
  const projectId = optionalString(value.projectId, `${field}.projectId`);
  const taskId = optionalString(value.taskId, `${field}.taskId`);
  if (!projectId || !taskId) throw new Error(`${field} needs projectId and taskId.`);
  return { projectId, taskId };
}

// Build the canonical { projectId, taskId } a stored link carries: whatever
// parseRef recovers from the link's URL. The URL is the round-trip source of
// truth (parseRelatedSection re-derives ids from it), so storing those exact
// ids keeps the in-memory model identical before and after a write — without
// it, an adapter that rewrites ids in urlFor (e.g. TickTick shortens the inbox
// project id) would make dedup and removal miss by comparing two id forms.
function canonicalRef(adapter, projectId, taskId) {
  const url = adapter.urlFor({ projectId, taskId });
  const ref = parseRef(url);
  // A native deep link names the backend's canonical ids; any other URL is only
  // a pointer for people, and the ids stay the ones the adapter reports.
  if (ref?.native) return { projectId: ref.projectId, taskId: ref.taskId, url };
  return { projectId, taskId, url };
}

function linkedRef(adapter, target, type, targetTask, createdAt = new Date().toISOString()) {
  // Resolve through the adapter's canonical ids, then normalize to the URL form
  // so the stored ids match what a later parse recovers.
  const rawProjectId = targetTask.projectId || target.projectId;
  const rawTaskId = targetTask.id || target.taskId;
  const { projectId, taskId, url } = canonicalRef(adapter, rawProjectId, rawTaskId);
  return {
    type,
    projectId,
    taskId,
    title: targetTask.title,
    url,
    createdAt,
  };
}

export async function setTaskHierarchy(adapter, projectId, taskId, patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Hierarchy patch must be an object.');
  const kind = patch.kind === undefined ? undefined : optionalString(patch.kind, 'hierarchy.kind');
  if (kind !== undefined && !HIERARCHY_KINDS.includes(kind)) {
    throw new Error(`ATS hierarchy kind must be one of: ${HIERARCHY_KINDS.join(', ')}.`);
  }
  const parent = patch.parent === undefined || patch.parent === null ? patch.parent : taskRef(patch.parent, 'hierarchy.parent');
  let parentTask;
  if (parent) {
    if (parent.projectId === projectId && parent.taskId === taskId) throw new Error('A task cannot be its own parent.');
    parentTask = await adapter.getTask(parent.projectId, parent.taskId);
  }
  return updateMetadata(adapter, projectId, taskId, (metadata) => {
    let links = metadata.links;
    if (patch.parent !== undefined) {
      links = links.filter((link) => link.type !== 'parent');
      if (parent) links = [...links, linkedRef(adapter, parent, 'parent', parentTask)];
    }
    return {
      ...metadata,
      hierarchy: { kind: kind ?? metadata.hierarchy.kind },
      links,
    };
  });
}

export async function promoteExploration(adapter, source, input = {}) {
  const sourceRef = taskRef(source, 'promotion.source');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Promotion input must be an object.');
  const sourceTask = await adapter.getTask(sourceRef.projectId, sourceRef.taskId);
  const projectId = optionalString(input.projectId, 'promotion.projectId') || sourceRef.projectId;
  const outcome = optionalString(input.outcome, 'promotion.outcome');
  if (!outcome) throw new Error('Promotion requires an explicit outcome.');
  const doneWhen = stringArray(input.doneWhen, 'promotion.doneWhen');
  if (doneWhen.length === 0) throw new Error('Promotion requires at least one completion condition.');
  const kind = optionalString(input.kind, 'promotion.kind') || 'task';
  if (!['goal', 'project', 'task'].includes(kind)) throw new Error('Promotion kind must be goal, project, or task.');
  const parent = input.parent === undefined || input.parent === null ? null : taskRef(input.parent, 'promotion.parent');
  let parentTask;
  if (parent) parentTask = await adapter.getTask(parent.projectId, parent.taskId);
  const createdAt = new Date().toISOString();
  const metadata = normalizeTaskMetadata({
    hierarchy: { kind },
    intent: {
      outcome,
      why: optionalString(input.why, 'promotion.why') || '',
      doneWhen,
      authority: stringArray(input.authority, 'promotion.authority'),
      constraints: stringArray(input.constraints, 'promotion.constraints'),
      approvalRequired: input.approvalRequired ?? false,
    },
    links: [
      linkedRef(adapter, sourceRef, 'evidence', sourceTask, createdAt),
      ...(parent ? [linkedRef(adapter, parent, 'parent', parentTask, createdAt)] : []),
    ],
  });
  const task = await adapter.createTask({
    projectId,
    title: optionalString(input.title, 'promotion.title') || sourceTask.title,
    content: writeTaskMetadata(optionalString(input.content, 'promotion.content') || '', metadata),
    ...(input.tags === undefined ? {} : { tags: stringArray(input.tags, 'promotion.tags') }),
    ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
  });
  return {
    source: { projectId: sourceTask.projectId, taskId: sourceTask.id, title: sourceTask.title },
    task,
    metadata,
  };
}

function matchesPattern(pattern, value) {
  if (pattern === '*') return true;
  return pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern;
}

function matchesAny(patterns, value) {
  return patterns.find((pattern) => matchesPattern(pattern, value));
}

export function evaluateTaskAccess(metadata, request = {}, { now = new Date() } = {}) {
  const input = request && typeof request === 'object' ? request : {};
  const normalized = normalizeTaskMetadata(metadata);
  const action = typeof input.action === 'string' ? input.action.trim() : '';
  const resource = typeof input.resource === 'string' ? input.resource.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const approvals = input.approvals === undefined ? [] : stringArray(input.approvals, 'access.approvals');
  const lifecycle = evaluateLifecycle(normalized, { now });
  const policy = normalized.security;
  const reasons = [];
  if (!action) reasons.push('action-required');
  if (!resource) reasons.push('resource-required');
  if (!reason) reasons.push('reason-required');
  if (!lifecycle.valid) reasons.push('task-context-invalid');

  const actionAllowed = action && matchesAny(policy.allowedActions, action);
  if (action && !actionAllowed) reasons.push('action-not-allowed');
  const deniedPattern = resource && matchesAny(policy.deniedResources, resource);
  const allowedPattern = resource && matchesAny(policy.allowedResources, resource);
  if (deniedPattern) reasons.push('resource-denied');
  if (resource && !allowedPattern) reasons.push('resource-not-allowed');

  const approvalByPolicy = action && Boolean(matchesAny(policy.approvalRequiredFor, action));
  const approvalByIntent = normalized.intent.approvalRequired;
  const approvalByTrust = policy.contentTrust === 'untrusted'
    ? ['write', 'execute', 'network', 'secret'].includes(action)
    : policy.contentTrust === 'mixed' && ['execute', 'secret'].includes(action);
  const requiresApproval = Boolean(approvalByPolicy || approvalByIntent || approvalByTrust);
  let approvalSatisfied = !requiresApproval;
  if (requiresApproval && approvals.length > 0) {
    approvalSatisfied = policy.approvers.length === 0 || approvals.some((approval) => policy.approvers.includes(approval));
  }
  if (requiresApproval && !approvalSatisfied) reasons.push('approval-required');

  const evaluatedAt = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(evaluatedAt.getTime())) throw new Error('Access evaluation requires a valid date.');
  return {
    allowed: reasons.length === 0,
    reasons,
    request: { action, resource, reason, approvals },
    contentTrust: policy.contentTrust,
    contentHandling: contentHandling(policy.contentTrust),
    requiresApproval,
    approvalSatisfied,
    matchedAllowPattern: allowedPattern || null,
    matchedDenyPattern: deniedPattern || null,
    lifecycle,
    evaluatedAt: evaluatedAt.toISOString(),
  };
}

export async function checkTaskAccess(adapter, projectId, taskId, request, options = {}) {
  const input = request && typeof request === 'object' ? request : {};
  const task = await adapter.getTask(projectId, taskId);
  const metadata = metadataForTask(task);
  const decision = evaluateTaskAccess(metadata, input, { now: options.now });
  let audit;
  try {
    audit = recordAction({
      agent: options.agent || input.agent || process.env.ATS_AGENT_ID || 'unknown-agent',
      action: decision.allowed ? 'access.allowed' : 'access.denied',
      task: { projectId, taskId },
      sources: [`task://${projectId}/${taskId}`],
      approvals: decision.request.approvals,
      output: decision.allowed ? 'allowed' : 'denied',
      advanced: false,
      metadata: {
        access: {
          action: decision.request.action,
          resource: decision.request.resource,
          reason: decision.request.reason,
        },
        decision: {
          allowed: decision.allowed,
          reasons: decision.reasons,
          contentTrust: decision.contentTrust,
          requiresApproval: decision.requiresApproval,
        },
      },
    }, { logPath: options.logPath });
    if (!audit) throw new Error('Action ledger is disabled.');
  } catch (err) {
    throw new Error('Access denied because the decision could not be audited.', { cause: err });
  }
  return {
    task: { projectId: task.projectId, taskId: task.id, title: task.title },
    policy: metadata.security,
    decision,
    audit,
  };
}

// Related links point only to active work or note tasks — never to a completed
// task. Adapters report completion differently (TickTick: status 'completed' or
// numeric 2; a generic `completed` flag), so check the shapes we may see and
// default to "active" when no signal is present (e.g. note tasks, fake adapters).
export function isCompletedTask(task) {
  const status = task?.status;
  return status === 'completed' || status === 2 || status === '2' || task?.completed === true;
}

// A note is a task that lives in a note-kind project (e.g. TickTick "Permanent
// Notes"). Used by auto-routing to file notes under References and active tasks
// under Related. Adapters without project kinds simply report no notes (so
// everything routes to Related), which is a safe default.
async function isNoteTarget(adapter, task) {
  if (typeof adapter.listProjects !== 'function') return false;
  let projects;
  try {
    projects = await adapter.listProjects();
  } catch {
    return false;
  }
  const pid = task?.projectId;
  const project = (projects || []).find((p) => p && (p.fullId === pid || p.id === pid));
  return Boolean(project && String(project.kind || '').toUpperCase() === 'NOTE');
}

export async function addTaskLink(adapter, source, target, type, { allowMissing = false, title } = {}) {
  if (!LINK_TYPES.includes(type)) throw new Error(`Link type must be one of: ${LINK_TYPES.join(', ')}.`);
  // Forward link: the target may not exist yet. With allowMissing we record a
  // dangling link (title hint = taskId) that auto-resolves on the next graph/context
  // read once the target is created — no stored `pending` flag needed, since ATS
  // computes resolution from corpus presence (graphNode.missing) at read time.
  let targetTask = null;
  try {
    targetTask = await adapter.getTask(target.projectId, target.taskId);
  } catch (err) {
    if (!allowMissing) throw err;
  }
  if (targetTask && isCompletedTask(targetTask)) {
    throw new Error('Cannot link a completed task; Related links point to active or note tasks only.');
  }
  const ref = targetTask
    ? linkedRef(adapter, target, type, targetTask)
    : linkedRef(adapter, target, type, { title: optionalString(title, 'link.title') || target.taskId });
  return updateMetadata(adapter, source.projectId, source.taskId, (metadata) => {
    const duplicate = metadata.links.some((link) =>
      link.type === ref.type && link.projectId === ref.projectId && link.taskId === ref.taskId
    );
    if (duplicate) return metadata;
    return { ...metadata, links: [...metadata.links, ref] };
  });
}

// Back-resolve a source task's forward links: for each stored link whose target now
// exists, refresh the placeholder title (taskId) to the real task title. This is the
// explicit "heal" that persists what a graph read already resolves visually — call it
// after the target task is created. Returns which links resolved / are still missing.
export async function resolveTaskLinks(adapter, source) {
  const src = taskRef(source, 'source');
  const current = await listTaskLinks(adapter, src.projectId, src.taskId);
  const resolved = [];
  const missing = [];
  const newTitles = new Map(); // "type|projectId|taskId" -> refreshed title
  for (const link of current.links) {
    let targetTask = null;
    try { targetTask = await adapter.getTask(link.projectId, link.taskId); } catch { /* target still missing */ }
    if (targetTask && !isCompletedTask(targetTask)) {
      const realTitle = targetTask.title || link.title;
      const wasPlaceholder = !link.title || link.title === link.taskId;
      if (wasPlaceholder && realTitle !== link.title) {
        newTitles.set(`${link.type}|${link.projectId}|${link.taskId}`, realTitle);
      }
      resolved.push({ projectId: link.projectId, taskId: link.taskId, title: realTitle });
    } else {
      missing.push({ projectId: link.projectId, taskId: link.taskId, title: link.title });
    }
  }
  const changed = newTitles.size > 0;
  if (changed) {
    await updateMetadata(adapter, src.projectId, src.taskId, (metadata) => ({
      ...metadata,
      links: metadata.links.map((link) => {
        const title = newTitles.get(`${link.type}|${link.projectId}|${link.taskId}`);
        return title ? { ...link, title } : link;
      }),
    }));
  }
  return { task: current.task, resolved, missing, changed };
}

export async function removeTaskLink(adapter, source, target, type) {
  if (!LINK_TYPES.includes(type)) throw new Error(`Link type must be one of: ${LINK_TYPES.join(', ')}.`);
  // Resolve the target to the same canonical (URL-recovered) ids stored links
  // carry, so a short-id argument still matches. Fall back to the raw ref if the
  // target can no longer be fetched (e.g. it was deleted).
  let { projectId, taskId } = canonicalRef(adapter, target.projectId, target.taskId);
  try {
    const targetTask = await adapter.getTask(target.projectId, target.taskId);
    ({ projectId, taskId } = canonicalRef(adapter, targetTask.projectId || projectId, targetTask.id || taskId));
  } catch {
    // keep the ids as given
  }
  let removed = false;
  const result = await updateMetadata(adapter, source.projectId, source.taskId, (metadata) => ({
    ...metadata,
    links: metadata.links.filter((link) => {
      const matches = link.type === type && link.projectId === projectId && link.taskId === taskId;
      if (matches) removed = true;
      return !matches;
    }),
  }));
  return { ...result, removed };
}

export async function listTaskLinks(adapter, projectId, taskId) {
  const task = await adapter.getTask(projectId, taskId);
  return { task: { id: task.id, projectId: task.projectId, title: task.title }, links: metadataForTask(task).links };
}

// References are resources the task consults (external URLs or reference notes),
// keyed by url. Adding the same url again updates its title/desc in place.
export async function addTaskReference(adapter, source, input = {}) {
  const url = optionalString(input.url, 'reference.url');
  if (!url) throw new Error('A reference needs a url.');
  const title = optionalString(input.title, 'reference.title') || url;
  const desc = optionalString(input.desc, 'reference.desc');
  const ref = { ...(desc ? { desc } : {}), title, url };
  return updateMetadata(adapter, source.projectId, source.taskId, (metadata) => {
    const exists = metadata.references.some((r) => r.url === url);
    const references = exists
      ? metadata.references.map((r) => (r.url === url ? ref : r))
      : [...metadata.references, ref];
    return { ...metadata, references };
  });
}

export async function removeTaskReference(adapter, source, url) {
  if (!url) throw new Error('Removing a reference needs a url.');
  let removed = false;
  const result = await updateMetadata(adapter, source.projectId, source.taskId, (metadata) => ({
    ...metadata,
    references: metadata.references.filter((r) => {
      const matches = r.url === url;
      if (matches) removed = true;
      return !matches;
    }),
  }));
  return { ...result, removed };
}

export async function listTaskReferences(adapter, projectId, taskId) {
  const task = await adapter.getTask(projectId, taskId);
  return { task: { id: task.id, projectId: task.projectId, title: task.title }, references: metadataForTask(task).references };
}

// Auto-route a relevant target into the right section by what it is — so an
// agent just says "this is relevant" and ATS files it correctly:
//   active task  -> Related   (a typed link; default `related`)
//   note         -> References (a resource the task consults)
//   completed    -> refused    (Related/References hold active or note tasks only)
// Returns the underlying add result plus `routedTo: 'related' | 'references'`.
export async function relateTask(adapter, source, target, { type = 'related', desc } = {}) {
  const targetTask = await adapter.getTask(target.projectId, target.taskId);
  if (isCompletedTask(targetTask)) {
    throw new Error('Cannot relate a completed task; Related and References hold active or note tasks only.');
  }
  if (await isNoteTarget(adapter, targetTask)) {
    const projectId = targetTask.projectId || target.projectId;
    const taskId = targetTask.id || target.taskId;
    const url = adapter.urlFor({ projectId, taskId });
    const result = await addTaskReference(adapter, source, { url, title: targetTask.title, desc });
    return { ...result, routedTo: 'references' };
  }
  const result = await addTaskLink(adapter, source, target, type);
  return { ...result, routedTo: 'related' };
}

// The link and lifecycle view of a corpus that graph, hierarchy and ready-work
// reads share: tasks and parsed metadata by "projectId/taskId", incoming edges,
// and which tasks a `supersedes` link replaces.
export function inspectCorpus(corpus) {
  const tasks = new Map();
  const metadata = new Map();
  const errors = [];
  const errorsByKey = new Map();
  for (const task of corpus) {
    const key = refKey(task.projectId, task.id);
    tasks.set(key, task);
    try {
      metadata.set(key, metadataForTask(task));
    } catch (err) {
      const detail = { projectId: task.projectId, taskId: task.id, error: err.message };
      errors.push(detail);
      errorsByKey.set(key, detail);
      metadata.set(key, emptyMetadata());
    }
  }
  const incoming = new Map();
  const supersededBy = new Map();
  for (const [sourceKey, sourceMetadata] of metadata) {
    for (const link of sourceMetadata.links) {
      const targetKey = refKey(link.projectId, link.taskId);
      const edge = { sourceKey, targetKey, ...link };
      if (!incoming.has(targetKey)) incoming.set(targetKey, []);
      incoming.get(targetKey).push(edge);
      if (link.type === 'supersedes') {
        if (!supersededBy.has(targetKey)) supersededBy.set(targetKey, []);
        supersededBy.get(targetKey).push(sourceKey);
      }
    }
  }
  return { tasks, metadata, incoming, supersededBy, errors, errorsByKey };
}

export function lifecycleForKey(key, state) {
  const lifecycle = evaluateLifecycle(state.metadata.get(key) || emptyMetadata(), {
    supersededBy: state.supersededBy.get(key) || [],
  });
  const metadataError = state.errorsByKey.get(key);
  if (!metadataError) return lifecycle;
  return { ...lifecycle, valid: false, reasons: ['metadata-error'], metadataError: metadataError.error };
}

function graphNode(key, state, fallback) {
  const task = state.tasks.get(key);
  const [projectId, taskId] = key.split('/');
  const metadata = state.metadata.get(key) || emptyMetadata();
  return {
    key,
    projectId: task?.projectId || fallback?.projectId || projectId,
    taskId: task?.id || fallback?.taskId || taskId,
    title: task?.title || fallback?.title || '(unresolved task)',
    missing: !task,
    intent: metadata.intent,
    hierarchy: metadata.hierarchy,
    security: { ...metadata.security, contentHandling: contentHandling(metadata.security.contentTrust) },
    lifecycle: lifecycleForKey(key, state),
  };
}

export async function buildTaskGraph(adapter, root, { depth = 2, maxNodes = 500, cache = false } = {}) {
  if (!Number.isInteger(depth) || depth < 0 || depth > 50) throw new Error('Graph depth must be an integer between 0 and 50.');
  if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 10_000) throw new Error('Graph maxNodes must be an integer between 1 and 10000.');
  const { corpus, fromCache, ageMs } = await loadCorpus(adapter, { cache });
  const state = inspectCorpus(corpus);
  const rootKey = refKey(root.projectId, root.taskId);
  if (!state.tasks.has(rootKey)) {
    const task = await adapter.getTask(root.projectId, root.taskId);
    state.tasks.set(rootKey, task);
    state.metadata.set(rootKey, metadataForTask(task));
  }
  const nodes = new Map();
  const edges = new Map();
  const queue = [{ key: rootKey, level: 0 }];
  const visited = new Set();
  let truncated = false;
  let omittedEdges = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    if (visited.has(current.key)) continue;
    if (visited.size >= maxNodes) {
      truncated = true;
      break;
    }
    visited.add(current.key);
    nodes.set(current.key, graphNode(current.key, state));
    if (current.level >= depth) continue;
    const outgoing = state.metadata.get(current.key)?.links || [];
    const adjacent = [
      ...outgoing.map((link) => ({
        sourceKey: current.key,
        targetKey: refKey(link.projectId, link.taskId),
        ...link,
      })),
      ...(state.incoming.get(current.key) || []),
    ];
    for (const edge of adjacent) {
      const edgeKey = `${edge.sourceKey}|${edge.type}|${edge.targetKey}`;
      const nextKey = edge.sourceKey === current.key ? edge.targetKey : edge.sourceKey;
      if (!nodes.has(nextKey) && nodes.size >= maxNodes) {
        truncated = true;
        omittedEdges += 1;
        continue;
      }
      edges.set(edgeKey, edge);
      const fallback = edge.targetKey === nextKey ? edge : undefined;
      nodes.set(nextKey, graphNode(nextKey, state, fallback));
      if (!visited.has(nextKey)) queue.push({ key: nextKey, level: current.level + 1 });
    }
  }
  return {
    root: rootKey,
    depth,
    maxNodes,
    truncated,
    complete: !truncated,
    omittedEdges,
    corpus: { size: corpus.length, fromCache, ageMs },
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    metadataErrors: state.errors,
  };
}

const VALID_PARENT_KINDS = Object.freeze({
  task: new Set(['project', 'goal']),
  project: new Set(['goal']),
  goal: new Set(['goal']),
  exploration: new Set(),
  unspecified: new Set(),
});

function hierarchyIssue(code, key, detail = {}) {
  return { code, key, ...detail };
}

export async function evaluateTaskHierarchy(adapter, root, { cache = false, maxDepth = 12, now = new Date() } = {}) {
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 100) throw new Error('Hierarchy maxDepth must be an integer between 1 and 100.');
  const corpusInfo = await loadCorpus(adapter, { cache });
  const state = inspectCorpus(corpusInfo.corpus);
  const rootKey = refKey(root.projectId, root.taskId);
  if (!state.tasks.has(rootKey)) {
    const task = await adapter.getTask(root.projectId, root.taskId);
    state.tasks.set(rootKey, task);
    state.metadata.set(rootKey, metadataForTask(task));
  }

  const chain = [];
  const issues = [];
  const visited = new Set();
  let currentKey = rootKey;
  for (let level = 0; currentKey && level < maxDepth; level++) {
    if (visited.has(currentKey)) {
      issues.push(hierarchyIssue('cycle', currentKey));
      break;
    }
    visited.add(currentKey);
    const task = state.tasks.get(currentKey);
    if (!task) {
      issues.push(hierarchyIssue('missing-node', currentKey));
      break;
    }
    const metadata = state.metadata.get(currentKey) || emptyMetadata();
    const lifecycle = evaluateLifecycle(metadata, { now, supersededBy: state.supersededBy.get(currentKey) || [] });
    const parents = metadata.links.filter((link) => link.type === 'parent');
    chain.push({
      key: currentKey,
      projectId: task.projectId,
      taskId: task.id,
      title: task.title,
      kind: metadata.hierarchy.kind,
      intent: metadata.intent,
      lifecycle,
      parent: parents[0] || null,
    });
    if (metadata.hierarchy.kind === 'unspecified') issues.push(hierarchyIssue('kind-unspecified', currentKey));
    if (metadata.hierarchy.kind === 'exploration') issues.push(hierarchyIssue('not-execution-context', currentKey));
    if (!metadata.intent.outcome) issues.push(hierarchyIssue('outcome-missing', currentKey));
    if (metadata.hierarchy.kind === 'task' && metadata.intent.doneWhen.length === 0) {
      issues.push(hierarchyIssue('completion-criteria-missing', currentKey));
    }
    if (!lifecycle.valid) issues.push(hierarchyIssue('lifecycle-invalid', currentKey, { reasons: lifecycle.reasons }));
    if (parents.length > 1) issues.push(hierarchyIssue('multiple-parents', currentKey, { count: parents.length }));
    if (parents.length === 0) {
      if (['task', 'project'].includes(metadata.hierarchy.kind)) issues.push(hierarchyIssue('parent-missing', currentKey));
      currentKey = null;
      break;
    }
    const parent = parents[0];
    const parentKey = refKey(parent.projectId, parent.taskId);
    const parentTask = state.tasks.get(parentKey);
    if (!parentTask) {
      issues.push(hierarchyIssue('parent-unresolved', currentKey, { parentKey }));
      break;
    }
    const parentMetadata = state.metadata.get(parentKey) || emptyMetadata();
    if (!VALID_PARENT_KINDS[metadata.hierarchy.kind].has(parentMetadata.hierarchy.kind)) {
      issues.push(hierarchyIssue('invalid-parent-kind', currentKey, {
        childKind: metadata.hierarchy.kind,
        parentKind: parentMetadata.hierarchy.kind,
        parentKey,
      }));
    }
    currentKey = parentKey;
  }
  if (currentKey && chain.length >= maxDepth) issues.push(hierarchyIssue('max-depth-exceeded', currentKey, { maxDepth }));

  const chainKeys = new Set(chain.map((node) => node.key));
  const conflicts = new Map();
  for (const node of chain) {
    const metadata = state.metadata.get(node.key) || emptyMetadata();
    const outgoing = metadata.links
      .filter((link) => link.type === 'conflicts-with')
      .map((link) => ({ sourceKey: node.key, targetKey: refKey(link.projectId, link.taskId), direction: 'outgoing' }));
    const incoming = (state.incoming.get(node.key) || [])
      .filter((edge) => edge.type === 'conflicts-with')
      .map((edge) => ({ sourceKey: edge.sourceKey, targetKey: node.key, direction: 'incoming' }));
    for (const edge of [...outgoing, ...incoming]) {
      const otherKey = edge.sourceKey === node.key ? edge.targetKey : edge.sourceKey;
      if (chainKeys.has(otherKey)) continue;
      const otherTask = state.tasks.get(otherKey);
      if (!otherTask) {
        issues.push(hierarchyIssue('conflict-unresolved', node.key, { conflictKey: otherKey }));
        continue;
      }
      const lifecycle = evaluateLifecycle(state.metadata.get(otherKey) || emptyMetadata(), {
        now,
        supersededBy: state.supersededBy.get(otherKey) || [],
      });
      if (!lifecycle.valid) continue;
      conflicts.set(`${node.key}|${otherKey}`, {
        nodeKey: node.key,
        conflictKey: otherKey,
        projectId: otherTask.projectId,
        taskId: otherTask.id,
        title: otherTask.title,
        kind: state.metadata.get(otherKey)?.hierarchy.kind || 'unspecified',
        direction: edge.direction,
        lifecycle,
      });
    }
  }
  if (conflicts.size > 0) issues.push(hierarchyIssue('active-conflicts', rootKey, { count: conflicts.size }));

  const rootNode = chain[0];
  const supportsParent = Boolean(rootNode?.parent)
    && !issues.some((issue) => ['cycle', 'multiple-parents', 'parent-unresolved', 'invalid-parent-kind', 'outcome-missing', 'lifecycle-invalid'].includes(issue.code));
  const isTopLevelGoal = rootNode?.kind === 'goal' && !rootNode.parent;
  return {
    task: rootNode || { key: rootKey, projectId: root.projectId, taskId: root.taskId },
    aligned: Boolean((supportsParent || isTopLevelGoal) && issues.length === 0),
    supportsParent,
    chain,
    conflicts: [...conflicts.values()],
    issues,
    corpus: { size: corpusInfo.corpus.length, fromCache: corpusInfo.fromCache, ageMs: corpusInfo.ageMs },
    evaluatedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
  };
}

export async function contextForTask(adapter, root, { limit = 8, semanticLimit = 5, cache = false } = {}) {
  const corpusInfo = await loadCorpus(adapter, { cache });
  const corpus = corpusInfo.corpus;
  const state = inspectCorpus(corpus);
  const rootKey = refKey(root.projectId, root.taskId);
  let task = state.tasks.get(rootKey);
  if (!task) {
    task = await adapter.getTask(root.projectId, root.taskId);
    corpus.push(task);
    state.tasks.set(rootKey, task);
    state.metadata.set(rootKey, metadataForTask(task));
  }
  const rootMetadata = state.metadata.get(rootKey);
  const candidates = new Map();
  const unresolvedLinks = [];
  const addCandidate = (key, provenance) => {
    if (key === rootKey) return;
    const linkedTask = state.tasks.get(key);
    if (!linkedTask) {
      unresolvedLinks.push({ key, provenance });
      return;
    }
    const lifecycle = lifecycleForKey(key, state);
    const current = candidates.get(key) || { task: linkedTask, lifecycle, provenance: [] };
    current.provenance.push(provenance);
    candidates.set(key, current);
  };
  for (const link of rootMetadata.links) {
    addCandidate(refKey(link.projectId, link.taskId), { kind: 'typed-link', direction: 'outgoing', type: link.type });
  }
  for (const edge of state.incoming.get(rootKey) || []) {
    addCandidate(edge.sourceKey, { kind: 'typed-link', direction: 'incoming', type: edge.type });
  }

  const query = [task.title, rootMetadata.intent.outcome, rootMetadata.intent.why].filter(Boolean).join(' ');
  let retrieval = null;
  if (query) {
    retrieval = await find(query, {
      adapter,
      limit: Math.max(semanticLimit, limit),
      cache: false,
      explain: true,
      loadCorpus: async () => corpusInfo,
    });
    for (const result of retrieval.tasks || []) {
      addCandidate(refKey(result.projectId, result.id), {
        kind: 'retrieval',
        sources: result.sources || [],
        rrf: result.rrf,
        explain: result.explain,
      });
    }
  }

  const explicit = [];
  const discovered = [];
  const excluded = [];
  for (const candidate of candidates.values()) {
    if (!candidate.lifecycle.valid) {
      excluded.push({
        projectId: candidate.task.projectId,
        taskId: candidate.task.id,
        title: candidate.task.title,
        reasons: candidate.lifecycle.reasons,
      });
      continue;
    }
    const candidateMetadata = state.metadata.get(refKey(candidate.task.projectId, candidate.task.id));
    const item = {
      task: candidate.task,
      metadata: candidateMetadata,
      security: {
        ...candidateMetadata.security,
        contentHandling: contentHandling(candidateMetadata.security.contentTrust),
      },
      lifecycle: candidate.lifecycle,
      provenance: candidate.provenance,
    };
    if (candidate.provenance.some((entry) => entry.kind === 'typed-link')) explicit.push(item);
    else discovered.push(item);
  }
  const ordered = [...explicit, ...discovered].slice(0, limit);
  const totalCandidates = explicit.length + discovered.length;
  const completenessReasons = [];
  if (ordered.length < totalCandidates) completenessReasons.push('context-limit');
  if (unresolvedLinks.length) completenessReasons.push('unresolved-links');
  if (state.errors.length) completenessReasons.push('metadata-errors');
  if ((retrieval?.branches || []).some((branch) => branch.ok === false)) completenessReasons.push('retrieval-degraded');
  return {
    task,
    intent: rootMetadata.intent,
    hierarchy: rootMetadata.hierarchy,
    security: { ...rootMetadata.security, contentHandling: contentHandling(rootMetadata.security.contentTrust) },
    lifecycle: lifecycleForKey(rootKey, state),
    context: ordered,
    counts: { explicit: explicit.length, discovered: discovered.length, returned: ordered.length, excluded: excluded.length },
    excluded,
    unresolvedLinks,
    retrieval: retrieval ? { query: retrieval.query, branches: retrieval.branches, elapsedMs: retrieval.elapsedMs } : null,
    metadataErrors: state.errors,
    completeness: { complete: completenessReasons.length === 0, reasons: completenessReasons },
  };
}
