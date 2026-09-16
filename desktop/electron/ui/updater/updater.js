'use strict';

const api = window.updaterUI;

const els = {
  lead: document.getElementById('lead'),
  currentVersion: document.getElementById('currentVersion'),
  newVersion: document.getElementById('newVersion'),
  newVersionCard: document.getElementById('newVersionCard'),
  progressWrap: document.getElementById('progressWrap'),
  progressBar: document.getElementById('progressBar'),
  progressLabel: document.getElementById('progressLabel'),
  notesWrap: document.getElementById('notesWrap'),
  releaseNotes: document.getElementById('releaseNotes'),
  errorText: document.getElementById('errorText'),
  actions: document.getElementById('actions'),
  title: document.getElementById('title'),
  btnClose: document.getElementById('btnClose'),
};

function btn(label, opts = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn ${opts.primary ? 'btn-primary' : 'btn-secondary'}`;
  b.textContent = label;
  if (opts.disabled) b.disabled = true;
  if (opts.onClick) b.addEventListener('click', opts.onClick);
  return b;
}

function render(state) {
  const s = state || {};
  const status = s.status || 'IDLE';
  els.currentVersion.textContent = s.currentVersion || '—';
  els.lead.textContent = s.message || '—';

  const hasNew = Boolean(s.newVersion) && status !== 'UP_TO_DATE';
  els.newVersionCard.hidden = !hasNew;
  els.newVersion.textContent = s.newVersion || '—';

  const downloading = status === 'DOWNLOADING';
  els.progressWrap.hidden = !(downloading || status === 'DOWNLOADED');
  const pct = Number(s.percent) || 0;
  els.progressBar.style.width = `${pct}%`;
  els.progressLabel.textContent = `${pct}%`;

  if (s.releaseNotes) {
    els.notesWrap.hidden = false;
    els.releaseNotes.textContent = s.releaseNotes;
  } else {
    els.notesWrap.hidden = true;
    els.releaseNotes.textContent = '';
  }

  const isError = status === 'ERROR';
  els.errorText.hidden = !isError;
  els.errorText.textContent = isError ? s.message || 'Có lỗi khi cập nhật.' : '';

  els.actions.innerHTML = '';

  if (status === 'CHECKING') {
    els.title.textContent = 'Đang kiểm tra cập nhật';
    els.actions.appendChild(btn('Đóng', { onClick: () => api.close() }));
    return;
  }

  if (status === 'UPDATE_AVAILABLE') {
    els.title.textContent = s.newVersion ? `AutoMedia ${s.newVersion} đã sẵn sàng` : 'AutoMedia có phiên bản mới';
    els.actions.appendChild(btn('Để sau', { onClick: () => api.later() }));
    els.actions.appendChild(
      btn('Nâng cấp ngay', {
        primary: true,
        onClick: () => api.download(),
      }),
    );
    return;
  }

  if (status === 'DOWNLOADING') {
    els.title.textContent = 'Đang tải bản cập nhật';
    els.actions.appendChild(btn('Ẩn (tải nền)', { onClick: () => api.close() }));
    return;
  }

  if (status === 'DOWNLOADED') {
    els.title.textContent = 'Bản cập nhật đã sẵn sàng';
    els.actions.appendChild(btn('Để sau', { onClick: () => api.close() }));
    els.actions.appendChild(
      btn('Khởi động lại & cập nhật', {
        primary: true,
        onClick: () => api.quitAndInstall(),
      }),
    );
    return;
  }

  if (status === 'ERROR') {
    els.title.textContent = 'Không thể cập nhật';
    els.actions.appendChild(btn('Đóng', { onClick: () => api.close() }));
    els.actions.appendChild(
      btn('Thử lại', {
        primary: true,
        onClick: () => api.retry(),
      }),
    );
    return;
  }

  if (status === 'UP_TO_DATE') {
    els.title.textContent = 'Bạn đang dùng bản mới nhất';
    els.actions.appendChild(btn('Đóng', { primary: true, onClick: () => api.close() }));
    return;
  }

  els.title.textContent = 'Cập nhật phần mềm';
  els.actions.appendChild(btn('Kiểm tra cập nhật', { primary: true, onClick: () => api.check() }));
  els.actions.appendChild(btn('Đóng', { onClick: () => api.close() }));
}

els.btnClose.addEventListener('click', () => api.close());

api.onStatus((payload) => render(payload));
api.getStatus().then(render).catch(() => render({ status: 'ERROR', message: 'Không đọc được trạng thái cập nhật.' }));
