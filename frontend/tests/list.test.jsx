import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { incident, openApp } from "./helpers";

const numbered = (n, overrides) => incident({ id: `${n}`.repeat(8) + "-x", title: `Incident ${n}`, ...overrides });

it("shows the three most urgent as cards and the rest as rows", async () => {
  openApp("/", { "/incidents": [
    numbered(1, { severity: "warning" }), numbered(2), numbered(3), numbered(4), numbered(5, { severity: "high" }),
  ] });
  await screen.findByRole("heading", { name: "5 open incidents" });
  const rows = within(screen.getByRole("table", { name: "2 more open" })).getAllByRole("link");
  expect(rows.map((link) => link.textContent)).toEqual(["Incident 5", "Incident 1"]);
});

it("says when an analysis failed instead of looking busy", async () => {
  openApp("/", { "/incidents": [incident({ triage_status: "failed", root_cause: null })] });
  await screen.findByText(/couldn't analyze this one/);
  expect(screen.queryByText(/investigating/)).toBeNull();
});

it("searches causes, and keeps the search after opening an incident and going back", async () => {
  const user = userEvent.setup();
  const target = numbered(1, { status: "resolved", resolved_at: "2026-07-07T15:00:00Z", root_cause: "Pool too small" });
  const routes = { "/incidents": [target, numbered(2, { status: "resolved" })], [`/incidents/${target.id}`]: target };
  openApp("/", routes);
  await user.type(await screen.findByRole("searchbox"), "pool");
  expect(screen.queryByText("Incident 2")).toBeNull();
  screen.getByText("Found 0 open and 1 resolved");

  await user.click(screen.getByRole("link", { name: "Incident 1" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Incident 1" })));
  await user.click(screen.getByRole("link", { name: "All incidents" }));
  expect((await screen.findByRole("searchbox")).value).toBe("pool");
});
