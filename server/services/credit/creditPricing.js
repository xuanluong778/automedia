/**
 * AI Cost & Credit SSOT — 1 credit ≈ max 100đ provider cost (configurable).
 * Credits = max(minimumCredit, ceil(unitCost * units * (1+buffer) / creditRate))
 */
import { ensureCreditSchema } from './creditDb.js';
import { getPrice, ensureOrgForUser, listPrices } from './entitlementService.js';

export const DEFAULT_CREDIT_RATE = 100; // VND per credit budget
export const DEFAULT_BUFFER_PCT = 15;

/** Legacy → canonical price codes (routes may still send legacy). */
export const PRICE_ALIASES = Object.freeze({
  prompt_default: 'text_generation',
  seo_default: 'text_generation',
  analysis_default: 'video_analysis',
  tts_default: 'tts',
});

export function resolvePriceCode(code) {
  const c = String(code || '').trim();
  return PRICE_ALIASES[c] || c;
}

export function getSystemCreditRate() {
  const db = ensureCreditSchema();
  const row = db.prepare(`SELECT value FROM credit_system_config WHERE key = 'vnd_per_credit_budget'`).get();
  const n = Number(row?.value || DEFAULT_CREDIT_RATE);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CREDIT_RATE;
}

export function getSystemBufferPct() {
  const db = ensureCreditSchema();
  const row = db.prepare(`SELECT value FROM credit_system_config WHERE key = 'credit_buffer_pct'`).get();
  const n = Number(row?.value ?? DEFAULT_BUFFER_PCT);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_BUFFER_PCT;
}

/**
 * @param {{
 *   unitCostVnd?: number,
 *   units?: number,
 *   bufferPct?: number,
 *   creditRate?: number,
 *   minimumCredit?: number,
 *   flatCredits?: number,
 * }} opts
 */
export function computeCreditsFromCost(opts = {}) {
  if (opts.flatCredits != null && Number.isFinite(Number(opts.flatCredits))) {
    return Math.max(0, Math.ceil(Number(opts.flatCredits)));
  }
  const units = Math.max(1, Number(opts.units) || 1);
  const unitCost = Math.max(0, Number(opts.unitCostVnd) || 0);
  const bufferPct = opts.bufferPct != null ? Number(opts.bufferPct) : getSystemBufferPct();
  const creditRate = opts.creditRate != null ? Number(opts.creditRate) : getSystemCreditRate();
  const minimumCredit = Math.max(0, Number(opts.minimumCredit) || 0);
  const estimated = unitCost * units;
  const withBuffer = estimated * (1 + bufferPct / 100);
  const raw = creditRate > 0 ? Math.ceil(withBuffer / creditRate) : 0;
  return Math.max(minimumCredit, raw);
}

export function loadPriceRow(code) {
  const resolved = resolvePriceCode(code);
  return getPrice(resolved) || getPrice(code) || null;
}

/**
 * Build a quote from SSOT price row + optional units.
 */
