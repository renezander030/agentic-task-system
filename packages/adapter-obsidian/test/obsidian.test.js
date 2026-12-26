/**
 * Obsidian adapter tests.
 *
 * Builds a throwaway vault on disk, then drives the adapter through the full
 * ATS contract (incl. the conformance kit), the notes/wiki layer, and core's
 * generic retrieval — proving the "adapter, not migration" thesis over plain
 * markdown with zero retrieval code in the adapter.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runConformance, find as coreFind } from '@reneza/ats-core';
import adapter from '../index.js';
import * as vault from '../vault.js';

process.env.ATS_CORPUS_CACHE_DISABLE = '1';
process.env.ATS_OBSIDIAN_VAULT_NAME = 'TestVault';

/** Lay down a small vault and point the adapter at it via ATS_OBSIDIAN_VAULT. */
function makeVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-obsidian-'));
  const write = (rel, body) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };

  write(
    'Inbox.md',
    `---\ntags: [ops]\ndue: 2026-06-01\n---\n# Inbox\n\nThe production TLS certificate expires soon; rotate it via certbot. #deploy\n`
  );
  write('Groceries.md', `# Groceries\n\nMilk, eggs, bread, coffee beans.\n`);
  write(
    'Projects/Deploy runbook.md',
    `## Steps\n\nRollback steps for the TLS migration. See [[Inbox]] for the cert task.\n`
  );
  write(
    'Permanent Notes/Trunk Catalog.md',
    'Agent-data note.\n\n```json\n{ "trunks": [{ "name": "client-work" }, { "name": "writing" }] }\n```\n'
  );

  process.env.ATS_OBSIDIAN_VAULT = dir;
  return dir;
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('listProjects maps folders to projects (root = vault name)', async () => {
  const dir = makeVault();
  try {
    const projects = await adapter.listProjects();
    const byId = Object.fromEntries(projects.map((p) => [p.id, p.name]));
    assert.equal(byId['.'], 'TestVault'); // root project named after the vault
    assert.equal(byId['Projects'], 'Projects');
    assert.equal(byId['Permanent Notes'], 'Permanent Notes');
  } finally {
    cleanup(dir);
  }
});

test('listTasksInProject returns only notes directly in that folder, well-shaped', async () => {
  const dir = makeVault();
  try {
    const root = await adapter.listTasksInProject('.');
    const titles = root.map((t) => t.title).sort();
    assert.deepEqual(titles, ['Groceries', 'Inbox']); // not the subfolder notes
    const inbox = root.find((t) => t.title === 'Inbox');
    assert.equal(inbox.id, 'Inbox');
    assert.equal(inbox.projectId, '.');
    assert.equal(typeof inbox.content, 'string');
    assert.ok(inbox.tags.includes('ops')); // frontmatter tag
    assert.ok(inbox.tags.includes('deploy')); // inline #deploy
    assert.equal(inbox.dueDate, '2026-06-01');
  } finally {
    cleanup(dir);
  }
});

test('an H2 heading is not mistaken for a tag', async () => {
  const dir = makeVault();
  try {
    const t = await adapter.getTask('Projects', 'Projects/Deploy runbook');
    assert.deepEqual(t.tags, []); // "## Steps" must not yield a "Steps" tag
  } finally {
    cleanup(dir);
  }
});

test('getTask reads a subfolder note by its path id', async () => {
  const dir = makeVault();
  try {
    const t = await adapter.getTask('Projects', 'Projects/Deploy runbook');
    assert.equal(t.title, 'Deploy runbook');
    assert.equal(t.projectId, 'Projects');
    assert.match(t.content, /Rollback steps/);
  } finally {
    cleanup(dir);
  }
});

test('urlFor builds an obsidian:// deep link with an encoded path', async () => {
  const dir = makeVault();
  try {
    const url = adapter.urlFor({ projectId: 'Projects', taskId: 'Projects/Deploy runbook' });
    assert.equal(url, 'obsidian://open?vault=TestVault&file=Projects%2FDeploy%20runbook');
  } finally {
    cleanup(dir);
  }
});

