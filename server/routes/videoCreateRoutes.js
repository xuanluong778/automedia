import { Router } from 'express';
import { buildVeoInstance, veoPredictLongRunning } from '../services/veoService.js';
import { clampVeoDurationSeconds } from '../videoProviders/veo.js';
import { getUserVideoPreferences } from '../services/videoPreferenceService.js';
import { listChromePortableProfiles } from '../services/chromeProfilesService.js';

import { normalizeProxyUrl, getEffectiveProxyUrlFromReq } from '../services/proxyService.js';
import path from 'path';
import fs from 'fs';
import { createUltraJobStore, runUltraVeoAutomation } from '../services/ultraVeoAutomation.js';
import {
  beginCreditJob,
  endCreditJobFail,
  endCreditJobSuccess,
  resolveVideoPriceCode,
} from '../services/credit/jobCredit.js';

const ultraJobs = createUltraJobStore();

export function createVideoCreateRouter({ getApiKey }) {
  const r = Router();

  // GET /api/video/prefs
  r.get('/prefs', (req, res) => {
    const uid = req?.user?.id;
    if (!uid) return res.status(401).json({ error: 'Chưa đăng nhập.' });
    const prefs = getUserVideoPreferences(uid);
    res.json({ ok: true, prefs });
  });

  // POST /api/video/prefs { preferUltraProfile: boolean, preferredProfileSlug: string }
  r.post('/prefs', async (req, res) => {
    try {
      const uid = req?.user?.id;
      if (!uid) return res.status(401).json({ error: 'Chưa đăng nhập.' });
      const preferUltraProfile = Boolean(req.body?.preferUltraProfile);
      const preferredProfileSlug = typeof req.body?.preferredProfileSlug === 'string' ? req.body.preferredProfileSlug : '';
      const { setUserVideoPreferences } = await import('../services/videoPreferenceService.js');
      const out = setUserVideoPreferences(uid, { preferUltraProfile, preferredProfileSlug });
      res.json({ ok: true, prefs: out });
    } catch (e) {
      res.status(400).json({ error: e.message || 'Không lưu được cấu hình.' });
    }
  });

  // POST /api/video/create
  r.post('/create', async (req, res) => {
    let creditStarted = false;
    try {
      const uid = req?.user?.id;
      if (!uid) return res.status(401).json({ error: 'Chưa đăng nhập.' });

      const priceCode = resolveVideoPriceCode(req.body || {});
      beginCreditJob(req, { priceCode, provider: 'gemini', model: String(req.body?.model || 'veo') });
      creditStarted = true;

      const prefs = getUserVideoPreferences(uid);
      if (prefs.preferUltraProfile && prefs.preferredProfileSlug) {
        const profiles = listChromePortableProfiles(uid);
        const found = profiles.find((p) => p.slug === prefs.preferredProfileSlug);
        if (found) {
          const proxyUrl = found.proxyUrl ? normalizeProxyUrl(found.proxyUrl) : '';
          const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
          if (!String(prompt || '').trim()) {
            endCreditJobFail(req, 'missing_prompt');
            return res.status(400).json({ error: 'Thiếu prompt.' });
          }

          const job = ultraJobs.create({
            userId: uid,
            profileSlug: found.slug,
            status: 'queued',
            mode: 'ultra_profile',
            prompt: String(prompt).trim(),
            creditReservationId: req.creditReservation?.reservationId || null,
          });

          ultraJobs.update(job.id, { status: 'running' });
          const ultraHeadless = ['1', 'true', 'yes'].includes(
            String(process.env.ULTRA_HEADLESS || '').trim().toLowerCase(),
          );
          const reservationId = req.creditReservation?.reservationId;
          runUltraVeoAutomation({
            userId: uid,
            profileSlug: found.slug,
            prompt: job.prompt,
            outDir: path.join(process.cwd(), 'data', 'ultra-downloads'),
            headless: ultraHeadless,
            proxyUrl: proxyUrl || undefined,
          })
            .then(async ({ filePath }) => {
              ultraJobs.update(job.id, { status: 'completed', filePath });
              if (reservationId) {
                const { finalizeReservation } = await import('../services/credit/creditLedger.js');
                finalizeReservation(reservationId, { requestId: job.id });
              }
            })
            .catch(async (e) => {
              ultraJobs.update(job.id, { status: 'failed', error: e?.message || 'Automation failed', code: e?.code || '' });
              if (reservationId) {
                const { releaseReservation } = await import('../services/credit/creditLedger.js');
                try {
                  releaseReservation(reservationId, { reason: e?.message || 'ultra_failed' });
                } catch {
                  /* ignore */
                }
              }
            });

          return res.json({
            ok: true,
            mode: 'ultra_profile',
            jobId: job.id,
            credit: req.creditReservation
              ? { reservationId: req.creditReservation.reservationId, credits: req.creditReservation.credits }
              : null,
          });
        }
      }

      const apiKey = getApiKey(req);
      const { model = 'veo-3.1-generate-preview', aspectRatio, resolution, durationSeconds, personGeneration, ...rest } =
        req.body || {};
      const effectiveResolution =
        String(model || '').toLowerCase().includes('lite') && String(resolution || '').toLowerCase() === '4k'
          ? '1080p'
          : resolution;
      const instance = buildVeoInstance(rest);
      const parameters = {};
      if (aspectRatio) parameters.aspectRatio = aspectRatio;
      if (effectiveResolution) parameters.resolution = effectiveResolution;
      const clampedDuration = clampVeoDurationSeconds(durationSeconds, {
        resolution: effectiveResolution,
        hasImage: Boolean(instance?.image),
        hasRefs: Boolean(instance?.referenceImages?.length),
      });
      if (clampedDuration !== undefined) parameters.durationSeconds = clampedDuration;
      if (personGeneration) parameters.personGeneration = personGeneration;
      const proxyUrl = getEffectiveProxyUrlFromReq(req);
      const operationName = await veoPredictLongRunning(apiKey, model, instance, parameters, { proxyUrl });
      endCreditJobSuccess(req, operationName);
      res.json({
        ok: true,
        mode: 'api_key',
        operationName,
        credit: req.creditReservation
          ? { reservationId: req.creditReservation.reservationId, credits: req.creditReservation.credits }
          : null,
      });
    } catch (e) {
      if (creditStarted) endCreditJobFail(req, e?.message || 'failed');
      const status = e?.status || 500;
      res.status(status).json({ error: e.message || 'Tạo video thất bại.', code: e?.code });
    }
  });

  // GET /api/video/job/:id
  r.get('/job/:id', (req, res) => {
    const uid = req?.user?.id;
    if (!uid) return res.status(401).json({ error: 'Chưa đăng nhập.' });
    const id = String(req.params?.id || '').trim();
    const job = ultraJobs.get(id);
    if (!job || job.userId !== uid) return res.status(404).json({ error: 'Không tìm thấy job.' });
    res.json({
      ok: true,
      job: {
        id: job.id,
        status: job.status,
        error: job.error || '',
        code: job.code || '',
        downloadUrl: job.filePath ? `/api/video/job/${job.id}/download` : '',
      },
    });
  });

  // GET /api/video/job/:id/download
  r.get('/job/:id/download', (req, res) => {
    const uid = req?.user?.id;
    if (!uid) return res.status(401).json({ error: 'Chưa đăng nhập.' });
    const id = String(req.params?.id || '').trim();
    const job = ultraJobs.get(id);
    if (!job || job.userId !== uid) return res.status(404).json({ error: 'Không tìm thấy job.' });
    if (job.status !== 'completed' || !job.filePath) return res.status(400).json({ error: 'Chưa có file để tải.' });
    if (!fs.existsSync(job.filePath)) return res.status(404).json({ error: 'File không tồn tại.' });
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', 'attachment; filename="ultra-veo.mp4"');
    fs.createReadStream(job.filePath).pipe(res);
  });

  return r;
}

