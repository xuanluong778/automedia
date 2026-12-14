import { useId, useMemo } from 'react';

const PROMPT_LIMIT = 8000;

function VideoIcon({ className = '' }) {
  return (
    <svg className={className} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="m10 9 5 3-5 3V9Z" />
    </svg>
  );
}

const PROMPT_TEMPLATES = [
  {
    label: 'Giới thiệu spa',
    text: 'Quảng cáo spa thư giãn sang trọng: chuyên viên trị liệu chăm sóc da mặt nhẹ nhàng cho khách nữ trong phòng ánh sáng vàng ấm, tinh dầu thiên nhiên, camera dolly-in chậm mượt mà, tông màu điện ảnh.',
  },
  {
    label: 'Quảng cáo sản phẩm',
    text: 'Cận cảnh sản phẩm cao cấp đặt trên bệ đá tự nhiên dưới ánh sáng studio mềm, giọt sương nhẹ rơi, camera xoay vòng 45 độ làm nổi bật chi tiết bề mặt và chất liệu sang trọng.',
  },
  {
    label: 'Review dịch vụ',
    text: 'Người mẫu trẻ thân thiện trải nghiệm dịch vụ tại không gian hiện đại, nụ cười tự nhiên, ánh sáng ban ngày qua cửa kính lớn, góc máy trung cảnh chuyển động êm ái theo nhân vật.',
  },
  {
    label: 'Doanh nghiệp',
    text: 'Đội ngũ chuyên gia làm việc trong văn phòng kính hiện đại lúc bình minh, góc máy rộng lia chậm qua không gian chuyên nghiệp, ánh sáng tự nhiên sắc nét, phong cách phim doanh nghiệp.',
  },
  {
    label: 'Du lịch',
    text: 'Cảnh bình minh trên bãi biển nhiệt đới trong xanh, người lữ hành bước dọc bờ cát trắng mịn, flycam bay thấp lướt qua mặt nước ánh vàng, chuyển động điện ảnh mượt mà.',
  },
];

function estimateVideoCredits({ model, resolution, sceneCount, wanEnabled }) {
  if (model === 'wan-gpu') {
    return wanEnabled ? { credits: null, label: 'GPU tự host (0 credit hệ thống)' } : { credits: null, label: 'WAN chưa bật trên server' };
  }
  const res = String(resolution || '1080p').toLowerCase();
  const isLite = model.includes('lite');
  const isStd = model.includes('generate-preview') && !model.includes('fast') && !isLite;
  let perClip = 253;
  if (isLite) {
    perClip = res === '720p' ? 104 : 161;
  } else if (isStd) {
    perClip = res === '4k' ? 1265 : 828;
  } else {
    perClip = res === '4k' ? 633 : res === '720p' ? 207 : 253;
  }
  const total = perClip * Math.max(1, sceneCount);
  return { credits: total, perClip, label: `~${total.toLocaleString('vi-VN')} credits` };
}

/**
 * Text → Video studio (clean, context-aware UX).
 */
