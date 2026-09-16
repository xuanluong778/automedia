/**
 * Credit ledger: reserve → finalize | release (idempotent, no negative balance).
 */
import { ensureCreditSchema, newId, monthKey } from './creditDb.js';
import { assertCanStartJob, detectAnomaly, ensureOrgForUser } from './entitlementService.js';
import { quotePriceCode, resolvePriceCode, getSystemCreditRate, getSystemBufferPct } from './creditPricing.js';

/**
 * @param {{
 *   userId: string,
 *   idempotencyKey: string,
 *   priceCode?: string,
 *   creditsOverride?: number,
 *   units?: number,
 *   cacheHit?: boolean,
 *   provider?: string,
 *   model?: string,
 *   requestId?: string,
 *   meta?: object,
 * }} opts
 */
export function reserveCredits(opts) {
  const db = ensureCreditSchema();
  const idem = String(opts.idempotencyKey || '').trim();
  if (!idem) {
    throw Object.assign(new Error('Thiếu idempotency key.'), { code: 'IDEMPOTENCY_REQUIRED', status: 400 });
  }

  const existing = db.prepare('SELECT * FROM credit_reservations WHERE idempotency_key = ?').get(idem);
  if (existing) {
    return {
      ok: true,
      reservationId: existing.id,
      status: existing.status,
      credits: existing.credits,
      replay: true,
      skipCharge: existing.credits === 0,
      cacheHit: Boolean(existing.cache_hit),
    };
  }

  const priceCode = resolvePriceCode(opts.priceCode || 'veo_fast_720');
  const cacheHit = Boolean(opts.cacheHit);
  let quote;
  try {
    quote = quotePriceCode(priceCode, { units: opts.units || 1, cacheHit });
  } catch (e) {
    if (opts.creditsOverride == null) throw e;
    quote = {
      priceCode,
      reservedCredits: Number(opts.creditsOverride) || 0,
      estimatedCostVnd: 0,
      units: opts.units || 1,
    };
  }

  const creditsWanted =
    opts.creditsOverride != null ? Math.max(0, Math.ceil(Number(opts.creditsOverride))) : quote.reservedCredits;

  const gate = assertCanStartJob({
    userId: opts.userId,
    priceCode,
    creditsOverride: creditsWanted,
  });

  const now = new Date().toISOString();
  const reservationId = newId('rsv');
  const credits = gate.skipCharge || cacheHit ? 0 : gate.credits;
  const estimatedCost = cacheHit ? 0 : Number(quote.estimatedCostVnd || gate.price?.provider_cost_vnd || 0);
  const units = Number(quote.units || opts.units || 1);

  const tx = db.transaction(() => {
    if (!gate.skipCharge && credits > 0) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(gate.orgId);
      const available = (w.balance || 0) - (w.reserved || 0);
      if (available < credits) {
        throw Object.assign(new Error('Không đủ credit.'), { code: 'INSUFFICIENT_CREDIT', status: 402 });
      }
      if ((w.balance || 0) < 0) {
        throw Object.assign(new Error('Wallet không hợp lệ.'), { code: 'NEGATIVE_BALANCE', status: 500 });
      }
      db.prepare(`UPDATE credit_wallets SET reserved = reserved + ?, updated_at = ? WHERE org_id = ?`).run(
        credits,
        now,
        gate.orgId,
      );
    }

    const meta = {
      ...(opts.meta || {}),
      estimatedCostVnd: estimatedCost,
      bufferPct: getSystemBufferPct(),
      creditRate: getSystemCreditRate(),
      units,
      cacheHit,
    };

    db.prepare(
      `INSERT INTO credit_reservations
        (id, org_id, user_id, idempotency_key, price_code, credits, status, provider, model, request_id, meta_json, created_at, updated_at,
         estimated_cost_vnd, usage_units, cache_hit)
       VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      reservationId,
      gate.orgId,
      opts.userId,
      idem,
      gate.price?.code || priceCode,
      credits,
      opts.provider || gate.price?.provider || 'gemini',
      opts.model || gate.price?.model || '',
      opts.requestId || null,
      JSON.stringify(meta),
      now,
      now,
      estimatedCost,
      units,
      cacheHit ? 1 : 0,
    );

    db.prepare(
      `INSERT INTO ai_usage_logs
        (id, org_id, user_id, reservation_id, provider, model, price_code, credits, provider_cost_vnd, byok, status, request_id, created_at,
         estimated_cost_vnd, actual_cost_vnd, reserved_credits, final_credits, usage_units, cache_hit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?, 0, ?, 0, ?, ?)`,
    ).run(
      newId('use'),
      gate.orgId,
      opts.userId,
      reservationId,
      opts.provider || gate.price?.provider || 'gemini',
      opts.model || gate.price?.model || '',
      gate.price?.code || priceCode,
      credits,
      gate.skipCharge || cacheHit ? 0 : estimatedCost || gate.price?.provider_cost_vnd || 0,
      gate.skipCharge ? 1 : 0,
      opts.requestId || null,
      now,
      estimatedCost,
      credits,
      units,
      cacheHit ? 1 : 0,
    );
  });

  tx();

  const anomaly = detectAnomaly(gate.orgId);
  return {
    ok: true,
    reservationId,
    status: 'reserved',
    credits,
    skipCharge: gate.skipCharge || cacheHit,
    cacheHit,
    estimatedCostVnd: estimatedCost,
    units,
    availableAfter: gate.skipCharge || cacheHit ? gate.available : gate.available - credits,
    anomaly,
    replay: false,
  };
}

export function finalizeReservation(reservationId, { requestId, userId, actualProviderCostVnd, finalCredits } = {}) {
  const db = ensureCreditSchema();
  const id = String(reservationId || '');
  const row = db.prepare('SELECT * FROM credit_reservations WHERE id = ?').get(id);
  if (!row) {
    throw Object.assign(new Error('Reservation không tồn tại.'), { code: 'RESERVATION_NOT_FOUND', status: 404 });
  }
  if (userId && row.user_id !== userId) {
    throw Object.assign(new Error('Không có quyền trên reservation này.'), { code: 'FORBIDDEN', status: 403 });
  }
  if (row.status === 'finalized') {
    return { ok: true, status: 'finalized', replay: true, credits: row.final_credits ?? row.credits };
  }
  if (row.status === 'released') {
    throw Object.assign(new Error('Reservation đã release — không finalize.'), {
      code: 'RESERVATION_RELEASED',
      status: 409,
    });
  }

  let charge = row.credits;
  if (finalCredits != null && Number.isFinite(Number(finalCredits))) {
    charge = Math.max(0, Math.min(row.credits, Math.ceil(Number(finalCredits))));
  } else if (actualProviderCostVnd != null && Number.isFinite(Number(actualProviderCostVnd))) {
    const rate = getSystemCreditRate();
    const buffer = getSystemBufferPct();
    const computed = Math.ceil((Number(actualProviderCostVnd) * (1 + buffer / 100)) / rate);
    charge = Math.max(0, Math.min(row.credits, computed));
  }
  const refundReserved = Math.max(0, row.credits - charge);
  const actualCost = actualProviderCostVnd != null ? Number(actualProviderCostVnd) : Number(row.estimated_cost_vnd || 0);

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    if (row.credits > 0) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(row.org_id);
      const newReserved = Math.max(0, (w.reserved || 0) - row.credits);
      const newBalance = (w.balance || 0) - charge;
      if (newBalance < 0) {
        throw Object.assign(new Error('Không cho phép số dư âm.'), { code: 'NO_NEGATIVE_BALANCE', status: 500 });
      }
      db.prepare(
        `UPDATE credit_wallets SET balance = ?, reserved = ?, monthly_used = monthly_used + ?, updated_at = ? WHERE org_id = ?`,
      ).run(newBalance, newReserved, charge, now, row.org_id);
      if (charge > 0) {
        db.prepare(
          `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
           VALUES (?, ?, ?, ?, 'finalize', ?, ?, ?, ?)`,
        ).run(newId('led'), row.org_id, row.user_id, row.id, -charge, newBalance, 'Job success', now);
      }
      if (refundReserved > 0) {
        db.prepare(
          `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
           VALUES (?, ?, ?, ?, 'release_unused', 0, ?, ?, ?)`,
        ).run(newId('led'), row.org_id, row.user_id, row.id, newBalance, `Unused reserve ${refundReserved}`, now);
      }
    }
    db.prepare(
      `UPDATE credit_reservations SET status = 'finalized', request_id = COALESCE(?, request_id), updated_at = ?, final_credits = ? WHERE id = ?`,
    ).run(requestId || null, now, charge, row.id);
    db.prepare(
      `UPDATE ai_usage_logs SET status = 'finalized', final_credits = ?, actual_cost_vnd = ?, credits = ?, provider_cost_vnd = ? WHERE reservation_id = ? AND status = 'reserved'`,
    ).run(charge, actualCost, charge, actualCost, row.id);
  });
  tx();
  return { ok: true, status: 'finalized', replay: false, credits: charge, refundedReserve: refundReserved };
}

export function releaseReservation(reservationId, { reason, userId } = {}) {
  const db = ensureCreditSchema();
  const id = String(reservationId || '');
  const row = db.prepare('SELECT * FROM credit_reservations WHERE id = ?').get(id);
  if (!row) {
    throw Object.assign(new Error('Reservation không tồn tại.'), { code: 'RESERVATION_NOT_FOUND', status: 404 });
  }
  if (userId && row.user_id !== userId) {
    throw Object.assign(new Error('Không có quyền trên reservation này.'), { code: 'FORBIDDEN', status: 403 });
  }
  if (row.status === 'released') {
    return { ok: true, status: 'released', replay: true, credits: row.credits };
  }
  if (row.status === 'finalized') {
    throw Object.assign(new Error('Đã finalize — không hoàn reserved.'), { code: 'ALREADY_FINALIZED', status: 409 });
  }

  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    if (row.credits > 0) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(row.org_id);
      const newReserved = Math.max(0, (w.reserved || 0) - row.credits);
      db.prepare(`UPDATE credit_wallets SET reserved = ?, updated_at = ? WHERE org_id = ?`).run(
        newReserved,
        now,
        row.org_id,
      );
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, ?, 'release', 0, ?, ?, ?)`,
      ).run(newId('led'), row.org_id, row.user_id, row.id, w.balance, reason || 'Job failed/cancelled', now);
    }
    db.prepare(`UPDATE credit_reservations SET status = 'released', updated_at = ? WHERE id = ?`).run(now, row.id);
    db.prepare(`UPDATE ai_usage_logs SET status = 'released' WHERE reservation_id = ? AND status = 'reserved'`).run(
      row.id,
    );
  });
  tx();
  return { ok: true, status: 'released', replay: false, credits: row.credits };
}

