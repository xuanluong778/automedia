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

  return (
    <>
      {!isDesktop && (
        <div className="panel-tabs" style={{ marginBottom: '1rem' }}>
          <button
            type="button"
            className={`tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => {
              setMode('login');
              setOtpHint('');
              setOtpCode('');
              setSignupGate(null);
            }}
          >
            Đăng nhập
          </button>
          <button
            type="button"
            className={`tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => setMode('register')}
          >
            Đăng ký
          </button>
        </div>
      )}

      <form onSubmit={submit}>
        <div className="field">
          <label>Email</label>
          <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div className="field">
          <label>{isDesktop ? 'Password' : `Mật khẩu${mode === 'register' ? ' (tối thiểu 8 ký tự)' : ''}`}</label>
          <input
            className="input"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={mode === 'register' ? 8 : undefined}
          />
        </div>
        {error && (
          <div className="hint" style={{ color: 'var(--danger, #c0392b)', marginBottom: '0.75rem' }}>
            {error}
          </div>
        )}

        <div className={`auth-gate-actions ${isDesktop ? 'auth-gate-actions--desktop' : ''}`}>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Đang xử lý…' : mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản'}
          </button>

          {googleReady === null && (
            <button type="button" className="btn btn-secondary" disabled>
              Đang kiểm tra Google…
            </button>
          )}
          {googleReady === true && (
            <a href="/api/auth/google" className={`btn btn-secondary ${isDesktop ? 'auth-google-btn' : ''}`}>
              {isDesktop ? (
                <>
                  <GoogleIcon />
                  <span>Tiếp tục với Google</span>
                </>
              ) : (
                'Đăng nhập với Google'
              )}
            </a>
          )}
          {googleReady === false && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ opacity: 0.72 }}
              disabled
              title="Cấu hình GOOGLE_CLIENT_ID trong .env"
            >
              {isDesktop ? 'Tiếp tục với Google' : 'Đăng nhập với Google'}
            </button>
          )}
        </div>

        {isDesktop && mode === 'login' && (
          <p className="desktop-auth-switch">
            Chưa có tài khoản?{' '}
            <button
              type="button"
              className="auth-otp-link"
              onClick={() => {
                setMode('register');
                setOtpHint('');
                setOtpCode('');
                setSignupGate(null);
              }}
            >
              Đăng ký
            </button>
          </p>
        )}
        {isDesktop && mode === 'register' && (
          <p className="desktop-auth-switch">
            Đã có tài khoản?{' '}
            <button
              type="button"
              className="auth-otp-link"
              onClick={() => {
                setMode('login');
                setOtpHint('');
                setOtpCode('');
                setSignupGate(null);
              }}
            >
              Đăng nhập
            </button>
          </p>
        )}

        {mode === 'register' && (
          <div className="auth-gate-otp-register">
            <div className="auth-gate-otp-row">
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
                Bấm nhận mã OTP
              </button>
              {otpHint && (
                <p className="hint" style={{ marginTop: '0.45rem', marginBottom: 0 }}>
                  {otpHint}
                </p>
              )}
            </div>

            <div className="auth-gate-otp-field field">
              <label htmlFor="auth-otp-input">Mã OTP</label>
              <input
                id="auth-otp-input"
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6 chữ số"
                maxLength={8}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              <button
                type="button"
                className="btn btn-secondary"
                style={{ marginTop: '0.6rem', width: '100%' }}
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
                Đăng nhập bằng OTP
              </button>
            </div>
          </div>
        )}
      </form>
    </>
  );
}
