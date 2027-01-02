/**
 * ai-memory bridge: move memory between ai-memory (session-scoped memory for
 * coding agents) and ATS task notes (task-scoped memory).
 *
 * The wire format is the one ai-memory itself exports and ingests: an Open
 * Knowledge Format (OKF) v0.2 bundle, i.e. a directory of markdown concept
 * files with YAML frontmatter and an `index.md` that declares
 * `okf_version: "0.2"`.
 *
 *   - import: `ai-memory export-okf --project P -o p.tar.gz`, unpack it, then
 *     readAiMemoryBundle(dir) + entriesToNote(entries) yields a markdown block
 *     that is appended (never replaces) to one ATS task's notes.
 *   - export: writeAiMemoryBundle(task, outDir) writes an OKF v0.2 bundle that
 *     ai-memory ingests by copying the concept files into a project's wiki
 *     directory (its documented import path) and letting its watcher reindex.
 *
 * No runtime dependency: the frontmatter reader handles the YAML subset OKF
 * pages use (scalars, quoted scalars, inline and block lists, one level of
 * nested maps, and lists of maps such as `sources`).
 */

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const OKF_VERSION = '0.2';

/** OKF types that are bookkeeping, not knowledge, and stay out by default. */
export const AI_MEMORY_SKIPPED_TYPES = Object.freeze(['Session Summary', 'Lint Report', 'Pending Note']);

const RESERVED = new Set(['index.md', 'log.md']);
const MARKER_PREFIX = '<!-- ai-memory:';

function unquote(raw) {
  const s = String(raw).trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

function scalar(raw) {
  const s = String(raw).trim();
  if (/^\[.*\]$/.test(s)) {
    return s.slice(1, -1).split(',').map((item) => unquote(item)).filter((item) => item !== '');
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~' || s === '') return null;
  return unquote(s);
}

const indentOf = (line) => line.length - line.trimStart().length;

/**
 * Parse a leading `--- ... ---` YAML frontmatter block.
 * Returns { data, body, hasFrontmatter }.
 */
export function parseOkfFrontmatter(raw) {
  const text = String(raw).replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text, hasFrontmatter: false };
  const lines = m[1].split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith('#'));
  const data = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    i += 1;
    if (!kv || indentOf(line) !== 0) continue;
    const [, key, rest] = kv;
    if (rest.trim() !== '') { data[key] = scalar(rest); continue; }
    // Nested block: a list (`- ...`) or a map (`key: value`), one level deep.
    const block = [];
    while (i < lines.length && (indentOf(lines[i]) > 0 || /^-\s/.test(lines[i]))) block.push(lines[i++]);
    if (block.length === 0) { data[key] = null; continue; }
    if (/^\s*-(\s|$)/.test(block[0])) {
      const items = [];
      for (const b of block) {
        const item = /^\s*-\s*(.*)$/.exec(b);
        if (item) {
          const inner = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(item[1]);
          items.push(inner ? { [inner[1]]: scalar(inner[2]) } : scalar(item[1]));
          continue;
        }
        const cont = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(b);
        const last = items[items.length - 1];
        if (cont && last && typeof last === 'object' && !Array.isArray(last)) last[cont[1]] = scalar(cont[2]);
      }
      data[key] = items;
    } else {
      const map = {};
      for (const b of block) {
        const inner = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(b);
        if (inner) map[inner[1]] = scalar(inner[2]);
      }
      data[key] = map;
    }
  }
  return { data, body: text.slice(m[0].length), hasFrontmatter: true };
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(abs);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) yield abs;
  }
}

function firstHeading(body) {
  return /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
}

const asString = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * Read an unpacked ai-memory OKF bundle (or any OKF v0.2 bundle).
 * Concept files are pages with frontmatter and a non-empty `type`; reserved
 * `index.md` / `log.md`, frontmatter-less capture files (the `log-YYYY-MM.md`
 * hook ledger) and the bundle root's `_pending/` staging folder are skipped,
 * matching ai-memory's own export rules.
 *
 * @param {string} dir
 * @param {{ types?: string[] }} [opts] keep only these OKF types; default keeps
 *   every type except AI_MEMORY_SKIPPED_TYPES.
 */
