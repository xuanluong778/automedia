import { useCallback, useEffect, useState } from 'react';

function fmt(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

export default function AdminCreditPanel() {
  const [data, setData] = useState(null);
  const [report, setReport] = useState(null);
  const [dash, setDash] = useState(null);
  const [orders, setOrders] = useState([]);
  const [audit, setAudit] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [grantForm, setGrantForm] = useState({ orgId: '', credits: '', reason: '', expiresAt: '' });
  const [assignForm, setAssignForm] = useState({ userId: '', planId: 'pro', days: '30', reason: '' });

  const load = useCallback(async () => {
    setErr('');
    try {
      const [c, r, d, o, a] = await Promise.all([
        fetch('/api/admin/credit/config', { credentials: 'include' }).then((x) => x.json()),
        fetch('/api/admin/credit/report', { credentials: 'include' }).then((x) => x.json()),
        fetch('/api/admin/credit/dashboard', { credentials: 'include' }).then((x) => x.json()),
        fetch('/api/admin/credit/orders?limit=30', { credentials: 'include' }).then((x) => x.json()),
        fetch('/api/admin/credit/audit?limit=30', { credentials: 'include' }).then((x) => x.json()),
      ]);
      if (!c.ok) throw new Error(c.error || 'Không có quyền admin');
      setData(c);
      setReport(r.report);
      setDash(d.ok ? d : null);
      setOrders(o.orders || []);
      setAudit(a.audit || []);
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveConfig = async (patch) => {
    setBusy(true);
    try {
      const r = await fetch('/api/admin/credit/config', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Lỗi');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const savePrice = async (code, patch) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/admin/credit/prices/${encodeURIComponent(code)}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Lỗi');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const doGrant = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/admin/credit/grant', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `grant_${Date.now()}` },
        body: JSON.stringify({
          orgId: grantForm.orgId.trim(),
          credits: Number(grantForm.credits),
          reason: grantForm.reason.trim(),
          expiresAt: grantForm.expiresAt.trim(),
          idempotencyKey: `grant_${grantForm.orgId}_${grantForm.credits}_${Date.now()}`,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Grant thất bại');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const doAssign = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/admin/credit/assign-plan', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: assignForm.userId.trim(),
          planId: assignForm.planId,
          days: Number(assignForm.days) || 30,
          reason: assignForm.reason.trim(),
          idempotencyKey: `assign_${assignForm.userId}_${assignForm.planId}_${Date.now()}`,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Assign thất bại');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const verifyOrder = async (id) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/admin/credit/orders/${encodeURIComponent(id)}/verify`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'admin_ui_verify', idempotencyKey: `ui_verify_${id}` }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Verify thất bại');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (err && !data) {
    return (
      <div className="panel">
        <p className="hint" style={{ color: 'var(--danger)' }}>
          {err}
        </p>
        <p className="hint">Gán admin: đặt ADMIN_EMAILS trong .env hoặc users.is_admin=1</p>
      </div>
    );
  }

  if (!data) return <div className="panel"><p className="hint">Đang tải Admin Credit…</p></div>;

  const cfg = data.config || {};

  return (
    <div>
      {err && <p className="hint" style={{ color: 'var(--danger)' }}>{err}</p>}

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h3 style={{ marginTop: 0 }}>AI Provider & Credit — hệ thống</h3>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={cfg.kill_switch === '1'}
            disabled={busy}
            onChange={(e) => saveConfig({ kill_switch: e.target.checked ? '1' : '0' })}
          />
          Kill switch (tạm dừng mọi job AI)
        </label>
        <div className="row" style={{ marginTop: '0.75rem', gap: '0.75rem', flexWrap: 'wrap' }}>
          {[
            ['rate_limit_per_min', 'Rate limit / phút'],
            ['daily_hard_limit_credits', 'Hard limit ngày'],
            ['monthly_hard_limit_credits', 'Hard limit tháng'],
            ['anomaly_credits_per_hour', 'Cảnh báo credit/giờ'],
            ['vnd_per_credit_budget', 'Ngân sách đ/credit'],
          ].map(([key, label]) => (
            <div className="field" key={key} style={{ minWidth: 140 }}>
              <label>{label}</label>
              <input
                className="input"
                defaultValue={cfg[key] || ''}
                disabled={busy}
                onBlur={(e) => {
                  if (e.target.value !== cfg[key]) saveConfig({ [key]: e.target.value });
                }}
              />
            </div>
          ))}
        </div>
      </div>

      {report && (
        <div className="panel" style={{ marginBottom: '1rem' }}>
          <h4 style={{ marginTop: 0 }}>Margin (payment thật · loại sandbox)</h4>
          <div className="row" style={{ gap: '1.25rem', flexWrap: 'wrap' }}>
            <div><div className="hint">Credit dùng</div><strong>{fmt(report.creditsSystemUsed)}</strong></div>
            <div><div className="hint">Credit sold</div><strong>{fmt(report.creditsSold)}</strong></div>
            <div><div className="hint">API cost</div><strong>{fmt(report.apiCostVnd)} đ</strong></div>
            <div><div className="hint">Revenue</div><strong>{fmt(report.revenueVnd)} đ</strong></div>
            <div><div className="hint">Gross margin</div><strong>{fmt(report.marginVnd)} đ ({report.marginPct ?? '—'}%)</strong></div>
            {dash && (
              <>
                <div><div className="hint">Liability credit</div><strong>{fmt(dash.outstandingLiabilityCredits)}</strong></div>
                <div><div className="hint">Pending orders</div><strong>{fmt(dash.pendingOrders)}</strong></div>
                <div><div className="hint">Queue</div><strong>{dash.queueHealth?.enabled ? (dash.queueHealth.redis ? 'ON' : 'no redis') : 'OFF'}</strong></div>
              </>
            )}
          </div>
          <h5>Top cost users</h5>
          <ul className="hint">
            {(report.topUsers || []).slice(0, 8).map((u) => (
              <li key={u.user_id}>
                {u.user_id.slice(0, 12)}… — {fmt(u.credits)} credit · {fmt(u.cost_vnd)} đ
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Assign Plan</h4>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="input" placeholder="userId" value={assignForm.userId} onChange={(e) => setAssignForm({ ...assignForm, userId: e.target.value })} />
          <select className="input" value={assignForm.planId} onChange={(e) => setAssignForm({ ...assignForm, planId: e.target.value })}>
            {(data.plans || []).map((p) => (
              <option key={p.id} value={p.id}>{p.id} — {p.name}</option>
            ))}
          </select>
          <input className="input" style={{ width: 80 }} placeholder="days" value={assignForm.days} onChange={(e) => setAssignForm({ ...assignForm, days: e.target.value })} />
          <input className="input" placeholder="reason (bắt buộc)" value={assignForm.reason} onChange={(e) => setAssignForm({ ...assignForm, reason: e.target.value })} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={doAssign}>Gán gói</button>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Grant Credit</h4>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="input" placeholder="orgId" value={grantForm.orgId} onChange={(e) => setGrantForm({ ...grantForm, orgId: e.target.value })} />
          <input className="input" style={{ width: 100 }} placeholder="credits" value={grantForm.credits} onChange={(e) => setGrantForm({ ...grantForm, credits: e.target.value })} />
          <input className="input" placeholder="reason (bắt buộc)" value={grantForm.reason} onChange={(e) => setGrantForm({ ...grantForm, reason: e.target.value })} />
          <input className="input" placeholder="expiresAt ISO (bắt buộc)" value={grantForm.expiresAt} onChange={(e) => setGrantForm({ ...grantForm, expiresAt: e.target.value })} />
          <button type="button" className="btn btn-primary" disabled={busy} onClick={doGrant}>Cộng credit</button>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Payment orders</h4>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', fontSize: '0.8rem', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th align="left">Order</th>
                <th>Kind</th>
                <th align="right">Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>{o.id.slice(0, 18)}…</td>
                  <td>{o.kind}</td>
                  <td align="right">{fmt(o.amount_vnd)}</td>
                  <td>{o.status}</td>
                  <td>
                    {o.status === 'pending' || o.status === 'paid' ? (
                      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => verifyOrder(o.id)}>
                        Verify & activate
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: '1rem' }}>
        <h4 style={{ marginTop: 0 }}>Audit log</h4>
        <ul className="hint">
          {audit.slice(0, 20).map((a) => (
            <li key={a.id}>
              {a.created_at?.slice(0, 19)} · {a.action} · {a.target_type}/{String(a.target_id || '').slice(0, 12)} · {a.reason}
            </li>
          ))}
        </ul>
      </div>

      <div className="panel">
        <h4 style={{ marginTop: 0 }}>Bảng giá credit (không hard-code frontend)</h4>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
            <thead>
              <tr>
                <th align="left">Code</th>
                <th align="left">Provider/Model</th>
                <th align="right">Credits</th>
                <th align="right">Cost đ</th>
                <th align="right">Daily</th>
                <th align="right">Month</th>
                <th align="right">Conc</th>
                <th>On</th>
              </tr>
            </thead>
            <tbody>
              {(data.prices || []).map((p) => (
                <tr key={p.code} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>
                    <div>{p.code}</div>
                    <div className="hint">{p.label}</div>
                  </td>
                  <td>
                    <input
                      className="input"
                      style={{ width: 90, marginBottom: 4 }}
                      defaultValue={p.provider}
                      disabled={busy}
                      onBlur={(e) => {
                        if (e.target.value !== p.provider) savePrice(p.code, { provider: e.target.value });
                      }}
                    />
                    <input
                      className="input"
                      style={{ width: 110 }}
                      defaultValue={p.model}
                      disabled={busy}
                      onBlur={(e) => {
                        if (e.target.value !== p.model) savePrice(p.code, { model: e.target.value });
                      }}
                    />
                  </td>
                  <td align="right">
                    <input
                      className="input"
                      style={{ width: 70 }}
                      defaultValue={p.credits}
                      disabled={busy}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (v !== p.credits) savePrice(p.code, { credits: v });
                      }}
                    />
                  </td>
                  <td align="right">
                    <input
                      className="input"
                      style={{ width: 90 }}
                      defaultValue={p.provider_cost_vnd}
                      disabled={busy}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (v !== p.provider_cost_vnd) savePrice(p.code, { provider_cost_vnd: v });
                      }}
                    />
                  </td>
                  <td align="right">
                    <input
                      className="input"
                      style={{ width: 70 }}
                      defaultValue={p.daily_limit ?? ''}
                      placeholder="—"
                      disabled={busy}
                      onBlur={(e) => {
                        const raw = e.target.value.trim();
                        const v = raw === '' ? null : Number(raw);
                        if (v !== p.daily_limit) savePrice(p.code, { daily_limit: v });
                      }}
                    />
                  </td>
                  <td align="right">
                    <input
                      className="input"
                      style={{ width: 70 }}
                      defaultValue={p.monthly_limit ?? ''}
                      placeholder="—"
                      disabled={busy}
                      onBlur={(e) => {
                        const raw = e.target.value.trim();
                        const v = raw === '' ? null : Number(raw);
                        if (v !== p.monthly_limit) savePrice(p.code, { monthly_limit: v });
                      }}
                    />
                  </td>
                  <td align="right">
                    <input
                      className="input"
                      style={{ width: 60 }}
                      defaultValue={p.concurrency ?? ''}
                      placeholder="—"
                      disabled={busy}
                      onBlur={(e) => {
                        const raw = e.target.value.trim();
                        const v = raw === '' ? null : Number(raw);
                        if (v !== p.concurrency) savePrice(p.code, { concurrency: v });
                      }}
                    />
                  </td>
                  <td align="center">
                    <input
                      type="checkbox"
                      checked={Boolean(p.enabled)}
                      disabled={busy}
                      onChange={(e) => savePrice(p.code, { enabled: e.target.checked })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
