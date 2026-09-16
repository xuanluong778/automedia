import { Router } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const DOWNLOADS_DIR = path.join(ROOT, 'downloads');
const STABLE_PUBLIC_NAME = 'AutoMedia-Setup.exe';
const STABLE_DISK_NAME = 'AutoMedia-Setup.exe';

/** Versioned Setup URLs (e.g. AutoMedia-Setup-1.0.0.exe) → stable file. Portable never allowed. */
const VERSIONED_SETUP_RE = /^AutoMedia-Setup-\d+\.\d+\.\d+\.exe$/i;

/**
 * Stable public names → files under ./downloads only (never desktop/release).
 * No user-controlled paths; query/body ignored.
 */
const WHITELIST = Object.freeze({
  [STABLE_PUBLIC_NAME]: STABLE_DISK_NAME,
});

function isSafeBaseName(publicName) {
  return (
    typeof publicName === 'string' &&
    publicName.length > 0 &&
    publicName.length < 120 &&
    !publicName.includes('/') &&
    !publicName.includes('\\') &&
    !publicName.includes('..') &&
    !publicName.includes('\0') &&
    !publicName.includes('%')
  );
}

function resolveStableSetupFile() {
  const candidate = path.resolve(DOWNLOADS_DIR, STABLE_DISK_NAME);
  const rootResolved = path.resolve(DOWNLOADS_DIR);
  if (candidate !== path.join(rootResolved, STABLE_DISK_NAME)) return null;
  if (!candidate.startsWith(rootResolved + path.sep)) return null;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
  const real = fs.realpathSync(candidate);
  const realRoot = fs.realpathSync(rootResolved);
  if (!real.startsWith(realRoot + path.sep)) return null;
  return real;
}

function resolveWhitelistedFile(publicName) {
  if (!isSafeBaseName(publicName)) return null;
  if (!Object.prototype.hasOwnProperty.call(WHITELIST, publicName)) return null;
  return resolveStableSetupFile();
}

/**
 * Public Desktop installer download — whitelist only.
 * @returns {import('express').Router}
 */
export function createDownloadsRouter() {
  const router = Router();

  router.get('/:fileName', (req, res) => {
    const fileName = req.params.fileName;
    if (!isSafeBaseName(fileName)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    // Compat: old/versioned links → stable public URL (never Portable).
    if (VERSIONED_SETUP_RE.test(fileName)) {
      res.redirect(302, `/downloads/${STABLE_PUBLIC_NAME}`);
      return;
    }

    const filePath = resolveWhitelistedFile(fileName);
    if (!filePath) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${STABLE_PUBLIC_NAME}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(filePath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).type('text/plain').send('Not found');
      }
    });
  });

  router.use((_req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  return router;
}

export { DOWNLOADS_DIR, WHITELIST, resolveWhitelistedFile, STABLE_PUBLIC_NAME };
