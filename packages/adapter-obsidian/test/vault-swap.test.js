/**
 * A path can change between its check and its use. These tests swap a note or a
 * folder for a symlink that leads outside the vault at a chosen moment.
 *
 * Every test asserts that its swap really happened, so a hook that no longer
 * fires fails the test instead of passing it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adapter from '../index.js';
import * as vault from '../vault.js';

const REFUSED = /vault/i;
const linux = process.platform === 'linux';

function setup(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ats-swap-')));
  const previous = process.env.ATS_OBSIDIAN_VAULT;
  const root = path.join(base, 'vault');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(outside, 'hidden'), { recursive: true });
  fs.writeFileSync(path.join(root, 'note.md'), 'inside');
  fs.writeFileSync(path.join(root, 'sub', 'note.md'), 'inside');
  fs.writeFileSync(path.join(outside, 'note.md'), 'outside secret');
  fs.writeFileSync(path.join(outside, 'hidden', 'plan.md'), 'outside secret');
  process.env.ATS_OBSIDIAN_VAULT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.ATS_OBSIDIAN_VAULT;
    else process.env.ATS_OBSIDIAN_VAULT = previous;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const link = (target, name) => {
    fs.renameSync(name, `${name}.moved`);
    fs.symlinkSync(target, name);
  };
  return {
    root,
    outside,
    swapNote: () => link(path.join(outside, 'note.md'), path.join(root, 'note.md')),
    swapFolder: () => link(outside, path.join(root, 'sub')),
    // The folder or note itself leaves the vault, with a link left in its place.
    moveOut: (name) => {
      fs.renameSync(path.join(root, name), path.join(outside, `moved-${name}`));
      fs.symlinkSync(path.join(outside, `moved-${name}`), path.join(root, name));
    },
    outsideUnchanged: () => {
      assert.equal(fs.readFileSync(path.join(outside, 'note.md'), 'utf8'), 'outside secret');
      assert.deepEqual(fs.readdirSync(outside).sort(), ['hidden', 'note.md']);
      assert.deepEqual(fs.readdirSync(path.join(outside, 'hidden')), ['plan.md']);
    },
  };
}

/** Run `swap` once, right before or after the first call of `fs[name]` that `when` accepts. */
function swapAt(t, side, name, when, swap) {
  const original = fs[name];
  let fired = false;
  const wrapped = function (...args) {
    const hit = !fired && when(String(args[0]), ...args.slice(1));
    if (hit && side === 'before') { fired = true; swap(); }
    try {
      return original.apply(fs, args);
    } finally {
      if (hit && side === 'after') { fired = true; swap(); }
    }
  };
  Object.assign(wrapped, original);
  fs[name] = wrapped;
  const restore = () => { fs[name] = original; };
  t.after(restore);
  return () => { restore(); assert.ok(fired, `the swap at fs.${name} never happened`); };
}

/**
 * Run `swap` once, right before a matching file is opened by name. That is after
 * every check on the name, whichever call opens it.
 */
function swapBeforeOpen(t, when, swap) {
  const names = ['openSync', 'readFileSync', 'writeFileSync'];
  const originals = names.map((name) => fs[name]);
  let fired = false;
  names.forEach((name, i) => {
    fs[name] = (target, ...args) => {
      if (!fired && typeof target === 'string' && when(target)) { fired = true; swap(); }
      return originals[i].call(fs, target, ...args);
    };
  });
  const restore = () => names.forEach((name, i) => { fs[name] = originals[i]; });
  t.after(restore);
  return () => { restore(); assert.ok(fired, 'the swap before opening never happened'); };
}

