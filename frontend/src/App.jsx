import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { Empty } from "./components/Panel";
import IncidentList from "./pages/IncidentList";
import IncidentDetail from "./pages/IncidentDetail";
import Login from "./pages/Login";
import { api, onUnauthorized } from "./services/api";

export default function App() {
  const [session, setSession] = useState(undefined);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setSession(await api.session());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    refresh();
    // an expired session surfaces as a 401 on the next poll
    return onUnauthorized(() => setSession((current) => ({ ...current, auth_required: true, authenticated: false })));
  }, [refresh]);

  // keep trying while the backend starts up
  useEffect(() => {
    if (!error) return undefined;
    const id = setTimeout(refresh, 4000);
    return () => clearTimeout(id);
  }, [error, refresh]);

  const signOut = async () => {
    await api.logout();
    refresh();
  };

  let content;
  if (!session) {
    content = (
      <Empty>
        {error ? `API unreachable — is the backend running? (${error.message})` : "loading…"}
      </Empty>
    );
  } else if (!session.authenticated) {
    content = <Login googleEnabled={session.google_enabled} onSignedIn={refresh} />;
  } else {
    content = (
      <Routes>
        <Route path="/" element={<IncidentList />} />
        <Route path="/incidents/:id" element={<IncidentDetail />} />
      </Routes>
    );
  }

  return (
    <BrowserRouter>
      <header className="topbar">
        <Link to="/" className="brand">incident-response-agent</Link>
        <span className="topbar-note">local · v0.1</span>
        {session?.auth_required && session.authenticated && (
          <>
            <span className="topbar-user">{session.user}</span>
            <button className="resolve-btn" onClick={signOut}>sign out</button>
          </>
        )}
      </header>
      <main>{content}</main>
    </BrowserRouter>
  );
}
