#!/usr/bin/env node
/**
 * Copy latest AutoMedia-Setup-*.exe → downloads/AutoMedia-Setup.exe (stable public name).
 * Does not publish Portable. Does not touch desktop-updates/.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(root, 'desktop', 'release');
const outDir = path.join(root, 'downloads');
const outFile = path.join(outDir, 'AutoMedia-Setup.exe');
const metaFile = path.join(outDir, 'desktop-version.json');

function findLatestSetup() {
  if (!fs.existsSync(releaseDir)) {
    throw new Error(`Missing release dir: ${releaseDir}`);
  }
  const files = fs
    .readdirSync(releaseDir)
    .filter((f) => /^AutoMedia-Setup-\d+\.\d+\.\d+\.exe$/i.test(f))
    .map((f) => {
      const full = path.join(releaseDir, f);
      const m = f.match(/AutoMedia-Setup-(\d+\.\d+\.\d+)\.exe$/i);
      return { f, full, version: m?.[1] || '0.0.0', mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (!files.length) {
    throw new Error('No AutoMedia-Setup-x.y.z.exe in desktop/release');
  }
  return files[0];
}

fs.mkdirSync(outDir, { recursive: true });
const latest = findLatestSetup();
fs.copyFileSync(latest.full, outFile);
fs.writeFileSync(
  metaFile,
  `${JSON.stringify({ version: latest.version, source: latest.f, publishedAt: new Date().toISOString() }, null, 2)}\n`,
);
console.log(`Published ${latest.f} → downloads/AutoMedia-Setup.exe (v${latest.version})`);
console.log(`Public URL: https://automedia.vn/downloads/AutoMedia-Setup.exe`);
