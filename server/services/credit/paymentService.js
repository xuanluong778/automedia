/**
 * Payment orders + webhook activation + admin audit (SaaS revenue lock).
 * Credit/plan only after status paid → activated.
 */
import crypto from 'node:crypto';
import { ensureCreditSchema, newId } from './creditDb.js';
import { ensureOrgForUser } from './entitlementService.js';
import { assignPlan, adminGrantCredits } from './creditLedger.js';
import { priceForInterval, BILLING_INTERVALS } from './pricingCatalog.js';

/** Bank / VietQR details for checkout UI (env overrides; defaults = AutoMedia ACB). */
export function getPaymentBankInfo() {
  return {
    bankCode: String(process.env.PAYMENT_BANK_CODE || 'ACB').trim() || 'ACB',
    bankName: String(process.env.PAYMENT_BANK_NAME || 'Ngân hàng TMCP Á Châu (ACB)').trim(),
    accountNumber: String(process.env.PAYMENT_ACCOUNT_NUMBER || '7982468').trim() || '7982468',
    accountName: String(process.env.PAYMENT_ACCOUNT_NAME || 'CONG TY TNHH THE GIOI DIGI').trim(),
  };
}

export function getPaymentOrderTtlMs() {
  const mins = Number(process.env.PAYMENT_ORDER_TTL_MINUTES || 30);
  const safe = Number.isFinite(mins) && mins > 0 ? Math.min(24 * 60, mins) : 30;
  return safe * 60_000;
}

