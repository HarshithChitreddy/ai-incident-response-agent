import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { openApp } from "./helpers";

it("explains a dropped connection in plain words", async () => {
  const user = userEvent.setup();
  openApp("/", { "/auth/session": { authenticated: false, auth_required: true } });
  await user.type(await screen.findByLabelText("Username"), "admin");
  await user.type(screen.getByLabelText("Password"), "wrong");
  globalThis.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/Can't reach the server/);
});

it("keeps your place after a wrong password, and leaves you ready to retype it", async () => {
  const user = userEvent.setup();
  openApp("/", { "/auth/session": { authenticated: false, auth_required: true }, "/auth/login": 401 });
  await user.type(await screen.findByLabelText("Username"), "admin");
  await user.type(screen.getByLabelText("Password"), "wrong");
  screen.getByRole("button", { name: "Sign in" }).focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("alert");
  expect(document.activeElement).toBe(screen.getByLabelText("Password"));
});

it("sends you back to the page you opened after Google, without the old error", async () => {
  openApp("/incidents/42?tab=logs&login_error=cancelled", {
    "/auth/session": { authenticated: false, auth_required: true, google_enabled: true },
  });
  const link = await screen.findByRole("link", { name: "Sign in with Google" });
  const next = new URL(link.href).searchParams.get("next");
  expect(next).toBe("/incidents/42?tab=logs");
  expect(screen.getByRole("alert").textContent).toBe("Google sign-in was cancelled.");
});