export function quotePriceCode(priceCode, { units = 1, cacheHit = false } = {}) {
  if (cacheHit) {
    return {
      ok: true,
      priceCode: resolvePriceCode(priceCode),
      units: 0,
      cacheHit: true,
      estimatedCostVnd: 0,
      reservedCredits: 0,
      bufferPct: getSystemBufferPct(),
      creditRate: getSystemCreditRate(),
      breakdown: [{ priceCode: resolvePriceCode(priceCode), units: 0, credits: 0, note: 'cache_hit' }],
    };
  }
  const row = loadPriceRow(priceCode);
  if (!row) {
    throw Object.assign(new Error(`Không có bảng giá: ${priceCode}`), { code: 'PRICE_MISSING', status: 404 });
  }
  const u = Math.max(1, Number(units) || 1);
  const unitCost = Number(row.unit_cost_vnd != null ? row.unit_cost_vnd : row.provider_cost_vnd) || 0;
  const bufferPct = row.buffer_pct != null ? Number(row.buffer_pct) : getSystemBufferPct();
  const creditRate = row.credit_rate != null ? Number(row.credit_rate) : getSystemCreditRate();
  const minimumCredit = row.minimum_credit != null ? Number(row.minimum_credit) : 1;
  const estimatedCostVnd = unitCost * u;
  const reservedCredits = computeCreditsFromCost({
    unitCostVnd: unitCost,
    units: u,
    bufferPct,
    creditRate,
    minimumCredit,
    // Prefer live formula; fall back to seeded credits * units if unit cost missing
    flatCredits: unitCost > 0 ? undefined : Number(row.credits || 0) * u,
  });
  return {
    ok: true,
    priceCode: row.code,
    label: row.label,
    provider: row.provider,
    model: row.model,
    units: u,
    cacheHit: false,
    unitCostVnd: unitCost,
    estimatedCostVnd,
    bufferPct,
    creditRate,
    minimumCredit,
    reservedCredits,
    breakdown: [
      {
        priceCode: row.code,
        label: row.label,
        units: u,
        unitCostVnd: unitCost,
        credits: reservedCredits,
      },
    ],
  };
}

/**
 * Multi-line quote (e.g. generate-rest = 4× text, flow estimate).
 * @param {Array<{ priceCode: string, units?: number, label?: string }>} lines
 */
export function quoteBreakdown(lines = []) {
  const breakdown = [];
  let estimatedCostVnd = 0;
  let reservedCredits = 0;
  for (const line of lines) {
    const q = quotePriceCode(line.priceCode, { units: line.units || 1 });
    estimatedCostVnd += q.estimatedCostVnd;
    reservedCredits += q.reservedCredits;
    breakdown.push({
      ...q.breakdown[0],
      label: line.label || q.label,
    });
  }
  return {
    ok: true,
    estimatedCostVnd,
    reservedCredits,
    bufferPct: getSystemBufferPct(),
    creditRate: getSystemCreditRate(),
    breakdown,
  };
}

export function quoteForUser(userId, body = {}) {
  const ent = ensureOrgForUser(userId);
  let quote;
  if (Array.isArray(body.lines) && body.lines.length) {
    quote = quoteBreakdown(body.lines);
  } else if (body.tool === 'generate-rest') {
    quote = quoteBreakdown([
      { priceCode: 'text_generation', units: 4, label: 'SEO generate-rest (4 Gemini calls)' },
    ]);
  } else if (body.tool === 'flow') {
    const scenes = Math.max(1, Number(body.scenes) || 1);
    const imagesPerScene = Math.max(0, Number(body.imagesPerScene) || 2);
    const veoCode = body.veoPriceCode || 'veo_fast_1080';
    quote = quoteBreakdown([
      { priceCode: 'text_generation', units: 2, label: 'Prompt + storyboard' },
      { priceCode: 'image_generation', units: scenes * imagesPerScene, label: 'Scene images' },
      { priceCode: veoCode, units: scenes, label: 'Veo per scene' },
    ]);
  } else {
    quote = quotePriceCode(body.priceCode || 'text_generation', {
      units: body.units || 1,
      cacheHit: Boolean(body.cacheHit),
    });
  }

  const available = ent.available;
  const useByok = ent.useByok;
  return {
    ...quote,
    balance: ent.wallet.balance,
    reserved: ent.wallet.reserved,
    available,
    useByok,
    enough: useByok || available >= quote.reservedCredits,
    planId: ent.planId,
  };
}

export function listAdminCostCatalog() {
  const db = ensureCreditSchema();
  return db
    .prepare(
      `SELECT code, label, provider, model, resolution, credits, provider_cost_vnd,
              unit_cost_vnd, buffer_pct, credit_rate, minimum_credit, category, enabled, updated_at
       FROM ai_credit_prices ORDER BY category, credits`,
    )
    .all();
}
