import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import CopyCommand from "../components/CopyCommand";
import Markdown from "../components/Markdown";
import Offline from "../components/Offline";
import PageTitle from "../components/PageTitle";
import AgentSteps from "../incident/AgentSteps";
import MetricsChart from "../incident/MetricsChart";
import ResolveButton from "../incident/ResolveButton";
import SlackMessage from "../incident/SlackMessage";
import Tabs from "../incident/Tabs";
import { readEvidence } from "../incident/evidence";
import { severityNotes, timingFacts } from "../incident/findings";
import { announce } from "../services/announce";
import { api } from "../services/api";
import { bandClass, capitalize, clock, dateTime, minutesBetween, shortId, span } from "../services/format";
import usePolling from "../services/usePolling";
import useTitle from "../services/useTitle";
import useUrlParam from "../services/useUrlParam";
import NotFound from "./NotFound";

const latest = (runs, kind) => runs?.find((run) => run.kind === kind);
const finished = (run) => run && run.status !== "running";
// Runs start within seconds, so after a minute without one, none is coming
const overdue = (since) => Date.now() - new Date(since) > 60000;

function Header({ incident, titleRef, severityNote, resolve, onReadPostmortem }) {
  const { state } = useLocation();
  const isOpen = incident.status !== "resolved";
  return (
    <div className={`band ${isOpen ? bandClass(incident.severity) : "band-resolved"}`}>
      <div className="wrap band-inner">
        <div>
          <Link to={`/${state?.listSearch ?? ""}`} className="band-back">All incidents</Link>
          <PageTitle ref={titleRef}>{incident.title}</PageTitle>
          <p>
            {isOpen
              ? `${capitalize(incident.severity)}, open since ${dateTime(incident.started_at)}`
              : `Resolved in ${span(minutesBetween(incident.started_at, incident.resolved_at))}. Started ${dateTime(incident.started_at)}.`}
            {" "}<code>{shortId(incident.id)}</code>
          </p>
          {severityNote && <p className="severity-note">{severityNote}</p>}
        </div>
        {isOpen ? resolve : (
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

const VERDICTS = {
  yes: "Confirmed by the person who resolved it.",
  no: "The person who resolved it said this was wrong.",
};

function Diagnosis({ incident, analysis, evidence, trace }) {
  const isOpen = incident.status !== "resolved";
  // Only offer a command for a commit we've seen in the service's history
  const revertable = isOpen && /^[0-9a-f]{7,40}$/.test(evidence.cause?.sha ?? "");
  const steps = analysis.recommended_runbook_steps ?? [];
  return (
    <div className="diagnosis">
      <section aria-labelledby="cause-title">
        <h2 id="cause-title">Likely cause</h2>
        {VERDICTS[incident.resolution?.cause_correct] && (
          <p className="verdict">{VERDICTS[incident.resolution.cause_correct]}</p>
        )}
        {evidence.cause && <CommitCard commit={evidence.cause} alertAt={incident.started_at} />}
        {evidence.causeSha && !evidence.cause && trace && (
          <div className="commit">
            <h3>Commit <code>{evidence.causeSha}</code></h3>
            <p>This isn't one of {incident.service}'s recent commits, so check it before you act on it.</p>
          </div>
        )}
        <p className="lead">{analysis.root_cause}</p>
        {analysis.user_impact && (
          <>
            <h2>Who's affected</h2>
            <p>{analysis.user_impact}</p>
          </>
        )}
      </section>
      {(steps.length > 0 || revertable) && (
        <section className="next" aria-labelledby="next-title">
          <h2 id="next-title">{isOpen ? "Do this next" : "Recommended fix"}</h2>
          <ol>{steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
          {revertable && (
            <>
              <h3>To roll back the change</h3>
              <CopyCommand command={`git revert --no-edit ${evidence.cause.sha}`} />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function Timing({ facts }) {
  if (!facts.length) return null;
  return (
    <section className="timing" aria-labelledby="timing-title">
      <h3 id="timing-title">Does the timing fit? <span className="muted">Worked out from the data, not by the AI</span></h3>
      <dl>
        {facts.map((fact) => (
          <div key={fact.name}>
            <dt>{fact.name}</dt>
            <dd><strong>{clock(fact.at)}</strong> {fact.note}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Doubt({ analysis, tested, alternatives }) {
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
        {tested && (
          <p className="tested muted small">
            In testing, this model named the right commit in {tested.correct} of {tested.runs} runs, over{" "}
            {tested.incidents} made-up incidents.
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

function Retrying({ what }) {
  return (
    <section className="notice" role="alert">
      <h2>Couldn't load {what}</h2>
      <p>Trying again every few seconds.</p>
    </section>
  );
}

function Waiting({ run, incident, trace }) {
  if (!run && overdue(incident.updated_at)) {
    return (
      <section className="notice">
        <h2>The agent didn't analyze this incident</h2>
        <p>There's no likely cause or evidence to show.</p>
      </section>
    );
  }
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
    <section className="notice">
      <h2>The agent is investigating</h2>
      <p className="muted">
        It's checking metrics, logs and recent commits. The likely cause shows up here, usually within a minute.
      </p>
      {trace?.length > 0 && <AgentSteps steps={trace} incident={incident} />}
    </section>
  );
}

function Logs({ logs }) {
  const errors = logs.filter((entry) => /error|critical|fatal/i.test(entry.level)).length;
  const times = logs.map((entry) => entry.timestamp).sort();
  return (
    <>
      <p className="logs-summary">
        {errors} of these {logs.length} lines are errors, from {clock(times[0], true)} to {clock(times.at(-1), true)} UTC.
      </p>
      <ol className="logs">
        {logs.map((entry, i) => (
          <li key={i}>
            <time dateTime={entry.timestamp}>{clock(entry.timestamp, true)}</time>
            <span className={`level level-${entry.level.toLowerCase()}`}>{entry.level}</span>
            <span className="log-message">{entry.message}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Commits({ commits, cause }) {
  return (
    <ul className="rows">
      {commits.map((commit) => (
        <li key={commit.sha}>
          <h3>{commit.message}</h3>
          <p>{commit.diff_summary}</p>
          <p className="muted small">
            <code>{commit.sha}</code> by {commit.author}, {dateTime(commit.timestamp)}
            {commit === cause && <strong className="is-cause"> Likely cause</strong>}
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

// Speaks up when a run we watched finishes, not when opening an old incident
function useAnnounceRun(run, messages) {
  const watched = useRef(false);
  const message = run && messages[run.status];
  useEffect(() => {
    if (run?.status === "running") watched.current = true;
    if (!watched.current || !message) return;
    watched.current = false;
    announce(message);
  }, [run?.status, message]);
}

export default function IncidentDetail() {
  const { id } = useParams();
  const [resolved, setResolved] = useState(null);
  const [tab, setTab] = useUrlParam("tab");
  const titleRef = useRef(null);
  const panelRef = useRef(null);

  const live = usePolling(() => api.incident(id), [id], 4000, (i) => i === null || i.status === "resolved");
  const incident = live.data && { ...live.data, ...(resolved ?? {}) };
  const isResolved = incident?.status === "resolved";

  // recording the fix starts a rewrite, so any postmortem from before it is out of date
  const recordedAt = incident?.resolution?.created_at;
  const isCurrent = (time) => !recordedAt || new Date(time) >= new Date(recordedAt);
  const currentPostmortem = (r) => r?.find((run) => run.kind === "postmortem" && isCurrent(run.started_at));

  const { data: runs, error: runsError } = usePolling(
    () => api.runs(id), [id, isResolved, recordedAt], 3000,
    (r) => finished(latest(r, "triage")) && (!isResolved || finished(currentPostmortem(r)))
  );
  const triageRun = latest(runs, "triage");
  const postmortemRun = currentPostmortem(runs);
  // Refetching when the run changes state picks up its final results exactly once
  const runKey = `${id}:${triageRun?.status}`;
  const settled = () => finished(triageRun);
  const { data: envelope, error: analysisError } = usePolling(() => api.analysis(id), [runKey], 4000, settled);
  const { data: trace, error: traceError } = usePolling(() => api.trace(id), [runKey], 4000, settled);
  const { data: slack, error: slackError } = usePolling(() => api.slack(id), [runKey, isResolved], 6000);
  const { data: fetchedPostmortem, error: postmortemError } = usePolling(
    () => (isResolved ? api.postmortem(id) : null), [id, isResolved, recordedAt, postmortemRun?.status], 3000,
    (p) => !isResolved || (p && isCurrent(p.finished_at)) || postmortemRun?.status === "failed"
  );
  const postmortem = fetchedPostmortem && isCurrent(fetchedPostmortem.finished_at) ? fetchedPostmortem : null;
  useTitle(incident?.title);
  useAnnounceRun(triageRun, {
    completed: envelope && `Likely cause found: ${envelope.analysis.root_cause}`,
    failed: "The agent couldn't finish its analysis.",
  });
  useAnnounceRun(postmortemRun, {
    completed: postmortem && "The postmortem is ready.",
    failed: "The agent couldn't write the postmortem.",
  });

  if (live.data === undefined) {
    return (
      <>
        <Offline error={live.error} />
        <div className="wrap"><p className="notice muted">Loading incident…</p></div>
      </>
    );
  }
  if (live.data === null) return <NotFound what="incident" />;

  const analysis = envelope?.analysis;
  const evidence = readEvidence(trace, analysis);
  const { logs, commits, runbook, similar } = evidence;

  const onResolved = (updated) => {
    setResolved(updated);
    announce(isResolved
      ? "Saved. The agent is rewriting the postmortem."
      : "Incident resolved. The agent is writing the postmortem.");
    titleRef.current.focus(); // the button that had focus is gone now
  };

  const resolve = (
    <ResolveButton
      key={incident.status}
      incident={incident}
      cause={/^[0-9a-f]{7,40}$/.test(evidence.cause?.sha ?? "") ? evidence.cause : null}
      hasAnalysis={Boolean(analysis)}
      onResolved={onResolved}
    />
  );

  let postmortemNote = "The agent is writing the postmortem. It shows up here when it's ready.";
  if (postmortemError) postmortemNote = "Couldn't load the postmortem. Trying again every few seconds.";
  else if (postmortemRun?.status === "failed") {
    postmortemNote = "The agent couldn't write the postmortem, so this one needs writing by hand.";
  } else if (runs && !postmortemRun && overdue(incident.updated_at)) {
    postmortemNote = "No postmortem was written for this incident.";
  }

  const tabs = [
    isResolved && {
      id: "postmortem",
      label: "Postmortem",
      content: postmortem ? (
        <>
          {!incident.resolution && (
            <div className="unrecorded">
              <p><strong>Nobody has said what fixed this.</strong> If the postmortem describes a fix, it's a guess.</p>
              {resolve}
            </div>
          )}
          <Markdown text={postmortem.markdown} />
        </>
      ) : (
        <p className="muted">{postmortemNote}</p>
      ),
    },
    logs.length > 0 && { id: "logs", label: "Logs", content: <Logs logs={logs} /> },
    commits.length > 0 && {
      id: "commits", label: "Commits", content: <Commits commits={commits} cause={evidence.cause} />,
    },
    runbook && { id: "runbook", label: "Runbook", content: <Markdown text={runbook.content} /> },
    similar.length > 0 && { id: "similar", label: "Past incidents", content: <Similar incidents={similar} /> },
    slack?.length > 0 && {
      id: "slack", label: "Slack", content: slack.map((message) => <SlackMessage key={message.id} message={message} />),
    },
    trace?.length > 0 && { id: "steps", label: "Agent steps", content: <AgentSteps steps={trace} incident={incident} analysis={analysis} /> },
    { id: "alert", label: "Alert", content: <AlertData incident={incident} /> },
  ].filter(Boolean);

  const readPostmortem = () => {
    setTab("postmortem");
    document.getElementById("evidence").scrollIntoView();
    panelRef.current.focus({ preventScroll: true });
  };
  let diagnosis = null;
  if (analysis) {
    diagnosis = <Diagnosis incident={incident} analysis={analysis} evidence={evidence} trace={trace} />;
  } else if (analysisError || runsError) {
    diagnosis = <Retrying what="the analysis" />;
  } else if (envelope !== undefined && runs) {
    diagnosis = <Waiting run={triageRun} incident={incident} trace={trace} />;
  }

  return (
    <>
      <Offline error={live.error} />
      <Header incident={incident} titleRef={titleRef} severityNote={analysis && severityNotes(incident, trace)} resolve={resolve} onReadPostmortem={readPostmortem} />
      <div className="wrap">
        {diagnosis}
        <MetricsChart incident={incident} series={evidence.series} deployAt={evidence.cause?.timestamp} />
        {analysis && <Timing facts={timingFacts({ incident, series: evidence.series, logs, deployAt: evidence.cause?.timestamp })} />}
        {analysis && <Doubt analysis={analysis} tested={envelope.tested} alternatives={evidence.alternatives} />}
        <section className="section" id="evidence" aria-labelledby="evidence-title">
          <h2 id="evidence-title">{isResolved ? "Postmortem and evidence" : "Evidence"}</h2>
          {(traceError || slackError) && (
            <p className="form-error load-error" role="alert">Some of the evidence couldn't be loaded. Trying again every few seconds.</p>
          )}
          <Tabs panelRef={panelRef} label="Evidence" tabs={tabs} selected={tab} onSelect={setTab} />
          {envelope && (
            <p className="muted small credit">Analyzed by {envelope.model}, {dateTime(envelope.finished_at)}</p>
          )}
        </section>
      </div>
    </>
  );
}
