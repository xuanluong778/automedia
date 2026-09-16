/**
 * Packaged-build checks (no Windows GUI required).
 * Verifies preload is self-contained and asar contains inject shell.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const preloadPath = path.join(root, 'electron', 'preload.js');
const preload = fs.readFileSync(preloadPath, 'utf8');

assert.ok(preload.includes("isDesktop: true"));
assert.ok(preload.includes("exposeInMainWorld('electronAPI'"));
assert.ok(!preload.includes("require('./ipc/channels')"), 'preload must not relative-require channels (sandbox/packaged break)');
assert.ok(!/require\(\s*['"]\.\//.test(preload), 'preload must be self-contained (no relative requires)');
console.log('PRELOAD_SELF_CONTAINED = PASS');

const asarPath = path.join(root, 'release', 'win-unpacked', 'resources', 'app.asar');
if (fs.existsSync(asarPath)) {
  const out = path.join('/tmp', `am-asar-verify-${Date.now()}`);
  execSync(`npx --yes asar extract "${asarPath}" "${out}"`, { stdio: 'pipe' });
  const packedPkg = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8'));
  if (packedPkg.version !== pkg.version) {
    console.log(`PACKAGED_ASAR_BRIDGE = SKIP (asar ${packedPkg.version} != source ${pkg.version})`);
  } else {
    const packedPreload = fs.readFileSync(path.join(out, 'electron', 'preload.js'), 'utf8');
    assert.ok(!packedPreload.includes("require('./ipc/channels')"));
    assert.ok(!/require\(\s*['"]\.\//.test(packedPreload));
    assert.ok(packedPreload.includes('isDesktop: true'));
    assert.ok(fs.existsSync(path.join(out, 'electron', 'ui', 'inject-desktop-shell.js')));
    const main = fs.readFileSync(path.join(out, 'electron', 'main.js'), 'utf8');
    assert.ok(main.includes('sandbox: false'));
    assert.ok(main.includes('inject-desktop-shell.js'));
    console.log('PACKAGED_ASAR_BRIDGE = PASS');
  }
} else {
  console.log('PACKAGED_ASAR_BRIDGE = SKIP (no win-unpacked yet)');
}

console.log('APP_VERSION =', pkg.version);
console.log('All packaged-preload checks PASS');
