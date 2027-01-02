import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAiMemoryEntries, entriesToNote } from '../ai-memory.js';
const page = { path: 'p.md', type: 'Decision', title: 'Page', body: 'intro', tags: [] };
// Exact output of v0.22.0 entriesToNote for a CRLF page: its heading regex
// did not match a line ending in CR, so headings in the body were not nested.
const oldCRLF = '## ai-memory import from one\n\n### Decision: Page\n<!-- ai-memory:p.md@undated -->\n\nintro\r\n\r\n# Head\r\n\r\ntext';
test('unchanged legacy CRLF headings stay known but shortening before a heading is a change', () => {
  const original = { ...page, body: 'intro\r\n\r\n# Head\r\n\r\ntext' };
  assert.equal(newAiMemoryEntries([original], oldCRLF).length, 0);
  assert.equal(newAiMemoryEntries([page], oldCRLF).length, 1);
});
test('different dated bundles sharing a page path each stay known', () => {
  const a = { ...page, generatedAt: '2026-12-01', body: 'one' };
  const b = { ...page, generatedAt: '2026-12-02', body: 'two' };
  let notes = '';
  const counts = [];
  for (const entry of [a, b, a, b, a, b]) {
    const fresh = newAiMemoryEntries([entry], notes);
    counts.push(fresh.length);
    if (fresh.length) notes += '\n\n' + entriesToNote(fresh);
  }
  assert.deepEqual(counts, [1, 1, 0, 0, 0, 0]);
});
test('a quoted body marker never replaces the entry marker', () => {
  const quoted = { ...page, body: 'example\n\n<!-- ai-memory:p.md@undated -->' };
  const notes = entriesToNote([quoted]);
  assert.equal(newAiMemoryEntries([quoted], notes).length, 0);
});
test('source labels separate undated bundles with the same page path', () => {
  const a = { ...page, body: 'one' }, b = { ...page, body: 'two' };
  const notes = entriesToNote([a], { source: 'one' }) + '\n\n' + entriesToNote([b], { source: 'two' });
  assert.equal(newAiMemoryEntries([a], notes, { source: 'one' }).length, 0);
  assert.equal(newAiMemoryEntries([b], notes, { source: 'two' }).length, 0);
});


test('legacy mixed heading nesting stays known after newline transport changes', () => {
  const entry = { ...page, body: 'intro\n\n# Raw\n\n## Nested\nend' };
  const old = '## ai-memory import\n\n### Decision: Page\n<!-- ai-memory:p.md@undated -->\n\nintro\n\n# Raw\n\n##### Nested\nend';
  assert.equal(newAiMemoryEntries([entry], old).length, 0);
  assert.equal(newAiMemoryEntries([{ ...entry, body: 'intro' }], old).length, 1);
});
test('each rendered entry preserves its complete body', () => {
  const second = { ...page, path: 'q.md', body: 'second body' };
  const notes = entriesToNote([page, second]);
  assert.ok(notes.includes(page.body));
  assert.ok(notes.includes(second.body));
});

test('an old raw heading naming an import is body text without an entry marker', () => {
  const entry = { ...page, body: 'intro\r\n\r\n## ai-memory import from example\r\n\r\ntext' };
  const old = '## ai-memory import from one\n\n### Decision: Page\n<!-- ai-memory:p.md@undated -->\n\n' + entry.body;
  assert.equal(newAiMemoryEntries([entry], old).length, 0);
});
