import { useLocation, useSearchParams } from "react-router-dom";

function useSetParams() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  return (changes) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setParams(next, { replace: true, state });
  };
}

// State that survives refresh, Back and sharing the link, without adding history entries
export default function useUrlParam(name) {
  const [params] = useSearchParams();
  const setAll = useSetParams();
  return [params.get(name) ?? "", (value) => setAll({ [name]: value })];
}

export function useClearUrlParams(...names) {
  const setAll = useSetParams();
  return () => setAll(Object.fromEntries(names.map((name) => [name, ""])));
}
