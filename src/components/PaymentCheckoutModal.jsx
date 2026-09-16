import { useCallback, useEffect, useMemo, useState } from 'react';

function formatMoneyVnd(n) {
  return `${Number(n || 0).toLocaleString('vi-VN')} đ`;
}

function formatMoneyVndPlain(n) {
  return `${Number(n || 0).toLocaleString('vi-VN')} VND`;
}

function formatExpires(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const day = d.getDate();
    const month = d.getMonth() + 1;
    const year = String(d.getFullYear()).slice(-2);
    return `${hh}:${mm} ${day}/${month}/${year}`;
  } catch {
    return String(iso);
  }
}

function statusMeta(status) {
  const s = String(status || 'pending').toLowerCase();
  if (s === 'activated' || s === 'paid' || s === 'activating') {
    return { key: 'paid', label: 'Thành công', tone: 'success' };
  }
  if (s === 'expired') {
    return { key: 'expired', label: 'Hết hạn', tone: 'warn' };
  }
  if (s === 'failed' || s === 'cancelled' || s === 'refunded') {
    return { key: 'failed', label: 'Thất bại', tone: 'danger' };
  }
  return { key: 'pending', label: 'Chờ thanh toán', tone: 'pending' };
}

function CopyIcon({ copied }) {
  if (copied) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M5 15V7a2 2 0 0 1 2-2h8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function DetailRow({ label, value, copyValue, mono, bankPill }) {
  const [copied, setCopied] = useState(false);
  const canCopy = copyValue != null && String(copyValue).length > 0;

  const onCopy = async () => {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(String(copyValue));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="pay-ck-row">
      <span className="pay-ck-row-label">{label}</span>
      <div className="pay-ck-row-right">
        {bankPill ? (
          <span className="pay-ck-bank-pill">{value}</span>
        ) : (
          <span className={`pay-ck-row-value ${mono ? 'is-mono' : ''}`}>{value || '—'}</span>
        )}
        {canCopy ? (
          <button
            type="button"
            className={`pay-ck-icon-copy ${copied ? 'is-copied' : ''}`}
            onClick={onCopy}
            title={copied ? 'Đã copy' : `Copy ${label}`}
            aria-label={`Copy ${label}`}
          >
            <CopyIcon copied={copied} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * SePay / VietQR checkout modal — mockup dark teal layout.
 * All money / orderCode / expiry / QR from server checkout — never hardcode.
 */
export default function PaymentCheckoutModal({ checkout: initialCheckout, onClose, onPaid }) {
  const [checkout, setCheckout] = useState(initialCheckout);
  const [pollErr, setPollErr] = useState('');
  const [paidNotified, setPaidNotified] = useState(false);

  useEffect(() => {
    setCheckout(initialCheckout);
    setPaidNotified(false);
    setPollErr('');
  }, [initialCheckout]);

  const orderId = checkout?.orderId;
  const meta = useMemo(() => statusMeta(checkout?.status || checkout?.displayStatus), [checkout]);
  const isTerminalSuccess = meta.key === 'paid';
  const isTerminalFail = meta.key === 'expired' || meta.key === 'failed';

  const poll = useCallback(async () => {
    if (!orderId) return;
    try {
      const r = await fetch(`/api/credit/orders/${encodeURIComponent(orderId)}`, { credentials: 'include' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Không cập nhật được trạng thái đơn');
      if (data.checkout) setCheckout(data.checkout);
      setPollErr('');
    } catch (e) {
      setPollErr(e.message || 'Lỗi poll trạng thái');
    }
  }, [orderId]);

  useEffect(() => {
    if (!orderId || isTerminalSuccess || isTerminalFail) return undefined;
    const t = window.setInterval(poll, 4000);
    return () => window.clearInterval(t);
  }, [orderId, isTerminalSuccess, isTerminalFail, poll]);

  useEffect(() => {
    if (!isTerminalSuccess || paidNotified) return;
    setPaidNotified(true);
    onPaid?.(checkout);
  }, [isTerminalSuccess, paidNotified, onPaid, checkout]);

  if (!checkout) return null;

  const bank = checkout.bank || {};
  const productLabel = checkout.productName || (checkout.kind === 'pack' ? 'Credit Pack' : 'Gói AutoMedia');
  const orderCode = checkout.orderCode || '';
  const transferContent = checkout.transferContent || orderCode;
  const amountLabel = formatMoneyVnd(checkout.amountVnd);
  const amountCopy = String(Number(checkout.amountVnd) || 0);

  return (
    <div className="service-pay-backdrop pay-ck-backdrop" role="dialog" aria-modal="true" aria-label="Thanh toán đơn hàng">
      <div className="service-pay-modal pay-ck-modal">
        <button type="button" className="service-pay-close pay-ck-close" onClick={onClose} aria-label="Đóng">
          ×
        </button>

        {isTerminalSuccess ? (
          <div className="pay-ck-success" role="status">
            <div className="pay-ck-success-icon" aria-hidden="true">
              ✓
            </div>
            <h3 className="pay-ck-title">Thanh toán thành công</h3>
            <p className="pay-ck-sub">Hệ thống đã xác nhận và kích hoạt gói / credit cho tài khoản của bạn.</p>
            <button type="button" className="pay-ck-cancel-btn pay-ck-cancel-btn--solid" onClick={onClose}>
              Tiếp tục sử dụng
            </button>
          </div>
        ) : (
          <>
            <header className="pay-ck-head">
              <h3 className="pay-ck-title">Thanh toán đơn hàng</h3>
              <p className="pay-ck-sub">
                Quét VietQR hoặc chuyển khoản đúng số tiền và nội dung để kích hoạt tự động.
              </p>
            </header>

            <div className="pay-ck-status-line">
              <span className="pay-ck-status-label">Trạng thái</span>
              <span className={`pay-ck-badge pay-ck-badge--${meta.tone}`}>{meta.label}</span>
            </div>

            <div className="pay-ck-layout">
              <div className="pay-ck-col pay-ck-col--qr">
                <div className="pay-ck-qr-card">
                  {checkout.qrImageUrl ? (
                    <img className="pay-ck-qr-img" src={checkout.qrImageUrl} alt="VietQR thanh toán AutoMedia" />
                  ) : (
                    <p className="pay-ck-qr-fallback">Không tạo được QR</p>
                  )}
                  <div className="pay-ck-qr-meta">
                    <div>{bank.accountName || '—'}</div>
                    <div>{bank.accountNumber || '—'}</div>
                    <div>Số tiền: {formatMoneyVndPlain(checkout.amountVnd)}</div>
                  </div>
                </div>
              </div>

              <div className="pay-ck-col pay-ck-col--info">
                <DetailRow label="Mã đơn" value={orderCode} copyValue={orderCode} mono />
                <DetailRow label="Số tiền" value={amountLabel} copyValue={amountCopy} />
                <DetailRow label="Nội dung CK" value={transferContent} copyValue={transferContent} mono />
                <DetailRow label="Số TK" value={bank.accountNumber} copyValue={bank.accountNumber} mono />
                <DetailRow label="Chủ TK" value={bank.accountName} copyValue={bank.accountName} />
                <DetailRow label="Ngân hàng" value={bank.bankCode || 'ACB'} bankPill />
                <DetailRow label="Hết hạn" value={formatExpires(checkout.expiresAt)} />
                <DetailRow label="Gói" value={productLabel} />

                {!isTerminalFail ? (
                  <p className="pay-ck-waiting">
                    <span className="pay-ck-pulse" aria-hidden="true" />
                    Đang chờ SePay xác nhận…
                    <button type="button" className="pay-ck-refresh" onClick={poll}>
                      Kiểm tra lại
                    </button>
                  </p>
                ) : (
                  <p className="pay-ck-fail-note">
                    {meta.key === 'expired'
                      ? 'Đơn đã hết hạn. Vui lòng tạo đơn mới từ bảng giá.'
                      : 'Thanh toán không thành công. Liên hệ hỗ trợ nếu đã chuyển khoản.'}
                  </p>
                )}
                {pollErr ? <p className="pay-ck-poll-err">{pollErr}</p> : null}
              </div>
            </div>

            <footer className="pay-ck-foot">
              <button type="button" className="pay-ck-cancel-btn" onClick={onClose}>
                Hủy đơn
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
