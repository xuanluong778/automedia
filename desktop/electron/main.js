'use strict';

/**
 * AutoMedia Desktop — Electron main process
 * Loads production web https://automedia.vn (backend/auth/credit stay on VPS).
 * Security: contextIsolation=true, nodeIntegration=false, IPC whitelist.
 *
 * NOTE: sandbox is false because packaged sandboxed preloads historically broke
 * relative requires and left window.electronAPI undefined (web download CTAs leaked).
 * Preload is now self-contained; contextIsolation still isolates the page.
 */

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, session, Menu, shell } = require('electron');
const { INVOKE_CHANNELS, isAllowedInvoke } = require('./ipc/channels');
const fsService = require('./services/fsService');
const chromeService = require('./services/chromeService');
const updaterService = require('./services/updaterService');
const updateWindow = require('./ui/updater/window');

const PROD_URL = process.env.AUTOMEDIA_DESKTOP_URL || 'https://automedia.vn';
const isDev = process.env.AUTOMEDIA_DESKTOP_DEV === '1';
const PRELOAD_PATH = path.join(__dirname, 'preload.js');

/** @type {BrowserWindow | null} */
let mainWindow = null;

function assertPreloadExists() {
  if (!fs.existsSync(PRELOAD_PATH)) {
    console.error('[AutoMedia] CRITICAL: preload missing at', PRELOAD_PATH);
  } else {
    console.log('[AutoMedia] preload OK:', PRELOAD_PATH);
  }
}

function broadcastUpdaterStatus(payload) {
  updateWindow.broadcastStatus(payload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('updater:status', payload);
    } catch {
      /* ignore */
    }
  }
  if (payload?.status === 'UPDATE_AVAILABLE' && !payload?.silenced) {
    updateWindow.showUpdaterWindow(mainWindow);
  }
  if (payload?.status === 'DOWNLOADED') {
    updateWindow.showUpdaterWindow(mainWindow);
  }
  if (payload?.status === 'ERROR') {
    updateWindow.showUpdaterWindow(mainWindow);
  }
}

function injectFile(win, relativeName) {
  try {
    const scriptPath = path.join(__dirname, 'ui', relativeName);
    const code = fs.readFileSync(scriptPath, 'utf8');
    return win.webContents.executeJavaScript(code, true);
  } catch (e) {
    console.error('[AutoMedia] inject failed', relativeName, e?.message || e);
    return Promise.resolve();
  }
}

function injectDesktopEnhancements(win) {
  if (!win || win.isDestroyed()) return;
  // Shell first (chrome + hide download), then settings card injector.
  injectFile(win, 'inject-desktop-shell.js')
    .then(() => injectFile(win, 'inject-settings-update.js'))
    .catch(() => {});
}

function webPrefs() {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    // false: reliable packaged preload exposure (ROOT_CAUSE fix)
    sandbox: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
  };
}

function buildAppMenu() {
  const template = [
    {
      label: 'AutoMedia',
      submenu: [
        {
          label: 'Kiểm tra cập nhật',
          click: () => {
            updateWindow.showUpdaterWindow(mainWindow);
            updaterService.checkForUpdates(mainWindow).catch(() => {});
          },
        },
        {
          label: 'Cài đặt → Cập nhật phần mềm',
          click: () => {
            updateWindow.showUpdaterWindow(mainWindow);
            updaterService.checkForUpdates(mainWindow).catch(() => {});
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Thoát' },
      ],
    },
    {
      label: 'Xem',
      submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isTrustedAppHost(hostname) {
  if (!hostname) return false;
  if (hostname === 'automedia.vn' || hostname.endsWith('.automedia.vn')) return true;
  if (hostname === 'accounts.google.com') return true;
  if (isDev && (hostname === 'localhost' || hostname === '127.0.0.1')) return true;
  return false;
}

/** Open http(s) in the OS browser — never load third-party sites inside the shell. */
function openInSystemBrowser(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    void shell.openExternal(u.toString());
    return true;
  } catch {
    return false;
  }
}

function createWindow() {
  assertPreloadExists();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    title: 'AutoMedia Desktop',
    show: false,
    autoHideMenuBar: false,
    webPreferences: webPrefs(),
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());

  // target=_blank / window.open: keep automedia in-app; Canva/Drive/etc → system browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (isTrustedAppHost(u.hostname)) {
        // /go/* is an intentional outbound hop (Canva, Drive) — open in OS browser
        if (u.pathname.startsWith('/go/')) {
          openInSystemBrowser(url);
          return { action: 'deny' };
        }
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            webPreferences: webPrefs(),
          },
        };
      }
      openInSystemBrowser(url);
    } catch {
      /* deny */
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const u = new URL(url);
      if (isTrustedAppHost(u.hostname)) return;
      event.preventDefault();
      openInSystemBrowser(url);
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('dom-ready', () => injectDesktopEnhancements(mainWindow));
  mainWindow.webContents.on('did-finish-load', () => {
    injectDesktopEnhancements(mainWindow);
    // Verify bridge from main side
    mainWindow.webContents
      .executeJavaScript(
        `({ hasAPI: !!(window.electronAPI && window.electronAPI.isDesktop === true), keys: window.electronAPI ? Object.keys(window.electronAPI) : [] })`,
        true,
      )
      .then((r) => {
        console.log('[AutoMedia] renderer bridge:', JSON.stringify(r));
        if (!r?.hasAPI) {
          console.error('[AutoMedia] CRITICAL: window.electronAPI.isDesktop not present after load');
        }
      })
      .catch((e) => console.error('[AutoMedia] bridge probe failed', e?.message || e));
  });

  const target =
    isDev && process.env.AUTOMEDIA_DESKTOP_DEV_URL ? process.env.AUTOMEDIA_DESKTOP_DEV_URL : PROD_URL;
  mainWindow.loadURL(target);

  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  updaterService.initUpdater(mainWindow, { send: (_ch, payload) => broadcastUpdaterStatus(payload) });
  updaterService.scheduleAutoCheck(mainWindow, 4000);
}

