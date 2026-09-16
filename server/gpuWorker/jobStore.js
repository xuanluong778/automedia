/**
 * Idempotent job store for GPU Worker (local filesystem).
 * Retries with the same job_id resume/return the same generation — never fork duplicates.
 */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const GPU_JOBS_DIR = path.join(__dirname, '..', '..', 'data', 'gpu-worker-jobs');
export const GPU_OUT_DIR = path.join(__dirname, '..', '..', 'data', 'gpu-worker-outputs');

async function ensureDirs() {
  await fs.mkdir(GPU_JOBS_DIR, { recursive: true });
  await fs.mkdir(GPU_OUT_DIR, { recursive: true });
}

function safeId(jobId) {
  return String(jobId || '')
    .replace(/[^a-zA-Z0-9:_-]/g, '_')
    .slice(0, 180);
}

export function jobFile(jobId) {
  return path.join(GPU_JOBS_DIR, `${safeId(jobId)}.json`);
}

export async function readGpuJob(jobId) {
  try {
    return JSON.parse(await fs.readFile(jobFile(jobId), 'utf8'));
  } catch {
    return null;
  }
}

export async function writeGpuJob(job) {
  await ensureDirs();
  const next = { ...job, updatedAt: new Date().toISOString() };
  await fs.writeFile(jobFile(job.id), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * Create or return existing job (idempotent by id).
 * If job already succeeded/failed/running, return it without starting a second generation.
 */
export async function getOrCreateGpuJob({ id, prompt, mode, meta }) {
  await ensureDirs();
  const existing = await readGpuJob(id);
  if (existing) {
    return { job: existing, created: false, duplicate: true };
  }
  const job = {
    id,
    prompt: String(prompt || '').slice(0, 8000),
    mode: String(mode || 'text'),
    status: 'queued',
    progress: 0,
    done: false,
    videoUri: null,
    outputPath: null,
    error: null,
    generationStarted: false,
    meta: meta || {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await writeGpuJob(job);
  return { job, created: true, duplicate: false };
}

export async function listGpuJobSummaries(limit = 50) {
  await ensureDirs();
  const names = await fs.readdir(GPU_JOBS_DIR);
  const out = [];
  for (const name of names.filter((n) => n.endsWith('.json')).slice(0, limit)) {
    try {
      const j = JSON.parse(await fs.readFile(path.join(GPU_JOBS_DIR, name), 'utf8'));
      out.push({
        id: j.id,
        status: j.status,
        progress: j.progress,
        done: j.done,
        updatedAt: j.updatedAt,
      });
    } catch {
      /* ignore */
    }
  }
  return out;
}
