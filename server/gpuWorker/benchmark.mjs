/**
 * Wan TI2V-5B benchmark runner for GPU hosts.
 * If no suitable GPU: prints GPU_REQUIRED_FOR_BENCHMARK and exits 0 (integration ready).
 *
 * Cost: total_gpu_seconds / 3600 * GPU_HOURLY_COST_USD  (ENV, never hard-coded)
 */
import { loadEnv } from '../bootstrap/loadEnv.js';
loadEnv();

import { detectGpuEnvironment } from './engines/gpuDetect.js';
import { createGpuWorkerServer } from './httpApi.js';
import { gpuWorkerAuthHeaders } from './auth.js';
import fs from 'fs/promises';

const hourly = Number(process.env.GPU_HOURLY_COST_USD || '');

function costUsd(totalGpuSeconds) {
  if (!Number.isFinite(hourly) || hourly <= 0) {
    return { costUsd: null, note: 'Set GPU_HOURLY_COST_USD to compute cost' };
  }
  return {
    costUsd: Math.round((totalGpuSeconds / 3600) * hourly * 1e6) / 1e6,
    formula: 'total_gpu_seconds / 3600 * GPU_HOURLY_COST_USD',
    gpuHourlyCostUsd: hourly,
  };
}

const gpu = await detectGpuEnvironment();
if (!gpu.suitableForWan5B) {
  const report = {
    WAN_5B_INTEGRATION: 'READY',
    GPU_REQUIRED_FOR_BENCHMARK: true,
    reason: gpu.detail,
    gpus: gpu.gpus,
    hint: 'Run this script on RTX 4090 24GB+ / 5090 with GPU_WORKER_ENGINE=wan WAN_REPO_DIR WAN_CKPT_DIR',
  };
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

if (String(process.env.GPU_WORKER_ENGINE || '').toLowerCase() !== 'wan') {
  console.log(
    JSON.stringify({
      WAN_5B_INTEGRATION: 'READY',
      GPU_REQUIRED_FOR_BENCHMARK: false,
      skipped: true,
      reason: 'Set GPU_WORKER_ENGINE=wan on GPU host to run real benchmark',
    }, null, 2),
  );
  process.exit(0);
}

process.env.GPU_WORKER_TOKEN = process.env.GPU_WORKER_TOKEN || 'benchmark-local-token';
process.env.GPU_WORKER_ENGINE = 'wan';

const listening = await createGpuWorkerServer({ port: 0, mode: 'wan' });
process.env.GPU_WORKER_PUBLIC_URL = listening.baseUrl;
const headers = { ...gpuWorkerAuthHeaders({ 'Content-Type': 'application/json' }) };

async function runCase(name, body) {
  const jobId = `wan:bench_${name}_${Date.now().toString(16)}`;
  const t0 = Date.now();
  const start = await fetch(`${listening.baseUrl}/v1/videos/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, job_id: jobId }),
  });
  const startJson = await start.json();
  if (!start.ok && start.status !== 202) {
    return { name, ok: false, error: startJson };
  }
  let last = null;
  for (let i = 0; i < 600; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const r = await fetch(`${listening.baseUrl}/v1/videos/${encodeURIComponent(jobId)}`, { headers });
    last = await r.json();
    if (last.done || last.status === 'completed' || last.status === 'failed') break;
  }
  const wallSec = (Date.now() - t0) / 1000;
  const infer = Number(last?.metadata?.inferenceTime || last?.metadata?.totalTime || wallSec);
  return {
    name,
    ok: last?.status === 'completed',
    status: last?.status,
    wallSec,
    inferenceTimeSec: infer,
    vramPeakGb: last?.metadata?.vramPeakGb ?? null,
    resolution: last?.metadata?.resolution,
    fps: last?.metadata?.fps,
    fileSize: last?.metadata?.fileSize,
    metadata: last?.metadata || null,
    generationsPerHour: infer > 0 ? Math.round((3600 / infer) * 100) / 100 : null,
    ...costUsd(infer),
  };
}

const t2v = await runCase('t2v', {
  prompt: 'A calm cinematic drone shot over rice terraces at golden hour, 720p',
  mode: 'text',
});

let i2v = { name: 'i2v', ok: false, skipped: true, reason: 'Provide BENCH_I2V_IMAGE path for I2V' };
const img = String(process.env.BENCH_I2V_IMAGE || '').trim();
if (img) {
  i2v = await runCase('i2v', {
    prompt: 'Gentle camera push-in, natural motion, keep subject identity',
    mode: 'image',
    image_path: img,
  });
}

const report = {
  WAN_5B_SELFHOST: t2v.ok ? 'PASS_CANDIDATE' : 'FAIL',
  GPU_REQUIRED_FOR_BENCHMARK: false,
  gpu: gpu.gpus?.[0] || null,
  cases: { t2v, i2v },
};
await fs.writeFile(
  new URL('../../data/gpu-worker-outputs/wan5b-benchmark.json', import.meta.url),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report, null, 2));
await listening.close();
process.exit(t2v.ok ? 0 : 1);
