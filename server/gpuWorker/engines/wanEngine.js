/**
 * Wan 2.2 TI2V-5B engine orchestrator (Node → Python Wan2.2 generate.py).
 * Runs only on GPU hosts. Never downloads model on VPS web.
 *
 * Env:
 *   WAN_REPO_DIR     path to cloned https://github.com/Wan-Video/Wan2.2
 *   WAN_CKPT_DIR     path to Wan2.2-TI2V-5B weights
 *   WAN_PYTHON       python binary (default python3)
 *   WAN_SIZE         default 1280*704 (720p TI2V)
 *   WAN_INFER_TIMEOUT_MS
 */

import { spawn } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { readGpuJob, writeGpuJob, GPU_OUT_DIR } from '../jobStore.js';
import { detectGpuEnvironment } from './gpuDetect.js';
import { progressForStatus } from './statusMachine.js';
import { validateMp4 } from './validateMp4.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(__dirname, '..', 'wan', 'run_ti2v.py');

let warmupPromise = null;
let modelReady = false;
let lastGpuInfo = null;

function repoDir() {
  return String(process.env.WAN_REPO_DIR || '').trim();
}
function ckptDir() {
  return String(process.env.WAN_CKPT_DIR || '').trim();
}
function pythonBin() {
  return String(process.env.WAN_PYTHON || 'python3').trim() || 'python3';
}

async function setJobStatus(jobId, status, extra = {}) {
  let job = await readGpuJob(jobId);
  if (!job) return null;
  job.status = status;
  job.progress = progressForStatus(status, extra.progress);
  job.done = status === 'completed' || status === 'failed' || status === 'cancelled';
  Object.assign(job, extra);
  return writeGpuJob(job);
}

function runProcess(cmd, args, { cwd, timeoutMs, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      const err = new Error(`Wan inference timeout after ${timeoutMs}ms`);
      err.code = 'WAN_TIMEOUT';
      reject(err);
    }, timeoutMs || Number(process.env.WAN_INFER_TIMEOUT_MS || 900000));

    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export async function wanHealthDetails() {
  const gpu = await detectGpuEnvironment();
  lastGpuInfo = gpu;
  const repo = repoDir();
  const ckpt = ckptDir();
  let repoOk = false;
  let ckptOk = false;
  try {
    await fs.access(path.join(repo, 'generate.py'));
    repoOk = true;
  } catch {
    /* missing */
  }
  try {
    const st = await fs.stat(ckpt);
    ckptOk = st.isDirectory();
  } catch {
    /* missing */
  }
  return {
    engine: 'wan',
    model: 'Wan2.2-TI2V-5B',
    modelReady,
    repoConfigured: Boolean(repo),
    repoOk,
    ckptConfigured: Boolean(ckpt),
    ckptOk,
    gpu,
    readyForInference: Boolean(gpu.suitableForWan5B && repoOk && ckptOk),
  };
}

/** Warmup: detect GPU + optionally import torch in python (no full model load unless WAN_WARMUP_LOAD=1). */
export async function warmupWan() {
  if (warmupPromise) return warmupPromise;
  warmupPromise = (async () => {
    const details = await wanHealthDetails();
    if (!details.gpu.cudaAvailable) {
      modelReady = false;
      return { ok: false, code: 'GPU_REQUIRED', details };
    }
    if (!details.repoOk || !details.ckptOk) {
      modelReady = false;
      return { ok: false, code: 'WAN_NOT_INSTALLED', details };
    }
    if (process.env.WAN_WARMUP_LOAD === '1') {
      const r = await runProcess(pythonBin(), [RUNNER, '--warmup-only'], {
        cwd: repoDir(),
        timeoutMs: Number(process.env.WAN_WARMUP_TIMEOUT_MS || 600000),
        env: {
          WAN_REPO_DIR: repoDir(),
          WAN_CKPT_DIR: ckptDir(),
        },
      });
      if (r.code !== 0) {
        modelReady = false;
        return { ok: false, code: 'WARMUP_FAILED', stderr: r.stderr.slice(-500), details };
      }
    }
    modelReady = true;
    return { ok: true, details };
  })();
  try {
    return await warmupPromise;
  } catch (e) {
    warmupPromise = null;
    modelReady = false;
    throw e;
  }
}

/**
 * Run TI2V-5B for a job (T2V or I2V). Idempotent via job store.
 */
