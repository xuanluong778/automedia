/**
 * IPC contract tests (no Electron runtime required).
 */
'use strict';

const assert = require('assert');
const path = require('path');
const channels = require(path.join(__dirname, '..', 'electron', 'ipc', 'channels'));
const fsService = require(path.join(__dirname, '..', 'electron', 'services', 'fsService'));

assert.ok(channels.INVOKE_CHANNELS.includes('fs:saveVideoBuffer'));
assert.ok(channels.INVOKE_CHANNELS.includes('chrome:launchProfile'));
assert.ok(channels.INVOKE_CHANNELS.includes('updater:getStatus'));
assert.ok(channels.INVOKE_CHANNELS.includes('updater:openUi'));
assert.ok(channels.INVOKE_CHANNELS.includes('updater:checkSilent'));
assert.ok(channels.INVOKE_CHANNELS.includes('updater:dismiss'));
assert.ok(channels.INVOKE_CHANNELS.includes('updater:retry'));
assert.equal(channels.isAllowedInvoke('fs:saveVideoBuffer'), true);
assert.equal(channels.isAllowedInvoke('fs:rmdir'), false);
assert.equal(channels.isAllowedInvoke('child_process.exec'), false);
assert.equal(channels.isAllowedInvoke('updater:setFeedURL'), false);
assert.equal(channels.isAllowedOn('updater:status'), true);
assert.equal(channels.isAllowedOn('fs:saveVideoBuffer'), false);

assert.equal(fsService.sanitizeFileName('a/b\\c.mp4'), 'c.mp4');
assert.equal(fsService.sanitizeFileName(''), 'veo3pro-video.mp4');
assert.equal(fsService.sanitizeFileName('../x.mp4'), 'x.mp4');

console.log('IPC contract tests PASS');
console.log('DESKTOP_IPC_CONTRACT = PASS');
