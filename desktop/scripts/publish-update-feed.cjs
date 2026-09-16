/**
 * Publish update-feed/ → site desktop-updates/ (production generic provider).
 * Does not touch Auth/API/web business logic.
 *
 * Usage:
 *   node scripts/publish-update-feed.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const siteRoot = path.join(root, '..');
const feedSrc = path.join(root, 'release', 'update-feed');
const feedDest = path.join(siteRoot, 'desktop-updates');

function copyFeed() {
  if (!fs.existsSync(feedSrc)) {
    throw new Error(`Missing ${feedSrc} — run npm run dist:win && npm run prepare:update-feed`);
  }
  fs.mkdirSync(feedDest, { recursive: true });
  const copied = [];
  for (const name of fs.readdirSync(feedSrc)) {
    if (name === 'README-UPLOAD.txt') continue;
    const src = path.join(feedSrc, name);
    if (!fs.statSync(src).isFile()) continue;
    // Whitelist feed artifacts only
    if (
      name === 'latest.yml' ||
      /^AutoMedia-Setup-\d+\.\d+\.\d+\.exe(\.blockmap)?$/i.test(name)
    ) {
      fs.copyFileSync(src, path.join(feedDest, name));
      copied.push(name);
    }
  }
  return copied;
}

const copied = copyFeed();
const latest = path.join(feedDest, 'latest.yml');
console.log('Published to', feedDest);
console.log('Files:', copied.join(', ') || '(none)');
if (!fs.existsSync(latest)) {
  console.error('latest.yml missing — AUTO_UPDATE feed incomplete');
  process.exitCode = 2;
} else {
  console.log('Feed URL: https://automedia.vn/desktop-updates/');
  console.log(fs.readFileSync(latest, 'utf8'));
}
