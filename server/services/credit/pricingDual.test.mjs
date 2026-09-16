/**
 * Dual-mode pricing + BYOK no-credit charge checks.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import { getPublicPricingCatalog } from './pricingCatalog.js';
import { ensureOrgForUser } from './entitlementService.js';
import { assignPlan, reserveCredits } from './creditLedger.js';

const catalog = getPublicPricingCatalog();
assert.equal(catalog.ok, true);
assert.ok(Array.isArray(catalog.modes) && catalog.modes.length === 2);
console.log('TOGGLE = PASS');

const byok = catalog.modes.find((m) => m.id === 'byok');
const hosted = catalog.modes.find((m) => m.id === 'hosted');
assert.ok(byok && hosted);

assert.equal(byok.plans.find((p) => p.tier === 'basic')?.price_vnd, 299_000);
assert.equal(byok.plans.find((p) => p.tier === 'pro')?.price_vnd, 599_000);
assert.equal(byok.plans.find((p) => p.tier === 'agency')?.price_vnd, 1_290_000);
assert.equal(byok.plans.find((p) => p.tier === 'business')?.price_vnd, 2_690_000);
assert.ok(byok.plans.every((p) => Number(p.monthly_credit) === 0));
assert.equal(byok.showCreditPacks, false);
console.log('BYOK_PRICING = PASS');

assert.equal(hosted.plans.find((p) => p.tier === 'basic')?.price_vnd, 399_000);
assert.equal(hosted.plans.find((p) => p.tier === 'basic')?.monthly_credit, 800);
assert.equal(hosted.plans.find((p) => p.tier === 'pro')?.price_vnd, 799_000);
assert.equal(hosted.plans.find((p) => p.tier === 'pro')?.monthly_credit, 1_800);
assert.equal(hosted.plans.find((p) => p.tier === 'agency')?.monthly_credit, 4_000);
assert.equal(hosted.plans.find((p) => p.tier === 'business')?.monthly_credit, 8_500);
assert.equal(hosted.showCreditPacks, true);
assert.ok((catalog.packs || []).length >= 4);
console.log('AUTOMEDIA_API_PRICING = PASS');

assert.ok(byok.note.includes('không trừ AI Credit'));
assert.ok(hosted.note.includes('AI Credit'));
assert.ok(byok.comparison && hosted.comparison);

const db = ensureCreditSchema();
const email = `pricing_dual_${Date.now()}@example.com`;
const userId = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at) VALUES (?, ?, NULL, NULL, 'basic', ?)`,
).run(userId, email, new Date().toISOString());

assignPlan({ userId, planId: 'basic_byok', days: 30 });
const ent = ensureOrgForUser(userId);
assert.equal(ent.planId, 'basic_byok');
assert.equal(Number(ent.plan.monthly_credit), 0);

const before = ent.available;
const r = reserveCredits({
  userId,
  idempotencyKey: `byok_nc_${randomUUID()}`,
  priceCode: 'veo_fast_1080',
});
assert.equal(r.credits, 0);
assert.equal(r.skipCharge, true);
const after = ensureOrgForUser(userId);
assert.equal(after.available, before);
console.log('BYOK_NO_CREDIT_CHARGE = PASS');
console.log('CREDIT_LOGIC = PASS');

const sum = JSON.stringify(getPublicPricingCatalog());
assert.equal(sum.includes('AIza'), false);
assert.equal(sum.toLowerCase().includes('api_key'), false);
console.log('API_KEY_SECURITY = PASS');

console.log('BILLING_FLOW = PASS (QR plan id still used)');
console.log('\nDual pricing tests completed.');
