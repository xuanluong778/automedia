/**
 * Auto-save completed MP4 via File System Access API (Chrome/Edge).
 *
 * Dedupe lifecycle per video id:
 *   begin → status "saving"  (blocks concurrent polling duplicates)
 *   success write → status "saved"  (only after file is on disk)
 *   failure → status "failed"  (claim released for Retry / manual download)
 *
 * Automatic <a download> is unreliable (browsers often block it). Fallback returns
 * needs_manual so the UI can show an explicit Download button.
 */

const PREFS_KEY = 'veo3pro_autosave_video_v1';
const HANDLE_DB = 'veo3pro_autosave_fs';
const HANDLE_DB_VERSION = 2;
const HANDLE_STORE = 'handles';
const DEDUPE_STORE = 'savedKeys';
const HANDLE_KEY = 'videoDir';

/** @typedef {'saving'|'saved'|'failed'} AutosaveClaimStatus */

/** @type {Map<string, { status: AutosaveClaimStatus, updatedAt: number }>} */
const memoryClaims = new Map();

export function getElectronAPI() {
  try {
    return typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
  } catch {
    return null;
  }
}

export function isDesktopApp() {
  return Boolean(getElectronAPI()?.isDesktop);
}

export function isFileSystemAccessSupported() {
  if (getElectronAPI()?.pickDirectory) return true;
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export function loadAutoSavePrefs() {
  const defaults = { enabled: false, folderLabel: '' };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    const j = JSON.parse(raw);
    return {
      enabled: Boolean(j?.enabled),
      folderLabel: typeof j?.folderLabel === 'string' ? j.folderLabel : '',
    };
  } catch {
    return defaults;
  }
}

