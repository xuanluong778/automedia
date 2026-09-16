/**
 * Wan self-host provider — OPT-IN only.
 * Disabled by default so Veo/Gemini/BYOK are unaffected.
 *
 * Enable: WAN_SELFHOST_ENABLED=1 (or VIDEO_PROVIDER_WAN=1)
 * Optional: WAN_SELFHOST_URL=https://your-wan-host (never log secrets)
 * Optional queue: uses BullMQ queue name `video-wan` when Redis + FLOW_USE_QUEUE path available;
 * falls back to local file jobs under data/wan-jobs.
 *
 * Frontend must NEVER call Wan/GPU directly — only via this backend adapter.
 */

import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { getGpuWorkerToken, gpuWorkerAuthHeaders } from '../gpuWorker/auth.js';

export const PROVIDER_ID = 'wan';
export const PROVIDER_ALIASES = ['wan-selfhost', 'wan_selfhost', 'selfhost-wan'];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WAN_JOBS_DIR = path.join(__dirname, '..', '..', 'data', 'wan-jobs');
const WAN_MEDIA_DIR = path.join(__dirname, '..', '..', 'data', 'wan-outputs');
const JOB_PREFIX = 'wan:';

function envFlagTrue(name) {
  const v = String(process.env[name] || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

export function isEnabled() {
  return envFlagTrue('WAN_SELFHOST_ENABLED') || envFlagTrue('VIDEO_PROVIDER_WAN');
}

export function isWanJobId(jobId) {
  return String(jobId || '').startsWith(JOB_PREFIX);
}

function wanBaseUrl() {
  return String(process.env.WAN_SELFHOST_URL || process.env.WAN_API_BASE || '')
    .trim()
    .replace(/\/+$/, '');
}

function runpodEndpointId() {
  return String(process.env.RUNPOD_ENDPOINT_ID || '').trim();
}

function runpodApiKey() {
  return String(process.env.RUNPOD_API_KEY || '').trim();
}

export function wanMediaUri(jobId) {
  return `wan-media://${jobId}`;
}

export function wanMediaFile(jobId) {
  const safe = String(jobId || '')
    .replace(/[^a-zA-Z0-9:_-]/g, '_')
    .slice(0, 180);
  return path.join(WAN_MEDIA_DIR, `${safe}.mp4`);
}

function runpodHeaders() {
  return {
    Authorization: `Bearer ${runpodApiKey()}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

/** Strip secrets from any object before logging/persisting publicly. */
function scrub(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = { ...obj };
  for (const k of Object.keys(out)) {
    if (/key|token|secret|authorization|password/i.test(k)) out[k] = '[redacted]';
  }
  return out;
}

async function ensureJobsDir() {
  await fs.mkdir(WAN_JOBS_DIR, { recursive: true });
}

function jobPath(jobId) {
  const safe = String(jobId || '')
    .replace(/[^a-zA-Z0-9:_-]/g, '_')
    .slice(0, 180);
  return path.join(WAN_JOBS_DIR, `${safe}.json`);
}

async function writeJob(job) {
  await ensureJobsDir();
  await fs.writeFile(jobPath(job.id), JSON.stringify(job, null, 2), 'utf8');
}

async function readJob(jobId) {
  try {
    const raw = await fs.readFile(jobPath(jobId), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Best-effort enqueue on BullMQ `video-wan` without touching flow-* queues.
 * Failures are isolated — never throws into Veo path.
 */
async function tryEnqueueWanJob(job) {
  try {
    const { isQueueModeEnabled } = await import('../services/quotaService.js');
    if (!isQueueModeEnabled()) return { queued: false, reason: 'queue_disabled' };
    const { getBullConnection } = await import('../queue/bullConnection.js');
    const { Queue } = await import('bullmq');
    const connection = getBullConnection();
    const q = new Queue('video-wan', {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 4000 },
        removeOnComplete: { age: 86400, count: 2000 },
        removeOnFail: { age: 604800, count: 2000 },
      },
    });
    await q.add(
      'wan-generate',
      {
        jobId: job.id,
        prompt: job.prompt,
        mode: job.mode,
        createdAt: job.createdAt,
      },
      { jobId: job.id.replace(/:/g, '_') },
    );
    await q.close().catch(() => {});
    return { queued: true };
  } catch (e) {
    console.warn('[wan] queue enqueue skipped', e?.message || e);
    return { queued: false, reason: 'enqueue_failed' };
  }
}

function wanSizeForJob(job) {
  const aspect = String(job?.meta?.aspectRatio || '').trim();
  if (aspect === '9:16') return '704*1280';
  if (aspect === '16:9') return '1280*704';
  return process.env.WAN_SIZE || '1280*704';
}

async function submitRunpodJob(job) {
  const endpointId = runpodEndpointId();
  const apiKey = runpodApiKey();
  if (!endpointId || !apiKey) return { submitted: false, reason: 'missing_runpod_config' };
  const token = getGpuWorkerToken();
  if (!token) return { submitted: false, reason: 'missing_GPU_WORKER_TOKEN' };
  const steps = Number(process.env.WAN_SAMPLE_STEPS || 20) || 20;
  const frameNum = Number(process.env.WAN_FRAME_NUM || 17) || 17;
  const payload = {
    input: {
      action: 'generate',
      prompt: job.prompt,
      job_id: job.id,
      token,
      seed: 42,
      steps,
      frame_num: frameNum,
        size: wanSizeForJob(job),
    },
  };
  let lastReason = 'runpod_submit_failed';
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(`https://api.runpod.ai/v2/${encodeURIComponent(endpointId)}/run`, {
      method: 'POST',
      headers: runpodHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.id) {
      return { submitted: true, id: data.id, status: data.status || 'IN_QUEUE' };
    }
    lastReason = String(data.error || data.message || `HTTP ${r.status}`).slice(0, 300);
    if (r.status !== 409 && r.status !== 429 && r.status < 500) break;
    await new Promise((res) => setTimeout(res, 4000 * attempt));
  }
  return { submitted: false, reason: lastReason };
}

async function persistRunpodVideo(job, output) {
  const b64 = String(output?.video_base64 || '');
  if (!b64) return false;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 1024 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') return false;
  await fs.mkdir(WAN_MEDIA_DIR, { recursive: true });
  const file = wanMediaFile(job.id);
  await fs.writeFile(file, buf);
  job.videoUri = wanMediaUri(job.id);
  job.outputPath = file;
  job.metadata = {
    model: 'Wan2.2-TI2V-5B',
    engine: 'wan',
    fileSize: buf.length,
    ...(output.meta && typeof output.meta === 'object' ? output.meta : {}),
    cuda: output.cuda || null,
    wallSec: output.wallSec || null,
  };
  return true;
}

async function pollRunpodJob(job) {
  const endpointId = runpodEndpointId();
  const apiKey = runpodApiKey();
  if (!endpointId || !apiKey || !job.upstreamJobId) return;
  const r = await fetch(
    `https://api.runpod.ai/v2/${encodeURIComponent(endpointId)}/status/${encodeURIComponent(job.upstreamJobId)}`,
    { headers: runpodHeaders() },
  );
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    job.upstreamError = String(data.error || `HTTP ${r.status}`).slice(0, 300);
    return;
  }
  const st = String(data.status || '').toUpperCase();
  job.runpodStatus = st;
  if (st === 'IN_QUEUE') {
    job.status = 'queued';
    job.progress = 5;
  } else if (st === 'IN_PROGRESS') {
    job.status = 'generating';
    job.progress = Math.max(job.progress || 0, 20);
  } else if (st === 'COMPLETED') {
    const output = data.output || {};
    if (output.ok && (await persistRunpodVideo(job, output))) {
      job.done = true;
      job.status = 'completed';
      job.progress = 100;
      job.error = null;
    } else {
      job.done = true;
      job.status = 'failed';
      job.error = String(output.error || output.code || 'RunPod completed without a playable MP4').slice(0, 800);
      job.oom = output.code === 'GPU_OOM' || /OOM/i.test(job.error);
      job.failure = {
        code: output.code || null,
        cuda: output.cuda || null,
        wallSec: output.wallSec || null,
        stderr: String(output.stderr_tail || '').slice(0, 800),
        meta: output.meta || null,
      };
    }
  } else if (st === 'FAILED' || st === 'CANCELLED' || st === 'TIMED_OUT') {
    job.done = true;
    job.status = 'failed';
    job.error = String(data.error || outputError(data) || st).slice(0, 800);
  }
  job.updatedAt = new Date().toISOString();
  await writeJob(job);
}

