import { useCallback, useEffect, useState } from 'react';
import { isAutoMediaDesktopApp } from './desktopDownload.js';

export function normalizeUpdaterPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const statusRaw = String(raw.status || raw.phase || '').toUpperCase().replace(/-/g, '_');
  const status =
    statusRaw === 'AVAILABLE' || statusRaw === 'UPDATE_AVAILABLE'
      ? 'UPDATE_AVAILABLE'
      : statusRaw === 'NOT_AVAILABLE' || statusRaw === 'UP_TO_DATE'
        ? 'UP_TO_DATE'
        : statusRaw === 'PROGRESS' || statusRaw === 'DOWNLOADING'
          ? 'DOWNLOADING'
          : statusRaw === 'DOWNLOADED' || statusRaw === 'UPDATE_DOWNLOADED'
            ? 'DOWNLOADED'
            : statusRaw === 'CHECKING' || statusRaw === 'CHECKING_FOR_UPDATE'
              ? 'CHECKING'
              : statusRaw === 'ERROR'
                ? 'ERROR'
                : statusRaw || 'IDLE';

  const newVersion =
    raw.newVersion ||
    raw.updateInfo?.version ||
    raw.info?.version ||
    null;

  return {
    status,
    currentVersion: raw.currentVersion || null,
    newVersion: newVersion ? String(newVersion) : null,
    percent: Number(raw.percent) || 0,
    releaseNotes: typeof raw.releaseNotes === 'string' ? raw.releaseNotes : null,
    message: raw.message || null,
    silenced: Boolean(raw.silenced),
  };
}

/**
 * Desktop-only updater state (window.electronAPI). Browser: no-op.
 */
export function useDesktopUpdater() {
  const [state, setState] = useState(null);
  const [dismissedVersion, setDismissedVersion] = useState(null);
  const enabled = typeof window !== 'undefined' && isAutoMediaDesktopApp();

  const apply = useCallback((raw) => {
    const next = normalizeUpdaterPayload(raw);
    if (!next) return;
    setState((prev) => ({
      ...next,
      currentVersion: next.currentVersion || prev?.currentVersion || null,
      newVersion: next.newVersion || (next.status === 'UP_TO_DATE' ? null : prev?.newVersion || null),
    }));
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const api = window.electronAPI;
    let off = () => {};

    api.getInfo?.()
      .then((info) => {
        if (info?.version) {
          setState((prev) => ({ ...(prev || { status: 'IDLE', percent: 0 }), currentVersion: String(info.version) }));
        }
      })
      .catch(() => {});

    api.getUpdateStatus?.().then(apply).catch(() => {});
    if (typeof api.onUpdaterStatus === 'function') {
      off = api.onUpdaterStatus(apply) || (() => {});
    }

    const t = setTimeout(() => {
      const checker = api.checkForUpdatesSilent || api.checkForUpdates;
      if (typeof checker === 'function') {
        Promise.resolve(checker()).catch(() => {});
      }
    }, 1800);

    return () => {
      clearTimeout(t);
      try {
        off();
      } catch {
        /* ignore */
      }
    };
  }, [enabled, apply]);

  const visible =
    enabled &&
    state &&
    !state.silenced &&
    state.newVersion &&
    dismissedVersion !== state.newVersion &&
    (state.status === 'UPDATE_AVAILABLE' || state.status === 'DOWNLOADING' || state.status === 'DOWNLOADED');

  const later = useCallback(() => {
    if (state?.newVersion) setDismissedVersion(state.newVersion);
    const api = window.electronAPI;
    if (typeof api?.dismissUpdate === 'function') api.dismissUpdate();
  }, [state?.newVersion]);

  const upgrade = useCallback(async () => {
    const api = window.electronAPI;
    if (!api) return;
    try {
      if (state?.status === 'DOWNLOADED' && typeof api.quitAndInstall === 'function') {
        await api.quitAndInstall();
        return;
      }
      if (typeof api.openUpdateUi === 'function') await api.openUpdateUi();
      if (typeof api.downloadUpdate === 'function') await api.downloadUpdate();
    } catch {
      /* main shows error state */
    }
  }, [state?.status]);

  return { enabled, state, visible: Boolean(visible), later, upgrade };
}
