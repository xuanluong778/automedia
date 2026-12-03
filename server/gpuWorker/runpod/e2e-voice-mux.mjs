/**
 * E2E: voice TTS → download → FFmpeg mux → ffprobe audio+video on ~10s clip.
 * Usage: node server/gpuWorker/runpod/e2e-voice-mux.mjs [clip.mp4]
 */
import path from 'path';
import fs from 'fs/promises';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import {
  mergeVideoClipsWithFFmpeg,
  muxAudioOntoVideo,
  probeDurationSec,
  probeHasAudioStream,
  assertFfmpegAvailable,
} from '../../services/videoComposer.js';
import { createVbeeClient, waitForTtsAudio } from '../../services/vbeeClient.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..', '..');

async function loadEnv() {
  try {
    const raw = await fs.readFile(path.join(ROOT, '.env'), 'utf8');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i < 1) continue;
      const k = t.slice(0, i).trim();
      let v = t.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch {
    /* ignore */
  }
}

function probeStreams(file) {
  const p = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  try {
    return JSON.parse(p.stdout || '{}');
  } catch {
    return {};
  }
}

await loadEnv();

const clip =
  process.argv[2] ||
  path.join(ROOT, 'data', 'wan-outputs', 'wan:idem_75fce9fcfe373b09adab8148.mp4');
const outDir = path.join(ROOT, 'data', 'text-video-tmp');
await fs.mkdir(outDir, { recursive: true });

if (!(await assertFfmpegAvailable())) {
  console.log('VOICE_GENERATION=FAIL');
  console.log('AUDIO_MUX=FAIL');
  console.log('FINAL_AUDIO_STREAM=FAIL');
  process.exit(1);
}

const appId = String(process.env.VBEE_APP_ID || '').trim();
const token = String(process.env.VBEE_TOKEN || '').trim();
const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
const baseUrl = String(process.env.VBEE_API_BASE || '').trim() || undefined;
const voiceCode =
  String(process.env.VBEE_TEST_VOICE || '').trim() || 'hn_female_ngochuyen_full_48k-fhg';

let VOICE_GENERATION = 'FAIL';
let AUDIO_MUX = 'FAIL';
let FINAL_AUDIO_STREAM = 'FAIL';
let meta = {};

try {
  if (!appId || !token || !callbackUrl) throw new Error('missing VBEE_* env');
  const client = createVbeeClient({ appId, token, baseUrl });
  const created = await client.createSpeech({
    response_type: 'indirect',
    callback_url: callbackUrl,
    input_text:
      'Spa thư giãn tái tạo năng lượng. Không gian ấm áp, ánh sáng dịu, âm thanh nhẹ nhàng dẫn dắt trải nghiệm.',
    voice_code: voiceCode,
  });
  const requestId = created?.request_id;
  if (!requestId) throw new Error(`no request_id ${JSON.stringify(created)}`);
  console.log(JSON.stringify({ event: 'VOICE_GENERATED', requestId, voiceCode }));

  const audio = await waitForTtsAudio(client, requestId, { maxWaitMs: 180_000, intervalMs: 2500 });
  const audioUrl = audio?.audio_link;
  if (!audioUrl) throw new Error('no audio_link');
  const audioPath = path.join(outDir, 'e2e_voice_strict.mp3');
  const ar = await fetch(audioUrl);
  if (!ar.ok) throw new Error(`audio download ${ar.status}`);
  const buf = Buffer.from(await ar.arrayBuffer());
  await fs.writeFile(audioPath, buf);
  console.log(JSON.stringify({ event: 'VOICE_DOWNLOADED', bytes: buf.length, audioPath }));
  VOICE_GENERATION = buf.length > 256 ? 'PASS' : 'FAIL';

  // Match production finalize: optional 2-clip merge of same 10s source is not required —
  // mux onto the real ~10s WAN output the user reported.
  const muxOut = path.join(outDir, 'e2e_final_with_audio.mp4');
  console.log(JSON.stringify({ event: 'AUDIO_MUX_START', videoPath: clip, audioPath, muxOut }));
  await muxAudioOntoVideo(clip, audioPath, muxOut);
  console.log(JSON.stringify({ event: 'AUDIO_MUX_DONE', muxOut }));

  const info = probeStreams(muxOut);
  const streams = info.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  const dur = Number(info.format?.duration);
  const hasAudio = await probeHasAudioStream(muxOut);
  AUDIO_MUX = hasAudio ? 'PASS' : 'FAIL';
  FINAL_AUDIO_STREAM =
    v?.codec_name === 'h264' && a?.codec_name === 'aac' && dur >= 9.5 && hasAudio ? 'PASS' : 'FAIL';
  meta = {
    durationSec: dur,
    videoCodec: v?.codec_name || null,
    audioCodec: a?.codec_name || null,
    size: Number(info.format?.size) || (await fs.stat(muxOut)).size,
    output: muxOut,
  };
} catch (e) {
  meta = { error: e.message || String(e) };
}

console.log(JSON.stringify({ VOICE_GENERATION, AUDIO_MUX, FINAL_AUDIO_STREAM, ...meta }));
console.log(`VOICE_GENERATION=${VOICE_GENERATION}`);
console.log(`AUDIO_MUX=${AUDIO_MUX}`);
console.log(`FINAL_AUDIO_STREAM=${FINAL_AUDIO_STREAM}`);
process.exit(
  VOICE_GENERATION === 'PASS' && AUDIO_MUX === 'PASS' && FINAL_AUDIO_STREAM === 'PASS' ? 0 : 1,
);
