import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { COMMIT, incident, NOW, openApp, toolStep } from "./helpers";

const item = incident();
const path = `/incidents/${item.id}`;
const run = (kind, status) => ({ kind, status, error: "" });
const analysis = {
  model: "test", finished_at: NOW,
  analysis: { root_cause: "Timeout cut to 2s", root_cause_commit: COMMIT.sha, recommended_runbook_steps: ["Roll back"] },
};
const healthy = () => ({
  [path]: item,
  "/runs": [run("triage", "completed")],
  "/analysis": analysis,
  "/trace": [
    toolStep("get_recent_commits", [COMMIT]),
    toolStep("search_logs", [{ timestamp: NOW, level: "ERROR", message: "payment timed out" }]),
  ],
  "/slack": [],
});

it("shows the cause and a rollback command for a commit it can verify", async () => {
  openApp(path, healthy());
  await screen.findByText("Tighten payment timeout");
  screen.getByText(`git revert --no-edit ${COMMIT.sha}`);
});

it("warns about a blamed commit it can't find, and offers no command", async () => {
  openApp(path, { ...healthy(), "/trace": [toolStep("get_recent_commits", [])] });
  await screen.findByText(/isn't one of checkout-service's recent commits/);
  expect(screen.queryByText(/git revert/)).toBeNull();
});

it("says so when the analysis and evidence can't be loaded", async () => {
  openApp(path, { ...healthy(), "/runs": 500, "/analysis": 500, "/trace": 500 });
  await screen.findByRole("heading", { name: "Couldn't load the analysis" });
  await screen.findByText(/Some of the evidence couldn't be loaded/);
});

it("announces the cause when an analysis finishes while you watch", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const routes = { ...healthy(), "/runs": [run("triage", "running")], "/analysis": 404 };
    openApp(path, routes);
    await screen.findByRole("heading", { name: "The agent is investigating" });
    Object.assign(routes, { "/runs": [run("triage", "completed")], "/analysis": analysis });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await screen.findByText("Likely cause found: Timeout cut to 2s");
  } finally {
    vi.useRealTimers();
  }
});

it("moves focus to the title after resolving", async () => {
  const user = userEvent.setup();
  openApp(path, { ...healthy(), "/resolve": { ...item, status: "resolved", resolved_at: NOW } });
  await user.click(await screen.findByRole("button", { name: "Mark as resolved" }));
  await user.click(screen.getAllByRole("button", { name: "Mark as resolved" }).at(-1));
  await screen.findByRole("button", { name: "Read the postmortem" });
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
});

it("moves between tabs with the arrow keys and opens the tab in the URL", async () => {
  const user = userEvent.setup();
  openApp(`${path}?tab=commits`, healthy());
  const commits = await screen.findByRole("tab", { name: "Commits" });
  await waitFor(() => expect(commits.getAttribute("aria-selected")).toBe("true"));
  commits.focus();
  await user.keyboard("{ArrowLeft}");
  const logs = screen.getByRole("tab", { name: "Logs" });
  expect(document.activeElement).toBe(logs);
  expect(logs.getAttribute("aria-selected")).toBe("true");
});

it("sends what fixed it, and whether the AI was right", async () => {
  const user = userEvent.setup();
  openApp(path, { ...healthy(), "/resolve": { ...item, status: "resolved", resolved_at: NOW } });
  await screen.findByText("Tighten payment timeout");
  await user.click(screen.getByRole("button", { name: "Mark as resolved" }));
  await user.click(screen.getByRole("radio", { name: `Rolled back ${COMMIT.sha}` }));
  await user.click(screen.getByRole("radio", { name: "Yes" }));
  await user.click(screen.getAllByRole("button", { name: "Mark as resolved" }).at(-1));
  await screen.findByRole("button", { name: "Read the postmortem" });
  const [, options] = fetch.mock.calls.find(([url]) => String(url).endsWith("/resolve"));
  expect(JSON.parse(options.body)).toEqual({
    how: "rollback", commit: COMMIT.sha, note: "", cause_correct: "yes",
  });
});

it("flags a postmortem when nobody recorded the fix", async () => {
  const resolved = { ...item, status: "resolved", resolved_at: NOW };
  openApp(path, {
    ...healthy(), [path]: resolved, "/runs": [run("postmortem", "completed"), run("triage", "completed")],
    "/postmortem": { markdown: "# Postmortem", finished_at: NOW },
  });
  await screen.findByText("Nobody has said what fixed this.");
  screen.getByRole("button", { name: "Record what fixed it" });
});

it("shows not found for an ID that can't exist", async () => {
  openApp("/incidents/b0666175", { "/incidents/b0666175": 422 });
  await screen.findByRole("heading", { level: 1, name: /not|find|exist/i });
});
