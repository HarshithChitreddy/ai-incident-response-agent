import { useRef, useState } from "react";
import { api } from "../services/api";
import { useDemo } from "../services/demo";

function Choice({ name, value, chosen, onChoose, children }) {
  return (
    <label className="choice">
      <input type="radio" name={name} checked={chosen === value} onChange={() => onChoose(value)} />
      <span>{children}</span>
    </label>
  );
}

// Resolves an open incident, or records the fix for one that's already resolved.
// `cause` is the commit the agent blamed, when we've seen it in the service's history.
export default function ResolveButton({ incident, cause, hasAnalysis, onResolved }) {
  const isOpen = incident.status !== "resolved";
  const isDemo = useDemo();
  const dialog = useRef(null);
  const [how, setHow] = useState(null);
  const [note, setNote] = useState("");
  const [causeCorrect, setCauseCorrect] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const updated = await api.resolve(incident.id, how && {
        how,
        commit: how === "rollback" ? cause.sha : null,
        note: how === "other" ? note : "",
        cause_correct: causeCorrect,
      });
      dialog.current.close();
      onResolved(updated);
    } catch (err) {
      if (err.status === 429) setError(err.detail);
      else if (err.status === 409) setError("Someone else already recorded what fixed this. Refresh the page to see it.");
      else setError(isOpen ? "That didn't go through, so the incident is still open. Try again." : "That didn't go through. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className={`button ${isOpen ? "band-button" : ""}`} onClick={() => dialog.current.showModal()}>
        {isOpen ? "Mark as resolved" : "Record what fixed it"}
      </button>
      <dialog ref={dialog} className="dialog" aria-labelledby="resolve-title">
        <form onSubmit={submit}>
          <h2 id="resolve-title">
            {isOpen ? `Is ${incident.service} healthy again?` : `What fixed ${incident.service}?`}
          </h2>
          <p>
            {isOpen
              ? "This closes the incident, and the agent writes the postmortem. You can't reopen it from here."
              : "The agent rewrites the postmortem with your answer. You can only record this once."}
          </p>
          <fieldset className="choices">
            <legend>What fixed it?{isOpen && <span className="muted"> Optional</span>}</legend>
            {cause && (
              <Choice name="how" value="rollback" chosen={how} onChoose={setHow}>
                Rolled back <code>{cause.sha}</code>
              </Choice>
            )}
            {/* visitors share one database, so they can't leave each other text */}
            {!isDemo && <Choice name="how" value="other" chosen={how} onChoose={setHow}>Something else</Choice>}
            {how === "other" && (
              <input
                className="input"
                aria-label="What fixed it"
                placeholder="Restarted the workers"
                required
                pattern=".*\S.*"
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
            <Choice name="how" value="self" chosen={how} onChoose={setHow}>It recovered by itself</Choice>
          </fieldset>
          {how && hasAnalysis && (
            <fieldset className="choices choices-row">
              <legend>Was the AI right about the cause?{isOpen && <span className="muted"> Optional</span>}</legend>
              <Choice name="correct" value="yes" chosen={causeCorrect} onChoose={setCauseCorrect}>Yes</Choice>
              <Choice name="correct" value="no" chosen={causeCorrect} onChoose={setCauseCorrect}>No</Choice>
              <Choice name="correct" value="unsure" chosen={causeCorrect} onChoose={setCauseCorrect}>Not sure</Choice>
            </fieldset>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button className="button button-primary" disabled={busy || (!isOpen && !how)}>
              {busy ? "Saving…" : isOpen ? "Mark as resolved" : "Save and rewrite"}
            </button>
            <button type="button" className="button" onClick={() => dialog.current.close()} disabled={busy}>
              {isOpen ? "Keep it open" : "Cancel"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
