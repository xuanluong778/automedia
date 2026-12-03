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
import {
  DEFAULT_WAN_PRESET,
  DEFAULT_WAN_NEGATIVE,
  WAN_QUALITY_PRESETS,
  directWanPrompt,
  directWanPromptLegacy,
  resolveWanPreset,
} from './wanPromptDirector.js';

export const PROVIDER_ID = 'wan';
export const PROVIDER_ALIASES = ['wan-selfhost', 'wan_selfhost', 'selfhost-wan'];
export { WAN_QUALITY_PRESETS, DEFAULT_WAN_PRESET, directWanPrompt, directWanPromptLegacy, resolveWanPreset };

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

/** Wan TI2V fps is 24; frame_num must be 4n+1. */
export function wanFrameNumForDuration(durationSec) {
  const sec = Number(durationSec);
  const targetSec = Number.isFinite(sec) && sec > 0 ? sec : Number(process.env.WAN_DURATION_SEC || 5) || 5;
  const fps = 24;
  const raw = Math.round(targetSec * fps);
  let frames = Math.ceil((Math.max(raw, 5) - 1) / 4) * 4 + 1;
  if (frames < 5) frames = 5;
  // Hard cap keeps 24GB class cards viable; 10s uses 241 frames.
  const cap = Number(process.env.WAN_FRAME_NUM_MAX || 241) || 241;
  return Math.min(frames, cap);
}

function wanStepsForJob(job) {
  const fromBody = Number(job?.meta?.steps);
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.min(50, Math.floor(fromBody));
  const preset = resolveWanPreset(job?.meta?.wanPreset);
  return preset.steps;
}

function wanGuideScaleForJob(job) {
  const fromBody = Number(job?.meta?.guideScale);
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.min(12, fromBody);
  return resolveWanPreset(job?.meta?.wanPreset).guideScale;
}

function wanSampleShiftForJob(job) {
  const fromBody = Number(job?.meta?.sampleShift);
  if (Number.isFinite(fromBody) && fromBody > 0) return fromBody;
  return resolveWanPreset(job?.meta?.wanPreset).sampleShift;
}

function buildDirectedPrompt(job) {
  const version =
    job?.meta?.directorVersion === 'legacy' || job?.meta?.directorVersion === 'v1' ? 'legacy' : 'v2';
  const directed = directWanPrompt({
    userPrompt: job.prompt,
    styleId: job?.meta?.styleId,
    styleLabel: job?.meta?.styleLabel,
    durationSeconds: job?.meta?.durationSeconds,
    language: job?.meta?.language,
    sceneIndex: job?.meta?.segmentPlan?.segmentIndex != null
      ? Number(job.meta.segmentPlan.segmentIndex) + 1
      : job?.meta?.sceneIndex,
    sceneCount: job?.meta?.segmentPlan?.segmentCount || job?.meta?.sceneCount || 1,
    negativePrompt: job?.meta?.negativePrompt || DEFAULT_WAN_NEGATIVE,
    version,
  });
  return directed;
}

/** 10s on 24GB: two 5s clips. Prefer sequential jobs on a warm worker (idleTimeout)
 *  so each return payload stays small; model stays loaded across segments. */
function initWanSegmentPlan(durationSeconds) {
  const dur = Number(durationSeconds) || 5;
  if (dur < 9.5) return null;
  const framesPerSegment = wanFrameNumForDuration(5);
  return {
    segmentCount: 2,
    segmentIndex: 0,
    framesPerSegment,
    segmentPaths: [],
    targetDurationSec: dur,
    // Prefer one warm in-process job (load model once). Payload capped in worker encode.
    batched: true,
  };
}

function wanSegmentMediaFile(jobId, segmentIndex) {
  const safe = String(jobId || '')
    .replace(/[^a-zA-Z0-9:_-]/g, '_')
    .slice(0, 160);
  return path.join(WAN_MEDIA_DIR, `${safe}_seg${segmentIndex}.mp4`);
}

function continuityPrompt(base) {
  return `${base}\n\n[Continuity] Same characters, wardrobe, lighting, and location as the previous clip; smooth continuation, no scene reset.`;
}

