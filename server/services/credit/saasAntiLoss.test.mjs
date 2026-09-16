/**
 * SaaS anti-loss credit suite — required PASS labels from product audit.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId, PRICE_SEED } from './creditDb.js';
import {
  reserveCredits,
  finalizeReservation,
  releaseReservation,
  getCreditSummary,
  assignPlan,
} from './creditLedger.js';
import { ensureOrgForUser, setConfig } from './entitlementService.js';
import {
  quotePriceCode,
  quoteForUser,
  computeCreditsFromCost,
  resolvePriceCode,
  getSystemBufferPct,
  getSystemCreditRate,
} from './creditPricing.js';
import { getMarginReport } from './marginReport.js';
import { meterFlowStep, finalizeFlowStep, releaseFlowStep, flowVeoPriceCode } from './flowCredit.js';

const db = ensureCreditSchema();
const email = `anti_loss_${Date.now()}@example.com`;
const userId = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at) VALUES (?, ?, NULL, NULL, 'free', ?)`,
).run(userId, email, new Date().toISOString());
ensureOrgForUser(userId);
assignPlan({ userId, planId: 'pro', days: 30 });
setConfig('rate_limit_per_min', '5000');
db.prepare('DELETE FROM credit_rate_buckets').run();

// --- MARGIN_PROTECTED: 1 credit ≈ 100đ, buffer 15% ---
assert.equal(getSystemCreditRate(), 100);
assert.equal(getSystemBufferPct(), 15);
const fromCost = computeCreditsFromCost({ unitCostVnd: 9000, units: 1, bufferPct: 15, creditRate: 100, minimumCredit: 50 });
assert.equal(fromCost, 104); // ceil(9000*1.15/100)=104
assert.ok(PRICE_SEED.some((p) => p.code === 'text_generation'));
assert.ok(PRICE_SEED.some((p) => p.code === 'tts'));
assert.ok(PRICE_SEED.some((p) => p.code === 'image_generation'));
assert.ok(PRICE_SEED.some((p) => p.code === 'video_analysis'));
assert.equal(resolvePriceCode('seo_default'), 'text_generation');
assert.equal(resolvePriceCode('tts_default'), 'tts');
assert.equal(resolvePriceCode('prompt_default'), 'text_generation');
assert.equal(resolvePriceCode('analysis_default'), 'video_analysis');
console.log('MARGIN_PROTECTED = PASS');

// --- TTS_CACHE_METERED / CACHE_HIT_FREE ---
const ttsMiss = reserveCredits({
  userId,
  idempotencyKey: `tts_miss_${randomUUID()}`,
  priceCode: 'tts',
  provider: 'vbee',
  model: 'tts',
  cacheHit: false,
});
assert.ok(ttsMiss.credits >= 1);
finalizeReservation(ttsMiss.reservationId);
console.log('TTS_CACHE_METERED = PASS');

const ttsHit = reserveCredits({
  userId,
  idempotencyKey: `tts_hit_${randomUUID()}`,
  priceCode: 'tts',
  provider: 'vbee',
  model: 'tts',
  cacheHit: true,
});
assert.equal(ttsHit.credits, 0);
assert.equal(ttsHit.cacheHit, true);
finalizeReservation(ttsHit.reservationId);
console.log('CACHE_HIT_FREE = PASS');

// --- SEO_IMAGE_METERED (image_generation ≠ seo_default) ---
const imgQ = quotePriceCode('image_generation');
const seoQ = quotePriceCode('text_generation');
assert.ok(imgQ.reservedCredits > seoQ.reservedCredits);
const imgR = reserveCredits({
  userId,
  idempotencyKey: `img_${randomUUID()}`,
  priceCode: 'image_generation',
  provider: 'openai',
  model: 'image',
});
assert.ok(imgR.credits >= 10);
assert.equal(imgR.credits, imgQ.reservedCredits);
finalizeReservation(imgR.reservationId);
console.log('SEO_IMAGE_METERED = PASS');

// --- GENERATE_REST_FULL_COST = 4× text cost (single quote with units=4) ---
const one = quotePriceCode('text_generation', { units: 1 });
const four = quotePriceCode('text_generation', { units: 4 });
assert.equal(four.units, 4);
assert.equal(four.estimatedCostVnd, one.estimatedCostVnd * 4);
assert.ok(four.reservedCredits > one.reservedCredits);
const expectedFour = computeCreditsFromCost({
  unitCostVnd: one.unitCostVnd,
  units: 4,
  bufferPct: four.bufferPct,
  creditRate: four.creditRate,
  minimumCredit: four.minimumCredit,
});
assert.equal(four.reservedCredits, expectedFour);
const restQuote = quoteForUser(userId, { tool: 'generate-rest' });
assert.equal(restQuote.breakdown.length, 1);
assert.equal(restQuote.breakdown[0].units, 4);
assert.equal(restQuote.reservedCredits, four.reservedCredits);
console.log('GENERATE_REST_FULL_COST = PASS');

// --- FLOW_PER_SCENE_METERED ---
const fakeJob = {
  id: `flow_${randomUUID().slice(0, 8)}`,
  options: { userId, veoModel: 'veo-fast', resolution: '720p' },
};
assert.equal(flowVeoPriceCode(fakeJob), 'veo_fast_720');
// Raise concurrency so multi-scene reserves can coexist (Agency-like)
const proRow = db.prepare(`SELECT max_concurrent FROM credit_plans WHERE id = 'pro'`).get();
db.prepare(`UPDATE credit_plans SET max_concurrent = 20 WHERE id = 'pro'`).run();
try {
const s1 = await meterFlowStep(fakeJob, {
  stage: 'prompt',
  key: 'enhance',
  priceCode: 'text_generation',
  provider: 'gemini',
  model: 'prompt',
});
const s2 = await meterFlowStep(fakeJob, {
  stage: 'veo',
  key: 'scene_1',
  priceCode: flowVeoPriceCode(fakeJob),
  provider: 'gemini',
  model: 'veo',
});
const s3 = await meterFlowStep(fakeJob, {
  stage: 'veo',
  key: 'scene_2',
  priceCode: flowVeoPriceCode(fakeJob),
  provider: 'gemini',
  model: 'veo',
});
assert.ok(s1.credits >= 1);
assert.ok(s2.credits > s1.credits);
assert.ok(s3.credits === s2.credits);
assert.notEqual(s2.reservationId, s3.reservationId);
finalizeFlowStep(s1, fakeJob.id);
finalizeFlowStep(s2, fakeJob.id);
finalizeFlowStep(s3, fakeJob.id);
} finally {
  db.prepare(`UPDATE credit_plans SET max_concurrent = ? WHERE id = 'pro'`).run(proRow?.max_concurrent ?? 2);
}
console.log('FLOW_PER_SCENE_METERED = PASS');

// --- NO_DOUBLE_CHARGE ---
const idem = `dbl_${randomUUID()}`;
const a = reserveCredits({ userId, idempotencyKey: idem, priceCode: 'text_generation' });
const b = reserveCredits({ userId, idempotencyKey: idem, priceCode: 'text_generation' });
assert.equal(b.replay, true);
assert.equal(a.reservationId, b.reservationId);
finalizeReservation(a.reservationId);
console.log('NO_DOUBLE_CHARGE = PASS');

// --- FAILED_JOB_RELEASE ---
const failR = reserveCredits({
  userId,
  idempotencyKey: `fail_${randomUUID()}`,
  priceCode: 'image_generation',
});
const before = ensureOrgForUser(userId);
releaseReservation(failR.reservationId, { reason: 'no_output' });
const after = ensureOrgForUser(userId);
assert.equal(after.wallet.reserved, before.wallet.reserved - failR.credits);
assert.equal(after.wallet.balance, before.wallet.balance);
console.log('FAILED_JOB_RELEASE = PASS');

// --- BYOK_ZERO_SYSTEM_CREDIT ---
const byokEmail = `byok_${Date.now()}@example.com`;
const byokUser = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at) VALUES (?, ?, NULL, NULL, 'free', ?)`,
).run(byokUser, byokEmail, new Date().toISOString());
const byokEnt = ensureOrgForUser(byokUser);
assignPlan({ userId: byokUser, planId: 'pro_byok', days: 30 });
db.prepare(`UPDATE organizations SET byok_enabled = 1 WHERE id = ?`).run(byokEnt.orgId);
db.prepare(
  `INSERT OR REPLACE INTO user_api_keys (user_id, updated_at, use_byok, gemini_ct) VALUES (?, ?, 1, 'dummy')`,
).run(byokUser, new Date().toISOString());
const byokR = reserveCredits({
  userId: byokUser,
  idempotencyKey: `byok_${randomUUID()}`,
  priceCode: 'veo_fast_720',
  provider: 'gemini',
  model: 'veo',
});
assert.equal(byokR.credits, 0);
assert.equal(byokR.skipCharge, true);
finalizeReservation(byokR.reservationId);
console.log('BYOK_ZERO_SYSTEM_CREDIT = PASS');

// --- ALL_PAID_TOOLS_METERED (canonical codes exist + quote works) ---
for (const code of ['text_generation', 'tts', 'image_generation', 'video_analysis', 'veo_fast_1080']) {
  const q = quotePriceCode(code);
  assert.ok(q.reservedCredits > 0, code);
}
const summary = getCreditSummary(userId);
assert.ok(typeof summary.available === 'number');
console.log('ALL_PAID_TOOLS_METERED = PASS');

const report = getMarginReport();
assert.ok(Array.isArray(report.topExpensiveTools));
assert.ok(Array.isArray(report.underMeterAlerts));
assert.ok(typeof report.grossMarginVnd === 'number');
assert.ok(Array.isArray(report.costPerUser));
assert.ok(Array.isArray(report.costPerOrg));
console.log('ADMIN_MARGIN_REPORT = PASS');

console.log('\nAll anti-loss credit checks passed.');
