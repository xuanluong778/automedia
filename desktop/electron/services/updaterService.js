'use strict';

/**
 * AutoMedia Desktop — auto-update service (electron-updater).
 * Feed URL is HARDCODED — never accepted from renderer / user IPC.
 */

const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const { isNewerVersion, isDowngrade } = require('./semver');

/** Production generic feed — single source of truth (not overridable via IPC). */
const UPDATE_FEED_URL = 'https://automedia.vn/desktop-updates/';

const STATUS = Object.freeze({
  IDLE: 'IDLE',
  CHECKING: 'CHECKING',
  UPDATE_AVAILABLE: 'UPDATE_AVAILABLE',
  DOWNLOADING: 'DOWNLOADING',
  DOWNLOADED: 'DOWNLOADED',
  ERROR: 'ERROR',
  UP_TO_DATE: 'UP_TO_DATE',
});

let started = false;
/** @type {import('electron').BrowserWindow | null} */
let boundMain = null;
/** @type {(channel: string, payload: object) => void} */
let emitFn = null;
/** @type {ReturnType<typeof snapshot>} */
let state = null;
let dismissedForVersion = null;
let autoCheckTimer = null;

function currentVersion() {
  try {
    return String(process.env.AUTOMEDIA_FAKE_VERSION || app.getVersion() || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function snapshot(partial = {}) {
  const next = {
    status: STATUS.IDLE,
    currentVersion: currentVersion(),
    newVersion: null,
    percent: 0,
    releaseNotes: null,
    message: null,
    feedUrl: UPDATE_FEED_URL,
    updatedAt: Date.now(),
    ...partial,
  };
  state = next;
  return next;
}

function getState() {
  return state || snapshot();
}

function emit(partial) {
  const payload = snapshot({ ...getState(), ...partial, currentVersion: currentVersion(), updatedAt: Date.now() });
  if (typeof emitFn === 'function') {
    try {
      emitFn('updater:status', payload);
    } catch {
      /* ignore */
    }
  } else if (boundMain && !boundMain.isDestroyed()) {
    try {
      boundMain.webContents.send('updater:status', payload);
    } catch {
      /* ignore */
    }
  }
  return payload;
}

function extractReleaseNotes(info) {
  if (!info) return null;
  const notes = info.releaseNotes;
  if (typeof notes === 'string' && notes.trim()) return notes.trim();
  if (Array.isArray(notes)) {
    return notes
      .map((n) => (typeof n === 'string' ? n : n?.note || ''))
      .filter(Boolean)
      .join('\n')
      .trim() || null;
  }
  if (typeof info.releaseName === 'string' && info.releaseName.trim()) return info.releaseName.trim();
  return null;
}

function configureUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  // Never trust renderer-supplied URLs.
  autoUpdater.setFeedURL({
    provider: 'generic',
    url: UPDATE_FEED_URL,
  });
}

function initUpdater(mainWindow, { send, onStatus } = {}) {
  boundMain = mainWindow || boundMain;
  if (typeof send === 'function') emitFn = send;
  if (typeof onStatus === 'function') {
    const prev = emitFn;
    emitFn = (channel, payload) => {
      if (typeof prev === 'function') prev(channel, payload);
      if (channel === 'updater:status') onStatus(payload);
    };
  }

  if (started) return autoUpdater;
  started = true;
  configureUpdater();

  autoUpdater.on('checking-for-update', () => {
    emit({ status: STATUS.CHECKING, message: 'Đang kiểm tra cập nhật…', percent: 0 });
  });

  autoUpdater.on('update-available', (info) => {
    const remote = String(info?.version || '');
    const local = currentVersion();
    if (!remote || isDowngrade(remote, local) || !isNewerVersion(remote, local)) {
      emit({
        status: STATUS.UP_TO_DATE,
        newVersion: null,
        releaseNotes: null,
        message: 'Bạn đang dùng phiên bản mới nhất',
        percent: 0,
      });
      return;
    }
    if (dismissedForVersion && dismissedForVersion === remote) {
      emit({
        status: STATUS.UPDATE_AVAILABLE,
        newVersion: remote,
        releaseNotes: extractReleaseNotes(info),
        message: 'Có phiên bản mới (đã tạm ẩn)',
        percent: 0,
        silenced: true,
      });
      return;
    }
    emit({
      status: STATUS.UPDATE_AVAILABLE,
      newVersion: remote,
      releaseNotes: extractReleaseNotes(info),
      message: 'AutoMedia có phiên bản mới',
      percent: 0,
      silenced: false,
    });
  });

  autoUpdater.on('update-not-available', () => {
    emit({
      status: STATUS.UP_TO_DATE,
      newVersion: null,
      releaseNotes: null,
      message: 'Bạn đang dùng phiên bản mới nhất',
      percent: 0,
    });
  });

  autoUpdater.on('error', (err) => {
    emit({
      status: STATUS.ERROR,
      message: friendlyError(err),
      percent: getState().percent || 0,
    });
  });

  autoUpdater.on('download-progress', (p) => {
    const percent = Math.max(0, Math.min(100, Math.round(Number(p?.percent) || 0)));
    emit({
      status: STATUS.DOWNLOADING,
      percent,
      message: `Đang tải cập nhật… ${percent}%`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    const remote = String(info?.version || getState().newVersion || '');
    emit({
      status: STATUS.DOWNLOADED,
      newVersion: remote || getState().newVersion,
      releaseNotes: extractReleaseNotes(info) || getState().releaseNotes,
      percent: 100,
      message: 'Bản cập nhật đã sẵn sàng',
    });
  });

  emit(getState());
  return autoUpdater;
}

function friendlyError(err) {
  const raw = err?.message || String(err || 'Unknown error');
  if (/ENOTFOUND|ECONNREFUSED|net::|network/i.test(raw)) {
    return 'Không kết nối được máy chủ cập nhật. Kiểm tra mạng rồi thử lại.';
  }
  if (/sha512|checksum|blockmap|signature/i.test(raw)) {
    return 'File cập nhật không hợp lệ (kiểm tra toàn vẹn thất bại). Thử lại sau.';
  }
  if (/404|Not Found/i.test(raw)) {
    return 'Chưa có gói cập nhật trên máy chủ. Thử lại sau.';
  }
  return `Không thể cập nhật: ${raw.slice(0, 180)}`;
}

async function checkForUpdates(mainWindow, { silent = false } = {}) {
  initUpdater(mainWindow);
  if (!silent) {
    emit({ status: STATUS.CHECKING, message: 'Đang kiểm tra cập nhật…', percent: 0 });
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    const remote = String(result?.updateInfo?.version || '');
    const local = currentVersion();
    if (remote && isDowngrade(remote, local)) {
      emit({
        status: STATUS.UP_TO_DATE,
        newVersion: null,
        message: 'Bạn đang dùng phiên bản mới nhất',
        percent: 0,
      });
      return { ok: true, updateInfo: null, downgradeBlocked: true };
    }
    if (remote && isNewerVersion(remote, local)) {
      // Event handler also emits; ensure state is available for callers.
      return { ok: true, updateInfo: result?.updateInfo || null, updateAvailable: true };
    }
    return { ok: true, updateInfo: result?.updateInfo || null, updateAvailable: false };
  } catch (e) {
    const message = friendlyError(e);
    emit({ status: STATUS.ERROR, message });
    return { ok: false, error: message };
  }
}

async function downloadUpdate(mainWindow) {
  initUpdater(mainWindow);
  const st = getState();
  if (st.newVersion && isDowngrade(st.newVersion, currentVersion())) {
    const message = 'Không cho phép hạ cấp phiên bản.';
    emit({ status: STATUS.ERROR, message });
    return { ok: false, error: message };
  }
  emit({ status: STATUS.DOWNLOADING, percent: 0, message: 'Đang tải cập nhật… 0%' });
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (e) {
    const message = friendlyError(e);
    emit({ status: STATUS.ERROR, message });
    return { ok: false, error: message };
  }
}

function quitAndInstall(mainWindow) {
  initUpdater(mainWindow);
  const st = getState();
  if (st.status !== STATUS.DOWNLOADED) {
    return { ok: false, error: 'Chưa có bản cập nhật sẵn sàng để cài.' };
  }
  try {
    // isSilent=false, isForceRunAfter=true
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true);
      } catch {
        app.relaunch();
        app.quit();
      }
    });
    return { ok: true };
  } catch (e) {
    const message = friendlyError(e);
    emit({ status: STATUS.ERROR, message });
    return { ok: false, error: message };
  }
}

function dismissUpdate() {
  const st = getState();
  if (st.newVersion) dismissedForVersion = st.newVersion;
  emit({
    status: STATUS.UPDATE_AVAILABLE,
    silenced: true,
    message: 'Đã để sau — bạn có thể cập nhật trong Cài đặt.',
  });
  return { ok: true };
}

function scheduleAutoCheck(mainWindow, delayMs = 4500) {
  initUpdater(mainWindow);
  if (autoCheckTimer) clearTimeout(autoCheckTimer);
  autoCheckTimer = setTimeout(() => {
    checkForUpdates(mainWindow, { silent: true }).catch(() => {});
  }, delayMs);
}

module.exports = {
  STATUS,
  UPDATE_FEED_URL,
  initUpdater,
  checkForUpdates,
  downloadUpdate,
  quitAndInstall,
  dismissUpdate,
  getState,
  scheduleAutoCheck,
  configureUpdater,
};