export function getCreditSummary(userId) {
  const ent = ensureOrgForUser(userId);
  const prices = ensureCreditSchema()
    .prepare('SELECT code, label, credits, resolution, model, provider FROM ai_credit_prices WHERE enabled = 1')
    .all();
  return {
    planId: ent.planId,
    planName: ent.plan.name,
    balance: ent.wallet.balance,
    reserved: ent.wallet.reserved,
    available: ent.available,
    monthlyUsed: ent.wallet.monthly_used,
    monthlyQuota: ent.plan.monthly_credit,
    resetAt: ent.resetAt,
    maxConcurrent: ent.plan.max_concurrent,
    activeJobs: ent.activeJobs,
    byokAllowed: ent.byokAllowed,
    byokEnabled: ent.byokEnabled,
    useByok: ent.useByok,
    prices,
    lowBalance: ent.available < 200 && !ent.useByok,
  };
}

export function adminGrantCredits(orgId, credits, note, adminUserId, { expiresAt, idempotencyKey } = {}) {
  const db = ensureCreditSchema();
  const c = Math.floor(Number(credits) || 0);
  if (c <= 0) throw Object.assign(new Error('credits phải > 0'), { status: 400 });
  if (!adminUserId) throw Object.assign(new Error('Bắt buộc actor'), { status: 400, code: 'ACTOR_REQUIRED' });
  if (!note || !String(note).trim()) {
    throw Object.assign(new Error('Bắt buộc reason'), { status: 400, code: 'REASON_REQUIRED' });
  }
  const exp = String(expiresAt || '').trim();
  if (!exp || !Number.isFinite(Date.parse(exp)) || Date.parse(exp) <= Date.now()) {
    throw Object.assign(new Error('Bắt buộc expiresAt (tương lai)'), { status: 400, code: 'EXPIRY_REQUIRED' });
  }
  const idem = String(idempotencyKey || '').trim();
  if (!idem) {
    throw Object.assign(new Error('Bắt buộc idempotencyKey'), { status: 400, code: 'IDEMPOTENCY_REQUIRED' });
  }

  const existing = db.prepare('SELECT * FROM credit_admin_grants WHERE idempotency_key = ?').get(idem);
  if (existing) {
    return { ok: true, replay: true, grantId: existing.id, credits: existing.credits };
  }

  const now = new Date().toISOString();
  const grantId = newId('agr');
  const tx = db.transaction(() => {
    const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(orgId);
    if (!w) throw new Error('Wallet không tồn tại');
    const bal = w.balance + c;
    db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(bal, now, orgId);
    db.prepare(
      `INSERT INTO credit_admin_grants
        (id, org_id, credits, remaining, expires_at, actor_user_id, reason, idempotency_key, created_at, clawed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(grantId, orgId, c, c, exp, adminUserId, String(note).trim(), idem, now);
    db.prepare(
      `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
       VALUES (?, ?, ?, NULL, 'admin_grant', ?, ?, ?, ?)`,
    ).run(newId('led'), orgId, adminUserId, c, bal, String(note).trim(), now);
  });
  tx();
  return { ok: true, replay: false, grantId, credits: c, expiresAt: exp };
}

export function confirmPackPurchase({ userId, packId, note, allowSandbox = false }) {
  if (!allowSandbox && !isSandboxAllowed()) {
    throw Object.assign(
      new Error('Sandbox pack purchase đã tắt. Tạo order thanh toán (pending) rồi chờ xác minh.'),
      { status: 403, code: 'SANDBOX_PACK_DISABLED' },
    );
  }
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(userId);
  const pack = db.prepare('SELECT * FROM credit_packs WHERE id = ? AND enabled = 1').get(packId);
  if (!pack) throw Object.assign(new Error('Gói credit không tồn tại.'), { status: 404 });
  const now = new Date().toISOString();
  const purchaseId = newId('pur');
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO credit_purchases (id, org_id, user_id, pack_id, plan_id, credits, amount_vnd, status, note, created_at, confirmed_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 'sandbox', ?, ?, ?)`,
    ).run(purchaseId, ent.orgId, userId, packId, pack.credits, pack.price_vnd, note || 'Sandbox only', now, now);
    const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(ent.orgId);
    const bal = w.balance + pack.credits;
    db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(bal, now, ent.orgId);
    db.prepare(
      `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
       VALUES (?, ?, ?, NULL, 'purchase_pack_sandbox', ?, ?, ?, ?)`,
    ).run(newId('led'), ent.orgId, userId, pack.credits, bal, `Sandbox pack ${packId}`, now);
  });
  tx();
  return { ok: true, purchaseId, credits: pack.credits, amountVnd: pack.price_vnd, sandbox: true };
}

