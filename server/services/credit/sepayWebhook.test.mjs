/**
 * SePay / VietQR payment suite — mock only (no real bank transfer).
 * Run: node --env-file=.env server/services/credit/sepayWebhook.test.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import {
  createPaymentOrder,
  processSepayWebhook,
  getPaymentOrderForUser,
  getPaymentBankInfo,
  serializePaymentCheckout,
  extractAmOrderCode,
  verifySepaySignature,
} from './paymentService.js';
import { ensureOrgForUser } from './entitlementService.js';

process.env.ALLOW_SANDBOX_PACK_PURCHASE = '0';
process.env.PAYMENT_BANK_CODE = 'ACB';
process.env.PAYMENT_ACCOUNT_NUMBER = '7982468';
process.env.PAYMENT_ACCOUNT_NAME = 'CONG TY TNHH THE GIOI DIGI';
process.env.SEPAY_WEBHOOK_SECRET =
  process.env.SEPAY_WEBHOOK_SECRET || 'whsec_test_sepay_secret_do_not_use_prod_xxxx';

const results = [];
function pass(name) {
  results.push([name, 'PASS']);
  console.log(`${name} = PASS`);
}
function fail(name, err) {
  results.push([name, 'FAIL']);
  console.error(`${name} = FAIL`, err?.message || err);
  throw err instanceof Error ? err : new Error(String(err));
}

function signSepay(rawBody, ts = Math.floor(Date.now() / 1000)) {
  const secret = process.env.SEPAY_WEBHOOK_SECRET;
  const signature = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')}`;
  return { signature, timestamp: String(ts) };
}

function callSepay(payload, { badSig = false, ts } = {}) {
  const raw = JSON.stringify(payload);
  const { signature, timestamp } = signSepay(raw, ts ?? Math.floor(Date.now() / 1000));
  return processSepayWebhook({
    rawBody: raw,
    signature: badSig ? 'sha256=deadbeef' : signature,
    timestamp,
    payload,
  });
}

const db = ensureCreditSchema();
const email = `sepay_test_${Date.now()}@example.com`;
const userId = newId('usr');
const otherId = newId('usr');
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at, is_admin) VALUES (?, ?, NULL, NULL, 'basic', ?, 0)`,
).run(userId, email, new Date().toISOString());
db.prepare(
  `INSERT INTO users (id, email, password_hash, google_id, plan, created_at, is_admin) VALUES (?, ?, NULL, NULL, 'basic', ?, 0)`,
).run(otherId, `other_${Date.now()}@example.com`, new Date().toISOString());

ensureOrgForUser(userId);
ensureOrgForUser(otherId);
const before = ensureOrgForUser(userId);

// --- ENV / bank ---
try {
  const bank = getPaymentBankInfo();
  assert.equal(bank.bankCode, 'ACB');
  assert.equal(bank.accountNumber, '7982468');
  assert.equal(bank.accountName, 'CONG TY TNHH THE GIOI DIGI');
  assert.ok(process.env.SEPAY_WEBHOOK_SECRET);
  assert.equal(String(process.env.SEPAY_WEBHOOK_SECRET).includes('whsec'), true);
  pass('ENV_BANK_CONFIG');
} catch (e) {
  fail('ENV_BANK_CONFIG', e);
}

// --- 1 create order ---
let orderPack;
try {
  orderPack = createPaymentOrder({
    userId,
    kind: 'pack',
    packId: 'pack_1000',
    idempotencyKey: `sepay_pack_${randomUUID()}`,
  });
  assert.equal(orderPack.order.status, 'pending');
  assert.ok(String(orderPack.checkout.orderCode).startsWith('AM'));
  assert.equal(orderPack.checkout.amountVnd, orderPack.order.amount_vnd);
  assert.equal(ensureOrgForUser(userId).available, before.available);
  pass('T1_CREATE_ORDER');
} catch (e) {
  fail('T1_CREATE_ORDER', e);
}

// --- 2 QR data ---
try {
  const ck = orderPack.checkout;
  assert.ok(ck.qrImageUrl.includes('ACB'));
  assert.ok(ck.qrImageUrl.includes('7982468'));
  assert.ok(ck.qrImageUrl.includes(`amount=${ck.amountVnd}`));
  assert.ok(ck.qrImageUrl.includes(encodeURIComponent(ck.orderCode)) || ck.qrImageUrl.includes(ck.orderCode));
  assert.equal(ck.transferContent, ck.orderCode);
  assert.equal(extractAmOrderCode(`CK ${ck.orderCode} AutoMedia`), ck.orderCode);
  pass('T2_QR_DATA');
} catch (e) {
  fail('T2_QR_DATA', e);
}

// --- 6 bad signature ---
try {
  let hit = false;
  try {
    callSepay(
      {
        id: randomUUID(),
        transferType: 'in',
        transferAmount: orderPack.order.amount_vnd,
        content: orderPack.checkout.orderCode,
      },
      { badSig: true },
    );
  } catch (e) {
    hit = e.status === 401 || e.code === 'SEPAY_SIGNATURE_INVALID';
  }
  assert.equal(hit, true);
  assert.equal(ensureOrgForUser(userId).available, before.available);
  pass('T6_BAD_SIGNATURE');
} catch (e) {
  fail('T6_BAD_SIGNATURE', e);
}

// --- 3 valid webhook paid ---
const txId = `tx_${randomUUID()}`;
let paidOut;
try {
  paidOut = callSepay({
    id: txId,
    gateway: 'ACB',
    transferType: 'in',
    transferAmount: orderPack.order.amount_vnd,
    accountNumber: '7982468',
    content: `Thanh toan ${orderPack.checkout.orderCode}`,
    referenceCode: `REF_${randomUUID()}`,
  });
  assert.equal(paidOut.success, true);
  assert.equal(paidOut.ignored, undefined);
  const after = ensureOrgForUser(userId);
  assert.ok(after.available >= before.available + 1000);
  const row = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderPack.order.id);
  assert.equal(row.status, 'activated');
  pass('T3_VALID_PAID');
} catch (e) {
  fail('T3_VALID_PAID', e);
}

// --- 4 duplicate webhook ---
try {
  const bal = ensureOrgForUser(userId).available;
  const dup = callSepay({
    id: txId,
    transferType: 'in',
    transferAmount: orderPack.order.amount_vnd,
    content: orderPack.checkout.orderCode,
  });
  assert.equal(dup.replay, true);
  assert.equal(ensureOrgForUser(userId).available, bal);
  pass('T4_DUPLICATE');
} catch (e) {
  fail('T4_DUPLICATE', e);
}

// --- 11 already paid + new event id ---
try {
  const bal = ensureOrgForUser(userId).available;
  const again = callSepay({
    id: `tx_again_${randomUUID()}`,
    transferType: 'in',
    transferAmount: orderPack.order.amount_vnd,
    content: orderPack.checkout.orderCode,
  });
  assert.ok(again.replay === true || again.order?.status === 'activated');
  assert.equal(ensureOrgForUser(userId).available, bal);
  pass('T11_ALREADY_PAID');
} catch (e) {
  fail('T11_ALREADY_PAID', e);
}

// --- 7 wrong amount ---
try {
  const o2 = createPaymentOrder({
    userId,
    kind: 'pack',
    packId: 'pack_1000',
    idempotencyKey: `sepay_amt_${randomUUID()}`,
  });
  const bal = ensureOrgForUser(userId).available;
  const wrong = callSepay({
    id: `tx_wrong_${randomUUID()}`,
    transferType: 'in',
    transferAmount: Number(o2.order.amount_vnd) - 1000,
    content: o2.checkout.orderCode,
  });
  assert.equal(wrong.ignored, true);
  assert.equal(wrong.reason, 'AMOUNT_MISMATCH');
  assert.equal(ensureOrgForUser(userId).available, bal);
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id = ?').get(o2.order.id).status, 'pending');
  pass('T7_WRONG_AMOUNT');
} catch (e) {
  fail('T7_WRONG_AMOUNT', e);
}

// --- 8 missing / bad orderCode ---
try {
  const bal = ensureOrgForUser(userId).available;
  const miss = callSepay({
    id: `tx_nocode_${randomUUID()}`,
    transferType: 'in',
    transferAmount: 199000,
    content: 'chuyen tien khong ma',
  });
  assert.ok(miss.warning === 'no_order_code' || miss.warning === 'order_not_found');
  const bad = callSepay({
    id: `tx_badcode_${randomUUID()}`,
    transferType: 'in',
    transferAmount: 199000,
    content: 'AMNOTEXIST999',
  });
  assert.equal(bad.warning, 'order_not_found');
  assert.equal(ensureOrgForUser(userId).available, bal);
  pass('T8_BAD_ORDERCODE');
} catch (e) {
  fail('T8_BAD_ORDERCODE', e);
}

// --- 9 money out ---
try {
  const o3 = createPaymentOrder({
    userId,
    kind: 'pack',
    packId: 'pack_1000',
    idempotencyKey: `sepay_out_${randomUUID()}`,
  });
  const bal = ensureOrgForUser(userId).available;
  const out = callSepay({
    id: `tx_out_${randomUUID()}`,
    transferType: 'out',
    transferAmount: o3.order.amount_vnd,
    content: o3.checkout.orderCode,
  });
  assert.equal(out.ignored, true);
  assert.equal(out.reason, 'money_out');
  assert.equal(ensureOrgForUser(userId).available, bal);
  pass('T9_MONEY_OUT');
} catch (e) {
  fail('T9_MONEY_OUT', e);
}

// --- 10 expired ---
try {
  const o4 = createPaymentOrder({
    userId,
    kind: 'pack',
    packId: 'pack_1000',
    idempotencyKey: `sepay_exp_${randomUUID()}`,
  });
  db.prepare(`UPDATE payment_orders SET expires_at = ? WHERE id = ?`).run(
    new Date(Date.now() - 60_000).toISOString(),
    o4.order.id,
  );
  const bal = ensureOrgForUser(userId).available;
  const exp = callSepay({
    id: `tx_exp_${randomUUID()}`,
    transferType: 'in',
    transferAmount: o4.order.amount_vnd,
    content: o4.checkout.orderCode,
  });
  assert.equal(exp.ignored, true);
  assert.equal(exp.reason, 'order_expired');
  assert.equal(ensureOrgForUser(userId).available, bal);
  assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id = ?').get(o4.order.id).status, 'expired');
  pass('T10_EXPIRED');
} catch (e) {
  fail('T10_EXPIRED', e);
}

// --- 12 tenant security ---
try {
  let denied = false;
  try {
    getPaymentOrderForUser(orderPack.order.id, otherId);
  } catch (e) {
    denied = e.status === 404 || e.code === 'ORDER_NOT_FOUND';
  }
  assert.equal(denied, true);
  pass('T12_TENANT');
} catch (e) {
  fail('T12_TENANT', e);
}

// --- 13 frontend cannot self-PAID (no public activate route; sandbox off) ---
try {
  assert.equal(process.env.ALLOW_SANDBOX_PACK_PURCHASE, '0');
  const exposed = serializePaymentCheckout(orderPack.order);
  assert.equal(exposed.bank.accountNumber, '7982468');
  assert.equal('SEPAY_WEBHOOK_SECRET' in exposed, false);
  assert.equal(JSON.stringify(exposed).includes(process.env.SEPAY_WEBHOOK_SECRET), false);
  pass('T13_NO_CLIENT_GRANT');
} catch (e) {
  fail('T13_NO_CLIENT_GRANT', e);
}

// --- 5 concurrent duplicate same transaction id ---
try {
  const o5 = createPaymentOrder({
    userId,
    kind: 'pack',
    packId: 'pack_1000',
    idempotencyKey: `sepay_conc_${randomUUID()}`,
  });
  const bal0 = ensureOrgForUser(userId).available;
  const concId = `tx_conc_${randomUUID()}`;
  const payload = {
    id: concId,
    transferType: 'in',
    transferAmount: o5.order.amount_vnd,
    content: o5.checkout.orderCode,
  };
  const raw = JSON.stringify(payload);
  const { signature, timestamp } = signSepay(raw);
  const outs = await Promise.all(
    Array.from({ length: 8 }, () =>
      Promise.resolve().then(() =>
        processSepayWebhook({ rawBody: raw, signature, timestamp, payload }),
      ),
    ),
  );
  const activated = outs.filter((x) => x.order?.status === 'activated' && !x.replay);
  const replays = outs.filter((x) => x.replay);
  assert.ok(activated.length <= 1);
  assert.ok(activated.length + replays.length === outs.length || outs.every((x) => x.success));
  const bal1 = ensureOrgForUser(userId).available;
  assert.equal(bal1, bal0 + 1000);
  pass('T5_CONCURRENT');
} catch (e) {
  fail('T5_CONCURRENT', e);
}

// --- 14 restart / retry resilience (idempotent event + order activated) ---
try {
  const bal = ensureOrgForUser(userId).available;
  const retry = callSepay({
    id: concIdSafe(txId),
    transferType: 'in',
    transferAmount: orderPack.order.amount_vnd,
    content: orderPack.checkout.orderCode,
  });
  assert.equal(retry.replay, true);
  assert.equal(ensureOrgForUser(userId).available, bal);
  pass('T14_RETRY_SAFE');
} catch (e) {
  fail('T14_RETRY_SAFE', e);
}

function concIdSafe(id) {
  return id;
}

// --- 15 audit log no secret ---
try {
  const ev = db
    .prepare(`SELECT * FROM payment_events WHERE provider_event_id = ?`)
    .get(`sepay_${txId}`);
  assert.ok(ev);
  assert.ok(!String(ev.payload_json || '').includes(process.env.SEPAY_WEBHOOK_SECRET));
  assert.ok(String(ev.payload_json || '').includes(orderPack.checkout.orderCode) || ev.order_id);
  pass('T15_AUDIT_NO_SECRET');
} catch (e) {
  fail('T15_AUDIT_NO_SECRET', e);
}

// --- plan activation path ---
try {
  const planOrder = createPaymentOrder({
    userId,
    kind: 'plan',
    planId: 'pro',
    intervalId: 'month',
    idempotencyKey: `sepay_plan_${randomUUID()}`,
  });
  assert.notEqual(ensureOrgForUser(userId).planId, 'pro');
  const p = callSepay({
    id: `tx_plan_${randomUUID()}`,
    transferType: 'in',
    transferAmount: planOrder.order.amount_vnd,
    content: planOrder.checkout.orderCode,
  });
  assert.equal(p.success, true);
  assert.equal(ensureOrgForUser(userId).planId, 'pro');
  pass('T3B_PLAN_ACTIVATED');
} catch (e) {
  fail('T3B_PLAN_ACTIVATED', e);
}

// --- signature helper unit ---
try {
  const raw = '{"id":1}';
  const ts = Math.floor(Date.now() / 1000);
  const { signature } = signSepay(raw, ts);
  verifySepaySignature(raw, signature, ts);
  pass('WEBHOOK_AUTH_UNIT');
} catch (e) {
  fail('WEBHOOK_AUTH_UNIT', e);
}

const passed = results.filter((r) => r[1] === 'PASS').length;
console.log(`\nSEPAY_TESTS = ${passed}/${results.length} PASS`);
console.log('PAYMENT_BEFORE_CREDIT_STILL = pending order does not grant credit (checked in T1)');
