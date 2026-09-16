import { useCallback, useEffect, useState } from 'react';

export default function OrgSeatsPanel() {
  const [data, setData] = useState(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr('');
    try {
      const r = await fetch('/api/org/seats', { credentials: 'include' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Không tải seats');
      setData(j);
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const invite = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/org/invite', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, role }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Invite thất bại');
      setEmail('');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (userId) => {
    setBusy(true);
    try {
      const r = await fetch('/api/org/members/remove', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Xóa thất bại');
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!data && !err) return <div className="panel"><p className="hint">Đang tải thành viên…</p></div>;
  if (err && !data) return <div className="panel"><p className="hint" style={{ color: 'var(--danger)' }}>{err}</p></div>;

  return (
    <div className="panel" style={{ marginBottom: '1rem' }}>
      <h3 style={{ marginTop: 0 }}>Thành viên tổ chức</h3>
      <p className="hint">
        Seats: <strong>{data.usedSeats}</strong> / {data.maxUsers} · Gói {data.planId}
      </p>
      {err && <p className="hint" style={{ color: 'var(--danger)' }}>{err}</p>}
      <ul className="hint">
        {(data.members || []).map((m) => (
          <li key={m.user_id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
            <span>{m.email || m.user_id.slice(0, 12)} · {m.role}</span>
            {data.canManage && m.role !== 'owner' ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => remove(m.user_id)}>
                Xóa
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {data.canManage && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <input className="input" placeholder="email@…" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select className="input" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="member">member</option>
            <option value="admin">admin</option>
          </select>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={invite}>
            Mời thành viên
          </button>
        </div>
      )}
      {(data.invites || []).length > 0 && (
        <p className="hint" style={{ marginTop: 8 }}>
          Pending invites: {data.invites.map((i) => i.email).join(', ')}
        </p>
      )}
    </div>
  );
}
