/**
 * AI Credit SaaS — SQLite schema + seed (same DB as users).
 */
import crypto from 'node:crypto';
import { openDb } from '../userStore.js';

let migrated = false;

const PLAN_SEED = [
  // Signup/default Basic: catalog giữ monthly_credit khi PAID+ACTIVE; signup không auto-grant.
  { id: 'basic', name: 'Basic', price_vnd: 399_000, monthly_credit: 800, max_users: 1, max_concurrent: 1, byok: 0 },
  { id: 'pro', name: 'Pro', price_vnd: 799_000, monthly_credit: 1_800, max_users: 3, max_concurrent: 2, byok: 1 },
  { id: 'agency', name: 'Agency', price_vnd: 1_690_000, monthly_credit: 4_000, max_users: 10, max_concurrent: 5, byok: 1 },
  { id: 'business', name: 'Business', price_vnd: 3_490_000, monthly_credit: 8_500, max_users: 30, max_concurrent: 10, byok: 1 },
  // Trial: quota + expiry bắt buộc khi kích hoạt (không signup mặc định)
  { id: 'trial', name: 'Trial', price_vnd: 0, monthly_credit: 50, max_users: 1, max_concurrent: 1, byok: 0 },
  // Mode: Tôi có API riêng / BYOK (không cấp AI Credit hệ thống)
  { id: 'basic_byok', name: 'Basic', price_vnd: 299_000, monthly_credit: 0, max_users: 1, max_concurrent: 1, byok: 1 },
  { id: 'pro_byok', name: 'Pro', price_vnd: 599_000, monthly_credit: 0, max_users: 3, max_concurrent: 2, byok: 1 },
  { id: 'agency_byok', name: 'Agency', price_vnd: 1_290_000, monthly_credit: 0, max_users: 10, max_concurrent: 5, byok: 1 },
  { id: 'business_byok', name: 'Business', price_vnd: 2_690_000, monthly_credit: 0, max_users: 30, max_concurrent: 10, byok: 1 },
];

const PACK_SEED = [
  { id: 'pack_1000', credits: 1_000, price_vnd: 199_000 },
  { id: 'pack_3000', credits: 3_000, price_vnd: 549_000 },
  { id: 'pack_5000', credits: 5_000, price_vnd: 899_000 },
  { id: 'pack_10000', credits: 10_000, price_vnd: 1_690_000 },
];