function outputError(data) {
  const out = data?.output;
  if (out && typeof out === 'object') return out.error || out.code || '';
  return '';
}

export async function healthCheck() {
  const enabled = isEnabled();
  if (!enabled) {
    return {
      ok: true,
      provider: PROVIDER_ID,
      enabled: false,
      detail: 'opt_in_disabled',
    };
  }
  const base = wanBaseUrl();
  if (!base) {
    if (runpodEndpointId() && runpodApiKey()) {
      return {
        ok: true,
        provider: PROVIDER_ID,
        enabled: true,
        detail: 'runpod_queue',
      };
    }
    return {
      ok: false,
      provider: PROVIDER_ID,
      enabled: true,
      detail: 'missing_WAN_SELFHOST_URL',
    };
  }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(`${base}/health`, {
      signal: ctrl.signal,
      headers: gpuWorkerAuthHeaders(),
    }).catch(() => null);
    clearTimeout(t);
    return {
      ok: Boolean(r?.ok),
      provider: PROVIDER_ID,
      enabled: true,
      detail: r?.ok ? 'upstream_ok' : 'upstream_unreachable',
    };
  } catch {
    return {
      ok: false,
      provider: PROVIDER_ID,
      enabled: true,
      detail: 'upstream_unreachable',
    };
  }
}