function buildVietQrImageUrl({ bankCode, accountNumber, amountVnd, orderCode, accountName }) {
  const base = `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(accountNumber)}-compact2.png`;
  const q = new URLSearchParams();
  if (amountVnd != null && Number(amountVnd) > 0) q.set('amount', String(Math.round(Number(amountVnd))));
  if (orderCode) q.set('addInfo', String(orderCode));
  if (accountName) q.set('accountName', String(accountName));
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * Public checkout payload — amounts / codes come from the order row, never UI hardcode.
 */
export function serializePaymentCheckout(order, { productName } = {}) {
  if (!order) return null;
  const bank = getPaymentBankInfo();
  const orderCode = String(order.transfer_code || order.id || '').trim();
  const amountVnd = Number(order.amount_vnd) || 0;
  let displayStatus = String(order.status || 'pending').toLowerCase();
  if (displayStatus === 'activating') displayStatus = 'paid';
  if (displayStatus === 'activated') displayStatus = 'paid';
  return {
    orderId: order.id,
    orderCode,
    amountVnd,
    credits: Number(order.credits) || 0,
    kind: order.kind,
    planId: order.plan_id || null,
    packId: order.pack_id || null,
    intervalId: order.interval_id || null,
    status: order.status,
    displayStatus,
    productName: productName || null,
    expiresAt: order.expires_at || null,
    createdAt: order.created_at || null,
    paidAt: order.paid_at || null,
    activatedAt: order.activated_at || null,
    bank,
    qrImageUrl: buildVietQrImageUrl({
      bankCode: bank.bankCode,
      accountNumber: bank.accountNumber,
      amountVnd,
      orderCode,
      accountName: bank.accountName,
    }),
    transferContent: orderCode,
  };
}

export function expirePendingOrderIfNeeded(order) {
  if (!order || order.status !== 'pending' || !order.expires_at) return order;
  if (Date.parse(order.expires_at) > Date.now()) return order;
  const db = ensureCreditSchema();
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE payment_orders SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'pending'`,
  ).run(now, order.id);
  return db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id);
}

export function getPaymentOrderForUser(orderId, userId) {
  const db = ensureCreditSchema();
  let order = db.prepare('SELECT * FROM payment_orders WHERE id = ? AND user_id = ?').get(orderId, userId);
  if (!order) {
    throw Object.assign(new Error('Order không tồn tại'), { status: 404, code: 'ORDER_NOT_FOUND' });
  }
  order = expirePendingOrderIfNeeded(order);
  let productName = null;
  if (order.kind === 'plan' && order.plan_id) {
    productName = db.prepare('SELECT name FROM credit_plans WHERE id = ?').get(order.plan_id)?.name || order.plan_id;
  } else if (order.kind === 'pack' && order.pack_id) {
    const pack = db.prepare('SELECT credits FROM credit_packs WHERE id = ?').get(order.pack_id);
    productName = pack
      ? `Pack ${Number(pack.credits).toLocaleString('vi-VN')} Credit`
      : order.pack_id;
  }
  return {
    ok: true,
    order,
    checkout: serializePaymentCheckout(order, { productName }),
  };
}

export function isSandboxPackPurchaseAllowed() {
  const v = String(process.env.ALLOW_SANDBOX_PACK_PURCHASE || process.env.CREDIT_SANDBOX || '0')
    .trim()
    .toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(v);
}

export function writeAdminAudit({ actorUserId, action, targetType, targetId, reason, idempotencyKey, meta }) {
  const db = ensureCreditSchema();
  const idem = String(idempotencyKey || '').trim();
  if (idem) {
    const existing = db.prepare('SELECT * FROM admin_audit_log WHERE idempotency_key = ?').get(idem);
    if (existing) {
      return { ok: true, replay: true, auditId: existing.id, existing };
    }
  }
  const id = newId('aud');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO admin_audit_log (id, actor_user_id, action, target_type, target_id, reason, idempotency_key, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    actorUserId,
    action,
    targetType || null,
    targetId || null,
    reason || null,
    idem || null,
    meta ? JSON.stringify(meta) : null,
    now,
  );
  return { ok: true, replay: false, auditId: id };
}

export function listAdminAudit({ limit = 50 } = {}) {
  const db = ensureCreditSchema();
  return db
    .prepare(`SELECT * FROM admin_audit_log ORDER BY created_at DESC LIMIT ?`)
    .all(Math.min(200, Math.max(1, Number(limit) || 50)));
}

/**
 * Create pending order — no credit/plan granted.
 */
export function createPaymentOrder({
  userId,
  kind,
  packId,
  planId,
  intervalId = 'month',
  idempotencyKey,
}) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(userId);
  const idem = String(idempotencyKey || `${kind}_${userId}_${packId || planId}_${Date.now()}`).trim();

  const existing = db.prepare('SELECT * FROM payment_orders WHERE idempotency_key = ?').get(idem);
  if (existing) {
    const fresh = expirePendingOrderIfNeeded(existing);
    let productName = null;
    if (fresh.kind === 'plan' && fresh.plan_id) {
      productName = db.prepare('SELECT name FROM credit_plans WHERE id = ?').get(fresh.plan_id)?.name || fresh.plan_id;
    } else if (fresh.kind === 'pack') {
      productName = `Pack ${Number(fresh.credits).toLocaleString('vi-VN')} Credit`;
    }
    return {
      ok: true,
      replay: true,
      order: fresh,
      checkout: serializePaymentCheckout(fresh, { productName }),
    };
  }

  let amount = 0;
  let credits = 0;
  let noteMeta = {};

  if (kind === 'pack') {
    const pack = db.prepare('SELECT * FROM credit_packs WHERE id = ? AND enabled = 1').get(packId);
    if (!pack) throw Object.assign(new Error('Pack không tồn tại'), { status: 404, code: 'PACK_MISSING' });
    amount = pack.price_vnd;
    credits = pack.credits;
    noteMeta = { packId: pack.id };
  } else if (kind === 'plan') {
    const plan = db.prepare('SELECT * FROM credit_plans WHERE id = ? AND enabled = 1').get(planId);
    if (!plan) throw Object.assign(new Error('Plan không tồn tại'), { status: 404, code: 'PLAN_MISSING' });
    const interval = BILLING_INTERVALS.find((i) => i.id === intervalId) || BILLING_INTERVALS[0];
    amount = priceForInterval(plan.price_vnd, interval);
    credits = 0;
    noteMeta = { planId: plan.id, intervalId: interval.id, months: interval.months };
  } else {
    throw Object.assign(new Error('kind phải là pack|plan'), { status: 400, code: 'BAD_KIND' });
  }

  const id = newId('ord');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + getPaymentOrderTtlMs()).toISOString();
  // orderCode / transfer content — unique per order (SePay match)
  const transferCode = `AM${id.slice(-10).toUpperCase()}`;

  db.prepare(
    `INSERT INTO payment_orders
      (id, org_id, user_id, kind, pack_id, plan_id, interval_id, amount_vnd, credits, status, idempotency_key, transfer_code, meta_json, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ent.orgId,
    userId,
    kind,
    packId || null,
    planId || null,
    intervalId || null,
    amount,
    credits,
    idem,
    transferCode,
    JSON.stringify(noteMeta),
    now,
    now,
    expiresAt,
  );

  // Mirror pending purchase row for packs (no credit yet)
  if (kind === 'pack') {
    db.prepare(
      `INSERT INTO credit_purchases (id, org_id, user_id, pack_id, plan_id, credits, amount_vnd, status, note, created_at, confirmed_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 'pending', ?, ?, NULL)`,
    ).run(newId('pur'), ent.orgId, userId, packId, credits, amount, `order:${id}`, now);
  }

  const order = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(id);
  let productName = null;
  if (kind === 'plan') {
    productName = db.prepare('SELECT name FROM credit_plans WHERE id = ?').get(planId)?.name || planId;
  } else if (kind === 'pack') {
    productName = `Pack ${Number(credits).toLocaleString('vi-VN')} Credit`;
  }
  return {
    ok: true,
    replay: false,
    order,
    checkout: serializePaymentCheckout(order, { productName }),
  };
}

function activatePaidOrder(order, { actor = 'system', reason = 'payment_verified' } = {}) {
  const db = ensureCreditSchema();
  if (order.status === 'activated') {
    return { ok: true, replay: true, order };
  }
  if (!['paid', 'pending'].includes(order.status)) {
    throw Object.assign(new Error(`Không activate được order status=${order.status}`), {
      status: 409,
      code: 'BAD_ORDER_STATUS',
    });
  }

  const now = new Date().toISOString();

  if (order.status === 'pending') {
    const r = db
      .prepare(`UPDATE payment_orders SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
      .run(now, now, order.id);
    if (r.changes === 0) {
      const cur = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id);
      if (cur?.status === 'activated') return { ok: true, replay: true, order: cur };
    }
  }

  // Guard: only one activation
  const lock = db
    .prepare(
      `UPDATE payment_orders SET status = 'activating', updated_at = ? WHERE id = ? AND status IN ('paid','pending')`,
    )
    .run(now, order.id);
  if (lock.changes === 0) {
    const cur = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id);
    if (cur?.status === 'activated') return { ok: true, replay: true, order: cur };
    throw Object.assign(new Error('Order đang được xử lý hoặc không hợp lệ'), {
      status: 409,
      code: 'ORDER_BUSY',
    });
  }

  try {
    if (order.kind === 'pack') {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(order.org_id);
      const bal = (w?.balance || 0) + (order.credits || 0);
      if (bal < 0) throw Object.assign(new Error('NO_NEGATIVE_BALANCE'), { status: 500, code: 'NO_NEGATIVE_BALANCE' });
      db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(bal, now, order.org_id);
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, NULL, 'purchase_pack', ?, ?, ?, ?)`,
      ).run(newId('led'), order.org_id, order.user_id, order.credits, bal, `Paid order ${order.id}`, now);
      db.prepare(
        `UPDATE credit_purchases SET status = 'paid', confirmed_at = ?
         WHERE org_id = ? AND pack_id = ? AND status = 'pending' AND amount_vnd = ?`,
      ).run(now, order.org_id, order.pack_id, order.amount_vnd);
    } else if (order.kind === 'plan') {
      let meta = {};
      try {
        meta = order.meta_json ? JSON.parse(order.meta_json) : {};
      } catch {
        meta = {};
      }
      const months = Number(meta.months) || 1;
      assignPlan({ userId: order.user_id, planId: order.plan_id, days: months * 30 });
      db.prepare(
        `INSERT INTO credit_purchases (id, org_id, user_id, pack_id, plan_id, credits, amount_vnd, status, note, created_at, confirmed_at)
         VALUES (?, ?, ?, NULL, ?, 0, ?, 'paid', ?, ?, ?)`,
      ).run(newId('pur'), order.org_id, order.user_id, order.plan_id, order.amount_vnd, `plan order ${order.id}`, now, now);
    }

    db.prepare(
      `UPDATE payment_orders SET status = 'activated', activated_at = ?, updated_at = ?, meta_json = ? WHERE id = ?`,
    ).run(
      now,
      now,
      JSON.stringify({
        ...(order.meta_json ? JSON.parse(order.meta_json || '{}') : {}),
        activatedBy: actor,
        activateReason: reason,
      }),
      order.id,
    );
  } catch (e) {
    db.prepare(`UPDATE payment_orders SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'activating'`).run(
      now,
      order.id,
    );
    throw e;
  }

  const updated = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id);
  return { ok: true, replay: false, order: updated };
}

