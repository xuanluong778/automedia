import { ensureCreditSchema, monthKey, nextMonthResetIso, newId } from './creditDb.js';

const PRICE_ALIASES = {
  prompt_default: 'text_generation',
  seo_default: 'text_generation',
  analysis_default: 'video_analysis',
  tts_default: 'tts',
};

/** Free signup tiers — no subscription expiry required; monthly refill NEVER. */
const FREE_PLAN_IDS = new Set(['basic', 'basic_byok']);

function resolvePriceCodeLocal(code) {
  const c = String(code || '').trim();
  return PRICE_ALIASES[c] || c;
}

function getConfig(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM credit_system_config WHERE key = ?').get(key);
  return row ? String(row.value) : fallback;
}

export function setConfig(key, value) {
  const db = ensureCreditSchema();
  db.prepare(
    `INSERT INTO credit_system_config (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(String(key), String(value), new Date().toISOString());
}

export function isKillSwitchOn() {
  const db = ensureCreditSchema();
  return ['1', 'true', 'yes', 'on'].includes(getConfig(db, 'kill_switch', '0').toLowerCase());
}

export function getPlan(planId) {
  const db = ensureCreditSchema();
  const id = String(planId || 'basic').toLowerCase();
  return (
    db.prepare('SELECT * FROM credit_plans WHERE id = ? AND enabled = 1').get(id) ||
    db.prepare('SELECT * FROM credit_plans WHERE id = ?').get('basic')
  );
}

export function listPlans() {
  const db = ensureCreditSchema();
  return db.prepare('SELECT * FROM credit_plans WHERE enabled = 1 ORDER BY price_vnd ASC').all();
}

export function listPacks() {
  const db = ensureCreditSchema();
  return db.prepare('SELECT * FROM credit_packs WHERE enabled = 1 ORDER BY credits ASC').all();
}

export function listPrices() {
  const db = ensureCreditSchema();
  return db.prepare('SELECT * FROM ai_credit_prices WHERE enabled = 1 ORDER BY credits ASC').all();
}

export function getPrice(code) {
  const db = ensureCreditSchema();
  return db.prepare('SELECT * FROM ai_credit_prices WHERE code = ? AND enabled = 1').get(String(code || ''));
}

/**
 * Subscription status SSOT.
 * - free basic / basic_byok with NULL expiry: free tier (no monthly grant; pack/admin credits OK)
 * - paid/trial: ACTIVE only if plan_expires_at is set AND in the future
 * - NULL expiry on Pro/Agency/Business/Trial = NOT unlimited (inactive)
 */
export function getSubscriptionStatus(org, plan) {
  const planId = String(plan?.id || org?.plan_id || 'basic');
  const expiresAt = org?.plan_expires_at || null;
  const now = Date.now();
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const hasFutureExpiry = Number.isFinite(expMs) && expMs > now;
  const expired = Number.isFinite(expMs) && expMs <= now;

  if (planId === 'trial') {
    if (hasFutureExpiry) {
      return {
        status: 'active',
        active: true,
        canRefillMonthly: true,
        planId,
        expiresAt,
        reason: 'trial_active',
      };
    }
    return {
      status: expired ? 'expired' : 'inactive',
      active: false,
      canRefillMonthly: false,
      planId,
      expiresAt,
      reason: expired ? 'trial_expired' : 'trial_null_expiry',
    };
  }

  // Free signup Basic (no paid activation): null expiry → free, no monthly
  if (FREE_PLAN_IDS.has(planId) && !expiresAt) {
    return {
      status: 'free',
      active: true,
      canRefillMonthly: false,
      planId,
      expiresAt: null,
      reason: 'free_tier',
    };
  }

  // Paid Basic or any paid/BYOK tier: must have future expiry
  if (hasFutureExpiry) {
    return {
      status: 'active',
      active: true,
      canRefillMonthly: Number(plan?.monthly_credit || 0) > 0,
      planId,
      expiresAt,
      reason: 'subscription_active',
    };
  }

  return {
    status: expired ? 'expired' : 'inactive',
    active: false,
    canRefillMonthly: false,
    planId,
    expiresAt,
    reason: expired ? 'plan_expired' : 'null_expiry_not_unlimited',
  };
}

/**
 * Ensure user has an organization + wallet. Signup = Basic, 0 credit, no monthly grant.
 */
export function ensureOrgForUser(userId) {
  const db = ensureCreditSchema();
  const user = findUserByIdSync(userId);
  if (!user) throw Object.assign(new Error('User not found'), { code: 'USER_NOT_FOUND', status: 401 });

  let orgId = user.org_id || null;
  if (orgId) {
    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    if (org) return hydrateEntitlement(db, org, userId);
  }

  const mem = db.prepare('SELECT org_id FROM org_members WHERE user_id = ? LIMIT 1').get(userId);
  if (mem?.org_id) {
    db.prepare('UPDATE users SET org_id = ? WHERE id = ?').run(mem.org_id, userId);
    const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(mem.org_id);
    return hydrateEntitlement(db, org, userId);
  }

  orgId = newId('org');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO organizations (id, name, owner_user_id, plan_id, plan_expires_at, byok_enabled, created_at)
     VALUES (?, ?, ?, 'basic', NULL, 0, ?)`,
  ).run(orgId, user.email || 'Personal', userId, now);
  db.prepare(`INSERT INTO org_members (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)`).run(
    orgId,
    userId,
    now,
  );
  db.prepare('UPDATE users SET org_id = ?, plan = ? WHERE id = ?').run(orgId, 'basic', userId);

  const mk = monthKey();
  db.prepare(
    `INSERT INTO credit_wallets (org_id, balance, reserved, monthly_used, month_key, reset_at, updated_at)
     VALUES (?, 0, 0, 0, ?, ?, ?)`,
  ).run(orgId, mk, nextMonthResetIso(), now);

  db.prepare(
    `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
     VALUES (?, ?, ?, NULL, 'signup_zero', 0, 0, ?, ?)`,
  ).run(newId('led'), orgId, userId, `Signup basic 0 credit (no paid grant)`, now);

  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
  return hydrateEntitlement(db, org, userId);
}

