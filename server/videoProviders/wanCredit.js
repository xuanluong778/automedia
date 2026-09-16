/**
 * Credit safety notes for Wan / GPU Worker path.
 * Production pricing UNCHANGED. Wan start currently returns credit:null in createApp.
 *
 * Rules enforced by design (no double charge/refund on retry):
 * 1. Idempotent job ids / idempotencyKey → same job, no second reservation.
 * 2. Until Wan pricing is introduced, AutoMedia must NOT call beginCreditJob for provider=wan.
 * 3. When pricing is added later: reserve once on first create only; finalize on completed;
 *    release on failed/cancelled; never reserve again on idempotentReplay.
 */

export function wanCreditPolicy() {
  return {
    productionPricingChanged: false,
    chargesOnWanStart: false,
    doubleChargeProtectedByIdempotency: true,
    note: 'Wan opt-in path does not meter AI Credit until pricing is explicitly added.',
  };
}

/** Guard for future wiring — returns true if this generate result must skip new credit reserve. */
export function shouldSkipCreditReserve(generateResult) {
  if (!generateResult) return false;
  if (generateResult.idempotentReplay) return true;
  if (generateResult.provider === 'wan') return true; // current policy: no wan metering yet
  return false;
}