/** Make the system refuse to say where an open file is, as on macOS and Windows. */
function withoutOpenPaths(t) {
  const original = fs.readlinkSync;
  fs.readlinkSync = (target, ...args) => {
    if (String(target).startsWith('/proc/')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return original.call(fs, target, ...args);
  };
  t.after(() => { fs.readlinkSync = original; });
}

const isNote = (target) => target.endsWith('note.md');
const isFresh = (target) => target.endsWith('Fresh.md');
const isVaultCheck = (target) => isNote(target) || target.endsWith(`${path.sep}sub`);

for (const mode of ['system path', 'file identity']) {
  if (mode === 'system path' && !linux) continue;
  const prepare = (t) => { if (mode === 'file identity') withoutOpenPaths(t); return setup(t); };

  test(`${mode}: a note swapped after the check is not read`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isNote, v.swapNote);
    await assert.rejects(adapter.getTask('.', 'note'), REFUSED);
    done();
    v.outsideUnchanged();
  });

  test(`${mode}: a parent folder swapped after the check is not read through`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isNote, v.swapFolder);
    await assert.rejects(adapter.getTask('sub', 'sub/note'), REFUSED);
    done();
    v.outsideUnchanged();
  });

  test(`${mode}: an update never changes a note swapped after the check`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isNote, v.swapNote);
    await assert.rejects(adapter.updateTask('.', 'note', { content: 'changed' }), REFUSED);
    done();
    v.outsideUnchanged();
  });

  test(`${mode}: an update never changes a note in a folder swapped after the check`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isNote, v.swapFolder);
    await assert.rejects(adapter.updateTask('sub', 'sub/note', { content: 'changed' }), REFUSED);
    done();
    v.outsideUnchanged();
  });

  test(`${mode}: an update swapped right before its write stays on the checked note`, async (t) => {
    const v = prepare(t);
    // The write is the first call that carries the new text, by name or by open file.
    const carriesText = (_target, data) => String(data).includes('changed');
    const before = fs.writeSync;
    let fired = false;
    const once = () => { if (!fired) { fired = true; v.swapNote(); } };
    fs.writeSync = (...args) => { if (carriesText(...args)) once(); return before.apply(fs, args); };
    const whole = fs.writeFileSync;
    fs.writeFileSync = (...args) => { if (carriesText(...args)) once(); return whole.apply(fs, args); };
    t.after(() => { fs.writeSync = before; fs.writeFileSync = whole; });
    await adapter.updateTask('.', 'note', { content: 'changed' }).catch((error) => assert.match(error.message, REFUSED));
    fs.writeSync = before;
    fs.writeFileSync = whole;
    assert.ok(fired, 'the swap before the write never happened');
    v.outsideUnchanged();
    assert.equal(fs.readFileSync(path.join(v.root, 'note.md.moved'), 'utf8'), 'changed');
  });

  test(`${mode}: no note text leaves the vault when the folder is swapped during creation`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isFresh, v.swapFolder);
    await adapter.createTask({ projectId: 'sub', title: 'Fresh', content: 'private text' })
      .catch((error) => assert.match(error.message, REFUSED));
    done();
    for (const name of fs.readdirSync(v.outside, { recursive: true })) {
      const file = path.join(v.outside, name);
      if (fs.statSync(file).isFile()) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private text/);
    }
    assert.equal(fs.readFileSync(path.join(v.outside, 'note.md'), 'utf8'), 'outside secret');
  });

  test(`${mode}: creation never overwrites a note that appears first`, async (t) => {
    const v = prepare(t);
    const first = path.join(v.root, 'sub', 'Fresh.md');
    const done = swapBeforeOpen(t, isFresh, () => fs.writeFileSync(first, 'theirs'));
    const note = await adapter.createTask({ projectId: 'sub', title: 'Fresh', content: 'mine' });
    done();
    assert.equal(note.id, 'sub/Fresh 2');
    assert.equal(fs.readFileSync(first, 'utf8'), 'theirs');
    assert.equal(fs.readFileSync(path.join(v.root, 'sub', 'Fresh 2.md'), 'utf8'), 'mine');
  });

  test(`${mode}: a folder swapped while listing shows no outside names or text`, async (t) => {
    const v = prepare(t);
    const done = swapAt(t, 'after', 'readdirSync', () => true, v.swapFolder);
    const projects = await adapter.listProjects();
    done();
    assert.ok(!projects.some((project) => project.id.includes('hidden')), JSON.stringify(projects));
    assert.deepEqual(await adapter.searchByQuery('outside secret'), []);
  });

  test(`${mode}: a note swapped while listing, searching or matching titles shows no outside text`, async (t) => {
    const v = prepare(t);
    for (const read of [
      () => adapter.listTasksInProject('.'),
      () => adapter.searchByQuery('secret'),
      () => adapter.bulkFetch(),
      () => adapter.__ext.notes.find('note'),
    ]) {
      const done = swapBeforeOpen(t, isNote, v.swapNote);
      const result = await read().catch((error) => { assert.match(error.message, REFUSED); return []; });
      done();
      assert.doesNotMatch(JSON.stringify(result), /outside secret/);
      fs.unlinkSync(path.join(v.root, 'note.md'));
      fs.renameSync(path.join(v.root, 'note.md.moved'), path.join(v.root, 'note.md'));
    }
  });

  // The next four pin the limits the README names; they hold on every system.
  test(`${mode}: limit: a folder moved outside before a new folder is made keeps an empty folder`, async (t) => {
    const v = prepare(t);
    const done = swapAt(t, 'before', 'mkdirSync', (target) => target.endsWith('/new'), () => v.moveOut('sub'));
    await assert.rejects(adapter.createTask({ projectId: 'sub/new', title: 'Fresh', content: 'private text' }), REFUSED);
    done();
    assert.deepEqual(fs.readdirSync(path.join(v.outside, 'moved-sub')).sort(), ['new', 'note.md']);
    assert.deepEqual(fs.readdirSync(path.join(v.outside, 'moved-sub', 'new')), []);
  });

  test(`${mode}: limit: a folder moved outside before the note is made keeps an empty file`, async (t) => {
    const v = prepare(t);
    const done = swapBeforeOpen(t, isFresh, () => v.moveOut('sub'));
    await assert.rejects(adapter.createTask({ projectId: 'sub', title: 'Fresh', content: 'private text' }), REFUSED);
    done();
    assert.equal(fs.readFileSync(path.join(v.outside, 'moved-sub', 'Fresh.md'), 'utf8'), '');
  });

  test(`${mode}: limit: a note moved outside after its check is written at its new place`, async (t) => {
    const v = prepare(t);
    const update = swapAt(t, 'before', 'writeSync', () => true, () => v.moveOut('note.md'));
    await adapter.updateTask('.', 'note', { content: 'changed' });
    update();
    assert.equal(fs.readFileSync(path.join(v.outside, 'moved-note.md'), 'utf8'), 'changed');
    const create = swapAt(t, 'before', 'writeSync', () => true, () => v.moveOut('Fresh.md'));
    await adapter.createTask({ title: 'Fresh', content: 'new text' });
    create();
    assert.equal(fs.readFileSync(path.join(v.outside, 'moved-Fresh.md'), 'utf8'), 'new text');
    assert.equal(fs.readFileSync(path.join(v.outside, 'note.md'), 'utf8'), 'outside secret');
  });

  test(`${mode}: limit: a note moved outside after its check is still read`, async (t) => {
    const v = prepare(t);
    const done = swapAt(t, 'before', 'readFileSync', (target) => /^\d+$/.test(target), () => v.moveOut('note.md'));
    assert.equal((await adapter.getTask('.', 'note')).content, 'inside');
    done();
  });

  test(`${mode}: ordinary work, inside links and a linked root behave as before`, async (t) => {
    const v = prepare(t);
    const rootLink = path.join(path.dirname(v.root), 'root-link');
    fs.symlinkSync(v.root, rootLink, 'dir');
    fs.symlinkSync(path.join(v.root, 'sub'), path.join(v.root, 'inner'), 'dir');
    process.env.ATS_OBSIDIAN_VAULT = rootLink;
    assert.equal((await adapter.getTask('inner', 'inner/note')).content, 'inside');
    const updated = await adapter.updateTask('inner', 'inner/note', { content: 'short' });
    assert.equal(updated.content, 'short');
    assert.equal(fs.readFileSync(path.join(v.root, 'sub', 'note.md'), 'utf8'), 'short');
    await adapter.updateTask('sub', 'sub/note', { content: 'ä🌍'.repeat(5000), tags: ['x'] });
    assert.equal((await adapter.getTask('sub', 'sub/note')).content, 'ä🌍'.repeat(5000));
    assert.equal((await adapter.createTask({ projectId: 'inner/deep/er', title: 'New' })).id, 'inner/deep/er/New');
    assert.ok(fs.existsSync(path.join(v.root, 'sub', 'deep', 'er', 'New.md')));
    assert.deepEqual((await adapter.listProjects()).map((p) => p.id).sort(), ['.', 'sub', 'sub/deep/er']);
  });
}

