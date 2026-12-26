import { useCallback, useEffect, useState } from "react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import IncidentDetail from "./pages/IncidentDetail";
import IncidentList from "./pages/IncidentList";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import { api, onUnauthorized } from "./services/api";

export default function App() {
  const [session, setSession] = useState(undefined);
  const [error, setError] = useState(null);
  const { pathname } = useLocation();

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
    return onUnauthorized(() =>
      setSession((current) => ({ ...current, auth_required: true, authenticated: false }))
    );
  }, [refresh]);

  // keep trying while the backend starts up
  useEffect(() => {
    if (!error) return undefined;
    const id = setTimeout(refresh, 4000);
    return () => clearTimeout(id);
  }, [error, refresh]);

  // braces matter: scrollTo returns a promise in newer browsers, and React would
  // treat a returned value as a cleanup function
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  if (session && !session.authenticated) {
    return <Login googleEnabled={session.google_enabled} onSignedIn={refresh} />;
  }

  const signOut = async () => {
    await api.logout();
    refresh();
  };

  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="wordmark">Incident Response Agent</Link>
        {session?.user && (
          <>
            <span className="topbar-user">{session.user}</span>
            <button className="button" onClick={signOut}>Sign out</button>
          </>
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {session ? (
          <Routes>
            <Route path="/" element={<IncidentList />} />
            <Route path="/incidents/:id" element={<IncidentDetail key={pathname} />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        ) : (
          <div className="wrap notice" role="status">
            {error ? (
              <>
                <h1>Can't reach the server</h1>
                <p className="muted">Trying again every few seconds. Check that the backend is running.</p>
              </>
            ) : (
              <p className="muted">Loading…</p>
            )}
          </div>
        )}
      </main>
    </>
  );
}
