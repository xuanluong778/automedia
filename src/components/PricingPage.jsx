import { useCallback, useEffect, useMemo, useState } from 'react';
import PaymentCheckoutModal from './PaymentCheckoutModal.jsx';

function formatMoneyVnd(n) {
  return `${Number(n || 0).toLocaleString('vi-VN')}đ`;
}

function priceForInterval(priceVndMonthly, interval) {
  const months = Number(interval?.months) || 1;
  const discount = Number(interval?.discountPct) || 0;
  const raw = Number(priceVndMonthly || 0) * months;
  return Math.round(raw * (1 - discount / 100));
}

function CheckIcon() {
  return (
    <svg className="pricing-check" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M8.2 13.6 4.9 10.3l1.4-1.4 1.9 1.9 5-5.1 1.4 1.4-6.4 6.5Z"
      />
    </svg>
  );
}

function normalizePlanId(id) {
  const p = String(id || 'free').toLowerCase();
  if (p === 'free') return 'basic';
  if (p.endsWith('_byok')) {
    const base = p.slice(0, -5);
    if (['basic', 'pro', 'agency', 'business'].includes(base)) return p;
  }
  if (['basic', 'pro', 'agency', 'business'].includes(p)) return p;
  if (p === 'u1' || p === 'u3' || p === 'u9') return 'pro';
  return 'basic';
}

/**
 * Dual-mode SaaS pricing — data from /api/pricing (SSOT).
 */
