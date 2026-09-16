import { useCallback, useEffect, useState } from 'react';
import PaymentCheckoutModal from './PaymentCheckoutModal.jsx';

function fmt(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

export default function CreditWalletPanel() {
  const [summary, setSummary] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [byok, setByok] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [estimateCode, setEstimateCode] = useState('veo_fast_1080');
  const [estimate, setEstimate] = useState(null);
  const [checkout, setCheckout] = useState(null);

  const load = useCallback(async () => {
    setErr('');
    try {
      const [s, c, b] = await Promise.all([
        fetch('/api/credit/summary', { credentials: 'include' }).then((r) => r.json()),
        fetch('/api/credit/catalog', { credentials: 'include' }).then((r) => r.json()),
        fetch('/api/credit/byok', { credentials: 'include' }).then((r) => r.json()),
      ]);
      if (!s.ok) throw new Error(s.error || 'Không tải được credit');
      setSummary(s);
      setCatalog(c);
      setByok(b);
    } catch (e) {
      setErr(e.message || 'Lỗi');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!estimateCode) return;
    fetch('/api/credit/estimate', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priceCode: estimateCode }),
    })
      .then((r) => r.json())
      .then(setEstimate)
      .catch(() => {});
  }, [estimateCode, summary?.available, summary?.useByok]);

  const buyPack = async (packId) => {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/credit/packs/order', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId, idempotencyKey: `wallet_pack_${packId}_${Date.now()}` }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Tạo đơn thất bại');
      if (!data.checkout) throw new Error('Thiếu dữ liệu thanh toán từ server');
      setCheckout(data.checkout);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleByok = async (useByok) => {
    setBusy(true);
    try {
      const r = await fetch('/api/credit/byok', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useByok }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Không đổi BYOK');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const testByok = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/credit/byok/test', { method: 'POST', credentials: 'include' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Test thất bại');
      window.alert(data.message || 'OK');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!summary) {
    return (
      <div className="panel">
        <p className="hint">{err || 'Đang tải AI Credit…'}</p>
      </div>
    );
  }

  return (
    <div className="credit-wallet-root">
      {checkout ? (
        <PaymentCheckoutModal
          checkout={checkout}
          onClose={() => setCheckout(null)}
          onPaid={() => {
            load();
          }}
        />
      ) : null}
      {err && (
        <div className="hint" style={{ color: 'var(--danger, #c0392b)' }}>
          {err}
        </div>
      )}

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h3 style={{ marginTop: 0 }}>AI Credit</h3>
        <p className="hint" style={{ marginTop: 0 }}>
          Gói <strong>{summary.planName}</strong> · Reset:{' '}
          {summary.resetAt ? new Date(summary.resetAt).toLocaleDateString('vi-VN') : '—'}
        </p>
        <div className="row" style={{ gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <div className="hint">Còn lại</div>
            <strong style={{ fontSize: '1.4rem' }}>{fmt(summary.available)}</strong>
          </div>
          <div>
            <div className="hint">Đã dùng tháng này</div>
            <strong>
              {fmt(summary.monthlyUsed)} / {fmt(summary.monthlyQuota)}
            </strong>
          </div>
          <div>
            <div className="hint">Job đồng thời</div>
            <strong>
              {summary.activeJobs} / {summary.maxConcurrent}
            </strong>
          </div>
        </div>
        {summary.lowBalance && (
          <p className="hint" style={{ color: '#fbbf24', marginBottom: 0 }}>
            Credit sắp hết — mua thêm hoặc bật API riêng (nếu gói hỗ trợ).
          </p>
        )}
      </div>

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Ước tính trước khi tạo video</h4>
        <div className="field">
          <label>Loại video (8 giây)</label>
          <select className="input" value={estimateCode} onChange={(e) => setEstimateCode(e.target.value)}>
            {(catalog?.prices || [])
              .filter((p) => String(p.code).startsWith('veo_'))
              .map((p) => (
                <option key={p.code} value={p.code}>
                  {p.label} — {p.credits} credit
                </option>
              ))}
          </select>
        </div>
        {estimate?.ok && (
          <p className="hint">
            Cần <strong>{estimate.credits}</strong> credit ·{' '}
            {estimate.enough ? 'Đủ để tạo' : 'Không đủ — hãy mua thêm'}
            {estimate.useByok ? ' (BYOK: không trừ credit hệ thống)' : ''}
          </p>
        )}
      </div>

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Mua thêm Credit</h4>
        <div style={{ display: 'grid', gap: '0.65rem', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
          {(catalog?.packs || []).map((p) => (
            <button
              key={p.id}
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => buyPack(p.id)}
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}
            >
              <strong>{fmt(p.credits)} credit</strong>
              <span className="hint">{fmt(p.price_vnd)} đ</span>
            </button>
          ))}
        </div>
        <p className="hint">Tạo đơn PENDING — credit chỉ cộng sau thanh toán verified (không sandbox).</p>
      </div>

      {summary.byokAllowed && (
        <div className="panel">
          <h4 style={{ marginTop: 0 }}>Kết nối API riêng (BYOK)</h4>
          <p className="hint">Key lưu mã hóa trên server, không bao giờ trả về browser.</p>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <input
              type="checkbox"
              checked={Boolean(byok?.useByok)}
              disabled={busy}
              onChange={(e) => toggleByok(e.target.checked)}
            />
            Dùng API riêng (không trừ AI Credit hệ thống)
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={testByok}>
              Test kết nối
            </button>
            <span className="hint">{byok?.hasGeminiKey ? 'Đã có Gemini key đã lưu' : 'Chưa có key — thêm ở Cài đặt → Kết nối API'}</span>
          </div>
        </div>
      )}
    </div>
  );
}