export function readAiMemoryBundle(dir, opts = {}) {
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`ai-memory bundle directory not found: ${dir} (unpack an export-okf .tar.gz first: tar -xzf bundle.tar.gz -C DIR)`);
  }
  const wanted = opts.types?.length ? new Set(opts.types.map((t) => t.toLowerCase())) : null;
  const skipped = new Set(AI_MEMORY_SKIPPED_TYPES.map((t) => t.toLowerCase()));
  const entries = [];
  for (const abs of walk(root)) {
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (RESERVED.has(path.posix.basename(rel).toLowerCase())) continue;
    if (rel.split('/')[0] === '_pending') continue;
    const { data, body, hasFrontmatter } = parseOkfFrontmatter(fs.readFileSync(abs, 'utf8'));
    const type = asString(data.type);
    if (!hasFrontmatter || !type) continue;
    if (wanted ? !wanted.has(type.toLowerCase()) : skipped.has(type.toLowerCase())) continue;
    const generated = data.generated && typeof data.generated === 'object' && !Array.isArray(data.generated) ? data.generated : {};
    const tags = Array.isArray(data.tags) ? data.tags.map(String).filter(Boolean) : [];
    entries.push({
      path: rel,
      type,
      title: asString(data.title) || firstHeading(body) || path.posix.basename(rel, '.md'),
      description: asString(data.description) || asString(data.summary),
      body: body.trim(),
      tags,
      generatedBy: asString(generated.by),
      generatedAt: asString(generated.at),
      sessionId: asString(data.session_id),
      agent: asString(data.agent),
      staleAfter: asString(data.stale_after),
    });
  }
  return entries;
}

// Task backends may convert newlines or trim horizontal whitespace at line ends
// and the end of a note. Keep indentation and internal whitespace as content.
function noteText(text) {
  return String(text).replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();
}

/** The marker an imported entry leaves in the task notes, for idempotent re-imports. */
export function aiMemoryMarker(entry) {
  const content = [entry.type, entry.title, entry.body, entry.description, entry.tags, entry.generatedBy, entry.sessionId, entry.agent, entry.staleAfter];
  const canonical = content.map(value => typeof value === 'string' ? noteText(value) : value);
  const digest = createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
  return `${MARKER_PREFIX}${entry.path}@${entry.generatedAt || 'undated'}#v2:${digest} -->`;
}

// Read only structural markers: the line immediately below an entry title,
// outside code fences. Body examples and quoted markers cannot own an entry.
function importedEntries(notes) {
  const entries = [];
  const lines = notes.split('\n');
  let source;
  let fence;
  let offset = 0;
  let previous;
  let previousOffset = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
    } else if (!fence) {
      const section = /^## ai-memory import(?: from (.*))?$/.exec(line);
      let next = index + 1;
      while (lines[next] === '') next++;
      if (section && /^### /.test(lines[next] || '') && /^<!-- ai-memory:.* -->$/.test(lines[next + 1] || '')) {
        if (entries.length) entries[entries.length - 1].end = offset;
        source = section[1];
      }
      const marker = /^<!-- ai-memory:(.*) -->$/.exec(line);
      if (marker && /^### /.test(previous || '')) {
        if (entries.length && entries[entries.length - 1].end == null) entries[entries.length - 1].end = previousOffset;
        entries.push({ marker: marker[0], payload: marker[1], source, start: previousOffset });
      }
    }
    previous = line;
    previousOffset = offset;
    offset += line.length + 1;
  }
  return entries.map(entry => ({ ...entry, text: notes.slice(entry.start, entry.end).trimEnd() }));
}

/**
 * Compare the latest entry for source/path/date. A canonical digest proves
 * known content; digestless v0.22 entries require complete rendered equality.
 * Personal edits to legacy text append once because their origin is unknown.
 */
export function newAiMemoryEntries(entries, existingNotes = '', { source } = {}) {
  const imported = importedEntries(noteText(existingNotes || ''));
  return entries.filter((entry) => {
    const identity = `${entry.path}@${entry.generatedAt || 'undated'}`;
    const latest = imported.findLast(item => (source === undefined || item.source === source)
      && (item.payload === identity || item.payload.startsWith(`${identity}#`)));
    if (!latest) return true;
    if (latest.marker === aiMemoryMarker(entry)) return false;
    // A different canonical digest is a real change, even if its rendered
    // body looks equal (for example a change to non-rendered metadata).
    if (latest.payload.startsWith(`${identity}#v2:`)) return true;
    // v0.22 split raw lines before nesting headings. In CRLF and mixed files
    // that leaves some headings unnested. Compare each historical rendering
    // after normalization, rather than normalizing before the old renderer.
    const body = entry.body || entry.description || '';
    const variants = [body, body.replace(/\r\n/g, '\n'), body.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')];
    const renders = [entryToNote(entry), ...variants.map(text => entryToNote(entry, text))];
    const possibilities = renders.map(rendered => noteText(rendered).replace(aiMemoryMarker(entry), () => latest.marker).split('\n'));
    const stored = latest.text.split('\n');
    // Mixed newline transport can leave any subset of historical headings
    // unnested. Compare each line with its permitted historical rendering.
    return stored.length !== possibilities[0].length || stored.some((line, i) => !possibilities.some(lines => lines.length === stored.length && lines[i] === line));
  });
}

// Demote headings inside an imported page so it nests under its own `###`.
function nestHeadings(body, legacy = false) {
  let fenced = false;
  return (legacy ? body : noteText(body)).split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return line;
    const h = /^(#{1,6})(\s.*)$/.exec(line);
    return h ? `${'#'.repeat(Math.min(6, h[1].length + 3))}${h[2]}` : line;
  }).join('\n');
}

