/**
 * GPU Worker mock E2E + regression.
 * Does NOT enable WAN on production .env — only process.env for this test process.
 *
 * Run: node --test server/gpuWorker/gpuWorker.e2e.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadEnv } from '../bootstrap/loadEnv.js';

loadEnv();

import { createGpuWorkerServer } from './httpApi.js';
import { startVideoWanBullWorker } from './bullConsumer.js';
import { gpuWorkerAuthHeaders } from './auth.js';
import * as wan from '../videoProviders/wan.js';
import * as veo from '../videoProviders/veo.js';
import { resolveProviderId, healthCheck as providersHealth } from '../videoProviders/providerRouter.js';
import { Queue } from 'bullmq';
import { getBullConnection } from '../queue/bullConnection.js';

const TEST_TOKEN = 'test-gpu-worker-token-e2e';

describe('AUTOMEDIA_GPU_WORKER', () => {
  /** @type {{ baseUrl: string, close: Function, port: number } | null} */
  let gpu = null;
  let bullWorker = null;
  const prev = {};

  before(async () => {
    for (const k of [
      'GPU_WORKER_TOKEN',
      'WAN_SELFHOST_ENABLED',
      'VIDEO_PROVIDER_WAN',
      'WAN_SELFHOST_URL',
      'GPU_WORKER_PUBLIC_URL',
      'GPU_MOCK_STEP_MS',
      'VIDEO_PROVIDER_DEFAULT',
    ]) {
      prev[k] = process.env[k];
    }

    process.env.GPU_WORKER_TOKEN = TEST_TOKEN;
    process.env.GPU_MOCK_STEP_MS = '40';
    process.env.GPU_WORKER_ENGINE = 'mock';
    gpu = await createGpuWorkerServer({ port: 0, mode: 'mock' });
    process.env.GPU_WORKER_PUBLIC_URL = gpu.baseUrl;
    process.env.WAN_SELFHOST_URL = gpu.baseUrl;
    process.env.WAN_SELFHOST_ENABLED = '1';
    delete process.env.VIDEO_PROVIDER_DEFAULT;
  });

  after(async () => {
    try {
      if (bullWorker) await bullWorker.close();
    } catch {
      /* ignore */
    }
    try {
      if (gpu) await gpu.close();
    } catch {
      /* ignore */
    }
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    // Ensure production flags stay off after test
    delete process.env.WAN_SELFHOST_ENABLED;
    delete process.env.VIDEO_PROVIDER_WAN;
    try {
      if (process.env.REDIS_URL) {
        const { getBullConnection } = await import('../queue/bullConnection.js');
        const c = getBullConnection();
        await c.quit().catch(() => c.disconnect());
      }
    } catch {
      /* ignore */
    }
  });

  it('GPU /health requires auth and reports mock mode', async () => {
    const denied = await fetch(`${gpu.baseUrl}/health`);
    assert.equal(denied.status, 401);

    const ok = await fetch(`${gpu.baseUrl}/health`, { headers: gpuWorkerAuthHeaders() });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.mode, 'mock');
    assert.equal(body.wanModelInstalled, false);
  });

  it('E2E: Provider Router path → wan.generate → GPU mock → progress → completed', async () => {
    const started = await wan.generateVideo({
      body: {
        prompt: 'AutoMedia GPU mock e2e scene',
        mode: 'text',
        idempotencyKey: `e2e-${Date.now()}`,
      },
    });
    assert.ok(started.jobId.startsWith('wan:'));
    assert.equal(started.provider, 'wan');

    let last = null;
    for (let i = 0; i < 80; i++) {
      last = await wan.getStatus({ jobId: started.jobId });
      if (last.done) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(last.done, true);
    assert.ok(last.status === 'completed' || last.status === 'succeeded');
    assert.ok(last.progress >= 100 || last.videoUri);
    assert.ok(last.videoUri, 'mock output uri required');
    assert.match(String(last.videoUri), /\/v1\/videos\/|file:/);
    assert.ok(last.raw?.status === 'completed' || last.status === 'completed');
  });

  it('idempotent replay does not create a second generation', async () => {
    const key = `idem-e2e-${Date.now()}`;
    const a = await wan.generateVideo({ body: { prompt: 'idem a', idempotencyKey: key } });
    const b = await wan.generateVideo({ body: { prompt: 'idem b should ignore', idempotencyKey: key } });
    assert.equal(a.jobId, b.jobId);
    assert.equal(b.idempotentReplay, true);
  });

  it('BullMQ video-wan consumer processes mock job (if Redis available)', async () => {
    if (!process.env.REDIS_URL) {
      console.log('SKIP bull e2e: no REDIS_URL');
      return;
    }
    bullWorker = startVideoWanBullWorker({ publicBaseUrl: gpu.baseUrl });
    const connection = getBullConnection();
    const q = new Queue('video-wan', { connection });
    const jobId = `wan:bull_${Date.now().toString(16)}`;
    await q.add(
      'wan-generate',
      { jobId, prompt: 'bull mock', mode: 'text' },
      { jobId: jobId.replace(/:/g, '_') },
    );

    let done = false;
    for (let i = 0; i < 100; i++) {
      const st = await wan.getStatus({ jobId }).catch(() => null);
      // job file may appear after consumer sync
        if (st?.done && (st.status === 'succeeded' || st.status === 'completed')) {
          done = true;
          break;
        }
        // also check gpu worker store via HTTP
        const r = await fetch(`${gpu.baseUrl}/v1/videos/${encodeURIComponent(jobId)}`, {
          headers: gpuWorkerAuthHeaders(),
        });
        if (r.ok) {
          const j = await r.json();
          if (j.status === 'succeeded' || j.status === 'completed' || j.done) {
            done = true;
            break;
          }
        }
      await new Promise((r) => setTimeout(r, 50));
    }
    await q.close().catch(() => {});
    assert.equal(done, true);
  });

  it('GPU Worker offline: Veo default + BYOK path unaffected', async () => {
    await gpu.close();
    gpu = null;

    // Wan enabled but upstream dead
    process.env.WAN_SELFHOST_ENABLED = '1';
    process.env.WAN_SELFHOST_URL = 'http://127.0.0.1:9';
    const wh = await wan.healthCheck();
    assert.equal(wh.enabled, true);
    assert.equal(wh.ok, false);

    // Default provider remains veo when client does not ask for wan
    delete process.env.WAN_SELFHOST_ENABLED;
    assert.equal(resolveProviderId({ body: {}, query: {}, headers: {} }), 'veo');
    assert.equal(veo.isEnabled(), true);
    const vh = await veo.healthCheck();
    assert.equal(vh.ok, true);

    const all = await providersHealth();
    assert.equal(all.providers.veo.enabled, true);
    assert.equal(all.defaultProvider, 'veo');
  });
});
