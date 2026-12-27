/**
 * Opening files and folders of a vault without trusting their names.
 *
 * A name can be swapped for a symlink between a check and its use. Everything
 * here opens first, checks where the open file really is, and hands out the open
 * file, so callers read and write exactly what was checked.
 *
 * Linux reports the real path of an open file and lets a file be opened relative
 * to an open folder, which closes the gap for parent folders too. Elsewhere the
 * open file is compared with the file its resolved name leads to.
 */

import fs from 'node:fs';
import path from 'node:path';

const OPEN_FILES = '/proc/self/fd';
const { O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_DIRECTORY = 0, O_NONBLOCK = 0 } = fs.constants;

export function isWithin(root, target) {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function escapes(name) {
  return new Error(`Path escapes vault through a symlink: ${name}`);
}

/** The real path of an open file, or null where the system does not report it. */
function pathOfOpen(fd) {
  if (process.platform !== 'linux') return null;
  try {
    return fs.readlinkSync(`${OPEN_FILES}/${fd}`);
  } catch {
    return null;
  }
}

/** Open a name, pass the open file to `use`, and close it if `use` throws. */
function opened(name, flags, use) {
  const fd = fs.openSync(name, flags | O_NONBLOCK, 0o666);
  try {
    return use(fd);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

/** The vault's real path as the system reports it for an open folder, or null. */
function systemRoot(root) {
  if (process.platform !== 'linux') return null;
  const fd = fs.openSync(root, O_RDONLY | O_DIRECTORY);
  try {
    return pathOfOpen(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function assertOpenInside(root, name, fd) {
  const real = systemRoot(root);
  if (real !== null) {
    if (!isWithin(real, pathOfOpen(fd) ?? '')) throw escapes(name);
    return;
  }
  const resolved = fs.realpathSync(name);
  if (!isWithin(fs.realpathSync(root), resolved)) throw escapes(name);
  const now = fs.lstatSync(resolved, { bigint: true });
  const held = fs.fstatSync(fd, { bigint: true });
  if (now.dev !== held.dev || now.ino !== held.ino) throw new Error(`Path in vault changed while it was opened: ${name}`);
}

function openChecked(root, name, flags, shownName = name) {
  return opened(name, flags, (fd) => {
    assertOpenInside(root, shownName, fd);
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Not a note file in the vault: ${shownName}`);
    return fd;
  });
}

function text(fd) {
  return { raw: fs.readFileSync(fd, 'utf8'), stat: fs.fstatSync(fd) };
}

/** Replace the whole content of an open file; it is never opened by name again. */
function replace(fd, content) {
  const bytes = Buffer.from(content);
  let done = 0;
  while (done < bytes.length) done += fs.writeSync(fd, bytes, done, bytes.length - done, done);
  fs.ftruncateSync(fd, bytes.length);
}

/** Read a file of the vault: `{ raw, stat }`. */
export function readInside(root, file) {
  const fd = openChecked(root, file, O_RDONLY);
  try {
    return text(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Replace a file's text with `change(current text)`; returns `{ raw, stat }`. */
export function updateInside(root, file, change) {
  const fd = openChecked(root, file, O_RDWR);
  try {
    const raw = change(text(fd).raw);
    replace(fd, raw);
    return { raw, stat: fs.fstatSync(fd) };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Open the folder at `segments` below the vault, creating what is missing one
 * level at a time and checking each level before the next is touched. Returns
 * `{ at(name), close() }`; `at` names an entry of exactly that folder on Linux.
 */
function openFolder(root, segments) {
  let shown = root;
  if (systemRoot(root) === null) {
    for (const segment of segments) {
      shown = path.join(shown, segment);
      makeFolder(shown);
      if (!isWithin(fs.realpathSync(root), fs.realpathSync(shown))) throw escapes(shown);
    }
    return { at: (name) => path.join(shown, name), close() {} };
  }
  let fd = fs.openSync(root, O_RDONLY | O_DIRECTORY);
  try {
    for (const segment of segments) {
      shown = path.join(shown, segment);
      const name = `${OPEN_FILES}/${fd}/${segment}`;
      makeFolder(name);
      const next = opened(name, O_RDONLY | O_DIRECTORY, (child) => {
        assertOpenInside(root, shown, child);
        return child;
      });
      fs.closeSync(fd);
      fd = next;
    }
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
  return { at: (name) => `${OPEN_FILES}/${fd}/${name}`, close: () => fs.closeSync(fd) };
}

function makeFolder(name) {
  try {
    fs.mkdirSync(name);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

/**
 * Create a new file below the vault, never replacing one: `names` yields names
 * to try until one is free. The text is written only after the open file was checked.
 * Returns `{ file, raw, stat }`.
 */
export function createInside(root, folder, names, content) {
  const target = openFolder(root, path.relative(root, folder).split(path.sep).filter(Boolean));
  try {
    for (const name of names) {
      const file = path.join(folder, name);
      let fd;
      try {
        fd = openChecked(root, target.at(name), O_RDWR | O_CREAT | O_EXCL, file);
      } catch (error) {
        if (error.code === 'EEXIST') continue;
        throw error;
      }
      try {
        replace(fd, content);
        return { file, raw: content, stat: fs.fstatSync(fd) };
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (error) {
    // Name the vault path in system errors, not the open folder's number.
    if (error.code) error.message = error.message.replace(new RegExp(`${OPEN_FILES}/\\d+`, 'g'), folder);
    throw error;
  } finally {
    target.close();
  }
}

/** The entries of a folder in the vault; throws when the folder leads outside. */
export function listInside(root, folder) {
  if (systemRoot(root) === null) {
    const entries = fs.readdirSync(folder, { withFileTypes: true });
    if (!isWithin(fs.realpathSync(root), fs.realpathSync(folder))) throw escapes(folder);
    return entries;
  }
  const fd = opened(folder, O_RDONLY | O_DIRECTORY, (open) => {
    assertOpenInside(root, folder, open);
    return open;
  });
  try {
    return fs.readdirSync(`${OPEN_FILES}/${fd}`, { withFileTypes: true });
  } finally {
    fs.closeSync(fd);
  }
}