/**
 * @param {{ body?: object, proxyUrl?: string }} ctx
 */
export async function generateVideo(ctx = {}) {
  if (!isEnabled()) {
    const err = new Error('Wan self-host chưa bật (WAN_SELFHOST_ENABLED).');
    err.status = 501;
    err.code = 'WAN_DISABLED';
    throw err;
  }

  const body = ctx.body && typeof ctx.body === 'object' ? ctx.body : {};
  const prompt = String(body.prompt || '').trim();
  if (!prompt) {
    const err = new Error('Prompt không được để trống.');
    err.status = 400;
    err.code = 'MISSING_PROMPT';
    throw err;
  }

  const idemRaw = String(body.idempotencyKey || body.clientRequestId || '').trim();
  const id = idemRaw
    ? `${JOB_PREFIX}idem_${crypto.createHash('sha256').update(idemRaw).digest('hex').slice(0, 24)}`
    : `${JOB_PREFIX}${crypto.randomBytes(12).toString('hex')}`;

  // Idempotent: existing server job survives browser/Desktop close; retries do not fork generation.
  const prior = await readJob(id);
  if (prior) {
    return {
      jobId: prior.id,
      operationName: prior.id,
      provider: PROVIDER_ID,
      queued: prior.status === 'queued',
      idempotentReplay: true,
    };
  }

  const job = {
    id,
    provider: PROVIDER_ID,
    status: 'queued',
    progress: 0,
    done: false,
    prompt: prompt.slice(0, 8000),
    mode: String(body.mode || 'text'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    videoUri: null,
    error: null,
    idempotencyKeyHash: idemRaw ? crypto.createHash('sha256').update(idemRaw).digest('hex').slice(0, 16) : null,
    meta: scrub({
      aspectRatio: body.aspectRatio,
      resolution: body.resolution,
      model: body.model,
    }),
  };

  await writeJob(job);
  const queueInfo = await tryEnqueueWanJob(job);

  if (runpodEndpointId() && runpodApiKey()) {
    try {
      const rp = await submitRunpodJob(job);
      if (rp.submitted) {
        job.status = 'queued';
        job.progress = 5;
        job.upstream = 'runpod';
        job.upstreamJobId = rp.id;
        job.runpodStatus = rp.status;
        job.updatedAt = new Date().toISOString();
        await writeJob(job);
        return {
          jobId: job.id,
          operationName: job.id,
          provider: PROVIDER_ID,
          queued: true,
        };
      }
      job.status = 'failed';
      job.done = true;
      job.upstreamError = rp.reason || 'runpod_submit_failed';
      job.error = `RunPod không nhận job: ${job.upstreamError}`;
      job.updatedAt = new Date().toISOString();
      await writeJob(job);
      const err = new Error(job.error);
      err.status = 503;
      err.code = 'WAN_RUNPOD_SUBMIT_FAILED';
      throw err;
    } catch (e) {
      job.upstreamError = String(e?.message || e).slice(0, 500);
      job.updatedAt = new Date().toISOString();
      await writeJob(job);
      console.warn('[wan] runpod submit failed (isolated)');
    }
  }

  const base = wanBaseUrl();
  // Foundation: if upstream configured, attempt async kickoff; never throw into Veo.
  if (base) {
    try {
      const r = await fetch(`${base}/v1/videos/generate`, {
        method: 'POST',
        headers: gpuWorkerAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          prompt: job.prompt,
          mode: job.mode,
          job_id: job.id,
          aspect_ratio: job.meta?.aspectRatio,
          resolution: job.meta?.resolution,
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok || r.status === 202) {
        job.status = 'running';
        job.progress = Number(data.progress || 5);
        job.upstreamJobId = data.job_id || data.id || job.id;
        job.updatedAt = new Date().toISOString();
        await writeJob(job);
      } else {
        // Keep local queued job — worker/operator can retry; do not fail hard if only queue path.
        job.upstreamError = String(data.error || data.message || `HTTP ${r.status}`).slice(0, 500);
        job.updatedAt = new Date().toISOString();
        await writeJob(job);
      }
    } catch (e) {
      job.upstreamError = String(e?.message || e).slice(0, 500);
      job.updatedAt = new Date().toISOString();
      await writeJob(job);
      console.warn('[wan] upstream kickoff failed (isolated)', job.upstreamError);
    }
  } else if (!queueInfo.queued && !job.upstreamJobId) {
    // Enabled but neither URL nor queue — mark failed clearly for this opt-in provider only.
    job.status = 'failed';
    job.done = true;
    job.error = job.upstreamError
      ? `RunPod không nhận job: ${job.upstreamError}`
      : 'Wan bật nhưng thiếu WAN_SELFHOST_URL và không enqueue được Redis queue.';
    job.updatedAt = new Date().toISOString();
    await writeJob(job);
    const err = new Error(job.error);
    err.status = 503;
    err.code = 'WAN_NOT_CONFIGURED';
    throw err;
  }

  return {
    jobId: job.id,
    operationName: job.id,
    provider: PROVIDER_ID,
    queued: queueInfo.queued,
  };
}

export async function getStatus(ctx = {}) {
  const jobId = String(ctx.jobId || ctx.operationName || '').trim();
  if (!isWanJobId(jobId)) {
    const err = new Error('jobId không thuộc Wan.');
    err.status = 400;
    err.code = 'NOT_WAN_JOB';
    throw err;
  }
  const job = await readJob(jobId);
  if (!job) {
    const err = new Error('Không tìm thấy Wan job.');
    err.status = 404;
    err.code = 'WAN_JOB_NOT_FOUND';
    throw err;
  }

  // Optional upstream poll when we have upstreamJobId + base URL
  const base = wanBaseUrl();
  if (job.upstream === 'runpod' && job.upstreamJobId && !job.done) {
    try {
      await pollRunpodJob(job);
    } catch (e) {
      console.warn('[wan] runpod status poll failed (isolated)');
      job.upstreamError = String(e?.message || e).slice(0, 300);
    }
  } else if (base && job.upstreamJobId && !job.done) {
    try {
      const r = await fetch(`${base}/v1/videos/${encodeURIComponent(job.upstreamJobId)}`, {
        headers: gpuWorkerAuthHeaders(),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok) {
        const st = String(data.status || data.state || '').toLowerCase();
        if (typeof data.progress === 'number') job.progress = data.progress;
        if (st === 'succeeded' || st === 'completed' || st === 'done') {
          job.done = true;
          job.status = 'completed';
          job.progress = 100;
          job.videoUri = data.video_url || data.uri || data.output?.url || null;
          if (data.metadata) job.metadata = data.metadata;
        } else if (st === 'failed' || st === 'error') {
          job.done = true;
          job.status = 'failed';
          job.error = String(data.error || data.message || 'Wan upstream failed').slice(0, 800);
        } else if (['preparing', 'generating', 'finalizing', 'queued', 'running'].includes(st)) {
          job.status = st === 'running' ? 'generating' : st;
          job.done = false;
        } else {
          job.status = 'generating';
        }
        job.updatedAt = new Date().toISOString();
        await writeJob(job);
      }
    } catch (e) {
      console.warn('[wan] status poll failed (isolated)', e?.message || e);
    }
  }

  // Shape compatible with frontend poll expectations (Veo-like envelope optional)
  const raw = {
    name: job.id,
    done: Boolean(job.done),
    provider: PROVIDER_ID,
    status: job.status,
    progress: job.progress || 0,
    error: job.error || undefined,
    response: job.videoUri
      ? {
          generateVideoResponse: {
            generatedSamples: [{ video: { uri: job.videoUri } }],
          },
        }
      : undefined,
  };

  return {
    provider: PROVIDER_ID,
    jobId: job.id,
    done: Boolean(job.done) || job.status === 'completed' || job.status === 'succeeded',
    status: job.status,
    progress: job.progress || 0,
    videoUri: job.videoUri || null,
    error: job.error || null,
    failure: job.failure || null,
    metadata: job.metadata || null,
    raw,
  };
}

export async function cancelJob(ctx = {}) {
  if (!isEnabled()) {
    return { ok: false, cancelled: false, provider: PROVIDER_ID, reason: 'WAN_DISABLED' };
  }
  const jobId = String(ctx.jobId || ctx.operationName || '').trim();
  const job = await readJob(jobId);
  if (!job) {
    return { ok: false, cancelled: false, provider: PROVIDER_ID, reason: 'WAN_JOB_NOT_FOUND' };
  }
  if (job.done) {
    return { ok: true, cancelled: false, provider: PROVIDER_ID, reason: 'already_done' };
  }
  job.status = 'cancelled';
  job.done = true;
  job.error = 'cancelled_by_user';
  job.updatedAt = new Date().toISOString();
  await writeJob(job);
  return { ok: true, cancelled: true, provider: PROVIDER_ID };
}

export default {
  id: PROVIDER_ID,
  aliases: PROVIDER_ALIASES,
  wanMediaUri,
  wanMediaFile,
  isEnabled,
  isWanJobId,
  healthCheck,
  generateVideo,
  getStatus,
  cancelJob,
};