export default function PricingPage({
  currentPlanId = '',
  isAuthenticated = false,
  onAuthCta,
  onPurchased,
  embedMode = 'app',
  focusPlanId = '',
}) {
  const [catalog, setCatalog] = useState(null);
  const [err, setErr] = useState('');
  const [modeId, setModeId] = useState('hosted');
  const [intervalId, setIntervalId] = useState('month');
  const [checkout, setCheckout] = useState(null);
  const [busyPack, setBusyPack] = useState('');

  const currentId = normalizePlanId(currentPlanId);
  const focusId = String(focusPlanId || '').toLowerCase();

  const load = useCallback(() => {
    setErr('');
    fetch('/api/pricing', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (!d.ok) throw new Error(d.error || 'Không tải bảng giá');
        setCatalog(d);
        const preferred = normalizePlanId(currentPlanId).endsWith('_byok')
          ? 'byok'
          : d.defaultMode || 'hosted';
        setModeId(preferred);
        if (d.intervals?.[0]?.id) {
          setIntervalId((prev) => prev || d.intervals[0].id);
        }
      })
      .catch((e) => setErr(e.message || 'Lỗi tải bảng giá'));
  }, [currentPlanId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!focusId || !catalog) return;
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-plan-tier="${focusId}"]`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 120);
    return () => window.clearTimeout(t);
  }, [focusId, catalog, modeId]);

  const activeMode = useMemo(() => {
    const modes = catalog?.modes || [];
    return modes.find((m) => m.id === modeId) || modes[0] || null;
  }, [catalog, modeId]);

  const interval = useMemo(
    () => (catalog?.intervals || []).find((i) => i.id === intervalId) || catalog?.intervals?.[0],
    [catalog, intervalId],
  );

  const plans = activeMode?.plans || catalog?.plans || [];
  const comparison = activeMode?.comparison || catalog?.comparison;
  const showPacks = activeMode ? Boolean(activeMode.showCreditPacks) : true;

  const openBilling = async (plan) => {
    if (!isAuthenticated) {
      onAuthCta?.({
        mode: plan.tier === 'basic' || plan.id === 'basic' || plan.id === 'basic_byok' ? 'register' : 'login',
        planId: plan.id,
      });
      return;
    }
    if (normalizePlanId(plan.id) === currentId) return;
    try {
      const r = await fetch('/api/credit/plans/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planId: plan.id,
          intervalId: interval?.id || 'month',
          idempotencyKey: `plan_${plan.id}_${interval?.id || 'month'}_${Date.now()}`,
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Tạo đơn gói thất bại');
      if (!data.checkout) throw new Error('Thiếu dữ liệu thanh toán từ server');
      setCheckout({
        ...data.checkout,
        productName:
          data.checkout.productName ||
          `${plan.name}${activeMode?.id === 'byok' ? ' (API riêng)' : ''}${interval?.label ? ` · ${interval.label}` : ''}`,
      });
    } catch (e) {
      setErr(e.message);
    }
  };

  const closePay = () => {
    setCheckout(null);
  };

  const buyPack = async (packId) => {
    if (!isAuthenticated) {
      onAuthCta?.({ mode: 'login' });
      return;
    }
    setBusyPack(packId);
    setErr('');
    try {
      const r = await fetch('/api/credit/packs/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `pack_${packId}_${Date.now()}` },
        body: JSON.stringify({ packId, idempotencyKey: `pack_${packId}_${Date.now()}` }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Tạo đơn thất bại');
      if (!data.checkout) throw new Error('Thiếu dữ liệu thanh toán từ server');
      setCheckout(data.checkout);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusyPack('');
    }
  };
  if (!catalog && !err) {
    return (
      <div className={`pricing-page pricing-page--${embedMode}`}>
        <p className="hint">Đang tải bảng giá…</p>
      </div>
    );
  }

  return (
    <div className={`pricing-page pricing-page--${embedMode}`} id="pricing">
      <header className="pricing-header">
        <h2 className="pricing-title">Bảng giá AutoMedia</h2>
        <p className="pricing-sub">
          Chọn cách dùng API — giá & hạn mức lấy từ cấu hình server (SSOT), không hard-code quota trên giao diện.
        </p>
      </header>

      {err ? (
        <p className="hint" style={{ color: 'var(--danger, #f87171)', textAlign: 'center' }}>
          {err}
        </p>
      ) : null}

      {(catalog?.modes || []).length > 0 && (
        <div className="pricing-api-mode" role="tablist" aria-label="Chọn nguồn API">
          {catalog.modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={activeMode?.id === m.id}
              className={`pricing-api-mode-btn ${activeMode?.id === m.id ? 'is-active' : ''} ${m.id === 'byok' ? 'is-byok' : 'is-hosted'}`}
              onClick={() => setModeId(m.id)}
            >
              <span className="pricing-api-mode-title">{m.label}</span>
              <span className="pricing-api-mode-desc">{m.note}</span>
            </button>
          ))}
        </div>
      )}

      {activeMode?.note ? (
        <p className={`pricing-mode-banner pricing-mode-banner--${activeMode.id}`}>{activeMode.note}</p>
      ) : null}

      {(catalog?.intervals || []).length > 0 && (
        <div className="pricing-interval-toggle" role="tablist" aria-label="Chu kỳ thanh toán">
          {catalog.intervals.map((iv) => (
            <button
              key={iv.id}
              type="button"
              role="tab"
              aria-selected={interval?.id === iv.id}
              className={`pricing-interval-btn ${interval?.id === iv.id ? 'is-active' : ''}`}
              onClick={() => setIntervalId(iv.id)}
            >
              {iv.label}
              {iv.discountPct > 0 ? <span className="pricing-interval-save">−{iv.discountPct}%</span> : null}
            </button>
          ))}
        </div>
      )}

      <div className="pricing-grid">
        {plans.map((plan) => {
          const isCurrent = isAuthenticated && normalizePlanId(plan.id) === currentId;
          const amount = priceForInterval(plan.price_vnd, interval);
          const perMonth =
            interval && interval.months > 1 ? Math.round(amount / interval.months) : plan.price_vnd;
          const creditHint =
            activeMode?.id === 'hosted' && plan.monthly_credit > 0
              ? `+ ${Number(plan.monthly_credit).toLocaleString('vi-VN')} Credit/tháng`
              : activeMode?.id === 'byok'
                ? '0 Credit hệ thống'
                : null;
          const planTier = String(plan.tier || plan.id || '')
            .toLowerCase()
            .replace(/_byok$/, '');
          const isFocusPro = focusId === 'pro' && planTier === 'pro';

          return (
            <article
              key={plan.id}
              data-plan-tier={planTier}
              className={`pricing-card ${plan.highlight || isFocusPro ? 'pricing-card--featured' : ''} ${isCurrent ? 'pricing-card--current' : ''} ${isFocusPro ? 'pricing-card--focus-pro' : ''}`}
            >
              {plan.badge ? <div className="pricing-badge">{plan.badge}</div> : <div className="pricing-badge pricing-badge--spacer" />}
              <h3 className="pricing-card-name">{plan.name}</h3>
              <div className="pricing-card-price">
                <span className="pricing-card-amount">{formatMoneyVnd(amount)}</span>
                <span className="pricing-card-period">
                  /{interval?.months > 1 ? `${interval.months} tháng` : 'tháng'}
                </span>
              </div>
              {creditHint ? <p className="pricing-card-credit-hint">{creditHint}</p> : <p className="pricing-card-credit-hint">&nbsp;</p>}
              {interval?.months > 1 ? (
                <p className="pricing-card-equiv">≈ {formatMoneyVnd(perMonth)}/tháng</p>
              ) : (
                <p className="pricing-card-equiv">&nbsp;</p>
              )}

              <ul className="pricing-feature-list">
                {(plan.features || []).map((f) => (
                  <li key={f.id} className={f.included ? '' : 'is-muted'}>
                    <CheckIcon />
                    <span>{f.label}</span>
                  </li>
                ))}
              </ul>

              <div className="pricing-card-cta">
                {isCurrent ? (
                  <button type="button" className="btn pricing-cta-btn pricing-cta-btn--current" disabled>
                    Gói hiện tại
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`btn pricing-cta-btn ${plan.highlight ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => openBilling(plan)}
                  >
                    {isAuthenticated
                      ? plan.cta
                      : plan.tier === 'basic'
                        ? 'Bắt đầu'
                        : 'Đăng nhập để nâng cấp'}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {showPacks ? (
        <section className="pricing-packs" aria-labelledby="pricing-packs-title">
          <h3 id="pricing-packs-title" className="pricing-section-title">
            Mua thêm AI Credit
          </h3>
          <p className="pricing-section-sub">
            {catalog?.creditNote || 'Bổ sung credit khi dùng API AutoMedia.'}
          </p>
          <div className="pricing-packs-grid">
            {(catalog?.packs || []).map((pack) => (
              <div key={pack.id} className="pricing-pack-card">
                <strong className="pricing-pack-credits">{Number(pack.credits).toLocaleString('vi-VN')} Credit</strong>
                <span className="pricing-pack-price">{formatMoneyVnd(pack.price_vnd)}</span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={Boolean(busyPack)}
                  onClick={() => buyPack(pack.id)}
                >
                  {busyPack === pack.id ? 'Đang xử lý…' : isAuthenticated ? 'Mua thêm' : 'Đăng nhập để mua'}
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <section className="pricing-packs pricing-packs--byok-note">
          <p className="pricing-section-sub">
            Gói API riêng không dùng AI Credit hệ thống — không cần mua thêm Credit. Chi phí API bạn trả trực tiếp cho nhà cung cấp.
          </p>
        </section>
      )}

      {comparison ? (
        <section className="pricing-compare" aria-labelledby="pricing-compare-title">
          <h3 id="pricing-compare-title" className="pricing-section-title">
            So sánh đầy đủ · {activeMode?.shortLabel || activeMode?.label || ''}
          </h3>
          <div className="pricing-compare-scroll">
            <table className="pricing-compare-table">
              <thead>
                <tr>
                  <th scope="col">Tính năng</th>
                  {(comparison.columns || []).map((c) => (
                    <th key={c.id} scope="col">
                      {c.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(comparison.rows || []).map((row) => (
                  <tr key={row.feature}>
                    <th scope="row">{row.feature}</th>
                    {(comparison.columns || []).map((c) => (
                      <td key={c.id}>{row.values?.[c.id] ?? '—'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {checkout ? (
        <PaymentCheckoutModal
          checkout={checkout}
          onClose={closePay}
          onPaid={() => {
            onPurchased?.();
          }}
        />
      ) : null}
    </div>
  );
}
