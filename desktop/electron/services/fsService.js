'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { app, dialog, shell } = require('electron');

const STATE_FILE = () => path.join(app.getPath('userData'), 'desktop-fs-state.json');

async function readState() {
  try {
    const raw = await fsp.readFile(STATE_FILE(), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function writeState(patch) {
  const cur = await readState();
  const next = { ...cur, ...patch, updatedAt: Date.now() };
  await fsp.mkdir(path.dirname(STATE_FILE()), { recursive: true });
  await fsp.writeFile(STATE_FILE(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function sanitizeFileName(name) {
  // basename only — strip any path segments / traversal (normalize \ and /)
  const normalized = String(name || 'automedia-video.mp4').replace(/\\/g, '/');
  const base = path
    .basename(normalized)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return base || 'automedia-video.mp4';
}

/**
 * Resolve and ensure candidate stays strictly inside allowedRoot.
 * Rejects .., alternate roots, and symlink escapes (best-effort via realpath).
 */
function assertInsideRoot(allowedRoot, candidatePath) {
  if (!allowedRoot || !candidatePath) {
    const err = new Error('path_not_allowed');
    err.code = 'PATH_NOT_ALLOWED';
    throw err;
  }
  const root = path.resolve(allowedRoot);
  const target = path.resolve(candidatePath);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error('path_traversal_blocked');
    err.code = 'PATH_TRAVERSAL';
    throw err;
  }
  return target;
}

async function assertInsideRootReal(allowedRoot, candidatePath) {
  const resolved = assertInsideRoot(allowedRoot, candidatePath);
  try {
    const rootReal = await fsp.realpath(allowedRoot).catch(() => path.resolve(allowedRoot));
    // If file doesn't exist yet, realpath parent
    let targetReal;
    try {
      targetReal = await fsp.realpath(resolved);
    } catch {
      const parent = path.dirname(resolved);
      const parentReal = await fsp.realpath(parent).catch(() => path.resolve(parent));
      targetReal = path.join(parentReal, path.basename(resolved));
    }
    assertInsideRoot(rootReal, targetReal);
    return resolved;
  } catch (e) {
    if (e.code === 'PATH_TRAVERSAL' || e.code === 'PATH_NOT_ALLOWED') throw e;
    // If realpath fails oddly, still enforce string containment
    return resolved;
  }
}

async function uniquePath(dir, fileName) {
  const safe = sanitizeFileName(fileName);
  const ext = path.extname(safe) || '.mp4';
  const stem = path.basename(safe, ext);
  let candidate = path.join(dir, `${stem}${ext}`);
  if (!fs.existsSync(candidate)) return candidate;
  const stamp = new Date()
    .toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(0, 15);
  candidate = path.join(dir, `${stem}-${stamp}${ext}`);
  if (!fs.existsSync(candidate)) return candidate;
  for (let i = 2; i < 1000; i += 1) {
    candidate = path.join(dir, `${stem}-${stamp}-${i}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${stem}-${stamp}-${Date.now()}${ext}`);
}

async function pickDirectory(browserWindow) {
  const result = await dialog.showOpenDialog(browserWindow, {
    title: 'Chọn thư mục lưu video',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { ok: false, canceled: true };
  }
  const dir = path.resolve(result.filePaths[0]);
  await writeState({ saveDir: dir, saveDirLabel: path.basename(dir) });
  return { ok: true, path: dir, label: path.basename(dir) };
}

async function getSavedDirectory() {
  const st = await readState();
  if (!st.saveDir) return { ok: true, path: null, label: '' };
  try {
    const dir = path.resolve(st.saveDir);
    await fsp.access(dir);
    return { ok: true, path: dir, label: st.saveDirLabel || path.basename(dir) };
  } catch {
    return { ok: true, path: null, label: '', stale: true };
  }
}

async function clearSavedDirectory() {
  await writeState({ saveDir: null, saveDirLabel: '' });
  return { ok: true };
}

/**
 * Save video bytes ONLY into the user-selected save directory from state.
 * Ignores renderer-supplied directoryPath (prevents writing outside chosen folder).
 */
async function saveVideoBuffer(payload = {}) {
  const fileName = sanitizeFileName(payload.fileName);
  const base64 = String(payload.base64 || '');
  if (!base64) return { ok: false, error: 'missing_base64' };
  // Cap ~512MB decoded to avoid memory abuse from renderer
  if (base64.length > 700_000_000) return { ok: false, error: 'payload_too_large' };

  const saved = await getSavedDirectory();
  const dir = saved.path || '';
  if (!dir) return { ok: false, error: 'no_directory' };
  if (!path.isAbsolute(dir)) return { ok: false, error: 'invalid_directory' };

  // Reject any attempt to override directory from renderer
  if (payload.directoryPath) {
    const requested = path.resolve(String(payload.directoryPath));
    try {
      assertInsideRoot(dir, requested);
      if (requested !== path.resolve(dir)) {
        return { ok: false, error: 'directory_override_blocked' };
      }
    } catch {
      return { ok: false, error: 'directory_override_blocked' };
    }
  }

  await fsp.mkdir(dir, { recursive: true });
  const targetRaw = await uniquePath(dir, fileName);
  const target = await assertInsideRootReal(dir, targetRaw);
  const buf = Buffer.from(base64, 'base64');
  await fsp.writeFile(target, buf);
  return {
    ok: true,
    path: target,
    fileName: path.basename(target),
    directory: dir,
  };
}

async function openPath(targetPath) {
  const saved = await getSavedDirectory();
  const allowedRoots = [saved.path, app.getPath('userData')].filter(Boolean);
  const p = String(targetPath || '');
  if (!p || !path.isAbsolute(p)) return { ok: false, error: 'invalid_path' };
  let allowed = false;
  for (const root of allowedRoots) {
    try {
      assertInsideRoot(root, p);
      allowed = true;
      break;
    } catch {
      /* try next */
    }
  }
  if (!allowed) return { ok: false, error: 'path_not_allowed' };
  const err = await shell.openPath(path.resolve(p));
  return err ? { ok: false, error: err } : { ok: true };
}

async function showItemInFolder(targetPath) {
  const saved = await getSavedDirectory();
  const allowedRoots = [saved.path, app.getPath('userData')].filter(Boolean);
  const p = String(targetPath || '');
  if (!p || !path.isAbsolute(p)) return { ok: false, error: 'invalid_path' };
  let allowed = false;
  for (const root of allowedRoots) {
    try {
      assertInsideRoot(root, p);
      allowed = true;
      break;
    } catch {
      /* try next */
    }
  }
  if (!allowed) return { ok: false, error: 'path_not_allowed' };
  shell.showItemInFolder(path.resolve(p));
  return { ok: true };
}

module.exports = {
  pickDirectory,
  getSavedDirectory,
  clearSavedDirectory,
  saveVideoBuffer,
  openPath,
  showItemInFolder,
  sanitizeFileName,
  uniquePath,
  assertInsideRoot,
  assertInsideRootReal,
};
