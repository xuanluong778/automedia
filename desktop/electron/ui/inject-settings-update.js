/**
 * Injected into https://automedia.vn ONLY from Electron main (zero web source changes).
 * Adds Settings → "Cập nhật phần mềm" panel when Desktop is running.
 */
(function automediaDesktopUpdateSettingsInject() {
  if (window.__AUTOMEDIA_UPDATE_SETTINGS_INJECTED__) return;
  window.__AUTOMEDIA_UPDATE_SETTINGS_INJECTED__ = true;

  const api = window.electronAPI;
  if (!api || !api.isDesktop) return;

  const CARD_ID = 'automedia-desktop-update-card';
  const TAB_ID = 'automedia-desktop-update-tab';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.entries(attrs).forEach(([k, v]) => {
        if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k === 'className') node.className = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v != null) node.setAttribute(k, String(v));
      });
    }
    (children || []).forEach((c) => {
      if (c == null) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  function applyState(card, state) {
    const s = state || {};
    const ver = card.querySelector('[data-role="current"]');
    const status = card.querySelector('[data-role="status"]');
    const newVer = card.querySelector('[data-role="new"]');
    if (ver) ver.textContent = s.currentVersion || '—';
    if (newVer) {
      if (s.newVersion && s.status === 'UPDATE_AVAILABLE') {
        newVer.hidden = false;
        newVer.textContent = `Có bản mới: ${s.newVersion}`;
      } else {
        newVer.hidden = true;
      }
    }
    let text = s.message || '';
    if (s.status === 'UP_TO_DATE') text = 'Bạn đang dùng phiên bản mới nhất';
    if (s.status === 'DOWNLOADING') text = `Đang tải… ${s.percent || 0}%`;
    if (s.status === 'DOWNLOADED') text = 'Bản cập nhật đã sẵn sàng — mở hộp thoại để khởi động lại.';
    if (status) status.textContent = text || '—';
  }

  function buildCard() {
    const card = el('div', {
      id: CARD_ID,
      className: 'panel',
      style: {
        marginTop: '1.1rem',
        padding: '0.9rem 1rem',
        border: '1px solid var(--border, rgba(15,23,42,0.12))',
        borderRadius: '10px',
      },
    });

    card.appendChild(el('h4', { style: { margin: '0 0 0.35rem' } }, ['Cập nhật phần mềm']));
    card.appendChild(
      el('p', { className: 'hint', style: { marginTop: '0' } }, [
        'AutoMedia Desktop kiểm tra cập nhật từ máy chủ chính thức. Không dùng URL tùy ý.',
      ]),
    );
    card.appendChild(
      el('p', { style: { margin: '0.55rem 0 0.2rem', fontSize: '0.9rem' } }, [
        'Phiên bản hiện tại: ',
        el('strong', { 'data-role': 'current' }, ['—']),
      ]),
    );
    card.appendChild(
      el('p', {
        className: 'hint',
        'data-role': 'new',
        style: { margin: '0.2rem 0', color: 'var(--blue, #2563eb)' },
      }, ['']),
    );
    card.querySelector('[data-role="new"]').hidden = true;
    card.appendChild(
      el('p', {
        className: 'hint',
        'data-role': 'status',
        style: { margin: '0.35rem 0 0.75rem' },
      }, ['—']),
    );

    const row = el('div', { style: { display: 'flex', gap: '0.55rem', flexWrap: 'wrap' } });
    const checkBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary',
        onClick: async () => {
          try {
            if (api.openUpdateUi) await api.openUpdateUi();
            await api.checkForUpdates();
          } catch (e) {
            applyState(card, { status: 'ERROR', message: e?.message || 'Lỗi kiểm tra cập nhật', currentVersion: '—' });
          }
        },
      },
      ['Kiểm tra cập nhật'],
    );
    row.appendChild(checkBtn);
    card.appendChild(row);

    if (typeof api.onUpdaterStatus === 'function') {
      api.onUpdaterStatus((payload) => applyState(card, payload));
    }
    if (typeof api.getUpdateStatus === 'function') {
      api.getUpdateStatus().then((s) => applyState(card, s)).catch(() => {});
    } else if (typeof api.getInfo === 'function') {
      api.getInfo().then((info) => applyState(card, { currentVersion: info?.version, status: 'IDLE', message: '' }));
    }

    return card;
  }

  function findGeneralRoot() {
    const headings = Array.from(document.querySelectorAll('h3'));
    const h = headings.find((n) => (n.textContent || '').trim() === 'Cài đặt chung');
    if (!h) return null;
    return h.parentElement;
  }

  function ensureTab() {
    const tabs = document.querySelector('.workspace .panel-tabs') || document.querySelector('.panel-tabs');
    if (!tabs || tabs.querySelector(`#${TAB_ID}`)) return;
    const tab = el(
      'button',
      {
        id: TAB_ID,
        type: 'button',
        className: 'tab',
        onClick: async () => {
          try {
            if (api.openUpdateUi) await api.openUpdateUi();
            else await api.checkForUpdates();
          } catch {
            /* ignore */
          }
        },
      },
      ['Cập nhật phần mềm'],
    );
    tabs.appendChild(tab);
  }

  function ensureCard() {
    ensureTab();
    const root = findGeneralRoot();
    if (!root) return;
    if (document.getElementById(CARD_ID)) return;
    root.appendChild(buildCard());
  }

  const obs = new MutationObserver(() => {
    try {
      ensureCard();
    } catch {
      /* ignore */
    }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  ensureCard();
})();
