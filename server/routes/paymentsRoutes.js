import { Router } from 'express';
import {
  processPaymentWebhook,
  processSepayWebhook,
  createPaymentOrder,
  listOrders,
} from '../services/credit/paymentService.js';

/**
 * Public payment webhooks (HMAC) — authenticated order create is on /api/credit.
 */
export function createPaymentsRouter() {
  const r = Router();

  /** Legacy Automedia HMAC webhook */
  r.post('/webhook', (req, res) => {
    try {
      const raw =
        typeof req.rawBody === 'string'
          ? req.rawBody
          : Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : JSON.stringify(req.body || {});
      const payload = typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(raw || '{}');
      const sig = req.get('x-automedia-signature') || req.get('x-signature') || '';
      const out = processPaymentWebhook({
        rawBody: raw,
        signature: sig,
        payload,
        skipSignature: process.env.PAYMENT_WEBHOOK_SKIP_SIG === '1' && process.env.NODE_ENV !== 'production',
      });
      res.json(out);
    } catch (e) {
      res.status(e?.status || 400).json({ error: e?.message || 'Webhook error', code: e?.code, success: false });
    }
  });

  /**
   * SePay official webhook URL — attach in SePay dashboard:
   * https://automedia.vn/api/payments/sepay/webhook
   */
  r.post('/sepay/webhook', (req, res) => {
    try {
      const raw =
        typeof req.rawBody === 'string'
          ? req.rawBody
          : Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : JSON.stringify(req.body || {});
      const payload = typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(raw || '{}');
      const signature = req.get('x-sepay-signature') || '';
      const timestamp = req.get('x-sepay-timestamp') || '';
      const out = processSepayWebhook({
        rawBody: raw,
        signature,
        timestamp,
        payload,
        skipSignature: process.env.SEPAY_WEBHOOK_SKIP_SIG === '1' && process.env.NODE_ENV !== 'production',
      });
      // SePay expects HTTP 200 + { success: true }
      res.json({ success: true, ...out });
    } catch (e) {
      res.status(e?.status || 400).json({
        success: false,
        error: e?.message || 'SePay webhook error',
        code: e?.code,
      });
    }
  });

  return r;
}

export { createPaymentOrder, listOrders };