test('createTask writes a file and round-trips through getTask', async () => {
  const dir = makeVault();
  try {
    const created = await adapter.createTask({
      title: 'New note',
      content: 'hello world',
      projectId: 'Projects',
      tags: ['x', 'y'],
    });
    assert.equal(created.id, 'Projects/New note');
    assert.equal(created.projectId, 'Projects');
    assert.deepEqual(created.tags.sort(), ['x', 'y']);
    assert.ok(fs.existsSync(path.join(dir, 'Projects', 'New note.md')));

    const fetched = await adapter.getTask('Projects', 'Projects/New note');
    assert.match(fetched.content, /hello world/);
  } finally {
    cleanup(dir);
  }
});

test('createTask de-duplicates filenames instead of clobbering', async () => {
  const dir = makeVault();
  try {
    const a = await adapter.createTask({ title: 'Dup', content: 'first' });
    const b = await adapter.createTask({ title: 'Dup', content: 'second' });
    assert.equal(a.id, 'Dup');
    assert.equal(b.id, 'Dup 2');
    assert.match((await adapter.getTask('.', 'Dup')).content, /first/);
    assert.match((await adapter.getTask('.', 'Dup 2')).content, /second/);
  } finally {
    cleanup(dir);
  }
});

test('updateTask patches frontmatter/body in place without renaming the file', async () => {
  const dir = makeVault();
  try {
    const updated = await adapter.updateTask('.', 'Groceries', {
      content: 'Just coffee now.',
      tags: ['home'],
    });
    assert.equal(updated.id, 'Groceries'); // id stable — no rename
    assert.match(updated.content, /Just coffee now/);
    assert.deepEqual(updated.tags, ['home']);
    // The file still exists at the original path.
    assert.ok(fs.existsSync(path.join(dir, 'Groceries.md')));
  } finally {
    cleanup(dir);
  }
});

test('searchByQuery and bulkFetch cover the vault', async () => {
  const dir = makeVault();
  try {
    const hits = await adapter.searchByQuery('certbot');
    assert.deepEqual(hits.map((t) => t.id), ['Inbox']);
    const all = await adapter.bulkFetch();
    assert.equal(all.length, 4);
  } finally {
    cleanup(dir);
  }
});

test('authStatus reflects vault presence', async () => {
  const dir = makeVault();
  try {
    const ok = await adapter.authStatus();
    assert.equal(ok.authenticated, true);
    assert.equal(ok.vault, path.resolve(dir));
  } finally {
    cleanup(dir);
  }
});

test('passes the ATS conformance kit', async () => {
  const dir = makeVault();
  try {
    const report = await runConformance(adapter);
    assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.status === 'fail'), null, 2));
    assert.equal(report.checks.find((c) => c.id === 'core-find').status, 'pass');
    // The optional retrieval boosters should be discovered.
    assert.equal(report.capabilities.searchByQuery, true);
    assert.equal(report.capabilities.bulkFetch, true);
  } finally {
    cleanup(dir);
  }
});

test('core find() retrieves over the vault with provenance', async () => {
  const dir = makeVault();
  try {
    const res = await coreFind('TLS certificate', { adapter, limit: 5, cache: false });
    assert.equal(res.mode, 'find');
    assert.ok(res.tasks.length >= 1);
    assert.equal(res.tasks[0].id, 'Inbox'); // best TLS-cert match
    assert.ok(res.tasks[0].sources.includes('keyword'));
    // native (searchByQuery) is an independent branch and should appear too.
    assert.ok(res.branches.some((b) => b.name === 'native'));
  } finally {
    cleanup(dir);
  }
});

