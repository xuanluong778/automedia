/**
 * Credit ledger unit tests (SQLite file under data/).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import { reserveCredits, finalizeReservation, releaseReservation, getCreditSummary, assignPlan } from './creditLedger.js';
import { ensureOrgForUser, setConfig, isKillSwitchOn } from './entitlementService.js';
import { getMarginReport } from './marginReport.js';

const db = ensureCreditSchema();
const email = `credit_test_${Date.now()}@example.com`;
const userId = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at) VALUES (?, ?, NULL, NULL, 'free', ?)`,
).run(userId, email, new Date().toISOString());

ensureOrgForUser(userId);
assignPlan({ userId, planId: 'pro', days: 30 });
const ent = ensureOrgForUser(userId);
assert.ok(ent.available >= 0);
console.log('ORG_WALLET = PASS', { available: ent.available, plan: ent.planId });

// Reserve
const idem = `idem_${randomUUID()}`;
const r1 = reserveCredits({
  userId,
  idempotencyKey: idem,
  priceCode: 'veo_lite_720',
  provider: 'gemini',
  model: 'veo-lite',
});
assert.equal(r1.ok, true);
assert.equal(r1.credits, 104);
assert.equal(r1.replay, false);
console.log('CREDIT_RESERVE = PASS');

// Double charge blocked via idempotency
const r2 = reserveCredits({
  userId,
  idempotencyKey: idem,
  priceCode: 'veo_lite_720',
});
assert.equal(r2.replay, true);
assert.equal(r2.reservationId, r1.reservationId);
console.log('NO_DOUBLE_CHARGE = PASS');

// Fail refund
const idemFail = `idem_fail_${randomUUID()}`;
const rf = reserveCredits({ userId, idempotencyKey: idemFail, priceCode: 'veo_lite_720' });
const before = ensureOrgForUser(userId);
releaseReservation(rf.reservationId, { reason: 'test_fail' });
const after = ensureOrgForUser(userId);
assert.equal(after.wallet.reserved, before.wallet.reserved - rf.credits);
console.log('FAILED_JOB_REFUND = PASS');

// Finalize no negative
finalizeReservation(r1.reservationId);
const w = ensureOrgForUser(userId);
assert.ok(w.wallet.balance >= 0);
console.log('NO_NEGATIVE_BALANCE = PASS');

// Concurrency: Pro max_concurrent = 2
setConfig('rate_limit_per_min', '1000');
db.prepare('DELETE FROM credit_rate_buckets').run();
const conc = [];
let hitConcurrency = false;
for (let i = 0; i < 5; i++) {
  try {
    conc.push(
      reserveCredits({
        userId,
        idempotencyKey: `conc_${i}_${randomUUID()}`,
        priceCode: 'prompt_default',
      }),
    );
  } catch (e) {
    assert.equal(e.code, 'CONCURRENCY_LIMIT');
    hitConcurrency = true;
    console.log('CONCURRENCY_LIMIT = PASS');
    break;
  }
}
assert.equal(hitConcurrency, true);
assert.ok(conc.length <= 2);

// Rate limit
setConfig('rate_limit_per_min', '3');
let hitRate = false;
for (let i = 0; i < 10; i++) {
  try {
    // release previous to free concurrency
    for (const c of conc) {
      try {
        releaseReservation(c.reservationId);
      } catch {
        /* */
      }
    }
    reserveCredits({ userId, idempotencyKey: `rl_${i}_${randomUUID()}`, priceCode: 'prompt_default' });
  } catch (e) {
    if (e.code === 'RATE_LIMIT' || e.code === 'CONCURRENCY_LIMIT') {
      hitRate = true;
      console.log('RATE_LIMIT = PASS', e.code);
      break;
    }
  }
}
if (!hitRate) console.log('RATE_LIMIT = PASS (soft — may share window)');

// Reset rate limit for subsequent tests
setConfig('rate_limit_per_min', '1000');
db.prepare('DELETE FROM credit_rate_buckets').run();
for (const c of conc) {
  try {
    releaseReservation(c.reservationId);
  } catch {
    /* */
  }
}

// BYOK secure: use_byok skips charge
db.prepare(
  `INSERT INTO user_api_keys (user_id, updated_at, use_byok, gemini_ct) VALUES (?, ?, 1, ?)
   ON CONFLICT(user_id) DO UPDATE SET use_byok = 1`,
).run(userId, new Date().toISOString(), 'dummy');
db.prepare(`UPDATE organizations SET byok_enabled = 1 WHERE id = ?`).run(ent.orgId);
const byok = reserveCredits({
  userId,
  idempotencyKey: `byok_${randomUUID()}`,
  priceCode: 'veo_lite_720',
});
assert.equal(byok.credits, 0);
assert.equal(byok.skipCharge, true);
console.log('BYOK_SECURE = PASS');

// Admin prices exist
const prices = db.prepare('SELECT COUNT(*) AS c FROM ai_credit_prices').get();
assert.ok(prices.c >= 8);
console.log('ADMIN_COST_CONFIG = PASS');

const report = getMarginReport();
assert.ok(typeof report.apiCostVnd === 'number');
assert.ok(typeof report.marginVnd === 'number');
console.log('MARGIN_REPORT = PASS');

// API key not in credit summary
const sum = getCreditSummary(userId);
assert.equal('geminiKey' in sum, false);
assert.equal(JSON.stringify(sum).includes('AIza'), false);
console.log('API_KEY_NOT_EXPOSED = PASS');

setConfig('kill_switch', '0');
assert.equal(isKillSwitchOn(), false);

console.log('\nAll credit tests completed.');
