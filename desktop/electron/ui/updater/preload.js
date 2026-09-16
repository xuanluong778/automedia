'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'updater:check',
  'updater:download',
  'updater:quitAndInstall',
  'updater:getStatus',
  'updater:later',
  'updater:closeUi',
  'updater:retry',
]);

function invoke(channel, ...args) {
  if (!INVOKE.has(channel)) return Promise.reject(new Error('blocked'));
  return ipcRenderer.invoke(channel, ...args);
}

contextBridge.exposeInMainWorld('updaterUI', {
  getStatus: () => invoke('updater:getStatus'),
  check: () => invoke('updater:check'),
  download: () => invoke('updater:download'),
  quitAndInstall: () => invoke('updater:quitAndInstall'),
  later: () => invoke('updater:later'),
  retry: () => invoke('updater:retry'),
  close: () => invoke('updater:closeUi'),
  onStatus: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_e, payload) => listener(payload);
    ipcRenderer.on('updater:status', wrapped);
    return () => ipcRenderer.removeListener('updater:status', wrapped);
  },
});