test('notes.find resolves by fuzzy title across the vault', async () => {
  const dir = makeVault();
  try {
    const matches = await adapter.__ext.notes.find('runbook');
    assert.equal(matches[0].fullId, 'Projects/Deploy runbook');
    assert.equal(matches[0].projectId, 'Projects');
  } finally {
    cleanup(dir);
  }
});

test('notes.get extracts a fenced json agent-data block', async () => {
  const dir = makeVault();
  try {
    const data = await adapter.__ext.notes.get('Trunk Catalog', { extract: 'json' });
    assert.deepEqual(data.trunks.map((t) => t.name), ['client-work', 'writing']);
  } finally {
    cleanup(dir);
  }
});

test('notes.get returns fullProjectId/fullId so `ats open` can deep-link', async () => {
  const dir = makeVault();
  try {
    const note = await adapter.__ext.notes.get('Deploy runbook');
    assert.equal(note.fullId, 'Projects/Deploy runbook');
    assert.equal(note.fullProjectId, 'Projects');
    assert.equal(note.title, 'Deploy runbook');
  } finally {
    cleanup(dir);
  }
});

test('notes.url emits paste-ready obsidian:// markdown', async () => {
  const dir = makeVault();
  try {
    const md = await adapter.__ext.notes.url('Deploy runbook');
    assert.equal(
      md,
      '[Deploy runbook](obsidian://open?vault=TestVault&file=Projects%2FDeploy%20runbook)'
    );
  } finally {
    cleanup(dir);
  }
});

test('notes.links resolves a [[wikilink]] in a note body', async () => {
  const dir = makeVault();
  try {
    const { source, links } = await adapter.__ext.notes.links('Projects', 'Projects/Deploy runbook');
    assert.equal(source.title, 'Deploy runbook');
    assert.equal(links.length, 1);
    assert.equal(links[0].found, true);
    assert.equal(links[0].note.fullId, 'Inbox');
  } finally {
    cleanup(dir);
  }
});

// ---- path-traversal hardening -------------------------------------------

test('assertInsideVault rejects ../ escapes and accepts in-vault paths', async () => {
  const dir = makeVault();
  try {
    assert.throws(() => vault.assertInsideVault(dir, '../secret'), /escapes vault/);
    assert.throws(() => vault.assertInsideVault(dir, '/etc/passwd'), /escapes vault/);
    assert.throws(() => vault.assertInsideVault(dir, 'a/../../b'), /escapes vault/);
    // The vault root itself and paths beneath it are allowed.
    assert.doesNotThrow(() => vault.assertInsideVault(dir, '.'));
    assert.doesNotThrow(() => vault.assertInsideVault(dir, 'Projects/Note.md'));
  } finally {
    cleanup(dir);
  }
});

test('getTask/updateTask reject a ../ id instead of reading/writing outside the vault', async () => {
  const dir = makeVault();
  // A sentinel file sitting OUTSIDE the vault, next to it.
  const secret = path.join(path.dirname(dir), `outside-${path.basename(dir)}.md`);
  fs.writeFileSync(secret, 'TOP SECRET');
  const escId = `../outside-${path.basename(dir)}`;
  try {
    await assert.rejects(adapter.getTask('.', escId), /escapes vault/);
    await assert.rejects(adapter.updateTask('.', escId, { content: 'pwned' }), /escapes vault/);
    // The external file was neither read into a note nor overwritten.
    assert.equal(fs.readFileSync(secret, 'utf8'), 'TOP SECRET');
    // A legitimate id still round-trips.
    const t = await adapter.getTask('.', 'Inbox');
    assert.equal(t.title, 'Inbox');
  } finally {
    fs.rmSync(secret, { force: true });
    cleanup(dir);
  }
});