/**
 * Mark order paid (if amount matches) then activate. Idempotent.
 */
export function verifyAndActivateOrder({
  orderId,
  amountVnd,
  actorUserId,
  reason,
  idempotencyKey,
  skipAmountCheck = false,
  requireAmount = false,
}) {
  const db = ensureCreditSchema();
  let order = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderId);
  if (!order) throw Object.assign(new Error('Order không tồn tại'), { status: 404, code: 'ORDER_NOT_FOUND' });

  order = expirePendingOrderIfNeeded(order);

  if (order.status === 'activated') {
    return { ok: true, replay: true, order };
  }

  if (order.status === 'expired') {
    throw Object.assign(new Error('Đơn đã hết hạn — không kích hoạt'), {
      status: 409,
      code: 'ORDER_EXPIRED',
    });
  }

  if (['cancelled', 'refunded', 'failed'].includes(order.status)) {
    throw Object.assign(new Error(`Order status=${order.status} không thể thanh toán`), {
      status: 409,
      code: 'BAD_ORDER_STATUS',
    });
  }

  if (requireAmount && (amountVnd == null || amountVnd === '' || Number.isNaN(Number(amountVnd)))) {
    throw Object.assign(new Error('Thiếu số tiền webhook'), { status: 400, code: 'AMOUNT_REQUIRED' });
  }

  if (!skipAmountCheck && amountVnd != null && Number(amountVnd) !== Number(order.amount_vnd)) {
    throw Object.assign(new Error('Số tiền không khớp order'), { status: 400, code: 'AMOUNT_MISMATCH' });
  }

  if (actorUserId) {
    const aud = writeAdminAudit({
      actorUserId,
      action: 'verify_activate_order',
      targetType: 'payment_order',
      targetId: orderId,
      reason: reason || 'manual_verify',
      idempotencyKey: idempotencyKey || `verify_${orderId}`,
      meta: { amountVnd: order.amount_vnd, orderCode: order.transfer_code },
    });
    if (aud.replay) {
      const latest = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderId);
      return { ok: true, replay: true, order: latest, auditId: aud.auditId };
    }
  }

  const now = new Date().toISOString();
  if (order.status === 'pending') {
    db.prepare(`UPDATE payment_orders SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`).run(
      now,
      now,
      order.id,
    );
  }
  const fresh = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id);
  return activatePaidOrder(fresh, { actor: actorUserId || 'system', reason: reason || 'verified' });
}

