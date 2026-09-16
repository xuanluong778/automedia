/**
 * Injected by Electron main after every page load (desktop/ only).
 * Does NOT change the website source. Browser users never receive this script.
 *
 * Goals:
 * 1) Hide download CTAs if React hasn't switched to desktop mode yet
 * 2) Mount a persistent Desktop chrome: brand + credit + real version + update actions
 * 3) Kick silent update check
 */
(function automediaDesktopShellInject() {
  if (window.__AUTOMEDIA_DESKTOP_SHELL__) return;
  window.__AUTOMEDIA_DESKTOP_SHELL__ = true;

  const api = window.electronAPI;
  if (!api || api.isDesktop !== true) {
    console.warn('[AutoMedia Desktop] electronAPI missing — preload failed');
    return;
  }

  const STYLE_ID = 'automedia-desktop-shell-style';
  const CHROME_ID = 'automedia-desktop-shell-chrome';

  function fmtCredit(n) {
    return Number(n || 0).toLocaleString('vi-VN');
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      /* Force-hide web download marketing inside Desktop */
      .desktop-dl,
      .desktop-dl-btn,
      .auth-hero,
      .auth-gate-shell--marketing > .auth-topbar .desktop-dl,
      a.btn[href="/downloads/AutoMedia-Setup.exe"],
      a[href="/downloads/AutoMedia-Setup.exe"] {
        display: none !important;
      }
      .auth-gate-shell--marketing .auth-hero { display: none !important; }

      /* React chrome is redundant under injected shell — avoid double headers */
      body.automedia-desktop-app .desktop-app-chrome {
        display: none !important;
      }

      /* If web desktop auth classes not applied yet, center the login card */
      body.automedia-desktop-app .auth-gate-shell:not(.auth-gate-shell--desktop) {
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        min-height: 100vh !important;
        padding-top: 64px !important;
      }
      body.automedia-desktop-app .auth-gate-shell:not(.auth-gate-shell--desktop) .auth-gate-panel,
      body.automedia-desktop-app .auth-gate-shell:not(.auth-gate-shell--desktop) > .panel {
        margin: 0 auto !important;
        width: min(440px, 100%) !important;
        border-radius: 18px !important;
      }

      #${CHROME_ID} {
        position: fixed; top: 0; left: 0; right: 0; z-index: 2147483000;
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        min-height: 52px; padding: 8px 14px; box-sizing: border-box;
        background: rgba(20,24,36,0.97); border-bottom: 1px solid #2a3144;
        color: #e8eaef; font-family: 'DM Sans', system-ui, sans-serif;
      }
      #${CHROME_ID} .am-brand { display:flex; align-items:center; gap:10px; min-width:0; }
      #${CHROME_ID} .am-logo {
        width:32px;height:32px;border-radius:10px;display:flex;align-items:center;justify-content:center;
        background:linear-gradient(145deg,#2563eb,#1d4ed8);color:#fff;font-weight:700;font-size:14px;
        flex-shrink:0;
      }
      #${CHROME_ID} .am-titles { display:flex; flex-direction:column; gap:1px; min-width:0; }
      #${CHROME_ID} .am-titles strong { font-size:14px; line-height:1.2; }
      #${CHROME_ID} .am-titles span { font-size:11px; color:#8b93a7; }
      #${CHROME_ID} .am-credit {
        appearance:none; margin-left:auto; margin-right:4px; flex-shrink:0;
        display:inline-flex; align-items:baseline; gap:6px;
        padding:6px 12px; border-radius:10px; cursor:pointer;
        border:1px solid rgba(56,189,248,0.4);
        background:linear-gradient(135deg,rgba(14,116,144,0.45),rgba(30,58,138,0.5));
        color:#f8fafc; font:inherit; line-height:1.2;
      }
      #${CHROME_ID} .am-credit:hover { filter:brightness(1.08); border-color:rgba(56,189,248,0.65); }
      #${CHROME_ID} .am-credit.is-low {
        border-color:rgba(251,191,36,0.55);
        background:linear-gradient(135deg,rgba(146,64,14,0.45),rgba(120,53,15,0.4));
      }
      #${CHROME_ID} .am-credit-label {
        font-size:10px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase;
        color:rgba(186,230,253,0.9);
      }
      #${CHROME_ID} .am-credit.is-low .am-credit-label { color:rgba(253,230,138,0.95); }
      #${CHROME_ID} .am-credit-value { font-size:13px; font-weight:700; font-variant-numeric:tabular-nums; }
      #${CHROME_ID} .am-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end; flex-shrink:0; }
      #${CHROME_ID} .am-ver {
        font-size:12px; color:#8b93a7; border:1px solid #2a3144; border-radius:999px;
        padding:3px 8px; background:#1a1f2e;
      }
      #${CHROME_ID} .am-status { font-size:12px; color:#93c5fd; max-width:280px; }
      #${CHROME_ID} button {
        appearance:none; border-radius:8px; border:1px solid #2a3144; background:#1a1f2e; color:#e8eaef;
        font: inherit; font-size:12px; font-weight:600; padding:7px 10px; cursor:pointer;
      }
      #${CHROME_ID} button.primary { background:#2563eb; border-color:transparent; color:#fff; }
      #${CHROME_ID} button:disabled { opacity:0.5; cursor:not-allowed; }
      #${CHROME_ID} .am-progress {
        width:120px; height:6px; border-radius:999px; background:#0b0d14; border:1px solid #2a3144; overflow:hidden;
      }
      #${CHROME_ID} .am-progress > i { display:block; height:100%; width:0%; background:linear-gradient(90deg,#2563eb,#60a5fa); }
      body.automedia-desktop-app { padding-top: 52px !important; }
      body.automedia-desktop-app .app-shell--desktop .sidebar { top: 52px !important; }
      /* body padding already clears the fixed chrome — only keep title spacing via .main-header */
      body.automedia-desktop-app .app-shell--desktop .main { padding-top: 0 !important; }
      body.automedia-desktop-app .app-shell--desktop:has(> .desktop-update-banner) .main {
        padding-top: 66px !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const statusRaw = String(raw.status || raw.phase || '').toUpperCase().replace(/-/g, '_');
    let status = statusRaw;
    if (statusRaw === 'AVAILABLE') status = 'UPDATE_AVAILABLE';
    if (statusRaw === 'NOT_AVAILABLE') status = 'UP_TO_DATE';
    if (statusRaw === 'PROGRESS') status = 'DOWNLOADING';
    const newVersion = raw.newVersion || raw.updateInfo?.version || raw.info?.version || null;
    return {
      status,
      currentVersion: raw.currentVersion || null,
      newVersion: newVersion ? String(newVersion) : null,
      percent: Number(raw.percent) || 0,
      message: raw.message || null,
      silenced: Boolean(raw.silenced),
    };
  }

  function openBilling() {
    try {
      sessionStorage.setItem('veo3pro_app_nav_v1', JSON.stringify({ section: 'service-plans', tab: 'form' }));
    } catch {
      /* ignore */
    }
    try {
      window.location.assign('/account-billing?tab=plans');
    } catch {
      window.location.href = '/#s=service-plans&t=form';
    }
  }

  function loadCredit() {
    const btn = document.querySelector(`#${CHROME_ID} [data-role="credit"]`);
    const valueEl = document.querySelector(`#${CHROME_ID} [data-role="credit-value"]`);
    if (!btn || !valueEl) return;
    fetch('/api/credit/summary', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => {
        if (!d?.ok) {
          valueEl.textContent = '—';
          return;
        }
        const available = Number(d.available) || 0;
        valueEl.textContent = d.useByok ? `BYOK · ${fmtCredit(available)}` : fmtCredit(available);
        btn.classList.toggle('is-low', Boolean(d.lowBalance));
        btn.title = d.useByok
          ? 'Đang dùng API riêng (BYOK). Bấm để xem ví Credit.'
          : 'Credit còn lại. Bấm để xem ví / nâng cấp.';
        btn.setAttribute('aria-label', `Credit còn lại: ${fmtCredit(available)}`);
      })
      .catch(() => {
        valueEl.textContent = '—';
      });
  }

  function ensureChrome() {
    let root = document.getElementById(CHROME_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = CHROME_ID;
      root.innerHTML = `
        <div class="am-brand">
          <div class="am-logo">A</div>
          <div class="am-titles">
            <strong>AutoMedia</strong>
            <span>AutoMedia Desktop</span>
          </div>
        </div>
        <button type="button" class="am-credit" data-role="credit" title="Credit còn lại" aria-label="Credit còn lại">
          <span class="am-credit-label">Credit</span>
          <strong class="am-credit-value" data-role="credit-value">…</strong>
        </button>
        <div class="am-actions">
          <span class="am-status" data-role="status"></span>
          <div class="am-progress" data-role="progress" hidden><i data-role="bar"></i></div>
          <span class="am-ver" data-role="ver">v…</span>
          <button type="button" data-role="check">Kiểm tra cập nhật</button>
          <button type="button" class="primary" data-role="upgrade" hidden>Nâng cấp ngay</button>
        </div>
      `;
      document.documentElement.appendChild(root);

      root.querySelector('[data-role="credit"]').addEventListener('click', openBilling);

      root.querySelector('[data-role="check"]').addEventListener('click', async () => {
        try {
          setStatusText('Đang kiểm tra cập nhật…');
          if (typeof api.openUpdateUi === 'function') await api.openUpdateUi();
          await api.checkForUpdates();
        } catch (e) {
          setStatusText(e?.message || 'Không kiểm tra được cập nhật');
        }
      });
      root.querySelector('[data-role="upgrade"]').addEventListener('click', async () => {
        try {
          const st = normalize(await api.getUpdateStatus?.()) || lastState;
          if (st?.status === 'DOWNLOADED') {
            await api.quitAndInstall();
            return;
          }
          if (typeof api.openUpdateUi === 'function') await api.openUpdateUi();
          await api.downloadUpdate();
        } catch (e) {
          setStatusText(e?.message || 'Không tải được bản cập nhật');
        }
      });

      loadCredit();
      window.setInterval(loadCredit, 60_000);
      window.addEventListener('focus', loadCredit);
    } else if (!root.querySelector('[data-role="credit"]')) {
      // Upgrade older injected chrome without remounting whole bar
      const credit = document.createElement('button');
      credit.type = 'button';
      credit.className = 'am-credit';
      credit.setAttribute('data-role', 'credit');
      credit.title = 'Credit còn lại';
      credit.setAttribute('aria-label', 'Credit còn lại');
      credit.innerHTML =
        '<span class="am-credit-label">Credit</span><strong class="am-credit-value" data-role="credit-value">…</strong>';
      credit.addEventListener('click', openBilling);
      const actions = root.querySelector('.am-actions');
      if (actions) root.insertBefore(credit, actions);
      else root.appendChild(credit);
      loadCredit();
    }
    return root;
  }

  let lastState = null;

  function setStatusText(text) {
    const el = document.querySelector(`#${CHROME_ID} [data-role="status"]`);
    if (el) el.textContent = text || '';
  }

  function renderState(raw) {
    const st = normalize(raw);
    if (!st) return;
    lastState = st;
    const root = ensureChrome();
    const upgradeBtn = root.querySelector('[data-role="upgrade"]');
    const progress = root.querySelector('[data-role="progress"]');
    const bar = root.querySelector('[data-role="bar"]');

    if (st.currentVersion) {
      const ver = root.querySelector('[data-role="ver"]');
      if (ver) ver.textContent = `v${st.currentVersion}`;
    }

    if (st.status === 'CHECKING') {
      setStatusText('Đang kiểm tra cập nhật…');
      upgradeBtn.hidden = true;
      progress.hidden = true;
      return;
    }
    if (st.status === 'UPDATE_AVAILABLE' && st.newVersion && !st.silenced) {
      setStatusText(`Có bản mới: v${st.newVersion}`);
      upgradeBtn.hidden = false;
      upgradeBtn.textContent = 'Nâng cấp ngay';
      upgradeBtn.disabled = false;
      progress.hidden = true;
      return;
    }
    if (st.status === 'DOWNLOADING') {
      setStatusText(`Đang tải cập nhật… ${st.percent || 0}%`);
      upgradeBtn.hidden = false;
      upgradeBtn.textContent = 'Đang tải…';
      upgradeBtn.disabled = true;
      progress.hidden = false;
      bar.style.width = `${Math.max(0, Math.min(100, st.percent || 0))}%`;
      return;
    }
    if (st.status === 'DOWNLOADED') {
      setStatusText(st.newVersion ? `AutoMedia ${st.newVersion} đã sẵn sàng` : 'Bản cập nhật đã sẵn sàng');
      upgradeBtn.hidden = false;
      upgradeBtn.textContent = 'Khởi động lại & cập nhật';
      upgradeBtn.disabled = false;
      progress.hidden = false;
      bar.style.width = '100%';
      return;
    }
    if (st.status === 'ERROR') {
      setStatusText(st.message || 'Lỗi cập nhật — thử lại');
      upgradeBtn.hidden = true;
      progress.hidden = true;
      return;
    }
    if (st.status === 'UP_TO_DATE') {
      setStatusText('Bạn đang dùng phiên bản mới nhất');
      upgradeBtn.hidden = true;
      progress.hidden = true;
    }
  }

  document.documentElement.classList.add('automedia-desktop-app');
  document.body?.classList.add('automedia-desktop-app');
  ensureStyle();
  ensureChrome();

  api.getInfo?.()
    .then((info) => {
      const ver = document.querySelector(`#${CHROME_ID} [data-role="ver"]`);
      if (ver && info?.version) ver.textContent = `v${info.version}`;
      lastState = { ...(lastState || {}), currentVersion: info?.version || null, status: lastState?.status || 'IDLE' };
    })
    .catch(() => {});

  api.getUpdateStatus?.().then(renderState).catch(() => {});
  if (typeof api.onUpdaterStatus === 'function') {
    api.onUpdaterStatus(renderState);
  }

  setTimeout(() => {
    const checker = api.checkForUpdatesSilent || api.checkForUpdates;
    if (typeof checker === 'function') {
      Promise.resolve(checker())
        .then(() => api.getUpdateStatus?.().then(renderState))
        .catch(() => {});
    }
  }, 2000);

  // Keep body class if React remounts
  const obs = new MutationObserver(() => {
    document.body?.classList.add('automedia-desktop-app');
    ensureStyle();
    ensureChrome();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
})();
