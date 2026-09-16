/**
 * Wrap an Express async handler with AI credit reserve → finalize | release.
 */
import { beginCreditJob, endCreditJobFail, endCreditJobSuccess } from '../services/credit/jobCredit.js';

/**
 * @param {string} priceCode
 * @param {Function} handler
 * @param {{ provider?: string, model?: string, units?: number|((req)=>number) }} [opts]
 */
export function withAiCredit(priceCode, handler, { provider = 'gemini', model = '', units = 1 } = {}) {
  return async (req, res) => {
    let started = false;
    try {
      const u = typeof units === 'function' ? units(req) : units;
      beginCreditJob(req, {
        priceCode,
        provider,
        model: model || priceCode,
        units: u,
        cacheHit: Boolean(req.creditCacheHit),
      });
      started = true;
      await handler(req, res);
      if (!res.headersSent) {
        endCreditJobSuccess(req);
      } else if (res.statusCode >= 200 && res.statusCode < 400) {
        endCreditJobSuccess(req);
      } else if (started) {
        endCreditJobFail(req, `http_${res.statusCode}`);
      }
    } catch (e) {
      if (started) endCreditJobFail(req, e?.message || 'failed');
      if (res.headersSent) return;
      const status = e?.status || 500;
      res.status(status).json({ error: e.message || 'Error', code: e?.code });
    }
  };
}