function logTiming(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

async function submitRunpodJob(job) {
  const endpointId = runpodEndpointId();
  const apiKey = runpodApiKey();
  if (!endpointId || !apiKey) return { submitted: false, reason: 'missing_runpod_config' };
  const token = getGpuWorkerToken();
  if (!token) return { submitted: false, reason: 'missing_GPU_WORKER_TOKEN' };
  const steps = wanStepsForJob(job);
  const guideScale = wanGuideScaleForJob(job);
  const sampleShift = wanSampleShiftForJob(job);
  const plan = job.meta?.segmentPlan;
  const frameNum = plan
    ? plan.framesPerSegment
    : wanFrameNumForDuration(job?.meta?.durationSeconds);
  const seed = Number(job?.meta?.seed) || 42;
  const size = wanSizeForJob(job);
  const directed = buildDirectedPrompt(job);
  const skipDirector = job.meta?.rawPrompt === true || job.meta?.skipDirector === true;
  const basePrompt = skipDirector
    ? String(job.prompt || '').slice(0, 4500)
    : directed.finalPrompt;
  const finalPrompt =
    plan && !plan.batched && Number(plan.segmentIndex) > 0
      ? continuityPrompt(basePrompt)
      : basePrompt;
  const preset = resolveWanPreset(job?.meta?.wanPreset);

  const wanConfig = {
    model: 'Wan2.2-TI2V-5B',
    preset: preset.id,
    steps,
    guideScale,
    sampleShift,
    frameNum: plan ? plan.framesPerSegment * plan.segmentCount : frameNum,
    framesPerSegment: plan ? plan.framesPerSegment : frameNum,
    fps: 24,
    size,
    precision: 'bf16',
    sampler: 'unipc',
    offload_model: true,
    t5_cpu: true,
    init_on_cpu: true,
    director: !skipDirector,
  };

  logTiming('USER_PROMPT', { jobId: job.id, USER_PROMPT: directed.userPrompt.slice(0, 2000) });
  logTiming('FINAL_WAN_PROMPT', {
    jobId: job.id,
    FINAL_WAN_PROMPT: finalPrompt.slice(0, 2500),
    truncated: directed.truncated,
    mode: skipDirector ? 'raw_ab_baseline' : 'director',
    directorVersion: directed.version || null,
    cameraId: directed.cameraId || null,
    actionVerb: directed.actionVerb || null,
  });
  logTiming('NEGATIVE_PROMPT', {
    jobId: job.id,
    NEGATIVE_PROMPT: directed.negativePrompt.slice(0, 1200),
  });
  logTiming('WAN_CONFIG', { jobId: job.id, WAN_CONFIG: wanConfig });

  const input = {
    action: 'generate',
    prompt: finalPrompt,
    n_prompt: directed.negativePrompt,
    guide_scale: guideScale,
    sample_shift: sampleShift,
    job_id: plan && !plan.batched ? `${job.id}_seg${Number(plan.segmentIndex) || 0}` : job.id,
    token,
    seed: seed + (plan && !plan.batched ? Number(plan.segmentIndex) || 0 : 0),
    steps,
    frame_num: frameNum,
    size,
    duration_seconds: plan && !plan.batched ? 5 : Number(job?.meta?.durationSeconds) || null,
    wan_config: wanConfig,
  };
  // Bench-only flags (never default-on in production). Forward when explicitly set on job.meta.
  if (job.meta?.fast_infer === true || job.meta?.fast_infer === 1 || job.meta?.fast_infer === '1') {
    input.fast_infer = true;
  }
  if (job.meta?.profile === true || job.meta?.profile === 1 || job.meta?.profile === '1') {
    input.profile = true;
  }

  // Optional single-job multi-segment (warm in-process).
  if (plan?.batched && plan.segmentCount > 1) {
    input.segments = Array.from({ length: plan.segmentCount }, (_, i) => ({
      prompt: i === 0 ? finalPrompt : continuityPrompt(finalPrompt),
      seed: seed + i,
      steps,
      frame_num: plan.framesPerSegment,
      size,
      n_prompt: directed.negativePrompt,
      guide_scale: guideScale,
      sample_shift: sampleShift,
    }));
    input.frame_num = plan.framesPerSegment;
    input.job_id = job.id;
    input.prompt = finalPrompt;
    input.seed = seed;
  }

  const payload = { input };
  job.meta = {
    ...(job.meta || {}),
    steps,
    guideScale,
    sampleShift,
    wanPreset: preset.id,
    frameNum: plan ? plan.framesPerSegment * plan.segmentCount : frameNum,
    size,
    finalWanPrompt: finalPrompt,
    negativePrompt: directed.negativePrompt,
    wanConfig,
  };
  if (plan) {
    job.stage = 'generating';
    job.meta.segmentPlan = plan;
  }
  job._submitAt = Date.now();
  let lastReason = 'runpod_submit_failed';
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(`https://api.runpod.ai/v2/${encodeURIComponent(endpointId)}/run`, {
      method: 'POST',
      headers: runpodHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.id) {
      logTiming('RUNPOD_SUBMITTED', {
        jobId: job.id,
        upstreamJobId: data.id,
        segments: plan?.segmentCount || 1,
        batched: Boolean(plan?.batched),
        frameNum,
        steps,
        guideScale,
        wanPreset: preset.id,
      });
      return { submitted: true, id: data.id, status: data.status || 'IN_QUEUE' };
    }
    lastReason = String(data.error || data.message || `HTTP ${r.status}`).slice(0, 300);
    if (r.status !== 409 && r.status !== 429 && r.status < 500) break;
    await new Promise((res) => setTimeout(res, 1500 * attempt));
  }
  return { submitted: false, reason: lastReason };
}

async function writeRunpodMp4FromOutput(output, destFile) {
  const b64 = String(output?.video_base64 || '');
  if (!b64) return { ok: false, reason: 'missing_video_base64' };
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 1024 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') {
    return { ok: false, reason: 'invalid_mp4' };
  }
  await fs.mkdir(WAN_MEDIA_DIR, { recursive: true });
  await fs.writeFile(destFile, buf);
  return { ok: true, fileSize: buf.length };
}