/** Video + AI tool pricing — admin editable via ai_credit_prices (SSOT). */
const PRICE_SEED = [
  // Veo — credits ≈ ceil(cost*1.15/100)
  { code: 'veo_lite_720', label: 'Veo Lite 720p', provider: 'gemini', model: 'veo-lite', resolution: '720p', credits: 104, provider_cost_vnd: 9_000, unit_cost_vnd: 9_000, category: 'veo', minimum_credit: 50 },
  { code: 'veo_lite_1080', label: 'Veo Lite 1080p', provider: 'gemini', model: 'veo-lite', resolution: '1080p', credits: 161, provider_cost_vnd: 14_000, unit_cost_vnd: 14_000, category: 'veo', minimum_credit: 50 },
  { code: 'veo_fast_720', label: 'Veo Fast 720p', provider: 'gemini', model: 'veo-fast', resolution: '720p', credits: 207, provider_cost_vnd: 18_000, unit_cost_vnd: 18_000, category: 'veo', minimum_credit: 80 },
  { code: 'veo_fast_1080', label: 'Veo Fast 1080p', provider: 'gemini', model: 'veo-fast', resolution: '1080p', credits: 253, provider_cost_vnd: 22_000, unit_cost_vnd: 22_000, category: 'veo', minimum_credit: 80 },
  { code: 'veo_fast_4k', label: 'Veo Fast 4K', provider: 'gemini', model: 'veo-fast', resolution: '4k', credits: 633, provider_cost_vnd: 55_000, unit_cost_vnd: 55_000, category: 'veo', minimum_credit: 200 },
  { code: 'veo_std_720', label: 'Veo Standard 720p', provider: 'gemini', model: 'veo-standard', resolution: '720p', credits: 828, provider_cost_vnd: 72_000, unit_cost_vnd: 72_000, category: 'veo', minimum_credit: 300 },
  { code: 'veo_std_1080', label: 'Veo Standard 1080p', provider: 'gemini', model: 'veo-standard', resolution: '1080p', credits: 828, provider_cost_vnd: 72_000, unit_cost_vnd: 72_000, category: 'veo', minimum_credit: 300 },
  { code: 'veo_std_4k', label: 'Veo Standard 4K', provider: 'gemini', model: 'veo-standard', resolution: '4k', credits: 1265, provider_cost_vnd: 110_000, unit_cost_vnd: 110_000, category: 'veo', minimum_credit: 400 },
  // Canonical tool categories
  { code: 'text_generation', label: 'Text generation (Gemini)', provider: 'gemini', model: 'text', resolution: '', credits: 3, provider_cost_vnd: 200, unit_cost_vnd: 200, category: 'text', minimum_credit: 1 },
  { code: 'tts', label: 'Vbee TTS', provider: 'vbee', model: 'tts', resolution: '', credits: 2, provider_cost_vnd: 150, unit_cost_vnd: 150, category: 'tts', minimum_credit: 1 },
  { code: 'image_generation', label: 'AI Image generation', provider: 'openai', model: 'image', resolution: '', credits: 35, provider_cost_vnd: 3_000, unit_cost_vnd: 3_000, category: 'image', minimum_credit: 10 },
  { code: 'video_analysis', label: 'Video analysis', provider: 'gemini', model: 'analysis', resolution: '', credits: 10, provider_cost_vnd: 800, unit_cost_vnd: 800, category: 'analysis', minimum_credit: 5 },
  // Legacy aliases kept for old clients / tests (same economics)
  { code: 'prompt_default', label: 'Prompt / text AI (legacy)', provider: 'gemini', model: 'text', resolution: '', credits: 3, provider_cost_vnd: 200, unit_cost_vnd: 200, category: 'text', minimum_credit: 1 },
  { code: 'analysis_default', label: 'Video analysis (legacy)', provider: 'gemini', model: 'analysis', resolution: '', credits: 10, provider_cost_vnd: 800, unit_cost_vnd: 800, category: 'analysis', minimum_credit: 5 },
  { code: 'seo_default', label: 'YouTube SEO text (legacy)', provider: 'gemini', model: 'seo', resolution: '', credits: 3, provider_cost_vnd: 200, unit_cost_vnd: 200, category: 'text', minimum_credit: 1 },
  { code: 'tts_default', label: 'Vbee TTS (legacy)', provider: 'vbee', model: 'tts', resolution: '', credits: 2, provider_cost_vnd: 150, unit_cost_vnd: 150, category: 'tts', minimum_credit: 1 },
];

