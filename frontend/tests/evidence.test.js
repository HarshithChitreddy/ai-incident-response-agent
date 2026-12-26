import { describe, expect, it } from "vitest";
import { alertLimit, METRICS, metricsIn, readEvidence } from "../src/incident/evidence";
import { niceTicks } from "../src/incident/MetricsChart";
import { COMMIT, incident, toolStep } from "./helpers";

const trace = [toolStep("get_recent_commits", [COMMIT, { ...COMMIT, sha: "4b8e19d3c5f7" }])];
const metric = (key) => METRICS.find((m) => m.key === key);

describe("readEvidence", () => {
  it("matches the blamed commit and leaves it out of the alternatives", () => {
    const result = readEvidence(trace, {
      root_cause_commit: "9f2c41ab7e03",
      competing_candidates: [{ commit: "9f2c41ab7e03" }, { commit: "4b8e19d3c5f7" }],
    });
    expect(result.cause).toEqual(COMMIT);
    expect(result.alternatives.map((c) => c.commit)).toEqual(["4b8e19d3c5f7"]);
  });

  it("recognizes a blamed commit that isn't in the service's history", () => {
    const result = readEvidence(trace, {
      root_cause: "Commit 12dfe08a94bc broke it",
      competing_candidates: [{ commit: "12dfe08a94bc" }, { commit: "4b8e19d3c5f7" }],
    });
    expect(result.cause).toBeUndefined();
    expect(result.causeSha).toBe("12dfe08a94bc");
    expect(result.alternatives.map((c) => c.commit)).toEqual(["4b8e19d3c5f7"]);
  });

  it("blames nothing when the agent says no commit is at fault", () => {
    const result = readEvidence(trace, { root_cause_commit: "", root_cause: "Not 9f2c41ab7e03" });
    expect(result.cause).toBeUndefined();
    expect(result.causeSha).toBe("");
  });

  it("copes with nothing loaded yet", () => {
    expect(readEvidence(undefined, undefined)).toMatchObject({ commits: [], series: [], logs: [], runbook: null });
  });
});

describe("chart values", () => {
  it("reads the alert limit only for the metric that alerted", () => {
    expect(alertLimit(incident(), metric("error_rate_pct"))).toBe(2);
    expect(alertLimit(incident(), metric("memory_pct"))).toBeNull();
    const slow = incident({ title: "p95 at 2400ms (threshold 800ms)", alertname: "HighLatencyP95" });
    expect(alertLimit(slow, metric("latency_p95_ms"))).toBe(800);
    expect(alertLimit({ ...slow, title: "threshold 1.5s" }, metric("latency_p95_ms"))).toBe(1500);
    expect(alertLimit(incident({ title: "no limit given" }), metric("error_rate_pct"))).toBeNull();
  });

  it("skips metrics with missing readings", () => {
    const series = [{ cpu_pct: 1, memory_pct: 5 }, { cpu_pct: null, memory_pct: 6 }];
    expect(metricsIn(series).map((m) => m.key)).toEqual(["memory_pct"]);
  });

  it("picks axis steps that cover the highest reading", () => {
    expect(niceTicks(12.6)).toEqual([0, 5, 10, 15]);
    expect(niceTicks(0).at(-1)).toBeGreaterThan(0);
  });
});
