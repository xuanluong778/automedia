import { ensureCreditSchema } from './creditDb.js';

/**
 * Margin / usage analytics — revenue ONLY from paid/activated payments (no sandbox).
 */
export function getMarginReport({ fromIso, toIso } = {}) {
  const db = ensureCreditSchema();
  const from = fromIso || new Date(Date.now() - 30 * 86400_000).toISOString();
  const to = toIso || new Date().toISOString();

  const usage = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN byok = 0 THEN credits ELSE 0 END),0) AS credits_system,
         COALESCE(SUM(CASE WHEN byok = 1 THEN credits ELSE 0 END),0) AS credits_byok,
         COALESCE(SUM(CASE WHEN byok = 0 THEN provider_cost_vnd ELSE 0 END),0) AS api_cost_vnd,
         COUNT(*) AS jobs
       FROM ai_usage_logs
       WHERE status = 'finalized' AND created_at >= ? AND created_at <= ?`,
    )
    .get(from, to);

  const revenue = db
    .prepare(
      `SELECT COALESCE(SUM(amount_vnd),0) AS revenue_vnd
       FROM payment_orders
       WHERE status IN ('paid','activated') AND COALESCE(activated_at, paid_at, created_at) >= ? AND COALESCE(activated_at, paid_at, created_at) <= ?`,
    )
    .get(from, to);

  const creditSold = db
    .prepare(
      `SELECT COALESCE(SUM(credits),0) AS credits
       FROM payment_orders
       WHERE kind = 'pack' AND status = 'activated' AND activated_at >= ? AND activated_at <= ?`,
    )
    .get(from, to);

  const purchaseLegacy = db
    .prepare(
      `SELECT COALESCE(SUM(amount_vnd),0) AS revenue_vnd
       FROM credit_purchases
       WHERE status = 'paid' AND COALESCE(confirmed_at, created_at) >= ? AND COALESCE(confirmed_at, created_at) <= ?`,
    )
    .get(from, to);

  const budgetRow = db.prepare(`SELECT value FROM credit_system_config WHERE key = 'vnd_per_credit_budget'`).get();
  const vndPerCredit = Number(budgetRow?.value || 100) || 100;
  const internalBudget = (usage.credits_system || 0) * vndPerCredit;
  const apiCost = usage.api_cost_vnd || 0;
  // Prefer payment_orders; include paid credit_purchases that mirror activated orders without double-count when possible
  const rev = Math.max(revenue.revenue_vnd || 0, purchaseLegacy.revenue_vnd || 0);
  // If both tables have data for same period, payment_orders is source of truth
  const revenueVnd = revenue.revenue_vnd || 0;
  const marginVnd = revenueVnd - apiCost;
  const marginPct = revenueVnd > 0 ? Math.round((marginVnd / revenueVnd) * 1000) / 10 : null;

  const topUsers = db
    .prepare(
      `SELECT user_id, SUM(credits) AS credits, SUM(provider_cost_vnd) AS cost_vnd, COUNT(*) AS jobs
       FROM ai_usage_logs
       WHERE status = 'finalized' AND created_at >= ? AND created_at <= ?
       GROUP BY user_id
       ORDER BY cost_vnd DESC
       LIMIT 20`,
    )
    .all(from, to);

  const topOrgs = db
    .prepare(
      `SELECT org_id, SUM(credits) AS credits, SUM(provider_cost_vnd) AS cost_vnd, COUNT(*) AS jobs
       FROM ai_usage_logs
       WHERE status = 'finalized' AND created_at >= ? AND created_at <= ?
       GROUP BY org_id
       ORDER BY cost_vnd DESC
       LIMIT 20`,
    )
    .all(from, to);

  const byModel = db
    .prepare(
      `SELECT COALESCE(model,'(unknown)') AS model, COALESCE(provider,'(unknown)') AS provider,
              SUM(credits) AS credits, SUM(provider_cost_vnd) AS cost_vnd, COUNT(*) AS jobs
       FROM ai_usage_logs
       WHERE status = 'finalized' AND created_at >= ? AND created_at <= ?
       GROUP BY provider, model
       ORDER BY credits DESC`,
    )
    .all(from, to);

  const topExpensiveTools = db
    .prepare(
      `SELECT COALESCE(price_code,'(unknown)') AS priceCode,
              COALESCE(provider,'(unknown)') AS provider,
              COALESCE(model,'(unknown)') AS model,
              SUM(credits) AS creditsConsumed,
              SUM(COALESCE(actual_cost_vnd, provider_cost_vnd, 0)) AS providerCostVnd,
              SUM(COALESCE(estimated_cost_vnd, 0)) AS estimatedCostVnd,
              COUNT(*) AS jobs
       FROM ai_usage_logs
       WHERE status = 'finalized' AND byok = 0 AND created_at >= ? AND created_at <= ?
       GROUP BY price_code, provider, model
       ORDER BY providerCostVnd DESC
       LIMIT 25`,
    )
    .all(from, to);

  const costPerUser = topUsers.map((u) => ({
    userId: u.user_id,
    credits: u.credits,
    costVnd: u.cost_vnd,
    jobs: u.jobs,
    costPerJob: u.jobs ? Math.round((u.cost_vnd || 0) / u.jobs) : 0,
  }));

  const costPerOrg = topOrgs.map((o) => ({
    orgId: o.org_id,
    credits: o.credits,
    costVnd: o.cost_vnd,
    jobs: o.jobs,
    costPerJob: o.jobs ? Math.round((o.cost_vnd || 0) / o.jobs) : 0,
  }));

  // Under-meter: finalized jobs where reserved credits look too low vs estimated provider cost
  // (credits * rate < estimated_cost * 0.85) OR zero credit on non-byok non-cache jobs with cost
  const underMeterAlerts = db
    .prepare(
      `SELECT id, user_id, org_id, price_code, provider, model, credits,
              COALESCE(estimated_cost_vnd,0) AS estimated_cost_vnd,
              COALESCE(actual_cost_vnd, provider_cost_vnd, 0) AS provider_cost_vnd,
              COALESCE(cache_hit,0) AS cache_hit, created_at
       FROM ai_usage_logs
       WHERE status = 'finalized' AND byok = 0 AND COALESCE(cache_hit,0) = 0
         AND created_at >= ? AND created_at <= ?
         AND (
           (COALESCE(estimated_cost_vnd, provider_cost_vnd, 0) > 0 AND credits * ? < COALESCE(estimated_cost_vnd, provider_cost_vnd, 0) * 0.85)
           OR (credits = 0 AND COALESCE(estimated_cost_vnd, provider_cost_vnd, 0) > 0)
         )
       ORDER BY provider_cost_vnd DESC
       LIMIT 50`,
    )
    .all(from, to, vndPerCredit);

  const failedPayments =
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM payment_orders WHERE status IN ('failed','cancelled','refunded') AND updated_at >= ? AND updated_at <= ?`,
      )
      .get(from, to)?.c || 0;

  return {
    from,
    to,
    creditsSystemUsed: usage.credits_system || 0,
    creditsConsumed: usage.credits_system || 0,
    creditsByokTracked: usage.credits_byok || 0,
    creditsSold: creditSold.credits || 0,
    jobs: usage.jobs || 0,
    apiCostVnd: apiCost,
    providerCostVnd: apiCost,
    revenueVnd,
    legacyPaidPurchasesVnd: purchaseLegacy.revenue_vnd || 0,
    internalBudgetVnd: internalBudget,
    marginVnd,
    marginPct,
    grossMarginVnd: marginVnd,
    grossMargin: marginVnd,
    failedPayments,
    topUsers,
    topOrgs,
    costPerUser,
    costPerOrg,
    byModel,
    topExpensiveTools,
    underMeterAlerts,
    excludedSandbox: true,
  };
}

export function listAnomalies() {
  const db = ensureCreditSchema();
  const threshold =
    Number(db.prepare(`SELECT value FROM credit_system_config WHERE key = 'anomaly_credits_per_hour'`).get()?.value || 3000) ||
    3000;
  const since = new Date(Date.now() - 3600_000).toISOString();
  return db
    .prepare(
      `SELECT org_id, user_id, SUM(credits) AS credits
       FROM ai_usage_logs
       WHERE status = 'finalized' AND created_at >= ?
       GROUP BY org_id, user_id
       HAVING SUM(credits) >= ?
       ORDER BY credits DESC`,
    )
    .all(since, threshold)
    .map((r) => ({ ...r, threshold }));
}