export async function runWanGeneration(jobId, opts = {}) {
  let job = await readGpuJob(jobId);
  if (!job) throw new Error(`GPU job not found: ${jobId}`);

  if (job.done && (job.status === 'completed' || job.status === 'succeeded') && job.videoUri) {
    return job;
  }
  if (job.generationStarted && !isTerminalForRestart(job.status) && !opts.force) {
    return job;
  }

  const t0 = Date.now();
  job.generationStarted = true;
  await setJobStatus(jobId, 'preparing', { error: null });

  const gpu = lastGpuInfo || (await detectGpuEnvironment());
  if (!gpu.suitableForWan5B) {
    return setJobStatus(jobId, 'failed', {
      error: `GPU không đủ cho Wan TI2V-5B (${gpu.detail}). Cần RTX 4090 24GB+.`,
      code: 'GPU_REQUIRED',
    });
  }
  if (!repoDir() || !ckptDir()) {
    return setJobStatus(jobId, 'failed', {
      error: 'Thiếu WAN_REPO_DIR hoặc WAN_CKPT_DIR.',
      code: 'WAN_NOT_CONFIGURED',
    });
  }

  await fs.mkdir(GPU_OUT_DIR, { recursive: true });
  const outFile = path.join(GPU_OUT_DIR, `${String(jobId).replace(/[^a-zA-Z0-9_-]/g, '_')}.mp4`);
  const metaFile = `${outFile}.meta.json`;
  const imagePath = job.meta?.imagePath || job.meta?.image || null;
  const size = String(process.env.WAN_SIZE || '1280*704');
  const seed = job.meta?.seed != null ? Number(job.meta.seed) : Math.floor(Math.random() * 1e9);
  const steps = Number(job.meta?.steps || process.env.WAN_SAMPLE_STEPS || 0) || undefined;

  await setJobStatus(jobId, 'generating', { progress: 20 });

  const args = [
    RUNNER,
    '--prompt',
    job.prompt || '',
    '--output',
    outFile,
    '--meta-out',
    metaFile,
    '--size',
    size,
    '--seed',
    String(seed),
    '--ckpt-dir',
    ckptDir(),
    '--repo-dir',
    repoDir(),
  ];
  if (imagePath) args.push('--image', String(imagePath));
  if (steps) args.push('--steps', String(steps));

  const timeoutMs = Number(process.env.WAN_INFER_TIMEOUT_MS || 900000);
  let proc;
  try {
    proc = await runProcess(pythonBin(), args, {
      cwd: repoDir(),
      timeoutMs,
      env: {
        WAN_REPO_DIR: repoDir(),
        WAN_CKPT_DIR: ckptDir(),
        PYTHONUNBUFFERED: '1',
      },
    });
  } catch (e) {
    const oom = /out of memory|cuda.*oom|ENOMEM/i.test(String(e.message || e));
    return setJobStatus(jobId, 'failed', {
      error: String(e.message || e).slice(0, 800),
      code: oom ? 'GPU_OOM' : e.code || 'WAN_INFER_ERROR',
      oom: Boolean(oom),
    });
  }

  const combined = `${proc.stdout}\n${proc.stderr}`;
  if (/out of memory|CUDA out of memory|torch.cuda.OutOfMemoryError/i.test(combined)) {
    return setJobStatus(jobId, 'failed', {
      error: 'GPU OOM during Wan inference (worker vẫn sống).',
      code: 'GPU_OOM',
      oom: true,
      stderrTail: proc.stderr.slice(-400),
    });
  }
  if (proc.code !== 0) {
    return setJobStatus(jobId, 'failed', {
      error: `Wan exit ${proc.code}: ${proc.stderr.slice(-500) || proc.stdout.slice(-300)}`,
      code: 'WAN_INFER_FAILED',
    });
  }

  await setJobStatus(jobId, 'finalizing', { progress: 90 });

  let ffmeta;
  try {
    ffmeta = await validateMp4(outFile);
  } catch (e) {
    return setJobStatus(jobId, 'failed', {
      error: e.message,
      code: 'INVALID_MP4',
    });
  }

  let sideMeta = {};
  try {
    sideMeta = JSON.parse(await fs.readFile(metaFile, 'utf8'));
  } catch {
    sideMeta = {};
  }

  const inferenceTime = Number(sideMeta.inferenceTimeSec) || (Date.now() - t0) / 1000;
  const totalTime = (Date.now() - t0) / 1000;
  const publicBase = String(opts.publicBaseUrl || process.env.GPU_WORKER_PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const videoUri = publicBase
    ? `${publicBase}/v1/videos/${encodeURIComponent(jobId)}/content`
    : `file://${outFile}`;

  const metadata = {
    model: 'Wan2.2-TI2V-5B',
    engine: 'wan',
    gpu: gpu.gpus?.[0]?.name || null,
    vramPeakGb: sideMeta.vramPeakGb ?? null,
    resolution: ffmeta.resolution || size.replace('*', 'x'),
    fps: ffmeta.fps || 24,
    frames: ffmeta.frames || Math.round(5 * 24),
    seed,
    steps: sideMeta.steps ?? steps ?? null,
    inferenceTime,
    totalTime,
    fileSize: ffmeta.fileSize,
    mode: imagePath ? 'i2v' : 't2v',
    size,
  };

  return setJobStatus(jobId, 'completed', {
    progress: 100,
    done: true,
    outputPath: outFile,
    videoUri,
    metadata,
    // alias for older poll clients
    statusAlias: 'succeeded',
  });
}

function isTerminalForRestart(status) {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'succeeded';
}

export function isWanModelReady() {
  return modelReady;
}
