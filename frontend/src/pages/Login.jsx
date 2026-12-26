import { useEffect, useState } from "react";
import { api, GOOGLE_LOGIN_URL } from "../services/api";

const GOOGLE_ERRORS = {
  not_allowed: "That Google account doesn't have access.",
  cancelled: "Google sign-in was cancelled.",
  expired: "That sign-in took too long. Try again.",
  failed: "Google sign-in failed. Try again.",
};

function googleError() {
  const code = new URLSearchParams(window.location.search).get("login_error");
  return GOOGLE_ERRORS[code] ?? "";
}

function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" width="16" height="16" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24s.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export default function Login({ googleEnabled, onSignedIn }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(googleError);
  const [busy, setBusy] = useState(false);

  // drop ?login_error so a refresh or later sign-out doesn't show it again
  useEffect(() => window.history.replaceState(null, "", window.location.pathname), []);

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
    }
  };

  return (
    <form className="login panel" onSubmit={submit}>
      <h1>Sign in</h1>
      {googleEnabled && (
        <>
          <a className="google-btn" href={GOOGLE_LOGIN_URL}>
            <GoogleLogo />
            Sign in with Google
          </a>
          <div className="login-or">or</div>
        </>
      )}
      <label htmlFor="username">Username</label>
      <input
        id="username"
        autoComplete="username"
        autoCapitalize="none"
        autoFocus
        required
        value={username}
        onChange={(event) => setUsername(event.target.value)}
      />
      <label htmlFor="password">Password</label>
      <input
        id="password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {error && <p className="login-error" role="alert">{error}</p>}
      <button className="resolve-btn" disabled={busy}>{busy ? "signing in…" : "sign in"}</button>
    </form>
  );
}
