import { Router } from 'express';
import { createVbeeClient, waitForTtsAudio } from '../services/vbeeClient.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { getProxyDispatcher, getProxyUrlFromReq } from '../services/proxyService.js';
import { withAiCredit } from '../middleware/withAiCredit.js';

const meterTts = (handler) => withAiCredit('tts', handler, { provider: 'vbee', model: 'tts' });
const meterTtsCached = (handler) => withAiCredit('tts', handler, { provider: 'vbee', model: 'tts' });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREVIEW_CACHE_DIR = path.join(__dirname, '..', '..', 'data', 'vbee-preview-cache');
const TTS_CACHE_DIR = path.join(__dirname, '..', '..', 'data', 'vbee-tts-cache');

function safeVoiceSlug(voiceCode) {
  return String(voiceCode || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function textHash(inputText) {
  return crypto.createHash('md5').update(String(inputText || ''), 'utf8').digest('hex').slice(0, 12);
}

async function ensurePreviewCacheDir() {
  await fs.mkdir(PREVIEW_CACHE_DIR, { recursive: true });
}

async function ensureTtsCacheDir() {
  await fs.mkdir(TTS_CACHE_DIR, { recursive: true });
}

function inferExt(audioUrl, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('wav')) return '.wav';
  if (ct.includes('mpeg') || ct.includes('mp3')) return '.mp3';
  if (ct.includes('ogg')) return '.ogg';
  const u = String(audioUrl || '').toLowerCase();
  if (u.endsWith('.wav')) return '.wav';
  if (u.endsWith('.ogg')) return '.ogg';
  return '.mp3';
}

function getVbeeConfig() {
  const appId = String(process.env.VBEE_APP_ID || '').trim();
  const token = String(process.env.VBEE_TOKEN || '').trim();
  const baseUrl = String(process.env.VBEE_API_BASE || '').trim() || undefined;
  const callbackUrl = String(process.env.VBEE_CALLBACK_URL || '').trim();
  return { appId, token, baseUrl, callbackUrl };
}

/**
 * Router backend — giữ token trong env, không gửi xuống trình duyệt.
 */
export function createVbeeRouter() {
  const r = Router();

  /** Kiểm tra cấu hình (không gọi Vbee). */
  r.get('/config-status', (_req, res) => {
    const { appId, token, callbackUrl } = getVbeeConfig();
    res.json({
      ok: Boolean(appId && token),
      hasAppId: Boolean(appId),
      hasToken: Boolean(token),
      hasCallbackUrl: Boolean(callbackUrl),
    });
  });

  /** GET /api/vbee/voices — danh sách voice_code hợp lệ từ Vbee */
  r.get('/voices', async (req, res) => {
    try {
      const { appId, token, baseUrl, callbackUrl } = getVbeeConfig();
      if (!appId || !token) {
        return res.status(503).json({ error: 'Chưa cấu hình VBEE_APP_ID / VBEE_TOKEN trong .env.' });
      }
      const client = createVbeeClient({ appId, token, baseUrl, proxyUrl: getProxyUrlFromReq(req) });
      const result = await client.listVoices();
      const voices = Array.isArray(result?.voices) ? result.voices : [];
      res.json({ ok: true, total: Number(result?.metadata?.total || voices.length || 0), voices });
    } catch (e) {
      console.error('[vbee voices]', e);
      res.status(500).json({ error: e.message || 'Không lấy được danh sách giọng Vbee.' });
    }
  });

  /**
   * GET /api/vbee/request/:requestId — trạng thái một request (audio_link khi SUCCESS).
   */
  r.get('/request/:requestId', async (req, res) => {
    try {
      const { appId, token, baseUrl, callbackUrl } = getVbeeConfig();
      if (!appId || !token) {
        return res.status(503).json({ error: 'Chưa cấu hình VBEE_APP_ID / VBEE_TOKEN trong .env.' });
      }
      const client = createVbeeClient({ appId, token, baseUrl, proxyUrl: getProxyUrlFromReq(req) });
      const result = await client.getRequest(req.params.requestId);
      res.json({ ok: true, result });
    } catch (e) {
      console.error('[vbee request]', e);
      res.status(500).json({ error: e.message || 'Lỗi gọi Vbee.' });
    }
  });

  /**
   * POST /api/vbee/tts — tạo TTS. Body gồm inputText, voiceCode, ...
   * Cần VBEE_CALLBACK_URL (URL công khai HTTPS nếu Vbee phải gọi về).
   * poll: true — chờ và trả về audio qua GET /tts/{id} (không cần webhook hoạt động).
   */
  r.post(
    '/tts',
    meterTts(async (req, res) => {
      const { appId, token, baseUrl, callbackUrl } = getVbeeConfig();
      if (!appId || !token) {
        return res.status(503).json({ error: 'Chưa cấu hình VBEE_APP_ID / VBEE_TOKEN trong .env.' });
      }

      const inputText =
        typeof req.body?.inputText === 'string'
          ? req.body.inputText
          : typeof req.body?.input_text === 'string'
            ? req.body.input_text
            : '';
      const voiceCode =
        typeof req.body?.voiceCode === 'string'
          ? req.body.voiceCode.trim()
          : typeof req.body?.voice_code === 'string'
            ? req.body.voice_code.trim()
            : '';

      if (!inputText.trim()) {
        return res.status(400).json({ error: 'Thiếu inputText (hoặc input_text).' });
      }
      if (!voiceCode) {
        return res.status(400).json({ error: 'Thiếu voiceCode (mã giọng Vbee).' });
      }

      const cb =
        typeof req.body?.callbackUrl === 'string' && req.body.callbackUrl.trim()
          ? req.body.callbackUrl.trim()
          : callbackUrl;
      if (!cb) {
        return res.status(400).json({
          error:
            'Thiếu callback URL. Thêm VBEE_CALLBACK_URL trong .env hoặc gửi callbackUrl trong body (bắt buộc theo tài liệu Vbee).',
        });
      }

      const audioType = typeof req.body?.audioType === 'string' ? req.body.audioType : req.body?.audio_type;
      const bitrate = req.body?.bitrate != null ? req.body.bitrate : undefined;
      const speedRate = req.body?.speedRate != null ? req.body.speedRate : req.body?.speed_rate;
      const sampleRate = req.body?.sampleRate != null ? req.body.sampleRate : req.body?.sample_rate;
      const emphasisIntensity =
        req.body?.emphasisIntensity != null ? req.body.emphasisIntensity : req.body?.emphasis_intensity;
      const poll = Boolean(req.body?.poll);

      const createBody = {
        response_type: 'indirect',
        callback_url: cb,
        input_text: inputText,
        voice_code: voiceCode,
      };
      if (audioType != null) createBody.audio_type = audioType;
      if (bitrate != null) createBody.bitrate = bitrate;
      if (speedRate != null) createBody.speed_rate = speedRate;
      if (sampleRate != null) createBody.sample_rate = sampleRate;
      if (emphasisIntensity != null) createBody.emphasis_intensity = emphasisIntensity;

      const client = createVbeeClient({ appId, token, baseUrl, proxyUrl: getProxyUrlFromReq(req) });
      const created = await client.createSpeech(createBody);

      const requestId = created?.request_id;
      if (!requestId) {
        return res.json({ ok: true, created, polled: null });
      }

      if (!poll) {
        return res.json({ ok: true, created, requestId });
      }

      const finalResult = await waitForTtsAudio(client, requestId, {
        maxWaitMs: Number(req.body?.pollMaxMs) > 0 ? Number(req.body.pollMaxMs) : undefined,
        intervalMs: Number(req.body?.pollIntervalMs) > 0 ? Number(req.body.pollIntervalMs) : undefined,
      });

      res.json({
        ok: true,
        created,
        requestId,
        result: finalResult,
        audioUrl: finalResult?.audio_link,
      });
    }),
  );
  /**
   * POST /api/vbee/tts-cache
   * cache HIT = 0 credit; cache MISS = meter tts then call Vbee.
   */
  r.post('/tts-cache', async (req, res) => {
    try {
      const { appId, token, baseUrl, callbackUrl } = getVbeeConfig();
      if (!appId || !token) {
        return res.status(503).json({ error: 'Chưa cấu hình VBEE_APP_ID / VBEE_TOKEN trong .env.' });
      }

      const inputText =
        typeof req.body?.inputText === 'string'
          ? req.body.inputText
          : typeof req.body?.input_text === 'string'
            ? req.body.input_text
            : '';
      const voiceCode =
        typeof req.body?.voiceCode === 'string'
          ? req.body.voiceCode.trim()
          : typeof req.body?.voice_code === 'string'
            ? req.body.voice_code.trim()
            : '';

      if (!inputText.trim()) return res.status(400).json({ error: 'Thiếu inputText (hoặc input_text).' });
      if (!voiceCode) return res.status(400).json({ error: 'Thiếu voiceCode (mã giọng Vbee).' });

      const cb =
        typeof req.body?.callbackUrl === 'string' && req.body.callbackUrl.trim()
          ? req.body.callbackUrl.trim()
          : callbackUrl;
      if (!cb) {
        return res.status(400).json({
          error:
            'Thiếu callback URL. Thêm VBEE_CALLBACK_URL trong .env hoặc gửi callbackUrl trong body (bắt buộc theo tài liệu Vbee).',
        });
      }

      await ensureTtsCacheDir();
      const slug = safeVoiceSlug(voiceCode);
      const tHash = textHash(inputText.trim());
      if (!slug) return res.status(400).json({ error: 'voiceCode không hợp lệ.' });

      const existing = await fs.readdir(TTS_CACHE_DIR);
      const matched = existing.find((f) => f.startsWith(`${slug}__${tHash}.`));
      if (matched) {
        return res.json({
          ok: true,
          cached: true,
          credit: { cacheHit: true, credits: 0 },
          localUrl: `/api/vbee/tts-cache-file/${encodeURIComponent(matched)}`,
        });
      }

      // MISS → meter then generate
      req.creditCacheHit = false;
      return meterTtsCached(async (req2, res2) => {
        const audioType = typeof req2.body?.audioType === 'string' ? req2.body.audioType : req2.body?.audio_type;
        const bitrate = req2.body?.bitrate != null ? req2.body.bitrate : undefined;
        const speedRate = req2.body?.speedRate != null ? req2.body.speedRate : req2.body?.speed_rate;
        const sampleRate = req2.body?.sampleRate != null ? req2.body.sampleRate : req2.body?.sample_rate;
        const emphasisIntensity =
          req2.body?.emphasisIntensity != null ? req2.body.emphasisIntensity : req2.body?.emphasis_intensity;

        const proxyUrl = getProxyUrlFromReq(req2);
        const dispatcher = getProxyDispatcher(proxyUrl);
        const client = createVbeeClient({ appId, token, baseUrl, proxyUrl });
        const createBody = {
          response_type: 'indirect',
          callback_url: cb,
          input_text: inputText,
          voice_code: voiceCode,
        };
        if (audioType != null) createBody.audio_type = audioType;
        if (bitrate != null) createBody.bitrate = bitrate;
        if (speedRate != null) createBody.speed_rate = speedRate;
        if (sampleRate != null) createBody.sample_rate = sampleRate;
        if (emphasisIntensity != null) createBody.emphasis_intensity = emphasisIntensity;

        const created = await client.createSpeech(createBody);
        const requestId = created?.request_id;
        if (!requestId) {
          return res2.json({
            ok: true,
            cached: false,
            created,
            requestId: null,
            credit: req2.creditReservation
              ? { reservationId: req2.creditReservation.reservationId, credits: req2.creditReservation.credits }
              : null,
          });
        }

        const finalResult = await waitForTtsAudio(client, requestId, {
          maxWaitMs: Number(req2.body?.pollMaxMs) > 0 ? Number(req2.body.pollMaxMs) : undefined,
          intervalMs: Number(req2.body?.pollIntervalMs) > 0 ? Number(req2.body.pollIntervalMs) : undefined,
        });

        const audioUrl = String(finalResult?.audio_link || '').trim();
        if (!audioUrl) {
          return res2.json({
            ok: true,
            cached: false,
            created,
            requestId,
            result: finalResult,
            audioUrl: '',
            credit: req2.creditReservation
              ? { reservationId: req2.creditReservation.reservationId, credits: req2.creditReservation.credits }
              : null,
          });
        }

        const audioResp = await fetch(audioUrl, dispatcher ? { dispatcher } : undefined);
        if (!audioResp.ok) throw new Error(`Không tải được audio từ Vbee (${audioResp.status}).`);
        const contentType = audioResp.headers.get('content-type') || '';
        const ext = inferExt(audioUrl, contentType);
        const fileName = `${slug}__${tHash}${ext}`;
        const fullPath = path.join(TTS_CACHE_DIR, fileName);
        const buf = Buffer.from(await audioResp.arrayBuffer());
        await fs.writeFile(fullPath, buf);

        res2.json({
          ok: true,
          cached: false,
          requestId,
          localUrl: `/api/vbee/tts-cache-file/${encodeURIComponent(fileName)}`,
          credit: req2.creditReservation
            ? { reservationId: req2.creditReservation.reservationId, credits: req2.creditReservation.credits }
            : null,
        });
      })(req, res);
    } catch (e) {
      console.error('[vbee tts-cache]', e);
      res.status(500).json({ error: e.message || 'Lỗi gọi Vbee TTS (cache).' });
    }
  });

  /** GET /api/vbee/tts-cache-file/:fileName — trả file audio cache */
  r.get('/tts-cache-file/:fileName', async (req, res) => {
    try {
      const fileName = path.basename(String(req.params.fileName || ''));
      if (!fileName) return res.status(400).json({ error: 'Thiếu tên file.' });
      const fullPath = path.join(TTS_CACHE_DIR, fileName);
      const st = await fs.stat(fullPath).catch(() => null);
      if (!st || !st.isFile()) return res.status(404).json({ error: 'Không tìm thấy file cache.' });
      const ext = path.extname(fileName).toLowerCase();
      const mime = ext === '.wav' ? 'audio/wav' : ext === '.ogg' ? 'audio/ogg' : 'audio/mpeg';
      res.setHeader('Content-Type', mime);
      res.sendFile(fullPath);
    } catch (e) {
      console.error('[vbee tts-cache-file]', e);
      res.status(500).json({ error: e.message || 'Không đọc được file cache.' });
    }
  });

  /**
   * GET /api/vbee/preview-fast?voiceCode=
   * Instant local-cache lookup only (no Vbee / no TTS). Used by Desktop for snappy demo play.
   */
  r.get('/preview-fast', async (req, res) => {
    try {
      const voiceCode = typeof req.query?.voiceCode === 'string' ? req.query.voiceCode.trim() : '';
      if (!voiceCode) return res.status(400).json({ error: 'Thiếu voiceCode.' });
      const slug = safeVoiceSlug(voiceCode);
      if (!slug) return res.status(400).json({ error: 'voiceCode không hợp lệ.' });
      await ensurePreviewCacheDir();
      const existing = await fs.readdir(PREVIEW_CACHE_DIR);
      const matchedDemo = existing.find((f) => f.startsWith(`${slug}__demo.`));
      const matchedAny = matchedDemo || existing.find((f) => f.startsWith(`${slug}__`));
      if (!matchedAny) return res.status(404).json({ ok: false, cached: false });
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.json({
        ok: true,
        cached: true,
        source: matchedDemo ? 'demo' : 'cache',
        localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(matchedAny)}`,
      });
    } catch (e) {
      console.error('[vbee preview-fast]', e);
      res.status(500).json({ error: e.message || 'Không đọc được cache preview.' });
    }
  });

  /**
   * POST /api/vbee/preview-cache
   * Prefer local cache / client-provided demoUrl. Skip listVoices (often 10–20s).
   * TTS only as last resort — then meter tts.
   */
  r.post('/preview-cache', async (req, res) => {
    try {
      const { appId, token, baseUrl, callbackUrl } = getVbeeConfig();
      if (!appId || !token) {
        return res.status(503).json({ error: 'Chưa cấu hình VBEE_APP_ID / VBEE_TOKEN trong .env.' });
      }
      const voiceCode = typeof req.body?.voiceCode === 'string' ? req.body.voiceCode.trim() : '';
      const rawText = typeof req.body?.inputText === 'string' ? req.body.inputText.trim() : '';
      const demoUrlHint = typeof req.body?.demoUrl === 'string' ? req.body.demoUrl.trim() : '';
      // Keep preview short so cold TTS finishes in a few seconds, not ~15s.
      const inputText = rawText.slice(0, 90);
      if (!voiceCode) return res.status(400).json({ error: 'Thiếu voiceCode.' });
      if (!inputText) return res.status(400).json({ error: 'Thiếu inputText.' });

      await ensurePreviewCacheDir();
      const slug = safeVoiceSlug(voiceCode);
      const tHash = textHash(inputText);
      if (!slug) return res.status(400).json({ error: 'voiceCode không hợp lệ.' });

      const existing = await fs.readdir(PREVIEW_CACHE_DIR);
      const matchedText = existing.find((f) => f.startsWith(`${slug}__${tHash}.`));
      if (matchedText) {
        return res.json({
          ok: true,
          cached: true,
          source: 'cache',
          credit: { cacheHit: true, credits: 0 },
          localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(matchedText)}`,
        });
      }
      const matchedDemo = existing.find((f) => f.startsWith(`${slug}__demo.`));
      if (matchedDemo) {
        return res.json({
          ok: true,
          cached: true,
          source: 'demo',
          credit: { cacheHit: true, credits: 0 },
          localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(matchedDemo)}`,
        });
      }
      // Reuse any prior preview for this voice (clone/_vc often missing from listVoices).
      const matchedAny = existing.find((f) => f.startsWith(`${slug}__`));
      if (matchedAny) {
        return res.json({
          ok: true,
          cached: true,
          source: 'cache',
          credit: { cacheHit: true, credits: 0 },
          localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(matchedAny)}`,
        });
      }

      const proxyUrl = getProxyUrlFromReq(req);
      const dispatcher = getProxyDispatcher(proxyUrl);
      const client = createVbeeClient({ appId, token, baseUrl, proxyUrl });

      const cacheFromAudioUrl = async (audioUrl, filePrefix) => {
        const audioResp = await fetch(audioUrl, dispatcher ? { dispatcher } : undefined);
        if (!audioResp.ok) throw new Error(`Không tải được audio demo/TTS (${audioResp.status}).`);
        const contentType = audioResp.headers.get('content-type') || '';
        const ext = inferExt(audioUrl, contentType);
        const fileName = `${filePrefix}${ext}`;
        const fullPath = path.join(PREVIEW_CACHE_DIR, fileName);
        const buf = Buffer.from(await audioResp.arrayBuffer());
        if (!buf.length) throw new Error('File audio rỗng.');
        await fs.writeFile(fullPath, buf);
        return fileName;
      };

      // Prefer client-provided demo (from /voices) — avoid slow listVoices round-trip.
      if (demoUrlHint) {
        try {
          const absoluteDemoUrl = demoUrlHint.startsWith('http')
            ? demoUrlHint
            : `https://vbee.vn${demoUrlHint.startsWith('/') ? '' : '/'}${demoUrlHint}`;
          const fileName = await cacheFromAudioUrl(absoluteDemoUrl, `${slug}__demo`);
          return res.json({
            ok: true,
            cached: false,
            source: 'demo',
            credit: { cacheHit: true, credits: 0 },
            localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(fileName)}`,
          });
        } catch (demoErr) {
          console.warn('[vbee preview-cache] demoUrl hint failed', demoErr?.message || demoErr);
        }
      }

      // Last resort: short TTS (no listVoices — that endpoint alone can take ~15s).
      req.creditCacheHit = false;
      return meterTtsCached(async (req2, res2) => {
        const cb =
          typeof req2.body?.callbackUrl === 'string' && req2.body.callbackUrl.trim()
            ? req2.body.callbackUrl.trim()
            : callbackUrl;
        if (!cb) {
          return res2.status(400).json({
            error: 'Thiếu callback URL. Thêm VBEE_CALLBACK_URL trong .env hoặc gửi callbackUrl trong body.',
          });
        }
        const created = await client.createSpeech({
          response_type: 'indirect',
          callback_url: cb,
          input_text: inputText,
          voice_code: voiceCode,
        });
        const requestId = created?.request_id;
        if (!requestId) throw new Error('Không nhận được request_id từ Vbee.');
        const finalResult = await waitForTtsAudio(client, requestId, { maxWaitMs: 60_000, intervalMs: 700 });
        const audioUrl = String(finalResult?.audio_link || '').trim();
        if (!audioUrl) throw new Error('Vbee chưa trả audio_link.');
        const fileName = await cacheFromAudioUrl(audioUrl, `${slug}__${tHash}`);
        // Also alias as demo for instant next preview on Desktop.
        try {
          const ext = path.extname(fileName);
          await fs.copyFile(path.join(PREVIEW_CACHE_DIR, fileName), path.join(PREVIEW_CACHE_DIR, `${slug}__demo${ext}`));
        } catch {
          /* ignore */
        }
        return res2.json({
          ok: true,
          cached: false,
          source: 'tts',
          localUrl: `/api/vbee/preview-cache-file/${encodeURIComponent(fileName)}`,
          credit: req2.creditReservation
            ? { reservationId: req2.creditReservation.reservationId, credits: req2.creditReservation.credits }
            : null,
        });
      })(req, res);
    } catch (e) {
      console.error('[vbee preview-cache]', e);
      res.status(e?.status || 500).json({ error: e.message || 'Không thể tạo cache audio nghe thử.', code: e?.code });
    }
  });

  /** GET /api/vbee/preview-cache-file/:fileName — trả file audio cache */
  r.get('/preview-cache-file/:fileName', async (req, res) => {
    try {
      const fileName = path.basename(String(req.params.fileName || ''));
      if (!fileName) return res.status(400).json({ error: 'Thiếu tên file.' });
      const fullPath = path.join(PREVIEW_CACHE_DIR, fileName);
      const st = await fs.stat(fullPath).catch(() => null);
      if (!st || !st.isFile()) return res.status(404).json({ error: 'Không tìm thấy file cache.' });
      const ext = path.extname(fileName).toLowerCase();
      const mime = ext === '.wav' ? 'audio/wav' : ext === '.ogg' ? 'audio/ogg' : 'audio/mpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.sendFile(fullPath);
    } catch (e) {
      console.error('[vbee preview-cache-file]', e);
      res.status(500).json({ error: e.message || 'Không đọc được file cache.' });
    }
  });

  return r;
}
