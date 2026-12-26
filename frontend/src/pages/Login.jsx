import { useState } from "react";
import { api } from "../services/api";

export default function Login({ onSignedIn }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(password);
      onSignedIn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="login panel" onSubmit={submit}>
      <h1>Sign in</h1>
      <label htmlFor="password">Password</label>
      <input
        id="password"
        type="password"
        autoComplete="current-password"
        autoFocus
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {error && <p className="login-error" role="alert">{error}</p>}
      <button className="resolve-btn" disabled={busy}>{busy ? "signing in…" : "sign in"}</button>
    </form>
  );
}
