'use strict';

/**
 * Strict semver compare (x.y.z). Returns -1 / 0 / 1.
 * Non-semver strings compare as equal to avoid false upgrades.
 */
function parseSemver(v) {
  const m = String(v || '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

function isNewerVersion(remote, local) {
  return compareSemver(remote, local) > 0;
}

function isDowngrade(remote, local) {
  return compareSemver(remote, local) < 0;
}

module.exports = {
  parseSemver,
  compareSemver,
  isNewerVersion,
  isDowngrade,
};