test('createTask rejects a ../ projectId instead of writing outside the vault', async () => {
  const dir = makeVault();
  const escapedDir = path.join(path.dirname(dir), `evil-${path.basename(dir)}`);
  try {
    await assert.rejects(
      adapter.createTask({ projectId: `../evil-${path.basename(dir)}`, title: 'boom', content: 'x' }),
      /escapes vault/
    );
    assert.equal(fs.existsSync(escapedDir), false);
    // A normal create still works.
    const t = await adapter.createTask({ title: 'Fresh Note', content: 'hi' });
    assert.equal(t.title, 'Fresh Note');
  } finally {
    fs.rmSync(escapedDir, { recursive: true, force: true });
    cleanup(dir);
  }
});

test('patchNote rewrites only the patched keys and keeps the rest of the frontmatter byte for byte', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-obsidian-fm-'));
  try {
    const file = path.join(dir, 'Plan.md');
    const untouched = [
      'Status: open',
      'aliases:',
      '  - Alpha',
      '  - Beta',
      'nested:',
      '  owner: team',
      '# a comment the user keeps',
      'cssclass: wide',
    ];
    fs.writeFileSync(file, ['---', 'title: Old', ...untouched, 'tags: [a, b]', '---', 'body text', ''].join('\n'));
    vault.patchNote(dir, 'Plan', { title: 'Plan: phase 2', tags: ['x', 'y'] });
    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(raw, ['---', 'title: "Plan: phase 2"', ...untouched, 'tags: [x, y]', '---', 'body text', ''].join('\n'));
    const read = vault.readNote(dir, file);
    assert.equal(read.title, 'Plan: phase 2');
    assert.deepEqual(read.tags, ['x', 'y']);

    vault.patchNote(dir, 'Plan', { dueDate: '2026-10-20', content: 'new body\n' });
    const again = fs.readFileSync(file, 'utf8');
    assert.match(again, /\ncssclass: wide\ntags: \[x, y\]\ndue: 2026-10-20\n---\nnew body\n$/);
    assert.ok(untouched.every((line) => again.includes(`${line}\n`)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vault operations reject external and dangling symlinks before reading or writing', async () => {
  const dir = makeVault();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'secret.md'), 'outside marker');
    fs.symlinkSync(outside, path.join(dir, 'escape'), 'dir');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'alias.md'));
    fs.symlinkSync(path.join(outside, 'absent'), path.join(dir, 'dangling'), 'dir');
    await assert.rejects(adapter.getTask('.', 'alias'), /vault|symlink/i);
    await assert.rejects(adapter.updateTask('.', 'alias', { content: 'changed' }), /vault|symlink/i);
    await assert.rejects(adapter.createTask({ projectId: 'escape/new', title: 'Probe' }), /vault|symlink/i);
    await assert.rejects(adapter.createTask({ projectId: 'dangling/new', title: 'Probe' }), /vault|symlink/i);
    assert.throws(() => vault.readNote(dir, path.join(dir, 'alias.md')), /vault|symlink/i);
    assert.equal(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'outside marker');
    assert.equal(fs.existsSync(path.join(outside, 'new')), false);
  } finally { cleanup(dir); cleanup(outside); }
});

test('vault confinement permits a linked root and links whose targets stay inside it', async () => {
  const dir = makeVault();
  const links = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-root-link-'));
  try {
    fs.symlinkSync(dir, path.join(links, 'vault'), 'dir');
    process.env.ATS_OBSIDIAN_VAULT = path.join(links, 'vault');
    fs.symlinkSync(path.join(dir, 'Inbox.md'), path.join(dir, 'alias.md'));
    assert.equal((await adapter.getTask('.', 'alias')).id, 'alias');
    const note = await adapter.createTask({ projectId: 'new/nested', title: 'Probe' });
    assert.equal(note.id, 'new/nested/Probe');
  } finally { cleanup(links); cleanup(dir); }
});

