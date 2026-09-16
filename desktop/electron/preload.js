'use strict';

/**
 * Preload — MUST be self-contained (no relative requires).
 * Sandboxed / packaged Electron often fails on relative ipc module requires and then
 * window.electronAPI never appears → web shows "Tải AutoMedia" like a browser.
 *
 * contextIsolation=true; nodeIntegration=false; no Node leaks.
 * Update feed URL is NEVER accepted from renderer.
 */
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE_CHANNELS = new Set([
  'desktop:getInfo',
  'fs:pickDirectory',
  'fs:getSavedDirectory',
  'fs:clearSavedDirectory',
  'fs:saveVideoBuffer',
  'fs:openPath',
  'fs:showItemInFolder',
  'chrome:listProfiles',
  'chrome:launchProfile',
  'chrome:detectInstall',
  'updater:check',
  'updater:checkSilent',
  'updater:download',
  'updater:quitAndInstall',
  'updater:getStatus',
  'updater:later',
  'updater:closeUi',
  'updater:openUi',
  'updater:retry',
  'updater:dismiss',
]);

const ON_CHANNELS = new Set(['updater:status']);

function invoke(channel, ...args) {
  if (!INVOKE_CHANNELS.has(channel)) {
    return Promise.reject(new Error(`IPC channel blocked: ${channel}`));
  }
  return ipcRenderer.invoke(channel, ...args);
}

function on(channel, listener) {
  if (!ON_CHANNELS.has(channel)) {
    throw new Error(`IPC on-channel blocked: ${channel}`);
  }
  if (typeof listener !== 'function') return () => {};
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const electronAPI = Object.freeze({
  platform: process.platform,
  isDesktop: true,

  getInfo: () => invoke('desktop:getInfo'),

  pickDirectory: () => invoke('fs:pickDirectory'),
  getSavedDirectory: () => invoke('fs:getSavedDirectory'),
  clearSavedDirectory: () => invoke('fs:clearSavedDirectory'),
  saveVideoBuffer: (payload) =>
    invoke('fs:saveVideoBuffer', {
      fileName: payload?.fileName,
      base64: payload?.base64,
    }),
  openPath: (p) => invoke('fs:openPath', p),
  showItemInFolder: (p) => invoke('fs:showItemInFolder', p),

  detectChrome: () => invoke('chrome:detectInstall'),
  listChromeProfiles: () => invoke('chrome:listProfiles'),
  launchChromeProfile: (payload) =>
    invoke('chrome:launchProfile', {
      slug: payload?.slug,
      url: payload?.url,
      browserPath: payload?.browserPath,
    }),

  checkForUpdates: () => invoke('updater:check'),
  checkForUpdatesSilent: () => invoke('updater:checkSilent'),
  downloadUpdate: () => invoke('updater:download'),
  quitAndInstall: () => invoke('updater:quitAndInstall'),
  getUpdateStatus: () => invoke('updater:getStatus'),
  openUpdateUi: () => invoke('updater:openUi'),
  dismissUpdate: () => invoke('updater:dismiss'),
  onUpdaterStatus: (listener) => on('updater:status', listener),
});

try {
  contextBridge.exposeInMainWorld('electronAPI', electronAPI);
  contextBridge.exposeInMainWorld('__AUTOMEDIA_DESKTOP__', true);
} catch (err) {
  // Last-resort signal for diagnostics (should not happen with contextIsolation).
  console.error('[AutoMedia preload] contextBridge failed:', err?.message || err);
}