async function persistRunpodSegment(job, output, segmentIndex) {
  const file = wanSegmentMediaFile(job.id, segmentIndex);
  const written = await writeRunpodMp4FromOutput(output, file);
  if (!written.ok) return false;
  let durationSec = null;
  try {
    const { probeDurationSec } = await import('../services/videoComposer.js');
    durationSec = await probeDurationSec(file);
  } catch {
    durationSec = null;
  }
  if (durationSec != null && durationSec < 4.5) {
    job.error = `Phân đoạn ${segmentIndex + 1} quá ngắn (${durationSec.toFixed(2)}s).`;
    job.code = 'WAN_DURATION_TOO_SHORT';
    return false;
  }
  const plan = job.meta.segmentPlan;
  plan.segmentPaths = [...(plan.segmentPaths || []), file];
  job.meta.segmentPlan = plan;
  return true;
}

async function finalizeWanSegmentPlan(job) {
  const plan = job.meta?.segmentPlan;
  const paths = plan?.segmentPaths || [];
  if (!plan || paths.length !== plan.segmentCount) return false;
  const { mergeVideoClipsWithFFmpeg, probeDurationSec } = await import('../services/videoComposer.js');
  const file = wanMediaFile(job.id);
  const tmpMerge = `${file}.merge.mp4`;
  await mergeVideoClipsWithFFmpeg(paths, tmpMerge);
  await fs.rename(tmpMerge, file).catch(async () => {
    await fs.copyFile(tmpMerge, file);
    await fs.unlink(tmpMerge).catch(() => {});
  });
  const st = await fs.stat(file);
  let durationSec = null;
  try {
    durationSec = await probeDurationSec(file);
  } catch {
    durationSec = null;
  }
  const expected = Number(plan.targetDurationSec || job?.meta?.durationSeconds) || 10;
  if (durationSec != null && durationSec < expected * 0.55) {
    job.error = `Video ghép quá ngắn (${durationSec.toFixed(2)}s), kỳ vọng ~${expected}s.`;
    job.code = 'WAN_DURATION_TOO_SHORT';
    return false;
  }
  job.videoUri = wanMediaUri(job.id);
  job.outputPath = file;
  job.metadata = {
    model: 'Wan2.2-TI2V-5B',
    engine: 'wan',
    fileSize: st.size,
    durationSec,
    segmentCount: plan.segmentCount,
    merged: true,
    frameNum: job?.meta?.frameNum || null,
    steps: job?.meta?.steps || null,
    size: job?.meta?.size || null,
  };
  return true;
}