function isSandboxAllowed() {
  const v = String(process.env.ALLOW_SANDBOX_PACK_PURCHASE || process.env.CREDIT_SANDBOX || '0')
    .trim()
    .toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(v);
}

/**
 * Activate paid/admin plan: ALWAYS sets expiry. Grants monthly_credit once (idempotent).
 */
export function assignPlan({ userId, planId, days = 30, grantSource = 'payment' }) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(userId);
  const plan = db.prepare('SELECT * FROM credit_plans WHERE id = ?').get(planId);
  if (!plan) throw new Error('Plan không tồn tại');
  const d = Math.max(1, Number(days) || 30);
  const now = new Date();
  const expires = new Date(now.getTime() + d * 86400_000).toISOString();
  const iso = now.toISOString();
  const byokOn = Boolean(plan.byok_allowed) && Number(plan.monthly_credit || 0) === 0;
  const mk = monthKey(now);
  const grant = Number(plan.monthly_credit) || 0;
  const grantIdem = `plan_assign_grant_${ent.orgId}_${plan.id}_${expires.slice(0, 10)}`;

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE organizations SET plan_id = ?, plan_expires_at = ?, byok_enabled = CASE WHEN ? THEN 1 ELSE byok_enabled END WHERE id = ?`,
    ).run(plan.id, expires, byokOn ? 1 : 0, ent.orgId);
    db.prepare(`UPDATE users SET plan = ? WHERE id = ?`).run(plan.id, userId);

    if (byokOn) {
      const existing = db.prepare('SELECT user_id FROM user_api_keys WHERE user_id = ?').get(userId);
      if (!existing) {
        db.prepare(`INSERT INTO user_api_keys (user_id, updated_at, use_byok) VALUES (?, ?, 1)`).run(userId, iso);
      } else {
        db.prepare(`UPDATE user_api_keys SET use_byok = 1, updated_at = ? WHERE user_id = ?`).run(iso, userId);
      }
    }

    if (grant > 0) {
      const prior = db.prepare(`SELECT id FROM credit_ledger WHERE note = ?`).get(grantIdem);
      if (!prior) {
        // Mark monthly refill for this month so rollover won't double-grant
        db.prepare(
          `INSERT OR IGNORE INTO credit_monthly_refills (org_id, month_key, credits, plan_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(ent.orgId, mk, grant, plan.id, iso);
        const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(ent.orgId);
        const bal = (w?.balance || 0) + grant;
        db.prepare(
          `UPDATE credit_wallets SET balance = ?, month_key = ?, monthly_used = 0, updated_at = ? WHERE org_id = ?`,
        ).run(bal, mk, iso, ent.orgId);
        db.prepare(
          `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
           VALUES (?, ?, ?, NULL, 'plan_assign', ?, ?, ?, ?)`,
        ).run(newId('led'), ent.orgId, userId, grant, bal, grantIdem, iso);
      }
    } else {
      const w0 = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(ent.orgId);
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, NULL, 'plan_assign', 0, ?, ?, ?)`,
      ).run(newId('led'), ent.orgId, userId, w0?.balance || 0, `Assign ${plan.id} (0 credit)`, iso);
    }
  });
  tx();
  return { ok: true, planId: plan.id, expires, byokMode: byokOn, grantedCredits: grant };
}
