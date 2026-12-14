import { useRef } from 'react';
import AuthGateForm from './AuthGateForm.jsx';
import PricingPage from './PricingPage.jsx';
import WindowsIcon from './WindowsIcon.jsx';
import { DESKTOP_DOWNLOAD_URL } from '../desktopDownload.js';
import './AuthLanding.css';

const FEATURES = [
  { id: 'text-video', title: 'Text → Video', description: 'Biến mô tả thành thước phim.', image: '/images/auth/text-video.webp' },
  { id: 'image-video', title: 'Ảnh → Video', description: 'Thổi chuyển động vào hình ảnh.', image: '/images/auth/image-video.webp' },
  { id: 'prompt-studio', title: 'Prompt Studio', description: 'Lên ý tưởng, viết prompt, tạo phân cảnh.', image: '/images/auth/prompt-studio.webp' },
];

function LandingIcon({ kind }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === 'video' ? <><rect x="3" y="6" width="18" height="15" rx="2" /><path d="m3 6 16-4 2 4M7 5l2 3m4-5 2 3m-5 6 5 3-5 3v-6Z" /></> : null}
      {kind === 'image' ? <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.5" /><path d="m21 15-5-5L5 21" /></> : null}
      {kind === 'voice' ? <><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" /></> : null}
      {kind === 'arrow' ? <path d="M4 12h16m-6-6 6 6-6 6" /> : null}
    </svg>
  );
}

function Brand({ compact = false }) {
  return (
    <span className={`landing-brand ${compact ? 'landing-brand--compact' : ''}`}>
      <span className="landing-brand-mark" aria-hidden="true">A</span>
      <span className="landing-brand-text">
        <strong>AutoMedia</strong>
        {!compact ? <span>AI Video Studio</span> : null}
      </span>
    </span>
  );
}

/** Marketing presentation only. Authentication stays in AuthGate / AuthGateForm. */
export default function AuthLanding({ view, onPricing, onAuth, authPanelRef, formProps }) {
  const featuresRef = useRef(null);

  const openLogin = () => {
    formProps.setMode('login');
    formProps.setError('');
    onAuth();
  };

  const showFeatures = () => {
    onAuth();
    requestAnimationFrame(() => featuresRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return (
    <div className="auth-gate-shell auth-landing">
      <a className="landing-skip" href={view === 'pricing' ? '#landing-pricing' : '#landing-login'}>Đến nội dung chính</a>
      <header className="landing-header">
        <div className="landing-header-inner">
          <button type="button" className="landing-home" onClick={onAuth} aria-label="AutoMedia — Trang chủ">
            <Brand />
          </button>
          <nav className="landing-nav" aria-label="Điều hướng chính">
            <button type="button" className="landing-nav-link" onClick={showFeatures}>Tính năng</button>
            <button type="button" className={`landing-nav-link ${view === 'pricing' ? 'is-active' : ''}`} onClick={onPricing}>Bảng giá</button>
            <a className="landing-download" href={DESKTOP_DOWNLOAD_URL} download="AutoMedia-Setup.exe" rel="noopener" aria-label="Tải AutoMedia cho Windows">
              <WindowsIcon size={18} />
              <span>Tải cho Windows</span>
            </a>
            {view === 'pricing' ? (
              <button type="button" className="landing-login-link" onClick={openLogin}>Đăng nhập</button>
            ) : null}
          </nav>
        </div>
      </header>

      {view === 'pricing' ? (
        <main id="landing-pricing" className="auth-pricing-wrap landing-pricing">
          <PricingPage
            isAuthenticated={false}
            embedMode="auth"
            onAuthCta={({ mode }) => {
              formProps.setMode(mode === 'register' ? 'register' : 'login');
              onAuth();
            }}
          />
        </main>
      ) : (
        <main>
          <section className="landing-hero" aria-label="Sáng tạo video cùng AutoMedia">
            <div className="landing-hero-inner">
              <div className="landing-visual">
                <div className="landing-hero-copy">
                  <p className="landing-eyebrow">Không gian sáng tạo AI</p>
                  <h1>Biến ý tưởng thành<br /><span>video ấn tượng.</span></h1>
                  <p className="landing-hero-description">Sáng tạo video từ văn bản và hình ảnh.<br />Tất cả trong một không gian làm việc.</p>
                </div>
                <img
                  className="landing-hero-art"
                  src="/images/auth/hero.webp"
                  alt="Nhân vật sáng tạo 3D cùng dải phim và những khung hình video AutoMedia"
                  width="1536"
                  height="1024"
                  fetchPriority="high"
                  decoding="async"
                />
                <ul className="landing-capabilities" aria-label="Khả năng sáng tạo">
                  <li><LandingIcon kind="video" /><span>Text → Video</span></li>
                  <li><LandingIcon kind="image" /><span>Ảnh → Video</span></li>
                  <li><LandingIcon kind="voice" /><span>Giọng đọc AI</span></li>
                </ul>
              </div>

              <section
                id="landing-login"
                ref={authPanelRef}
                className="panel auth-gate-panel landing-auth-card"
                aria-labelledby="landing-auth-title"
              >
                <div className="landing-auth-heading">
                  <h2 id="landing-auth-title">{formProps.mode === 'login' ? 'Chào mừng trở lại' : 'Tạo tài khoản mới'}</h2>
                  <p>{formProps.mode === 'login' ? 'Đăng nhập để tiếp tục sáng tạo cùng AutoMedia.' : 'Bắt đầu hành trình sáng tạo của bạn cùng AutoMedia.'}</p>
                </div>
                <AuthGateForm {...formProps} variant="web" />
              </section>
            </div>
          </section>

          <section ref={featuresRef} className="landing-features" id="landing-features" aria-labelledby="landing-features-title">
            <div className="landing-section-heading">
              <p>Bộ công cụ AutoMedia</p>
              <h2 id="landing-features-title">Một ý tưởng. Nhiều cách sáng tạo.</h2>
            </div>
            <div className="landing-feature-grid">
              {FEATURES.map((feature) => (
                <article className="landing-feature-card" key={feature.id}>
                  <img src={feature.image} alt="" width="840" height="473" loading="lazy" decoding="async" />
                  <div className="landing-feature-content">
                    <div><h3>{feature.title}</h3><p>{feature.description}</p></div>
                    <button type="button" onClick={openLogin} aria-label={`Đăng nhập để sử dụng ${feature.title}`}>
                      <LandingIcon kind="arrow" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </main>
      )}

      <footer className="landing-footer">
        <Brand compact />
        <span>Sáng tạo cùng AI</span>
      </footer>
    </div>
  );
}
