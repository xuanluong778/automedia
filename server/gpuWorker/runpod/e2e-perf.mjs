/**
 * Performance benchmark for WAN Text→Video.
 * Usage:
 *   node server/gpuWorker/runpod/e2e-perf.mjs 5
 *   node server/gpuWorker/runpod/e2e-perf.mjs 10
 *   node server/gpuWorker/runpod/e2e-perf.mjs 10 --voice
 */
import { loadEnv } from '../../bootstrap/loadEnv.js';
loadEnv();
process.env.WAN_SELFHOST_ENABLED = '1';

const duration = Number(process.argv[2] || 5);
const withVoice = process.argv.includes('--voice');
const {
  generateVideo,
  getStatus,
  wanMediaFile,
  wanFrameNumForDuration,
} = await import('../../videoProviders/wan.js');
const { spawn } = await import('child_process');
const path = await import('path');
const fs = await import('fs/promises');
const { fileURLToPath } = await import('url');
const {
  muxAudioOntoVideo,
  probeDurationSec,
  probeHasAudioStream,
} = await import('../../services/videoComposer.js');
const { createVbeeClient, waitForTtsAudio } = await import('../../services/vbeeClient.js');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const t0 = Date.now();
const timing = {
  QUEUE_MS: null,
  COLD_START_MS: null,
  MODEL_LOAD_MS: null,
  WAN_INFERENCE_MS: null,
  DOWNLOAD_MS: null,
  SEGMENT_TOTAL_MS: null,
  CONCAT_MS: null,
  TTS_MS: null,
  MUX_MS: null,
  FINALIZE_MS: null,
  TOTAL_MS: null,
};

console.log(
  JSON.stringify({
    event: 'perf_plan',
    duration,
    withVoice,
    frameNum: wanFrameNumForDuration(duration),
    segments: duration >= 10 ? 2 : 1,
  }),
);

const key = `perf-${duration}${withVoice ? '-voice' : ''}-${Date.now()}`;
const started = await generateVideo({
  body: {
    prompt:
      'A red paper boat floating on calm blue water, soft daylight, cinematic, gentle ripples, high detail',
    mode: 'text',
    idempotencyKey: key,
    provider: 'wan',
    durationSeconds: duration,
    aspectRatio: '16:9',
  },
});
console.log(JSON.stringify({ event: 'submitted', jobId: started.jobId }));

const deadline = Date.now() + 110 * 60 * 1000;
let last = null;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  const st = await getStatus({ jobId: started.jobId });
  last = st;
  const t = st.metadata?.timing || {};
  if (t.MODEL_LOAD_MS != null) timing.MODEL_LOAD_MS = t.MODEL_LOAD_MS;
  if (t.WAN_INFERENCE_MS != null) timing.WAN_INFERENCE_MS = t.WAN_INFERENCE_MS;
  if (t.CONCAT_MS != null) timing.CONCAT_MS = t.CONCAT_MS;
  if (t.SEGMENT_TOTAL_MS != null) timing.SEGMENT_TOTAL_MS = t.SEGMENT_TOTAL_MS;
  if (t.TOTAL_MS != null) timing.COLD_START_MS = t.TOTAL_MS;
  console.log(
    JSON.stringify({
      event: 'poll',
      status: st.status,
      stage: st.stage,
      progress: st.progress,
      error: st.error || null,
      hasVideo: Boolean(st.videoUri),
      durationSec: st.metadata?.durationSec ?? null,
      timing: st.metadata?.timing || null,
    }),
  );
  if (st.done) break;
}

if (!last?.done || last.error || !last.videoUri) {
  timing.TOTAL_MS = Date.now() - t0;
  console.log(JSON.stringify({ event: 'fail', error: last?.error || 'no_video', timing }));
  console.log(`WAN_${duration}S${withVoice ? '_VOICE' : ''}=FAIL`);
  process.exit(1);
}

const file = wanMediaFile(started.jobId);
const tDl = Date.now();
// file already on disk from persist; measure probe as download/validate cost
const probe = await new Promise((resolve) => {
  const p = spawn(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,codec_type', '-of', 'json', file],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  p.stdout.on('data', (d) => {
    out += d.toString();
  });
  p.on('close', (code) => resolve({ code, out }));
});
timing.DOWNLOAD_MS = Date.now() - tDl;

let info = {};
try {
  info = JSON.parse(probe.out || '{}');
} catch {
  info = {};
}
const streams = info.streams || [];
const v = streams.find((s) => s.codec_type === 'video');
const a = streams.find((s) => s.codec_type === 'audio');
let dur = Number(info.format?.duration);
let outFile = file;
let hasAudio = Boolean(a);

if (withVoice) {
  const tFin = Date.now();
  const appId = String(process.env.VBEE_APP_ID || '').trim();
  const token = String(process.env.VBEE_TOKEN || '').trim();
  const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
  const baseUrl = String(process.env.VBEE_API_BASE || '').trim() || undefined;
  const voiceCode =
    String(process.env.VBEE_TEST_VOICE || '').trim() || 'hn_female_ngochuyen_full_48k-fhg';
  const client = createVbeeClient({ appId, token, baseUrl });
  const tTts = Date.now();
  const created = await client.createSpeech({
    response_type: 'indirect',
    callback_url: callbackUrl,
    input_text: 'Thuyền giấy đỏ trôi êm trên mặt nước xanh, ánh sáng dịu và sóng nhẹ.',
    voice_code: voiceCode,
  });
  const audio = await waitForTtsAudio(client, created.request_id, {
    maxWaitMs: 180_000,
    intervalMs: 1500,
  });
  timing.TTS_MS = Date.now() - tTts;
  const audioPath = path.join(ROOT, 'data', 'text-video-tmp', `perf_voice_${Date.now()}.mp3`);
  await fs.mkdir(path.dirname(audioPath), { recursive: true });
  const ar = await fetch(audio.audio_link);
  await fs.writeFile(audioPath, Buffer.from(await ar.arrayBuffer()));
  outFile = path.join(ROOT, 'data', 'text-video-tmp', `perf_final_${Date.now()}.mp4`);
  const tMux = Date.now();
  await muxAudioOntoVideo(file, audioPath, outFile);
  timing.MUX_MS = Date.now() - tMux;
  timing.FINALIZE_MS = Date.now() - tFin;
  hasAudio = await probeHasAudioStream(outFile);
  dur = await probeDurationSec(outFile);
}

timing.TOTAL_MS = Date.now() - t0;
const qualityOk = v?.codec_name === 'h264' && dur >= duration * 0.55;
const audioOk = withVoice ? hasAudio : true;
const label = `WAN_${duration}S${withVoice ? '_VOICE' : ''}`;

console.log(JSON.stringify({ event: 'perf_result', label, timing, durationSec: dur, video: v?.codec_name, audio: hasAudio ? a?.codec_name || 'aac' : null, file: outFile }));
console.log(`${label}=${qualityOk && audioOk ? 'PASS' : 'FAIL'} duration=${dur} TOTAL_MS=${timing.TOTAL_MS}`);
for (const [k, v] of Object.entries(timing)) {
  console.log(`${k}=${v}`);
}
process.exit(qualityOk && audioOk ? 0 : 1);
