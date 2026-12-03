/**
 * E2E: multi-scene concat + Vbee voice mux (offline of HTTP auth).
 * Usage: node server/gpuWorker/runpod/e2e-finalize.mjs [clip.mp4]
 */
import path from 'path';
import fs from 'fs/promises';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import {
  mergeVideoClipsWithFFmpeg,
  muxAudioOntoVideo,
  probeDurationSec,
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

await loadEnv();

const clip =
  process.argv[2] ||
  path.join(ROOT, 'data', 'wan-outputs', 'wan:idem_c45fae0f235ee3f9244ffcc7.mp4');
const outDir = path.join(ROOT, 'data', 'text-video-tmp');
await fs.mkdir(outDir, { recursive: true });

if (!(await assertFfmpegAvailable())) {
  console.log(JSON.stringify({ MULTISCENE: 'FAIL', VOICE_MUX: 'FAIL', error: 'ffmpeg_missing' }));
  process.exit(1);
}

const mergeOut = path.join(outDir, 'e2e_multiscene.mp4');
await mergeVideoClipsWithFFmpeg([clip, clip], mergeOut);
const d1 = await probeDurationSec(mergeOut);
const st1 = await fs.stat(mergeOut);
const MULTISCENE = d1 >= 9.5 && st1.size > 1024 ? 'PASS' : 'FAIL';
console.log(JSON.stringify({ event: 'multiscene', MULTISCENE, durationSec: d1, size: st1.size }));

const appId = String(process.env.VBEE_APP_ID || '').trim();
const token = String(process.env.VBEE_TOKEN || '').trim();
const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
const baseUrl = String(process.env.VBEE_API_BASE || '').trim() || undefined;
const voiceCode =
  String(process.env.VBEE_TEST_VOICE || '').trim() || 'hn_female_ngochuyen_full_48k-fhg';

let VOICE_MUX = 'FAIL';
let voiceMeta = { voiceEnv: Boolean(appId && token && callbackUrl), voiceCode };

try {
  if (!appId || !token || !callbackUrl) throw new Error('missing VBEE_* env');
  const client = createVbeeClient({ appId, token, baseUrl });
  const created = await client.createSpeech({
    response_type: 'indirect',
    callback_url: callbackUrl,
    input_text: 'Spa thư giãn, tái tạo năng lượng cho cơ thể và tâm hồn.',
    voice_code: voiceCode,
  });
  const requestId = created?.request_id;
  if (!requestId) throw new Error(`no request_id ${JSON.stringify(created)}`);
  console.log(JSON.stringify({ event: 'vbee_created', requestId }));
  const audio = await waitForTtsAudio(client, requestId, { maxWaitMs: 180_000, intervalMs: 2500 });
  const audioUrl = audio?.audio_link;
  if (!audioUrl) throw new Error(`no audio_link ${JSON.stringify(audio)}`);
  const audioPath = path.join(outDir, 'e2e_voice.mp3');
  const ar = await fetch(audioUrl);
  if (!ar.ok) throw new Error(`audio download ${ar.status}`);
  await fs.writeFile(audioPath, Buffer.from(await ar.arrayBuffer()));
  const muxOut = path.join(outDir, 'e2e_voice_mux.mp4');
  await muxAudioOntoVideo(mergeOut, audioPath, muxOut);
  const d2 = await probeDurationSec(muxOut);
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'quiet', '-show_streams', '-select_streams', 'a', '-of', 'json', muxOut],
    { encoding: 'utf8' },
  );
  const streams = JSON.parse(probe.stdout || '{}').streams || [];
  VOICE_MUX = streams.length > 0 && d2 >= 9.5 ? 'PASS' : 'FAIL';
  voiceMeta = {
    ...voiceMeta,
    durationSec: d2,
    audioStreams: streams.length,
    size: (await fs.stat(muxOut)).size,
  };
} catch (e) {
  voiceMeta = { ...voiceMeta, error: e.message || String(e) };
}

console.log(JSON.stringify({ MULTISCENE, VOICE_MUX, ...voiceMeta }));
process.exit(MULTISCENE === 'PASS' && VOICE_MUX === 'PASS' ? 0 : 1);
