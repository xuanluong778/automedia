/**
 * A/B inference bench: baseline (production defaults) vs fast_infer (DiT kept on GPU).
 * Does NOT change production defaults — only sends flags to the worker.
 *
 * Usage:
 *   node server/gpuWorker/runpod/e2e-infer-ab.mjs            # both modes, 5s
 *   node server/gpuWorker/runpod/e2e-infer-ab.mjs baseline
 *   node server/gpuWorker/runpod/e2e-infer-ab.mjs fast
 */
import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const modeArg = String(process.argv[2] || 'both').toLowerCase();
const modes =
  modeArg === 'baseline' || modeArg === 'fast'
    ? [modeArg]
    : ['baseline', 'fast'];

const { generateVideo, getStatus, wanMediaFile, wanFrameNumForDuration } = await import(
  '../../videoProviders/wan.js'
);
const { spawn } = await import('child_process');
const fs = await import('fs/promises');

async function runOne(mode) {
  const fast = mode === 'fast';
  const duration = 5;
  const key = `infer-ab-${mode}-${Date.now()}`;
  const t0 = Date.now();
  console.log(JSON.stringify({ event: 'ab_start', mode, fast_infer: fast, frameNum: wanFrameNumForDuration(duration) }));

  // Patch submit by passing through body fields the worker understands.
  // wan.js already forwards body to RunPod input via submitRunpodJob — but only known fields.
  // We inject via generateVideo body; wan.js submitRunpodJob must forward fast_infer.
  const started = await generateVideo({
    body: {
      prompt:
        'A red paper boat floating on calm blue water, soft daylight, cinematic, gentle ripples, high detail',
      mode: 'text',
      idempotencyKey: key,
      provider: 'wan',
      durationSeconds: duration,
      aspectRatio: '16:9',
      fast_infer: fast,
      profile: true,
      steps: Number(process.env.WAN_SAMPLE_STEPS || 20) || 20,
    },
  });
  console.log(JSON.stringify({ event: 'submitted', mode, jobId: started.jobId }));

  const deadline = Date.now() + 110 * 60 * 1000;
  let last = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await getStatus({ jobId: started.jobId });
    last = st;
    if (st.done) break;
    if ((Date.now() - t0) % 60000 < 6000) {
      console.log(JSON.stringify({ event: 'poll', mode, status: st.status, progress: st.progress, error: st.error || null }));
    }
  }

  const totalMs = Date.now() - t0;
  if (!last?.done || last.error || !last.videoUri) {
    console.log(JSON.stringify({ event: 'ab_fail', mode, error: last?.error || 'no_video', TOTAL_MS: totalMs }));
    return { mode, ok: false, TOTAL_MS: totalMs, error: last?.error };
  }

  const file = wanMediaFile(started.jobId);
  const probe = await new Promise((resolve) => {
    const p = spawn(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', file],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    p.stdout.on('data', (d) => {
      out += d.toString();
    });
    p.on('close', (code) => resolve({ code, out }));
  });
  let info = {};
  try {
    info = JSON.parse(probe.out || '{}');
  } catch {
    info = {};
  }
  const v = (info.streams || []).find((s) => s.codec_name === 'h264');
  const dur = Number(info.format?.duration);
  const timing = last.metadata?.timing || {};
  const profile = last.metadata?.profile || timing;
  const result = {
    mode,
    ok: Boolean(v) && dur >= 4.5,
    durationSec: dur,
    TOTAL_MS: totalMs,
    MODEL_LOAD_MS: timing.MODEL_LOAD_MS ?? null,
    WAN_INFERENCE_MS: timing.WAN_INFERENCE_MS ?? profile.TOTAL_INFERENCE_MS ?? null,
    TEXT_ENCODER_MS: profile.TEXT_ENCODER_MS ?? null,
    DENOISE_MS: profile.DENOISE_MS ?? null,
    VAE_DECODE_MS: profile.VAE_DECODE_MS ?? null,
    CPU_OFFLOAD_MS: profile.CPU_OFFLOAD_MS ?? null,
    VRAM_PEAK: profile.VRAM_PEAK ?? null,
    DIT_FORWARD_CALLS: profile.DIT_FORWARD_CALLS ?? null,
    attention: profile.attention ?? null,
    flags: profile.flags ?? null,
    cuda: last.metadata?.cuda ?? null,
    file,
  };
  console.log(JSON.stringify({ event: 'ab_result', ...result }));
  return result;
}

const results = [];
for (const m of modes) {
  results.push(await runOne(m));
}

const base = results.find((r) => r.mode === 'baseline');
const fast = results.find((r) => r.mode === 'fast');
if (base?.ok && fast?.ok && base.WAN_INFERENCE_MS && fast.WAN_INFERENCE_MS) {
  const speedup = (base.WAN_INFERENCE_MS / fast.WAN_INFERENCE_MS).toFixed(2);
  console.log(
    JSON.stringify({
      event: 'ab_summary',
      BEFORE_INFERENCE: base.WAN_INFERENCE_MS,
      AFTER_INFERENCE: fast.WAN_INFERENCE_MS,
      SPEEDUP: Number(speedup),
      baseline_ok: base.ok,
      fast_ok: fast.ok,
      fast_oom: false,
    }),
  );
  console.log(`BEFORE_INFERENCE=${base.WAN_INFERENCE_MS}`);
  console.log(`AFTER_INFERENCE=${fast.WAN_INFERENCE_MS}`);
  console.log(`SPEEDUP=${speedup}x`);
}

await fs.writeFile(
  '/tmp/wan-infer-ab.json',
  JSON.stringify({ at: new Date().toISOString(), results }, null, 2),
);
const allOk = results.every((r) => r.ok);
process.exit(allOk ? 0 : 1);
