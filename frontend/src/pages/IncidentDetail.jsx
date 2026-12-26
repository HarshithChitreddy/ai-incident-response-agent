import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import Markdown from "../components/Markdown";
import Offline from "../components/Offline";
import AgentSteps from "../incident/AgentSteps";
import MetricsChart from "../incident/MetricsChart";
import ResolveButton from "../incident/ResolveButton";
import SlackMessage from "../incident/SlackMessage";
import Tabs from "../incident/Tabs";
import { readEvidence } from "../incident/evidence";
import { api } from "../services/api";
import { bandClass, capitalize, clock, dateTime, minutesBetween, span } from "../services/format";
import usePolling from "../services/usePolling";
import useTitle from "../services/useTitle";
import NotFound from "./NotFound";

const latest = (runs, kind) => runs?.find((run) => run.kind === kind);
const finished = (run) => run && run.status !== "running";

function Header({ incident, onResolved, onReadPostmortem }) {
  const isOpen = incident.status !== "resolved";
  return (
    <div className={`band ${isOpen ? bandClass(incident.severity) : "band-resolved"}`}>
      <div className="wrap band-inner">
        <div>
          <Link to="/" className="band-back">All incidents</Link>
          <h1>{incident.title}</h1>
          <p>
            {isOpen
              ? `${capitalize(incident.severity)}, open since ${dateTime(incident.started_at)}`
              : `Resolved in ${span(minutesBetween(incident.started_at, incident.resolved_at))}. Started ${dateTime(incident.started_at)}.`}
          </p>
        </div>
        {isOpen ? (
          <ResolveButton incident={incident} onResolved={onResolved} />
        ) : (
          <button className="button" onClick={onReadPostmortem}>Read the postmortem</button>
        )}
      </div>
    </div>
  );
}

function CommitCard({ commit, alertAt }) {
  return (
    <div className="commit">
      <h3>{commit.message}</h3>
      <p className="muted small">
        <code>{commit.sha}</code> by {commit.author}, shipped {dateTime(commit.timestamp)},{" "}
        {span(minutesBetween(commit.timestamp, alertAt))} before the alert
      </p>
      <ul className="files">
        {commit.files.map((file) => <li key={file}><code>{file}</code></li>)}
      </ul>
    </div>
  );
}

