import { Router } from 'express';
import {
  getCreditSummary,
  reserveCredits,
  finalizeReservation,
  releaseReservation,
  confirmPackPurchase,
} from '../services/credit/creditLedger.js';
import {
  listPlans,
  listPacks,
  listPrices,
  ensureOrgForUser,
  setConfig,
} from '../services/credit/entitlementService.js';
import { ensureCreditSchema } from '../services/credit/creditDb.js';
import { encryptString, decryptString } from '../services/userApiKeysService.js';
import { createPaymentOrder, isSandboxPackPurchaseAllowed, getPaymentOrderForUser } from '../services/credit/paymentService.js';

function mapErr(res, e) {
  const status = e?.status || 400;
  return res.status(status).json({ error: e?.message || 'Credit error', code: e?.code || 'CREDIT_ERROR' });
}

export function createCreditRouter() {
  const r = Router();

  r.get('/summary', (req, res) => {
    try {
      const summary = getCreditSummary(req.user.id);
      res.json({ ok: true, ...summary });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/catalog', (_req, res) => {
    res.json({
      ok: true,
      plans: listPlans(),
      packs: listPacks(),
      prices: listPrices(),
    });
  });

  r.post('/quote', async (req, res) => {
    try {
      const { quoteForUser } = await import('../services/credit/creditPricing.js');
      const quote = quoteForUser(req.user.id, req.body || {});
      res.json({
        ok: true,
        estimatedCredit: quote.reservedCredits,
        balance: quote.balance,
        available: quote.available,
        reserved: quote.reserved,
        enough: quote.enough,
        useByok: quote.useByok,
        breakdown: quote.breakdown,
        estimatedCostVnd: quote.estimatedCostVnd,
        bufferPct: quote.bufferPct,
        creditRate: quote.creditRate,
        priceCode: quote.priceCode,
        planId: quote.planId,
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/estimate', async (req, res) => {
    try {
      const { quoteForUser } = await import('../services/credit/creditPricing.js');
      const quote = quoteForUser(req.user.id, {
        priceCode: req.body?.priceCode || 'veo_fast_720',
        units: req.body?.units || 1,
        cacheHit: Boolean(req.body?.cacheHit),
        tool: req.body?.tool,
        lines: req.body?.lines,
        scenes: req.body?.scenes,
        imagesPerScene: req.body?.imagesPerScene,
        veoPriceCode: req.body?.veoPriceCode,
      });
      res.json({
        ok: true,
        priceCode: quote.priceCode || req.body?.priceCode,
        credits: quote.reservedCredits,
        estimatedCredit: quote.reservedCredits,
        available: quote.available,
        enough: quote.enough,
        useByok: quote.useByok,
        breakdown: quote.breakdown,
        balance: quote.balance,
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/reserve', (req, res) => {
    try {
      const out = reserveCredits({
        userId: req.user.id,
        idempotencyKey: req.body?.idempotencyKey || req.get('idempotency-key'),
        priceCode: req.body?.priceCode,
        creditsOverride: req.body?.credits,
        provider: req.body?.provider,
        model: req.body?.model,
        requestId: req.body?.requestId,
        meta: req.body?.meta,
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/finalize', (req, res) => {
    try {
      const out = finalizeReservation(req.body?.reservationId, {
        requestId: req.body?.requestId,
        userId: req.user.id,
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/release', (req, res) => {
    try {
      const out = releaseReservation(req.body?.reservationId, {
        reason: req.body?.reason,
        userId: req.user.id,
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/packs/order', (req, res) => {
    try {
      const out = createPaymentOrder({
        userId: req.user.id,
        kind: 'pack',
        packId: req.body?.packId,
        idempotencyKey: req.body?.idempotencyKey || req.get('idempotency-key'),
      });
      res.status(201).json({
        ...out,
        message: 'Đơn chờ thanh toán. Credit chỉ được cộng sau khi payment VERIFIED/PAID.',
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/plans/order', (req, res) => {
    try {
      const out = createPaymentOrder({
        userId: req.user.id,
        kind: 'plan',
        planId: req.body?.planId,
        intervalId: req.body?.intervalId || 'month',
        idempotencyKey: req.body?.idempotencyKey || req.get('idempotency-key'),
      });
      res.status(201).json({
        ...out,
        message: 'Đơn gói chờ thanh toán. Gói chỉ kích hoạt sau khi payment VERIFIED/PAID.',
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  /** Poll SePay/order status for checkout modal (owner only). */
  r.get('/orders/:id', (req, res) => {
    try {
      const out = getPaymentOrderForUser(req.params.id, req.user.id);
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/packs/purchase', (req, res) => {
    try {
      if (!isSandboxPackPurchaseAllowed()) {
        return res.status(403).json({
          error: 'Sandbox mua credit đã tắt. Dùng POST /api/credit/packs/order rồi thanh toán.',
          code: 'SANDBOX_PACK_DISABLED',
        });
      }
      const out = confirmPackPurchase({
        userId: req.user.id,
        packId: req.body?.packId,
        note: req.body?.note || 'Sandbox explicit',
        allowSandbox: true,
      });
      res.json(out);
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.get('/byok', (req, res) => {
    try {
      const ent = ensureOrgForUser(req.user.id);
      const db = ensureCreditSchema();
      const row = db.prepare('SELECT use_byok, gemini_ct FROM user_api_keys WHERE user_id = ?').get(req.user.id);
      res.json({
        ok: true,
        byokAllowed: ent.byokAllowed,
        byokEnabledOrg: ent.byokEnabled,
        useByok: Boolean(row?.use_byok) && ent.byokAllowed,
        hasGeminiKey: Boolean(row?.gemini_ct),
      });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/byok', (req, res) => {
    try {
      const ent = ensureOrgForUser(req.user.id);
      if (!ent.byokAllowed) {
        return res.status(403).json({ error: 'Gói hiện tại không hỗ trợ BYOK. Nâng cấp Pro+.', code: 'BYOK_NOT_ALLOWED' });
      }
      const useByok = Boolean(req.body?.useByok);
      const db = ensureCreditSchema();
      const now = new Date().toISOString();
      const existing = db.prepare('SELECT user_id FROM user_api_keys WHERE user_id = ?').get(req.user.id);
      if (!existing) {
        db.prepare(`INSERT INTO user_api_keys (user_id, updated_at, use_byok) VALUES (?, ?, ?)`).run(
          req.user.id,
          now,
          useByok ? 1 : 0,
        );
      } else {
        db.prepare(`UPDATE user_api_keys SET use_byok = ?, updated_at = ? WHERE user_id = ?`).run(
          useByok ? 1 : 0,
          now,
          req.user.id,
        );
      }
      if (useByok) {
        db.prepare(`UPDATE organizations SET byok_enabled = 1 WHERE id = ?`).run(ent.orgId);
      }
      res.json({ ok: true, useByok });
    } catch (e) {
      mapErr(res, e);
    }
  });

  r.post('/byok/test', async (req, res) => {
    try {
      const ent = ensureOrgForUser(req.user.id);
      if (!ent.byokAllowed) return res.status(403).json({ error: 'BYOK không được phép', code: 'BYOK_NOT_ALLOWED' });
      const db = ensureCreditSchema();
      const row = db.prepare('SELECT gemini_ct FROM user_api_keys WHERE user_id = ?').get(req.user.id);
      if (!row?.gemini_ct) return res.status(400).json({ error: 'Chưa lưu Gemini key.', code: 'NO_KEY' });
      let key = '';
      try {
        key = decryptString(row.gemini_ct);
      } catch {
        return res.status(500).json({ error: 'Không giải mã được key (thiếu USER_KEYS_MASTER_KEY).' });
      }
      if (!key) return res.status(400).json({ error: 'Key trống.' });
      const r2 = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
      if (!r2.ok) {
        return res.status(400).json({ ok: false, error: 'Key không kết nối được Gemini.', status: r2.status });
      }
      res.json({ ok: true, message: 'Kết nối Gemini thành công.' });
    } catch (e) {
      mapErr(res, e);
    }
  });

  void encryptString;
  void setConfig;
  return r;
}
