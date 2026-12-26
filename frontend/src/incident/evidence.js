// The agent's trace holds everything it looked at. This turns it into the facts
// the page shows, so nobody has to read tool-call JSON to follow the reasoning.

function lastOutput(trace, name) {
  const step = (trace ?? []).findLast((s) => s.step_type === "tool_call" && s.name === name);
  return step?.output?.value ?? step?.output;
}

const list = (value) => (Array.isArray(value) ? value : []);

const sameCommit = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));

// Newer analyses name the commit in its own field, and leave it empty when no
// commit is to blame. Older ones only mention it in the explanation.
function blamedSha(analysis, commits, candidates) {
  if (typeof analysis?.root_cause_commit === "string") return analysis.root_cause_commit;
  const text = analysis?.root_cause ?? "";
  const mentioned = [...commits.map((c) => c.sha), ...candidates.map((c) => c.commit)]
    .filter((sha) => sha && text.includes(sha))
    .sort((a, b) => text.indexOf(a) - text.indexOf(b));
  return mentioned[0] ?? "";
}

export function readEvidence(trace, analysis) {
  const commits = list(lastOutput(trace, "get_recent_commits"));
  const candidates = list(analysis?.competing_candidates);
  const causeSha = blamedSha(analysis, commits, candidates);
  const metrics = lastOutput(trace, "query_metrics");
  const runbook = lastOutput(trace, "retrieve_runbook");
  return {
    cause: commits.find((c) => sameCommit(c.sha, causeSha)),
    causeSha,
    commits,
    series: list(metrics?.series),
    logs: list(lastOutput(trace, "search_logs")),
    similar: list(lastOutput(trace, "find_similar_incidents")),
    runbook: runbook?.content ? runbook : null,
    alternatives: candidates
      .filter((c) => !sameCommit(c.commit, causeSha))
      .map((c) => ({ ...c, details: commits.find((known) => sameCommit(known.sha, c.commit)) })),
  };
}

// Alerts state their limit in words, e.g. "(threshold 800ms)"
export function alertLimit(incident, metric) {
  const match = `${incident.title} ${incident.description}`.match(/threshold\s+([\d.]+)\s*(%|ms|s)(?!\w)/i);
  if (!match || !metric.alert.test(incident.alertname)) return null;
  const unit = match[2].toLowerCase();
  if ((unit === "%") !== metric.key.endsWith("_pct")) return null;
  return Number(match[1]) * (unit === "s" ? 1000 : 1);
}

const seconds = (ms) => (ms >= 1000 ? `${+(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const percent = (n) => `${+n.toFixed(1)}%`;

export const METRICS = [
  { key: "error_rate_pct", name: "Error rate", format: percent, alert: /error/i },
  { key: "latency_p95_ms", name: "Response time (p95)", format: seconds, alert: /latency|pool/i },
  { key: "memory_pct", name: "Memory", format: percent, alert: /memory/i },
  { key: "cpu_pct", name: "CPU", format: percent, alert: /cpu/i },
  { key: "request_rate_rps", name: "Requests per second", format: (n) => `${+n.toFixed(1)}`, alert: /traffic|request/i },
];

// The metric the alert is about, or the first one we have
export function relevantMetric(incident, metrics) {
  return metrics.find((m) => m.alert.test(incident.alertname)) ?? metrics[0];
}

export function metricsIn(series) {
  return METRICS.filter((m) => series.length > 1 && series.every((row) => Number.isFinite(row[m.key])));
}