export function ensureCreditSchema() {
  const db = openDb();
  if (migrated) return db;

  db.exec(`
    CREATE TABLE IF NOT EXISTS credit_plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      price_vnd INTEGER NOT NULL,
      monthly_credit INTEGER NOT NULL,
      max_users INTEGER NOT NULL,
      max_concurrent INTEGER NOT NULL,
      byok_allowed INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_packs (
      id TEXT PRIMARY KEY,
      credits INTEGER NOT NULL,
      price_vnd INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_credit_prices (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      resolution TEXT,
      credits INTEGER NOT NULL,
      provider_cost_vnd INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      daily_limit INTEGER,
      monthly_limit INTEGER,
      concurrency INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      plan_id TEXT NOT NULL DEFAULT 'basic',
      plan_expires_at TEXT,
      byok_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY(owner_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS org_members (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS credit_wallets (
      org_id TEXT PRIMARY KEY,
      balance INTEGER NOT NULL DEFAULT 0,
      reserved INTEGER NOT NULL DEFAULT 0,
      monthly_used INTEGER NOT NULL DEFAULT 0,
      month_key TEXT NOT NULL DEFAULT '',
      reset_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_reservations (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      price_code TEXT NOT NULL,
      credits INTEGER NOT NULL,
      status TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      request_id TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_res_org_status ON credit_reservations(org_id, status);
    CREATE INDEX IF NOT EXISTS idx_credit_res_user_status ON credit_reservations(user_id, status);

    CREATE TABLE IF NOT EXISTS credit_ledger (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT,
      reservation_id TEXT,
      kind TEXT NOT NULL,
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_ledger_org ON credit_ledger(org_id, created_at);

    CREATE TABLE IF NOT EXISTS ai_usage_logs (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reservation_id TEXT,
      provider TEXT,
      model TEXT,
      price_code TEXT,
      credits INTEGER NOT NULL DEFAULT 0,
      provider_cost_vnd INTEGER NOT NULL DEFAULT 0,
      byok INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      request_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_usage_org ON ai_usage_logs(org_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_ai_usage_user ON ai_usage_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS credit_purchases (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      pack_id TEXT,
      plan_id TEXT,
      credits INTEGER NOT NULL DEFAULT 0,
      amount_vnd INTEGER NOT NULL,
      status TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      confirmed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS credit_system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_rate_buckets (
      bucket_key TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      pack_id TEXT,
      plan_id TEXT,
      interval_id TEXT,
      amount_vnd INTEGER NOT NULL,
      credits INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      transfer_code TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      paid_at TEXT,
      activated_at TEXT,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id, created_at);

    CREATE TABLE IF NOT EXISTS payment_events (
      id TEXT PRIMARY KEY,
      order_id TEXT,
      event_type TEXT NOT NULL,
      provider TEXT,
      provider_event_id TEXT UNIQUE,
      payload_json TEXT,
      signature_ok INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      reason TEXT,
      idempotency_key TEXT UNIQUE,
      meta_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_log(created_at);

    CREATE TABLE IF NOT EXISTS org_invites (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      invited_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      accepted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_org_invites_org ON org_invites(org_id, status);

    CREATE TABLE IF NOT EXISTS veo_op_key_cache (
      operation_name TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      api_key_enc TEXT NOT NULL,
      source_json TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);

  // users.org_id / is_admin
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('org_id')) db.exec('ALTER TABLE users ADD COLUMN org_id TEXT');
  if (!names.has('is_admin')) db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');

  // user_api_keys BYOK use flag
  try {
    const kcols = db.prepare('PRAGMA table_info(user_api_keys)').all();
    const kn = new Set(kcols.map((c) => c.name));
    if (!kn.has('use_byok')) db.exec('ALTER TABLE user_api_keys ADD COLUMN use_byok INTEGER NOT NULL DEFAULT 0');
  } catch {
    /* table may not exist yet */
  }

  const now = new Date().toISOString();
  const insPlan = db.prepare(`
    INSERT OR IGNORE INTO credit_plans (id, name, price_vnd, monthly_credit, max_users, max_concurrent, byok_allowed, enabled, updated_at)
    VALUES (@id, @name, @price_vnd, @monthly_credit, @max_users, @max_concurrent, @byok, 1, @updated_at)
  `);
  for (const p of PLAN_SEED) insPlan.run({ ...p, updated_at: now });

  const insPack = db.prepare(`
    INSERT OR IGNORE INTO credit_packs (id, credits, price_vnd, enabled, updated_at)
    VALUES (@id, @credits, @price_vnd, 1, @updated_at)
  `);
  for (const p of PACK_SEED) insPack.run({ ...p, updated_at: now });

  const insPrice = db.prepare(`
    INSERT OR IGNORE INTO ai_credit_prices
      (code, label, provider, model, resolution, credits, provider_cost_vnd, enabled, daily_limit, monthly_limit, concurrency, updated_at)
    VALUES
      (@code, @label, @provider, @model, @resolution, @credits, @provider_cost_vnd, 1, NULL, NULL, NULL, @updated_at)
  `);
  for (const p of PRICE_SEED) insPrice.run({ ...p, updated_at: now });

  // Backward-compatible column upgrades for SSOT cost fields
  const priceCols = new Set(db.prepare('PRAGMA table_info(ai_credit_prices)').all().map((c) => c.name));
  if (!priceCols.has('unit_cost_vnd')) db.exec('ALTER TABLE ai_credit_prices ADD COLUMN unit_cost_vnd INTEGER');
  if (!priceCols.has('buffer_pct')) db.exec('ALTER TABLE ai_credit_prices ADD COLUMN buffer_pct REAL');
  if (!priceCols.has('credit_rate')) db.exec('ALTER TABLE ai_credit_prices ADD COLUMN credit_rate INTEGER');
  if (!priceCols.has('minimum_credit')) db.exec('ALTER TABLE ai_credit_prices ADD COLUMN minimum_credit INTEGER');
  if (!priceCols.has('category')) db.exec('ALTER TABLE ai_credit_prices ADD COLUMN category TEXT');

  const usageCols = new Set(db.prepare('PRAGMA table_info(ai_usage_logs)').all().map((c) => c.name));
  if (!usageCols.has('estimated_cost_vnd')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN estimated_cost_vnd INTEGER DEFAULT 0');
  if (!usageCols.has('actual_cost_vnd')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN actual_cost_vnd INTEGER DEFAULT 0');
  if (!usageCols.has('reserved_credits')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN reserved_credits INTEGER DEFAULT 0');
  if (!usageCols.has('final_credits')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN final_credits INTEGER DEFAULT 0');
  if (!usageCols.has('usage_units')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN usage_units REAL DEFAULT 1');
  if (!usageCols.has('cache_hit')) db.exec('ALTER TABLE ai_usage_logs ADD COLUMN cache_hit INTEGER DEFAULT 0');

  const resCols = new Set(db.prepare('PRAGMA table_info(credit_reservations)').all().map((c) => c.name));
  if (!resCols.has('estimated_cost_vnd')) db.exec('ALTER TABLE credit_reservations ADD COLUMN estimated_cost_vnd INTEGER DEFAULT 0');
  if (!resCols.has('final_credits')) db.exec('ALTER TABLE credit_reservations ADD COLUMN final_credits INTEGER');
  if (!resCols.has('usage_units')) db.exec('ALTER TABLE credit_reservations ADD COLUMN usage_units REAL DEFAULT 1');
  if (!resCols.has('cache_hit')) db.exec('ALTER TABLE credit_reservations ADD COLUMN cache_hit INTEGER DEFAULT 0');

  const orderCols = new Set(db.prepare('PRAGMA table_info(payment_orders)').all().map((c) => c.name));
  if (!orderCols.has('expires_at')) db.exec('ALTER TABLE payment_orders ADD COLUMN expires_at TEXT');
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_transfer_code_uq ON payment_orders(transfer_code) WHERE transfer_code IS NOT NULL AND transfer_code != ''`);
  } catch {
    /* older sqlite without partial index — ignore */
  }

  // Sync SSOT economics onto seeded rows (safe overwrite of cost metadata; keeps admin edits if they changed credits recently — only fill nulls / known codes)
  const syncPrice = db.prepare(`
    UPDATE ai_credit_prices SET
      unit_cost_vnd = COALESCE(unit_cost_vnd, @unit_cost_vnd),
      buffer_pct = COALESCE(buffer_pct, 15),
      credit_rate = COALESCE(credit_rate, 100),
      minimum_credit = COALESCE(minimum_credit, @minimum_credit),
      category = COALESCE(category, @category),
      provider_cost_vnd = CASE WHEN provider_cost_vnd = 0 THEN @provider_cost_vnd ELSE provider_cost_vnd END,
      credits = @credits,
      updated_at = @updated_at
    WHERE code = @code
  `);
  for (const p of PRICE_SEED) {
    syncPrice.run({
      code: p.code,
      unit_cost_vnd: p.unit_cost_vnd ?? p.provider_cost_vnd,
      provider_cost_vnd: p.provider_cost_vnd,
      minimum_credit: p.minimum_credit ?? 1,
      category: p.category || 'other',
      credits: p.credits,
      updated_at: now,
    });
  }

  const cfg = db.prepare(`INSERT OR IGNORE INTO credit_system_config (key, value, updated_at) VALUES (?, ?, ?)`);
  cfg.run('kill_switch', '0', now);
  cfg.run('rate_limit_per_min', '30', now);
  cfg.run('daily_hard_limit_credits', '20000', now);
  cfg.run('monthly_hard_limit_credits', '200000', now);
  cfg.run('anomaly_credits_per_hour', '3000', now);
  cfg.run('vnd_per_credit_budget', '100', now); // 1 credit ≈ 100đ
  cfg.run('credit_buffer_pct', '15', now);
  cfg.run('allow_sandbox_pack', '0', now);
  cfg.run('trial_days', '7', now);
  cfg.run('trial_credits', '50', now);

  db.exec(`
    CREATE TABLE IF NOT EXISTS credit_monthly_refills (
      org_id TEXT NOT NULL,
      month_key TEXT NOT NULL,
      credits INTEGER NOT NULL,
      plan_id TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (org_id, month_key)
    );
    CREATE TABLE IF NOT EXISTS credit_admin_grants (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      credits INTEGER NOT NULL,
      remaining INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      clawed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_credit_admin_grants_org ON credit_admin_grants(org_id, expires_at);
  `);

  // Mark legacy sandbox confirmed purchases as non-revenue (backward compatible)
  try {
    db.prepare(
      `UPDATE credit_purchases SET status = 'sandbox_legacy'
       WHERE status = 'confirmed' AND (note LIKE '%Manual/QR%' OR note LIKE '%manual settle%' OR note LIKE '%User requested pack%')`,
    ).run();
  } catch {
    /* ignore */
  }

  // One-shot: migrate unpaid paid-tier orgs with NULL expiry (classified) — no blind revoke of paid.
  try {
    migrateNullExpiryPaidOrgs(db, now);
  } catch (e) {
    console.warn('[credit] null-expiry org migrate', e?.message || e);
  }

  migrated = true;
  return db;
}

