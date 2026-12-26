import { expect, it } from "vitest";
import { readingIn, sharedCauses } from "../src/services/openList";

it.each([
  ["payments-api returning 500s on 9% of requests", "9%"],
  ["search-service p95 latency at 2400ms (threshold 800ms)", "2400 ms"],
  ["auth-service login latency at 3.1 s", "3.1 s"],
  ["orders-service DB connection pool exhausted (0 idle of 5)", "0 idle"],
  ["inventory-service queue 40,000 messages behind", "40,000"],
  ["billing-service invoice job 2 hours late", "2 h"],
  ["api-v2 returning 500s", ""],
  ["node-3 is down", ""],
])("reads %s as %s", (title, reading) => expect(readingIn(title)).toBe(reading));

it("finds changes blamed more than once, most first", () => {
  const blame = (sha) => ({ cause_commit_sha: sha, cause_commit_message: `change ${sha}` });
  expect(sharedCauses([blame("a"), blame("b"), blame("b"), blame("c"), blame("c"), blame("c"), {}, {}]))
    .toEqual([{ sha: "c", message: "change c", count: 3 }, { sha: "b", message: "change b", count: 2 }]);
});
