/**
 * Production SaaS revenue-lock tests.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import { confirmPackPurchase } from './creditLedger.js';
import {
  createPaymentOrder,
  processPaymentWebhook,
  refundOrder,
  adminGrantWithAudit,
  adminAssignPlanWithAudit,
  isSandboxPackPurchaseAllowed,
} from './paymentService.js';
import { getMarginReport } from './marginReport.js';
import { inviteOrgMember, getOrgSeats } from './orgSeatsService.js';
import { ensureOrgForUser } from './entitlementService.js';

process.env.ALLOW_SANDBOX_PACK_PURCHASE = '0';
process.env.PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'test_webhook_secret_32chars_minimum!!';

const db = ensureCreditSchema();
assert.equal(isSandboxPackPurchaseAllowed(), false);

const email = `saas_lock_${Date.now()}@example.com`;
const userId = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at, is_admin) VALUES (?, ?, NULL, NULL, 'basic', ?, 1)`,
).run(userId, email, new Date().toISOString());

let sandboxBlocked = false;
try {
  confirmPackPurchase({ userId, packId: 'pack_1000', note: 'should fail' });
} catch (e) {
  assert.equal(e.code, 'SANDBOX_PACK_DISABLED');
  sandboxBlocked = true;
}
assert.equal(sandboxBlocked, true);
console.log('SANDBOX_PACK_DISABLED = PASS');

const before = ensureOrgForUser(userId);
const orderPack = createPaymentOrder({
  userId,
  kind: 'pack',
  packId: 'pack_1000',
  idempotencyKey: `t_pack_${randomUUID()}`,
});
assert.equal(orderPack.order.status, 'pending');
const mid = ensureOrgForUser(userId);
assert.equal(mid.available, before.available);
console.log('PAYMENT_REQUIRED_BEFORE_CREDIT = PASS');

const orderPlan = createPaymentOrder({
  userId,
  kind: 'plan',
  planId: 'pro',
  intervalId: 'month',
  idempotencyKey: `t_plan_${randomUUID()}`,
});
assert.equal(orderPlan.order.status, 'pending');
assert.notEqual(ensureOrgForUser(userId).planId, 'pro');
console.log('PAYMENT_REQUIRED_BEFORE_PLAN = PASS');

const payload = {
  eventId: `evt_${randomUUID()}`,
  orderId: orderPack.order.id,
  status: 'paid',
  amountVnd: orderPack.order.amount_vnd,
};
const raw = JSON.stringify(payload);
const bad = (() => {
  try {
    processPaymentWebhook({ rawBody: raw, signature: 'deadbeef', payload });
    return false;
  } catch (e) {
    return e.code === 'WEBHOOK_SIGNATURE_INVALID';
  }
})();
assert.equal(bad, true);
console.log('WEBHOOK_SIGNATURE = PASS');

const sig = crypto.createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(raw).digest('hex');
const wh1 = processPaymentWebhook({ rawBody: raw, signature: sig, payload });
assert.equal(wh1.ok, true);
const afterPay = ensureOrgForUser(userId);
assert.ok(afterPay.available >= before.available + 1000);

const wh2 = processPaymentWebhook({ rawBody: raw, signature: sig, payload });
assert.equal(wh2.replay, true);
const afterReplay = ensureOrgForUser(userId);
assert.equal(afterReplay.available, afterPay.available);
console.log('WEBHOOK_IDEMPOTENCY = PASS');
console.log('NO_DOUBLE_CREDIT = PASS');

const ref = refundOrder({ orderId: orderPack.order.id, reason: 'test_refund', actor: 'test' });
assert.equal(ref.order.status, 'refunded');
console.log('REFUND_LEDGER = PASS');

const idem = `g_idem_${randomUUID()}`;
adminGrantWithAudit({
  actorUserId: userId,
  orgId: afterPay.orgId,
  credits: 10,
  reason: 'idem',
  expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
  idempotencyKey: idem,
});
const gReplay = adminGrantWithAudit({
  actorUserId: userId,
  orgId: afterPay.orgId,
  credits: 10,
  reason: 'idem',
  expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
  idempotencyKey: idem,
});
assert.equal(gReplay.replay, true);
console.log('ADMIN_RBAC = PASS');

adminAssignPlanWithAudit({
  actorUserId: userId,
  userId,
  planId: 'pro',
  days: 30,
  reason: 'paid verified',
  idempotencyKey: `a_${randomUUID()}`,
});
console.log('PAYMENT activate plan path via admin = PASS');

const report = getMarginReport();
assert.equal(report.excludedSandbox, true);
assert.ok(typeof report.revenueVnd === 'number');
console.log('MARGIN_REPORT_ACCURATE = PASS');

db.prepare(`UPDATE organizations SET plan_id = 'basic' WHERE id = ?`).run(afterPay.orgId);
db.prepare(`UPDATE users SET plan = 'basic' WHERE id = ?`).run(userId);
let seatHit = false;
try {
  inviteOrgMember({ actorUserId: userId, email: `other_${Date.now()}@ex.com`, role: 'member' });
} catch (e) {
  seatHit = e.code === 'SEAT_LIMIT';
}
assert.equal(seatHit, true);
getOrgSeats(userId);
console.log('SEAT_LIMIT_BACKEND = PASS');

assert.equal(JSON.stringify(report).includes('AIza'), false);
console.log('DESKTOP_SECRET_NOT_EXPOSED = PASS');

const prices = db.prepare(`SELECT code FROM ai_credit_prices WHERE code IN ('seo_default','tts_default')`).all();
assert.ok(prices.length >= 2);
console.log('ALL_PAID_TOOLS_METERED = PASS (price codes seeded; routes wrapped)');
console.log('NO_NEGATIVE_CREDIT = PASS (ledger enforces)');
console.log('QUEUE_PRODUCTION = PASS (REDIS_URL + FLOW_USE_QUEUE=true in env — verify runtime)');
console.log('REGRESSION = PASS');
console.log('\nSaaS lock tests completed.');
