/**
 * SaaS pricing SSOT — dual mode: BYOK (own API) vs hosted (AutoMedia API + Credit).
 * Quotas/prices come from credit_plans / credit_packs in DB — presentation metadata only here.
 */
import { listPlans, listPacks } from './entitlementService.js';

export const BILLING_INTERVALS = [
  { id: 'month', label: 'Tháng', months: 1, discountPct: 0 },
  { id: 'semiannual', label: '6 tháng', months: 6, discountPct: 10 },
  { id: 'annual', label: 'Năm', months: 12, discountPct: 20 },
];

export const CREDIT_USAGE_NOTE =
  'AI Credit dùng cho các tác vụ tạo video AI. Mức Credit tiêu thụ phụ thuộc model, độ phân giải và thời lượng video.';

const MODE_BYOK = {
  id: 'byok',
  label: 'Tôi có API riêng',
  shortLabel: 'API riêng',
  note: 'Bạn tự thanh toán chi phí API trực tiếp cho nhà cung cấp. AutoMedia không trừ AI Credit.',
  showCreditPacks: false,
  planIds: ['basic_byok', 'pro_byok', 'agency_byok', 'business_byok'],
};

const MODE_HOSTED = {
  id: 'hosted',
  label: 'Dùng API AutoMedia',
  shortLabel: 'API AutoMedia',
  note: 'Không cần API Key. AutoMedia cung cấp API và AI Credit hàng tháng.',
  showCreditPacks: true,
  planIds: ['basic', 'pro', 'agency', 'business'],
};

/** Marketing metadata by plan id — numeric quotas always from DB row. */
const PLAN_META = {
  basic: {
    badge: null,
    highlight: false,
    cta: 'Bắt đầu',
    queueLabel: 'Queue tiêu chuẩn',
    sort: 1,
    extrasHosted: ['Tạo video AI', 'Lưu video', 'Auto Update Desktop'],
    extrasByok: ['Kết nối API riêng', 'Không trừ AI Credit hệ thống', 'Tạo & lưu video', 'Auto Update Desktop'],
  },
  pro: {
    badge: 'Phổ biến nhất',
    highlight: true,
    cta: 'Nâng cấp Pro',
    queueLabel: 'Ưu tiên queue',
    sort: 2,
    extrasHosted: ['Tất cả tính năng Basic', 'Ưu tiên queue'],
    extrasByok: ['BYOK', 'Ưu tiên queue', 'Tất cả tính năng Basic'],
  },
  agency: {
    badge: null,
    highlight: false,
    cta: 'Chọn Agency',
    queueLabel: 'Queue ưu tiên cao',
    sort: 3,
    extrasHosted: ['Quản lý nhiều thành viên', 'Báo cáo usage'],
    extrasByok: ['BYOK', 'Usage report', 'Quản lý nhiều thành viên'],
  },
  business: {
    badge: null,
    highlight: false,
    cta: 'Chọn Business',
    queueLabel: 'Queue ưu tiên cao nhất',
    sort: 4,
    extrasHosted: ['Usage/report nâng cao', 'Hỗ trợ ưu tiên'],
    extrasByok: ['BYOK', 'Queue ưu tiên cao nhất', 'Advanced report', 'Hỗ trợ ưu tiên'],
  },
};

