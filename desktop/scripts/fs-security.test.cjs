/**
 * Native FS + IPC security unit tests (no Electron app launch).
 */
'use strict';

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');

const channels = require(path.join(__dirname, '..', 'electron', 'ipc', 'channels'));
const fsService = require(path.join(__dirname, '..', 'electron', 'services', 'fsService'));
const chromeService = require(path.join(__dirname, '..', 'electron', 'services', 'chromeService'));

// --- IPC whitelist ---
assert.equal(channels.isAllowedInvoke('fs:saveVideoBuffer'), true);
assert.equal(channels.isAllowedInvoke('shell.openExternal'), false);
assert.equal(channels.isAllowedInvoke('child_process.exec'), false);
assert.equal(channels.isAllowedInvoke('fs:rmdir'), false);
assert.ok(!channels.INVOKE_CHANNELS.includes('fs:readFile'));
assert.ok(!channels.INVOKE_CHANNELS.includes('fs:writeFile'));

// --- Path traversal ---
const root = path.join(os.tmpdir(), 'automedia-fs-root');
fs.mkdirSync(root, { recursive: true });
assert.doesNotThrow(() => fsService.assertInsideRoot(root, path.join(root, 'a.mp4')));
assert.throws(() => fsService.assertInsideRoot(root, path.join(root, '..', 'etc', 'passwd')));
assert.throws(() => fsService.assertInsideRoot(root, path.resolve('/etc/passwd')));
assert.throws(() => fsService.assertInsideRoot(root, path.join(root, '..', 'outside.mp4')));

// sanitize strips path segments
assert.equal(fsService.sanitizeFileName('../etc/passwd'), 'passwd');
assert.equal(fsService.sanitizeFileName('a/b\\c.mp4'), 'c.mp4');

// Chrome browser path whitelist
const detected = [{ path: '/usr/bin/google-chrome', kind: 'chrome' }];
assert.equal(chromeService.isAllowedBrowserPath('/usr/bin/google-chrome', detected), true);
assert.equal(chromeService.isAllowedBrowserPath('/bin/sh', detected), false);
assert.equal(chromeService.isAllowedBrowserPath('/usr/bin/python3', detected), false);

console.log('NATIVE_FS_SECURITY unit checks PASS');
console.log('IPC_SECURITY unit checks PASS');
