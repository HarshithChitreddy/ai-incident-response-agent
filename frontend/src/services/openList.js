// The number that set the alert off, as its title words it: "p95 latency at 2400ms".
// Alerts don't send it as a field, so a title without one just has no reading.
const MEASURE = /(?<![\w.,-])(\d[\d,]*(?:\.\d+)?)\s?(%|ms|s|min|minutes?|h|hours?|days?|[KMGT]i?B|rps|idle|messages|errors|requests)(?!\w)/gi;
const SHORT = { minute: "min", minutes: "min", hour: "h", hours: "h", messages: "", errors: "", requests: "" };

export function readingIn(title) {
  const found = [...title.replace(/\(threshold[^)]*\)/gi, "").matchAll(MEASURE)]
    .filter(([text]) => !/^[1-5]\d\ds$/i.test(text)); // "500s" are HTTP errors, not seconds
  const [, number, unit] = found.find((m) => m[2] === "%") ?? found[0] ?? [];
  if (!number) return "";
  const short = SHORT[unit.toLowerCase()] ?? unit;
  return short === "%" ? `${number}%` : `${number} ${short}`.trim();
}

// Commits blamed for more than one open incident: possibly one problem, not several
export function sharedCauses(incidents) {
  const bySha = new Map();
  for (const { cause_commit_sha: sha, cause_commit_message: message } of incidents) {
    if (!sha) continue;
    bySha.set(sha, { sha, message, count: (bySha.get(sha)?.count ?? 0) + 1 });
  }
  return [...bySha.values()].filter((c) => c.count > 1).sort((a, b) => b.count - a.count);
}
