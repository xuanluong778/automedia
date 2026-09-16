/**
 * Static security audit for Electron desktop shell.
 * Exit 0 = PASS, 1 = FAIL.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = path.join(__dirname, '..');
const mainPath = path.join(root, 'electron', 'main.js');
const preloadPath = path.join(root, 'electron', 'preload.js');
const channelsPath = path.join(root, 'electron', 'ipc', 'channels.js');

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
}

const mainSrc = fs.readFileSync(mainPath, 'utf8');
const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
const channels = require(channelsPath);

check('contextIsolation=true', /contextIsolation:\s*true/.test(mainSrc));
check('nodeIntegration=false', /nodeIntegration:\s*false/.test(mainSrc));
check('sandbox=true', /sandbox:\s*true/.test(mainSrc));
check('webSecurity=true', /webSecurity:\s*true/.test(mainSrc));
check('no nodeIntegration true', !/nodeIntegration:\s*true/.test(mainSrc));
check('preload uses contextBridge', /contextBridge\.exposeInMainWorld\(\s*['"]electronAPI['"]/.test(preloadSrc));
check('preload IPC whitelist invoke', /isAllowedInvoke/.test(preloadSrc));
check('channels whitelist non-empty', channels.INVOKE_CHANNELS.length >= 5);
check('no remote module', !/require\(['"]@?electron\/remote['"]\)/.test(mainSrc + preloadSrc));
check('loads automedia.vn by default', /https:\/\/automedia\.vn/.test(mainSrc));

const failed = checks.filter((c) => !c.ok);
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}: ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
}
if (failed.length) {
  console.error(`\nDESKTOP_SECURITY = FAIL (${failed.length} checks)`);
  process.exit(1);
}
console.log('\nDESKTOP_SECURITY = PASS');