async function persistRunpodVideo(job, output) {
  const file = wanMediaFile(job.id);
  const written = await writeRunpodMp4FromOutput(output, file);
  if (!written.ok) return false;

  let durationSec = null;
  try {
    const { probeDurationSec } = await import('../services/videoComposer.js');
    durationSec = await probeDurationSec(file);
  } catch {
    durationSec = null;
  }
  const expected = Number(job?.meta?.durationSeconds) || 0;
  // Reject "completed" when clip is drastically shorter than requested (the old ~0.7s bug).
  if (expected >= 4 && durationSec != null && durationSec < expected * 0.55) {
    job.error = `Video quá ngắn (${durationSec.toFixed(2)}s), kỳ vọng ~${expected}s.`;
    job.code = 'WAN_DURATION_TOO_SHORT';
    return false;
  }

  job.videoUri = wanMediaUri(job.id);
  job.outputPath = file;
  job.metadata = {
    model: 'Wan2.2-TI2V-5B',
    engine: 'wan',
    fileSize: written.fileSize,
    durationSec,
    ...(output.meta && typeof output.meta === 'object' ? output.meta : {}),
    cuda: output.cuda || null,
    wallSec: output.wallSec || null,
    frameNum: job?.meta?.frameNum || null,
    steps: job?.meta?.steps || output.meta?.steps || null,
    guideScale: job?.meta?.guideScale || null,
    wanPreset: job?.meta?.wanPreset || null,
    size: job?.meta?.size || null,
    finalWanPrompt: job?.meta?.finalWanPrompt || null,
    negativePrompt: job?.meta?.negativePrompt || null,
    wanConfig: job?.meta?.wanConfig || null,
    timing: output.timing || job.timing || null,
    profile: output.profile || output.meta?.profile || null,
  };
  return true;
}

