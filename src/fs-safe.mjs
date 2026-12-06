import fs from 'node:fs';
import path from 'node:path';

/**
 * Check whether a path exists as a directory entry (does NOT follow symlinks/junctions).
 */
export function entryExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Inspect a filesystem entry without following symlinks/junctions.
 * Returns { exists, isLink, isDir, target, resolvedTarget, broken }.
 */
export function inspectEntry(p) {
  let lstat;
  try {
    lstat = fs.lstatSync(p);
  } catch {
    return { exists: false, isLink: false, isDir: false, target: null, resolvedTarget: null, broken: false };
  }

  const isLink = lstat.isSymbolicLink();
  if (!isLink) {
    return {
      exists: true,
      isLink: false,
      isDir: lstat.isDirectory(),
      target: null,
      resolvedTarget: p,
      broken: false,
    };
  }

  let rawTarget = null;
  let resolvedTarget = null;
  let broken = false;
  let isDir = false;

  try {
    rawTarget = fs.readlinkSync(p);
    resolvedTarget = path.isAbsolute(rawTarget)
      ? path.normalize(rawTarget)
      : path.resolve(path.dirname(p), rawTarget);
  } catch {
    broken = true;
  }

  try {
    const stat = fs.statSync(p);
    isDir = stat.isDirectory();
  } catch {
    broken = true;
  }

  return {
    exists: true,
    isLink: true,
    isDir,
    target: rawTarget,
    resolvedTarget,
    broken,
  };
}

/**
 * Remove ONLY a symlink or Windows directory junction without EVER traversing into its target.
 */
export function removeLinkOnly(linkPath) {
  const info = inspectEntry(linkPath);
  if (!info.exists) return;
  if (!info.isLink) {
    throw new Error(`Refusing to unlink non-link entry: ${linkPath}`);
  }

  // On Windows, directory junctions & directory symlinks are removed with rmdirSync
  // (unlinkSync throws EPERM on junctions). On POSIX, unlinkSync handles all symlinks.
  if (process.platform === 'win32') {
    try {
      fs.rmdirSync(linkPath);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      fs.unlinkSync(linkPath);
    }
  } else {
    fs.unlinkSync(linkPath);
  }
}

/**
 * Create a directory link (Windows Junction for elevation-free compatibility, POSIX symlink elsewhere).
 */
export function createDirLink(linkPath, targetPath) {
  ensureDir(path.dirname(linkPath));
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(path.resolve(targetPath), linkPath, type);
}

/**
 * Ensure directory exists recursively.
 */
export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Move a real directory cleanly, falling back to copy+remove if crossing filesystem volumes.
 */
export function moveRealDir(src, dst) {
  const info = inspectEntry(src);
  if (!info.exists || info.isLink || !info.isDir) {
    throw new Error(`moveRealDir expects a real directory: ${src}`);
  }
  if (entryExists(dst)) {
    throw new Error(`Destination already exists: ${dst}`);
  }
  ensureDir(path.dirname(dst));
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code === 'EXDEV') {
      fs.cpSync(src, dst, { recursive: true, force: false, dereference: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

/**
 * Copy a directory (dereferencing symlinks/junctions so the destination is a real standalone skill dir).
 */
export function copyDirDereferenced(src, dst) {
  if (entryExists(dst)) {
    throw new Error(`Destination already exists: ${dst}`);
  }
  ensureDir(path.dirname(dst));
  fs.cpSync(src, dst, { recursive: true, force: false, dereference: true });
}

/**
 * Read UTF-8 text (strips UTF-8 BOM if present).
 */
export function readUtf8(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Write UTF-8 text strictly WITHOUT BOM (critical for Antigravity JSON parsers on Windows).
 */
export function writeUtf8NoBom(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, { encoding: 'utf8' });
}

/**
 * Read and parse JSON file safely. Returns null if missing.
 */
export function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(readUtf8(filePath));
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

/**
 * Write formatted JSON without BOM.
 */
export function writeJson(filePath, obj) {
  writeUtf8NoBom(filePath, JSON.stringify(obj, null, 2) + '\n');
}

/**
 * Normalize paths for case-insensitive comparison on Windows/macOS.
 */
export function samePath(a, b) {
  if (!a || !b) return false;
  const na = path.resolve(a);
  const nb = path.resolve(b);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return na.toLowerCase() === nb.toLowerCase();
  }
  return na === nb;
}

/**
 * Check whether childPath is inside parentDir (or equal).
 */
export function isSubPath(parentDir, candidatePath) {
  if (!parentDir || !candidatePath) return false;
  let parent = path.resolve(parentDir);
  let child = path.resolve(candidatePath);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    parent = parent.toLowerCase();
    child = child.toLowerCase();
  }
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