function findUserByIdSync(userId) {
  const db = ensureCreditSchema();
  const r = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!r) return null;
  return {
    id: r.id,
    email: r.email,
    plan: r.plan,
    org_id: r.org_id,
    is_admin: r.is_admin,
  };
}

function normalizePlanId(plan) {
  const p = String(plan || 'free').toLowerCase();
  if (p === 'free') return 'basic';
  if (p === 'trial') return 'trial';
  if (p.endsWith('_byok')) {
    const base = p.slice(0, -5);
    if (['basic', 'pro', 'agency', 'business'].includes(base)) return p;
  }
  if (['basic', 'pro', 'agency', 'business'].includes(p)) return p;
  if (p === 'u1' || p === 'u3' || p === 'u9') return 'pro';
  return 'basic';
}

function clawExpiredAdminGrants(db, orgId) {
  const now = new Date().toISOString();
  const expired = db
    .prepare(
      `SELECT * FROM credit_admin_grants
       WHERE org_id = ? AND remaining > 0 AND expires_at <= ? AND clawed_at IS NULL`,
    )
    .all(orgId, now);
  if (!expired.length) return;
  const tx = db.transaction(() => {
    for (const g of expired) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(orgId);
      if (!w) continue;
      const claw = Math.min(Number(g.remaining || 0), Math.max(0, Number(w.balance || 0) - Number(w.reserved || 0)));
      const newBal = Number(w.balance || 0) - claw;
      db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(newBal, now, orgId);
      db.prepare(`UPDATE credit_admin_grants SET remaining = 0, clawed_at = ? WHERE id = ?`).run(now, g.id);
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, NULL, 'admin_grant_expired', ?, ?, ?, ?)`,
      ).run(newId('led'), orgId, g.actor_user_id, -claw, newBal, `Expire admin grant ${g.id}`, now);
    }
  });
  tx();
}

function hydrateEntitlement(db, org, userId) {
  clawExpiredAdminGrants(db, org.id);
  rolloverWalletIfNeeded(db, org.id);
  const freshOrg = db.prepare('SELECT * FROM organizations WHERE id = ?').get(org.id) || org;
  const wallet = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(freshOrg.id);
  const plan = getPlan(freshOrg.plan_id);
  const subscription = getSubscriptionStatus(freshOrg, plan);
  const memberCount = db.prepare('SELECT COUNT(*) AS c FROM org_members WHERE org_id = ?').get(freshOrg.id)?.c || 1;
  const activeJobs =
    db
      .prepare(`SELECT COUNT(*) AS c FROM credit_reservations WHERE org_id = ? AND status = 'reserved'`)
      .get(freshOrg.id)?.c || 0;

  let byokOn = false;
  try {
    const row = db.prepare('SELECT use_byok FROM user_api_keys WHERE user_id = ?').get(userId);
    const byokPlanMode = Boolean(plan.byok_allowed) && Number(plan.monthly_credit || 0) === 0;
    byokOn =
      byokPlanMode ||
      (Boolean(row?.use_byok) && Boolean(freshOrg.byok_enabled || plan.byok_allowed));
  } catch {
    byokOn = false;
  }

  return {
    orgId: freshOrg.id,
    org: freshOrg,
    planId: plan.id,
    plan,
    wallet,
    memberCount,
    activeJobs,
    byokAllowed: Boolean(plan.byok_allowed),
    byokEnabled: Boolean(freshOrg.byok_enabled),
    useByok: byokOn,
    available: Math.max(0, (wallet?.balance || 0) - (wallet?.reserved || 0)),
    resetAt: wallet?.reset_at || nextMonthResetIso(),
    subscription,
  };
}

/**
 * Monthly refill — only when subscription ACTIVE and canRefillMonthly.
 * Idempotent per (org_id, month_key).
 */
function rolloverWalletIfNeeded(db, orgId) {
  const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(orgId);
  const org = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
  const plan = getPlan(org?.plan_id);
  const now = new Date().toISOString();
  const mk = monthKey();

  if (!w) {
    db.prepare(
      `INSERT INTO credit_wallets (org_id, balance, reserved, monthly_used, month_key, reset_at, updated_at)
       VALUES (?, 0, 0, 0, ?, ?, ?)`,
    ).run(orgId, mk, nextMonthResetIso(), now);
    return;
  }

  if (w.month_key === mk) return;

  const sub = getSubscriptionStatus(org, plan);
  const grant = sub.canRefillMonthly && sub.active ? Number(plan.monthly_credit || 0) : 0;

  const tx = db.transaction(() => {
    if (grant <= 0) {
      db.prepare(
        `UPDATE credit_wallets SET monthly_used = 0, month_key = ?, reset_at = ?, updated_at = ? WHERE org_id = ?`,
      ).run(mk, nextMonthResetIso(), now, orgId);
      return;
    }

    const ins = db
      .prepare(
        `INSERT OR IGNORE INTO credit_monthly_refills (org_id, month_key, credits, plan_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(orgId, mk, grant, plan.id, now);

    if (ins.changes === 0) {
      db.prepare(
        `UPDATE credit_wallets SET monthly_used = 0, month_key = ?, reset_at = ?, updated_at = ? WHERE org_id = ?`,
      ).run(mk, nextMonthResetIso(), now, orgId);
      return;
    }

    const cur = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(orgId);
    const newBal = (cur.balance || 0) + grant;
    db.prepare(
      `UPDATE credit_wallets SET balance = ?, monthly_used = 0, month_key = ?, reset_at = ?, updated_at = ? WHERE org_id = ?`,
    ).run(newBal, mk, nextMonthResetIso(), now, orgId);
    db.prepare(
      `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
       VALUES (?, ?, NULL, NULL, 'monthly_refill', ?, ?, ?, ?)`,
    ).run(newId('led'), orgId, grant, newBal, `Monthly refill ${plan.id} (${mk})`, now);
  });
  tx();
}

