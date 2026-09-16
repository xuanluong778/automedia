/**
 * IPC channel whitelist — single source of truth for main + preload + tests.
 * Only these channels may be invoked from the renderer.
 */
'use strict';

const INVOKE_CHANNELS = Object.freeze([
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

const ON_CHANNELS = Object.freeze([
  'updater:status',
]);

function isAllowedInvoke(channel) {
  return INVOKE_CHANNELS.includes(channel);
}

function isAllowedOn(channel) {
  return ON_CHANNELS.includes(channel);
}

module.exports = {
  INVOKE_CHANNELS,
  ON_CHANNELS,
  isAllowedInvoke,
  isAllowedOn,
};
