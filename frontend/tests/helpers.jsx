import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import App from "../src/App";

export const NOW = new Date().toISOString();

export function incident(overrides = {}) {
  return {
    id: "aaaaaaaa-0000-4000-8000-000000000001", fingerprint: "fp-1",
    title: "checkout-service error rate at 12.4% (threshold 2%)",
    description: "", alertname: "HighErrorRate", service: "checkout-service",
    severity: "critical", status: "open", labels: {}, annotations: {}, events: [], resolution: null,
    started_at: "2026-07-07T14:02:00Z", resolved_at: null, created_at: NOW, updated_at: NOW,
    triage_status: "completed", root_cause: "The payment timeout was cut to 2 seconds.",
    ...overrides,
  };
}

export const COMMIT = {
  sha: "9f2c41ab7e03", message: "Tighten payment timeout", author: "sam", files: ["pay.py"],
  timestamp: "2026-07-07T13:12:00Z", diff_summary: "5s to 2s",
};

export function toolStep(name, value) {
  return {
    id: name, step_type: "tool_call", name, input: {}, output: { value },
    created_at: NOW, tokens_in: 0, tokens_out: 0,
  };
}

// `routes` maps the end of an API path to a JSON body, or to a status code to fail with.
// It's read on every request, so a test can change it as it goes.
export function openApp(path, routes) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const [pathname, query] = String(url).split("?");
    const status = new URLSearchParams(query).get("status");
    const key = Object.keys(routes).find((end) => pathname.endsWith(end));
    if (!key && pathname.endsWith("/auth/session")) return Response.json({ authenticated: true });
    const body = key ? routes[key] : 404;
    if (status && Array.isArray(body)) return Response.json(body.filter((i) => i.status === status));
    return typeof body === "number" ? new Response("{}", { status: body }) : Response.json(body);
  });
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}
