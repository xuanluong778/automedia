import { useDesktopUpdater } from '../useDesktopUpdater.js';
import { isAutoMediaDesktopApp } from '../desktopDownload.js';

/**
 * Prominent update strip — Electron only. Browser never renders this.
 */
export default function DesktopUpdateBanner({ compact = false }) {
  const { visible, state, later, upgrade } = useDesktopUpdater();

  if (!isAutoMediaDesktopApp() || !visible || !state?.newVersion) return null;

  const ver = state.newVersion;
  const downloading = state.status === 'DOWNLOADING';
  const ready = state.status === 'DOWNLOADED';

  const title = ready
    ? `AutoMedia ${ver} đã tải xong`
    : downloading
      ? `Đang tải AutoMedia ${ver}… ${state.percent || 0}%`
      : `AutoMedia ${ver} đã sẵn sàng`;

  const subtitle = ready
    ? 'Khởi động lại để cài bản mới và dùng giao diện Desktop mới.'
    : downloading
      ? 'Bạn vẫn dùng app bình thường trong lúc tải.'
      : 'Có phiên bản mới — nâng cấp để nhận giao diện Desktop và cải tiến mới nhất.';

  return (
    <div className={`desktop-update-banner ${compact ? 'desktop-update-banner--compact' : ''}`.trim()} role="status">
      <div className="desktop-update-banner-text">
        <strong>{title}</strong>
        <span>{subtitle}</span>
        {downloading && (
          <div className="desktop-update-banner-progress" aria-hidden="true">
            <div style={{ width: `${Math.max(0, Math.min(100, state.percent || 0))}%` }} />
          </div>
        )}
      </div>
      <div className="desktop-update-banner-actions">
        {!downloading && (
          <button type="button" className="btn btn-secondary" onClick={later}>
            Để sau
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={upgrade} disabled={downloading}>
          {ready ? 'Khởi động lại & cập nhật' : downloading ? 'Đang tải…' : 'Nâng cấp ngay'}
        </button>
      </div>
    </div>
  );
}
