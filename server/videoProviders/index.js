/**
 * AutoMedia Multi-Provider Video Foundation
 *
 * Public surface for videoProviders/. Default path remains Veo/Gemini/BYOK.
 * Wan is opt-in (WAN_SELFHOST_ENABLED) and isolated from production Veo flow.
 */

import { Router } from 'express';
import * as providerRouter from './providerRouter.js';
import * as veo from './veo.js';
import * as wan from './wan.js';

export {
  listProviders,
  getProvider,
  normalizeProviderId,
  resolveProviderId,
  isWanJobId,
  generateVideo,
  getStatus,
  cancelJob,
  healthCheck,
} from './providerRouter.js';

export { veo, wan, providerRouter };

/**
 * Express router: GET /api/video-providers , /health , /:id/health
 * Additive — does not replace /api/veo.
 */
export function createVideoProvidersRouter() {
  const r = Router();

  r.get('/', (_req, res) => {
    res.json({
      ok: true,
      foundation: 'automedia-multiprovider-v1',
      defaultProvider: providerRouter.normalizeProviderId(process.env.VIDEO_PROVIDER_DEFAULT) || 'veo',
      providers: providerRouter.listProviders(),
    });
  });

  r.get('/health', async (_req, res) => {
    try {
      const data = await providerRouter.healthCheck();
      res.json({ ok: true, ...data });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message || 'health_failed' });
    }
  });

  r.get('/:id/health', async (req, res) => {
    try {
      const data = await providerRouter.healthCheck(req.params.id);
      const status = data?.ok === false && data?.detail === 'unknown_provider' ? 404 : 200;
      res.status(status).json(data);
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message || 'health_failed' });
    }
  });

  return r;
}

export default {
  createVideoProvidersRouter,
  ...providerRouter,
  veo,
  wan,
};
