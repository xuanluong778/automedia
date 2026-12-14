import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { Router } from 'express';
import {
  assertFfmpegAvailable,
  mergeVideoClipsWithFFmpeg,
  muxAudioOntoVideo,
  probeDurationSec,
  probeHasAudioStream,
  probeAudioCodec,
} from '../services/videoComposer.js';
import { wanMediaFile, isWanJobId, wanMediaUri } from '../videoProviders/wan.js';
import { createVbeeClient, waitForTtsAudio } from '../services/vbeeClient.js';
import { loadVeoOpKey } from '../services/veoOpKeyCache.js';
import { getEffectiveProxyUrlFromReq, getProxyDispatcher } from '../services/proxyService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, '..', '..', 'data', 'wan-outputs');
const TMP_DIR = path.join(__dirname, '..', '..', 'data', 'text-video-tmp');

function isAllowedRemoteVideoUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'generativelanguage.googleapis.com' ||
      host.endsWith('.googleapis.com') ||
      host.endsWith('.googleusercontent.com')
    );
  } catch {
    return false;
  }
}

function resolveLocalClipPath(uriOrPath) {
  const s = String(uriOrPath || '').trim();
  if (!s) return null;
  if (s.startsWith('wan-media://')) {
    const jobId = s.slice('wan-media://'.length);
    if (!isWanJobId(jobId)) return null;
    return wanMediaFile(jobId);
  }
  if (path.isAbsolute(s) && s.startsWith(OUT_DIR)) return s;
  return null;
}

async function downloadRemoteVeoClip({ uri, operation, req, getApiKey, destPath }) {
  const uid = req?.user?.id;
  const cached = uid && operation ? loadVeoOpKey(String(operation).trim(), uid) : null;
  const apiKey = cached?.apiKey || (typeof getApiKey === 'function' ? getApiKey(req) : '');
  if (!apiKey) {
    throw Object.assign(new Error('Thiếu Gemini API key để tải clip Veo khi ghép video.'), {
      status: 503,
      code: 'NO_GEMINI_KEY',
    });
  }
  const dispatcher = getProxyDispatcher(getEffectiveProxyUrlFromReq(req));
  const r = await fetch(uri, {
    headers: { 'x-goog-api-key': apiKey },
    redirect: 'follow',
    ...(dispatcher ? { dispatcher } : {}),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    throw Object.assign(new Error(`Tải clip Veo thất bại (HTTP ${r.status}): ${txt.slice(0, 200)}`), {
      status: 502,
      code: 'VEO_CLIP_DOWNLOAD_FAILED',
    });
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length < 1024) {
    throw Object.assign(new Error(`Clip Veo tải về quá nhỏ (${buf.length} bytes).`), {
      status: 502,
      code: 'VEO_CLIP_INVALID',
    });
  }
  await fs.writeFile(destPath, buf);
  return destPath;
}

async function downloadToFile(url, dest) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Tải audio thất bại HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length || buf.length < 256) {
    throw new Error(`Audio tải về quá nhỏ (${buf.length} bytes)`);
  }
  await fs.writeFile(dest, buf);
  return { dest, bytes: buf.length };
}

/**
 * Finalize Text→Video: concat clips (WAN local or Veo HTTPS) + optional voice mux → single validated MP4.
 * When voiceCode is set, voice mux is required — never silently return video-only.
 */