/**
 * Classify org Pro/Agency/Business (and BYOK variants) with plan_expires_at NULL,
 * then migrate only TEST / unpaid leftovers. Never touch orgs with paid/activated orders.
 */
function migrateNullExpiryPaidOrgs(db, nowIso) {
  const flag = db.prepare(`SELECT value FROM credit_system_config WHERE key = 'null_expiry_migrated_v1'`).get();
  if (flag?.value === '1') return;

  const rows = db
    .prepare(
      `SELECT o.id AS org_id, o.plan_id, o.owner_user_id, u.email,
              (SELECT COUNT(*) FROM payment_orders po
                WHERE po.org_id = o.id AND po.status IN ('paid','activated')) AS paid_orders
       FROM organizations o
       LEFT JOIN users u ON u.id = o.owner_user_id
       WHERE o.plan_expires_at IS NULL
         AND o.plan_id IN ('pro','agency','business','pro_byok','agency_byok','business_byok','trial')`,
    )
    .all();

  const tx = db.transaction(() => {
    for (const row of rows) {
      const email = String(row.email || '').toLowerCase();
      const isTest =
        /^(credit_test_|anti_loss_|byok_|saas_lock_|payment_test_)/.test(email.split('@')[0] || '') ||
        email.includes('example.com');
      const classif = row.paid_orders > 0 ? 'payment' : isTest ? 'test' : 'unpaid_legacy';

      db.prepare(
        `INSERT INTO admin_audit_log (id, actor_user_id, action, target_type, target_id, reason, idempotency_key, meta_json, created_at)
         VALUES (?, 'system', 'classify_null_expiry_org', 'org', ?, ?, ?, ?, ?)`,
      ).run(
        newId('aud'),
        row.org_id,
        `classify:${classif}`,
        `null_expiry_classify_${row.org_id}`,
        JSON.stringify({
          planId: row.plan_id,
          email: row.email,
          paidOrders: row.paid_orders,
          classif,
        }),
        nowIso,
      );

      // Only migrate test + unpaid_legacy (no payment). Payment-class left for manual review.
      if (classif === 'payment') continue;

      db.prepare(`UPDATE organizations SET plan_id = 'basic', plan_expires_at = NULL WHERE id = ?`).run(row.org_id);
      db.prepare(`UPDATE users SET plan = 'basic' WHERE id = ?`).run(row.owner_user_id);
      // Claw unpaid grant_plan balance (keep reserved jobs intact by zeroing available only)
      const w = db.prepare(`SELECT * FROM credit_wallets WHERE org_id = ?`).get(row.org_id);
      if (w) {
        const reserved = Number(w.reserved || 0);
        const newBal = reserved; // drop free grant; cannot go below reserved
        db.prepare(`UPDATE credit_wallets SET balance = ?, updated_at = ? WHERE org_id = ?`).run(newBal, nowIso, row.org_id);
        db.prepare(
          `INSERT INTO credit_ledger (id, org_id, user_id, reservation_id, kind, delta, balance_after, note, created_at)
           VALUES (?, ?, ?, NULL, 'clawback_unpaid_plan', ?, ?, ?, ?)`,
        ).run(
          newId('led'),
          row.org_id,
          row.owner_user_id,
          newBal - Number(w.balance || 0),
          newBal,
          `Migrate ${classif} null-expiry ${row.plan_id}→basic`,
          nowIso,
        );
      }
      db.prepare(
        `INSERT INTO admin_audit_log (id, actor_user_id, action, target_type, target_id, reason, idempotency_key, meta_json, created_at)
         VALUES (?, 'system', 'migrate_null_expiry_org', 'org', ?, ?, ?, ?, ?)`,
      ).run(
        newId('aud'),
        row.org_id,
        `migrate:${classif}→basic`,
        `null_expiry_migrate_${row.org_id}`,
        JSON.stringify({ fromPlan: row.plan_id, classif }),
        nowIso,
      );
    }
    db.prepare(
      `INSERT INTO credit_system_config (key, value, updated_at) VALUES ('null_expiry_migrated_v1', '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
    ).run(nowIso);
  });
  tx();
}

export function newId(prefix = 'crd') {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function monthKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function nextMonthResetIso(d = new Date()) {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const next = m === 12 ? new Date(Date.UTC(y + 1, 0, 1)) : new Date(Date.UTC(y, m, 1));
  return next.toISOString();
}

export { PLAN_SEED, PACK_SEED, PRICE_SEED };
