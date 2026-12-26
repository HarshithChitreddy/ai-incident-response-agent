import { useEffect, useRef, useState } from "react";

// data === undefined -> loading, data === null -> 404 (not available yet).
// Polling pauses in background tabs and stops once isDone(data) is true.
export default function usePolling(fetcher, deps, intervalMs = 4000, isDone = () => false) {
  const [data, setData] = useState(undefined);
  const [error, setError] = useState(null);
  const latest = useRef({ fetcher, isDone });
  latest.current = { fetcher, isDone };

  useEffect(() => {
    let alive = true;
    let timer;
    const tick = async () => {
      timer = undefined; // a check is in flight, so onVisible must not start another
      let done = false;
      if (!document.hidden) {
        try {
          const result = await latest.current.fetcher();
          if (!alive) return;
          setData(result);
          setError(null);
          done = latest.current.isDone(result);
        } catch (err) {
          if (!alive) return;
          setError(err);
        }
      }
      if (!done) timer = setTimeout(tick, intervalMs);
    };
    const onVisible = () => {
      if (document.hidden || !timer) return;
      clearTimeout(timer);
      timer = undefined;
      tick();
    };
    tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error };
}
