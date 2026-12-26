import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { incident, openApp } from "./helpers";

const numbered = (n, overrides) =>
  incident({ id: `${n}`.padStart(8, "0") + "-x", fingerprint: `fp-${n}`, title: `Incident ${n}`, ...overrides });
const resolved = (n, overrides) =>
  numbered(n, { status: "resolved", resolved_at: "2026-07-07T15:00:00Z", ...overrides });
const range = (from, length, overrides) =>
  Array.from({ length }, (_, i) => numbered(from + i, overrides));
const linksIn = (region) => within(screen.getByRole("region", { name: region })).getAllByRole("link");

it("shows cards and recent history when few are open", async () => {
  openApp("/", { "/incidents": [numbered(1), resolved(2)] });
  await screen.findByRole("heading", { name: "1 open incident" });
  screen.getByRole("heading", { name: "Incident 1" });
  screen.getByRole("table", { name: "Recently resolved" });
});

it("groups by severity when many are open, and never hides a critical one", async () => {
  const user = userEvent.setup();
  openApp("/", { "/incidents": [
    ...range(100, 12, { severity: "warning" }), ...range(200, 12), resolved(1),
  ] });
  await screen.findByRole("heading", { name: "24 open incidents" });
  const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(titles).toEqual(["Critical 12", "Warning 12"]);
  expect(linksIn(/Critical/)).toHaveLength(12);
  expect(linksIn(/Warning/)).toHaveLength(10);
  await user.click(screen.getByRole("button", { name: "Show all 12 warning" }));
  expect(linksIn(/Warning/)).toHaveLength(12);
});

it("switches to resolved and folds repeats of the same alert into one row", async () => {
  const user = userEvent.setup();
  openApp("/", { "/incidents": [
    ...range(1, 4), resolved(10, { fingerprint: "same" }), resolved(11, { fingerprint: "same" }), resolved(12),
  ] });
  await user.click(await screen.findByRole("link", { name: "Resolved 3" }));
  const table = screen.getByRole("table", { name: "Resolved incidents" });
  expect(within(table).getAllByRole("link").map((a) => a.textContent)).toEqual(["Incident 12"]);
  screen.getByText("2 times.");
  await user.click(screen.getByRole("button", { name: "Incident 10" }));
  expect(within(table).getAllByRole("link").map((a) => a.textContent))
    .toEqual(["Incident 10", "Incident 11", "Incident 12"]);
});

it("says when an analysis failed instead of looking busy", async () => {
  openApp("/", { "/incidents": [incident({ triage_status: "failed", root_cause: null })] });
  await screen.findByText("Analysis failed.");
  expect(screen.queryByText("Investigating.")).toBeNull();
});

it("keeps the search and view after opening an incident and going back", async () => {
  const user = userEvent.setup();
  const target = resolved(1, { root_cause: "Pool too small" });
  openApp("/?view=resolved", { "/incidents": [target, resolved(2)], [`/incidents/${target.id}`]: target });
  await user.type(await screen.findByRole("searchbox"), "pool");
  expect(screen.queryByText("Incident 2")).toBeNull();
  screen.getByRole("link", { name: "Resolved 1" });

  await user.click(screen.getByRole("link", { name: "Incident 1" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Incident 1" })));
  await user.click(screen.getByRole("link", { name: "All incidents" }));
  expect((await screen.findByRole("searchbox")).value).toBe("pool");
  expect(screen.getByRole("link", { name: "Resolved 1" }).getAttribute("aria-current")).toBe("page");
});

it("filters by severity and team together, with counts that respect each other", async () => {
  const user = userEvent.setup();
  openApp("/", { "/incidents": [
    ...range(1, 2, { labels: { team: "payments" } }),
    ...range(3, 2, { labels: { team: "search" } }),
    numbered(5, { severity: "low", labels: { team: "search" } }),
  ] });
  await user.selectOptions(await screen.findByRole("combobox", { name: "Team" }), "search");
  screen.getByRole("button", { name: "All 3" });
  await user.click(screen.getByRole("button", { name: "Low 1" }));
  expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Low 1"]);
  screen.getByRole("link", { name: "Open 1" });

  await user.selectOptions(screen.getByRole("combobox"), "payments");
  screen.getByText("No open incidents match these filters.");
  await user.click(screen.getByRole("button", { name: "Clear search and filters" }));
  screen.getByRole("link", { name: "Open 5" });
});

it("leaves filters out when there's little to filter", async () => {
  openApp("/", { "/incidents": range(1, 3) });
  await screen.findByRole("heading", { name: "3 open incidents" });
  expect(screen.queryByRole("group", { name: "Filter by severity" })).toBeNull();
});

it("points out a change blamed for several incidents, and shows just those", async () => {
  const user = userEvent.setup();
  const blamed = { cause_commit_sha: "9f2c41ab7e03", cause_commit_message: "Tighten payment timeout" };
  openApp("/", { "/incidents": [...range(1, 2, blamed), ...range(3, 3)] });
  await screen.findByText("2 incidents, same suspected change:");
  await user.click(screen.getByRole("link", { name: "Show these 2" }));
  expect(linksIn(/Critical/).map((a) => a.textContent)).toEqual(["Incident 1", "Incident 2"]);
  expect(screen.queryByText(/same suspected change/)).toBeNull();
});
