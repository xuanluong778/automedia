/**
 * Desktop Electron injects #automedia-desktop-shell-chrome (high z-index).
 * That bar ships inside the installed app and may not include Credit yet.
 * This web-side patch mounts/refreshes Credit on that chrome for current installs.
 */

const CHROME_ID = 'automedia-desktop-shell-chrome';
const STYLE_ID = 'automedia-desktop-shell-credit-style';

function fmtCredit(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}

function ensureCreditStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #${CHROME_ID} .am-credit {
      appearance: none;
      margin-left: auto;
      margin-right: 4px;
      flex-shrink: 0;
      display: inline-flex;
      align-items: baseline;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 10px;
      cursor: pointer;
      border: 1px solid rgba(56, 189, 248, 0.4);
      background: linear-gradient(135deg, rgba(14, 116, 144, 0.45), rgba(30, 58, 138, 0.5));
      color: #f8fafc;
      font: inherit;
      line-height: 1.2;
    }
    #${CHROME_ID} .am-credit:hover {
      filter: brightness(1.08);
      border-color: rgba(56, 189, 248, 0.65);
    }
    #${CHROME_ID} .am-credit.is-low {
      border-color: rgba(251, 191, 36, 0.55);
      background: linear-gradient(135deg, rgba(146, 64, 14, 0.45), rgba(120, 53, 15, 0.4));
    }
    #${CHROME_ID} .am-credit-label {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: rgba(186, 230, 253, 0.9);
    }
    #${CHROME_ID} .am-credit.is-low .am-credit-label {
      color: rgba(253, 230, 138, 0.95);
    }
    #${CHROME_ID} .am-credit-value {
      font-size: 13px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    body.automedia-desktop-app .desktop-app-chrome {
      display: none !important;
    }
    /* Override older inject shells that forced calc(1.5rem + 52px) on .main (double gap). */
    body.automedia-desktop-app .app-shell--desktop .main {
      padding-top: 0 !important;
    }
    body.automedia-desktop-app .app-shell--desktop:has(> .desktop-update-banner) .main {
      padding-top: 66px !important;
    }
  `;
  document.documentElement.appendChild(style);
}

function openBilling(onOpenCredit) {
  if (typeof onOpenCredit === 'function') {
    onOpenCredit();
    return;
  }
  try {
    sessionStorage.setItem('veo3pro_app_nav_v1', JSON.stringify({ section: 'service-plans', tab: 'form' }));
  } catch {
    /* ignore */
  }
  window.location.assign('/account-billing?tab=plans');
}

function refreshCreditValue() {
  const valueEl = document.querySelector(`#${CHROME_ID} [data-role="credit-value"]`);
  const btn = document.querySelector(`#${CHROME_ID} [data-role="credit"]`);
  if (!valueEl || !btn) return;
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

function ensureCreditButton(onOpenCredit) {
  const root = document.getElementById(CHROME_ID);
  if (!root) return false;
  ensureCreditStyle();
  let btn = root.querySelector('[data-role="credit"]');
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'am-credit';
    btn.setAttribute('data-role', 'credit');
    btn.title = 'Credit còn lại';
    btn.setAttribute('aria-label', 'Credit còn lại');
    btn.innerHTML =
      '<span class="am-credit-label">Credit</span><strong class="am-credit-value" data-role="credit-value">…</strong>';
    btn.addEventListener('click', () => openBilling(onOpenCredit));
    const actions = root.querySelector('.am-actions');
    if (actions) root.insertBefore(btn, actions);
    else root.appendChild(btn);
  }
  refreshCreditValue();
  return true;
}

/**
 * Start patching Desktop inject chrome with Credit.
 * @param {{ onOpenCredit?: () => void }} [opts]
 * @returns {() => void} cleanup
 */
export function startDesktopShellCredit(opts = {}) {
  if (typeof window === 'undefined' || !window.electronAPI?.isDesktop) {
    return () => {};
  }

  const onOpenCredit = opts.onOpenCredit;
  let tries = 0;
  let intervalId = 0;
  let pollId = 0;

  const tick = () => {
    if (ensureCreditButton(onOpenCredit)) {
      if (intervalId) {
        window.clearInterval(intervalId);
        intervalId = 0;
      }
      if (!pollId) {
        pollId = window.setInterval(refreshCreditValue, 60_000);
      }
      return true;
    }
    tries += 1;
    return tries > 40;
  };

  tick();
  intervalId = window.setInterval(() => {
    if (tick()) {
      window.clearInterval(intervalId);
      intervalId = 0;
    }
  }, 500);

  const onFocus = () => refreshCreditValue();
  window.addEventListener('focus', onFocus);

  const obs = new MutationObserver(() => {
    ensureCreditButton(onOpenCredit);
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

  return () => {
    if (intervalId) window.clearInterval(intervalId);
    if (pollId) window.clearInterval(pollId);
    window.removeEventListener('focus', onFocus);
    obs.disconnect();
  };
}
