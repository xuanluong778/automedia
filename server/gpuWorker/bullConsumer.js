/**
 * BullMQ consumer for queue `video-wan`.
 * Designed so multiple GPU worker processes can share the same queue later
 * (BullMQ fair distribution via competing consumers).
 *
 * Does not touch flow-* queues.
 */

import { Worker } from 'bullmq';
import { getBullConnection } from '../queue/bullConnection.js';
import { getOrCreateGpuJob, readGpuJob, writeGpuJob } from './jobStore.js';
import { runGeneration } from './engines/engineRouter.js';
import { isSuccessStatus } from './engines/statusMachine.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WAN_JOBS_DIR = path.join(__dirname, '..', '..', 'data', 'wan-jobs');

async function syncAutomediaWanJob(gpuJob) {
  try {
    const safe = String(gpuJob.id || '')
      .replace(/[^a-zA-Z0-9:_-]/g, '_')
      .slice(0, 180);
    const p = path.join(WAN_JOBS_DIR, `${safe}.json`);
    let existing = {};
    try {
      existing = JSON.parse(await fs.readFile(p, 'utf8'));
    } catch {
      existing = { id: gpuJob.id, provider: 'wan' };
    }
    const next = {
      ...existing,
      id: gpuJob.id,
      provider: 'wan',
      status: gpuJob.status,
      progress: gpuJob.progress || 0,
      done: Boolean(gpuJob.done) || isSuccessStatus(gpuJob.status),
      videoUri: gpuJob.videoUri || existing.videoUri || null,
      error: gpuJob.error || null,
      metadata: gpuJob.metadata || existing.metadata || null,
      upstreamJobId: gpuJob.id,
      updatedAt: new Date().toISOString(),
    };
    await fs.mkdir(WAN_JOBS_DIR, { recursive: true });
    await fs.writeFile(p, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    console.warn('[gpu-worker] sync wan-jobs failed', e?.message || e);
  }
}

export function startVideoWanBullWorker({ publicBaseUrl = '' } = {}) {
  const connection = getBullConnection();
  const concurrency = Number(process.env.GPU_WORKER_MAX_CONCURRENCY || 1);
  const worker = new Worker(
    'video-wan',
    async (bullJob) => {
      const jobId = String(bullJob.data?.jobId || bullJob.data?.job_id || '').trim();
      if (!jobId) throw new Error('Bull job missing jobId');

      const prompt = String(bullJob.data?.prompt || 'mock').trim();
      const { job } = await getOrCreateGpuJob({
        id: jobId,
        prompt,
        mode: bullJob.data?.mode || 'text',
        meta: {
          via: 'bullmq',
          imagePath: bullJob.data?.imagePath || null,
          seed: bullJob.data?.seed,
        },
      });

      if (job.done && isSuccessStatus(job.status)) {
        await syncAutomediaWanJob(job);
        return { jobId, status: job.status, duplicate: true };
      }

      await bullJob.updateProgress(10);
      const finished = await runGeneration(jobId, {
        publicBaseUrl: publicBaseUrl || process.env.GPU_WORKER_PUBLIC_URL || '',
        stepMs: Number(process.env.GPU_MOCK_STEP_MS || 50),
      });
      await bullJob.updateProgress(finished.progress || 100);
      await syncAutomediaWanJob(finished);
      return { jobId, status: finished.status, videoUri: finished.videoUri, metadata: finished.metadata };
    },
    {
      connection,
      concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 1,
    },
  );

  worker.on('failed', (job, err) => {
    console.error('[gpu-worker] bull job failed', job?.id, err?.message || err);
  });

  return worker;
}

export async function bumpProgressForTest(jobId, progress) {
  const job = await readGpuJob(jobId);
  if (!job) return null;
  job.progress = progress;
  job.status = progress >= 100 ? 'completed' : 'generating';
  return writeGpuJob(job);
}
