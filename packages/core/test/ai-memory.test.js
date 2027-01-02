/**
 * ai-memory bridge: an ai-memory OKF v0.2 export reads into task-note entries,
 * renders add-only with an idempotency marker, and an ATS task writes back as a
 * bundle ai-memory's own conformance rules accept (type + okf_version).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseOkfFrontmatter,
  readAiMemoryBundle,
  newAiMemoryEntries,
  entriesToNote,
  writeAiMemoryBundle,
  aiMemoryMarker,
} from '../index.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ats-ai-memory-'));
}

function write(dir, rel, text) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

// Shaped like `ai-memory export-okf` output for one project.
function aiMemoryExport() {
  const dir = tmp();
  write(dir, 'index.md', '---\nokf_version: "0.2"\n---\n\n* [decisions](decisions/)\n');
  write(dir, 'decisions/use-sqlite.md', [
    '---',
    'type: Decision',
    'title: Use SQLite for the local cache',
    'description: One file, no server.',
    'tags:',
    '  - storage',
    '  - cache',
    'generated:',
    '  by: "process:ai-memory/3.6.6"',
    '  at: "2026-11-30T10:00:00Z"',
    'sources:',
    '  - resource: "ai-memory://session/0000-aaaa"',
    '    author: "process:claude-code"',
    'session_id: 0000-aaaa',
    'agent: claude-code',
    '---',
    '',
    '# Use SQLite',
    '',
    'Chosen over a server database.',
    '',
    '## Why',
    '',
    'Zero setup.',
    '',
  ].join('\n'));
  write(dir, 'gotchas/flaky-port.md', '---\ntype: Gotcha\ntags: [tests]\ngenerated:\n  by: "openai-compat/some-model"\n  at: "2026-11-29T08:00:00Z"\n---\n\n# Port 8080 is taken in CI\n\nUse an ephemeral port.\n');
  write(dir, 'sessions/2026-11-30.md', '---\ntype: Session Summary\ntitle: Monday session\n---\n\nSession chatter.\n');
  write(dir, '_pending/proposal.md', '---\ntype: Pending Note\n---\n\nnot yet accepted\n');
  write(dir, 'log-2026-11.md', '## [2026-11-30T10:00:00Z] write | Use SQLite\n');
  write(dir, 'notes/log.md', '---\ntype: Note\n---\nreserved name\n');
  return dir;
}

test('frontmatter reader handles nested maps and lists of maps', () => {
  const { data, body, hasFrontmatter } = parseOkfFrontmatter(
    '---\ntype: Decision\ntags: [a, "b c"]\ngenerated:\n  by: "x"\n  at: \'2026-11-30\'\nsources:\n  - resource: "r1"\n    author: "a1"\n  - resource: r2\n---\nbody\n'
  );
  assert.equal(hasFrontmatter, true);
  assert.equal(data.type, 'Decision');
  assert.deepEqual(data.tags, ['a', 'b c']);
  assert.deepEqual(data.generated, { by: 'x', at: '2026-11-30' });
  assert.deepEqual(data.sources, [{ resource: 'r1', author: 'a1' }, { resource: 'r2' }]);
  assert.equal(body, 'body\n');
});

test('reading an ai-memory export keeps knowledge pages and skips bookkeeping', () => {
  const dir = aiMemoryExport();
  try {
    const entries = readAiMemoryBundle(dir);
    assert.deepEqual(entries.map((e) => e.path), ['decisions/use-sqlite.md', 'gotchas/flaky-port.md']);
    const [decision, gotcha] = entries;
    assert.equal(decision.type, 'Decision');
    assert.equal(decision.title, 'Use SQLite for the local cache');
    assert.deepEqual(decision.tags, ['storage', 'cache']);
    assert.equal(decision.generatedAt, '2026-11-30T10:00:00Z');
    assert.equal(decision.sessionId, '0000-aaaa');
    assert.equal(decision.agent, 'claude-code');
    assert.equal(gotcha.title, 'Port 8080 is taken in CI');

    const sessions = readAiMemoryBundle(dir, { types: ['session summary'] });
    assert.deepEqual(sessions.map((e) => e.path), ['sessions/2026-11-30.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing bundle directory names the unpack step', () => {
  assert.throws(() => readAiMemoryBundle(path.join(os.tmpdir(), 'no-such-ai-memory-bundle')), /tar -xzf/);
});

test('the note block is add-only material and re-imports skip what is present', () => {
  const dir = aiMemoryExport();
  try {
    const entries = readAiMemoryBundle(dir);
    const block = entriesToNote(entries, { source: 'myproject' });
    assert.match(block, /^## ai-memory import from myproject/);
    assert.match(block, /### Decision: Use SQLite for the local cache/);
    assert.match(block, /_agent claude-code · session 0000-aaaa · 2026-11-30T10:00:00Z_/);
    // Imported headings nest below the entry heading.
    assert.match(block, /^#### Use SQLite$/m);
    assert.match(block, /^##### Why$/m);
    assert.ok(block.includes(aiMemoryMarker(entries[0])));

    const notes = `existing notes\n\n${block}`;
    assert.deepEqual(newAiMemoryEntries(entries, notes), []);
    assert.equal(entriesToNote(newAiMemoryEntries(entries, notes)), '');
    // A newer version of the same page (new generated.at) imports again.
    const updated = { ...entries[0], generatedAt: '2026-12-01T00:00:00Z' };
    assert.equal(newAiMemoryEntries([updated], notes).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task exports as an OKF v0.2 bundle that reads back as one Note', () => {
  const out = tmp();
  try {
    const task = {
      id: 't1', projectId: 'p1', title: 'Ship the cache: "v2"', tags: ['writing'],
      content: '## Notes\n\nDecided on SQLite.\n\n# Log\n- 2026-11-30: started',
      modifiedTime: '2026-11-30T12:00:00.000Z',
    };
    const result = writeAiMemoryBundle(task, out, { version: '0.20.0' });
    assert.deepEqual(result.files, ['notes/ship-the-cache-v2.md', 'index.md']);

    const index = parseOkfFrontmatter(fs.readFileSync(path.join(out, 'index.md'), 'utf8'));
    assert.equal(index.data.okf_version, '0.2');
    assert.match(index.body, /\(notes\/ship-the-cache-v2\.md\)/);

    const page = parseOkfFrontmatter(fs.readFileSync(path.join(out, 'notes/ship-the-cache-v2.md'), 'utf8'));
    assert.equal(page.data.type, 'Note');
    assert.equal(page.data.title, 'Ship the cache: "v2"');
    assert.equal(page.data.description, 'Decided on SQLite.');
    assert.deepEqual(page.data.tags, ['writing']);
    assert.deepEqual(page.data.generated, { by: 'process:ats/0.20.0', at: '2026-11-30T12:00:00.000Z' });
    assert.deepEqual(page.data.sources, [{ resource: 'ats://task/p1/t1', author: 'process:ats' }]);

    const back = readAiMemoryBundle(out);
    assert.equal(back.length, 1);
    assert.equal(back[0].title, 'Ship the cache: "v2"');
    assert.match(back[0].body, /Decided on SQLite\./);

    assert.throws(() => writeAiMemoryBundle(task, out), /Refusing to overwrite/);
    writeAiMemoryBundle({ ...task, id: 't2', title: 'Second task' }, out);
    assert.match(fs.readFileSync(path.join(out, 'index.md'), 'utf8'), /\(notes\/second-task\.md\)/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});


test('import identity includes content when a page path or timestamp is reused', () => {
  const entry = { path: 'notes/decision.md', type: 'Decision', title: 'Storage', body: 'Use a local file.', tags: [] };
  const notes = entriesToNote([entry]);
  assert.deepEqual(newAiMemoryEntries([entry], notes), []);
  const changed = { ...entry, body: 'Use a database.' };
  assert.deepEqual(newAiMemoryEntries([changed], notes), [changed]);
  const stamped = { ...entry, generatedAt: '2027-01-01T10:00:00Z' };
  const other = { ...stamped, body: changed.body };
  assert.deepEqual(newAiMemoryEntries([other], entriesToNote([stamped])), [other]);
  const legacy = notes.replace(aiMemoryMarker(entry), '<!-- ai-memory:notes/decision.md@undated -->');
  assert.deepEqual(newAiMemoryEntries([entry], legacy), []);
  assert.deepEqual(newAiMemoryEntries([changed], legacy), [changed]);
});


test('legacy import identity notices removed paragraphs and trailing words between imported entries', () => {
  const original = { path: 'notes/decision.md', type: 'Decision', title: 'Storage', body: 'Use a local file.\n\nKeep a backup.', tags: [] };
  const next = { ...original, path: 'notes/next.md', title: 'Next', body: 'Second entry.' };
  const notes = entriesToNote([original, next]).replace(aiMemoryMarker(original), () => '<!-- ai-memory:notes/decision.md@undated -->');
  for (const body of ['Use a local file.', 'Use a local file.\n\nKeep a']) {
    const shortened = { ...original, body };
    assert.deepEqual(newAiMemoryEntries([shortened], notes), [shortened]);
  }
  assert.deepEqual(newAiMemoryEntries([original], notes), []);
  const atEnd = entriesToNote([original]).replace(aiMemoryMarker(original), () => '<!-- ai-memory:notes/decision.md@undated -->');
  assert.deepEqual(newAiMemoryEntries([{ ...original, body: 'Use a local file.' }], atEnd), [{ ...original, body: 'Use a local file.' }]);
});

test('legacy import paths containing replacement tokens remain literal and idempotent', () => {
  for (const path of ['notes/$&.md', 'notes/$$.md', 'notes/$`.md', "notes/$'.md", 'C:\\work\\$&.md']) {
    const entry = { path, type: 'Decision', title: 'Storage', body: 'Use a local file.', tags: [] };
    const legacy = `<!-- ai-memory:${path}@undated -->`;
    const notes = entriesToNote([entry]).replace(aiMemoryMarker(entry), () => legacy);
    assert.deepEqual(newAiMemoryEntries([entry], notes), [], path);
    const changed = { ...entry, body: 'Use a database.' };
    assert.deepEqual(newAiMemoryEntries([changed], notes), [changed]);
  }
});


test('imports compare the latest version of each undated page, including reversions', () => {
  const a = { path: 'notes/decision.md', type: 'Decision', title: 'Storage', body: 'Use a file.', tags: [] };
  const b = { ...a, body: 'Use a database.' };
  const other = { ...a, path: 'notes/other.md', body: 'Another page.' };
  for (const legacy of [false, true]) {
    for (const newline of ['\n', '\r\n']) {
      let notes = entriesToNote([a]);
      if (legacy) notes = notes.replace(aiMemoryMarker(a), () => '<!-- ai-memory:notes/decision.md@undated -->');
      notes += '\n\n' + entriesToNote([b, other]);
      notes = notes.replaceAll('\n', newline);
      assert.deepEqual(newAiMemoryEntries([b], notes), []);
      assert.deepEqual(newAiMemoryEntries([a], notes), [a]);
      notes += '\n\n' + entriesToNote([a]);
      assert.deepEqual(newAiMemoryEntries([a, other], notes), []);
      assert.deepEqual(newAiMemoryEntries([b], notes), [b]);
    }
  }
});


test('memory transport table distinguishes content edits from line endings and trailing whitespace', async () => {
  const { memoryTransportRows } = await import('./memory-transport-fixture.js');
  const rows = memoryTransportRows({ entriesToNote, aiMemoryMarker, newAiMemoryEntries });
  assert.equal(rows.length, 1944);
  for (const row of rows) {
    assert.equal(row.actual, row.expected, JSON.stringify(row));
    assert.equal(row.repeat, 0, JSON.stringify(row));
  }
});


test('canonical import digests retain metadata edits and meaningful whitespace', () => {
  const entry = { path: 'a.md', type: 'Note', title: 'A', body: '  indent\ntext with  space', tags: [], generatedBy: 'writer-one' };
  const notes = entriesToNote([entry]);
  for (const change of [{ generatedBy: 'writer-two' }, { body: 'indent\ntext with  space' }, { body: '  indent\ntext with space' }]) {
    assert.equal(newAiMemoryEntries([{ ...entry, ...change }], notes).length, 1);
  }
  assert.equal(newAiMemoryEntries([{ ...entry, body: '  indent\r\ntext with  space  \r\n' }], notes).length, 0);
});
