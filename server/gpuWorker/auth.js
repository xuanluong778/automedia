/**
 * Shared auth for AutoMedia backend ↔ GPU Worker.
 * Never log token values.
 */

export function getGpuWorkerToken() {
  return String(process.env.GPU_WORKER_TOKEN || process.env.WAN_WORKER_TOKEN || '').trim();
}

/** Headers AutoMedia must send when calling WAN_SELFHOST_URL. */
export function gpuWorkerAuthHeaders(extra = {}) {
  const token = getGpuWorkerToken();
  const headers = { Accept: 'application/json', ...extra };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['x-gpu-worker-token'] = token;
  }
  return headers;
}

/** Express/http middleware-style check for the GPU Worker process. */
export function assertGpuWorkerAuth(req) {
  const expected = getGpuWorkerToken();
  if (!expected) {
    // Dev-only open mode when token unset — production should always set GPU_WORKER_TOKEN.
    if (process.env.GPU_WORKER_ALLOW_INSECURE === '1') return true;
    const err = new Error('GPU Worker từ chối: thiếu GPU_WORKER_TOKEN trên worker.');
    err.status = 503;
    err.code = 'GPU_WORKER_TOKEN_MISSING';
    throw err;
  }
  const auth = String(req.headers?.authorization || '');
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const headerTok = String(req.headers?.['x-gpu-worker-token'] || '').trim();
  const got = bearer || headerTok;
  if (!got || got !== expected) {
    const err = new Error('Unauthorized GPU Worker request.');
    err.status = 401;
    err.code = 'GPU_WORKER_AUTH_FAILED';
    throw err;
  }
  return true;
}
