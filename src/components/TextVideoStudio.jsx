/**
 * Text → Video studio shell (mockup layout).
 * Keeps all existing controls; regroups into content / config / voice / advanced.
 */
export default function TextVideoStudio({
  prompt,
  setPrompt,
  onOpenPromptAi,
  durationSec,
  setDurationSec,
  aspectRatio,
  setAspectRatio,
  qualityPreset,
  setQualityPreset,
  qualityPresets,
  model,
  setModel,
  models,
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
  textVideoSceneInput,
  setTextVideoSceneInput,
  textVideoSceneMax,
  outputDir,
  setOutputDir,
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
}) {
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
                : busy
                  ? 'Đang xử lý…'
                  : null;

  return (
    <div className="tvs">
      <div className="tvs-main">
        <section className="tvs-card">
          <header className="tvs-card-head">
            <span className="tvs-step">1</span>
            <div>
              <h3>Nội dung &amp; Prompt</h3>
              <p>Mô tả rõ nhân vật, bối cảnh, ánh sáng và chuyển động.</p>
            </div>
          </header>
          <div className="tvs-card-body">
            <div className="tvs-prompt-actions">
              <button type="button" className="btn btn-secondary" onClick={onOpenPromptAi}>
                Tạo Prompt AI
              </button>
            </div>
            <textarea
              className="input tvs-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ví dụ: Quay chậm không gian spa sang trọng, ánh sáng vàng ấm, camera trôi nhẹ qua giường massage…"
              rows={7}
            />
            <div className="tvs-charcount">{String(prompt || '').length}/8000</div>
            <div className="tvs-quick-tags" role="group" aria-label="Gợi ý nhanh">
              {[
                'Giới thiệu spa',
                'Quảng cáo sản phẩm',
                'Review dịch vụ',
                'Doanh nghiệp',
                'Du lịch',
              ].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="tvs-tag"
                  onClick={() => {
                    const next = String(prompt || '').trim();
                    setPrompt(next ? `${next}\n${tag}` : tag);
                  }}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="tvs-card">
          <header className="tvs-card-head">
            <span className="tvs-step">2</span>
            <div>
              <h3>Cấu hình video</h3>
              <p>Thời lượng, khung hình, model và chất lượng.</p>
            </div>
          </header>
          <div className="tvs-card-body tvs-grid">
            <label className="tvs-field">
              <span>Thời lượng / cảnh</span>
              <select className="input" value={durationSec} onChange={(e) => setDurationSec(Number(e.target.value))}>
                <option value={5}>5 giây</option>
                <option value={10}>10 giây (khuyến nghị)</option>
              </select>
            </label>
            <label className="tvs-field">
              <span>Tỷ lệ khung hình</span>
              <select className="input" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
                {aspects.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="tvs-field">
              <span>Chất lượng</span>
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
              <span>Model</span>
              <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="tvs-field">
              <span>Ngôn ngữ</span>
              <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
                {languages.map((lang) => (
                  <option key={lang.id} value={lang.id}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="tvs-field">
              <span>Phong cách video</span>
              <select
                className="input"
                value={videoStylePresetId}
                onChange={(e) => setVideoStylePresetId(e.target.value)}
              >
                {videoStylePresets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className="tvs-card">
          <header className="tvs-card-head">
            <span className="tvs-step">3</span>
            <div>
              <h3>Giọng đọc &amp; Âm thanh</h3>
              <p>Giọng được mux vào video sau khi sinh clip.</p>
            </div>
          </header>
          <div className="tvs-card-body">
            <button type="button" className="input tvs-voice-btn" onClick={onOpenVoicePicker}>
              <span>{voiceLibraryPick?.code ? voiceLibraryPick.name : 'Chọn trong Thư viện giọng…'}</span>
              <span aria-hidden="true">▾</span>
            </button>
          </div>
        </section>

        <section className="tvs-card tvs-card--advanced">
          <button
            type="button"
            className="tvs-advanced-toggle"
            onClick={() => setAdvancedOpen(!advancedOpen)}
            aria-expanded={advancedOpen}
          >
            <span className="tvs-step">4</span>
            <span>Phân cảnh &amp; Cài đặt nâng cao</span>
            <span className="tvs-chevron">{advancedOpen ? '▴' : '▾'}</span>
          </button>
          {advancedOpen ? (
            <div className="tvs-card-body tvs-grid">
              <label className="tvs-field">
                <span>Phân cảnh (~{durationSec}s/cảnh)</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={textVideoSceneMax}
                  value={textVideoSceneInput}
                  onChange={(e) => setTextVideoSceneInput(e.target.value)}
                />
              </label>
              <label className="tvs-field">
                <span>Profile API (Veo)</span>
                <select
                  className="input"
                  value={activeApiProfileSlug}
                  onChange={(e) => setActiveApiProfileSlug(e.target.value)}
                  disabled={chromeProfilesBusy}
                >
                  <option value="">(Tự động / chưa chọn)</option>
                  {chromeProfiles.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.displayName || p.slug}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tvs-field tvs-field--wide">
                <span>Thư mục lưu video</span>
                <div className="path-input-wrap">
                  <input className="input path-input" value={outputDir} onChange={(e) => setOutputDir(e.target.value)} />
                  <button type="button" className="btn btn-secondary path-input-folder" onClick={onPickOutputDir}>
                    Chọn
                  </button>
                </div>
              </label>
            </div>
          ) : null}
        </section>

        <div className="tvs-actions">
          <button type="button" className="btn btn-danger" disabled={!busy} onClick={onCancel}>
            {cancelRequested ? 'Đang hủy…' : 'Hủy'}
          </button>
          <button type="button" className="btn btn-primary tvs-create" disabled={!canCreate || busy} onClick={onCreate}>
            {busy ? 'Đang tạo video…' : 'Tạo video ngay →'}
          </button>
        </div>

        {(busy || progressPct > 0) && (
          <div className="tvs-progress" role="status">
            <div className="tvs-progress-meta">
              <strong>{stageLabel || 'Tiến độ'}</strong>
              <span>{Math.min(100, Math.round(progressPct))}%</span>
            </div>
            <div className="tvs-progress-track">
              <div className="tvs-progress-bar" style={{ width: `${Math.min(100, progressPct)}%` }} />
            </div>
            {lastApiSourceLabel ? <div className="tvs-progress-source">Nguồn: {lastApiSourceLabel}</div> : null}
          </div>
        )}
        {runError ? <div className="flow-error">{runError}</div> : null}
      </div>

      <aside className="tvs-side">
        <div className="tvs-side-card">
          <h4>Mẹo tạo video hay hơn</h4>
          <ol>
            <li>Mô tả nhân vật nhất quán giữa các cảnh (áo, tuổi, góc máy).</li>
            <li>GPU WAN: chọn 5s hoặc 10s — không cần Gemini API key.</li>
            <li>Nhiều phân cảnh sẽ được ghép thành 1 MP4 + giọng đọc.</li>
            <li>Veo vẫn dùng Profile API / Ultra như trước.</li>
          </ol>
        </div>
      </aside>
    </div>
  );
}
