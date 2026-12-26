import { useRef, useState } from "react";
import { api } from "../services/api";

export default function ResolveButton({ incident, onResolved }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const resolve = async () => {
    setBusy(true);
    setError("");
    try {
      const updated = await api.resolve(incident.id);
      dialog.current.close();
      onResolved(updated);
    } catch {
      setError("That didn't go through, so the incident is still open. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="button band-button" onClick={() => dialog.current.showModal()}>
        Mark as resolved
      </button>
      <dialog ref={dialog} className="dialog" aria-labelledby="resolve-title">
        <h2 id="resolve-title">Is {incident.service} healthy again?</h2>
        <p>This closes the incident, and the agent writes the postmortem. You can't reopen it from here.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="button button-primary" onClick={resolve} disabled={busy}>
            {busy ? "Resolving…" : "Mark as resolved"}
          </button>
          <button className="button" onClick={() => dialog.current.close()} disabled={busy}>Keep it open</button>
        </div>
      </dialog>
    </>
  );
}