test('paths that cannot exist read as missing notes instead of file system errors', async () => {
  const dir = makeVault();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-outside-'));
  try {
    const long = 'x'.repeat(300);
    await assert.rejects(adapter.getTask('.', long), /No note/);
    await assert.rejects(adapter.getTask('.', 'Groceries.md/child'), /No note/);
    await assert.rejects(adapter.__ext.notes.get(long), /No note matching/);
    fs.writeFileSync(path.join(outside, 'secret.md'), 'outside marker');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'alias.md'));
    await assert.rejects(adapter.getTask('.', 'alias.md/child'), /vault through a symlink/);
    await assert.rejects(adapter.getTask('.', `alias.md/${long}`), /vault through a symlink/);
  } finally { cleanup(dir); cleanup(outside); }
});

test('a vault folder that does not exist yet is created by the first note', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-new-vault-'));
  const previous = process.env.ATS_OBSIDIAN_VAULT;
  try {
    process.env.ATS_OBSIDIAN_VAULT = path.join(parent, 'vault');
    await assert.rejects(adapter.getTask('.', 'Probe'), /No note "Probe" in vault/);
    assert.equal((await adapter.createTask({ projectId: 'new', title: 'Probe' })).id, 'new/Probe');
    fs.symlinkSync(path.join(parent, 'absent'), path.join(parent, 'dangling'));
    process.env.ATS_OBSIDIAN_VAULT = path.join(parent, 'dangling');
    await assert.rejects(adapter.createTask({ title: 'Probe' }), /vault|symlink/i);
    assert.equal(fs.existsSync(path.join(parent, 'absent')), false);
  } finally {
    if (previous === undefined) delete process.env.ATS_OBSIDIAN_VAULT;
    else process.env.ATS_OBSIDIAN_VAULT = previous;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('listing, search and refresh leave out notes linked from outside the vault', async () => {
  const dir = makeVault();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'secret.md'), 'outside marker');
    fs.symlinkSync(outside, path.join(dir, 'escape'), 'dir');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(dir, 'alias.md'));
    assert.ok(!(await adapter.listProjects()).some((project) => project.id === 'escape'));
    assert.ok(!(await adapter.listTasksInProject('.')).some((task) => task.id === 'alias'));
    assert.deepEqual(await adapter.listTasksInProject('escape'), []);
    assert.deepEqual(await adapter.searchByQuery('outside marker'), []);
    assert.ok(!(await adapter.bulkFetch()).some((task) => /alias|secret/.test(task.id)));
    await assert.rejects(adapter.__ext.notes.get('alias'), /vault through a symlink/);
    await assert.rejects(adapter.__ext.notes.get('secret'), /No note matching/);
  } finally { cleanup(dir); cleanup(outside); }
});

test('a vault on a missing drive ends with a clear error', () => {
  const original = fs.lstatSync;
  let looks = 0;
  fs.lstatSync = () => {
    looks += 1;
    if (looks > 1000) throw new Error('still looking after 1000 steps');
    throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
  };
  try {
    assert.throws(() => vault.assertInsideVault('/missing/vault', '/missing/vault/note.md'), /vault not reachable/);
  } finally { fs.lstatSync = original; }
});

test('a title taken by a link that leads outside or nowhere gets the next free name', async () => {
  const dir = makeVault();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-outside-'));
  try {
    fs.writeFileSync(path.join(outside, 'own.md'), 'outside marker');
    fs.symlinkSync(path.join(outside, 'own.md'), path.join(dir, 'Taken.md'));
    fs.symlinkSync(path.join(outside, 'absent.md'), path.join(dir, 'Loose.md'));
    assert.equal((await adapter.createTask({ title: 'Taken', content: 'new' })).id, 'Taken 2');
    assert.equal((await adapter.createTask({ title: 'Loose', content: 'new' })).id, 'Loose 2');
    assert.equal(fs.readFileSync(path.join(outside, 'own.md'), 'utf8'), 'outside marker');
    assert.deepEqual(fs.readdirSync(outside), ['own.md']);
  } finally { cleanup(dir); cleanup(outside); }
});
