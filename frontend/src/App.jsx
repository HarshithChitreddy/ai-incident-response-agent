import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import DemoBar from "./components/DemoBar";
import Offline from "./components/Offline";
import IncidentDetail from "./pages/IncidentDetail";
import IncidentList from "./pages/IncidentList";
import Login from "./pages/Login";
import NotFound from "./pages/NotFound";
import { useAnnouncement } from "./services/announce";
import { api, onUnauthorized } from "./services/api";
import { DemoContext } from "./services/demo";

export default function App() {
  const [session, setSession] = useState(undefined);
  const [error, setError] = useState(null);
  const { pathname } = useLocation();
  const lastPath = useRef(pathname);
  const announcement = useAnnouncement();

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
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    window.scrollTo(0, 0);
    // start keyboard and screen reader users at the new page, not wherever the old link was
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname]);

  if (session && !session.authenticated) {
    return <Login googleEnabled={session.google_enabled} onSignedIn={refresh} />;
  }

  const signOut = async () => {
    try {
      await api.logout();
    } catch (err) {
      setError(err);
      return;
    }
    refresh();
  };

  return (
    <DemoContext.Provider value={Boolean(session?.demo)}>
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
      {session?.demo && <DemoBar />}
      <p className="sr-only" role="status">{announcement}</p>
      {session && <Offline error={error} />}
      <main id="main" tabIndex={-1}>
        {session ? (
          <Routes>
            <Route path="/" element={<IncidentList />} />
            <Route path="/incidents/:id" element={<IncidentDetail key={pathname} />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        ) : (
          <div className="wrap">
            <div className="notice" role="status">
              {error ? (
                <>
                  <h1>Can't reach the server</h1>
                  <p className="muted">Trying again every few seconds. Check that the backend is running.</p>
                </>
              ) : (
                <p className="muted">Loading…</p>
              )}
            </div>
          </div>
        )}
      </main>
    </DemoContext.Provider>
  );
}
