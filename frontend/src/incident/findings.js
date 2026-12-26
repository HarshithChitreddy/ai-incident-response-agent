import { capitalize, clock, minutesBetween, span } from "../services/format";
import { alertLimit, metricsIn, relevantMetric } from "./evidence";

const isError = (entry) => /error|critical|fatal/i.test(entry.level);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function firstError(logs) {
  return logs.filter(isError).map((entry) => entry.timestamp).sort()[0] ?? null;
}

const FINDINGS = {
  query_metrics: (output, { incident }) => {
    const series = Array.isArray(output.series) ? output.series : [];
    const metric = relevantMetric(incident, metricsIn(series));
    return metric && `${metric.name} ${metric.format(series[0][metric.key])} → ${metric.format(series.at(-1)[metric.key])}`;
  },
  search_logs: (logs) => {
    const errors = logs.filter(isError).length;
    return errors ? `${plural(errors, "error")}, first at ${clock(firstError(logs))}` : `${plural(logs.length, "line")}, no errors`;
  },
  get_recent_commits: (commits) => plural(commits.length, "commit"),
  retrieve_runbook: (runbook) => runbook.content?.match(/^#\s+(?:Runbook:\s*)?(.+)/m)?.[1],
  find_similar_incidents: (past) => (past.length ? `${plural(past.length, "match")}`.replace("matchs", "matches") : "None found"),
  rank_likely_commits: ([top, next]) =>
    top && `${top.sha} scored ${top.score}${next ? `, next ${next.score}` : ""}`,
  predict_severity: ({ severity, method }) =>
    severity && `${capitalize(severity)}, by ${method?.startsWith("ml/") ? "the ML model" : "fixed rules"}`,
  post_slack_message: ({ transport, delivered }) => {
    if (transport === "mock") return "Not sent, Slack isn't connected";
    return delivered ? "Delivered" : "Couldn't be delivered";
  },
};

// One line on what a step turned up. Tool output is stored as is, so an odd shape shows nothing
export function findingOf(step, context) {
  try {
    return FINDINGS[step.name]?.(step.output?.value ?? step.output, context) || "";
  } catch {
    return "";
  }
}

// What the data says about timing, worked out here rather than taken from the model
export function timingFacts({ incident, series, logs, deployAt }) {
  if (!deployAt) return [];
  const facts = [{ name: "Change shipped", at: deployAt }];
  const gap = (at) => (new Date(at) >= new Date(deployAt)
    ? `${span(minutesBetween(deployAt, at))} after the change`
    : `${span(minutesBetween(at, deployAt))} before the change`);

  const metric = relevantMetric(incident, metricsIn(series));
  const limit = metric ? alertLimit(incident, metric) : null;
  if (limit !== null) {
    const over = series.findIndex((row) => row[metric.key] > limit);
    if (over === 0) facts.push({ name: `Over the ${metric.format(limit)} limit`, at: series[0].timestamp, note: "already, at the first reading" });
    // readings are minutes apart, so the crossing is only known to within a pair of them
    if (over > 0) facts.push({ name: `First reading over ${metric.format(limit)}`, at: series[over].timestamp, note: gap(series[over].timestamp) });
  }
  const error = firstError(logs);
  if (error) facts.push({ name: "First error found", at: error, note: gap(error) });
  return facts.length > 1 ? facts : [];
}

// Who disagrees with the severity on screen
export function severityNotes(incident, trace) {
  const alert = incident.labels?.severity;
  const model = (trace ?? []).findLast((s) => s.name === "predict_severity")?.output;
  const predicted = (model?.value ?? model)?.severity;
  const notes = [];
  if (alert && alert !== incident.severity) notes.push(`The alert said ${alert}`);
  if (predicted && predicted !== incident.severity) notes.push(`the severity model predicted ${predicted}`);
  if (!notes.length) return "";
  return `Severity set by the AI. ${capitalize(notes.join(", and "))}.`;
}
