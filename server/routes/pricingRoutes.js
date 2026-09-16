import { Router } from 'express';
import { getPublicPricingCatalog } from '../services/credit/pricingCatalog.js';

/** Public SaaS pricing — no auth; no secrets. */
export function createPricingRouter() {
  const r = Router();
  r.get('/', (_req, res) => {
    try {
      res.json(getPublicPricingCatalog());
    } catch (e) {
      res.status(500).json({ ok: false, error: e?.message || 'Pricing error' });
    }
  });
  return r;
}