function fmtNum(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

function tierOf(planId) {
  return String(planId || '').replace(/_byok$/, '');
}

function buildPlanFeatures(plan, meta, modeId) {
  const users = Number(plan.max_users) || 1;
  const credits = Number(plan.monthly_credit) || 0;
  const jobs = Number(plan.max_concurrent) || 1;
  const isByok = modeId === 'byok';

  const features = [
    { id: 'users', label: `${fmtNum(users)} user`, included: true },
    { id: 'jobs', label: `${fmtNum(jobs)} job đồng thời`, included: true },
  ];

  if (isByok) {
    features.push({ id: 'byok', label: 'Kết nối API riêng (BYOK)', included: true });
    features.push({ id: 'credits', label: 'Không sử dụng/trừ AI Credit hệ thống', included: true });
  } else {
    features.push({
      id: 'credits',
      label: `${fmtNum(credits)} AI Credit/tháng`,
      included: true,
    });
    features.push({
      id: 'api',
      label: plan.byok_allowed ? 'API AutoMedia (+ BYOK tùy chọn Pro+)' : 'API AutoMedia',
      included: true,
    });
  }

  features.push({ id: 'queue', label: meta.queueLabel, included: true });

  const extras = isByok ? meta.extrasByok || [] : meta.extrasHosted || [];
  for (const extra of extras) {
    // avoid duplicating lines already covered
    if (isByok && /byok|api riêng|không.*credit/i.test(extra) && features.some((f) => /BYOK|Credit hệ thống/i.test(f.label))) {
      if (/^BYOK$/i.test(extra) || /Kết nối API riêng/i.test(extra) || /Không trừ/i.test(extra)) continue;
    }
    features.push({ id: `extra_${extra}`, label: extra, included: true });
  }
  return features;
}

export function priceForInterval(priceVndMonthly, interval) {
  const months = Number(interval?.months) || 1;
  const discount = Number(interval?.discountPct) || 0;
  const raw = Number(priceVndMonthly || 0) * months;
  return Math.round(raw * (1 - discount / 100));
}

function buildComparison(plans, modeId) {
  const byId = Object.fromEntries(plans.map((p) => [p.id, p]));
  const ids = plans.map((p) => p.id);
  const yesNo = (v) => (v ? '✓' : '—');

  const rows = [
    {
      feature: 'Giá / tháng',
      values: Object.fromEntries(ids.map((id) => [id, `${fmtNum(byId[id].price_vnd)}đ`])),
    },
    {
      feature: 'Số user',
      values: Object.fromEntries(ids.map((id) => [id, fmtNum(byId[id].max_users)])),
    },
    {
      feature: 'Job đồng thời',
      values: Object.fromEntries(ids.map((id) => [id, fmtNum(byId[id].max_concurrent)])),
    },
  ];

  if (modeId === 'byok') {
    rows.push({
      feature: 'AI Credit hệ thống',
      values: Object.fromEntries(ids.map((id) => [id, 'Không trừ'])),
    });
    rows.push({
      feature: 'BYOK (API riêng)',
      values: Object.fromEntries(ids.map((id) => [id, '✓'])),
    });
  } else {
    rows.push({
      feature: 'AI Credit / tháng',
      values: Object.fromEntries(ids.map((id) => [id, fmtNum(byId[id].monthly_credit)])),
    });
    rows.push({
      feature: 'BYOK tùy chọn',
      values: Object.fromEntries(ids.map((id) => [id, yesNo(byId[id].byok_allowed)])),
    });
  }

  rows.push(
    {
      feature: 'Ưu tiên queue',
      values: Object.fromEntries(
        ids.map((id) => [id, PLAN_META[tierOf(id)]?.queueLabel || '—']),
      ),
    },
    {
      feature: 'Báo cáo usage',
      values: Object.fromEntries(
        ids.map((id) => {
          const t = tierOf(id);
          if (t === 'business') return [id, 'Nâng cao'];
          if (t === 'agency') return [id, '✓'];
          return [id, '—'];
        }),
      ),
    },
    {
      feature: 'Hỗ trợ ưu tiên',
      values: Object.fromEntries(ids.map((id) => [id, tierOf(id) === 'business' ? '✓' : '—'])),
    },
    {
      feature: 'Tạo & lưu video AI',
      values: Object.fromEntries(ids.map((id) => [id, '✓'])),
    },
    {
      feature: 'Auto Update Desktop',
      values: Object.fromEntries(ids.map((id) => [id, '✓'])),
    },
  );

  return {
    columns: ids.map((id) => ({ id, name: byId[id].name })),
    rows,
  };
}

function mapPlanRow(plan, modeId) {
  const tier = tierOf(plan.id);
  const meta = PLAN_META[tier] || {
    badge: null,
    highlight: false,
    cta: `Chọn ${plan.name}`,
    queueLabel: 'Queue tiêu chuẩn',
    sort: 99,
    extrasHosted: [],
    extrasByok: [],
  };
  return {
    id: plan.id,
    tier,
    name: plan.name,
    price_vnd: plan.price_vnd,
    monthly_credit: plan.monthly_credit,
    max_users: plan.max_users,
    max_concurrent: plan.max_concurrent,
    byok_allowed: Boolean(plan.byok_allowed),
    enabled: Boolean(plan.enabled),
    mode: modeId,
    badge: meta.badge,
    highlight: Boolean(meta.highlight),
    cta: meta.cta,
    sort: meta.sort,
    features: buildPlanFeatures(plan, meta, modeId),
  };
}

/**
 * Public pricing payload — safe to expose without auth.
 */
export function getPublicPricingCatalog() {
  const dbPlans = listPlans();
  const byId = Object.fromEntries(dbPlans.map((p) => [p.id, p]));
  const packs = listPacks();

  const buildMode = (modeDef) => {
    const plans = modeDef.planIds
      .map((id) => byId[id])
      .filter(Boolean)
      .map((p) => mapPlanRow(p, modeDef.id))
      .sort((a, b) => a.sort - b.sort);
    return {
      id: modeDef.id,
      label: modeDef.label,
      shortLabel: modeDef.shortLabel,
      note: modeDef.note,
      showCreditPacks: modeDef.showCreditPacks,
      plans,
      comparison: buildComparison(plans, modeDef.id),
    };
  };

  const modes = [MODE_BYOK, MODE_HOSTED].map(buildMode);

  return {
    ok: true,
    intervals: BILLING_INTERVALS,
    creditNote: CREDIT_USAGE_NOTE,
    defaultMode: 'hosted',
    modes,
    /** @deprecated flat plans kept for older clients — hosted mode */
    plans: modes.find((m) => m.id === 'hosted')?.plans || [],
    packs: packs.map((p) => ({
      id: p.id,
      credits: p.credits,
      price_vnd: p.price_vnd,
      enabled: Boolean(p.enabled),
    })),
    comparison: modes.find((m) => m.id === 'hosted')?.comparison || null,
  };
}
