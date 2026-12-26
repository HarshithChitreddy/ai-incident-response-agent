import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { incident, openApp } from "./helpers";

const session = { authenticated: true, demo: true };
const samples = [{ scenario: "high_latency", title: "search is slow" }];

it("lets a visitor fire a sample alert and takes them to it", async () => {
  const user = userEvent.setup();
  const fired = incident({ title: "search is slow", triage_status: null });
  openApp("/", {
    "/auth/session": session, "/demo/alerts": samples, "/incidents": [],
    "/demo/alerts/high_latency": { created: [fired.id] }, [`/incidents/${fired.id}`]: fired,
  });
  await user.click(await screen.findByRole("button", { name: "Fire an alert" }));
  await user.click(await screen.findByRole("button", { name: "search is slow" }));
  await screen.findByRole("heading", { level: 1, name: "search is slow" });
});

it("offers no free text when resolving on the demo", async () => {
  const user = userEvent.setup();
  const item = incident();
  openApp(`/incidents/${item.id}`, { "/auth/session": session, [`/incidents/${item.id}`]: item });
  await user.click(await screen.findByRole("button", { name: "Mark as resolved" }));
  const dialog = screen.getByRole("dialog", { name: /healthy again/ });
  within(dialog).getByRole("radio", { name: "It recovered by itself" });
  expect(within(dialog).queryByRole("radio", { name: "Something else" })).toBeNull();
});

it("shows no demo bar on a normal install", async () => {
  openApp("/", { "/incidents": [] });
  await screen.findByRole("heading", { name: "No open incidents" });
  expect(screen.queryByRole("button", { name: "Fire an alert" })).toBeNull();
});
