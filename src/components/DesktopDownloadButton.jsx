import WindowsIcon from './WindowsIcon.jsx';
import {
  DESKTOP_DOWNLOAD_URL,
  DESKTOP_PLATFORM_HINT,
  DESKTOP_VERSION_LABEL,
  isAutoMediaDesktopApp,
} from '../desktopDownload.js';

/**
 * @param {'header' | 'hero'} variant
 */
export default function DesktopDownloadButton({ variant = 'header', className = '' }) {
  if (isAutoMediaDesktopApp()) return null;

  const isHero = variant === 'hero';
  const label = isHero ? 'Tải AutoMedia cho Windows' : 'Tải AutoMedia';

  return (
    <div className={`desktop-dl ${isHero ? 'desktop-dl--hero' : 'desktop-dl--header'} ${className}`.trim()}>
      <a
        className={`btn btn-primary desktop-dl-btn ${isHero ? 'desktop-dl-btn--hero' : ''}`}
        href={DESKTOP_DOWNLOAD_URL}
        download="AutoMedia-Setup.exe"
        rel="noopener"
      >
        <WindowsIcon size={isHero ? 20 : 16} className="desktop-dl-icon" />
        <span>{label}</span>
      </a>
      {isHero && (
        <div className="desktop-dl-meta">
          <span>{DESKTOP_PLATFORM_HINT}</span>
          <span className="desktop-dl-meta-sep" aria-hidden="true">
            ·
          </span>
          <span>Phiên bản {DESKTOP_VERSION_LABEL}</span>
        </div>
      )}
    </div>
  );
}
