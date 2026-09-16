/**
 * Prepare auto-update feed files after a Windows build.
 * Copies NSIS + blockmap into publish dir and prints expected latest.yml notes.
 *
 * Usage (after dist:win):
 *   node scripts/prepare-update-feed.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const releaseDir = path.join(root, 'release');
const outDir = path.join(root, 'release', 'update-feed');
const version = require(path.join(root, 'package.json')).version;

fs.mkdirSync(outDir, { recursive: true });

const wanted = [
  `AutoMedia-Setup-${version}.exe`,
  `AutoMedia-Setup-${version}.exe.blockmap`,
  'latest.yml',
];

const found = [];
for (const name of fs.readdirSync(releaseDir)) {
  const src = path.join(releaseDir, name);
  if (!fs.statSync(src).isFile()) continue;
  if (
    name === 'latest.yml' ||
    name.startsWith('AutoMedia-Setup-') ||
    name.endsWith('.blockmap') ||
    name.startsWith('AutoMedia-Portable-')
  ) {
    fs.copyFileSync(src, path.join(outDir, name));
    found.push(name);
  }
}

const readme = path.join(outDir, 'README-UPLOAD.txt');
fs.writeFileSync(
  readme,
  [
    'Upload this folder contents to: https://automedia.vn/desktop-updates/',
    'Required for electron-updater:',
    `  - latest.yml`,
    `  - AutoMedia-Setup-${version}.exe`,
    `  - AutoMedia-Setup-${version}.exe.blockmap`,
    '',
    'Files found/copied:',
    ...found.map((f) => `  - ${f}`),
    '',
    found.includes('latest.yml')
      ? 'latest.yml present — AUTO_UPDATE feed packaging OK'
      : 'latest.yml MISSING — run electron-builder --win nsis (publish generic generates it)',
  ].join('\n'),
);

console.log('Update feed dir:', outDir);
console.log('Copied:', found.join(', ') || '(none)');
if (!found.includes('latest.yml') || !found.some((f) => f.endsWith('.exe') && f.includes('Setup'))) {
  console.log('AUTO_UPDATE_FEED = INCOMPLETE (need successful Windows NSIS build artifacts)');
  process.exitCode = 2;
} else {
  console.log('AUTO_UPDATE_FEED = READY');
}