export function verifyWebhookSignature(rawBody, signatureHeader) {
  const secret = String(process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    throw Object.assign(new Error('PAYMENT_WEBHOOK_SECRET chưa cấu hình'), {
      status: 503,
      code: 'WEBHOOK_SECRET_MISSING',
    });
  }
  const sig = String(signatureHeader || '').trim().replace(/^sha256=/i, '');
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw Object.assign(new Error('Chữ ký webhook không hợp lệ'), { status: 401, code: 'WEBHOOK_SIGNATURE_INVALID' });
  }
  return true;
}

/** SePay HMAC-SHA256: header X-SePay-Signature = sha256=HMAC(secret, `${timestamp}.${rawBody}`). */
export function verifySepaySignature(rawBody, signatureHeader, timestampHeader) {
  const secret = String(process.env.SEPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    throw Object.assign(new Error('SEPAY_WEBHOOK_SECRET chưa cấu hình'), {
      status: 503,
      code: 'SEPAY_SECRET_MISSING',
    });
  }
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || ts <= 0) {
    throw Object.assign(new Error('Thiếu hoặc sai X-SePay-Timestamp'), {
      status: 401,
      code: 'SEPAY_TIMESTAMP_INVALID',
    });
  }
  const skewSec = Math.abs(Date.now() / 1000 - ts);
  if (skewSec > 300) {
    throw Object.assign(new Error('Webhook SePay hết hạn (timestamp)'), {
      status: 401,
      code: 'SEPAY_TIMESTAMP_EXPIRED',
    });
  }
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')}`;
  const sig = String(signatureHeader || '').trim();
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw Object.assign(new Error('Chữ ký SePay không hợp lệ'), {
      status: 401,
      code: 'SEPAY_SIGNATURE_INVALID',
    });
  }
  return true;
}