test('on Linux a swapped folder receives neither a new folder nor an empty file', { skip: !linux }, async (t) => {
  const v = setup(t);
  const done = swapAt(t, 'after', 'realpathSync', isVaultCheck, v.swapFolder);
  await assert.rejects(adapter.createTask({ projectId: 'sub/new', title: 'Fresh', content: 'private text' }), REFUSED);
  done();
  v.outsideUnchanged();
});

test('on Linux a folder swapped right before the note is created still gets no file outside', { skip: !linux }, async (t) => {
  const v = setup(t);
  const done = swapBeforeOpen(t, isFresh, v.swapFolder);
  await adapter.createTask({ projectId: 'sub', title: 'Fresh', content: 'private text' })
    .catch((error) => assert.match(error.message, REFUSED));
  done();
  v.outsideUnchanged();
});

test('open files are closed after reads, updates, creations and refusals', { skip: !linux }, async (t) => {
  const v = setup(t);
  fs.symlinkSync(path.join(v.outside, 'note.md'), path.join(v.root, 'alias.md'));
  const open = () => fs.readdirSync('/proc/self/fd').length;
  await adapter.bulkFetch();
  const before = open();
  for (let i = 0; i < 20; i += 1) {
    await adapter.bulkFetch();
    await adapter.updateTask('.', 'note', { content: String(i) });
    await adapter.createTask({ projectId: `sub/${i}`, title: 'Fresh' });
    assert.throws(() => vault.readNote(v.root, path.join(v.root, 'alias.md')), REFUSED);
  }
  assert.equal(open(), before);
});
