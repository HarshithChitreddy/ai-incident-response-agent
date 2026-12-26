import { span } from "../services/format";

const LABELS = {
  query_metrics: "Checked the service's metrics",
  search_logs: "Searched the logs",
  get_recent_commits: "Looked up recent commits",
  retrieve_runbook: "Found a matching runbook",
  find_similar_incidents: "Looked for similar past incidents",
  rank_likely_commits: "Ranked the commits by risk",
  predict_severity: "Predicted the severity",
  generate_slack_brief: "Wrote the Slack message",
  post_slack_message: "Posted to Slack",
};

function label(step, isLastThought) {
  if (step.name === "triage_agent") return isLastThought ? "Reached a conclusion" : "Decided what to check next";
  return LABELS[step.name] ?? step.name;
}

// Steps are stamped when they finish, so the gap to the previous one is the time taken
function took(steps, index) {
  if (!index) return "";
  const ms = new Date(steps[index].created_at) - new Date(steps[index - 1].created_at);
  if (ms >= 60000) return span(Math.round(ms / 60000));
  return ms < 1000 ? `${Math.max(ms, 0)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export default function AgentSteps({ steps }) {
  const lastThought = steps.findLast((s) => s.name === "triage_agent");
  return (
    <ol className="agent-steps">
      {steps.map((step, i) => (
        <li key={step.id}>
          <details>
            <summary>
              <span>{label(step, step === lastThought)}</span>
              <span className="muted small">
                {step.tokens_in > 0 && `${(step.tokens_in + step.tokens_out).toLocaleString("en-US")} tokens`}
              </span>
              <span className="muted small took">{took(steps, i)}</span>
            </summary>
            <div className="raw">
              <h3>Input to <code>{step.name}</code></h3>
              <pre tabIndex={0}>{JSON.stringify(step.input, null, 2)}</pre>
              <h3>Output</h3>
              <pre tabIndex={0}>{JSON.stringify(step.output, null, 2)}</pre>
            </div>
          </details>
        </li>
      ))}
    </ol>
  );
}
