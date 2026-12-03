/**
 * Motion/Camera A/B at BALANCED 40 — same seed/prompt; only director version differs.
 * A = legacy director (ambiguous camera slash-list + soft ACTION)
 * B = v2 director (one camera move + mandatory continuous ACTION)
 *
 *   node server/gpuWorker/runpod/e2e-motion-ab.mjs
 *   node server/gpuWorker/runpod/e2e-motion-ab.mjs A|B
 */
import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const modeArg = String(process.argv[2] || 'both').toUpperCase();
const modes = modeArg === 'A' || modeArg === 'B' ? [modeArg] : ['A', 'B'];

const { generateVideo, getStatus, wanMediaFile, directWanPrompt } = await import(
  '../../videoProviders/wan.js'
);
const { spawn } = await import('child_process');
const fs = await import('fs/promises');
const path = await import('path');

const SEED = 42;
const PROMPT =
  'Quảng cáo spa sang trọng: nữ chuyên viên massage nhẹ nhàng trên giường trị liệu, khách hàng thư giãn, ánh sáng vàng ấm, camera đẩy chậm vào khuôn mặt khách rồi kéo rộng không gian phòng.';

async function motionScore(file) {
  const outDir = `/tmp/wan-motion-${path.basename(file).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  await fs.mkdir(outDir, { recursive: true });
  // Sample 12 frames evenly
  await new Promise((resolve, reject) => {
    const p = spawn(
      'ffmpeg',
      ['-y', '-i', file, '-vf', 'fps=2.4,scale=320:-1', `${outDir}/f_%03d.png`],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let err = '';
    p.stderr.on('data', (d) => {
      err += d.toString();
    });
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-400)))));
  });
  const files = (await fs.readdir(outDir))
    .filter((f) => f.endsWith('.png'))
    .sort()
    .map((f) => path.join(outDir, f));
  if (files.length < 3) return { mean_absdiff: 0, n: files.length };

  // Use Python PIL if available, else ffmpeg psnr pairwise via identify
  const script = `
from pathlib import Path
try:
  from PIL import Image
  import statistics
  imgs=[list(Image.open(p).convert('L').getdata()) for p in ${JSON.stringify(files)}]
  diffs=[]
  for a,b in zip(imgs[:-1], imgs[1:]):
    diffs.append(sum(abs(x-y) for x,y in zip(a,b))/len(a))
  print(statistics.mean(diffs))
except Exception as e:
  print(0)
  print('ERR', e, file=__import__('sys').stderr)
`;
  const mean = await new Promise((resolve) => {
    const p = spawn('python3', ['-c', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => {
      out += d.toString();
    });
    p.on('close', () => resolve(Number(String(out).trim().split('\n')[0]) || 0));
  });
  return { mean_absdiff: Math.round(mean * 1000) / 1000, n: files.length, framesDir: outDir };
}

async function runOne(label) {
  const legacy = label === 'A';
  const directed = directWanPrompt({
    userPrompt: PROMPT,
    styleId: 'qc-studio',
    styleLabel: 'Quảng cáo studio',
    durationSeconds: 5,
    language: 'vi',
    version: legacy ? 'legacy' : 'v2',
  });
  const key = `motion-ab-${label}-${Date.now()}`;
  const t0 = Date.now();
  console.log(
    JSON.stringify({
      event: 'ab_plan',
      label,
      wanPreset: 'balanced',
      steps: 40,
      seed: SEED,
      directorVersion: legacy ? 'legacy' : 'v2',
      cameraId: directed.cameraId,
      actionVerb: directed.actionVerb,
      FINAL_WAN_PROMPT: directed.finalPrompt.slice(0, 900),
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
      wanPreset: 'balanced',
      steps: 40,
      seed: SEED,
      styleId: 'qc-studio',
      styleLabel: 'Quảng cáo studio',
      language: 'vi',
      directorVersion: legacy ? 'legacy' : 'v2',
      skipDirector: false,
      rawPrompt: false,
      ab: label,
    },
  });
  console.log(JSON.stringify({ event: 'submitted', label, jobId: started.jobId }));

  const deadline = Date.now() + 110 * 60 * 1000;
  let last = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 8000));
    last = await getStatus({ jobId: started.jobId });
    if (last.done) break;
    if ((Date.now() - t0) % 60000 < 9000) {
      console.log(JSON.stringify({ event: 'poll', label, status: last.status, progress: last.progress, error: last.error || null }));
    }
  }

  const totalMs = Date.now() - t0;
  if (!last?.done || last.error || !last.videoUri) {
    console.log(JSON.stringify({ event: 'ab_fail', label, error: last?.error || 'no_video', TOTAL_MS: totalMs }));
    return { label, ok: false, TOTAL_MS: totalMs, error: last?.error };
  }

  const file = wanMediaFile(started.jobId);
  const score = await motionScore(file);
  const timing = last.metadata?.timing || {};
  const result = {
    label,
    ok: true,
    file,
    durationSec: last.metadata?.durationSec ?? null,
    TOTAL_MS: totalMs,
    WAN_INFERENCE_MS: timing.WAN_INFERENCE_MS ?? null,
    steps: 40,
    seed: SEED,
    directorVersion: legacy ? 'legacy' : 'v2',
    cameraId: directed.cameraId,
    actionVerb: directed.actionVerb,
    mean_absdiff: score.mean_absdiff,
    framesDir: score.framesDir,
  };
  console.log(JSON.stringify({ event: 'ab_result', ...result }));
  return result;
}

const results = [];
for (const m of modes) results.push(await runOne(m));
await fs.writeFile('/tmp/wan-motion-ab.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 2));

const a = results.find((r) => r.label === 'A');
const b = results.find((r) => r.label === 'B');
const motionImproved = a && b && b.mean_absdiff > a.mean_absdiff * 1.15;
console.log(
  JSON.stringify({
    event: 'ab_summary',
    A_absdiff: a?.mean_absdiff,
    B_absdiff: b?.mean_absdiff,
    motionImproved,
    A_infer: a?.WAN_INFERENCE_MS,
    B_infer: b?.WAN_INFERENCE_MS,
    A_ok: a?.ok,
    B_ok: b?.ok,
  }),
);
process.exit(results.every((r) => r.ok) ? 0 : 1);
