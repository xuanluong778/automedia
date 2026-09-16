/**
 * GPU Worker HTTP API — contract expected by wan.js:
 *   GET  /health
 *   POST /v1/videos/generate
 *   GET  /v1/videos/:id
 *   GET  /v1/videos/:id/content
 *   GET  /ready
 */

import http from 'http';
import fs from 'fs';
import { assertGpuWorkerAuth } from './auth.js';
import { getOrCreateGpuJob, listGpuJobSummaries, readGpuJob } from './jobStore.js';
import { engineHealthExtras, getEngineMode, runGeneration } from './engines/engineRouter.js';
import { isSuccessStatus } from './engines/statusMachine.js';

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' && headers['Content-Type'] ? headers['Content-Type'] : 'application/json',
    ...headers,
  });
  res.end(payload);
}

function publicBaseFromReq(req, listenPort) {
  const envBase = String(process.env.GPU_WORKER_PUBLIC_URL || '').trim();
  if (envBase) return envBase.replace(/\/+$/, '');
  const host = req.headers.host || `127.0.0.1:${listenPort}`;
  return `http://${host}`;
}

function activeStatuses(j) {
  return ['preparing', 'generating', 'finalizing', 'running'].includes(j.status);
}

export function createGpuWorkerServer({ port = 0, mode } = {}) {
  const engineMode = mode || getEngineMode();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/health') {
        try {
          assertGpuWorkerAuth(req);
        } catch (e) {
          if (process.env.GPU_WORKER_PUBLIC_HEALTH === '1') {
            return send(res, 200, { ok: true, service: 'automedia-gpu-worker', mode: engineMode, auth: 'public_health' });
          }
          return send(res, e.status || 401, { ok: false, error: e.message, code: e.code });
        }
        const jobs = await listGpuJobSummaries(5);
        const extras = await engineHealthExtras();
        return send(res, 200, {
          ok: true,
          service: 'automedia-gpu-worker',
          mode: extras.engine || engineMode,
          wanModelInstalled: Boolean(extras.wanModelInstalled),
          wanModelReady: Boolean(extras.wanModelReady),
          wan: extras.wan || null,
          busy: jobs.some(activeStatuses),
          recentJobs: jobs.length,
        });
      }

      if (req.method === 'GET' && pathname === '/ready') {
        assertGpuWorkerAuth(req);
        const jobs = await listGpuJobSummaries(20);
        const running = jobs.filter(activeStatuses).length;
        const max = Number(process.env.GPU_WORKER_MAX_CONCURRENCY || 1);
        const extras = await engineHealthExtras();
        let ready = running < max;
        if ((extras.engine || engineMode) === 'wan' && !extras.wan?.readyForInference && !extras.wanModelReady) {
          ready = false;
        }
        return send(res, ready ? 200 : 503, {
          ok: ready,
          ready,
          running,
          maxConcurrency: max,
          workerId: process.env.GPU_WORKER_ID || 'gpu-worker-1',
          engine: extras.engine || engineMode,
          gpu: extras.wan?.gpu || null,
        });
      }

      if (req.method === 'POST' && pathname === '/v1/videos/generate') {
        assertGpuWorkerAuth(req);
        const body = await readJson(req);
        const jobId = String(body.job_id || body.jobId || '').trim();
        if (!jobId) return send(res, 400, { error: 'Thiếu job_id', code: 'MISSING_JOB_ID' });
        const prompt = String(body.prompt || '').trim();
        if (!prompt) return send(res, 400, { error: 'Thiếu prompt', code: 'MISSING_PROMPT' });

        const { job, created, duplicate } = await getOrCreateGpuJob({
          id: jobId,
          prompt,
          mode: body.mode || 'text',
          meta: {
            aspect_ratio: body.aspect_ratio,
            resolution: body.resolution,
            imagePath: body.image_path || body.image || null,
            seed: body.seed,
            steps: body.steps,
          },
        });

        if (!job.done && (created || !job.generationStarted || job.status === 'queued')) {
          const base = publicBaseFromReq(req, server.address()?.port);
          setImmediate(() => {
            runGeneration(jobId, { publicBaseUrl: base, engine: engineMode }).catch((err) => {
              console.error('[gpu-worker] generation failed', jobId, err?.message || err);
            });
          });
        }

        return send(res, duplicate && job.done ? 200 : 202, {
          ok: true,
          id: job.id,
          job_id: job.id,
          status: job.status,
          progress: job.progress || 0,
          duplicate,
          mode: engineMode,
        });
      }

      const contentMatch = pathname.match(/^\/v1\/videos\/([^/]+)\/content$/);
      if (req.method === 'GET' && contentMatch) {
        assertGpuWorkerAuth(req);
        const jobId = decodeURIComponent(contentMatch[1]);
        const job = await readGpuJob(jobId);
        if (!job?.outputPath || !fs.existsSync(job.outputPath)) {
          return send(res, 404, { error: 'Output chưa sẵn sàng', code: 'NOT_READY' });
        }
        const buf = fs.readFileSync(job.outputPath);
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename="automedia-gpu-output.mp4"`,
        });
        return res.end(buf);
      }

      const statusMatch = pathname.match(/^\/v1\/videos\/([^/]+)$/);
      if (req.method === 'GET' && statusMatch) {
        assertGpuWorkerAuth(req);
        const jobId = decodeURIComponent(statusMatch[1]);
        const job = await readGpuJob(jobId);
        if (!job) return send(res, 404, { error: 'Job không tồn tại', code: 'NOT_FOUND' });
        const done = Boolean(job.done) || isSuccessStatus(job.status);
        return send(res, 200, {
          id: job.id,
          job_id: job.id,
          status: job.status,
          state: job.status,
          progress: job.progress || 0,
          done,
          video_url: job.videoUri || null,
          uri: job.videoUri || null,
          error: job.error || null,
          metadata: job.metadata || null,
        });
      }

      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      const status = e?.status || 500;
      return send(res, status, { error: e?.message || 'GPU worker error', code: e?.code });
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
    server.on('error', reject);
  });
}