function registerIpc() {
  ipcMain.handle('desktop:getInfo', async () => ({
    ok: true,
    name: 'AutoMedia Desktop',
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    prodUrl: PROD_URL,
    updateFeed: updaterService.UPDATE_FEED_URL,
  }));

  ipcMain.handle('fs:pickDirectory', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    return fsService.pickDirectory(win);
  });
  ipcMain.handle('fs:getSavedDirectory', async () => fsService.getSavedDirectory());
  ipcMain.handle('fs:clearSavedDirectory', async () => fsService.clearSavedDirectory());
  ipcMain.handle('fs:saveVideoBuffer', async (_e, payload) => fsService.saveVideoBuffer(payload || {}));
  ipcMain.handle('fs:openPath', async (_e, p) => fsService.openPath(p));
  ipcMain.handle('fs:showItemInFolder', async (_e, p) => fsService.showItemInFolder(p));

  ipcMain.handle('chrome:detectInstall', async () => chromeService.detectInstall());
  ipcMain.handle('chrome:listProfiles', async () => chromeService.listProfiles());
  ipcMain.handle('chrome:launchProfile', async (_e, payload) => chromeService.launchProfile(payload || {}));

  ipcMain.handle('updater:check', async () => {
    updateWindow.showUpdaterWindow(mainWindow);
    return updaterService.checkForUpdates(mainWindow);
  });
  ipcMain.handle('updater:checkSilent', async () => updaterService.checkForUpdates(mainWindow, { silent: true }));
  ipcMain.handle('updater:download', async () => {
    updateWindow.showUpdaterWindow(mainWindow);
    return updaterService.downloadUpdate(mainWindow);
  });
  ipcMain.handle('updater:quitAndInstall', async () => updaterService.quitAndInstall(mainWindow));
  ipcMain.handle('updater:getStatus', async () => updaterService.getState());
  ipcMain.handle('updater:later', async () => {
    const r = updaterService.dismissUpdate();
    updateWindow.hideUpdaterWindow();
    return r;
  });
  ipcMain.handle('updater:dismiss', async () => {
    const r = updaterService.dismissUpdate();
    updateWindow.hideUpdaterWindow();
    return r;
  });
  ipcMain.handle('updater:closeUi', async () => {
    updateWindow.hideUpdaterWindow();
    return { ok: true };
  });
  ipcMain.handle('updater:openUi', async () => {
    updateWindow.showUpdaterWindow(mainWindow);
    return { ok: true, state: updaterService.getState() };
  });
  ipcMain.handle('updater:retry', async () => {
    updateWindow.showUpdaterWindow(mainWindow);
    const st = updaterService.getState();
    if (st.status === updaterService.STATUS.ERROR && st.newVersion) {
      return updaterService.downloadUpdate(mainWindow);
    }
    return updaterService.checkForUpdates(mainWindow);
  });

  void INVOKE_CHANNELS;
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allow = ['clipboard-read', 'clipboard-sanitized-write', 'media'].includes(permission);
    callback(allow);
  });

  buildAppMenu();
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

module.exports = { isAllowedInvoke, PROD_URL, PRELOAD_PATH };
