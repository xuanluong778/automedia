'use strict';

const path = require('path');
const { BrowserWindow } = require('electron');

/** @type {BrowserWindow | null} */
let win = null;

function getWindow() {
  return win && !win.isDestroyed() ? win : null;
}

function showUpdaterWindow(parent) {
  const existing = getWindow();
  if (existing) {
    existing.show();
    existing.focus();
    return existing;
  }

  win = new BrowserWindow({
    width: 480,
    height: 520,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    frame: false,
    transparent: true,
    show: false,
    parent: parent && !parent.isDestroyed() ? parent : undefined,
    modal: false, // keep main UI usable while downloading
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    win = null;
  });
  return win;
}

function hideUpdaterWindow() {
  const existing = getWindow();
  if (existing) existing.close();
}

function broadcastStatus(payload) {
  const existing = getWindow();
  if (existing) {
    try {
      existing.webContents.send('updater:status', payload);
    } catch {
      /* ignore */
    }
  }
}

module.exports = {
  showUpdaterWindow,
  hideUpdaterWindow,
  broadcastStatus,
  getWindow,
};