/**
 * Start trial — quota + expiry required. Idempotent by key.
 */
export function startTrial({ userId, days, credits, idempotencyKey, actorUserId = 'system' }) {
  const db = ensureCreditSchema();
  const ent = ensureOrgForUser(userId);
  const idem = String(idempotencyKey || '').trim();
  if (!idem) {
    throw Object.assign(new Error('Bắt buộc idempotencyKey'), { status: 400, code: 'IDEMPOTENCY_REQUIRED' });
  }
  const existing = db.prepare('SELECT * FROM admin_audit_log WHERE idempotency_key = ?').get(idem);
  if (existing) {
    return { ok: true, replay: true, auditId: existing.id };
  }

  const trialDays = Number(days ?? getConfig(db, 'trial_days', '7')) || 7;
  const trialCredits = Number(credits ?? getConfig(db, 'trial_credits', '50')) || 50;
  const plan = getPlan('trial');
  if (!plan) throw Object.assign(new Error('Trial plan missing'), { status: 500 });

  const now = new Date();
  const expires = new Date(now.getTime() + trialDays * 86400_000).toISOString();
  const iso = now.toISOString();

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO admin_audit_log (id, actor_user_id, action, target_type, target_id, reason, idempotency_key, meta_json, created_at)
       VALUES (?, ?, 'start_trial', 'user', ?, ?, ?, ?, ?)`,
    ).run(
      newId('aud'),
      actorUserId,
      userId,
      `Trial ${trialDays}d / ${trialCredits} cr`,
      idem,
      JSON.stringify({ trialDays, trialCredits, expires }),
      iso,
    );
    db.prepare(`UPDATE organizations SET plan_id = 'trial', plan_expires_at = ? WHERE id = ?`).run(expires, ent.orgId);
    db.prepare(`UPDATE users SET plan = 'trial' WHERE id = ?`).run(userId);

    const grantIdem = `trial_grant_${ent.orgId}_${expires.slice(0, 10)}`;
    const prior = db.prepare('SELECT id FROM credit_ledger WHERE note = ?').get(grantIdem);
    if (!prior) {
      const w = db.prepare('SELECT * FROM credit_wallets WHERE org_id = ?').get(ent.orgId);
      const bal = (w?.balance || 0) + trialCredits;
      db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(bal, iso, ent.orgId);
      db.prepare(
        `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
         VALUES (?, ?, ?, NULL, 'trial_grant', ?, ?, ?, ?)`,
      ).run(newId('led'), ent.orgId, userId, trialCredits, bal, grantIdem, iso);
    }
  });
  tx();
  return { ok: true, replay: false, planId: 'trial', expires, credits: trialCredits };
}

export function assertCanStartJob({ userId, priceCode, creditsOverride }) {
  if (isKillSwitchOn()) {
    throw Object.assign(new Error('Hệ thống AI tạm dừng (kill switch). Thử lại sau.'), {
      code: 'KILL_SWITCH',
      status: 503,
    });
  }
  const ent = ensureOrgForUser(userId);
  const sub = ent.subscription || getSubscriptionStatus(ent.org, ent.plan);

  if (!sub.active) {
    const code = sub.status === 'expired' ? 'PLAN_EXPIRED' : 'PLAN_INACTIVE';
    throw Object.assign(
      new Error(
        sub.status === 'expired'
          ? 'Gói đã hết hạn. Gia hạn hoặc mua credit pack.'
          : 'Gói chưa kích hoạt / thiếu ngày hết hạn. Thanh toán hoặc liên hệ admin.',
      ),
      { code, status: 402, subscription: sub },
    );
  }

  const resolved = resolvePriceCodeLocal(priceCode || 'veo_fast_720');
  const price = getPrice(resolved) || getPrice(String(priceCode || '')) || getPrice('veo_fast_720');
  const credits = Number(creditsOverride ?? price?.credits ?? 210);
  if (!price && creditsOverride == null) {
    throw Object.assign(new Error('Không tìm thấy bảng giá credit.'), { code: 'PRICE_MISSING', status: 400 });
  }

  if (ent.memberCount > ent.plan.max_users) {
    throw Object.assign(new Error('Vượt số user của gói. Nâng cấp gói hoặc gỡ thành viên.'), {
      code: 'SEAT_LIMIT',
      status: 403,
    });
  }

  const priceConc = price?.concurrency != null ? Number(price.concurrency) : null;
  const maxConc =
    priceConc != null && Number.isFinite(priceConc) && priceConc > 0
      ? Math.min(ent.plan.max_concurrent, priceConc)
      : ent.plan.max_concurrent;
  if (ent.activeJobs >= maxConc) {
    throw Object.assign(
      new Error(`Đã đạt giới hạn job đồng thời (${maxConc}). Đợi job hiện tại xong.`),
      { code: 'CONCURRENCY_LIMIT', status: 429 },
    );
  }

  checkRateLimit(userId, ent.orgId);
  checkHardLimits(ent.orgId, credits, price);

  const byokPlanMode = Boolean(ent.byokAllowed) && Number(ent.plan?.monthly_credit || 0) === 0;
  if ((ent.useByok && ent.byokAllowed) || byokPlanMode) {
    return { ...ent, credits: 0, price, skipCharge: true, subscription: sub };
  }

  if (ent.available < credits) {
    throw Object.assign(
      new Error(`Không đủ AI Credit (cần ${credits}, còn ${ent.available}). Mua thêm hoặc bật BYOK.`),
      { code: 'INSUFFICIENT_CREDIT', status: 402, need: credits, available: ent.available },
    );
  }

  return { ...ent, credits, price, skipCharge: false, subscription: sub };
}

function checkRateLimit(userId, orgId) {
  const db = ensureCreditSchema();
  const perMin = Number(getConfig(db, 'rate_limit_per_min', '30')) || 30;
  const now = Date.now();
  const window = Math.floor(now / 60_000);
  for (const key of [`u:${userId}:${window}`, `o:${orgId}:${window}`]) {
    const row = db.prepare('SELECT * FROM credit_rate_buckets WHERE bucket_key = ?').get(key);
    if (!row) {
      db.prepare('INSERT INTO credit_rate_buckets (bucket_key, window_start, count) VALUES (?, ?, 1)').run(key, window);
      continue;
    }
    if (row.count >= perMin) {
      throw Object.assign(new Error('Quá nhiều request. Thử lại sau 1 phút.'), {
        code: 'RATE_LIMIT',
        status: 429,
      });
    }
    db.prepare('UPDATE credit_rate_buckets SET count = count + 1 WHERE bucket_key = ?').run(key);
  }
}

function checkHardLimits(orgId, credits, price) {
  const db = ensureCreditSchema();
  const dailyHard = Number(getConfig(db, 'daily_hard_limit_credits', '20000')) || 20000;
  const monthlyHard = Number(getConfig(db, 'monthly_hard_limit_credits', '200000')) || 200000;
  const dayPrefix = new Date().toISOString().slice(0, 10);
  const dayUsed =
    db
      .prepare(
        `SELECT COALESCE(SUM(credits),0) AS s FROM ai_usage_logs WHERE org_id = ? AND status = 'finalized' AND created_at LIKE ?`,
      )
      .get(orgId, `${dayPrefix}%`)?.s || 0;
  if (dayUsed + credits > dailyHard) {
    throw Object.assign(new Error('Đã đạt hard limit credit trong ngày.'), { code: 'DAILY_HARD_LIMIT', status: 429 });
  }
  const w = db.prepare('SELECT monthly_used FROM credit_wallets WHERE org_id = ?').get(orgId);
  if ((w?.monthly_used || 0) + credits > monthlyHard) {
    throw Object.assign(new Error('Đã đạt hard limit credit trong tháng.'), {
      code: 'MONTHLY_HARD_LIMIT',
      status: 429,
    });
  }

  if (price?.code && price.daily_limit != null) {
    const priceDay =
      db
        .prepare(
          `SELECT COALESCE(SUM(credits),0) AS s FROM ai_usage_logs
           WHERE org_id = ? AND price_code = ? AND status = 'finalized' AND created_at LIKE ?`,
        )
        .get(orgId, price.code, `${dayPrefix}%`)?.s || 0;
    if (priceDay + credits > Number(price.daily_limit)) {
      throw Object.assign(new Error(`Đã đạt daily limit cho ${price.code}.`), {
        code: 'PRICE_DAILY_LIMIT',
        status: 429,
      });
    }
  }
  if (price?.code && price.monthly_limit != null) {
    const mk = monthKey();
    const priceMonth =
      db
        .prepare(
          `SELECT COALESCE(SUM(credits),0) AS s FROM ai_usage_logs
           WHERE org_id = ? AND price_code = ? AND status = 'finalized' AND created_at LIKE ?`,
        )
        .get(orgId, price.code, `${mk}%`)?.s || 0;
    if (priceMonth + credits > Number(price.monthly_limit)) {
      throw Object.assign(new Error(`Đã đạt monthly limit cho ${price.code}.`), {
        code: 'PRICE_MONTHLY_LIMIT',
        status: 429,
      });
    }
  }
}

export function detectAnomaly(orgId) {
  const db = ensureCreditSchema();
  const threshold = Number(getConfig(db, 'anomaly_credits_per_hour', '3000')) || 3000;
  const since = new Date(Date.now() - 3600_000).toISOString();
  const used =
    db
      .prepare(
        `SELECT COALESCE(SUM(credits),0) AS s FROM ai_usage_logs WHERE org_id = ? AND created_at >= ? AND status = 'finalized'`,
      )
      .get(orgId, since)?.s || 0;
  return used >= threshold ? { anomaly: true, usedLastHour: used, threshold } : { anomaly: false, usedLastHour: used, threshold };
}

export { getConfig, findUserByIdSync, normalizePlanId };
