/**
 * Standalone GPU Worker process.
 *
 * GPU_WORKER_ENGINE=mock|wan
 * Wan runs on a dedicated GPU machine — NOT on the AutoMedia VPS web host.
 */

import { loadEnv } from '../bootstrap/loadEnv.js';

loadEnv();

const port = Number(process.env.GPU_WORKER_PORT || 8791);
const engine = String(process.env.GPU_WORKER_ENGINE || process.env.GPU_WORKER_MODE || 'mock')
  .trim()
  .toLowerCase();

if (!process.env.GPU_WORKER_TOKEN && process.env.GPU_WORKER_ALLOW_INSECURE !== '1') {
  console.warn('[gpu-worker] GPU_WORKER_TOKEN unset — set token or GPU_WORKER_ALLOW_INSECURE=1 for local mock only');
}

const { createGpuWorkerServer } = await import('./httpApi.js');
const { warmupWan, getEngineMode } = await import('./engines/engineRouter.js');

const listening = await createGpuWorkerServer({ port, mode: engine === 'wan' ? 'wan' : 'mock' });

if (!process.env.GPU_WORKER_PUBLIC_URL) {
  process.env.GPU_WORKER_PUBLIC_URL = listening.baseUrl;
}

if (getEngineMode() === 'wan' || engine === 'wan') {
  try {
    const w = await warmupWan();
    console.log(JSON.stringify({ event: 'gpu_worker_warmup', ...w, ok: w.ok }));
  } catch (e) {
    console.warn('[gpu-worker] warmup error (worker still up)', e?.message || e);
  }
}

console.log(
  JSON.stringify({
    event: 'gpu_worker_listen',
    engine: getEngineMode(),
    port: listening.port,
    baseUrl: listening.baseUrl,
    workerId: process.env.GPU_WORKER_ID || 'gpu-worker-1',
    bull: process.env.GPU_WORKER_ENABLE_BULL === '1',
  }),
);

let bullWorker = null;
if (process.env.GPU_WORKER_ENABLE_BULL === '1') {
  if (!process.env.REDIS_URL) {
    console.error('[gpu-worker] GPU_WORKER_ENABLE_BULL=1 requires REDIS_URL');
  } else {
    const { startVideoWanBullWorker } = await import('./bullConsumer.js');
    bullWorker = startVideoWanBullWorker({ publicBaseUrl: listening.baseUrl });
    console.log(JSON.stringify({ event: 'gpu_worker_bull_listening', queue: 'video-wan' }));
  }
}

async function shutdown() {
  try {
    if (bullWorker) await bullWorker.close();
  } catch {
    /* ignore */
  }
  try {
    await listening.close();
  } catch {
    /* ignore */
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
