'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

/**
 * Detect local Chrome / Chromium / Edge installs (Windows + Linux).
 * Does NOT talk to VPS Ultra — desktop-only local launch.
 */
function candidateChromeBins() {
  const home = app.getPath('home');
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
  }
  return [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
    path.join(home, '.cache', 'ms-playwright'),
  ];
}

async function detectInstall() {
  const found = [];
  for (const bin of candidateChromeBins()) {
    try {
      if (bin.includes('ms-playwright')) {
        if (!fs.existsSync(bin)) continue;
        const entries = await fsp.readdir(bin).catch(() => []);
        for (const e of entries) {
          if (!e.startsWith('chromium')) continue;
          const chromePath = path.join(bin, e, 'chrome-linux', 'chrome');
          const chromeWin = path.join(bin, e, 'chrome-win', 'chrome.exe');
          if (fs.existsSync(chromePath)) found.push({ id: e, path: chromePath, kind: 'playwright' });
          if (fs.existsSync(chromeWin)) found.push({ id: e, path: chromeWin, kind: 'playwright' });
        }
        continue;
      }
      await fsp.access(bin);
      found.push({
        id: path.basename(bin),
        path: bin,
        kind: bin.toLowerCase().includes('edge') ? 'edge' : 'chrome',
      });
    } catch {
      /* skip */
    }
  }
  return { ok: true, browsers: found };
}

function profilesRoot() {
  return path.join(app.getPath('userData'), 'chrome-profiles');
}

async function listProfiles() {
  const root = profilesRoot();
  await fsp.mkdir(root, { recursive: true });
  const names = await fsp.readdir(root).catch(() => []);
  const profiles = [];
  for (const name of names) {
    const full = path.join(root, name);
    try {
      const st = await fsp.stat(full);
      if (st.isDirectory()) profiles.push({ slug: name, path: full });
    } catch {
      /* skip */
    }
  }
  return { ok: true, root, profiles };
}

function isAllowedBrowserPath(bin, detected) {
  const resolved = path.resolve(bin);
  return (detected || []).some((b) => path.resolve(b.path) === resolved);
}

/**
 * Launch Chrome with an isolated user-data-dir profile.
 * browserPath from renderer is ignored unless it matches detectInstall() whitelist.
 */
async function launchProfile({ slug, url, browserPath } = {}) {
  const safeSlug = String(slug || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
  const profileDir = path.join(profilesRoot(), safeSlug);
  await fsp.mkdir(profileDir, { recursive: true });

  const det = await detectInstall();
  let bin = det.browsers?.[0]?.path || '';
  if (browserPath) {
    const requested = String(browserPath);
    if (isAllowedBrowserPath(requested, det.browsers)) {
      bin = path.resolve(requested);
    } else {
      return { ok: false, error: 'browser_path_not_allowed' };
    }
  }
  if (!bin || !fs.existsSync(bin)) {
    return { ok: false, error: 'chrome_not_found' };
  }

  const targetUrl = String(url || 'https://gemini.google.com/app').trim();
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { ok: false, error: 'invalid_url' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: 'invalid_url' };
  }
  // No arbitrary file:// or javascript:
  const hostOk =
    parsed.hostname === 'gemini.google.com' ||
    parsed.hostname.endsWith('.google.com') ||
    parsed.hostname === 'automedia.vn' ||
    parsed.hostname.endsWith('.automedia.vn');
  if (!hostOk) {
    return { ok: false, error: 'url_host_not_allowed' };
  }

  const args = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    parsed.toString(),
  ];

  // spawn with fixed argv array only — never shell:true / never string command
  const child = spawn(bin, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: true,
  });
  child.unref();

  return {
    ok: true,
    pid: child.pid,
    profileDir,
    browserPath: bin,
    url: parsed.toString(),
  };
}

module.exports = {
  detectInstall,
  listProfiles,
  launchProfile,
  profilesRoot,
  isAllowedBrowserPath,
  candidateChromeBins,
};
