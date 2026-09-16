import { useEffect, useState } from 'react';
import { isAutoMediaDesktopApp } from '../desktopDownload.js';
import { normalizeUpdaterPayload } from '../useDesktopUpdater.js';

/**
 * Small update chip — Electron only. Opens updater / triggers download UI.
 */
export default function DesktopUpdateBadge({ className = '' }) {
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!isAutoMediaDesktopApp()) return undefined;
    const api = window.electronAPI;
    let off = () => {};

    const apply = (raw) => {
      const s = normalizeUpdaterPayload(raw);
      if (!s) return;
      if (s.status === 'UPDATE_AVAILABLE' || s.status === 'DOWNLOADED' || s.status === 'DOWNLOADING') {
        if (s.newVersion) setInfo(s);
      } else if (s.status === 'UP_TO_DATE' || s.status === 'IDLE') {
        setInfo(null);
      }
    };

    api.getUpdateStatus?.().then(apply).catch(() => {});
    if (typeof api.onUpdaterStatus === 'function') {
      off = api.onUpdaterStatus(apply) || (() => {});
    }
    return () => {
      try {
        off();
      } catch {
        /* ignore */
      }
    };
  }, []);

  if (!isAutoMediaDesktopApp() || !info?.newVersion || info.silenced) return null;

  const label =
    info.status === 'DOWNLOADING'
      ? `Đang tải ${info.percent || 0}%`
      : info.status === 'DOWNLOADED'
        ? 'Sẵn sàng cập nhật'
        : 'Có bản cập nhật';

  return (
    <button
      type="button"
      className={`desktop-update-badge ${className}`.trim()}
      onClick={async () => {
        const api = window.electronAPI;
        try {
          if (typeof api?.openUpdateUi === 'function') await api.openUpdateUi();
          if (info.status === 'DOWNLOADED' && typeof api?.quitAndInstall === 'function') {
            await api.quitAndInstall();
            return;
          }
          if (info.status === 'UPDATE_AVAILABLE' && typeof api?.downloadUpdate === 'function') {
            await api.downloadUpdate();
          }
        } catch {
          /* ignore */
        }
      }}
      title={info.newVersion ? `AutoMedia ${info.newVersion}` : 'Cập nhật'}
    >
      {label}
    </button>
  );
}
