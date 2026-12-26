// The agent's trace holds everything it looked at. This turns it into the facts
// the page shows, so nobody has to read tool-call JSON to follow the reasoning.

function lastOutput(trace, name) {
  const step = (trace ?? []).findLast((s) => s.step_type === "tool_call" && s.name === name);
  return step?.output?.value ?? step?.output;
}

const list = (value) => (Array.isArray(value) ? value : []);

export function readEvidence(trace, analysis) {
  const commits = list(lastOutput(trace, "get_recent_commits"));
  const cause = analysis?.root_cause_commit
    ? commits.find((c) => c.sha.startsWith(analysis.root_cause_commit))
    : commits.find((c) => analysis?.root_cause?.includes(c.sha));
  const causeSha = cause?.sha ?? analysis?.root_cause_commit;
  const metrics = lastOutput(trace, "query_metrics");
  const runbook = lastOutput(trace, "retrieve_runbook");
  return {
    cause,
    causeSha,
    commits,
    series: list(metrics?.series),
    logs: list(lastOutput(trace, "search_logs")),
    similar: list(lastOutput(trace, "find_similar_incidents")),
    runbook: runbook?.content ? runbook : null,
    alternatives: list(analysis?.competing_candidates)
      .filter((c) => !causeSha || c.commit !== causeSha)
      .map((c) => ({ ...c, details: commits.find((known) => known.sha === c.commit) })),
  };
}

const seconds = (ms) => (ms >= 1000 ? `${+(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const percent = (n) => `${+n.toFixed(1)}%`;

export const METRICS = [
  { key: "error_rate_pct", name: "Error rate", format: percent, alert: /error/i },
  { key: "latency_p95_ms", name: "Slowest 5% of requests (p95)", format: seconds, alert: /latency|pool/i },
  { key: "memory_pct", name: "Memory", format: percent, alert: /memory/i },
  { key: "cpu_pct", name: "CPU", format: percent, alert: /cpu/i },
  { key: "request_rate_rps", name: "Requests per second", format: (n) => `${+n.toFixed(1)}`, alert: /traffic|request/i },
];

export function metricsIn(series) {
  return METRICS.filter((m) => series.length > 1 && series.every((row) => Number.isFinite(row[m.key])));
}
