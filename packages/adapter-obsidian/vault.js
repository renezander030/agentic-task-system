/**
 * Obsidian vault primitives for the ATS adapter.
 *
 * A vault is just a folder of markdown files. This module turns that folder
 * into the shapes the ATS contract speaks (Project / Task) and back:
 *
 *   - project   = a folder that directly contains .md files (root folder = ".")
 *   - task      = a single .md file
 *   - task id   = the file path relative to the vault, POSIX, WITHOUT ".md"
 *                 (e.g. "Projects/Deploy runbook") — globally unique, and the
 *                 exact thing the obsidian:// deep link needs.
 *   - projectId = the directory part of that id ("." for vault-root notes)
 *
 * Frontmatter is hand-parsed (no YAML dependency): we only need tags, due, an
 * optional title override, and an optional modified timestamp. The note title
 * defaults to the filename, matching Obsidian's own convention.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createInside, isWithin, listInside, readInside, updateInside } from './vault-file.js';

/** Resolve ~/.config/ats, falling back to legacy ~/.config/akb if present. */
function atsConfigDir() {
  const base = path.join(os.homedir(), '.config');
  const cur = path.join(base, 'ats');
  const legacy = path.join(base, 'akb');
  return !fs.existsSync(cur) && fs.existsSync(legacy) ? legacy : cur;
}

/**
 * Resolve the active vault directory.
 * Priority: opts.vaultDir → ATS_OBSIDIAN_VAULT env → ~/.config/ats/obsidian-vault.
 */
export function resolveVaultDir(opts = {}) {
  const explicit = opts.vaultDir || process.env.ATS_OBSIDIAN_VAULT;
  if (explicit) return path.resolve(explicit);
  const cfg = path.join(atsConfigDir(), 'obsidian-vault');
  if (fs.existsSync(cfg)) {
    const p = fs.readFileSync(cfg, 'utf8').trim();
    if (p) return path.resolve(p);
  }
  throw new Error(
    'No Obsidian vault configured. Set ATS_OBSIDIAN_VAULT=/path/to/vault ' +
      '(or write the path to ~/.config/ats/obsidian-vault).'
  );
}

/** The vault's display name (used in obsidian:// links). */
export function vaultName(dir) {
  return process.env.ATS_OBSIDIAN_VAULT_NAME || path.basename(dir);
}

/** Task id ("Projects/Note") for an absolute .md file path. */
export function idForFile(vaultDir, absFile) {
  const rel = path.relative(vaultDir, absFile).split(path.sep).join('/');
  return rel.replace(/\.md$/i, '');
}

/** The deepest part of a path that exists, counting a dangling link as existing. */
function nearestExisting(target) {
  for (let current = target; ; current = path.dirname(current)) {
    try {
      fs.lstatSync(current);
      return current;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(error.code)) throw error;
      if (path.dirname(current) === current) {
        throw new Error(`Obsidian vault not reachable: ${current} does not exist (looking for ${target})`, { cause: error });
      }
    }
  }
}

/**
 * Guard against path traversal: throw unless `candidate` resolves to the vault
 * root or a path beneath it. Blocks `../`, leading `/`, decoded `..%2f` in
 * ids/titles/`file=` links, and symlinks that lead outside the vault, before any
 * fs read or write derived from user input. The name can change afterwards, so
 * reads and writes go through vault-file.js, which checks the opened file itself.
 * Returns the resolved absolute path so callers can reuse it.
 */
export function assertInsideVault(vaultRoot, candidate) {
  const root = path.resolve(vaultRoot);
  const resolved = path.resolve(root, candidate);
  if (!isWithin(root, resolved)) {
    throw new Error(`Path escapes vault: ${candidate}`);
  }
  // Check the existing ancestor too: lexical containment alone follows links
  // outside the vault when reading a note or creating a nested project.
  const ancestor = nearestExisting(resolved);
  // A vault that does not exist yet has nothing in it that could lead outside.
  if (!isWithin(root, ancestor)) return resolved;
  let realRoot;
  let realAncestor;
  try {
    realRoot = fs.realpathSync(root);
    realAncestor = fs.realpathSync(ancestor);
  } catch (error) {
    throw new Error(`Unresolved vault path or symlink: ${candidate}`, { cause: error });
  }
  if (!isWithin(realRoot, realAncestor)) {
    throw new Error(`Path escapes vault through a symlink: ${candidate}`);
  }
  return resolved;
}