function Diagnosis({ incident, analysis, evidence }) {
  const steps = analysis.recommended_runbook_steps ?? [];
  return (
    <div className="diagnosis">
      <section aria-labelledby="cause-title">
        <h2 id="cause-title">Likely cause</h2>
        {evidence.cause && <CommitCard commit={evidence.cause} alertAt={incident.started_at} />}
        <p className="lead">{analysis.root_cause}</p>
        {analysis.user_impact && (
          <>
            <h2>Who's affected</h2>
            <p>{analysis.user_impact}</p>
          </>
        )}
      </section>
      {steps.length > 0 && (
        <section className="next" aria-labelledby="next-title">
          <h2 id="next-title">{incident.status === "resolved" ? "Recommended fix" : "Do this next"}</h2>
          <ol>{steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
        </section>
      )}
    </div>
  );
}

function Doubt({ analysis, alternatives }) {
  const known = typeof analysis.confidence === "number";
  if (!known && !analysis.why_it_might_be_wrong && !alternatives.length) return null;
  return (
    <section className="section doubt" aria-labelledby="doubt-title">
      <div>
        <h2 id="doubt-title">Could this be wrong?</h2>
        {known && (
          <p className="confidence">
            <strong>{Math.round(analysis.confidence * 100)}%</strong> confident, by the AI's own estimate
          </p>
        )}
      </div>
      <div className="doubt-body">
        {analysis.why_it_might_be_wrong && <p>{analysis.why_it_might_be_wrong}</p>}
        {alternatives.length > 0 && (
          <>
            <h3>Also considered</h3>
            <ul className="alternatives">
              {alternatives.map((option, i) => (
                <li key={i}>
                  {(option.details || option.commit) && (
                    <strong>
                      {option.details?.message} {option.commit && <code>{option.commit}</code>}
                    </strong>
                  )}
                  <span>{option.reason}</span>
                  {typeof option.likelihood === "string" && (
                    <span className="muted small">{capitalize(option.likelihood)} likelihood</span>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function Waiting({ run }) {
  if (run?.status === "failed") {
    return (
      <section className="notice">
        <h2>The agent couldn't finish its analysis</h2>
        <p>You'll need to investigate this one by hand. Anything it found before stopping is below.</p>
        {run.error && <pre className="run-error" tabIndex={0}>{run.error}</pre>}
      </section>
    );
  }
  return (
    <section className="notice" role="status">
      <h2>The agent is investigating</h2>
      <p className="muted">
        It's checking metrics, logs and recent commits. The likely cause shows up here, usually within a minute.
      </p>
    </section>
  );
}

function Logs({ logs }) {
  return (
    <ol className="logs">
      {logs.map((entry, i) => (
        <li key={i}>
          <time dateTime={entry.timestamp}>{clock(entry.timestamp, true)}</time>
          <span className={`level level-${entry.level.toLowerCase()}`}>{entry.level}</span>
          <span className="log-message">{entry.message}</span>
        </li>
      ))}
    </ol>
  );
}

function Commits({ commits, causeSha }) {
  return (
    <ul className="rows">
      {commits.map((commit) => (
        <li key={commit.sha}>
          <h3>{commit.message}</h3>
          <p>{commit.diff_summary}</p>
          <p className="muted small">
            <code>{commit.sha}</code> by {commit.author}, {dateTime(commit.timestamp)}
            {commit.sha === causeSha && <strong className="is-cause"> Likely cause</strong>}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Similar({ incidents }) {
  return (
    <ul className="rows">
      {incidents.map((past, i) => (
        <li key={i}>
          <h3>{past.summary}</h3>
          <p className="muted small">
            {past.service}. {capitalize(past.root_cause)}. Took {span(past.time_to_resolve_min)} to fix.
          </p>
        </li>
      ))}
    </ul>
  );
}

function AlertData({ incident }) {
  const facts = { alert: incident.alertname, ...incident.labels };
  delete facts.alertname;
  return (
    <>
      <p className="alert-text">{incident.description}</p>
      <dl className="facts">
        {Object.entries(facts).map(([name, value]) => (
          <div key={name}><dt>{capitalize(name)}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <h3>Signals received</h3>
      <ul className="signals">
        {incident.events.map((event) => (
          <li key={event.id}>{capitalize(event.status)}, {dateTime(event.received_at)}</li>
        ))}
      </ul>
    </>
  );
}

export default function IncidentDetail() {
  const { id } = useParams();
  const [resolved, setResolved] = useState(null);
  const [tab, setTab] = useState(null);

  const live = usePolling(() => api.incident(id), [id], 4000, (i) => i === null || i.status === "resolved");
  const incident = live.data && { ...live.data, ...(resolved ?? {}) };
  const isResolved = incident?.status === "resolved";

  const { data: runs } = usePolling(
    () => api.runs(id), [id, isResolved], 3000,
    (r) => finished(latest(r, "triage")) && (!isResolved || finished(latest(r, "postmortem")))
  );
  const triageRun = latest(runs, "triage");
  const postmortemRun = latest(runs, "postmortem");
  // Refetching when the run changes state picks up its final results exactly once
  const runKey = `${id}:${triageRun?.status}`;
  const settled = () => finished(triageRun);
  const { data: envelope } = usePolling(() => api.analysis(id), [runKey], 4000, settled);
  const { data: trace } = usePolling(() => api.trace(id), [runKey], 4000, settled);
  const { data: slack } = usePolling(() => api.slack(id), [runKey, isResolved], 6000);
  const { data: postmortem } = usePolling(
    () => (isResolved ? api.postmortem(id) : null), [id, isResolved, postmortemRun?.status], 3000,
    (p) => !isResolved || Boolean(p) || postmortemRun?.status === "failed"
  );
  useTitle(incident?.title);

  if (live.data === undefined) {
    return (
      <>
        <Offline error={live.error} />
        <p className="wrap notice muted" role="status">Loading incident…</p>
      </>
    );
  }
  if (live.data === null) return <NotFound what="incident" />;

  const analysis = envelope?.analysis;
  const evidence = readEvidence(trace, analysis);
  const { logs, commits, runbook, similar } = evidence;

  const tabs = [
    isResolved && {
      id: "postmortem",
      label: "Postmortem",
      content: postmortem ? (
        <Markdown text={postmortem.markdown} />
      ) : (
        <p className="muted" role="status">
          {postmortemRun?.status === "failed"
            ? "The agent couldn't write the postmortem, so this one needs writing by hand."
            : "The agent is writing the postmortem. It shows up here when it's ready."}
        </p>
      ),
    },
    logs.length > 0 && { id: "logs", label: "Logs", content: <Logs logs={logs} /> },
    commits.length > 0 && {
      id: "commits", label: "Commits", content: <Commits commits={commits} causeSha={evidence.causeSha} />,
    },
    runbook && { id: "runbook", label: "Runbook", content: <Markdown text={runbook.content} /> },
    similar.length > 0 && { id: "similar", label: "Past incidents", content: <Similar incidents={similar} /> },
    slack?.length > 0 && {
      id: "slack", label: "Slack", content: slack.map((message) => <SlackMessage key={message.id} message={message} />),
    },
    trace?.length > 0 && { id: "steps", label: "Agent steps", content: <AgentSteps steps={trace} /> },
    { id: "alert", label: "Alert", content: <AlertData incident={incident} /> },
  ].filter(Boolean);

  const readPostmortem = () => {
    setTab("postmortem");
    document.getElementById("evidence")?.scrollIntoView();
  };

  return (
    <>
      <Offline error={live.error} />
      <Header incident={incident} onResolved={setResolved} onReadPostmortem={readPostmortem} />
      <div className="wrap">
        {analysis ? (
          <Diagnosis incident={incident} analysis={analysis} evidence={evidence} />
        ) : (
          envelope !== undefined && <Waiting run={triageRun} />
        )}
        <MetricsChart incident={incident} series={evidence.series} deployAt={evidence.cause?.timestamp} />
        {analysis && <Doubt analysis={analysis} alternatives={evidence.alternatives} />}
        <section className="section" id="evidence" aria-labelledby="evidence-title">
          <h2 id="evidence-title">{isResolved ? "Postmortem and evidence" : "Evidence"}</h2>
          <Tabs label="Evidence" tabs={tabs} selected={tab} onSelect={setTab} />
          {envelope && (
            <p className="muted small credit">Analyzed by {envelope.model}, {dateTime(envelope.finished_at)}</p>
          )}
        </section>
      </div>
    </>
  );
}
