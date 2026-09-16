/**
 * Job status contract for GPU Worker / Wan:
 * queued → preparing → generating → finalizing → completed | failed
 * (cancelled is terminal too)
 */

export const GPU_JOB_STATUSES = Object.freeze([
  'queued',
  'preparing',
  'generating',
  'finalizing',
  'completed',
  'failed',
  'cancelled',
]);

export function isTerminalStatus(status) {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'succeeded';
}

export function isSuccessStatus(status) {
  return status === 'completed' || status === 'succeeded';
}

/** Map internal status → progress hint (0–100). */
export function progressForStatus(status, override) {
  if (typeof override === 'number' && Number.isFinite(override)) return Math.max(0, Math.min(100, override));
  switch (status) {
    case 'queued':
      return 0;
    case 'preparing':
      return 10;
    case 'generating':
      return 55;
    case 'finalizing':
      return 90;
    case 'completed':
    case 'succeeded':
      return 100;
    case 'failed':
    case 'cancelled':
      return 100;
    default:
      return 0;
  }
}

export function normalizeUpstreamStatus(st) {
  const s = String(st || '').toLowerCase();
  if (s === 'succeeded' || s === 'completed' || s === 'done') return 'completed';
  if (s === 'error') return 'failed';
  if (['queued', 'preparing', 'generating', 'finalizing', 'failed', 'cancelled', 'running'].includes(s)) {
    return s === 'running' ? 'generating' : s;
  }
  return s || 'queued';
}
