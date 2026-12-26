import { useEffect } from "react";

export default function useTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} – Incident Response Agent` : "Incident Response Agent";
  }, [title]);
}
