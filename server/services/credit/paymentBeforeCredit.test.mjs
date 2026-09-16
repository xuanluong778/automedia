/**
 * PAYMENT_BEFORE_CREDIT gate tests (production schema; no live provider calls).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import { assignPlan, adminGrantCredits, reserveCredits, releaseReservation } from './creditLedger.js';
import {
  ensureOrgForUser,
  assertCanStartJob,
  getSubscriptionStatus,
  startTrial,
  setConfig,
} from './entitlementService.js';
import { adminGrantWithAudit } from './paymentService.js';

const db = ensureCreditSchema();
setConfig('rate_limit_per_min', '5000');
db.prepare('DELETE FROM credit_rate_buckets').run();

function makeUser(emailPrefix = 'pbc') {
  const userId = newId('usr');
  const email = `${emailPrefix}_${Date.now()}_${randomUUID().slice(0, 6)}@example.com`;
  db.prepare(
    `INSERT INTO users (id, email, password_hash, google_id, plan, created_at) VALUES (?, ?, NULL, NULL, 'free', ?)`,
  ).run(userId, email, new Date().toISOString());
  return userId;
}

// --- NO_PAYMENT_NO_PAID_CREDIT ---
{
  const userId = makeUser('nopay');
  const ent = ensureOrgForUser(userId);
  assert.equal(ent.planId, 'basic');
  assert.equal(ent.org.plan_expires_at, null);
  assert.equal(ent.wallet.balance, 0);
  assert.equal(ent.subscription.status, 'free');
  assert.equal(ent.subscription.canRefillMonthly, false);
  let blocked = false;
  try {
    assertCanStartJob({ userId, priceCode: 'text_generation' });
  } catch (e) {
    assert.equal(e.code, 'INSUFFICIENT_CREDIT');
    blocked = true;
  }
  assert.equal(blocked, true);
  console.log('NO_PAYMENT_NO_PAID_CREDIT = PASS');
}

// --- NULL_EXPIRY_NOT_UNLIMITED ---
{
  const userId = makeUser('nullexp');
  const ent = ensureOrgForUser(userId);
  db.prepare(`UPDATE organizations SET plan_id = 'pro', plan_expires_at = NULL WHERE id = ?`).run(ent.orgId);
  db.prepare(`UPDATE users SET plan = 'pro' WHERE id = ?`).run(userId);
  db.prepare(`UPDATE credit_wallets SET balance = 5000 WHERE org_id = ?`).run(ent.orgId);
  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(ent.orgId);
  const sub = getSubscriptionStatus(org, { id: 'pro', monthly_credit: 1800 });
  assert.equal(sub.active, false);
  assert.equal(sub.reason, 'null_expiry_not_unlimited');
  let blocked = false;
  try {
    assertCanStartJob({ userId, priceCode: 'text_generation' });
  } catch (e) {
    assert.equal(e.code, 'PLAN_INACTIVE');
    blocked = true;
  }
  assert.equal(blocked, true);
  console.log('NULL_EXPIRY_NOT_UNLIMITED = PASS');
}

// --- EXPIRED_PLAN_BLOCKED ---
{
  const userId = makeUser('expired');
  const ent = ensureOrgForUser(userId);
  const past = new Date(Date.now() - 86400_000).toISOString();
  db.prepare(`UPDATE organizations SET plan_id = 'pro', plan_expires_at = ? WHERE id = ?`).run(past, ent.orgId);
  db.prepare(`UPDATE credit_wallets SET balance = 5000 WHERE org_id = ?`).run(ent.orgId);
  let blocked = false;
  try {
    assertCanStartJob({ userId, priceCode: 'text_generation' });
  } catch (e) {
    assert.equal(e.code, 'PLAN_EXPIRED');
    blocked = true;
  }
  assert.equal(blocked, true);
  console.log('EXPIRED_PLAN_BLOCKED = PASS');
}

// --- VALID_ADMIN_GRANT ---
{
  const userId = makeUser('admingrant');
  const actor = makeUser('adminactor');
  db.prepare(`UPDATE users SET is_admin = 1 WHERE id = ?`).run(actor);
  const ent = ensureOrgForUser(userId);
  const exp = new Date(Date.now() + 7 * 86400_000).toISOString();
  const idem = `agr_${randomUUID()}`;
  const g1 = adminGrantWithAudit({
    actorUserId: actor,
    orgId: ent.orgId,
    credits: 100,
    reason: 'test grant with expiry',
    expiresAt: exp,
    idempotencyKey: idem,
  });
  assert.equal(g1.ok, true);
  assert.equal(g1.replay, false);
  const g2 = adminGrantWithAudit({
    actorUserId: actor,
    orgId: ent.orgId,
    credits: 100,
    reason: 'test grant with expiry',
    expiresAt: exp,
    idempotencyKey: idem,
  });
  assert.equal(g2.replay, true);
  const after = ensureOrgForUser(userId);
  assert.equal(after.wallet.balance, 100);
  const row = db.prepare('SELECT * FROM credit_admin_grants WHERE idempotency_key = ?').get(idem);
  assert.ok(row);
  assert.equal(row.expires_at, exp);
  assert.ok(row.actor_user_id);
  assert.ok(row.reason);
  let fail = false;
  try {
    adminGrantCredits(ent.orgId, 10, 'x', actor, { expiresAt: null, idempotencyKey: `x_${randomUUID()}` });
  } catch (e) {
    assert.equal(e.code, 'EXPIRY_REQUIRED');
    fail = true;
  }
  assert.equal(fail, true);
  console.log('VALID_ADMIN_GRANT = PASS');
}

// --- MONTHLY_REFILL_ACTIVE_ONLY ---
{
  const userId = makeUser('refill');
  const ent = ensureOrgForUser(userId);
  db.prepare(`UPDATE credit_wallets SET month_key = '2020-01', balance = 0 WHERE org_id = ?`).run(ent.orgId);
  const free = ensureOrgForUser(userId);
  assert.equal(free.wallet.balance, 0);
  assert.equal(free.subscription.canRefillMonthly, false);

  const inactiveUser = makeUser('refill_off');
  const ie = ensureOrgForUser(inactiveUser);
  db.prepare(`UPDATE organizations SET plan_id = 'pro', plan_expires_at = NULL WHERE id = ?`).run(ie.orgId);
  db.prepare(`UPDATE credit_wallets SET month_key = '2020-01', balance = 10 WHERE org_id = ?`).run(ie.orgId);
  const afterInactive = ensureOrgForUser(inactiveUser);
  assert.equal(afterInactive.wallet.balance, 10);
  assert.equal(afterInactive.subscription.active, false);

  const activeUser = makeUser('refill_on');
  assignPlan({ userId: activeUser, planId: 'pro', days: 90 });
  const ae = ensureOrgForUser(activeUser);
  const before = ae.wallet.balance;
  db.prepare(`DELETE FROM credit_monthly_refills WHERE org_id = ?`).run(ae.orgId);
  db.prepare(`UPDATE credit_wallets SET month_key = '2024-01' WHERE org_id = ?`).run(ae.orgId);
  const refilled = ensureOrgForUser(activeUser);
  assert.ok(refilled.wallet.balance >= before + 1800);
  const bal2 = ensureOrgForUser(activeUser).wallet.balance;
  assert.equal(bal2, refilled.wallet.balance);
  console.log('MONTHLY_REFILL_ACTIVE_ONLY = PASS');
}

// --- PAYMENT_BEFORE_CREDIT ---
{
  const userId = makeUser('paid');
  const before = ensureOrgForUser(userId);
  assert.equal(before.wallet.balance, 0);
  assignPlan({ userId, planId: 'basic', days: 30, grantSource: 'payment' });
  const after = ensureOrgForUser(userId);
  assert.ok(after.org.plan_expires_at);
  assert.equal(after.subscription.active, true);
  assert.equal(after.wallet.balance, 800);
  console.log('PAYMENT_BEFORE_CREDIT = PASS');
}

// --- REGRESSION ---
{
  const userId = makeUser('regress');
  assignPlan({ userId, planId: 'pro', days: 30 });
  const r = reserveCredits({
    userId,
    idempotencyKey: `reg_${randomUUID()}`,
    priceCode: 'text_generation',
  });
  assert.ok(r.credits >= 1);
  releaseReservation(r.reservationId, { reason: 'regression' });

  const tUser = makeUser('trial');
  const trial = startTrial({ userId: tUser, days: 7, credits: 50, idempotencyKey: `trial_${randomUUID()}` });
  assert.equal(trial.planId, 'trial');
  assert.ok(trial.expires);
  const te = ensureOrgForUser(tUser);
  assert.equal(te.subscription.active, true);
  assert.ok(te.wallet.balance >= 50);
  console.log('REGRESSION = PASS');
}

console.log('\nAll PAYMENT_BEFORE_CREDIT tests passed.');
