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
