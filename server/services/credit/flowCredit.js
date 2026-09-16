/**
 * Per-stage Flow metering helpers (Veo / image / text) — idempotent by job+stage+key.
 */
import { reserveCredits, finalizeReservation, releaseReservation } from './creditLedger.js';
import { resolveVideoPriceCode } from './jobCredit.js';

export async function meterFlowStep(job, { stage, key, priceCode, provider, model, units = 1 }) {
  const userId = job?.options?.userId;
  if (!userId) return null;
  const idem = `flow_${job.id}_${stage}_${key}`;
  try {
    const reserved = reserveCredits({
      userId,
      idempotencyKey: idem,
      priceCode,
      provider,
      model,
      units,
      requestId: job.id,
      meta: { flowJobId: job.id, stage, key },
    });
    return reserved;
  } catch (e) {
    const err = new Error(e.message || 'Flow credit reserve failed');
    err.status = e.status || 402;
    err.code = e.code || 'FLOW_CREDIT';
    throw err;
  }
}

export function finalizeFlowStep(reservation, requestId) {
  if (!reservation?.reservationId || reservation.replay && reservation.status === 'finalized') return;
  if (!reservation.reservationId) return;
  try {
    finalizeReservation(reservation.reservationId, { requestId });
  } catch (e) {
    console.warn('[flow] finalize step', e?.message || e);
  }
}

export function releaseFlowStep(reservation, reason) {
  if (!reservation?.reservationId) return;
  try {
    releaseReservation(reservation.reservationId, { reason: reason || 'flow_step_failed' });
  } catch (e) {
    console.warn('[flow] release step', e?.message || e);
  }
}

export function flowVeoPriceCode(job) {
  return resolveVideoPriceCode({
    model: job?.options?.veoModel,
    resolution: job?.options?.resolution || '1080p',
  });
}
