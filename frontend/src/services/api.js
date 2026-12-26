const BASE = "/api/v1";

const unauthorizedListeners = new Set();

export function onUnauthorized(listener) {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

async function request(path, options) {
  const res = await fetch(`${BASE}${path}`, options);
  if (res.status === 401) unauthorizedListeners.forEach((listener) => listener());
  return res;
}

async function get(path) {
  const res = await request(path);
  // 404: not there (yet). 422: an id that can't exist, such as a mistyped link
  if (res.status === 404 || res.status === 422) return null;
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

export const LIST_LIMIT = 200; // the most the API returns at once
// Turns an error response into an Error carrying the server's own words, when it has any
async function failure(res) {
  const body = await res.json().catch(() => null);
  const detail = typeof body?.detail === "string" ? body.detail : "";
  return Object.assign(new Error(detail || `${res.status} ${res.statusText}`), { status: res.status, detail });
}

export const googleLoginUrl = (page) => `${BASE}/auth/google/login?next=${encodeURIComponent(page)}`;

export const api = {
  session: () => get("/auth/session"),
  login: async (username, password) => {
    let res;
    try {
      res = await fetch(`${BASE}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
    } catch {
      throw new Error("Can't reach the server. Check your connection and try again.");
    }
    if (res.ok) return;
    throw await failure(res);
  },
  logout: () => fetch(`${BASE}/auth/logout`, { method: "POST" }),
  // fetched apart, so a long history can't push an old open incident past the limit
  incidents: async () => {
    const [open, resolved] = await Promise.all([
      get(`/incidents?status=open&limit=${LIST_LIMIT}`),
      get(`/incidents?status=resolved&limit=${LIST_LIMIT}`),
    ]);
    return { open, resolved };
  },
  incident: (id) => get(`/incidents/${id}`),
  analysis: (id) => get(`/incidents/${id}/analysis`),
  trace: (id) => get(`/incidents/${id}/trace`),
  slack: (id) => get(`/incidents/${id}/slack`),
  postmortem: (id) => get(`/incidents/${id}/postmortem`),
  runs: (id) => get(`/incidents/${id}/runs`),
  sampleAlerts: () => get("/demo/alerts"),
  fireSample: async (scenario) => {
    const res = await request(`/demo/alerts/${scenario}`, { method: "POST" });
    if (!res.ok) throw await failure(res);
    return (await res.json()).created[0];
  },
  // `resolution` is what fixed it, if anyone said
  resolve: async (id, resolution) => {
    const res = await request(`/incidents/${id}/resolve`, {
      method: "POST",
      ...(resolution && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(resolution) }),
    });
    if (!res.ok) throw await failure(res);
    return res.json();
  },
};
