import { randomUUID } from 'crypto';
import { reserveCredits, finalizeReservation, releaseReservation } from './creditLedger.js';
import { resolvePriceCode } from './creditPricing.js';

/**
 * Resolve video price code from request body (never trust client credits amount).
 */
export function resolveVideoPriceCode(body = {}) {
  const model = String(body.model || body.veoModel || '').toLowerCase();
  const res = String(body.resolution || body.quality || '1080p').toLowerCase();
  if (model.includes('lite')) {
    return res.includes('1080') ? 'veo_lite_1080' : 'veo_lite_720';
  }
  if (model.includes('standard') || model.includes('quality')) {
    if (res.includes('4k') || res.includes('2160')) return 'veo_std_4k';
    return res.includes('720') ? 'veo_std_720' : 'veo_std_1080';
  }
  if (res.includes('4k') || res.includes('2160')) return 'veo_fast_4k';
  if (res.includes('720')) return 'veo_fast_720';
  return 'veo_fast_1080';
}

/**
 * Reserve credits for an AI job. Attaches req.creditReservation.
 */
export function beginCreditJob(
  req,
  { priceCode, provider, model, units = 1, cacheHit = false, creditsOverride, meta } = {},
) {
  const code = resolvePriceCode(priceCode || 'text_generation');
  const idem =
    (typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()) ||
    (typeof req.get === 'function' && req.get('idempotency-key')) ||
    `auto_${req.user.id}_${code}_${randomUUID()}`;

  const reserved = reserveCredits({
    userId: req.user.id,
    idempotencyKey: idem,
    priceCode: code,
    provider,
    model,
    units,
    cacheHit,
    creditsOverride,
    meta: { path: req.path, ...(meta || {}) },
  });
  req.creditReservation = reserved;
  return reserved;
}

export function endCreditJobSuccess(req, requestId, extra = {}) {
  const id = req.creditReservation?.reservationId;
  if (!id) return null;
  return finalizeReservation(id, {
    requestId,
    actualProviderCostVnd: extra.actualProviderCostVnd,
    finalCredits: extra.finalCredits,
  });
}

export function endCreditJobFail(req, reason) {
  const id = req.creditReservation?.reservationId;
  if (!id) return null;
  try {
    return releaseReservation(id, { reason: reason || 'failed' });
  } catch {
    return null;
  }
}