async function handleRunpodCompleted(job, output) {
  const plan = job.meta?.segmentPlan;
  const timing = output?.timing && typeof output.timing === 'object' ? output.timing : {};
  job.timing = {
    ...(job.timing || {}),
    ...timing,
    wallSec: output?.wallSec ?? timing.TOTAL_MS,
  };
  logTiming('RUNPOD_COMPLETED', {
    jobId: job.id,
    ok: Boolean(output?.ok),
    MODEL_LOAD_MS: timing.MODEL_LOAD_MS ?? null,
    WAN_INFERENCE_MS: timing.WAN_INFERENCE_MS ?? null,
    CONCAT_MS: timing.CONCAT_MS ?? null,
    SEGMENT_TOTAL_MS: timing.SEGMENT_TOTAL_MS ?? null,
    TOTAL_MS: timing.TOTAL_MS ?? null,
    queuedMs: job._submitAt ? Date.now() - job._submitAt : null,
  });

  // Batched 10s: worker already generated both segments warm + concat → one MP4.
  if (plan?.batched && plan.segmentCount > 1) {
    if (output.ok && (await persistRunpodVideo(job, output))) {
      if (job.metadata) {
        job.metadata.merged = true;
        job.metadata.segmentCount = plan.segmentCount;
        job.metadata.batched = true;
        job.metadata.timing = timing;
      }
      return { ok: true, done: true };
    }
    return { ok: false, output };
  }

  // Legacy sequential multi-job path (fallback if batched=false).
  if (plan && plan.segmentCount > 1) {
    const segIdx = Number(plan.segmentIndex) || 0;
    if (!output.ok || !(await persistRunpodSegment(job, output, segIdx))) {
      return { ok: false, output };
    }
    if (segIdx < plan.segmentCount - 1) {
      plan.segmentIndex = segIdx + 1;
      job.meta.segmentPlan = plan;
      job.progress = Math.round(((segIdx + 1) / plan.segmentCount) * 82);
      job.stage = 'generating';
      job.status = 'generating';
      job.done = false;
      job.upstreamJobId = null;
      const rp = await submitRunpodJob(job);
      if (rp.submitted) {
        job.upstreamJobId = rp.id;
        job.runpodStatus = 'IN_QUEUE';
        return { ok: true, continue: true };
      }
      job.error = `RunPod không nhận phân đoạn ${plan.segmentIndex + 1}: ${rp.reason || 'submit_failed'}`;
      job.code = 'WAN_RUNPOD_SUBMIT_FAILED';
      return { ok: false, output };
    }
    job.stage = 'concat';
    job.progress = 90;
    if (!(await finalizeWanSegmentPlan(job))) {
      return { ok: false, output };
    }
    return { ok: true, done: true };
  }
  if (output.ok && (await persistRunpodVideo(job, output))) {
    if (job.metadata && timing) job.metadata.timing = timing;
    return { ok: true, done: true };
  }
  return { ok: false, output };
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
    job.stage = 'queued';
    const delay = Number(data.delayTime) || 0;
    job.timing = { ...(job.timing || {}), QUEUE_MS: delay };
    job.progress = Math.min(18, 5 + Math.floor(delay / 10000));
    if (!job._queueLogged && delay > 0) {
      job._queueLogged = true;
      logTiming('QUEUE_MS', { jobId: job.id, QUEUE_MS: delay });
    }
  } else if (st === 'IN_PROGRESS') {
    job.status = 'generating';
    job.stage = 'generating';
    if (!job._progressStartedAt) job._progressStartedAt = Date.now();
    const execMs =
      Number(data.executionTime) ||
      Math.max(0, Date.now() - Number(job._progressStartedAt || Date.now()));
    const segN = job.meta?.segmentPlan?.segmentCount || 1;
    const segIdx = job.meta?.segmentPlan?.segmentIndex || 0;
    const expectedMs = Math.max(90_000, (Number(job?.meta?.durationSeconds) || 5) * 55_000) * segN;
    const ratio = Math.min(0.92, (execMs + segIdx * expectedMs * 0.45) / expectedMs);
    job.progress = Math.max(job.progress || 20, Math.round(20 + ratio * 70));
    if (typeof data.progress === 'string' && /download|weight/i.test(data.progress)) {
      job.stage = 'loading_weights';
      job.progress = Math.max(job.progress, 25);
    } else if (typeof data.progress === 'string' && /generat/i.test(data.progress)) {
      job.stage = 'generating';
    }
  } else if (st === 'COMPLETED') {
    const output = data.output || {};
    const handled = await handleRunpodCompleted(job, output);
    if (handled.continue) {
      job.updatedAt = new Date().toISOString();
      await writeJob(job);
      return;
    }
    if (handled.done) {
      job.done = true;
      job.status = 'completed';
      job.stage = 'completed';
      job.progress = 100;
      job.error = null;
    } else {
      job.done = true;
      job.status = 'failed';
      job.stage = 'failed';
      job.error = String(
        job.error || output.error || output.code || 'RunPod completed without a playable MP4',
      ).slice(0, 800);
      job.oom = output.code === 'GPU_OOM' || /OOM/i.test(job.error);
      job.failure = {
        code: output.code || job.code || null,
        cuda: output.cuda || null,
        wallSec: output.wallSec || null,
        stderr: String(output.stderr_tail || '').slice(0, 800),
        meta: output.meta || null,
      };
    }
  } else if (st === 'FAILED' || st === 'CANCELLED' || st === 'TIMED_OUT') {
    job.done = true;
    job.status = 'failed';
    job.stage = String(st).toLowerCase();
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
      durationSeconds: Number(body.durationSeconds) || Number(body.duration) || 5,
      language: body.language || null,
      seed: Number(body.seed) || 42,
      steps: Number(body.steps) || null,
      wanPreset: String(body.wanPreset || body.qualityPreset || process.env.WAN_QUALITY_PRESET || DEFAULT_WAN_PRESET)
        .trim()
        .toLowerCase(),
      styleId: body.styleId || null,
      styleLabel: body.styleLabel || null,
      sceneIndex: Number(body.sceneIndex) || null,
      sceneCount: Number(body.sceneCount) || null,
      negativePrompt: body.negativePrompt || null,
      guideScale: Number(body.guideScale) || null,
      sampleShift: Number(body.sampleShift) || null,
      // A/B: skip director / force legacy steps
      skipDirector:
        body.skipDirector === true ||
        body.rawPrompt === true ||
        (body.ab === 'A' && !body.directorVersion),
      rawPrompt: body.rawPrompt === true || (body.ab === 'A' && !body.directorVersion),
      directorVersion: String(body.directorVersion || '').trim() || null,
      // Bench-only: do not enable in UI/production defaults.
      fast_infer: body.fast_infer === true || body.fast_infer === 1 || body.fast_infer === '1' || false,
      profile: body.profile === true || body.profile === 1 || body.profile === '1' || false,
    }),
  };
  const segmentPlan = initWanSegmentPlan(job.meta.durationSeconds);
  if (segmentPlan) {
    job.meta.segmentPlan = segmentPlan;
  }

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
    stage: job.stage || job.status || null,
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
