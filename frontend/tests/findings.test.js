import { expect, it } from "vitest";
import { findingOf, severityNotes, timingFacts } from "../src/incident/findings";
import { COMMIT, incident, toolStep } from "./helpers";

const item = incident();
const rate = (minute, error_rate_pct) => ({ timestamp: `2026-07-07T13:${minute}:00Z`, error_rate_pct });
const series = [rate(10, 0.5), rate(30, 1.1), rate(35, 3.8), rate(45, 8.7)];
const logs = [
  { timestamp: "2026-07-07T13:20:00Z", level: "INFO", message: "ok" },
  { timestamp: "2026-07-07T13:36:00Z", level: "ERROR", message: "timed out" },
];

it("says what each step found", () => {
  const found = (name, value) => findingOf(toolStep(name, value), { incident: item });
  expect(found("query_metrics", { series })).toContain("→");
  expect(found("search_logs", logs)).toBe("1 error, first at 13:36");
  expect(found("rank_likely_commits", [{ sha: "9f2c41ab7e03", score: 7 }, { sha: "b", score: 4 }])).toBe("9f2c41ab7e03 scored 7, next 4");
  expect(found("predict_severity", { severity: "low", method: "ml/x" })).toBe("Low, by the ML model");
  expect(found("post_slack_message", { transport: "mock", delivered: true })).toBe("Not sent, Slack isn't connected");
});

it("shows nothing for output it doesn't recognise", () => {
  expect(findingOf(toolStep("search_logs", { error: "down" }), { incident: item })).toBe("");
  expect(findingOf(toolStep("something_new", 1), { incident: item })).toBe("");
});

it("works out the timing from the data", () => {
  const facts = timingFacts({ incident: item, series, logs, deployAt: COMMIT.timestamp });
  expect(facts.map((f) => [f.name, f.note])).toEqual([
    ["Change shipped", undefined],
    ["First reading over 2%", "23 min after the change"],
    ["First error found", "24 min after the change"],
  ]);
  expect(timingFacts({ incident: item, series, logs, deployAt: undefined })).toEqual([]);
});

it("points out an error that came before the change", () => {
  const facts = timingFacts({ incident: item, series: [], logs, deployAt: "2026-07-07T13:46:00Z" });
  expect(facts.at(-1).note).toBe("10 min before the change");
});

it("says who disagreed with the severity", () => {
  const trace = [toolStep("predict_severity", { severity: "low" })];
  expect(severityNotes(incident({ labels: { severity: "warning" } }), trace))
    .toBe("Severity set by the AI. The alert said warning, and the severity model predicted low.");
  expect(severityNotes(incident({ labels: { severity: "critical" } }), [])).toBe("");
});