function entryToNote(entry, legacyBody) {
  const prov = [entry.agent && `agent ${entry.agent}`, entry.sessionId && `session ${entry.sessionId}`, entry.generatedAt]
    .filter(Boolean).join(' · ');
  const lines = [`### ${entry.type}: ${entry.title}`, aiMemoryMarker(entry)];
  if (prov) lines.push(`_${prov}_`);
  if (entry.tags.length) lines.push(`Tags: ${entry.tags.join(', ')}`);
  const text = legacyBody ?? (entry.body || entry.description || '');
  if (text) lines.push('', nestHeadings(text, legacyBody !== undefined));
  return lines.join('\n');
}

/**
 * Render entries as one markdown block for a task's notes. Each entry keeps
 * its OKF type, title, provenance and an invisible marker.
 * Returns '' when there is nothing to add.
 */
export function entriesToNote(entries, opts = {}) {
  if (!entries.length) return '';
  const label = opts.source ? ` from ${opts.source}` : '';
  const parts = [`## ai-memory import${label}`];
  parts.push(...entries.map(entry => entryToNote(entry)));
  return parts.join('\n\n');
}

export function slugify(s, fallback = 'task') {
  const slug = String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80).replace(/-+$/, '');
  return slug || fallback;
}

const q = (v) => JSON.stringify(String(v)); // a JSON string is a valid YAML double-quoted scalar

function frontmatter(fields) {
  const out = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (!value.length) continue;
      out.push(`${key}:`);
      for (const item of value) {
        if (item && typeof item === 'object') {
          const [first, ...rest] = Object.entries(item);
          out.push(`  - ${first[0]}: ${q(first[1])}`);
          for (const [k, v] of rest) out.push(`    ${k}: ${q(v)}`);
        } else out.push(`  - ${q(item)}`);
      }
    } else if (typeof value === 'object') {
      out.push(`${key}:`);
      for (const [k, v] of Object.entries(value)) out.push(`  ${k}: ${q(v)}`);
    } else out.push(`${key}: ${q(value)}`);
  }
  out.push('---', '');
  return out.join('\n');
}

/**
 * Write one ATS task as an OKF v0.2 bundle ai-memory can ingest:
 *   OUT/index.md              okf_version "0.2" + listing
 *   OUT/notes/<slug>.md       type Note, title, tags, generated, sources
 *
 * Never overwrites: an existing page at the target path fails the export.
 * @returns {{ dir: string, files: string[] }}
 */
export function writeAiMemoryBundle(task, outDir, opts = {}) {
  if (!task || typeof task !== 'object') throw new Error('writeAiMemoryBundle needs a task.');
  const dir = path.resolve(outDir);
  const title = String(task.title || task.id || 'Untitled task').trim();
  const slug = slugify(title, slugify(task.id));
  const rel = `notes/${slug}.md`;
  const page = path.join(dir, 'notes', `${slug}.md`);
  if (fs.existsSync(page)) throw new Error(`Refusing to overwrite ${page}; export into an empty directory.`);
  const projectId = task.projectId || task.fullProjectId;
  const resource = opts.url || (projectId && task.id ? `ats://task/${encodeURIComponent(projectId)}/${encodeURIComponent(task.id)}` : undefined);
  const at = opts.now || task.modifiedTime || task.updatedAt || new Date().toISOString();
  const body = String(task.content || '').trim();
  const description = body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  const tags = Array.isArray(task.tags) ? task.tags.map(String).filter(Boolean) : [];
  const pageText = frontmatter({
    type: 'Note',
    title,
    ...(description ? { description: description.slice(0, 280) } : {}),
    tags,
    generated: { by: `process:ats/${opts.version || 'unknown'}`, at },
    ...(resource ? { sources: [{ resource, author: 'process:ats' }] } : {}),
  }) + `\n# ${title}\n${body ? `\n${body}\n` : ''}`;
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.ats-export.lock');
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Another ATS export is using ${dir}.`, { cause: error });
  }
  try {
    fs.mkdirSync(path.dirname(page), { recursive: true });
    const index = path.join(dir, 'index.md');
    const link = `* [${title.replace(/[[\]]/g, '')}](${rel})\n`;
    fs.writeFileSync(page, pageText, { flag: 'wx' });
    try {
      if (!fs.existsSync(index)) {
        fs.writeFileSync(index, `${frontmatter({ okf_version: OKF_VERSION })}\n# ATS export\n\n${link}`, { flag: 'wx' });
      } else {
        fs.appendFileSync(index, link);
      }
    } catch (error) {
      fs.unlinkSync(page);
      throw error;
    }
  } finally {
    fs.rmdirSync(lock);
  }
  return { dir, files: [rel, 'index.md'] };
}