export default function TextVideoStudio({
  prompt,
  setPrompt,
  onOpenPromptAi,
  durationSec,
  setDurationSec,
  aspectRatio,
  setAspectRatio,
  resolution,
  qualityPreset,
  setQualityPreset,
  qualityPresets,
  model,
  setModel,
  models,
  wanEnabled = false,
  vbeeReady = false,
  creditSummary = null,
  hasGeminiKey = false,
  preferUltraProfile = false,
  onOpenSettingsApi,
  language,
  setLanguage,
  languages,
  videoStylePresetId,
  setVideoStylePresetId,
  videoStylePresets,
  activeApiProfileSlug,
  setActiveApiProfileSlug,
  chromeProfiles,
  chromeProfilesBusy,
  voiceLibraryPick,
  onOpenVoicePicker,
  onClearVoice,
  textVideoSceneInput,
  setTextVideoSceneInput,
  textVideoSceneMax,
  outputDir,
  autoSaveEnabled = false,
  onToggleAutoSave,
  onPickOutputDir,
  advancedOpen,
  setAdvancedOpen,
  busy,
  cancelRequested,
  onCancel,
  onCreate,
  canCreate,
  progressPct,
  progressStage,
  lastApiSourceLabel,
  runError,
  aspects,
  latestVideo = null,
  onOpenPreview,
  onDownloadVideo,
  onJumpToResults,
}) {
  const promptId = useId();
  const advancedId = useId();
  const isGpu = model === 'wan-gpu';
  const promptText = String(prompt || '');
  const voiceBlocked = Boolean(voiceLibraryPick?.code && !vbeeReady);
  const needsApiKey = !isGpu && !hasGeminiKey && !preferUltraProfile;
  const createHint = voiceBlocked
    ? 'Giọng đọc chưa sẵn sàng. Bỏ chọn giọng hoặc cấu hình Vbee trong Cài đặt.'
    : !canCreate
      ? isGpu ? 'Model WAN chưa được bật. Chọn model Veo để tiếp tục.' : 'Kết nối API trong Cài đặt để bắt đầu.'
      : promptText.length > PROMPT_LIMIT
        ? 'Rút gọn mô tả còn tối đa 8.000 ký tự.'
        : !promptText.trim()
          ? 'Nhập mô tả hoặc chọn một mẫu gợi ý để bắt đầu.'
          : 'Kiểm tra thiết lập và tạo video của bạn.';
  const sceneCount = Math.min(
    textVideoSceneMax,
    Math.max(1, Number.parseInt(String(textVideoSceneInput || '1').trim(), 10) || 1),
  );
  const isMultiScene = sceneCount > 1;
  const veoDurationLocked = !isGpu && (resolution === '1080p' || resolution === '4k' || isMultiScene);
  const effectiveDurationPerScene = isGpu
    ? Number(durationSec) === 10
      ? 10
      : 5
    : veoDurationLocked
      ? 8
      : [4, 6, 8].includes(Number(durationSec))
        ? Number(durationSec)
        : 8;
  const totalEstimatedSec = effectiveDurationPerScene * sceneCount;

  const selectedModelMeta = models.find((m) => m.id === model) || models[0];
  const est = useMemo(
    () => estimateVideoCredits({ model, resolution, sceneCount, wanEnabled }),
    [model, resolution, sceneCount, wanEnabled],
  );

  const stageLabel =
    progressStage === 'queued'
      ? 'Đang xếp hàng GPU…'
      : progressStage === 'loading_weights'
        ? 'Đang tải model…'
        : progressStage === 'generating'
          ? 'Đang sinh video…'
          : progressStage === 'voice'
            ? 'Đang tạo giọng đọc…'
            : progressStage === 'concat'
              ? 'Đang ghép phân cảnh…'
              : progressStage === 'validate'
                ? 'Đang kiểm tra MP4…'
                : progressStage === 'completed'
                  ? 'Hoàn tất'
                  : busy
                    ? 'Đang xử lý…'
                    : null;

  const updateScenes = (nextVal) => {
    const clamped = Math.min(textVideoSceneMax, Math.max(1, nextVal));
    setTextVideoSceneInput(String(clamped));
  };

  const applyTemplate = (tpl) => {
    const cur = String(prompt || '').trim();
    const next = cur ? `${cur}\n${tpl.text}` : tpl.text;
    if (next.length <= PROMPT_LIMIT) setPrompt(next);
  };

  return (
    <div className="tvs">
      <fieldset className="tvs-main" disabled={busy} aria-label="Thiết lập video">
        {/* Bước 1: Nội dung & Prompt */}
        <section className="tvs-card">
          <header className="tvs-card-head">
            <span className="tvs-step">1</span>
            <div className="tvs-card-head-text">
              <h3><label htmlFor={promptId}>Mô tả video</label></h3>
              <p>Bạn muốn tạo video như thế nào?</p>
            </div>
            <div className="tvs-head-actions">
              {String(prompt || '').trim() ? (
                <button
                  type="button"
                  className="btn btn-secondary tvs-btn-sm"
                  onClick={() => setPrompt('')}
                  disabled={busy}
                  title="Xóa toàn bộ prompt"
                >
                  Xóa
                </button>
              ) : null}
              <button type="button" className="btn btn-secondary tvs-btn-sm" onClick={onOpenPromptAi}>
                <span aria-hidden="true">✦</span> Viết bằng AI
              </button>
            </div>
          </header>
          <div className="tvs-card-body">
            <textarea
              id={promptId}
              className="input tvs-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={PROMPT_LIMIT}
              aria-describedby={`${promptId}-count`}
              placeholder="Ví dụ: Cô gái trẻ bước vào spa sang trọng, ánh sáng vàng ấm, máy quay tiến chậm từ toàn cảnh vào khuôn mặt rạng rỡ…"
              rows={5}
            />
            <div className="tvs-prompt-footer">
              <div className="tvs-quick-tags" role="group" aria-label="Mẫu gợi ý nhanh">
                <span className="tvs-quick-label">Mẫu nhanh:</span>
                {PROMPT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    className="tvs-tag"
                    onClick={() => applyTemplate(tpl)}
                    title={tpl.text}
                    disabled={(promptText.trim() ? `${promptText.trim()}\n${tpl.text}` : tpl.text).length > PROMPT_LIMIT}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
              <div id={`${promptId}-count`} className="tvs-charcount">{promptText.length.toLocaleString('vi-VN')} / 8.000</div>
            </div>
          </div>
        </section>

        {/* Bước 2: Cấu hình video (2 hàng × 3 cột) */}
        <section className="tvs-card">
          <header className="tvs-card-head">
            <span className="tvs-step">2</span>
            <div className="tvs-card-head-text">
              <h3>Thiết lập video</h3>
              <p>Chọn định dạng phù hợp với nội dung của bạn.</p>
            </div>
          </header>
          <div className="tvs-card-body tvs-grid tvs-grid--3">
            {/* Hàng 1: Model | Độ phân giải | Thời lượng mỗi cảnh */}
            <label className="tvs-field">
              <div className="tvs-field-label-row">
                <span>Model tạo video</span>
                <span className={`tvs-status-pill ${isGpu ? (wanEnabled ? 'ok' : 'warn') : 'ok'}`}>
                  {isGpu ? (wanEnabled ? 'WAN' : 'Chưa bật') : preferUltraProfile ? 'Ultra' : 'Veo'}
                </span>
              </div>
              <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                {models.map((m) => {
                  const isWanOpt = m.id === 'wan-gpu';
                  const suffix = isWanOpt && !wanEnabled ? ' (Chưa bật trên server)' : '';
                  return (
                    <option key={m.id} value={m.id}>
                      {m.label}
                      {suffix}
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="tvs-field">
              <span>{isGpu ? 'Chất lượng WAN' : 'Độ phân giải'}</span>
              <select
                className="input"
                value={qualityPreset}
                onChange={(e) => setQualityPreset(e.target.value)}
              >
                {qualityPresets.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="tvs-field">
              <span>
                Thời lượng mỗi cảnh{' '}
                {veoDurationLocked ? <em className="tvs-inline-note">· cố định</em> : null}
              </span>
              {isGpu ? (
                <select className="input" value={effectiveDurationPerScene} onChange={(e) => setDurationSec(Number(e.target.value))}>
                  <option value={5}>5 giây</option>
                  <option value={10}>10 giây (2 đoạn)</option>
                </select>
              ) : (
                <select
                  className="input"
                  value={effectiveDurationPerScene}
                  disabled={veoDurationLocked}
                  onChange={(e) => setDurationSec(Number(e.target.value))}
                  title={veoDurationLocked ? 'Veo 1080p, 4K và đa phân cảnh bắt buộc 8 giây/cảnh' : 'Chọn thời lượng mỗi cảnh'}
                >
                  <option value={4}>4 giây</option>
                  <option value={6}>6 giây</option>
                  <option value={8}>8 giây</option>
                </select>
              )}
            </label>

            {/* Hàng 2: Số phân cảnh | Tỷ lệ khung hình | Giọng đọc */}
            <div className="tvs-field">
              <label htmlFor={`${promptId}-scenes`}>
                Số phân cảnh <em className="tvs-inline-note">(~{totalEstimatedSec}s)</em>
              </label>
              <div className="tvs-stepper">
                <button
                  type="button"
                  className="btn btn-secondary tvs-stepper-btn"
                  disabled={busy || sceneCount <= 1}
                  onClick={() => updateScenes(sceneCount - 1)}
                  aria-label="Giảm số phân cảnh"
                >
                  −
                </button>
                <input
                  id={`${promptId}-scenes`}
                  className="input tvs-stepper-input"
                  type="number"
                  min={1}
                  max={textVideoSceneMax}
                  value={textVideoSceneInput}
                  onChange={(e) => setTextVideoSceneInput(e.target.value)}
                  onBlur={() => updateScenes(Number.parseInt(String(textVideoSceneInput).trim(), 10) || 1)}
                  aria-label="Số phân cảnh"
                />
                <button
                  type="button"
                  className="btn btn-secondary tvs-stepper-btn"
                  disabled={busy || sceneCount >= textVideoSceneMax}
                  onClick={() => updateScenes(sceneCount + 1)}
                  aria-label="Tăng số phân cảnh"
                >
                  +
                </button>
              </div>
            </div>

            <label className="tvs-field">
              <span>Tỷ lệ khung hình</span>
              <select className="input" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
                {aspects.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id === '16:9' ? 'Ngang (16:9)' : a.id === '9:16' ? 'Dọc (9:16)' : a.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="tvs-field">
              <div className="tvs-field-label-row">
                <span>Giọng đọc <span className="tvs-optional">· tùy chọn</span></span>
              </div>
              <div className="tvs-voice-row tvs-voice-row--compact">
                <button type="button" className="tvs-voice-btn" onClick={onOpenVoicePicker} aria-label="Chọn giọng đọc">
                  <span className="tvs-voice-name">{voiceLibraryPick?.code ? voiceLibraryPick.name : 'Âm thanh gốc'}</span>
                  <span className="tvs-voice-link" aria-hidden="true">Đổi <span>→</span></span>
                </button>
                {voiceLibraryPick?.code ? (
                  <button
                    type="button"
                    className="btn btn-secondary tvs-voice-clear"
                    onClick={onClearVoice}
                    title="Bỏ chọn giọng đọc"
                    aria-label="Bỏ chọn giọng đọc"
                  >
                    ×
                  </button>
                ) : null}
              </div>
            </div>

            {voiceLibraryPick?.code && !vbeeReady ? (
              <div className="tvs-inline-warn tvs-field--wide">
                Giọng đọc chưa sẵn sàng. Bỏ chọn giọng để giữ âm thanh gốc, hoặc cấu hình Vbee trong Cài đặt.
              </div>
            ) : null}
          </div>
        </section>

        {/* Các thiết lập ít dùng được thu gọn. */}
        <section className="tvs-card tvs-card--advanced">
          <button
            type="button"
            className="tvs-advanced-toggle"
            onClick={() => setAdvancedOpen(!advancedOpen)}
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
          >
            <span className="tvs-advanced-label">Tùy chọn nâng cao <small>Ngôn ngữ, phong cách, API &amp; lưu trữ</small></span>
            <svg className={`tvs-chevron ${advancedOpen ? 'is-open' : ''}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
            <div id={advancedId} className="tvs-card-body tvs-grid" hidden={!advancedOpen}>
              <label className="tvs-field">
                <span>Ngôn ngữ thoại / kịch bản</span>
                <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {languages.map((lang) => <option key={lang.id} value={lang.id}>{lang.label}</option>)}
                </select>
              </label>
              <label className="tvs-field">
                <span>Phong cách video</span>
                <select className="input" value={videoStylePresetId} onChange={(e) => setVideoStylePresetId(e.target.value)}>
                  {videoStylePresets.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </label>
              {!isGpu ? (
                <label className="tvs-field tvs-field--wide">
                  <span>Profile API ưu tiên</span>
                  <select
                    className="input"
                    value={activeApiProfileSlug}
                    onChange={(e) => setActiveApiProfileSlug(e.target.value)}
                    disabled={chromeProfilesBusy}
                  >
                    <option value="">Tự động chọn</option>
                    {chromeProfiles.map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.displayName || p.slug}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="tvs-field tvs-field--wide">
                <div className="tvs-field-label-row">
                  <span>Lưu video MP4</span>
                  <label className="tvs-autosave-check">
                    <input
                      type="checkbox"
                      checked={Boolean(autoSaveEnabled)}
                      onChange={(e) => onToggleAutoSave?.(e.target.checked)}
                    />
                    <span>Tự động lưu</span>
                  </label>
                </div>
                <div className="path-input-wrap">
                  <input
                    className="input path-input"
                    readOnly
                    value={outputDir || 'Lưu trong trình duyệt'}
                    aria-label="Thư mục lưu video"
                  />
                  <button type="button" className="btn btn-secondary path-input-folder" onClick={onPickOutputDir}>
                    Chọn thư mục
                  </button>
                </div>
              </div>
            </div>
        </section>
      </fieldset>

      <aside className="tvs-side" aria-label="Tóm tắt và tạo video">
        <section className="tvs-side-card tvs-create-card">
          <div className="tvs-side-heading">
            <h3>Tóm tắt video</h3>
            <VideoIcon />
          </div>
          <dl className="tvs-summary-details">
            <div><dt>Model</dt><dd>{selectedModelMeta?.label?.split('—')[0]?.trim() || model}</dd></div>
            <div><dt>Định dạng</dt><dd>{isGpu ? qualityPresets.find((q) => q.id === qualityPreset)?.label || qualityPreset : resolution.toUpperCase()} · {aspectRatio}</dd></div>
            <div><dt>Thời lượng</dt><dd>{sceneCount} cảnh · ~{totalEstimatedSec} giây</dd></div>
          </dl>
          <div className="tvs-cost">
            <span>Chi phí ước tính</span>
            {est.credits != null ? <strong>~{est.credits.toLocaleString('vi-VN')} <small>credits</small></strong> : <strong className="tvs-cost-label">{est.label}</strong>}
          </div>
          {creditSummary ? (
            <div className="tvs-balance">
              <span>Số dư <strong>{Number(creditSummary.available || 0).toLocaleString('vi-VN')} cr</strong></span>
              <span className="tvs-plan">{creditSummary.planName || creditSummary.planId}</span>
            </div>
          ) : null}
          {needsApiKey ? (
            <div className="tvs-key-notice">
              <span>Kết nối Gemini API để tạo video.</span>
              <button type="button" onClick={onOpenSettingsApi} disabled={busy}>Cấu hình API <span aria-hidden="true">→</span></button>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-primary tvs-create"
            disabled={!canCreate || busy || voiceBlocked || !promptText.trim() || promptText.length > PROMPT_LIMIT}
            onClick={onCreate}
            aria-describedby={`${promptId}-create-hint`}
          >
            {busy ? 'Đang tạo video…' : <><VideoIcon /> Tạo video <span aria-hidden="true">→</span></>}
          </button>
          {busy ? (
            <button type="button" className="btn btn-secondary tvs-cancel" onClick={onCancel} disabled={cancelRequested}>
              {cancelRequested ? 'Đang hủy…' : 'Hủy tạo video'}
            </button>
          ) : null}
          <p id={`${promptId}-create-hint`} className="tvs-create-hint">{busy ? 'Bạn có thể hủy trong khi video đang được xử lý.' : createHint}</p>

        {(busy || progressPct > 0) && (
          <div className="tvs-progress" role="status" aria-live="polite">
            <div className="tvs-progress-meta">
              <strong>{stageLabel || 'Tiến độ'}</strong>
              <span>{Math.min(100, Math.round(progressPct))}%</span>
            </div>
            <div className="tvs-progress-track" role="progressbar" aria-label="Tiến độ tạo video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, Math.round(progressPct)))}>
              <div className="tvs-progress-bar" style={{ width: `${Math.min(100, progressPct)}%` }} />
            </div>
            {lastApiSourceLabel ? <div className="tvs-progress-source">Nguồn: {lastApiSourceLabel}</div> : null}
          </div>
        )}
        {runError ? <div className="tvs-inline-warn tvs-run-error" role="alert">{runError}</div> : null}
        </section>

        <div className="tvs-side-card">
          <div className="tvs-side-heading">
            <h3>Xem trước</h3>
            {latestVideo ? <span className="tvs-optional">Mới nhất</span> : null}
          </div>
          {latestVideo ? (
            <div className="tvs-side-preview">
              <video src={latestVideo.src} controls playsInline preload="metadata" className="tvs-side-video" />
              <div className="tvs-side-video-name" title={latestVideo.name}>
                {latestVideo.name}
              </div>
              <div className="tvs-side-video-actions">
                <button type="button" className="btn btn-secondary tvs-btn-sm" onClick={() => onOpenPreview?.(latestVideo)}>
                  Phóng to
                </button>
                <button type="button" className="btn btn-secondary tvs-btn-sm" onClick={() => onDownloadVideo?.(latestVideo.id)}>
                  Tải về
                </button>
                <button type="button" className="btn btn-secondary tvs-btn-sm" onClick={onJumpToResults}>
                  Danh sách
                </button>
              </div>
            </div>
          ) : (
            <div className="tvs-preview-empty">
              <VideoIcon />
              <span>Video của bạn sẽ xuất hiện tại đây</span>
              <small>{aspectRatio} · {isGpu ? 'WAN' : resolution.toUpperCase()}</small>
            </div>
          )}
        </div>

        <details className="tvs-tips">
          <summary>Mẹo viết mô tả hiệu quả</summary>
          <ol>
            <li>Mô tả chủ thể, bối cảnh, ánh sáng và chuyển động máy quay.</li>
            <li>Dùng Veo Fast để thử ý tưởng với chi phí thấp hơn.</li>
            <li>Tăng số phân cảnh để tạo video dài và tự động ghép thành một file.</li>
          </ol>
        </details>
      </aside>
    </div>
  );
}