/** Absolute .md file path for a task id (constrained to the vault). */
export function fileForId(vaultDir, id) {
  const abs = path.join(vaultDir, ...`${id}.md`.split('/'));
  assertInsideVault(vaultDir, abs);
  return abs;
}

/** The project ("." for root) that owns a task id. */
export function projectIdForId(id) {
  const i = id.lastIndexOf('/');
  return i === -1 ? '.' : id.slice(0, i);
}

/** Build an obsidian:// deep link for a task id. */
export function deepLink(vaultDir, taskId) {
  const vault = vaultName(vaultDir);
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(taskId)}`;
}

/** Recursively yield every .md file, skipping dot-folders (.obsidian, .git, .trash). */
function* walk(vaultDir, dir = vaultDir) {
  let entries;
  try {
    entries = listInside(vaultDir, dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(vaultDir, abs);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) yield abs;
  }
}

/** Every markdown file in the vault, absolute paths, sorted for stable ordering. */
export function listMarkdownFiles(vaultDir) {
  if (!fs.existsSync(vaultDir)) throw new Error(`Obsidian vault not found: ${vaultDir}`);
  if (!fs.statSync(vaultDir).isDirectory()) throw new Error(`Not a directory: ${vaultDir}`);
  return [...walk(vaultDir)].sort();
}

/**
 * Parse a leading `--- ... ---` frontmatter block. Returns { data, body }.
 * Deliberately tiny: scalar `key: value`, and inline `[a, b]` / `a, b` lists.
 */
export function parseFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { data: {}, body: raw };
  const body = raw.slice(m[0].length);
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();
    if (/^\[.*\]$/.test(val)) {
      val = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      val = val.replace(/^["']|["']$/g, '');
    }
    data[key] = val;
  }
  return { data, body };
}

/** Serialize a frontmatter object back to a `--- ... ---` block (empty if no keys). */
export function serializeFrontmatter(data) {
  const keys = Object.keys(data).filter((k) => data[k] !== undefined && data[k] !== null);
  if (keys.length === 0) return '';
  const lines = keys.map((k) => {
    const v = data[k];
    if (Array.isArray(v)) return `${k}: [${v.join(', ')}]`;
    return `${k}: ${v}`;
  });
  return `---\n${lines.join('\n')}\n---\n`;
}

/**
 * Rewrite only the named keys of a leading frontmatter block and keep every
 * other line byte for byte (block lists, nested maps, comments, key case).
 * `updates` maps key → value; keys match case-insensitively and a missing key
 * is appended. Returns the new frontmatter block (through its closing `---`
 * line), or null when the text has no frontmatter.
 */
export function patchFrontmatterBlock(raw, updates, renderEntry) {
  const m = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/.exec(raw);
  if (!m) return null;
  const eol = m[1];
  const lines = m[2].split(/\r?\n/);
  const pending = new Map(Object.entries(updates)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key.toLowerCase(), { key, value }]));
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const kv = /^([A-Za-z0-9_-]+)\s*:/.exec(lines[i]);
    const hit = kv && pending.get(kv[1].toLowerCase());
    if (!hit) { out.push(lines[i]); continue; }
    while (i + 1 < lines.length && /^(\s+\S|\s*-(\s|$))/.test(lines[i + 1])) i += 1;
    out.push(...renderEntry(kv[1], hit.value));
    pending.delete(kv[1].toLowerCase());
  }
  for (const { key, value } of pending.values()) out.push(...renderEntry(key, value));
  return { block: `---${eol}${out.join(eol)}${eol}---${m[3] || eol}`, body: raw.slice(m[0].length) };
}

const NEEDS_QUOTES = /^[\s[\]{}"'#&*!|>%@`,?:-]|:\s|\s#|\s$/;

function renderInlineEntry(key, value) {
  if (Array.isArray(value)) return [`${key}: [${value.join(', ')}]`];
  const text = String(value);
  if (!NEEDS_QUOTES.test(text)) return [`${key}: ${text}`];
  return [`${key}: ${text.includes('"') ? `'${text.replace(/'/g, "''")}'` : `"${text}"`}`];
}

