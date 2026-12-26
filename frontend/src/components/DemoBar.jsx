import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../services/api";

const SOURCE_URL = "https://github.com/HarshithChitreddy/ai-incident-response-agent";

export default function DemoBar() {
  const dialog = useRef(null);
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState(null);
  const [firing, setFiring] = useState("");
  const [error, setError] = useState("");

  const open = async () => {
    setError("");
    dialog.current.showModal();
    if (alerts) return;
    try {
      setAlerts(await api.sampleAlerts());
    } catch {
      setError("Couldn't load the sample alerts. Close this and try again.");
    }
  };

  const fire = async (scenario) => {
    setFiring(scenario);
    setError("");
    try {
      const id = await api.fireSample(scenario);
      dialog.current.close();
      navigate(`/incidents/${id}`);
    } catch (err) {
      setError(err.detail || "That didn't go through. Try again.");
    } finally {
      setFiring("");
    }
  };

  return (
    <aside className="demo-bar" aria-label="About this demo">
      <p>
        <strong>Live demo.</strong> The incidents are samples, and the AI investigates them for real.{" "}
        <a href={SOURCE_URL}>See the code</a>
      </p>
      <button type="button" className="button button-primary" onClick={open}>Fire an alert</button>
      <dialog ref={dialog} className="dialog" aria-labelledby="fire-title">
        <h2 id="fire-title">What should break?</h2>
        <p>Pick one and watch the agent look for the cause. It usually takes under a minute.</p>
        <ul className="sample-alerts">
          {(alerts ?? []).map(({ scenario, title }) => (
            <li key={scenario}>
              <button type="button" className="button" disabled={Boolean(firing)} onClick={() => fire(scenario)}>
                {firing === scenario ? "Firing…" : title}
              </button>
            </li>
          ))}
        </ul>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => dialog.current.close()}>Cancel</button>
        </div>
      </dialog>
    </aside>
  );
}
