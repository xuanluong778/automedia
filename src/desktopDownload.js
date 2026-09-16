/** Stable public installer URL — never embed version in the path. */
export const DESKTOP_DOWNLOAD_URL = '/downloads/AutoMedia-Setup.exe';

/** Display-only label (not used in the download href). */
export const DESKTOP_VERSION_LABEL = '1.0.2';

export const DESKTOP_PLATFORM_HINT = 'Windows 10/11 • 64-bit';

export function isAutoMediaDesktopApp() {
  return typeof window !== 'undefined' && Boolean(window.electronAPI);
}
