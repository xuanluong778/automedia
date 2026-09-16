import { useCallback, useEffect, useRef, useState } from 'react';
import DesktopUpdateBadge from './DesktopUpdateBadge.jsx';
import { isAutoMediaDesktopApp } from '../desktopDownload.js';
import { startDesktopShellCredit } from '../desktopShellCredit.js';

function GearIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.1 7.1 0 0 0-1.62-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.57.23-1.11.54-1.62.94l-2.39-.96a.5.5 0 0 0-.6.22L2.77 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94L2.89 14.52a.5.5 0 0 0-.12.64l1.92 3.32c.14.24.43.34.68.22l2.39-.96c.5.4 1.05.71 1.62.94l.36 2.54c.05.24.26.42.5.42h3.84c.24 0 .45-.18.5-.42l.36-2.54c.57-.23 1.11-.54 1.62-.94l2.39.96c.25.12.54.02.68-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"
      />
    </svg>
  );
}

function fmtCredit(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

/**
 * Top chrome for logged-in Desktop shell only.
 * Electron also injects #automedia-desktop-shell-chrome above this bar;
 * startDesktopShellCredit() patches Credit onto that inject chrome for installed apps.
 */
export default function DesktopAppHeader({ onOpenSettings, onOpenCredit }) {
  const [version, setVersion] = useState('');
  const [available, setAvailable] = useState(null);
  const [useByok, setUseByok] = useState(false);
  const [lowBalance, setLowBalance] = useState(false);
  const onOpenCreditRef = useRef(onOpenCredit);
  onOpenCreditRef.current = onOpenCredit;

  const loadCredit = useCallback(() => {
    fetch('/api/credit/summary', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (!d?.ok) return;
        setAvailable(Number(d.available) || 0);
        setUseByok(Boolean(d.useByok));
        setLowBalance(Boolean(d.lowBalance));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isAutoMediaDesktopApp()) return;
    window.electronAPI
      ?.getInfo?.()
      .then((info) => {
        if (info?.version) setVersion(String(info.version));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isAutoMediaDesktopApp()) return undefined;
    loadCredit();
    const id = window.setInterval(loadCredit, 60_000);
    const onFocus = () => loadCredit();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadCredit]);

  useEffect(() => {
    if (!isAutoMediaDesktopApp()) return undefined;
    return startDesktopShellCredit({
      onOpenCredit: () => onOpenCreditRef.current?.(),
    });
  }, []);

  if (!isAutoMediaDesktopApp()) return null;

  const creditLabel =
    available == null ? '…' : useByok ? `BYOK · ${fmtCredit(available)}` : fmtCredit(available);

  return (
    <header className="desktop-app-chrome">
      <div className="desktop-app-chrome-brand">
        <span className="desktop-app-chrome-logo" aria-hidden="true">
          A
        </span>
        <div className="desktop-app-chrome-titles">
          <strong>AutoMedia</strong>
          <span>AutoMedia Desktop</span>
        </div>
      </div>

      <button
        type="button"
        className={`desktop-app-chrome-credit ${lowBalance ? 'is-low' : ''}`.trim()}
        title={useByok ? 'Đang dùng API riêng (BYOK). Bấm để xem ví Credit.' : 'Credit còn lại. Bấm để xem ví / nâng cấp.'}
        aria-label={`Credit còn lại: ${available == null ? 'đang tải' : fmtCredit(available)}`}
        onClick={() => onOpenCredit?.()}
      >
        <span className="desktop-app-chrome-credit-label">Credit</span>
        <strong className="desktop-app-chrome-credit-value">{creditLabel}</strong>
      </button>

      <div className="desktop-app-chrome-actions">
        <DesktopUpdateBadge />
        {version ? <span className="desktop-app-chrome-ver">v{version}</span> : null}
        <button
          type="button"
          className="desktop-app-chrome-settings"
          aria-label="Cài đặt"
          title="Cài đặt"
          onClick={() => onOpenSettings?.()}
        >
          <GearIcon />
        </button>
      </div>
    </header>
  );
}
