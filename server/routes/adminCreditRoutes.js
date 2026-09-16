import { Router } from 'express';
import { ensureCreditSchema, newId } from '../services/credit/creditDb.js';
import { setConfig, isKillSwitchOn, findUserByIdSync } from '../services/credit/entitlementService.js';
import {
  listOrders,
  listAdminAudit,
  adminGrantWithAudit,
  adminAssignPlanWithAudit,
  verifyAndActivateOrder,
  refundOrder,
} from '../services/credit/paymentService.js';
import { getMarginReport, listAnomalies } from '../services/credit/marginReport.js';
import { isQueueModeEnabled, getQuotaRedis } from '../services/quotaService.js';

function requireAdmin(req, res, next) {
  const u = findUserByIdSync(req.user?.id);
  const adminEmails = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const ok = Boolean(u?.is_admin) || (u?.email && adminEmails.includes(String(u.email).toLowerCase()));
  if (!ok) return res.status(403).json({ error: 'Admin only', code: 'ADMIN_REQUIRED' });
  req.adminUser = u;
  next();
}

function mapErr(res, e) {
  return res.status(e?.status || 400).json({ error: e?.message || 'Error', code: e?.code });
}

export function createAdminCreditRouter() {
  const r = Router();
  r.use(requireAdmin);

  r.get('/report', (req, res) => {
    try {
      res.json({
        ok: true,
        killSwitch: isKillSwitchOn(),
        report: getMarginReport({ fromIso: req.query.from, toIso: req.query.to }),
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/dashboard', async (req, res) => {
    try {
      const report = getMarginReport({ fromIso: req.query.from, toIso: req.query.to });
      const db = ensureCreditSchema();
      const pendingOrders = db.prepare(`SELECT COUNT(*) AS c FROM payment_orders WHERE status = 'pending'`).get()?.c || 0;
      const failedWebhooks =
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM payment_events WHERE signature_ok = 0 AND created_at >= datetime('now','-7 days')`,
          )
          .get()?.c || 0;
      const liability =
        db.prepare(`SELECT COALESCE(SUM(balance - reserved),0) AS avail, COALESCE(SUM(reserved),0) AS reserved FROM credit_wallets`).get() ||
        {};
      let queueHealth = { enabled: isQueueModeEnabled(), redis: false };
      try {
        const redis = getQuotaRedis();
        if (redis) {
          const pong = await redis.ping();
          queueHealth = { enabled: isQueueModeEnabled(), redis: pong === 'PONG' };
        }
      } catch {
        queueHealth = { enabled: isQueueModeEnabled(), redis: false };
      }
      res.json({
        ok: true,
        report,
        pendingOrders,
        failedWebhooks,
        outstandingLiabilityCredits: Number(liability.avail || 0),
        reservedCredits: Number(liability.reserved || 0),
        queueHealth,
        anomalies: listAnomalies(),
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/anomalies', (_req, res) => {
    res.json({ ok: true, anomalies: listAnomalies() });
  });

  r.get('/orders', (req, res) => {
    res.json({ ok: true, orders: listOrders({ status: req.query.status, limit: req.query.limit }) });
  });

  r.get('/audit', (req, res) => {
    res.json({ ok: true, audit: listAdminAudit({ limit: req.query.limit }) });
  });

  r.get('/config', (_req, res) => {
    const db = ensureCreditSchema();
    const rows = db.prepare('SELECT key, value, updated_at FROM credit_system_config').all();
    const prices = db.prepare('SELECT * FROM ai_credit_prices ORDER BY credits').all();
    const plans = db.prepare('SELECT * FROM credit_plans ORDER BY price_vnd').all();
    const packs = db.prepare('SELECT * FROM credit_packs ORDER BY credits').all();
    res.json({ ok: true, config: Object.fromEntries(rows.map((row) => [row.key, row.value])), prices, plans, packs });
  });

  r.post('/config', (req, res) => {
    try {
      const entries = req.body || {};
      for (const [k, v] of Object.entries(entries)) {
        if (
          [
            'kill_switch',
            'rate_limit_per_min',
            'daily_hard_limit_credits',
            'monthly_hard_limit_credits',
            'anomaly_credits_per_hour',
            'vnd_per_credit_budget',
            'credit_buffer_pct',
            'allow_sandbox_pack',
          ].includes(k)
        ) {
          setConfig(k, v);
        }
      }
      res.json({ ok: true });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/ai-cost', async (_req, res) => {
    try {
      const { listAdminCostCatalog, getSystemBufferPct, getSystemCreditRate } = await import(
        '../services/credit/creditPricing.js'
      );
      res.json({
        ok: true,
        creditRate: getSystemCreditRate(),
        bufferPct: getSystemBufferPct(),
        prices: listAdminCostCatalog(),
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/cost-catalog', async (_req, res) => {
    try {
      const { listAdminCostCatalog, getSystemBufferPct, getSystemCreditRate } = await import(
        '../services/credit/creditPricing.js'
      );
      res.json({
        ok: true,
        creditRate: getSystemCreditRate(),
        bufferPct: getSystemBufferPct(),
        prices: listAdminCostCatalog(),
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.put('/prices/:code', (req, res) => {
    try {
      const db = ensureCreditSchema();
      const code = req.params.code;
      const cur = db.prepare('SELECT * FROM ai_credit_prices WHERE code = ?').get(code);
      if (!cur) return res.status(404).json({ error: 'Not found' });
      const b = req.body || {};
      db.prepare(
        `UPDATE ai_credit_prices SET
          label = COALESCE(?, label),
          provider = COALESCE(?, provider),
          model = COALESCE(?, model),
          resolution = COALESCE(?, resolution),
          credits = COALESCE(?, credits),
          provider_cost_vnd = COALESCE(?, provider_cost_vnd),
          unit_cost_vnd = COALESCE(?, unit_cost_vnd),
          buffer_pct = COALESCE(?, buffer_pct),
          credit_rate = COALESCE(?, credit_rate),
          minimum_credit = COALESCE(?, minimum_credit),
          category = COALESCE(?, category),
          enabled = COALESCE(?, enabled),
          daily_limit = ?,
          monthly_limit = ?,
          concurrency = ?,
          updated_at = ?
         WHERE code = ?`,
      ).run(
        b.label ?? null,
        b.provider ?? null,
        b.model ?? null,
        b.resolution ?? null,
        b.credits != null ? Number(b.credits) : null,
        b.provider_cost_vnd != null ? Number(b.provider_cost_vnd) : b.unitCost != null ? Number(b.unitCost) : null,
        b.unit_cost_vnd != null ? Number(b.unit_cost_vnd) : b.unitCost != null ? Number(b.unitCost) : null,
        b.buffer_pct != null ? Number(b.buffer_pct) : b.buffer != null ? Number(b.buffer) : null,
        b.credit_rate != null ? Number(b.credit_rate) : b.creditRate != null ? Number(b.creditRate) : null,
        b.minimum_credit != null ? Number(b.minimum_credit) : b.minimumCredit != null ? Number(b.minimumCredit) : null,
        b.category ?? null,
        b.enabled != null ? (b.enabled ? 1 : 0) : null,
        b.daily_limit != null ? Number(b.daily_limit) : cur.daily_limit,
        b.monthly_limit != null ? Number(b.monthly_limit) : cur.monthly_limit,
        b.concurrency != null ? Number(b.concurrency) : cur.concurrency,
        new Date().toISOString(),
        code,
      );
      res.json({ ok: true, price: db.prepare('SELECT * FROM ai_credit_prices WHERE code = ?').get(code) });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/prices', (req, res) => {
    try {
      const b = req.body || {};
      if (!b.code) return res.status(400).json({ error: 'Thiếu code' });
      const db = ensureCreditSchema();
      const unit = Number(b.unit_cost_vnd ?? b.unitCost ?? b.provider_cost_vnd) || 0;
      db.prepare(
        `INSERT INTO ai_credit_prices
          (code, label, provider, model, resolution, credits, provider_cost_vnd, enabled, daily_limit, monthly_limit, concurrency, updated_at,
           unit_cost_vnd, buffer_pct, credit_rate, minimum_credit, category)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        b.code,
        b.label || b.code,
        b.provider || 'gemini',
        b.model || '',
        b.resolution || '',
        Number(b.credits) || 0,
        unit,
        b.enabled === false ? 0 : 1,
        b.daily_limit ?? null,
        b.monthly_limit ?? null,
        b.concurrency ?? null,
        new Date().toISOString(),
        unit,
        b.buffer_pct ?? b.buffer ?? 15,
        b.credit_rate ?? b.creditRate ?? 100,
        b.minimum_credit ?? b.minimumCredit ?? 1,
        b.category || 'other',
      );
      res.json({ ok: true });
    } catch (e) {
      mapErr(res, e);
    }
  });

  // keep previous handlers below — remove duplicates by cutting old put/post

  r.post('/grant', (req, res) => {
    try {
      const out = adminGrantWithAudit({
        actorUserId: req.user.id,
        orgId: req.body?.orgId,
        credits: req.body?.credits,
        reason: req.body?.reason,
        expiresAt: req.body?.expiresAt,
        idempotencyKey: req.body?.idempotencyKey || req.get('idempotency-key'),
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/assign-plan', (req, res) => {
    try {
      const out = adminAssignPlanWithAudit({
        actorUserId: req.user.id,
        userId: req.body?.userId,
        planId: req.body?.planId,
        days: req.body?.days || 30,
        reason: req.body?.reason,
        idempotencyKey: req.body?.idempotencyKey || req.get('idempotency-key'),
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/orders/:id/verify', (req, res) => {
    try {
      const out = verifyAndActivateOrder({
        orderId: req.params.id,
        amountVnd: req.body?.amountVnd,
        actorUserId: req.user.id,
        reason: req.body?.reason || 'admin_manual_verify',
        idempotencyKey: req.body?.idempotencyKey || `admin_verify_${req.params.id}`,
        skipAmountCheck: Boolean(req.body?.skipAmountCheck),
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/orders/:id/refund', (req, res) => {
    try {
      const out = refundOrder({
        orderId: req.params.id,
        reason: req.body?.reason || 'admin_refund',
        actor: req.user.id,
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/promote-admin', (req, res) => {
    try {
      const email = String(req.body?.email || '').toLowerCase().trim();
      const db = ensureCreditSchema();
      const r2 = db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(email);
      res.json({ ok: true, changes: r2.changes });
    } catch (e) {
      mapErr(res, e);
    }
  });

  void newId;
  return r;
}