/** Tags from frontmatter (`tags: [a, b]` / `tags: a, b`) plus inline `#tag`s. */
export function extractTags(data, body) {
  const set = new Set();
  const fm = data.tags;
  if (Array.isArray(fm)) fm.forEach((t) => set.add(String(t).replace(/^#/, '')));
  else if (typeof fm === 'string') {
    fm.split(/[,\s]+/)
      .filter(Boolean)
      .forEach((t) => set.add(t.replace(/^#/, '')));
  }
  // Inline #tags: '#' immediately followed by a letter at a word boundary.
  // A markdown heading ('# Title', '## H') has a space after '#', so it's skipped.
  for (const m of body.matchAll(/(?:^|\s)#([A-Za-z][\w/-]*)/g)) set.add(m[1]);
  return [...set];
}

/** Read one .md file into a contract-shaped Task. */
export function readNote(vaultDir, absFile) {
  return toTask(vaultDir, absFile, readInside(vaultDir, absFile));
}

function toTask(vaultDir, absFile, { raw, stat }) {
  const { data, body } = parseFrontmatter(raw);
  const id = idForFile(vaultDir, absFile);
  const filename = path.basename(absFile).replace(/\.md$/i, '');
  const title = (typeof data.title === 'string' && data.title) || filename;
  const dueRaw = data.due ?? data.duedate ?? data['due-date'];
  const dueDate = typeof dueRaw === 'string' && dueRaw ? dueRaw : undefined;
  return {
    id,
    title,
    content: body,
    projectId: projectIdForId(id),
    tags: extractTags(data, body),
    ...(dueDate ? { dueDate } : {}),
    modifiedTime:
      (typeof data.modified === 'string' && data.modified) || stat.mtime.toISOString(),
    raw: { path: id, file: absFile, frontmatter: data },
  };
}

/** Strip characters Obsidian forbids in note names; collapse whitespace. */
export function sanitizeFilename(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) return tags.map((t) => String(t).trim()).filter(Boolean);
  if (typeof tags === 'string') return tags.split(',').map((t) => t.trim()).filter(Boolean);
  return [];
}

function* freeNames(base) {
  yield `${base}.md`;
  for (let n = 2; ; n += 1) yield `${base} ${n}.md`;
}

/** Create a new note from a TaskInput; returns the resulting Task. */
export function writeNote(vaultDir, input = {}) {
  const project = input.projectId && input.projectId !== '.' ? input.projectId : '';
  const dirAbs = project ? path.join(vaultDir, ...project.split('/')) : vaultDir;
  assertInsideVault(vaultDir, dirAbs); // projectId is user input — keep it in the vault
  fs.mkdirSync(vaultDir, { recursive: true });

  const fm = {};
  const tags = normalizeTags(input.tags);
  if (tags.length) fm.tags = tags;
  if (input.dueDate) fm.due = input.dueDate;
  const front = serializeFrontmatter(fm);
  const base = sanitizeFilename(input.title) || 'untitled';
  const created = createInside(vaultDir, dirAbs, freeNames(base), `${front}${input.content || ''}`);
  return toTask(vaultDir, created.file, created);
}

/** Patch an existing note in place (no file rename → stable id); returns the Task. */
export function patchNote(vaultDir, taskId, patch = {}) {
  const abs = fileForId(vaultDir, taskId);
  if (!fs.existsSync(abs)) throw new Error(`No note "${taskId}" to update in vault`);
  const updates = {};
  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.tags !== undefined) updates.tags = normalizeTags(patch.tags);
  if (patch.dueDate !== undefined) updates.due = patch.dueDate;

  const updated = updateInside(vaultDir, abs, (raw) => {
    const { data, body } = parseFrontmatter(raw);
    const patched = patchFrontmatterBlock(raw, updates, renderInlineEntry);
    const front = patched ? patched.block : serializeFrontmatter({ ...data, ...updates });
    return `${front}${patch.content !== undefined ? patch.content : body}`;
  });
  return toTask(vaultDir, abs, updated);
}
