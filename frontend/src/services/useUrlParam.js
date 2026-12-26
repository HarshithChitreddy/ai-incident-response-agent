import { useLocation, useSearchParams } from "react-router-dom";

// State that survives refresh, Back and sharing the link, without adding history entries
export default function useUrlParam(name) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const set = (value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true, state });
  };
  return [params.get(name) ?? "", set];
}
