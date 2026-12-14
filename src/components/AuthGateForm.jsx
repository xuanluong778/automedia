import { useState } from 'react';

function GoogleIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="#EA4335"
        d="M12 10.2v3.6h5.1c-.2 1.2-.9 2.2-1.9 2.9l3.1 2.4c1.8-1.7 2.9-4.1 2.9-7 0-.7-.1-1.3-.2-1.9H12z"
      />
      <path
        fill="#34A853"
        d="M6.6 14.3 5.7 15l-2.5 1.9C4.8 20.1 8.1 22 12 22c2.7 0 5-.9 6.7-2.4l-3.1-2.4c-.9.6-2 .9-3.6.9-2.8 0-5.1-1.9-5.9-4.4z"
      />
      <path
        fill="#4A90E2"
        d="M3.2 7.1C2.4 8.6 2 10.2 2 12s.4 3.4 1.2 4.9l3.4-2.6C6.2 13.1 6 12.6 6 12s.2-1.1.5-1.6L3.2 7.1z"
      />
      <path
        fill="#FBBC05"
        d="M12 5.9c1.5 0 2.8.5 3.9 1.5l2.9-2.9C16.9 2.6 14.7 1.8 12 1.8 8.1 1.8 4.8 3.7 3.2 7.1l3.3 2.6C7 7.8 9.2 5.9 12 5.9z"
      />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function EyeIcon({ open }) {
  if (open) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
        <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
        <line x1="1" y1="1" x2="23" y2="23" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/**
 * Shared auth form fields — Auth logic unchanged; presentation only.
 */
export default function AuthGateForm({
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
  variant = 'web',
  requestOtpEmail,
  verifyOtpLogin,
}) {
  const isDesktop = variant === 'desktop';
  const [showPassword, setShowPassword] = useState(false);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    setOtpHint('');
    setOtpCode('');
    setSignupGate(null);
  };

  return (
    <>
      {!isDesktop && (
        <div className="auth-segmented-tabs" role="tablist" aria-label="Chọn chế độ tài khoản">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`auth-segmented-tab ${mode === 'login' ? 'is-active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Đăng nhập
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`auth-segmented-tab ${mode === 'register' ? 'is-active' : ''}`}
            onClick={() => switchMode('register')}
          >
            Đăng ký
          </button>
        </div>
      )}

      <form onSubmit={submit} className="auth-form">
        <div className="field">
          <label htmlFor="auth-email-input">Email</label>
          <div className="auth-input-wrap">
            <span className="auth-input-icon">
              <MailIcon />
            </span>
            <input
              id="auth-email-input"
              className="input auth-input"
              type="email"
              autoComplete="email"
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="auth-password-input">
            {isDesktop ? 'Password' : `Mật khẩu${mode === 'register' ? ' (tối thiểu 8 ký tự)' : ''}`}
          </label>
          <div className="auth-input-wrap">
            <span className="auth-input-icon">
              <LockIcon />
            </span>
            <input
              id="auth-password-input"
              className="input auth-input auth-input--password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'register' ? 'Tối thiểu 8 ký tự' : 'Nhập mật khẩu của bạn'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={mode === 'register' ? 8 : undefined}
            />
            <button
              type="button"
              className="auth-password-toggle"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
              title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
            >
              <EyeIcon open={showPassword} />
            </button>
          </div>
        </div>

        {error && (
          <div className="auth-alert auth-alert--error" role="alert">
            {error}
          </div>
        )}

        <div className={`auth-gate-actions ${isDesktop ? 'auth-gate-actions--desktop' : 'auth-gate-actions--stacked'}`}>
          <button type="submit" className="btn btn-primary auth-submit-btn" disabled={busy}>
            {busy ? (
              <>
                <span className="auth-btn-spinner" aria-hidden="true" />
                <span>Đang xử lý…</span>
              </>
            ) : mode === 'login' ? (
              'Đăng nhập'
            ) : (
              'Tạo tài khoản'
            )}
          </button>

          <div className="auth-divider" aria-hidden="true">
            <span>hoặc</span>
          </div>

          {googleReady === null && (
            <button type="button" className="btn btn-secondary auth-google-btn" disabled>
              <GoogleIcon />
              <span>Đang kiểm tra Google…</span>
            </button>
          )}
          {googleReady === true && (
            <a href="/api/auth/google" className="btn btn-secondary auth-google-btn">
              <GoogleIcon />
              <span>Tiếp tục với Google</span>
            </a>
          )}
          {googleReady === false && (
            <button
              type="button"
              className="btn btn-secondary auth-google-btn auth-google-btn--disabled"
              disabled
              title="Đăng nhập Google chưa được bật"
            >
              <GoogleIcon />
              <span>Tiếp tục với Google</span>
            </button>
          )}
        </div>

        {isDesktop && mode === 'login' && (
          <p className="desktop-auth-switch">
            Chưa có tài khoản?{' '}
            <button type="button" className="auth-otp-link" onClick={() => switchMode('register')}>
              Đăng ký
            </button>
          </p>
        )}
        {isDesktop && mode === 'register' && (
          <p className="desktop-auth-switch">
            Đã có tài khoản?{' '}
            <button type="button" className="auth-otp-link" onClick={() => switchMode('login')}>
              Đăng nhập
            </button>
          </p>
        )}

        {mode === 'register' && (
          <div className="auth-gate-otp-register">
            <div className="auth-gate-otp-header">
              <span>Xác thực email bằng OTP</span>
              <button
                type="button"
                className="auth-otp-link"
                disabled={busy}
                onClick={async () => {
                  setOtpHint('');
                  setSignupGate(null);
                  if (!email.trim()) {
                    setError('Nhập email ở trên trước khi nhận mã OTP.');
                    return;
                  }
                  setError('');
                  setBusy(true);
                  try {
                    const data = await requestOtpEmail(email.trim());
                    setOtpHint(data.message || 'Đã xử lý yêu cầu OTP.');
                  } catch (err) {
                    setError(err.message || 'Không gửi được mã OTP.');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Gửi mã OTP
              </button>
            </div>

            {otpHint && <div className="auth-alert auth-alert--info">{otpHint}</div>}

            <div className="auth-gate-otp-field field">
              <label htmlFor="auth-otp-input">Mã xác thực (6 chữ số)</label>
              <div className="auth-otp-inline">
                <input
                  id="auth-otp-input"
                  className="input auth-otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  maxLength={8}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
                <button
                  type="button"
                  className="btn btn-secondary auth-otp-verify-btn"
                  disabled={busy || otpCode.length !== 6}
                  onClick={async () => {
                    setError('');
                    if (!email.trim()) {
                      setError('Nhập email trước.');
                      return;
                    }
                    setBusy(true);
                    try {
                      const result = await verifyOtpLogin(email.trim(), otpCode);
                      setOtpCode('');
                      if (result.kind === 'login') {
                        setSignupGate(null);
                        onLoggedIn();
                      } else {
                        setSignupGate({ ticket: result.signupTicket, email: result.email.toLowerCase().trim() });
                        setOtpHint(result.message || 'Đã xác minh email. Đặt mật khẩu (tối thiểu 8 ký tự) và nhấn Tạo tài khoản.');
                      }
                    } catch (err) {
                      setError(err.message || 'OTP không hợp lệ.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Xác nhận OTP
                </button>
              </div>
            </div>
          </div>
        )}

        {!isDesktop && (
          <p className="auth-security-note">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
            <span>Đăng nhập an toàn</span>
          </p>
        )}
      </form>
    </>
  );
}
