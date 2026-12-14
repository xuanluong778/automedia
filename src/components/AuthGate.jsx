import { useEffect, useRef, useState } from 'react';
import {
  loginRequest,
  registerRequest,
  fetchGoogleOAuthConfig,
  finishGoogleOAuth,
  requestOtpEmail,
  verifyOtpLogin,
} from '../authClient.js';
import DesktopUpdateBadge from './DesktopUpdateBadge.jsx';
import DesktopUpdateBanner from './DesktopUpdateBanner.jsx';
import AuthGateForm from './AuthGateForm.jsx';
import AuthLanding from './AuthLanding.jsx';
import { isAutoMediaDesktopApp } from '../desktopDownload.js';

function mapOAuthErr(code) {
  switch (code) {
    case 'access_denied':
      return 'Bạn đã hủy đăng nhập Google.';
    case 'invalid_state':
      return 'Phiên OAuth không hợp lệ — thử đăng nhập Google lại.';
    default:
      return 'Đăng nhập Google thất bại. Thử lại hoặc dùng email/mật khẩu.';
  }
}

function replaceQuery(mutator) {
  const params = new URLSearchParams(window.location.search);
  mutator(params);
  const q = params.toString();
  window.history.replaceState({}, '', q ? `${window.location.pathname}?${q}` : window.location.pathname);
}

function readAuthView() {
  try {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v === 'pricing' || v === 'bang-gia') return 'pricing';
  } catch {
    /* ignore */
  }
  if (typeof window !== 'undefined' && window.location.hash.includes('pricing')) return 'pricing';
  return 'auth';
}

export default function AuthGate({ onLoggedIn }) {
  const isDesktop = isAutoMediaDesktopApp();
  const [view, setView] = useState(() => (isDesktop ? 'auth' : readAuthView()));
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** null = đang tải config, true/false = đã biết server có bật Google OAuth hay không */
  const [googleReady, setGoogleReady] = useState(null);
  const [otpHint, setOtpHint] = useState('');
  const [otpCode, setOtpCode] = useState('');
  /** Sau OTP đúng (chưa có tài khoản): ticket + email khớp để hoàn tất «Tạo tài khoản». */
  const [signupGate, setSignupGate] = useState(null);
  const [desktopVersion, setDesktopVersion] = useState('');
  const authPanelRef = useRef(null);

  useEffect(() => {
    if (!signupGate) return;
    if (email.trim().toLowerCase() !== signupGate.email) setSignupGate(null);
  }, [email, signupGate]);

  useEffect(() => {
    fetchGoogleOAuthConfig()
      .then((c) => setGoogleReady(Boolean(c.googleOAuthEnabled)))
      .catch(() => setGoogleReady(false));
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    window.electronAPI
      ?.getInfo?.()
      .then((info) => {
        if (info?.version) setDesktopVersion(String(info.version));
      })
      .catch(() => {});
  }, [isDesktop]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('oauth_ticket');
    const authErr = params.get('auth_error');

    if (authErr) {
      setError(mapOAuthErr(authErr));
      replaceQuery((p) => p.delete('auth_error'));
    }

    if (!ticket) return undefined;

    setBusy(true);
    setError('');
    finishGoogleOAuth(ticket)
      .then(() => {
        replaceQuery((p) => p.delete('oauth_ticket'));
        onLoggedIn();
      })
      .catch((err) => {
        setError(err.message || 'Google OAuth failed');
        replaceQuery((p) => p.delete('oauth_ticket'));
      })
      .finally(() => setBusy(false));

    return undefined;
  }, [onLoggedIn]);

  const goPricing = () => {
    setView('pricing');
    replaceQuery((p) => {
      p.set('view', 'pricing');
    });
  };

  const goAuth = () => {
    setView('auth');
    replaceQuery((p) => {
      p.delete('view');
    });
    requestAnimationFrame(() => {
      authPanelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'login') {
        await loginRequest(email.trim(), password);
      } else {
        await registerRequest(email.trim(), password, signupGate?.ticket);
      }
      setSignupGate(null);
      try {
        sessionStorage.setItem('veo3pro_nav', JSON.stringify({ section: 'service-plans', tab: 'form' }));
      } catch {
        /* ignore */
      }
      onLoggedIn();
    } catch (err) {
      setError(err.message || 'Lỗi');
    } finally {
      setBusy(false);
    }
  };

  const formProps = {
    mode,
    setMode,
    email,
    setEmail,
    password,
    setPassword,
    busy,
    error,
    googleReady,
    otpHint,
    setOtpHint,
    otpCode,
    setOtpCode,
    signupGate,
    setSignupGate,
    setError,
    setBusy,
    onLoggedIn,
    submit,
    requestOtpEmail,
    verifyOtpLogin,
  };

  // ——— Electron Desktop: no download CTA / marketing hero ———
  if (isDesktop) {
    return (
      <div className="auth-gate-shell auth-gate-shell--desktop">
        <header className="desktop-auth-topbar">
          <div className="desktop-auth-topbar-brand">
            <span className="desktop-app-chrome-logo" aria-hidden="true">
              A
            </span>
            <div className="desktop-app-chrome-titles">
              <strong>AutoMedia</strong>
              <span>AutoMedia Desktop</span>
            </div>
          </div>
          <div className="desktop-auth-topbar-actions">
            <DesktopUpdateBadge />
            {desktopVersion ? <span className="desktop-app-chrome-ver">v{desktopVersion}</span> : null}
          </div>
        </header>

        <DesktopUpdateBanner />

        <div className="desktop-auth-stage">
          <div className="desktop-auth-grid">
            <section className="desktop-auth-brand" aria-label="AutoMedia Desktop">
              <p className="desktop-auth-eyebrow">AutoMedia Desktop</p>
              <h1 className="desktop-auth-title">Tạo video AI với Google Veo</h1>
              <ul className="desktop-auth-benefits">
                <li>Đồng bộ tài khoản với automedia.vn</li>
                <li>Lưu video trực tiếp vào máy tính</li>
                <li>Hỗ trợ ổ D:/E:</li>
                <li>Tự động cập nhật phiên bản mới</li>
              </ul>
            </section>

            <div className="panel desktop-auth-card">
              <h2 className="desktop-auth-card-title">{mode === 'login' ? 'Đăng nhập AutoMedia' : 'Tạo tài khoản AutoMedia'}</h2>
              <AuthGateForm {...formProps} variant="desktop" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AuthLanding
      view={view}
      onPricing={goPricing}
      onAuth={goAuth}
      authPanelRef={authPanelRef}
      formProps={formProps}
    />
  );
}