/** Extract AutoMedia orderCode (prefix AM…) from free-text transfer content. */
export function extractAmOrderCode(text) {
  const raw = String(text || '').toUpperCase();
  const m = raw.match(/\bAM[A-Z0-9]{6,24}\b/);
  return m ? m[0] : '';
}

function sanitizeWebhookLogPayload(payload) {
  if (!payload || typeof payload !== 'object') return {};
  const clone = { ...payload };
  for (const k of Object.keys(clone)) {
    if (/secret|signature|token|password|apikey|api_key/i.test(k)) delete clone[k];
  }
  return clone;
}

/**
 * Process webhook event. Idempotent on provider_event_id.
 * Supports Automedia payload shape (eventId/orderId/amountVnd/status).
 */
export function processPaymentWebhook({
  rawBody,
  signature,
  payload,
  skipSignature = false,
}) {
  const db = ensureCreditSchema();
  if (!skipSignature) {
    verifyWebhookSignature(rawBody, signature);
  }

  const eventId = String(payload?.eventId || payload?.id || '').trim();
  if (!eventId) {
    throw Object.assign(new Error('Thiếu eventId'), { status: 400, code: 'EVENT_ID_REQUIRED' });
  }

  const existing = db.prepare('SELECT * FROM payment_events WHERE provider_event_id = ?').get(eventId);
  if (existing) {
    return { ok: true, success: true, replay: true, eventId: existing.id };
  }

  const orderIdRaw = String(payload?.orderId || payload?.order_id || '').trim();
  const contentHint = String(
    payload?.content || payload?.transferContent || payload?.description || payload?.orderCode || '',
  ).trim();
  let orderId = orderIdRaw;
  if (!orderId && contentHint) {
    const code = extractAmOrderCode(contentHint) || contentHint;
    const byCode = db
      .prepare(`SELECT id FROM payment_orders WHERE transfer_code = ? ORDER BY created_at DESC LIMIT 1`)
      .get(code);
    if (byCode?.id) orderId = byCode.id;
  }
  const status = String(payload?.status || 'paid').toLowerCase();
  const amountVnd = payload?.amountVnd ?? payload?.amount_vnd;
  const now = new Date().toISOString();
  const pevId = newId('pev');

  const ins = db
    .prepare(
      `INSERT OR IGNORE INTO payment_events (id, order_id, event_type, provider, provider_event_id, payload_json, signature_ok, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      pevId,
      orderId || null,
      status,
      payload?.provider || 'webhook',
      eventId,
      JSON.stringify(sanitizeWebhookLogPayload(payload)),
      now,
    );
  if (ins.changes === 0) {
    const again = db.prepare('SELECT * FROM payment_events WHERE provider_event_id = ?').get(eventId);
    return { ok: true, success: true, replay: true, eventId: again?.id || eventId };
  }

  if (!orderId) {
    return { ok: true, success: true, replay: false, eventId: pevId, warning: 'no_order' };
  }

  if (status === 'paid' || status === 'success' || status === 'verified') {
    return {
      ok: true,
      success: true,
      replay: false,
      eventId: pevId,
      ...verifyAndActivateOrder({
        orderId,
        amountVnd,
        reason: 'webhook',
        idempotencyKey: `wh_${eventId}`,
        requireAmount: true,
      }),
    };
  }

  if (status === 'refunded' || status === 'cancelled' || status === 'refund') {
    return {
      ok: true,
      success: true,
      replay: false,
      eventId: pevId,
      ...refundOrder({ orderId, reason: status, actor: 'webhook' }),
    };
  }

  return { ok: true, success: true, replay: false, eventId: pevId, ignored: true };
}

/**
 * SePay bank webhook — money-in only, match AM orderCode + exact amount, idempotent.
 * Never logs secrets. Production-safe when called with mock signed payloads in tests.
 */
export function processSepayWebhook({
  rawBody,
  signature,
  timestamp,
  payload,
  skipSignature = false,
}) {
  const db = ensureCreditSchema();
  if (!skipSignature) {
    verifySepaySignature(rawBody, signature, timestamp);
  }

  const data = payload && typeof payload === 'object' ? payload : {};
  const sepayId = String(data.id ?? data.transaction_id ?? data.referenceCode ?? '').trim();
  if (!sepayId) {
    throw Object.assign(new Error('Thiếu id giao dịch SePay'), { status: 400, code: 'SEPAY_ID_REQUIRED' });
  }

  const providerEventId = `sepay_${sepayId}`;
  const existing = db.prepare('SELECT * FROM payment_events WHERE provider_event_id = ?').get(providerEventId);
  if (existing) {
    return { ok: true, success: true, replay: true, eventId: existing.id, providerEventId };
  }

  const transferType = String(data.transferType || data.transfer_type || '').toLowerCase();
  const amountIn = Number(data.transferType === 'in' || transferType === 'in' ? data.transferAmount ?? data.amount_in : 0);
  const amountOut = Number(data.transferType === 'out' || transferType === 'out' ? data.transferAmount ?? data.amount_out : 0);
  const amountVnd =
    transferType === 'in'
      ? Number(data.transferAmount ?? data.amountIn ?? data.amount_vnd ?? 0)
      : transferType === 'out'
        ? 0
        : Number(data.transferAmount ?? data.amountVnd ?? 0);

  const content = String(data.content || data.description || data.code || '').trim();
  const orderCode =
    extractAmOrderCode(data.code) ||
    extractAmOrderCode(content) ||
    extractAmOrderCode(data.orderCode) ||
    '';

  const now = new Date().toISOString();
  const pevId = newId('pev');
  const eventType =
    transferType === 'out' ? 'money_out' : transferType === 'in' ? 'money_in' : String(data.status || 'unknown');

  const safePayload = sanitizeWebhookLogPayload({
    id: data.id,
    gateway: data.gateway,
    transferType,
    transferAmount: data.transferAmount,
    accountNumber: data.accountNumber,
    content,
    code: data.code,
    referenceCode: data.referenceCode,
    orderCode,
  });

  const ins = db
    .prepare(
      `INSERT OR IGNORE INTO payment_events (id, order_id, event_type, provider, provider_event_id, payload_json, signature_ok, created_at)
       VALUES (?, NULL, ?, 'sepay', ?, ?, 1, ?)`,
    )
    .run(pevId, eventType, providerEventId, JSON.stringify(safePayload), now);
  if (ins.changes === 0) {
    const again = db.prepare('SELECT * FROM payment_events WHERE provider_event_id = ?').get(providerEventId);
    return { ok: true, success: true, replay: true, eventId: again?.id || pevId, providerEventId };
  }

  // Only money-in activates
  if (transferType === 'out') {
    return { ok: true, success: true, replay: false, ignored: true, reason: 'money_out', eventId: pevId };
  }
  if (transferType && transferType !== 'in') {
    return { ok: true, success: true, replay: false, ignored: true, reason: 'not_money_in', eventId: pevId };
  }
  if (!transferType && !(Number(data.transferAmount) > 0)) {
    return { ok: true, success: true, replay: false, ignored: true, reason: 'not_money_in', eventId: pevId };
  }
  if (!orderCode) {
    return { ok: true, success: true, replay: false, warning: 'no_order_code', eventId: pevId };
  }

  const order = db.prepare(`SELECT * FROM payment_orders WHERE transfer_code = ?`).get(orderCode);
  if (!order) {
    return { ok: true, success: true, replay: false, warning: 'order_not_found', orderCode, eventId: pevId };
  }

  db.prepare(`UPDATE payment_events SET order_id = ? WHERE id = ?`).run(order.id, pevId);

  const expired = expirePendingOrderIfNeeded(order);
  if (expired.status === 'expired') {
    return {
      ok: true,
      success: true,
      replay: false,
      ignored: true,
      reason: 'order_expired',
      orderCode,
      eventId: pevId,
    };
  }
  if (expired.status === 'activated' || expired.status === 'paid') {
    // Already paid — idempotent success (do not double-activate)
    if (expired.status === 'activated') {
      return {
        ok: true,
        success: true,
        replay: true,
        order: expired,
        orderCode,
        eventId: pevId,
      };
    }
  }

  const paidAmount = Number(data.transferAmount ?? amountIn ?? amountVnd);
  try {
    const out = verifyAndActivateOrder({
      orderId: order.id,
      amountVnd: paidAmount,
      reason: 'sepay_webhook',
      idempotencyKey: `sepay_act_${providerEventId}`,
      requireAmount: true,
    });
    return {
      ok: true,
      success: true,
      replay: Boolean(out.replay),
      eventId: pevId,
      providerEventId,
      orderCode,
      order: out.order,
    };
  } catch (e) {
    if (e?.code === 'AMOUNT_MISMATCH' || e?.code === 'ORDER_EXPIRED' || e?.code === 'AMOUNT_REQUIRED') {
      return {
        ok: true,
        success: true,
        replay: false,
        ignored: true,
        reason: e.code,
        error: e.message,
        orderCode,
        eventId: pevId,
      };
    }
    throw e;
  }
}

export function refundOrder({ orderId, reason, actor }) {
  const db = ensureCreditSchema();
  const order = db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderId);
  if (!order) throw Object.assign(new Error('Order không tồn tại'), { status: 404 });
  if (order.status === 'refunded') return { ok: true, replay: true, order };
  if (order.status !== 'activated' && order.status !== 'paid') {
    db.prepare(`UPDATE payment_orders SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(
      new Date().toISOString(),
      orderId,
    );
    return { ok: true, order: db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderId) };
  }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    if (order.kind === 'pack' && order.credits > 0) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(order.org_id);
      const bal = Math.max(0, (w?.balance || 0) - order.credits);
      // Prefer no negative; claw back up to available
      const claw = Math.min(order.credits, w?.balance || 0);
      const newBal = (w?.balance || 0) - claw;
      db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(newBal, now, order.org_id);
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, NULL, 'refund_pack', ?, ?, ?, ?)`,
      ).run(newId('led'), order.org_id, order.user_id, -claw, newBal, `Refund ${order.id}: ${reason || ''}`, now);
    }
    db.prepare(`UPDATE payment_orders SET status = 'refunded', updated_at = ? WHERE id = ?`).run(now, orderId);
    db.prepare(
      `INSERT INTO payment_events (id, order_id, event_type, provider, provider_event_id, payload_json, signature_ok, created_at)
       VALUES (?, ?, 'refund', ?, ?, ?, 1, ?)`,
    ).run(
      newId('pev'),
      orderId,
      actor || 'system',
      `refund_${orderId}_${now}`,
      JSON.stringify({ reason, actor }),
      now,
    );
  });
  tx();
  return { ok: true, replay: false, order: db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(orderId) };
}

export function adminGrantWithAudit({ actorUserId, orgId, credits, reason, idempotencyKey, expiresAt }) {
  if (!reason || !String(reason).trim()) {
    throw Object.assign(new Error('Bắt buộc reason'), { status: 400, code: 'REASON_REQUIRED' });
  }
  if (!actorUserId) {
    throw Object.assign(new Error('Bắt buộc actor'), { status: 400, code: 'ACTOR_REQUIRED' });
  }
  if (!expiresAt) {
    throw Object.assign(new Error('Bắt buộc expiresAt'), { status: 400, code: 'EXPIRY_REQUIRED' });
  }
  const idem = String(idempotencyKey || '').trim();
  if (!idem) {
    throw Object.assign(new Error('Bắt buộc idempotencyKey'), { status: 400, code: 'IDEMPOTENCY_REQUIRED' });
  }
  const aud = writeAdminAudit({
    actorUserId,
    action: 'grant_credit',
    targetType: 'org',
    targetId: orgId,
    reason,
    idempotencyKey: idem,
    meta: { credits, expiresAt },
  });
  if (aud.replay) return { ok: true, replay: true, auditId: aud.auditId };
  const grant = adminGrantCredits(orgId, credits, reason, actorUserId, { expiresAt, idempotencyKey: idem });
  return { ok: true, replay: false, auditId: aud.auditId, ...grant };
}

export function adminAssignPlanWithAudit({ actorUserId, userId, planId, days, reason, idempotencyKey }) {
  if (!reason || !String(reason).trim()) {
    throw Object.assign(new Error('Bắt buộc reason'), { status: 400, code: 'REASON_REQUIRED' });
  }
  const idem = String(idempotencyKey || '').trim();
  if (!idem) {
    throw Object.assign(new Error('Bắt buộc idempotencyKey'), { status: 400, code: 'IDEMPOTENCY_REQUIRED' });
  }
  const aud = writeAdminAudit({
    actorUserId,
    action: 'assign_plan',
    targetType: 'user',
    targetId: userId,
    reason,
    idempotencyKey: idem,
    meta: { planId, days },
  });
  if (aud.replay) return { ok: true, replay: true, auditId: aud.auditId };
  const out = assignPlan({ userId, planId, days: days || 30 });
  return { ok: true, replay: false, auditId: aud.auditId, ...out };
}

export function listOrders({ status, limit = 50 } = {}) {
  const db = ensureCreditSchema();
  if (status) {
    return db
      .prepare(`SELECT * FROM payment_orders WHERE status = ? ORDER BY created_at DESC LIMIT ?`)
      .all(status, Math.min(200, Number(limit) || 50));
  }
  return db
    .prepare(`SELECT * FROM payment_orders ORDER BY created_at DESC LIMIT ?`)
    .all(Math.min(200, Number(limit) || 50));
}
