/**
 * Mock video generation — kept for regression (GPU_WORKER_ENGINE=mock).
 * Status: queued → preparing → generating → finalizing → completed
 * Produces a real short MP4 via ffmpeg when available (for FFmpeg validation tests).
 */

import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { GPU_OUT_DIR, readGpuJob, writeGpuJob } from './jobStore.js';
import { progressForStatus } from './engines/statusMachine.js';
import { validateMp4 } from './engines/validateMp4.js';

const execFileAsync = promisify(execFile);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function writeMockMp4(outFile) {
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=1280x704:d=1',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:d=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        '-movflags',
        '+faststart',
        outFile,
      ],
      { timeout: 60000 },
    );
    return true;
  } catch {
    // Fallback placeholder (may fail strict validate — still ok for unit smoke)
    const prefix = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f,
      0x6d, 0x69, 0x73, 0x6f, 0x32,
    ]);
    await fs.writeFile(outFile, Buffer.concat([prefix, Buffer.from('\nAUTOMEDIA_GPU_MOCK\n')]));
    return false;
  }
}

export async function runMockGeneration(jobId, opts = {}) {
  const stepMs = Number(opts.stepMs ?? process.env.GPU_MOCK_STEP_MS ?? 80);
  let job = await readGpuJob(jobId);
  if (!job) throw new Error(`GPU job not found: ${jobId}`);

  if (job.done && (job.status === 'completed' || job.status === 'succeeded') && job.videoUri) {
    return job;
  }
  if (job.generationStarted && job.status !== 'failed' && job.status !== 'cancelled' && !opts.force) {
    if (['preparing', 'generating', 'finalizing', 'running'].includes(job.status)) return job;
  }

  const t0 = Date.now();
  job.generationStarted = true;
  for (const st of ['preparing', 'generating', 'finalizing']) {
    job.status = st;
    job.progress = progressForStatus(st);
    job.done = false;
    job.error = null;
    job = await writeGpuJob(job);
    await sleep(stepMs);
    job = (await readGpuJob(jobId)) || job;
    if (job.status === 'cancelled') return job;
    if (job.done && (job.status === 'completed' || job.status === 'succeeded')) return job;
  }

  await fs.mkdir(GPU_OUT_DIR, { recursive: true });
  const fileName = `${String(jobId).replace(/[^a-zA-Z0-9_-]/g, '_')}.mp4`;
  const outputPath = path.join(GPU_OUT_DIR, fileName);
  const realMp4 = await writeMockMp4(outputPath);

  let ffmeta = null;
  if (realMp4) {
    try {
      ffmeta = await validateMp4(outputPath);
    } catch {
      ffmeta = null;
    }
  }

  const publicBase = String(opts.publicBaseUrl || process.env.GPU_WORKER_PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const videoUri = publicBase
    ? `${publicBase}/v1/videos/${encodeURIComponent(jobId)}/content`
    : `file://${outputPath}`;

  const totalTime = (Date.now() - t0) / 1000;
  job = (await readGpuJob(jobId)) || job;
  job.done = true;
  job.status = 'completed';
  job.progress = 100;
  job.outputPath = outputPath;
  job.videoUri = videoUri;
  job.error = null;
  job.metadata = {
    model: 'mock',
    engine: 'mock',
    gpu: null,
    vramPeakGb: null,
    resolution: ffmeta?.resolution || '1280x704',
    fps: ffmeta?.fps || 24,
    frames: ffmeta?.frames || 24,
    seed: null,
    steps: null,
    inferenceTime: totalTime,
    totalTime,
    fileSize: ffmeta?.fileSize || (await fs.stat(outputPath)).size,
    mode: job.mode === 'image' ? 'i2v' : 't2v',
  };
  return writeGpuJob(job);
}
