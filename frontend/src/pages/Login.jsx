import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, googleLoginUrl } from "../services/api";
import useTitle from "../services/useTitle";

const GOOGLE_ERRORS = {
  not_allowed: "That Google account doesn't have access.",
  cancelled: "Google sign-in was cancelled.",
  expired: "That sign-in took too long. Try again.",
  failed: "Google sign-in failed. Try again.",
};

// What the product does, in one picture: a deploy goes out, the errors climb, an alert
// fires, and the agent traces it back to the deploy
function DeployStory() {
  return (
    <>
      <svg viewBox="0 0 600 400" preserveAspectRatio="none">
        <path d="M230 318 L275 296 L320 236 L365 176 L410 128 L460 108 L520 98 L600 94 L600 400 L230 400 Z" fill="#a9161c" />
        <g fill="none" strokeLinejoin="round">
          <path className="art-line" d="M0 318 L60 314 L110 320 L170 315 L230 318" stroke="#a6aab1" />
          <path className="art-line" d="M230 318 L275 296 L320 236 L365 176 L410 128 L460 108 L520 98 L600 94" stroke="#fff" />
          <path className="art-line" d="M230 70 V400" stroke="#8db1ff" />
          <path className="art-line art-trace" d="M410 128 V360 H230" stroke="#fff" />
        </g>
      </svg>
      <span className="art-label art-change">A change ships</span>
      <span className="art-label art-alert">An alert fires</span>
      <span className="art-label art-cause">The agent finds the cause</span>
    </>
  );
}

function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24s.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export default function Login({ googleEnabled, onSignedIn }) {
  useTitle("Sign in");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const [error, setError] = useState(GOOGLE_ERRORS[params.get("login_error")] ?? "");
  params.delete("login_error");
  const page = `${pathname}?${params}`.replace(/\?$/, "");
  const usernameRef = useRef(null);
  const passwordRef = useRef(null);
  const [busy, setBusy] = useState(false);

  // drop ?login_error so a refresh or later sign-out doesn't show it again
  useEffect(() => {
    if (`${pathname}${search}` !== page) navigate(page, { replace: true });
  }, [navigate, page, pathname, search]);

  // autoFocus would scroll the product's name out of view on a short screen
  useEffect(() => usernameRef.current.focus({ preventScroll: true }), []);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(username, password);
      onSignedIn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
      passwordRef.current.focus(); // the button is disabled while busy, which drops its focus
      passwordRef.current.select();
    }
  };

  return (
    <main className="signin">
      <form className="signin-form" onSubmit={submit}>
        <div className="signin-product">
          <div className="wordmark">Incident Response Agent</div>
          <p className="muted">Finds the likely cause when a production alert fires.</p>
        </div>
        <h1>Sign in</h1>
        {error && <p className="form-error" role="alert">{error}</p>}
        {googleEnabled && (
          <>
            <a className="button" href={googleLoginUrl(page)}>
              <GoogleLogo />
              Sign in with Google
            </a>
            <div className="signin-or">or</div>
          </>
        )}
        <div className="field">
          <label htmlFor="username">Username</label>
          <input
            ref={usernameRef}
            id="username"
            className="input"
            autoComplete="username"
            autoCapitalize="none"
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            ref={passwordRef}
            id="password"
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <button className="button button-primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <div className="signin-art" aria-hidden="true"><DeployStory /></div>
    </main>
  );
}
