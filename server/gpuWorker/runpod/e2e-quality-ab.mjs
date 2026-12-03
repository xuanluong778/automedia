/**
 * A/B quality E2E for WAN Text→Video.
 * A = legacy: raw prompt + 20 steps + skip director
 * B = fixed: Prompt Director + BALANCED (40 steps) + English negative
 *
 * Usage:
 *   node server/gpuWorker/runpod/e2e-quality-ab.mjs
 *   node server/gpuWorker/runpod/e2e-quality-ab.mjs A
 *   node server/gpuWorker/runpod/e2e-quality-ab.mjs B
 */
import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const modeArg = String(process.argv[2] || 'both').toUpperCase();
const modes = modeArg === 'A' || modeArg === 'B' ? [modeArg] : ['A', 'B'];

const { generateVideo, getStatus, wanMediaFile, directWanPrompt, resolveWanPreset } = await import(
  '../../videoProviders/wan.js'
);
const { spawn } = await import('child_process');
const fs = await import('fs/promises');

const PROMPT =
  'Quảng cáo spa sang trọng: nữ chuyên viên massage nhẹ nhàng trên giường trị liệu, khách hàng thư giãn, ánh sáng vàng ấm, bảng hiệu "SERENITY SPA" rõ nét phía sau, camera đẩy chậm vào khuôn mặt khách rồi kéo rộng không gian phòng.';

async function runOne(label) {
  const isA = label === 'A';
  const preset = isA ? 'fast' : 'balanced';
  const key = `qual-ab-${label}-${Date.now()}`;
  const t0 = Date.now();
  const directed = directWanPrompt({
    userPrompt: PROMPT,
    styleId: 'qc-studio',
    styleLabel: 'Quảng cáo studio',
    durationSeconds: 5,
    language: 'vi',
  });
  console.log(
    JSON.stringify({
      event: 'ab_plan',
      label,
      wanPreset: preset,
      steps: resolveWanPreset(preset).steps,
      skipDirector: isA,
      USER_PROMPT: PROMPT.slice(0, 240),
      FINAL_WAN_PROMPT_preview: (isA ? PROMPT : directed.finalPrompt).slice(0, 400),
    }),
  );

  const started = await generateVideo({
    body: {
      prompt: PROMPT,
      mode: 'text',
      idempotencyKey: key,
      provider: 'wan',
      durationSeconds: 5,
      aspectRatio: '16:9',
      wanPreset: preset,
      styleId: 'qc-studio',
      styleLabel: 'Quảng cáo studio',
      language: 'vi',
      skipDirector: isA,
      rawPrompt: isA,
      steps: isA ? 20 : undefined,
      ab: label,
    },
  });
  console.log(JSON.stringify({ event: 'submitted', label, jobId: started.jobId }));

  const deadline = Date.now() + 110 * 60 * 1000;
  let last = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 8000));
    const st = await getStatus({ jobId: started.jobId });
    last = st;
    if (st.done) break;
    if ((Date.now() - t0) % 60000 < 9000) {
      console.log(
        JSON.stringify({
          event: 'poll',
          label,
          status: st.status,
          progress: st.progress,
          error: st.error || null,
        }),
      );
    }
  }

  const totalMs = Date.now() - t0;
  if (!last?.done || last.error || !last.videoUri) {
    console.log(JSON.stringify({ event: 'ab_fail', label, error: last?.error || 'no_video', TOTAL_MS: totalMs }));
    return { label, ok: false, TOTAL_MS: totalMs, error: last?.error };
  }

  const file = wanMediaFile(started.jobId);
  const probe = await new Promise((resolve) => {
    const p = spawn(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,r_frame_rate', '-of', 'json', file],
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
  const meta = last.metadata || {};
  const result = {
    label,
    ok: Boolean(v) && dur >= 4.5,
    durationSec: dur,
    TOTAL_MS: totalMs,
    WAN_INFERENCE_MS: timing.WAN_INFERENCE_MS ?? null,
    MODEL_LOAD_MS: timing.MODEL_LOAD_MS ?? null,
    steps: meta.steps ?? timing.steps ?? null,
    guideScale: meta.guideScale ?? null,
    wanPreset: meta.wanPreset ?? preset,
    finalWanPrompt: (meta.finalWanPrompt || '').slice(0, 500),
    wanConfig: meta.wanConfig || null,
    file,
    width: v?.width,
    height: v?.height,
  };
  console.log(JSON.stringify({ event: 'ab_result', ...result }));
  return result;
}

const results = [];
for (const m of modes) {
  results.push(await runOne(m));
}

await fs.writeFile('/tmp/wan-quality-ab.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const a = results.find((r) => r.label === 'A');
const b = results.find((r) => r.label === 'B');
console.log(
  JSON.stringify({
    event: 'ab_summary',
    A_ok: a?.ok,
    B_ok: b?.ok,
    A_steps: a?.steps,
    B_steps: b?.steps,
    A_ms: a?.TOTAL_MS,
    B_ms: b?.TOTAL_MS,
    CONFIG_BEFORE: a?.wanConfig || { steps: 20, director: false },
    CONFIG_AFTER: b?.wanConfig || { steps: 40, director: true },
  }),
);
process.exit(results.every((r) => r.ok) ? 0 : 1);