export function saveAutoSavePrefs(prefs) {
  const next = {
    enabled: Boolean(prefs?.enabled),
    folderLabel: typeof prefs?.folderLabel === 'string' ? prefs.folderLabel : '',
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota / private mode */
  }
  return next;
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, HANDLE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE)) {
        db.createObjectStore(HANDLE_STORE);
      }
      if (!db.objectStoreNames.contains(DEDUPE_STORE)) {
        db.createObjectStore(DEDUPE_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function persistDirectoryHandle(handle) {
  const db = await openHandleDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadDirectoryHandle() {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const req = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearDirectoryHandle() {
  try {
    const db = await openHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}

async function readClaimRow(key) {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DEDUPE_STORE, 'readonly');
      const req = tx.objectStore(DEDUPE_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function writeClaimRow(key, status) {
  const row = { key, status, updatedAt: Date.now() };
  memoryClaims.set(key, { status, updatedAt: row.updatedAt });
  try {
    const db = await openHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DEDUPE_STORE, 'readwrite');
      tx.objectStore(DEDUPE_STORE).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* memory still authoritative this session */
  }
  return row;
}

/**
 * Begin save: transition to "saving".
 * Blocks if already saving or saved. Allows retry when previous status is failed/absent.
 * @returns {Promise<boolean>}
 */
export async function beginAutosave(key) {
  const k = String(key || '').trim();
  if (!k) return false;

  const mem = memoryClaims.get(k);
  if (mem?.status === 'saving' || mem?.status === 'saved') return false;

  const row = await readClaimRow(k);
  const dbStatus = row?.status;
  if (dbStatus === 'saving' || dbStatus === 'saved') {
    memoryClaims.set(k, { status: dbStatus, updatedAt: row.updatedAt || Date.now() });
    return false;
  }

  // Claim immediately in memory to block concurrent polls, then persist.
  memoryClaims.set(k, { status: 'saving', updatedAt: Date.now() });
  await writeClaimRow(k, 'saving');
  return true;
}

/** Mark saved — only call after successful FS write or confirmed manual download. */
export async function completeAutosave(key) {
  const k = String(key || '').trim();
  if (!k) return;
  await writeClaimRow(k, 'saved');
}

/** Mark failed / release for Retry. */
export async function failAutosave(key) {
  const k = String(key || '').trim();
  if (!k) return;
  await writeClaimRow(k, 'failed');
}

/** @deprecated use beginAutosave — kept for tests/compat */
export async function claimAutosaveKey(key) {
  return beginAutosave(key);
}

export async function ensureDirWritePermission(handle) {
  if (!handle) return false;
  // Electron stub handle — path already chosen via native dialog.
  if (handle.__electron) return true;
  try {
    const opts = { mode: 'readwrite' };
    if (typeof handle.queryPermission === 'function') {
      let state = await handle.queryPermission(opts);
      if (state === 'granted') return true;
      if (state === 'prompt' && typeof handle.requestPermission === 'function') {
        state = await handle.requestPermission(opts);
        return state === 'granted';
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function pickAutosaveDirectory() {
  const electron = getElectronAPI();
  if (electron?.pickDirectory) {
    const r = await electron.pickDirectory();
    if (!r || r.canceled || !r.ok) {
      const err = new Error('Đã hủy chọn thư mục.');
      err.name = 'AbortError';
      throw err;
    }
    const handle = {
      __electron: true,
      name: r.label || 'Thư mục Desktop',
      path: r.path,
    };
    await persistDirectoryHandle(handle);
    return handle;
  }

  if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
    const err = new Error('Trình duyệt không hỗ trợ File System Access API (cần Chrome/Edge trên HTTPS).');
    err.code = 'UNSUPPORTED';
    throw err;
  }
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  const ok = await ensureDirWritePermission(handle);
  if (!ok) {
    const err = new Error('Chưa được cấp quyền ghi vào thư mục đã chọn.');
    err.code = 'PERMISSION_DENIED';
    throw err;
  }
  await persistDirectoryHandle(handle);
  return handle;
}

export function safeFileName(name) {
  const base = String(name || 'automedia-video.mp4').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  return base || 'automedia-video.mp4';
}

function splitNameExt(filename) {
  const safe = safeFileName(filename);
  const i = safe.lastIndexOf('.');
  if (i <= 0) return { stem: safe, ext: '.mp4' };
  return { stem: safe.slice(0, i), ext: safe.slice(i) };
}

export async function fileExistsInDirectory(handle, name) {
  try {
    await handle.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** Never silently overwrite — add timestamp / numeric suffix when name exists. */
export async function uniqueFileNameInDirectory(handle, filename) {
  const { stem, ext } = splitNameExt(filename);
  const primary = `${stem}${ext}`;
  if (!(await fileExistsInDirectory(handle, primary))) return primary;

  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(
    now.getHours(),
  ).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  const withStamp = `${stem}-${stamp}${ext}`;
  if (!(await fileExistsInDirectory(handle, withStamp))) return withStamp;

  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem}-${stamp}-${i}${ext}`;
    if (!(await fileExistsInDirectory(handle, candidate))) return candidate;
  }
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Date.now());
  return `${stem}-${stamp}-${rand}${ext}`;
}

export async function writeBlobToDirectory(handle, filename, blob) {
  const name = await uniqueFileNameInDirectory(handle, filename);
  const fileHandle = await handle.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
  return name;
}

/**
 * Attempt programmatic download. Browsers frequently ignore this outside a user gesture.
 * Always treat as unverified — UI must offer manual Download.
 */
export function triggerBrowserDownload(blob, filename) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = safeFileName(filename);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Keep object URL briefly; caller may also keep blob for manual button.
  setTimeout(() => {
    try {
      URL.revokeObjectURL(href);
    } catch {
      /* ignore */
    }
  }, 60_000).unref?.();
  return href;
}

/**
 * Manual download from UI button (user gesture) — then mark saved.
 */
export async function manualDownloadAndComplete({ blob, filename, dedupeKey, onLog } = {}) {
  const log = typeof onLog === 'function' ? onLog : () => {};
  const key = String(dedupeKey || '').trim();
  const name = safeFileName(filename);
  if (!blob) throw new Error('Không có dữ liệu video để tải.');
  triggerBrowserDownload(blob, name);
  if (key) await completeAutosave(key);
  log(`Đã tải thủ công «${name}».`);
  return { status: 'saved', fileName: name, via: 'manual' };
}

/**
 * @returns {Promise<{
 *   status: 'skipped'|'saved'|'duplicate'|'failed'|'needs_manual',
 *   reason?: string,
 *   fileName?: string,
 *   dedupeKey?: string,
 *   blob?: Blob,
 * }>}
 */
export async function tryAutoSaveCompletedVideo({
  blob,
  filename,
  dedupeKey,
  enabled,
  directoryHandle,
  onLog,
} = {}) {
  const log = typeof onLog === 'function' ? onLog : () => {};
  const key = String(dedupeKey || '').trim();
  const name = safeFileName(filename);

  if (!blob) return { status: 'skipped', reason: 'no_blob' };
  if (!enabled) return { status: 'skipped', reason: 'disabled' };
  if (!key) return { status: 'skipped', reason: 'no_key' };

  const began = await beginAutosave(key);
  if (!began) {
    const mem = memoryClaims.get(key);
    const reason = mem?.status === 'saving' ? 'in_progress' : 'already_saved';
    log(`Autosave: bỏ qua (${reason}).`);
    return { status: 'duplicate', reason, dedupeKey: key };
  }

  const toManual = async (reason, errMsg) => {
    log(
      `Autosave chưa ghi được file (${reason})${errMsg ? `: ${errMsg}` : ''}. ` +
        `Trình duyệt có thể chặn tải tự động — dùng nút Download thủ công / Retry.`,
    );
    await failAutosave(key);
    // Best-effort auto click (often blocked) + surface manual UI.
    try {
      triggerBrowserDownload(blob, name);
    } catch {
      /* ignore */
    }
    return {
      status: 'needs_manual',
      reason,
      fileName: name,
      dedupeKey: key,
      blob,
    };
  };

  const toFailed = async (reason, errMsg) => {
    log(`Autosave thất bại (${reason})${errMsg ? `: ${errMsg}` : ''} — có thể Retry.`);
    await failAutosave(key);
    return { status: 'failed', reason, fileName: name, dedupeKey: key, blob };
  };

  // --- Desktop (Electron) native FS — feature-detect only; browser path unchanged below ---
  const electron = getElectronAPI();
  if (electron?.saveVideoBuffer) {
    try {
      let dirPath = directoryHandle?.path || (await loadDirectoryHandle())?.path || null;
      if (!dirPath) {
        const savedDir = await electron.getSavedDirectory();
        dirPath = savedDir?.path || null;
      }
      if (!dirPath) return toManual('no_folder');
      const base64 = await blobToBase64(blob);
      const saved = await electron.saveVideoBuffer({
        fileName: name,
        base64,
        directoryPath: dirPath,
      });
      if (saved?.ok) {
        await completeAutosave(key);
        log(`Autosave (Desktop): đã lưu «${saved.fileName}».`);
        return { status: 'saved', fileName: saved.fileName, dedupeKey: key, via: 'electron' };
      }
      return toManual('electron_save_failed', saved?.error || 'save_failed');
    } catch (e) {
      return toManual('electron_error', e?.message || String(e));
    }
  }

  if (!isFileSystemAccessSupported()) {
    return toManual('unsupported');
  }

  let handle = directoryHandle || null;
  if (!handle) handle = await loadDirectoryHandle();
  if (!handle) return toManual('no_folder');
  if (handle.__electron) {
    // Stale desktop handle in a normal browser session — fall back to manual.
    return toManual('electron_unavailable');
  }

  const permitted = await ensureDirWritePermission(handle);
  if (!permitted) return toManual('permission');

  try {
    const written = await writeBlobToDirectory(handle, name, blob);
    await completeAutosave(key);
    log(`Autosave: đã lưu «${written}» vào thư mục đã chọn.`);
    return { status: 'saved', fileName: written, dedupeKey: key };
  } catch (e) {
    // Write failure → try manual path (do not mark saved).
    return toManual('write_error', e?.message || String(e));
  }
}

async function blobToBase64(blob) {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Test helper: reset in-memory claims between unit tests. */
export function __resetAutosaveMemoryForTests() {
  memoryClaims.clear();
}