export function createTextVideoFinalizeRouter({ getApiKey } = {}) {
  const r = Router();

  r.post('/finalize', async (req, res) => {
    const tempFiles = [];
    try {
      const body = req.body || {};
      const clipsIn = Array.isArray(body.clips) ? body.clips : [];
      if (!clipsIn.length) {
        return res.status(400).json({ error: 'Thiếu clips.', code: 'MISSING_CLIPS' });
      }
      if (!(await assertFfmpegAvailable())) {
        return res.status(503).json({ error: 'ffmpeg không có trên server.', code: 'FFMPEG_MISSING' });
      }

      const voiceCode = String(body.voiceCode || '').trim();
      const narration = String(body.narration || body.prompt || '').trim();
      const voiceRequested = Boolean(voiceCode);

      if (voiceRequested) {
        if (!narration) {
          return res.status(400).json({
            error: 'Đã chọn giọng đọc nhưng thiếu nội dung narration/prompt để TTS.',
            code: 'VOICE_MISSING_NARRATION',
          });
        }
        const appId = String(process.env.VBEE_APP_ID || '').trim();
        const token = String(process.env.VBEE_TOKEN || '').trim();
        const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
        if (!appId || !token || !callbackUrl) {
          return res.status(503).json({
            error: 'Chưa cấu hình đầy đủ Vbee TTS (VBEE_APP_ID, VBEE_TOKEN, VBEE_CALLBACK_URL) trên server.',
            code: 'VBEE_NOT_CONFIGURED',
          });
        }
      }

      await fs.mkdir(TMP_DIR, { recursive: true });
      await fs.mkdir(OUT_DIR, { recursive: true });

      const workId = crypto.randomBytes(6).toString('hex');
      const clipPaths = [];
      for (let i = 0; i < clipsIn.length; i++) {
        const c = clipsIn[i];
        const rawUri = typeof c === 'string' ? c : String(c?.uri || c?.videoUri || '').trim();
        const localPath = resolveLocalClipPath(rawUri);
        if (localPath) {
          try {
            await fs.access(localPath);
          } catch {
            return res.status(404).json({ error: `Không tìm thấy clip: ${localPath}`, code: 'CLIP_MISSING' });
          }
          clipPaths.push(localPath);
          continue;
        }
        if (isAllowedRemoteVideoUrl(rawUri)) {
          const destPath = path.join(TMP_DIR, `clip_${workId}_${i}.mp4`);
          tempFiles.push(destPath);
          await downloadRemoteVeoClip({
            uri: rawUri,
            operation: typeof c === 'object' && c ? c.operation || c.operationName : '',
            req,
            getApiKey,
            destPath,
          });
          clipPaths.push(destPath);
          continue;
        }
        const displayUri = rawUri || (typeof c === 'object' ? JSON.stringify(c) : String(c));
        return res.status(400).json({ error: `Clip không hợp lệ: ${displayUri.slice(0, 120)}`, code: 'BAD_CLIP' });
      }

      const id = `wan:final_${crypto.randomBytes(10).toString('hex')}`;
      const mergedPath = wanMediaFile(id);

      let videoPath = clipPaths[0];
      if (clipPaths.length > 1) {
        const tmpMerge = path.join(TMP_DIR, `merge_${workId}.mp4`);
        tempFiles.push(tmpMerge);
        await mergeVideoClipsWithFFmpeg(clipPaths, tmpMerge);
        videoPath = tmpMerge;
      }

      let audioMuxed = false;

      if (voiceRequested) {
        try {
          const appId = String(process.env.VBEE_APP_ID || '').trim();
          const token = String(process.env.VBEE_TOKEN || '').trim();
          const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
          const baseUrl = String(process.env.VBEE_API_BASE || '').trim() || undefined;

          const client = createVbeeClient({ appId, token, baseUrl });
          const ttsStarted = Date.now();
          const created = await client.createSpeech({
            response_type: 'indirect',
            callback_url: callbackUrl,
            input_text: narration.slice(0, 2500),
            voice_code: voiceCode,
          });
          const requestId = created?.request_id;
          if (!requestId) throw new Error('Vbee không trả request_id');

          const audio = await waitForTtsAudio(client, requestId, {
            maxWaitMs: 180_000,
            intervalMs: 1500,
          });
          const audioUrl = audio?.audio_link;
          if (!audioUrl) throw new Error('Vbee không trả audio_link');
          const ttsMs = Date.now() - ttsStarted;
          console.log(
            JSON.stringify({
              event: 'VOICE_GENERATED',
              requestId,
              voiceCode,
              narrationChars: narration.length,
              TTS_MS: ttsMs,
            }),
          );

          const audioPath = path.join(TMP_DIR, `voice_${workId}.mp3`);
          tempFiles.push(audioPath);
          const tDl = Date.now();
          const dl = await downloadToFile(audioUrl, audioPath);
          console.log(
            JSON.stringify({
              event: 'VOICE_DOWNLOADED',
              requestId,
              audioPath,
              bytes: dl.bytes,
              DOWNLOAD_MS: Date.now() - tDl,
            }),
          );

          const muxedPath = path.join(TMP_DIR, `mux_${workId}.mp4`);
          tempFiles.push(muxedPath);
          console.log(
            JSON.stringify({
              event: 'AUDIO_MUX_START',
              videoPath,
              audioPath,
              muxedPath,
            }),
          );
          const tMux = Date.now();
          await muxAudioOntoVideo(videoPath, audioPath, muxedPath);
          const muxMs = Date.now() - tMux;
          const hasAudio = await probeHasAudioStream(muxedPath);
          const audioCodec = await probeAudioCodec(muxedPath);
          if (!hasAudio) {
            throw new Error('Mux xong nhưng ffprobe không thấy audio stream');
          }
          if (!audioCodec || !/^aac$/i.test(audioCodec)) {
            throw new Error(`Mux xong nhưng audio không phải AAC (got: ${audioCodec || 'none'})`);
          }
          videoPath = muxedPath;
          audioMuxed = true;
          console.log(
            JSON.stringify({
              event: 'AUDIO_MUX_DONE',
              muxedPath,
              hasAudio: true,
              audioCodec,
              MUX_MS: muxMs,
              durationSec: await probeDurationSec(muxedPath),
            }),
          );
        } catch (e) {
          console.error(
            JSON.stringify({
              event: 'VOICE_MUX_FAILED',
              voiceCode,
              error: e?.message || String(e),
            }),
          );
          return res.status(502).json({
            error: e?.message || 'Mux giọng đọc thất bại',
            code: 'VOICE_MUX_FAILED',
          });
        }
      }

      await fs.copyFile(videoPath, mergedPath);
      const durationSec = await probeDurationSec(mergedPath);
      const st = await fs.stat(mergedPath);
      if (!st.size || st.size < 1024) {
        return res.status(500).json({ error: 'Output MP4 không hợp lệ.', code: 'INVALID_OUTPUT' });
      }

      if (voiceRequested) {
        const hasAudio = await probeHasAudioStream(mergedPath);
        const audioCodec = await probeAudioCodec(mergedPath);
        if (!audioMuxed || !hasAudio || !audioCodec || !/^aac$/i.test(audioCodec)) {
          return res.status(502).json({
            error: 'Đã chọn giọng đọc nhưng video cuối thiếu AAC audio.',
            code: 'VOICE_AAC_REQUIRED',
            audioMuxed,
            hasAudio,
            audioCodec,
          });
        }
      }

      // Persist a lightweight job record so /api/veo/download wan-media:// works.
      const jobJson = {
        id,
        provider: 'wan',
        status: 'completed',
        progress: 100,
        done: true,
        videoUri: wanMediaUri(id),
        outputPath: mergedPath,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        metadata: {
          engine: 'text-video-finalize',
          fileSize: st.size,
          durationSec,
          clipCount: clipPaths.length,
          audioMuxed,
          voiceRequested,
        },
      };
      const jobsDir = path.join(__dirname, '..', '..', 'data', 'wan-jobs');
      await fs.mkdir(jobsDir, { recursive: true });
      const safe = id.replace(/[^a-zA-Z0-9:_-]/g, '_').slice(0, 180);
      await fs.writeFile(path.join(jobsDir, `${safe}.json`), JSON.stringify(jobJson, null, 2), 'utf8');

      return res.json({
        ok: true,
        jobId: id,
        operationName: id,
        videoUri: wanMediaUri(id),
        provider: 'wan',
        metadata: jobJson.metadata,
      });
    } catch (e) {
      console.error('[text-video/finalize]', e);
      const status = e?.status || 500;
      return res.status(status).json({ error: e.message || 'finalize_failed', code: e?.code || 'FINALIZE_FAILED' });
    } finally {
      for (const f of tempFiles) {
        await fs.unlink(f).catch(() => {});
      }
    }
  });

  return r;
}
